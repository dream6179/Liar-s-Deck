/**
 * 🎵 AudioManager — Reliable MP3 playback for Lobby & Game BGM with synchronous
 * gesture unlock, safe readyState-guarded seeks, automatic transient-error retry,
 * strict non-overlapping track switching, live volume sync, and Web Audio SFX.
 */
(function () {
  const STORAGE_KEY = 'liars_deck_audio_v1';

  const AUDIO_PATHS = {
    bgm: {
      lobby: '/audio/bgm_lobby.mp3?v=3',
      game: '/audio/bgm_game.mp3?v=3',
    },
    sfx: {
      card_deal: '/audio/sfx/card_deal.mp3',
      card_place: '/audio/sfx/card_place.mp3',
      button_catch: '/audio/sfx/button_catch.mp3',
      damage: '/audio/sfx/damage.mp3',
    },
  };

  class AudioManager {
    constructor() {
      const saved = this._loadPrefs();
      this.bgmVolume = saved.bgmVolume;
      this.sfxVolume = saved.sfxVolume;
      this.muted = saved.muted;

      this.unlocked = false;
      this.ctx = null;
      this.currentBgmKey = null;

      // Pre-create dedicated Audio elements with metadata preload so play() runs synchronously inside gestures
      this.bgmElements = {};
      this.bgmRetryCount = { lobby: 0, game: 0 };
      Object.entries(AUDIO_PATHS.bgm).forEach(([key, src]) => {
        this.bgmElements[key] = this._createBgmElement(key, src);
      });

      // Procedural fallback BGM (used only if an MP3 repeatedly fails to load/decode)
      this._synthTimer = null;
      this._synthGain = null;
      this._synthStep = 0;
    }

    _createBgmElement(key, src) {
      const el = new Audio();
      el.loop = true;
      el.preload = 'metadata';
      el.volume = this._effectiveBgmVolume();
      el.src = src;

      el.addEventListener('playing', () => {
        this.bgmRetryCount[key] = 0;
        this._stopSynthBgm();
      });

      el.addEventListener('error', () => {
        const code = el.error ? el.error.code : 'unknown';
        console.warn(`[AudioManager] BGM "${key}" load error (code=${code})`);
      });

      return el;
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
    }

    setSfxVolume(val) {
      this.sfxVolume = Math.max(0, Math.min(1, Number(val)));
      this._savePrefs();
    }

    setMuted(muted) {
      this.muted = Boolean(muted);
      this._savePrefs();
      this._applyVolumes();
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
      const target = this._effectiveBgmVolume();
      Object.values(this.bgmElements).forEach((el) => {
        el.volume = target;
      });
      if (this._synthGain && this.ctx) {
        this._synthGain.gain.setTargetAtTime(Math.max(0.0001, target * 0.14), this.ctx.currentTime, 0.05);
      }
    }

    _safeResetTime(el) {
      // Only seek when media metadata is available and playback has moved past 0
      // (avoids aborting in-flight range fetches on Safari/iOS WebKit)
      if (el.readyState >= 1 && el.currentTime > 0) {
        try {
          el.currentTime = 0;
        } catch (_) {}
      }
    }

    /**
     * Immediately pause and rewind every BGM track except keepKey (if any).
     */
    _stopOtherBgm(keepKey = null) {
      Object.entries(this.bgmElements).forEach(([k, el]) => {
        if (k !== keepKey) {
          el.pause();
          this._safeResetTime(el);
        }
      });
      this._stopSynthBgm();
    }

    stopAllBgm() {
      this._stopOtherBgm(null);
      this.currentBgmKey = null;
    }

    /**
     * Unlock audio and play the requested BGM ('lobby' or 'game') synchronously.
     * Always pauses & resets the other track to prevent overlap.
     */
    playBgm(key, { restart = false } = {}) {
      let el = this.bgmElements[key];
      if (!el) return;

      this.unlocked = true;
      this._ensureContext();

      const isSwitching = this.currentBgmKey !== key;
      this.currentBgmKey = key;

      // Always stop and reset the other BGM track first to prevent any overlap
      this._stopOtherBgm(key);

      // Recover automatically if a prior transient network/media error left el.error set
      if (el.error || el.networkState === 3 /* NETWORK_NO_SOURCE */) {
        el.src = AUDIO_PATHS.bgm[key];
        el.load();
      }

      el.loop = true;
      el.volume = this._effectiveBgmVolume();

      if (isSwitching || restart) {
        this._safeResetTime(el);
      }

      if (el.paused || isSwitching || restart) {
        const playPromise = el.play();
        if (playPromise && typeof playPromise.catch === 'function') {
          playPromise.catch((err) => {
            if (err && err.name === 'NotAllowedError') {
              this.unlocked = false;
              return;
            }
            if (err && err.name === 'AbortError') return;
            if (this.currentBgmKey !== key) return;

            // Retry once cleanly by reloading the MP3 before ever falling back to synth
            if (this.bgmRetryCount[key] < 1) {
              this.bgmRetryCount[key] += 1;
              const freshUrl = `${AUDIO_PATHS.bgm[key]}&r=${Date.now()}`;
              el.src = freshUrl;
              el.load();
              el.play().catch(() => {
                if (this.currentBgmKey === key) {
                  this._startSynthBgm(key);
                }
              });
              return;
            }

            this._startSynthBgm(key);
          });
        }
      }
    }

    _stopSynthBgm() {
      if (this._synthTimer) {
        clearInterval(this._synthTimer);
        this._synthTimer = null;
      }
      if (this._synthGain && this.ctx) {
        try {
          this._synthGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.12);
        } catch (_) {}
      }
    }

    _startSynthBgm(mode) {
      this._stopSynthBgm();
      const ctx = this._ensureContext();
      if (!ctx) return;

      this._synthGain = ctx.createGain();
      this._synthGain.gain.value = Math.max(0.0001, this._effectiveBgmVolume() * 0.14);
      this._synthGain.connect(ctx.destination);

      const lobbyChords = [
        [220.0, 261.63, 329.63, 392.0],
        [174.61, 220.0, 261.63, 329.63],
        [196.0, 246.94, 293.66, 349.23],
        [164.81, 196.0, 246.94, 293.66],
      ];
      const gamePulse = [
        [146.83, 220.0, 261.63],
        [130.81, 196.0, 246.94],
        [116.54, 174.61, 220.0],
        [110.0, 164.81, 220.0],
      ];

      this._synthStep = 0;
      const playBar = () => {
        if (!this.ctx || this.ctx.state !== 'running') return;
        const vol = this._effectiveBgmVolume();
        if (vol <= 0.001) return;

        const now = this.ctx.currentTime;
        const seq = mode === 'game' ? gamePulse : lobbyChords;
        const chord = seq[this._synthStep % seq.length];
        this._synthStep++;

        const dur = mode === 'game' ? 2.2 : 3.2;
        chord.forEach((freq, idx) => {
          const osc = this.ctx.createOscillator();
          const g = this.ctx.createGain();
          osc.type = idx === 0 ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(freq, now);

          g.gain.setValueAtTime(0.0001, now);
          g.gain.exponentialRampToValueAtTime(idx === 0 ? 0.24 : 0.12, now + 0.18);
          g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

          osc.connect(g);
          g.connect(this._synthGain);
          osc.start(now);
          osc.stop(now + dur + 0.05);
        });
      };

      playBar();
      this._synthTimer = setInterval(playBar, mode === 'game' ? 2400 : 3400);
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
