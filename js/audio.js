/**
 * 🎵 AudioManager — Supports /audio/*.mp3 with smooth fade transitions
 * and automatic Web Audio API procedural fallback when MP3s are not present.
 */
(function () {
  const STORAGE_KEY = 'liars_deck_audio_v1';

  const AUDIO_PATHS = {
    bgm: {
      lobby: './audio/bgm_lobby.mp3',
      game: './audio/bgm_game.mp3',
    },
    sfx: {
      card_deal: './audio/sfx/card_deal.mp3',
      card_place: './audio/sfx/card_place.mp3',
      button_catch: './audio/sfx/button_catch.mp3',
      damage: './audio/sfx/damage.mp3',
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
      this.currentBgmKey = 'lobby';
      this.bgmElements = {};
      this.bgmFileAvailable = { lobby: null, game: null };
      this.sfxFileAvailable = {};
      this.sfxElements = {};

      // Procedural ambient BGM timer
      this._synthTimer = null;
      this._synthGain = null;
      this._synthStep = 0;
      this._fadeRaf = null;

      this._bindFirstInteraction();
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

    _bindFirstInteraction() {
      const unlockHandler = () => {
        if (this.unlocked) return;
        this.unlock();
        window.removeEventListener('pointerdown', unlockHandler);
        window.removeEventListener('keydown', unlockHandler);
      };
      window.addEventListener('pointerdown', unlockHandler, { passive: true });
      window.addEventListener('keydown', unlockHandler, { passive: true });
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

    unlock() {
      this.unlocked = true;
      this._ensureContext();
      this.playBgm(this.currentBgmKey);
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
      const activeEl = this.bgmElements[this.currentBgmKey];
      if (activeEl && !activeEl.paused) {
        activeEl.volume = target;
      }
      if (this._synthGain && this.ctx) {
        this._synthGain.gain.setTargetAtTime(target * 0.14, this.ctx.currentTime, 0.06);
      }
    }

    async _checkAsset(url) {
      try {
        const res = await fetch(url, { method: 'HEAD' });
        const ct = res.headers.get('content-type') || '';
        return res.ok && !ct.includes('text/html');
      } catch (_) {
        return false;
      }
    }

    async playBgm(key) {
      const prevKey = this.currentBgmKey;
      this.currentBgmKey = key;
      if (!this.unlocked) return;

      const url = AUDIO_PATHS.bgm[key];
      if (!url) return;

      if (this.bgmFileAvailable[key] === null) {
        this.bgmFileAvailable[key] = await this._checkAsset(url);
      }

      // Stop previous BGM gracefully
      if (prevKey !== key && this.bgmElements[prevKey]) {
        this._fadeElement(this.bgmElements[prevKey], 0, 550, true);
      }

      if (this.bgmFileAvailable[key]) {
        this._stopSynthBgm();
        let el = this.bgmElements[key];
        if (!el) {
          el = new Audio(url);
          el.loop = true;
          el.preload = 'auto';
          this.bgmElements[key] = el;
        }
        el.volume = 0;
        el.play()
          .then(() => {
            this._fadeElement(el, this._effectiveBgmVolume(), 650, false);
          })
          .catch(() => {
            this._startSynthBgm(key);
          });
      } else {
        // Use subtle synthesized tabletop ambiance
        this._startSynthBgm(key);
      }
    }

    _fadeElement(el, targetVol, durationMs, pauseAfter) {
      const startVol = el.volume;
      const startTime = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - startTime) / durationMs);
        el.volume = Math.max(0, Math.min(1, startVol + (targetVol - startVol) * t));
        if (t < 1) {
          requestAnimationFrame(step);
        } else if (pauseAfter) {
          el.pause();
        }
      };
      requestAnimationFrame(step);
    }

    _stopSynthBgm() {
      if (this._synthTimer) {
        clearInterval(this._synthTimer);
        this._synthTimer = null;
      }
      if (this._synthGain && this.ctx) {
        try {
          this._synthGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.15);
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

      // Calm jazz-like tabletop chord progressions (Hz)
      const lobbyChords = [
        [220.0, 261.63, 329.63, 392.0], // Am7
        [174.61, 220.0, 261.63, 329.63], // Fmaj7
        [196.0, 246.94, 293.66, 349.23], // G7
        [164.81, 196.0, 246.94, 293.66], // Em7
      ];
      const gamePulse = [
        [146.83, 220.0, 261.63], // Dm
        [130.81, 196.0, 246.94], // C/E feel
        [116.54, 174.61, 220.0], // Bbmaj7
        [110.0, 164.81, 220.0],  // A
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

    async playSfx(name) {
      const vol = this._effectiveSfxVolume();
      if (vol <= 0.001) return;

      const url = AUDIO_PATHS.sfx[name];
      if (url) {
        if (this.sfxFileAvailable[name] === undefined) {
          this.sfxFileAvailable[name] = await this._checkAsset(url);
        }
        if (this.sfxFileAvailable[name]) {
          try {
            const el = new Audio(url);
            el.volume = vol;
            el.play().catch(() => this._playSynthSfx(name, vol));
            return;
          } catch (_) {}
        }
      }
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
