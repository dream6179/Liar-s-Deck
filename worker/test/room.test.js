import test from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/index.js';
import {
  BOOMERANG_TIMEOUT_MS,
  CHALLENGE_TIMEOUT_MS,
  LiarsDeckRoom,
  PLAY_TIMEOUT_MS,
} from '../src/room.js';

/**
 * Lightweight mock WebSocket + WebSocketPair + DO Storage for Node unit testing.
 */
class MockSocket {
  constructor() {
    this.accepted = false;
    this.closed = false;
    this.closeCode = null;
    this.messages = [];
    this.listeners = new Map();
    this.peer = null;
  }

  accept() {
    this.accepted = true;
  }

  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }

  _emit(type, event = {}) {
    for (const fn of this.listeners.get(type) || []) {
      fn(event);
    }
  }

  send(data) {
    if (this.closed) return;
    if (this.peer) {
      this.peer.messages.push(JSON.parse(data));
      this.peer._emit('message', { data });
    }
  }

  // Helper for tests acting as the client side
  sendJson(type, payload = {}) {
    if (this.peer) {
      this.peer._emit('message', { data: JSON.stringify({ type, payload }) });
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    this.closeCode = code;
    this._emit('close', { code, reason });
    if (this.peer && !this.peer.closed) {
      this.peer.closed = true;
      this.peer.closeCode = code;
      this.peer._emit('close', { code, reason });
    }
  }
}

class MockWebSocketPair {
  constructor() {
    const client = new MockSocket();
    const server = new MockSocket();
    client.peer = server;
    server.peer = client;
    this[0] = client;
    this[1] = server;
  }
}

globalThis.WebSocketPair = MockWebSocketPair;

function createMockRoom(roomCode = '0482') {
  const alarms = [];
  const state = {
    storage: {
      async setAlarm(ts) {
        alarms.push({ action: 'set', ts });
      },
      async deleteAlarm() {
        alarms.push({ action: 'delete' });
      },
    },
  };
  const room = new LiarsDeckRoom(state, {});
  room.roomCode = roomCode;

  async function connectPlayer(name, avatar = '🎭', extraQuery = '') {
    const req = new Request(
      `https://liarsdeck-worker.example.com/room/${roomCode}?name=${encodeURIComponent(name)}&avatar=${encodeURIComponent(avatar)}${extraQuery}`,
      {
        headers: {
          Upgrade: 'websocket',
          'X-Room-Code': roomCode,
        },
      }
    );
    const pair = new MockWebSocketPair();
    // Call internal accept directly to avoid Node's strict Response(status=101) validation
    const [client, server] = [pair[0], pair[1]];
    const url = new URL(req.url);
    room._handleWebSocketAccept(server, {
      name: url.searchParams.get('name') || '',
      avatar: url.searchParams.get('avatar') || '',
      reconnectPlayerId: url.searchParams.get('playerId') || '',
      reconnectToken: url.searchParams.get('token') || '',
    });
    const welcome = client.messages.find((m) => m.type === 'WELCOME');
    return {
      client,
      playerId: welcome?.payload?.playerId,
      reconnectToken: welcome?.payload?.reconnectToken,
    };
  }

  return { room, alarms, connectPlayer };
}

function latestOf(client, type) {
  for (let i = client.messages.length - 1; i >= 0; i--) {
    if (client.messages[i].type === type) return client.messages[i].payload;
  }
  return null;
}

