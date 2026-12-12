/**
 * 🃏 LiarsDeckRoom — Cloudflare Durable Object authoritative game room.
 *
 * Anti-cheat guarantees:
 * 1. Deck order, each player's hand, and face-down table cards exist ONLY in DO memory.
 * 2. ROOM_STATE broadcasts expose only public player fields:
 *    { id, name, hp, cardCount, isAlive, ... } — NEVER any hand or face-down card data.
 * 3. Each player's actual hand is sent solely to their own WebSocket via PRIVATE_HAND.
 * 4. Spyglass peek results are sent solely to the caster's WebSocket via SPYGLASS_RESULT.
 * 5. Turn (15s / 8s after Boomerang) and Challenge (6s) timers are enforced authoritatively
 *    via Durable Object alarms (state.storage.setAlarm).
 */

import {
  createShuffledDeck,
  evaluateChallenge,
  isTruthCard,
  pickRandomTargetRank,
  randomId,
  randomInt,
  shuffle,
} from './deck.js';

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;
export const MAX_HP = 3;
export const HAND_SIZE = 5;
export const PLAY_TIMEOUT_MS = 15_000;
export const BOOMERANG_TIMEOUT_MS = 8_000;
export const SPYGLASS_PEEK_MS = 4_000;
export const CHALLENGE_TIMEOUT_MS = 6_000;
export const SHOWDOWN_DURATION_MS = 3_200;

const DEFAULT_AVATARS = ['🎭', '🦉', '🦊', '🐺'];

