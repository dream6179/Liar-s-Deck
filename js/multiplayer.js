/**
 * 🌐 MultiplayerClient — 4-digit numeric room code generator & WebSocket client
 * wired directly to the deployed Liar's Deck multiplayer Worker.
 */
(function () {
  const DEFAULT_WORKER_URL = 'wss://liarsdeck-worker.zhtttttt.workers.dev';
  const PING_INTERVAL_MS = 25_000;

  class MultiplayerClient {
    constructor() {
      this.ws = null;
      this.roomCode = null;
      this.isHost = false;
      this.connected = false;
      this.playerId = null;
      this.reconnectToken = null;
      this._pingTimer = null;
      this._intentionalClose = false;
      this.listeners = { status: [], message: [], close: [] };

      // Clear any legacy custom endpoint cache so users always connect to DEFAULT_WORKER_URL
      try {
        localStorage.removeItem('liars_deck_ws_endpoint_v1');
      } catch (_) {}
    }

    /**
     * Generate a 4-digit numeric room code (e.g. "0482") matching Worker /^\d{4}$/.
     */
    static generateRoomCode() {
      if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        const buf = new Uint32Array(1);
        crypto.getRandomValues(buf);
        return String(buf[0] % 10000).padStart(4, '0');
      }
      return String(Math.floor(Math.random() * 10000)).padStart(4, '0');
    }

    static isValidRoomCode(code) {
      return typeof code === 'string' && /^\d{4}$/.test(code.trim());
    }

    static getWorkerRoomBaseUrl() {
      const trimmed = DEFAULT_WORKER_URL.replace(/\/+$/, '');
      return /\/(?:room|ws)$/i.test(trimmed) ? trimmed : `${trimmed}/room`;
    }

    on(event, fn) {
      if (this.listeners[event]) this.listeners[event].push(fn);
    }

    _emit(event, payload) {
      (this.listeners[event] || []).forEach((fn) => fn(payload));
    }

    connect({ roomCode, playerName, avatar, isHost }) {
      const code = String(roomCode || '').trim();
      if (!MultiplayerClient.isValidRoomCode(code)) {
        this._emit('status', {
          type: 'error',
          message: '房號必須為 4 碼數字（例如 0482）。',
        });
        return false;
      }

      const base = MultiplayerClient.getWorkerRoomBaseUrl();

      // Reset prior connection without clearing session if reconnecting to the same room
      const sameRoom = this.roomCode === code;
      this.disconnect({ clearSession: !sameRoom, silent: true });

      this.roomCode = code;
      this.isHost = Boolean(isHost);

      const params = new URLSearchParams({
        name: (playerName || '玩家').trim().slice(0, 12),
        avatar: (avatar || '🎭').trim().slice(0, 8),
      });
      if (sameRoom && this.playerId && this.reconnectToken) {
        params.set('playerId', this.playerId);
        params.set('token', this.reconnectToken);
      }

      const wsUrl = `${base}/${encodeURIComponent(code)}?${params.toString()}`;

      try {
        this._intentionalClose = false;
        this._emit('status', { type: 'connecting', message: `正在連線至房間 ${code}…` });
        const ws = new WebSocket(wsUrl);
        this.ws = ws;

        ws.addEventListener('open', () => {
          if (this.ws !== ws) return;
          this.connected = true;
          this._startPing();
          this._emit('status', {
            type: 'connected',
            message: `已連線至房間 ${code}，同步房內狀態中…`,
          });
        });

        ws.addEventListener('message', (evt) => {
          if (this.ws !== ws) return;
          try {
            const msg = JSON.parse(evt.data);
            if (msg && msg.type === 'WELCOME' && msg.payload) {
              this.playerId = msg.payload.playerId || this.playerId;
              this.reconnectToken = msg.payload.reconnectToken || this.reconnectToken;
              if (msg.payload.roomCode) this.roomCode = msg.payload.roomCode;
            }
            if (msg && msg.type === 'PONG') return;
            this._emit('message', msg);
          } catch (_) {}
        });

        ws.addEventListener('error', () => {
          if (this.ws !== ws) return;
          this._emit('status', {
            type: 'error',
            message: '暫時無法連線至對戰伺服器，請稍後重試或先以 AI 補位開局。',
          });
        });

        ws.addEventListener('close', (evt) => {
          if (this.ws !== ws) return;
          this._stopPing();
          this.connected = false;
          this.ws = null;
          if (!this._intentionalClose) {
            this._emit('status', {
              type: 'disconnected',
              message: evt.reason
                ? `已與房間斷開連線（${evt.reason}）`
                : `已與房間 ${code} 斷開連線。`,
            });
            this._emit('close', { code: evt.code, reason: evt.reason });
          }
        });

        return true;
      } catch (err) {
        this._emit('status', {
          type: 'error',
          message: `連線初始化失敗：${err.message}`,
        });
        return false;
      }
    }

    _startPing() {
      this._stopPing();
      this._pingTimer = setInterval(() => {
        this.send('PING', {});
      }, PING_INTERVAL_MS);
    }

    _stopPing() {
      if (this._pingTimer) {
        clearInterval(this._pingTimer);
        this._pingTimer = null;
      }
    }

    send(type, payload = {}) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type, payload, ts: Date.now() }));
        return true;
      }
      return false;
    }

    startGame() {
      return this.send('START_GAME', {});
    }

    playCards(cardIds) {
      return this.send('PLAY_CARDS', { cardIds });
    }

    useSkill(cardId, targetId = null) {
      const payload = { cardId };
      if (targetId) payload.targetId = targetId;
      return this.send('USE_SKILL', payload);
    }

    challenge() {
      return this.send('CHALLENGE', {});
    }

    updateProfile(name, avatar) {
      return this.send('UPDATE_PROFILE', { name, avatar });
    }

    disconnect({ clearSession = true, silent = false } = {}) {
      this._stopPing();
      this._intentionalClose = true;
      if (this.ws) {
        const old = this.ws;
        this.ws = null;
        try {
          old.close(1000, 'Client left room');
        } catch (_) {}
      }
      this.connected = false;
      if (clearSession) {
        this.playerId = null;
        this.reconnectToken = null;
        this.roomCode = null;
      }
      if (!silent) {
        this._emit('status', { type: 'idle', message: '已離開房間。' });
      }
    }
  }

  MultiplayerClient.DEFAULT_WORKER_URL = DEFAULT_WORKER_URL;
  window.MultiplayerClient = MultiplayerClient;
})();