test('Worker router validates 4-digit numeric room codes and routes via idFromName', async () => {
  let calledName = null;
  const env = {
    LIARS_ROOM: {
      idFromName(name) {
        calledName = name;
        return `id:${name}`;
      },
      get() {
        return {
          async fetch(req) {
            return new Response(JSON.stringify({ routedRoom: req.headers.get('X-Room-Code') }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          },
        };
      },
    },
  };

  // Reject non-4-digit codes
  for (const bad of ['/room/A7K9', '/room/123', '/room/12345']) {
    const res = await worker.fetch(new Request(`https://example.com${bad}`), env);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, 'INVALID_ROOM_CODE');
  }

  // Accept 4-digit numeric code (including leading zero)
  const okRes = await worker.fetch(new Request('https://example.com/room/0482/info'), env);
  assert.equal(okRes.status, 200);
  assert.equal(calledName, '0482');
  const okBody = await okRes.json();
  assert.equal(okBody.routedRoom, '0482');
});

test('Room enforces 2-4 player bounds, host-only start, and strict anti-cheat hand isolation', async () => {
  const { room, connectPlayer } = createMockRoom('1234');

  const p1 = await connectPlayer('Alice', '🎭');
  // 1 player cannot start
  p1.client.sendJson('START_GAME');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(latestOf(p1.client, 'ERROR')?.code, 'NOT_ENOUGH_PLAYERS');

  const p2 = await connectPlayer('Bob', '🦉');
  const p3 = await connectPlayer('Carol', '🦊');
  const p4 = await connectPlayer('Dave', '🐺');

  // 5th player rejected with ROOM_FULL
  const p5 = await connectPlayer('Eve', '😎');
  assert.equal(latestOf(p5.client, 'ERROR')?.code, 'ROOM_FULL');
  assert.equal(p5.client.closed, true);

  // Non-host cannot start
  p2.client.sendJson('START_GAME');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(latestOf(p2.client, 'ERROR')?.code, 'NOT_HOST');

  // Host starts game
  p1.client.sendJson('START_GAME');
  await new Promise((r) => setTimeout(r, 20));

  const publicState = latestOf(p1.client, 'ROOM_STATE');
  assert.equal(publicState.phase, 'PLAY');
  assert.equal(publicState.players.length, 4);

  // Strict anti-cheat check: ROOM_STATE must NEVER leak hand, deck, tablePile, or reconnectToken
  const stateJson = JSON.stringify(publicState);
  assert.equal(stateJson.includes('"hand"'), false);
  assert.equal(stateJson.includes('"deck"'), false);
  assert.equal(stateJson.includes('"tablePile"'), false);
  assert.equal(stateJson.includes('reconnectToken'), false);

  // Each player in ROOM_STATE exposes id, name, hp, cardCount, isAlive
  for (const pl of publicState.players) {
    assert.ok(pl.id && pl.name);
    assert.equal(pl.hp, 3);
    assert.equal(pl.cardCount, 5);
    assert.equal(pl.isAlive, true);
  }

  // Each player receives ONLY their own 5-card PRIVATE_HAND with disjoint card IDs
  const seenCardIds = new Set();
  for (const p of [p1, p2, p3, p4]) {
    const priv = latestOf(p.client, 'PRIVATE_HAND');
    assert.equal(priv.playerId, p.playerId);
    assert.equal(priv.hand.length, 5);
    for (const c of priv.hand) {
      assert.equal(seenCardIds.has(c.id), false);
      seenCardIds.add(c.id);
    }
  }
  assert.equal(seenCardIds.size, 20);

  // Anti-cheat: p1 trying to play a card belonging to p2 must be rejected
  const p2CardId = latestOf(p2.client, 'PRIVATE_HAND').hand[0].id;
  p1.client.sendJson('PLAY_CARDS', { cardIds: [p2CardId] });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(latestOf(p1.client, 'ERROR')?.code, 'CARD_NOT_IN_HAND');
});

test('Authoritative 15s play timeout auto-plays 1 card and 6s challenge timeout advances turn', async () => {
  const { room, alarms, connectPlayer } = createMockRoom('5678');
  const p1 = await connectPlayer('Alice', '🎭');
  const p2 = await connectPlayer('Bob', '🦉');

  p1.client.sendJson('START_GAME');
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(room.phase, 'PLAY');
  assert.equal(room.pendingAlarm.type, 'PLAY');
  const playAlarm = alarms[alarms.length - 1];
  assert.equal(playAlarm.action, 'set');
  assert.ok(playAlarm.ts - Date.now() <= PLAY_TIMEOUT_MS + 100);

  // Simulate 15s PLAY alarm firing -> auto-plays 1 random card & opens 6s CHALLENGE window
  await room.alarm();
  assert.equal(room.phase, 'CHALLENGE');
  assert.equal(room.pendingAlarm.type, 'CHALLENGE');
  assert.equal(latestOf(p1.client, 'AUTO_PLAY')?.count, 1);
  assert.equal(latestOf(p1.client, 'PRIVATE_HAND').hand.length, 4);

  const challengeState = latestOf(p2.client, 'ROOM_STATE');
  assert.equal(challengeState.tablePileCount, 1);
  assert.equal(challengeState.lastPlay.count, 1);
  assert.equal('cards' in challengeState.lastPlay, false);
  assert.ok(challengeState.deadline - Date.now() <= CHALLENGE_TIMEOUT_MS + 100);

  // Simulate 6s CHALLENGE alarm expiring -> advances turn to p2
  await room.alarm();
  assert.equal(room.phase, 'PLAY');
  assert.equal(latestOf(p2.client, 'ROOM_STATE').currentTurnPlayerId, p2.playerId);
});

test('Special cards: Spyglass (private peek), Boomerang (direction flip + 8s timer), Joker wildcard, Double Bomb (-2 HP), and Game Over', async () => {
  const { room, connectPlayer } = createMockRoom('9001');
  const p1 = await connectPlayer('Alice', '🎭');
  const p2 = await connectPlayer('Bob', '🦉');

  p1.client.sendJson('START_GAME');
  await new Promise((r) => setTimeout(r, 20));

  // Force deterministic hands in DO memory to test every special card cleanly
  room.targetRank = 'K';
  const alice = room.players[0];
  const bob = room.players[1];
  alice.hand = [
    { id: 's1', kind: 'spyglass', rank: 'SPY' },
    { id: 'b1', kind: 'boomerang', rank: 'BOOM' },
    { id: 'j1', kind: 'joker', rank: 'JOKER' },
    { id: 'k1', kind: 'base', rank: 'K' },
    { id: 'x1', kind: 'bomb', rank: 'BOMB' },
  ];
  bob.hand = [
    { id: 'q1', kind: 'base', rank: 'Q' },
    { id: 'a1', kind: 'base', rank: 'A' },
    { id: 'k2', kind: 'base', rank: 'K' },
  ];

  // 1. Spyglass: only Alice receives SPYGLASS_RESULT; Bob only sees SKILL_USED without cards
  p1.client.sendJson('USE_SKILL', { cardId: 's1', targetId: bob.id });
  await new Promise((r) => setTimeout(r, 15));
  const peek = latestOf(p1.client, 'SPYGLASS_RESULT');
  assert.equal(peek.targetId, bob.id);
  assert.equal(peek.cards.length, 2);
  assert.equal(latestOf(p2.client, 'SPYGLASS_RESULT'), null);
  assert.equal(latestOf(p2.client, 'SKILL_USED').kind, 'spyglass');

  // 2. Boomerang: reverses direction to -1 and shortens turn timeout to 8s
  p1.client.sendJson('USE_SKILL', { cardId: 'b1' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(room.direction, -1);
  assert.equal(room.turnLimitSeconds, 8);
  assert.ok(room.phaseDeadline - Date.now() <= BOOMERANG_TIMEOUT_MS + 100);

  // 3. Joker + K played honestly, Bob challenges -> Bob loses 1 HP (false accusation)
  p1.client.sendJson('PLAY_CARDS', { cardIds: ['j1', 'k1'] });
  await new Promise((r) => setTimeout(r, 15));
  p2.client.sendJson('CHALLENGE');
  await new Promise((r) => setTimeout(r, 15));
  const res1 = latestOf(p1.client, 'SHOWDOWN_RESULT');
  assert.equal(res1.lied, false);
  assert.equal(res1.victimId, bob.id);
  assert.equal(res1.damage, 1);
  assert.equal(bob.hp, 2);

  // Complete showdown alarm -> starts round 2 (Bob starts)
  await room.alarm();
  assert.equal(room.phase, 'PLAY');

  // 4. Force Bob to play Double Bomb while at 2 HP -> Alice challenges -> Bob takes 2 HP & is eliminated -> GAMEOVER
  room.targetRank = 'A';
  bob.hand = [{ id: 'bomb2', kind: 'bomb', rank: 'BOMB' }];
  room.currentTurnIdx = 1;
  p2.client.sendJson('PLAY_CARDS', { cardIds: ['bomb2'] });
  await new Promise((r) => setTimeout(r, 15));
  p1.client.sendJson('CHALLENGE');
  await new Promise((r) => setTimeout(r, 15));

  const res2 = latestOf(p1.client, 'SHOWDOWN_RESULT');
  assert.equal(res2.lied, true);
  assert.equal(res2.hasBomb, true);
  assert.equal(res2.victimId, bob.id);
  assert.equal(res2.damage, 2);
  assert.equal(bob.hp, 0);
  assert.equal(bob.isAlive, false);
  assert.equal(res2.victimEliminated, true);

  // Showdown alarm finishes -> only Alice alive -> GAME_OVER
  await room.alarm();
  assert.equal(room.phase, 'GAMEOVER');
  const gameOver = latestOf(p1.client, 'GAME_OVER');
  assert.equal(gameOver.championId, alice.id);
  assert.equal(gameOver.rankings[0].id, alice.id);
  assert.equal(gameOver.rankings[1].id, bob.id);
});
