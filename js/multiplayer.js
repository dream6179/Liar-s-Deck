/**
 * 🌐 MultiplayerClient — 4-digit numeric room code generator & WebSocket client
 * for Cloudflare Workers + Durable Objects (liarsdeck-worker / LiarsDeckRoom).
 */
(function () {
  const ENDPOINT_STORAGE_KEY = 'liars_deck_ws_endpoint_v1';
  const DEFAULT_ENDPOINT = 'wss://liarsdeck-worker.zhtttttt.workers.dev';
  const PING_INTERVAL_MS = 25_000;

  class MultiplayerClient {
    constructor() {
      this.ws = null;
      this.roomCode = null;
      this.endpoint = this._loadSavedEndpoint();
      this.isHost = false;
      this.connected = false;
      this.playerId = null;
      this.reconnectToken = null;
      this._pingTimer = null;
      this._intentionalClose = false;
      this.listeners = { status: [], message: [], close: [] };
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

    /**
     * Normalize user-supplied Worker URL into a clean ws(s)://.../room base URL.
     */
    static normalizeEndpoint(raw) {
      if (!raw || typeof raw !== 'string') return '';
      let trimmed = raw.trim().replace(/\/+$/, '');
      if (!trimmed) return '';

      if (trimmed.startsWith('https://')) {
        trimmed = 'wss://' + trimmed.slice('https://'.length);
      } else if (trimmed.startsWith('http://')) {
        trimmed = 'ws://' + trimmed.slice('http://'.length);
      } else if (!trimmed.startsWith('wss://') && !trimmed.startsWith('ws://')) {
        trimmed = 'wss://' + trimmed;
      }

      if (!/\/(?:room|ws)$/i.test(trimmed)) {
        trimmed += '/room';
      }
      return trimmed;
    }

    _loadSavedEndpoint() {
      try {
        const saved = (localStorage.getItem(ENDPOINT_STORAGE_KEY) || '').trim();
        if (saved) return saved;
      } catch (_) {}
      return DEFAULT_ENDPOINT;
    }

    saveEndpoint(raw) {
      const cleaned = (raw || '').trim();
      this.endpoint = cleaned || DEFAULT_ENDPOINT;
      try {
        localStorage.setItem(ENDPOINT_STORAGE_KEY, this.endpoint);
      } catch (_) {}
    }

    on(event, fn) {
      if (this.listeners[event]) this.listeners[event].push(fn);
    }

    _emit(event, payload) {
      (this.listeners[event] || []).forEach((fn) => fn(payload));
    }

    connect({ endpoint, roomCode, playerName, avatar, isHost }) {
      const code = String(roomCode || '').trim();
      if (!MultiplayerClient.isValidRoomCode(code)) {
        this._emit('status', {
          type: 'error',
          message: '房號必須為 4 碼數字（例如 0482）。',
        });
        return false;
      }

      const rawEndpoint =
        endpoint !== undefined && String(endpoint).trim()
          ? String(endpoint).trim()
          : this.endpoint || DEFAULT_ENDPOINT;
      this.saveEndpoint(rawEndpoint);
      const base = MultiplayerClient.normalizeEndpoint(this.endpoint);

      // Reset prior connection without clearing session if reconnecting to the same room
      const sameRoom = this.roomCode === code;
      this.disconnect({ clearSession: !sameRoom, silent: true });

      this.roomCode = code;
      this.isHost = Boolean(isHost);

      if (!base) {
        this._emit('status', {
          type: 'standby',
          message: `房號 ${code} 已產生！請填入 Cloudflare Worker 位址（如 wss://liarsdeck-worker.你的子網域.workers.dev）即可連線，或點「以 AI 補位開局」單機遊玩。`,
        });
        return false;
      }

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
            message: `無法連線至伺服器（請確認 Worker 位址是否正確並已部署）。仍可使用「以 AI 補位開局」遊玩。`,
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

  window.MultiplayerClient = MultiplayerClient;
})();
