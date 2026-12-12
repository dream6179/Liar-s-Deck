/**
 * 🎵 AudioManager — Single DOM <audio id="bgm-player"> engine for zero-overlap
 * Lobby & Game BGM playback with preserved mobile/iOS gesture unlock,
 * automatic gesture recovery, live status reporting, and Web Audio SFX.
 */
(function () {
  const STORAGE_KEY = 'liars_deck_audio_v1';

  const BGM_URLS = {
    lobby: './audio/bgm_lobby.mp3?v=4',
    game: './audio/bgm_game.mp3?v=4',
  };

  const BGM_LABELS = {
    lobby: '大廳音樂（bgm_lobby.mp3）',
    game: '遊戲音樂（bgm_game.mp3）',
  };

  class AudioManager {
    constructor() {
      const saved = this._loadPrefs();
      this.bgmVolume = saved.bgmVolume;
      this.sfxVolume = saved.sfxVolume;
      this.muted = saved.muted;

      this.ctx = null;
      this.currentBgmKey = null;
      this.loadedKey = null;
      this.statusListeners = [];
      this.lastStatusText = '🎵 音樂狀態：待機中（點擊畫面按鈕後啟動）';

      // Reuse the single DOM <audio id="bgm-player"> element (or create one if missing)
      const domEl = typeof document !== 'undefined' ? document.getElementById('bgm-player') : null;
      this.bgmEl = domEl || new Audio();
      this.bgmEl.loop = true;
      this.bgmEl.preload = 'none';
      this.bgmEl.volume = this._effectiveBgmVolume();
      this.bgmEl.muted = this.muted;

      this.bgmEl.addEventListener('playing', () => {
        const label = BGM_LABELS[this.currentBgmKey] || '';
        this._emitStatus(`🎵 音樂狀態：播放中 — ${label}`);
      });

      this.bgmEl.addEventListener('pause', () => {
        if (this.currentBgmKey) {
          const label = BGM_LABELS[this.currentBgmKey] || '';
          this._emitStatus(`⏸️ 音樂狀態：已暫停 — ${label}`);
        }
      });

      this.bgmEl.addEventListener('error', () => {
        const code = this.bgmEl.error ? this.bgmEl.error.code : 'unknown';
        const label = BGM_LABELS[this.currentBgmKey] || this.currentBgmKey || 'BGM';
        console.warn(`[AudioManager] ${label} error code=${code}`);
        this._emitStatus(`⚠️ 音樂載入異常（code=${code}）— 下次點擊將自動重試`);
      });

      // Automatic recovery: if a track was requested (currentBgmKey !== null)
      // but got blocked/aborted/suspended by the browser, resume on the next user tap/click.
      if (typeof document !== 'undefined') {
        document.addEventListener('click', () => {
          if (this.currentBgmKey && this.bgmEl.paused && !this.muted && this.bgmVolume > 0) {
            this._attemptPlay(this.currentBgmKey);
          }
        });
      }
    }

    onStatus(fn) {
      this.statusListeners.push(fn);
      fn(this.lastStatusText);
    }

    _emitStatus(text) {
      this.lastStatusText = text;
      this.statusListeners.forEach((fn) => fn(text));
    }

    _loadPrefs() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return {
            bgmVolume: typeof parsed.bgmVolume === 'number' ? parsed.bgmVolume : 0.5,
            sfxVolume: typeof parsed.sfxVolume === 'number' ? parsed.sfxVolume : 0.8,
            muted: Boolean(parsed.muted),
          };
        }
      } catch (_) {}
      return { bgmVolume: 0.5, sfxVolume: 0.8, muted: false };
    }

    _savePrefs() {
      try {
        localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({
            bgmVolume: this.bgmVolume,
            sfxVolume: this.sfxVolume,
            muted: this.muted,
          })
        );
      } catch (_) {}
    }

    _ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    setBgmVolume(val) {
      this.bgmVolume = Math.max(0, Math.min(1, Number(val)));
      this._savePrefs();
      this._applyVolumes();
      if (this.currentBgmKey && this.bgmEl.paused && !this.muted && this.bgmVolume > 0) {
        this._attemptPlay(this.currentBgmKey);
      }
    }

    setSfxVolume(val) {
      this.sfxVolume = Math.max(0, Math.min(1, Number(val)));
      this._savePrefs();
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      this._savePrefs();
      this._applyVolumes();
      if (this.muted) {
        this._emitStatus('🔇 音樂狀態：已靜音');
      } else if (this.currentBgmKey) {
        if (this.bgmEl.paused && this.bgmVolume > 0) {
          this._attemptPlay(this.currentBgmKey);
        } else {
          const label = BGM_LABELS[this.currentBgmKey] || '';
          this._emitStatus(`🎵 音樂狀態：播放中 — ${label}`);
        }
      }
    }

    toggleMute() {
      this.setMuted(!this.muted);
      return this.muted;
    }

    _effectiveBgmVolume() {
      return this.muted ? 0 : this.bgmVolume;
    }

    _effectiveSfxVolume() {
      return this.muted ? 0 : this.sfxVolume;
    }

    _applyVolumes() {
      this.bgmEl.muted = this.muted;
      this.bgmEl.volume = this._effectiveBgmVolume();
    }

    stopAllBgm() {
      this.bgmEl.pause();
      if (this.bgmEl.readyState >= 1 && this.bgmEl.currentTime > 0) {
        try {
          this.bgmEl.currentTime = 0;
        } catch (_) {}
      }
      this.currentBgmKey = null;
      this._emitStatus('⏹️ 音樂狀態：已停止');
    }

    /**
     * Switch to and play 'lobby' or 'game' BGM synchronously inside the user gesture.
     * Single <audio> element guarantees zero overlap and resets previous track cleanly.
     */
    playBgm(key, { restart = false } = {}) {
      const url = BGM_URLS[key];
      if (!url) return;

      this._ensureContext();

      const isSwitching = this.loadedKey !== key;
      this.currentBgmKey = key;

      this.bgmEl.loop = true;
      this.bgmEl.muted = this.muted;
      this.bgmEl.volume = this._effectiveBgmVolume();

      // If switching tracks, or element previously errored, pause + reset + swap src cleanly
      if (isSwitching || this.bgmEl.error) {
        this.bgmEl.pause();
        if (this.bgmEl.readyState >= 1 && this.bgmEl.currentTime > 0) {
          try {
            this.bgmEl.currentTime = 0;
          } catch (_) {}
        }
        this.bgmEl.src = url;
        this.loadedKey = key;
      } else if (restart && this.bgmEl.readyState >= 1) {
        try {
          this.bgmEl.currentTime = 0;
        } catch (_) {}
      }

      if (this.bgmEl.paused || isSwitching || restart) {
        this._attemptPlay(key);
      }
    }

    _attemptPlay(key) {
      const label = BGM_LABELS[key] || key;
      this._emitStatus(`⏳ 音樂狀態：載入中 — ${label}`);

      const playPromise = this.bgmEl.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (this.currentBgmKey !== key) return;
          const name = err && err.name ? err.name : 'Error';
          if (name === 'AbortError') return;
          console.warn(`[AudioManager] play("${key}") rejected: ${name}`, err);
          if (name === 'NotAllowedError') {
            this._emitStatus(`⚠️ 瀏覽器攔截自動播放（${label}），再點擊畫面任意處即會播放`);
          } else {
            this._emitStatus(`⚠️ 播放失敗（${name}）— 下次點擊將自動重試`);
          }
        });
      }
    }

    playSfx(name) {
      const vol = this._effectiveSfxVolume();
      if (vol <= 0.001) return;
      this._playSynthSfx(name, vol);
    }

    _playSynthSfx(name, vol) {
      const ctx = this._ensureContext();
      if (!ctx) return;
      const now = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.value = vol * 0.35;
      master.connect(ctx.destination);

      if (name === 'card_deal') {
        this._noiseBurst(ctx, master, now, 0.06, 1800, 0.55);
      } else if (name === 'card_place') {
        this._noiseBurst(ctx, master, now, 0.05, 950, 0.45);
        this._tone(ctx, master, 'triangle', 160, 88, now, 0.09, 0.55);
      } else if (name === 'button_catch') {
        this._tone(ctx, master, 'sawtooth', 520, 440, now, 0.14, 0.35);
        this._tone(ctx, master, 'triangle', 780, 620, now + 0.06, 0.22, 0.38);
      } else if (name === 'damage') {
        this._tone(ctx, master, 'sawtooth', 175, 58, now, 0.32, 0.65);
        this._noiseBurst(ctx, master, now, 0.14, 420, 0.5);
      } else if (name === 'tick') {
        this._tone(ctx, master, 'sine', 880, 760, now, 0.04, 0.18);
      } else if (name === 'skill') {
        this._tone(ctx, master, 'sine', 523.25, 659.25, now, 0.16, 0.32);
        this._tone(ctx, master, 'sine', 659.25, 783.99, now + 0.1, 0.22, 0.3);
      } else if (name === 'safe') {
        this._tone(ctx, master, 'triangle', 392.0, 523.25, now, 0.18, 0.3);
        this._tone(ctx, master, 'sine', 523.25, 659.25, now + 0.08, 0.24, 0.28);
      } else if (name === 'win') {
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
          this._tone(ctx, master, 'triangle', f, f, now + i * 0.09, 0.28, 0.3);
        });
      }
    }

    _tone(ctx, dest, type, freqStart, freqEnd, startTime, duration, peak) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, startTime);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
      }
      g.gain.setValueAtTime(0.0001, startTime);
      g.gain.linearRampToValueAtTime(peak, startTime + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      osc.connect(g);
      g.connect(dest);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.02);
    }

    _noiseBurst(ctx, dest, startTime, duration, filterFreq, peak) {
      const len = Math.max(1, Math.floor(ctx.sampleRate * duration));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * (1 - i / len);
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;

      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(filterFreq, startTime);

      const g = ctx.createGain();
      g.gain.setValueAtTime(peak, startTime);
      g.gain.exponentialRampToValueAtTime(0.001, startTime + duration);

      src.connect(filter);
      filter.connect(g);
      g.connect(dest);
      src.start(startTime);
    }
  }

  window.AudioManager = AudioManager;
})();
