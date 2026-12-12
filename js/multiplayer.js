/**
 * 🌐 MultiplayerClient — Room code generator & WebSocket / Cloudflare Durable Objects interface.
 */
(function () {
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  class MultiplayerClient {
    constructor() {
      this.ws = null;
      this.roomCode = null;
      this.isHost = false;
      this.connected = false;
      this.listeners = { status: [], message: [] };
    }

    static generateRoomCode() {
      let code = '';
      for (let i = 0; i < 4; i++) {
        code += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
      }
      return code;
    }

    on(event, fn) {
      if (this.listeners[event]) this.listeners[event].push(fn);
    }

    _emit(event, payload) {
      (this.listeners[event] || []).forEach((fn) => fn(payload));
    }

    connect({ endpoint, roomCode, playerName, avatar, isHost }) {
      this.disconnect();
      this.roomCode = roomCode.toUpperCase();
      this.isHost = Boolean(isHost);

      if (!endpoint || !endpoint.trim()) {
        this._emit('status', {
          type: 'standby',
          message: `房號 ${this.roomCode} 已就緒！目前為離線模式（尚未設定 Durable Objects / WebSocket 伺服器位址），可點擊「以 AI 補位開局」立即體驗牌局。`,
        });
        return false;
      }

      const base = endpoint.trim().replace(/\/+$/, '');
      const url = `${base}/${encodeURIComponent(this.roomCode)}?name=${encodeURIComponent(playerName)}&avatar=${encodeURIComponent(avatar)}&host=${this.isHost ? '1' : '0'}`;

      try {
        this._emit('status', { type: 'connecting', message: `正在連線至房間 ${this.roomCode}…` });
        this.ws = new WebSocket(url);

        this.ws.addEventListener('open', () => {
          this.connected = true;
          this._emit('status', { type: 'connected', message: `已連線至房間 ${this.roomCode}，等待玩家加入…` });
          this.send('JOIN_ROOM', { roomCode: this.roomCode, playerName, avatar, isHost: this.isHost });
        });

        this.ws.addEventListener('message', (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            this._emit('message', msg);
          } catch (_) {}
        });

        this.ws.addEventListener('error', () => {
          this._emit('status', {
            type: 'error',
            message: `無法連線至伺服器（請確認 WebSocket / Durable Objects 位址）。仍可使用「以 AI 補位開局」立即遊玩。`,
          });
        });

        this.ws.addEventListener('close', () => {
          this.connected = false;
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

    send(type, payload) {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type, payload, ts: Date.now() }));
        return true;
      }
      return false;
    }

    disconnect() {
      if (this.ws) {
        try {
          this.ws.close();
        } catch (_) {}
        this.ws = null;
      }
      this.connected = false;
    }
  }

  window.MultiplayerClient = MultiplayerClient;
})();