export class LiarsDeckRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;

    // Room metadata & private authoritative game state (DO memory only)
    this.roomCode = null;
    this.phase = 'WAITING'; // WAITING | PLAY | CHALLENGE | SHOWDOWN | GAMEOVER
    this.hostId = null;
    this.roundNumber = 0;
    this.targetRank = null;
    this.direction = 1; // 1 = clockwise, -1 = counter-clockwise
    this.currentTurnIdx = 0;
    this.eliminatedCounter = 0;
    this.turnLimitSeconds = 15;
    this.phaseDeadline = null;

    // Private card containers (NEVER included in ROOM_STATE)
    this.deck = [];
    this.tablePile = [];
    this.lastPlay = null; // { playerId, seatIndex, cards, targetRank }

    // Players & WebSocket connection maps
    this.players = [];
    this.sockets = new Map(); // playerId -> WebSocket
    this.socketToPlayer = new Map(); // WebSocket -> playerId

    // Authoritative DO alarm bookkeeping
    this.alarmCounter = 0;
    this.pendingAlarm = null; // { type: 'PLAY' | 'CHALLENGE' | 'SHOWDOWN', token, nextStarterIdx? }
  }

  /* ==================== HTTP / WebSocket Entry ==================== */

  async fetch(request) {
    const url = new URL(request.url);
    const headerRoom = request.headers.get('X-Room-Code');
    if (headerRoom && /^\d{4}$/.test(headerRoom)) {
      this.roomCode = headerRoom;
    } else if (!this.roomCode) {
      const match = url.pathname.match(/\/(\d{4})(?:\/|$)/);
      if (match) this.roomCode = match[1];
    }

    // Public room metadata endpoint (never leaks any cards)
    if (url.pathname.endsWith('/info') && request.headers.get('Upgrade') !== 'websocket') {
      return new Response(
        JSON.stringify({
          roomCode: this.roomCode,
          phase: this.phase,
          playerCount: this.players.length,
          maxPlayers: MAX_PLAYERS,
          joinable:
            (this.phase === 'WAITING' || this.phase === 'GAMEOVER') &&
            this.players.length < MAX_PLAYERS,
        }),
        {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
          },
        }
      );
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(
        JSON.stringify({ error: 'UPGRADE_REQUIRED', message: 'Expected WebSocket upgrade' }),
        {
          status: 426,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
          },
        }
      );
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);

    const nameParam = this._sanitizeName(url.searchParams.get('name'));
    const avatarParam = this._sanitizeAvatar(url.searchParams.get('avatar'));
    const reconnectPlayerId = url.searchParams.get('playerId') || '';
    const reconnectToken = url.searchParams.get('token') || '';

    this._handleWebSocketAccept(server, {
      name: nameParam,
      avatar: avatarParam,
      reconnectPlayerId,
      reconnectToken,
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  _handleWebSocketAccept(ws, { name, avatar, reconnectPlayerId, reconnectToken }) {
    ws.accept();

    // 1. Check reconnect to an existing seat first
    if (reconnectPlayerId && reconnectToken) {
      const existing = this.players.find(
        (p) => p.id === reconnectPlayerId && p.reconnectToken === reconnectToken
      );
      if (existing) {
        const oldSocket = this.sockets.get(existing.id);
        if (oldSocket && oldSocket !== ws) {
          this.socketToPlayer.delete(oldSocket);
          try {
            oldSocket.close(4000, 'Replaced by reconnected session');
          } catch (_) {}
        }
        existing.connected = true;
        if (name) existing.name = name;
        if (avatar) existing.avatar = avatar;
        this.sockets.set(existing.id, ws);
        this.socketToPlayer.set(ws, existing.id);
        this._bindSocketEvents(ws, existing.id);

        this._send(ws, 'WELCOME', {
          playerId: existing.id,
          reconnectToken: existing.reconnectToken,
          roomCode: this.roomCode,
          reconnected: true,
        });
        this._broadcastRoomState();
        this._sendPrivateHand(existing);
        return;
      }
    }

    // 2. Reject if game already in progress
    if (this.phase !== 'WAITING' && this.phase !== 'GAMEOVER') {
      this._send(ws, 'ERROR', {
        code: 'GAME_IN_PROGRESS',
        message: '對局進行中，無法中途加入房間',
      });
      try {
        ws.close(4002, 'Game in progress');
      } catch (_) {}
      return;
    }

    // 3. Reject if room is full (max 4 players)
    if (this.players.length >= MAX_PLAYERS) {
      this._send(ws, 'ERROR', {
        code: 'ROOM_FULL',
        message: `房間已滿（上限 ${MAX_PLAYERS} 人）`,
      });
      try {
        ws.close(4001, 'Room full');
      } catch (_) {}
      return;
    }

    // 4. Create new player seat
    const seatNum = this.players.length + 1;
    const player = {
      id: randomId('p', 6),
      reconnectToken: randomId('tok', 12),
      name: name || `玩家 ${seatNum}`,
      avatar: avatar || DEFAULT_AVATARS[(seatNum - 1) % DEFAULT_AVATARS.length],
      hp: MAX_HP,
      isAlive: true,
      connected: true,
      hand: [],
      eliminatedOrder: null,
      stats: { catches: 0, bluffsPassed: 0, damageDealt: 0, damageTaken: 0 },
    };

    this.players.push(player);
    if (!this.hostId) {
      this.hostId = player.id;
    }
    this.sockets.set(player.id, ws);
    this.socketToPlayer.set(ws, player.id);
    this._bindSocketEvents(ws, player.id);

    this._send(ws, 'WELCOME', {
      playerId: player.id,
      reconnectToken: player.reconnectToken,
      roomCode: this.roomCode,
      reconnected: false,
    });
    this._broadcastRoomState();
    this._sendPrivateHand(player);
  }

  _bindSocketEvents(ws, playerId) {
    ws.addEventListener('message', (event) => {
      this._onClientMessage(playerId, event.data).catch((err) => {
        console.error('[LiarsDeckRoom] message handler error:', err);
        this._sendToPlayer(playerId, 'ERROR', {
          code: 'INTERNAL_ERROR',
          message: '處理指令時發生錯誤',
        });
      });
    });

    const onDisconnect = () => {
      if (this.sockets.get(playerId) !== ws) return;
      this._onPlayerDisconnect(playerId);
    };

    ws.addEventListener('close', onDisconnect);
    ws.addEventListener('error', onDisconnect);
  }

  async _onPlayerDisconnect(playerId) {
    const ws = this.sockets.get(playerId);
    if (ws) {
      this.socketToPlayer.delete(ws);
      this.sockets.delete(playerId);
    }

    const idx = this.players.findIndex((p) => p.id === playerId);
    if (idx === -1) return;

    if (this.phase === 'WAITING' || this.phase === 'GAMEOVER') {
      // Remove player cleanly while waiting in lobby / after match
      this.players.splice(idx, 1);
      if (this.hostId === playerId) {
        this.hostId = this.players.length > 0 ? this.players[0].id : null;
      }
      if (this.players.length === 0) {
        await this._resetRoomToEmpty();
        return;
      }
      this._broadcastRoomState();
      return;
    }

    // Mid-game disconnect: keep seat for reconnect; authoritative 15s alarm still auto-plays if it is their turn
    const player = this.players[idx];
    player.connected = false;
    if (this.hostId === playerId) {
      const connectedFallback = this.players.find((p) => p.connected);
      if (connectedFallback) this.hostId = connectedFallback.id;
    }

    // If zero connected sockets remain, clean up alarm and reset room
    if (this.sockets.size === 0) {
      await this._resetRoomToEmpty();
      return;
    }

    this._broadcastRoomState();
  }

  async _resetRoomToEmpty() {
    this.phase = 'WAITING';
    this.hostId = null;
    this.roundNumber = 0;
    this.targetRank = null;
    this.direction = 1;
    this.currentTurnIdx = 0;
    this.eliminatedCounter = 0;
    this.phaseDeadline = null;
    this.deck = [];
    this.tablePile = [];
    this.lastPlay = null;
    this.players = [];
    this.pendingAlarm = null;
    this.alarmCounter++;
    await this._cancelAlarm();
  }

  /* ==================== Client Message Router ==================== */

  async _onClientMessage(playerId, rawData) {
    let msg;
    try {
      msg = typeof rawData === 'string' ? JSON.parse(rawData) : null;
    } catch (_) {
      this._sendToPlayer(playerId, 'ERROR', { code: 'INVALID_JSON', message: '封包格式錯誤' });
      return;
    }

    if (!msg || typeof msg.type !== 'string') {
      this._sendToPlayer(playerId, 'ERROR', { code: 'INVALID_MESSAGE', message: '缺少訊息類型' });
      return;
    }

    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};

    switch (msg.type) {
      case 'PING':
        this._sendToPlayer(playerId, 'PONG', { serverTime: Date.now() });
        break;

      case 'JOIN_ROOM':
      case 'UPDATE_PROFILE':
        this._handleUpdateProfile(playerId, payload);
        break;

      case 'START_GAME':
        await this._handleStartGame(playerId);
        break;

      case 'USE_SKILL':
        await this._handleUseSkill(playerId, payload);
        break;

      case 'PLAY_CARDS':
        await this._handlePlayCards(playerId, payload);
        break;

      case 'CHALLENGE':
        await this._handleChallenge(playerId);
        break;

      default:
        this._sendToPlayer(playerId, 'ERROR', {
          code: 'UNKNOWN_ACTION',
          message: `不支援的指令：${msg.type}`,
        });
    }
  }

  _handleUpdateProfile(playerId, payload) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) return;
    const nextName = this._sanitizeName(payload.playerName || payload.name);
    const nextAvatar = this._sanitizeAvatar(payload.avatar);
    if (nextName) player.name = nextName;
    if (nextAvatar) player.avatar = nextAvatar;
    this._broadcastRoomState();
  }

  /* ==================== Game Lifecycle ==================== */

  async _handleStartGame(playerId) {
    if (playerId !== this.hostId) {
      this._sendToPlayer(playerId, 'ERROR', {
        code: 'NOT_HOST',
        message: '只有房主可以開始遊戲',
      });
      return;
    }

    if (this.phase !== 'WAITING' && this.phase !== 'GAMEOVER') {
      this._sendToPlayer(playerId, 'ERROR', {
        code: 'ALREADY_STARTED',
        message: '遊戲正在進行中',
      });
      return;
    }

    // Prune disconnected seats before starting a fresh match
    this.players = this.players.filter((p) => p.connected);
    if (this.players.length < MIN_PLAYERS) {
      this._sendToPlayer(playerId, 'ERROR', {
        code: 'NOT_ENOUGH_PLAYERS',
        message: `至少需要 ${MIN_PLAYERS} 名玩家才能開局`,
      });
      return;
    }

    this.roundNumber = 0;
    this.direction = 1;
    this.eliminatedCounter = 0;
    this.players.forEach((p) => {
      p.hp = MAX_HP;
      p.isAlive = true;
      p.hand = [];
      p.eliminatedOrder = null;
      p.stats = { catches: 0, bluffsPassed: 0, damageDealt: 0, damageTaken: 0 };
    });

    this._broadcast('GAME_START', { roomCode: this.roomCode, playerCount: this.players.length });
    await this._startNewRound(0);
  }

  async _startNewRound(preferredStarterIdx) {
    const alivePlayers = this.players.filter((p) => p.isAlive);
    if (alivePlayers.length <= 1) {
      await this._finishGame();
      return;
    }

    this.roundNumber += 1;
    this.targetRank = pickRandomTargetRank();
    this.tablePile = [];
    this.lastPlay = null;
    this.deck = createShuffledDeck();

    // Deal 5 cards strictly in DO memory; never leak in ROOM_STATE
    for (const p of this.players) {
      p.hand = p.isAlive ? this.deck.splice(0, HAND_SIZE) : [];
    }

    let starterIdx = ((preferredStarterIdx % this.players.length) + this.players.length) % this.players.length;
    if (!this.players[starterIdx].isAlive) {
      starterIdx = this._findNextPlayerIdx(starterIdx, true);
    }
    this.currentTurnIdx = starterIdx >= 0 ? starterIdx : 0;

    this._broadcast('ROUND_START', {
      roundNumber: this.roundNumber,
      targetRank: this.targetRank,
      starterPlayerId: this.players[this.currentTurnIdx].id,
    });

    // Send each player ONLY their own hand
    for (const p of this.players) {
      this._sendPrivateHand(p);
    }

    await this._beginPlayTurn();
  }

  _findNextPlayerIdx(fromIdx, requireCards = true) {
    const n = this.players.length;
    if (n === 0) return -1;
    for (let step = 1; step <= n; step++) {
      const idx = (((fromIdx + this.direction * step) % n) + n) % n;
      const p = this.players[idx];
      if (p.isAlive && (!requireCards || p.hand.length > 0)) {
        return idx;
      }
    }
    return -1;
  }

  async _beginPlayTurn() {
    const livingWithCards = this.players.filter((p) => p.isAlive && p.hand.length > 0);
    if (livingWithCards.length === 0) {
      this._broadcast('ROUND_REDEAL', { reason: 'ALL_HANDS_EMPTY' });
      await this._startNewRound(this.currentTurnIdx);
      return;
    }

    // Avoid soft-lock if only one player has cards left and they were the last actor
    if (
      livingWithCards.length === 1 &&
      this.lastPlay &&
      this.lastPlay.playerId === livingWithCards[0].id
    ) {
      const starterIdx = this.players.findIndex((p) => p.id === livingWithCards[0].id);
      this._broadcast('ROUND_REDEAL', { reason: 'SINGLE_PLAYER_HOLDING_CARDS' });
      await this._startNewRound(starterIdx);
      return;
    }

    const actor = this.players[this.currentTurnIdx];
    if (!actor || !actor.isAlive || actor.hand.length === 0) {
      const nextIdx = this._findNextPlayerIdx(this.currentTurnIdx, true);
      if (nextIdx === -1) {
        await this._startNewRound(0);
        return;
      }
      this.currentTurnIdx = nextIdx;
    }

    this.phase = 'PLAY';
    this.turnLimitSeconds = Math.round(PLAY_TIMEOUT_MS / 1000);
    await this._scheduleAlarm('PLAY', PLAY_TIMEOUT_MS);
    this._broadcastRoomState();
  }

  /* ==================== Skills: Spyglass & Boomerang ==================== */

  async _handleUseSkill(playerId, payload) {
    if (this.phase !== 'PLAY') {
      this._sendToPlayer(playerId, 'ERROR', { code: 'WRONG_PHASE', message: '目前非出牌階段' });
      return;
    }

    const actor = this.players[this.currentTurnIdx];
    if (!actor || actor.id !== playerId) {
      this._sendToPlayer(playerId, 'ERROR', { code: 'NOT_YOUR_TURN', message: '還沒輪到你出牌' });
      return;
    }

    const cardId = typeof payload.cardId === 'string' ? payload.cardId : '';
    const cardIdx = actor.hand.findIndex((c) => c.id === cardId);
    if (cardIdx === -1) {
      this._sendToPlayer(playerId, 'ERROR', { code: 'CARD_NOT_IN_HAND', message: '手牌中找不到指定卡片' });
      return;
    }

    const card = actor.hand[cardIdx];

    if (card.kind === 'spyglass') {
      const targetId = typeof payload.targetId === 'string' ? payload.targetId : '';
      const target = this.players.find(
        (p) => p.id === targetId && p.id !== actor.id && p.isAlive && p.hand.length > 0
      );
      if (!target) {
        this._sendToPlayer(playerId, 'ERROR', {
          code: 'INVALID_TARGET',
          message: '請選擇一名存活且仍有手牌的對手',
        });
        return;
      }

      // Consume spyglass face-up
      actor.hand.splice(cardIdx, 1);

      // Randomly sample up to 2 cards from target's hand (sent ONLY to caster!)
      const peekCount = Math.min(2, target.hand.length);
      const sampled = shuffle(target.hand).slice(0, peekCount).map((c) => ({ ...c }));

      // Extend play deadline by 4s so player has time to view peeked cards
      const now = Date.now();
      const remainingMs = Math.max(2000, (this.phaseDeadline || now) - now);
      const nextTimeoutMs = Math.min(PLAY_TIMEOUT_MS + SPYGLASS_PEEK_MS, remainingMs + SPYGLASS_PEEK_MS);
      await this._scheduleAlarm('PLAY', nextTimeoutMs);

      // Private peek packet ONLY to caster
      this._sendToPlayer(actor.id, 'SPYGLASS_RESULT', {
        targetId: target.id,
        targetName: target.name,
        cards: sampled,
        durationMs: SPYGLASS_PEEK_MS,
      });

      // Public event (NO cards exposed!)
      this._broadcast('SKILL_USED', {
        playerId: actor.id,
        kind: 'spyglass',
        targetId: target.id,
        peekCount,
      });
      this._sendPrivateHand(actor);

      // Edge case: if spyglass was caster's last card, advance turn cleanly
      if (actor.hand.length === 0) {
        await this._advanceAfterEmptySkill(actor);
        return;
      }

      this._broadcastRoomState();
      return;
    }

    if (card.kind === 'boomerang') {
      // Consume boomerang face-up, reverse play order, shorten turn limit to 8 seconds
      actor.hand.splice(cardIdx, 1);
      this.direction *= -1;
      this.turnLimitSeconds = Math.round(BOOMERANG_TIMEOUT_MS / 1000);

      const now = Date.now();
      const remainingMs = Math.max(1000, (this.phaseDeadline || now + BOOMERANG_TIMEOUT_MS) - now);
      const shortenedMs = Math.min(remainingMs, BOOMERANG_TIMEOUT_MS);
      await this._scheduleAlarm('PLAY', shortenedMs);

      this._broadcast('SKILL_USED', {
        playerId: actor.id,
        kind: 'boomerang',
        direction: this.direction,
        turnLimitSeconds: this.turnLimitSeconds,
      });
      this._sendPrivateHand(actor);

      if (actor.hand.length === 0) {
        await this._advanceAfterEmptySkill(actor);
        return;
      }

      this._broadcastRoomState();
      return;
    }

    this._sendToPlayer(playerId, 'ERROR', {
      code: 'NOT_ACTIVE_SKILL',
      message: '此卡片無法明牌發動技能（雙倍炸彈須混入蓋牌中使用）',
    });
  }

  async _advanceAfterEmptySkill(actor) {
    const actorIdx = this.players.findIndex((p) => p.id === actor.id);
    const nextIdx = this._findNextPlayerIdx(actorIdx, true);
    if (nextIdx === -1) {
      await this._startNewRound(actorIdx);
      return;
    }
    this.currentTurnIdx = nextIdx;
    await this._beginPlayTurn();
  }

  /* ==================== Play Cards (Face Down) ==================== */

  async _handlePlayCards(playerId, payload) {
    if (this.phase !== 'PLAY') {
      this._sendToPlayer(playerId, 'ERROR', { code: 'WRONG_PHASE', message: '目前非出牌階段' });
      return;
    }

    const actor = this.players[this.currentTurnIdx];
    if (!actor || actor.id !== playerId) {
      this._sendToPlayer(playerId, 'ERROR', { code: 'NOT_YOUR_TURN', message: '還沒輪到你出牌' });
      return;
    }

    const cardIds = Array.isArray(payload.cardIds) ? payload.cardIds : [];
    if (cardIds.length < 1 || cardIds.length > 3) {
      this._sendToPlayer(playerId, 'ERROR', {
        code: 'INVALID_CARD_COUNT',
        message: '每次必須選擇 1～3 張牌蓋下',
      });
      return;
    }

    const uniqueIds = new Set(cardIds);
    if (uniqueIds.size !== cardIds.length) {
      this._sendToPlayer(playerId, 'ERROR', { code: 'DUPLICATE_CARDS', message: '不可重複選擇同一張牌' });
      return;
    }

    const handIds = new Set(actor.hand.map((c) => c.id));
    for (const id of uniqueIds) {
      if (typeof id !== 'string' || !handIds.has(id)) {
        this._sendToPlayer(playerId, 'ERROR', {
          code: 'CARD_NOT_IN_HAND',
          message: '包含不屬於你的手牌',
        });
        return;
      }
    }

    await this._commitFaceDownPlay(actor, Array.from(uniqueIds), false);
  }

  async _commitFaceDownPlay(actor, cardIds, isAutoTimeout) {
    const played = [];
    for (const id of cardIds) {
      const idx = actor.hand.findIndex((c) => c.id === id);
      if (idx !== -1) {
        played.push(actor.hand.splice(idx, 1)[0]);
      }
    }
    if (played.length === 0) return;

    const actorIdx = this.players.findIndex((p) => p.id === actor.id);
    this.tablePile.push(...played);
    this.lastPlay = {
      playerId: actor.id,
      seatIndex: actorIdx,
      cards: played, // Kept strictly private inside DO memory!
      targetRank: this.targetRank,
    };

    // Transition to authoritative 6-second CHALLENGE window
    this.phase = 'CHALLENGE';
    await this._scheduleAlarm('CHALLENGE', CHALLENGE_TIMEOUT_MS);

    // Send updated private hand ONLY to actor
    this._sendPrivateHand(actor);

    // Public announcement contains ONLY card count & declared targetRank (never card values)
    this._broadcast(isAutoTimeout ? 'AUTO_PLAY' : 'CARDS_PLAYED', {
      playerId: actor.id,
      count: played.length,
      targetRank: this.targetRank,
      remainingCards: actor.hand.length,
      deadline: this.phaseDeadline,
    });
    this._broadcastRoomState();
  }

  /* ==================== Challenge & Showdown ==================== */

  async _handleChallenge(challengerId) {
    if (this.phase !== 'CHALLENGE' || !this.lastPlay) {
      this._sendToPlayer(challengerId, 'ERROR', {
        code: 'CHALLENGE_CLOSED',
        message: '目前不在 6 秒質疑階段',
      });
      return;
    }

    const challenger = this.players.find((p) => p.id === challengerId);
    if (!challenger || !challenger.isAlive) {
      this._sendToPlayer(challengerId, 'ERROR', {
        code: 'PLAYER_ELIMINATED',
        message: '已淘汰的玩家無法發起質疑',
      });
      return;
    }

    if (challenger.id === this.lastPlay.playerId) {
      this._sendToPlayer(challengerId, 'ERROR', {
        code: 'CANNOT_SELF_CHALLENGE',
        message: '不能質疑自己剛出的牌',
      });
      return;
    }

    // Lock phase immediately (single-threaded DO prevents duplicate simultaneous challenges)
    this.phase = 'SHOWDOWN';

    const actor = this.players.find((p) => p.id === this.lastPlay.playerId);
    const { lied, hasBomb, damage, revealedCards } = evaluateChallenge(
      this.lastPlay.cards,
      this.lastPlay.targetRank
    );

    const victim = lied ? actor : challenger;
    const winner = lied ? challenger : actor;

    if (lied) {
      challenger.stats.catches += 1;
      challenger.stats.damageDealt += damage;
      actor.stats.damageTaken += damage;
    } else {
      actor.stats.damageDealt += damage;
      challenger.stats.damageTaken += damage;
    }

    victim.hp = Math.max(0, victim.hp - damage);
    let victimEliminated = false;
    if (victim.hp === 0 && victim.isAlive) {
      victim.isAlive = false;
      victimEliminated = true;
      this.eliminatedCounter += 1;
      victim.eliminatedOrder = this.eliminatedCounter;
    }

    const victimIdx = this.players.findIndex((p) => p.id === victim.id);
    const winnerIdx = this.players.findIndex((p) => p.id === winner.id);
    const nextStarterIdx = victim.isAlive ? victimIdx : winnerIdx;

    // Schedule authoritative showdown reveal timer before next round or game over
    await this._scheduleAlarm('SHOWDOWN', SHOWDOWN_DURATION_MS, { nextStarterIdx });

    // Reveal ONLY the challenged play's cards now that showdown has occurred
    this._broadcast('SHOWDOWN_RESULT', {
      actorId: actor.id,
      challengerId: challenger.id,
      targetRank: this.lastPlay.targetRank,
      cards: revealedCards,
      lied,
      hasBomb,
      victimId: victim.id,
      damage,
      victimHp: victim.hp,
      victimEliminated,
      deadline: this.phaseDeadline,
    });
    this._broadcastRoomState();
  }

  /* ==================== Authoritative DO Alarm Handler ==================== */

  async _scheduleAlarm(type, delayMs, extra = {}) {
    const token = ++this.alarmCounter;
    const deadline = Date.now() + delayMs;
    this.phaseDeadline = deadline;
    this.pendingAlarm = { type, token, ...extra };
    if (this.state?.storage?.setAlarm) {
      await this.state.storage.setAlarm(deadline);
    }
  }

  async _cancelAlarm() {
    this.pendingAlarm = null;
    this.phaseDeadline = null;
    if (this.state?.storage?.deleteAlarm) {
      try {
        await this.state.storage.deleteAlarm();
      } catch (_) {}
    }
  }

  /**
   * Cloudflare Durable Object authoritative alarm entry point.
   */
  async alarm() {
    const task = this.pendingAlarm;
    if (!task) return;
    this.pendingAlarm = null;

    if (task.type === 'PLAY' && this.phase === 'PLAY') {
      await this._onPlayTimeout();
      return;
    }

    if (task.type === 'CHALLENGE' && this.phase === 'CHALLENGE') {
      await this._onChallengeTimeout();
      return;
    }

    if (task.type === 'SHOWDOWN' && this.phase === 'SHOWDOWN') {
      const aliveCount = this.players.filter((p) => p.isAlive).length;
      if (aliveCount <= 1) {
        await this._finishGame();
      } else {
        await this._startNewRound(task.nextStarterIdx ?? 0);
      }
    }
  }

  async _onPlayTimeout() {
    const actor = this.players[this.currentTurnIdx];
    if (!actor || !actor.isAlive || actor.hand.length === 0) {
      const nextIdx = this._findNextPlayerIdx(this.currentTurnIdx, true);
      if (nextIdx === -1) {
        await this._startNewRound(0);
      } else {
        this.currentTurnIdx = nextIdx;
        await this._beginPlayTurn();
      }
      return;
    }

    // Authoritative random 1-card auto-play on 15s (or 8s) timeout
    const randomCard = actor.hand[randomInt(actor.hand.length)];
    await this._commitFaceDownPlay(actor, [randomCard.id], true);
  }

  async _onChallengeTimeout() {
    const last = this.lastPlay;
    if (!last) {
      await this._startNewRound(this.currentTurnIdx);
      return;
    }

    const actor = this.players.find((p) => p.id === last.playerId);
    const containedLie = last.cards.some((c) => !isTruthCard(c, last.targetRank));
    if (actor && containedLie) {
      actor.stats.bluffsPassed += 1;
    }

    this._broadcast('CHALLENGE_EXPIRED', {
      actorId: last.playerId,
    });

    const nextIdx = this._findNextPlayerIdx(last.seatIndex, true);
    if (nextIdx === -1) {
      await this._startNewRound(last.seatIndex);
      return;
    }

    this.currentTurnIdx = nextIdx;
    await this._beginPlayTurn();
  }

  async _finishGame() {
    await this._cancelAlarm();
    this.phase = 'GAMEOVER';

    const rankings = this.players
      .slice()
      .sort((a, b) => {
        if (a.isAlive !== b.isAlive) return a.isAlive ? -1 : 1;
        return (b.eliminatedOrder || 0) - (a.eliminatedOrder || 0);
      })
      .map((p, idx) => ({
        rank: idx + 1,
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        hp: p.hp,
        isAlive: p.isAlive,
        stats: { ...p.stats },
      }));

    this._broadcast('GAME_OVER', {
      championId: rankings[0]?.id || null,
      roundCount: this.roundNumber,
      rankings,
    });
    this._broadcastRoomState();
  }

  /* ==================== Serialization & Messaging ==================== */

  /**
   * Build strictly sanitized public ROOM_STATE payload.
   * NEVER includes deck, player hands, tablePile cards, lastPlay.cards, or reconnectToken.
   */
  buildPublicRoomState() {
    const activePlayer =
      this.phase === 'PLAY' && this.players[this.currentTurnIdx]
        ? this.players[this.currentTurnIdx]
        : null;

    return {
      roomCode: this.roomCode,
      phase: this.phase,
      hostId: this.hostId,
      roundNumber: this.roundNumber,
      targetRank: this.phase === 'WAITING' ? null : this.targetRank,
      direction: this.direction,
      currentTurnPlayerId: activePlayer ? activePlayer.id : null,
      tablePileCount: this.tablePile.length,
      lastPlay: this.lastPlay
        ? {
            playerId: this.lastPlay.playerId,
            count: this.lastPlay.cards.length,
            targetRank: this.lastPlay.targetRank,
          }
        : null,
      deadline: this.phaseDeadline,
      turnLimitSeconds: this.turnLimitSeconds,
      serverTime: Date.now(),
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        avatar: p.avatar,
        hp: p.hp,
        cardCount: p.hand.length,
        isAlive: p.isAlive,
        connected: p.connected,
        isHost: p.id === this.hostId,
        eliminatedOrder: p.eliminatedOrder,
        stats: { ...p.stats },
      })),
    };
  }

  _broadcastRoomState() {
    this._broadcast('ROOM_STATE', this.buildPublicRoomState());
  }

  _sendPrivateHand(player) {
    this._sendToPlayer(player.id, 'PRIVATE_HAND', {
      playerId: player.id,
      hand: player.hand.map((c) => ({ ...c })),
    });
  }

  _broadcast(type, payload) {
    const serialized = JSON.stringify({ type, payload, ts: Date.now() });
    for (const ws of this.sockets.values()) {
      try {
        ws.send(serialized);
      } catch (_) {}
    }
  }

  _sendToPlayer(playerId, type, payload) {
    const ws = this.sockets.get(playerId);
    if (!ws) return;
    this._send(ws, type, payload);
  }

  _send(ws, type, payload) {
    try {
      ws.send(JSON.stringify({ type, payload, ts: Date.now() }));
    } catch (_) {}
  }

  _sanitizeName(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().slice(0, 12);
  }

  _sanitizeAvatar(raw) {
    if (typeof raw !== 'string') return '';
    return raw.trim().slice(0, 8);
  }
}
