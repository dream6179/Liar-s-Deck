/**
 * 🃏 精簡版吹牛牌（Liar's Deck）— Core Game Engine & UI Controller
 */
(function () {
  const TARGET_RANKS = ['A', 'K', 'Q'];
  const PLAYER_AVATARS = ['🎭', '🧑', '😎', '🐱', '🐼', '🦁', '🐸', '🦊'];
  const MAX_HP = 3;
  const HAND_SIZE = 5;
  const TURN_SECONDS_NORMAL = 15;
  const TURN_SECONDS_BOOMERANG = 8;
  const CHALLENGE_SECONDS = 6;
  const SPYGLASS_SECONDS = 4;

  const RANK_META = {
    A: { label: 'A', emoji: '♠️', tag: '基礎牌', red: false },
    K: { label: 'K', emoji: '👑', tag: '基礎牌', red: false },
    Q: { label: 'Q', emoji: '💎', tag: '基礎牌', red: true },
    JOKER: { label: 'JOKER', emoji: '🃏', tag: '萬用真牌', red: false },
    SPY: { label: '透視', emoji: '🕵️', tag: '功能・假牌', red: false },
    BOOM: { label: '反轉', emoji: '🔄', tag: '功能・假牌', red: false },
    BOMB: { label: '炸彈', emoji: '💣', tag: '扣2HP・假牌', red: true },
  };

  function isTruthCard(card, targetRank) {
    return card.kind === 'joker' || (card.kind === 'base' && card.rank === targetRank);
  }

  function createDeck() {
    const cards = [];
    let uid = 1;
    const add = (kind, rank, count) => {
      for (let i = 0; i < count; i++) {
        cards.push({ id: `c${uid++}`, kind, rank });
      }
    };
    add('base', 'A', 6);
    add('base', 'K', 6);
    add('base', 'Q', 6);
    add('joker', 'JOKER', 2);
    add('spyglass', 'SPY', 2);
    add('boomerang', 'BOOM', 1);
    add('bomb', 'BOMB', 1);
    return shuffle(cards);
  }

  function shuffle(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  class LiarsDeckApp {
    constructor() {
      this.audio = new window.AudioManager();
      this.ai = new window.AIController();
      this.mp = new window.MultiplayerClient();

      this.playerAvatarIdx = 0;
      this.playerName = '你';
      this.deferredInstallPrompt = null;
      this.isPwaInstalled =
        window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

      this.gameSessionId = 0;
      this.activeTimers = new Set();
      this.activeIntervals = new Set();
      this.turnTimerInterval = null;
      this.turnRemainingMs = 0;
      this.turnTotalMs = TURN_SECONDS_NORMAL * 1000;
      this.turnPaused = false;
      this.challengeInterval = null;
      this.peekInterval = null;
      this.fastForward = false;

      this.state = null;
      this.selectedCardIds = new Set();
      this.lastResultText = '';

      // Online Durable Objects multiplayer state
      this.isOnlineMode = false;
      this.onlineHand = [];
      this.onlineRoomState = null;
      this.onlineClockOffsetMs = 0;
      this.onlineDeadlineInterval = null;
      this.onlineSpeechByPlayer = {};

      this._cacheDom();
      this._loadProfile();
      this._bindUiEvents();
      this._initPwa();
      this._syncAudioUi();
      this._initMultiplayerDefaults();
      if (this.dom.bgmStatusNote && typeof this.audio.onStatus === 'function') {
        this.audio.onStatus((text) => {
          this.dom.bgmStatusNote.textContent = text;
        });
      }
    }

    _cacheDom() {
      this.dom = {
        screenLobby: document.getElementById('screen-lobby'),
        screenGame: document.getElementById('screen-game'),

        // Lobby
        btnLobbyMute: document.getElementById('btn-lobby-mute'),
        lobbyMuteIcon: document.getElementById('lobby-mute-icon'),
        btnLobbySettings: document.getElementById('btn-lobby-settings'),
        btnSettingsBottom: document.getElementById('btn-settings-bottom'),
        btnAvatarCycle: document.getElementById('btn-avatar-cycle'),
        lobbyPlayerAvatar: document.getElementById('lobby-player-avatar'),
        inputPlayerName: document.getElementById('input-player-name'),
        btnStartGame: document.getElementById('btn-start-game'),
        btnMultiplayer: document.getElementById('btn-multiplayer'),
        btnHowToPlay: document.getElementById('btn-how-to-play'),

        // Game HUD
        btnBackLobby: document.getElementById('btn-back-lobby'),
        hudRound: document.getElementById('hud-round'),
        hudTargetCard: document.getElementById('hud-target-card'),
        hudDirection: document.getElementById('hud-direction'),
        hudDirectionArrow: document.getElementById('hud-direction-arrow'),
        hudDirectionText: document.getElementById('hud-direction-text'),
        btnGameRules: document.getElementById('btn-game-rules'),
        btnGameSettings: document.getElementById('btn-game-settings'),

        // Seats
        seats: [
          document.getElementById('seat-0'),
          document.getElementById('seat-1'),
          document.getElementById('seat-2'),
          document.getElementById('seat-3'),
        ],

        // Center Arena
        arenaStatusText: document.getElementById('arena-status-text'),
        pileDisplay: document.getElementById('pile-display'),
        pileCards: document.getElementById('pile-cards'),
        pileMeta: document.getElementById('pile-meta'),
        showdownReveal: document.getElementById('showdown-reveal'),
        showdownCards: document.getElementById('showdown-cards'),
        showdownVerdict: document.getElementById('showdown-verdict'),
        challengeBar: document.getElementById('challenge-bar'),
        challengeTimerFill: document.getElementById('challenge-timer-fill'),
        challengeSeconds: document.getElementById('challenge-seconds'),
        btnCatch: document.getElementById('btn-catch'),
        arenaLog: document.getElementById('arena-log'),

        // Human Console
        playerConsole: document.getElementById('player-console'),
        turnTimerPill: document.getElementById('turn-timer-pill'),
        turnTimerText: document.getElementById('turn-timer-text'),
        turnTimerFill: document.getElementById('turn-timer-fill'),
        btnUseSkill: document.getElementById('btn-use-skill'),
        btnSkillIcon: document.getElementById('btn-skill-icon'),
        btnSkillLabel: document.getElementById('btn-skill-label'),
        btnPlayCards: document.getElementById('btn-play-cards'),
        btnPlayLabel: document.getElementById('btn-play-label'),
        btnSpectateSkip: document.getElementById('btn-spectate-skip'),
        playerHandHint: document.getElementById('player-hand-hint'),
        playerHand: document.getElementById('player-hand'),

        // Modals
        modalSettings: document.getElementById('modal-settings'),
        modalRules: document.getElementById('modal-rules'),
        modalMultiplayer: document.getElementById('modal-multiplayer'),
        modalSpyglassPick: document.getElementById('modal-spyglass-pick'),
        modalSpyglassView: document.getElementById('modal-spyglass-view'),
        modalGameover: document.getElementById('modal-gameover'),

        // Settings controls
        sliderBgm: document.getElementById('slider-bgm'),
        valBgm: document.getElementById('val-bgm'),
        sliderSfx: document.getElementById('slider-sfx'),
        valSfx: document.getElementById('val-sfx'),
        toggleMute: document.getElementById('toggle-mute'),
        bgmStatusNote: document.getElementById('bgm-status-note'),
        btnInstallPwa: document.getElementById('btn-install-pwa'),
        installPwaText: document.getElementById('install-pwa-text'),
        installPwaStatus: document.getElementById('install-pwa-status'),
        btnShareGame: document.getElementById('btn-share-game'),

        // Spyglass
        spyglassTargetList: document.getElementById('spyglass-target-list'),
        spyglassViewDesc: document.getElementById('spyglass-view-desc'),
        spyglassCardsPreview: document.getElementById('spyglass-cards-preview'),
        peekCountdownBadge: document.getElementById('peek-countdown-badge'),
        peekProgressFill: document.getElementById('peek-progress-fill'),

        // Multiplayer
        mpTabsBar: document.getElementById('mp-tabs-bar'),
        mpSetupView: document.getElementById('mp-setup-view'),
        mpWaitingRoom: document.getElementById('mp-waiting-room'),
        mpLiveRoomCode: document.getElementById('mp-live-room-code'),
        btnMpLiveCopy: document.getElementById('btn-mp-live-copy'),
        btnMpLiveInvite: document.getElementById('btn-mp-live-invite'),
        mpRosterCount: document.getElementById('mp-roster-count'),
        mpRosterList: document.getElementById('mp-roster-list'),
        mpWaitingStatus: document.getElementById('mp-waiting-status'),
        btnMpStartOnline: document.getElementById('btn-mp-start-online'),
        btnMpLeaveRoom: document.getElementById('btn-mp-leave-room'),
        mpRoomCode: document.getElementById('mp-room-code'),
        btnMpGenerate: document.getElementById('btn-mp-generate'),
        btnMpCopyCode: document.getElementById('btn-mp-copy-code'),
        inputWsUrl: document.getElementById('input-ws-url'),
        mpCreateStatus: document.getElementById('mp-create-status'),
        btnMpHostConnect: document.getElementById('btn-mp-host-connect'),
        btnMpStartAiFill: document.getElementById('btn-mp-start-ai-fill'),
        inputJoinCode: document.getElementById('input-join-code'),
        mpJoinStatus: document.getElementById('mp-join-status'),
        btnMpJoinConnect: document.getElementById('btn-mp-join-connect'),

        // Gameover
        gameoverHeader: document.getElementById('gameover-header'),
        gameoverCrown: document.getElementById('gameover-crown'),
        gameoverBadge: document.getElementById('gameover-badge'),
        gameoverBanner: document.getElementById('gameover-banner'),
        gameoverChampion: document.getElementById('gameover-champion'),
        gameoverStatsBody: document.getElementById('gameover-stats-body'),
        gameoverAwards: document.getElementById('gameover-awards'),
        btnPlayAgain: document.getElementById('btn-play-again'),
        btnShareResult: document.getElementById('btn-share-result'),
        btnResultLobby: document.getElementById('btn-result-lobby'),

        toastContainer: document.getElementById('toast-container'),
      };
    }

    _loadProfile() {
      try {
        const saved = JSON.parse(localStorage.getItem('liars_deck_profile_v1') || '{}');
        if (typeof saved.avatarIdx === 'number') {
          this.playerAvatarIdx = saved.avatarIdx % PLAYER_AVATARS.length;
        }
        if (saved.name && typeof saved.name === 'string') {
          this.playerName = saved.name.slice(0, 10);
        }
      } catch (_) {}
      this.dom.lobbyPlayerAvatar.textContent = PLAYER_AVATARS[this.playerAvatarIdx];
      this.dom.inputPlayerName.value = this.playerName;
    }

    _saveProfile() {
      try {
        localStorage.setItem(
          'liars_deck_profile_v1',
          JSON.stringify({ avatarIdx: this.playerAvatarIdx, name: this.playerName })
        );
      } catch (_) {}
    }

    _bindUiEvents() {
      // First-interaction BGM split on Lobby:
      // - Clicking【開始遊戲】directly unlocks & plays game BGM (never starts lobby BGM first)
      // - Clicking any other Lobby button/input unlocks & plays lobby BGM
      this.dom.screenLobby.addEventListener('click', (e) => {
        const target = e.target.closest('button, input');
        if (!target || target.id === 'btn-start-game') return;
        this.audio.playBgm('lobby');
      });

      // Avatar & Name
      this.dom.btnAvatarCycle.addEventListener('click', () => {
        this.playerAvatarIdx = (this.playerAvatarIdx + 1) % PLAYER_AVATARS.length;
        this.dom.lobbyPlayerAvatar.textContent = PLAYER_AVATARS[this.playerAvatarIdx];
        this._saveProfile();
        this.audio.playSfx('card_deal');
      });

      this.dom.inputPlayerName.addEventListener('input', (e) => {
        this.playerName = e.target.value.trim() || '你';
        this._saveProfile();
      });

      // Lobby Navigation
      this.dom.btnStartGame.addEventListener('click', () => this.startNewGame());
      this.dom.btnMultiplayer.addEventListener('click', () => this._openMultiplayerModal());
      this.dom.btnHowToPlay.addEventListener('click', () => this._openModal(this.dom.modalRules));
      this.dom.btnLobbySettings.addEventListener('click', () => this._openModal(this.dom.modalSettings));
      this.dom.btnSettingsBottom.addEventListener('click', () => this._openModal(this.dom.modalSettings));
      this.dom.btnLobbyMute.addEventListener('click', () => {
        this.audio.toggleMute();
        this._syncAudioUi();
      });

      // In-Game Top HUD
      this.dom.btnBackLobby.addEventListener('click', () => this.returnToLobby());
      this.dom.btnGameRules.addEventListener('click', () => this._openModal(this.dom.modalRules));
      this.dom.btnGameSettings.addEventListener('click', () => this._openModal(this.dom.modalSettings));

      // In-Game Actions
      this.dom.btnPlayCards.addEventListener('click', () => this._onHumanPlayCards());
      this.dom.btnUseSkill.addEventListener('click', () => this._onHumanUseSkill());
      this.dom.btnCatch.addEventListener('click', () => this._onHumanChallenge());
      this.dom.btnSpectateSkip.addEventListener('click', () => this._fastResolveRemaining());

      // Settings Sliders & Toggles
      this.dom.sliderBgm.addEventListener('input', (e) => {
        const pct = Number(e.target.value);
        this.dom.valBgm.textContent = `${pct}%`;
        this.audio.setBgmVolume(pct / 100);
      });
      this.dom.sliderSfx.addEventListener('input', (e) => {
        const pct = Number(e.target.value);
        this.dom.valSfx.textContent = `${pct}%`;
        this.audio.setSfxVolume(pct / 100);
      });
      this.dom.sliderSfx.addEventListener('change', () => this.audio.playSfx('card_place'));
      this.dom.toggleMute.addEventListener('change', (e) => {
        this.audio.setMuted(e.target.checked);
        this._syncAudioUi();
      });

      // PWA Install & Share
      this.dom.btnInstallPwa.addEventListener('click', () => this._handleInstallPwa());
      this.dom.btnShareGame.addEventListener('click', () => this._shareGame());

      // Modal Close Buttons & Backdrop click
      document.querySelectorAll('[data-close-modal]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-close-modal');
          const el = document.getElementById(id);
          if (el) this._closeModal(el);
        });
      });

      [this.dom.modalSettings, this.dom.modalRules, this.dom.modalMultiplayer, this.dom.modalSpyglassPick].forEach(
        (backdrop) => {
          backdrop.addEventListener('click', (e) => {
            if (e.target === backdrop) this._closeModal(backdrop);
          });
        }
      );

      // Rules Tabs
      document.querySelectorAll('[data-tab]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
          const target = tabBtn.getAttribute('data-tab');
          document.querySelectorAll('[data-tab]').forEach((b) => {
            const active = b === tabBtn;
            b.classList.toggle('tab-btn--active', active);
            b.setAttribute('aria-selected', active ? 'true' : 'false');
          });
          document.querySelectorAll('.tab-panel').forEach((panel) => {
            const match = panel.id === `tab-${target}`;
            panel.hidden = !match;
            panel.classList.toggle('tab-panel--active', match);
          });
        });
      });

      // Multiplayer Modal Tabs & Controls
      document.querySelectorAll('[data-mp-tab]').forEach((tabBtn) => {
        tabBtn.addEventListener('click', () => {
          this._selectMpTab(tabBtn.getAttribute('data-mp-tab'));
        });
      });

      this.dom.inputWsUrl.addEventListener('change', () => {
        this.mp.saveEndpoint(this.dom.inputWsUrl.value);
      });

      // Restrict join code input to digits only
      this.dom.inputJoinCode.addEventListener('input', (e) => {
        e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
      });

      this.dom.btnMpGenerate.addEventListener('click', () => {
        const code = window.MultiplayerClient.generateRoomCode();
        this.dom.mpRoomCode.textContent = code;
        this.dom.btnMpCopyCode.disabled = false;
        this.dom.mpCreateStatus.textContent = `已產生 4 碼數字房號 ${code}，可複製分享給好友或直接連線。`;
        this.audio.playSfx('card_deal');
      });

      this.dom.btnMpCopyCode.addEventListener('click', () => {
        const code = this.dom.mpRoomCode.textContent;
        if (code && code !== '----') {
          this._copyText(code, `📋 已複製房號 ${code}！`);
        }
      });

      this.dom.btnMpHostConnect.addEventListener('click', () => {
        let code = this.dom.mpRoomCode.textContent;
        if (!window.MultiplayerClient.isValidRoomCode(code)) {
          code = window.MultiplayerClient.generateRoomCode();
          this.dom.mpRoomCode.textContent = code;
          this.dom.btnMpCopyCode.disabled = false;
        }
        this.mp.connect({
          endpoint: this.dom.inputWsUrl.value,
          roomCode: code,
          playerName: this.playerName,
          avatar: PLAYER_AVATARS[this.playerAvatarIdx],
          isHost: true,
        });
      });

      this.dom.btnMpStartAiFill.addEventListener('click', () => {
        const code = this.dom.mpRoomCode.textContent;
        if (this.mp.connected) this.mp.disconnect({ silent: true });
        this._setMpWaitingView(false);
        this._closeModal(this.dom.modalMultiplayer);
        this.startNewGame(window.MultiplayerClient.isValidRoomCode(code) ? code : null);
      });

      this.dom.btnMpJoinConnect.addEventListener('click', () => {
        const code = this.dom.inputJoinCode.value.replace(/\D/g, '').trim();
        this.dom.inputJoinCode.value = code;
        if (!window.MultiplayerClient.isValidRoomCode(code)) {
          this.dom.mpJoinStatus.textContent = '請輸入完整的 4 碼數字房號（例如 0482）。';
          return;
        }
        this.mp.connect({
          endpoint: this.dom.inputWsUrl.value,
          roomCode: code,
          playerName: this.playerName,
          avatar: PLAYER_AVATARS[this.playerAvatarIdx],
          isHost: false,
        });
      });

      // Live Waiting Room Controls
      this.dom.btnMpLiveCopy.addEventListener('click', () => {
        const code = this.mp.roomCode || this.dom.mpLiveRoomCode.textContent;
        if (code && code !== '----') {
          this._copyText(code, `📋 已複製房號 ${code}！`);
        }
      });

      this.dom.btnMpLiveInvite.addEventListener('click', () => {
        this._shareRoomInvite();
      });

      this.dom.btnMpStartOnline.addEventListener('click', () => {
        this.mp.startGame();
      });

      this.dom.btnMpLeaveRoom.addEventListener('click', () => {
        this._leaveOnlineRoom();
      });

      this.mp.on('status', (info) => {
        this.dom.mpCreateStatus.textContent = info.message;
        this.dom.mpJoinStatus.textContent = info.message;
        if (this.dom.mpWaitingStatus) {
          this.dom.mpWaitingStatus.textContent = info.message;
        }
      });

      this.mp.on('message', (msg) => {
        this._handleOnlineMessage(msg);
      });

      this.mp.on('close', (info) => {
        this._handleOnlineDisconnect(info);
      });

      // Game Over Modal Actions
      this.dom.btnPlayAgain.addEventListener('click', () => {
        if (this.isOnlineMode) {
          if (this.onlineRoomState && this.onlineRoomState.hostId === this.mp.playerId) {
            this._closeModal(this.dom.modalGameover);
            this.mp.startGame();
          } else {
            this.showToast('⏳ 等待房主點擊「再來一局」開始新對局…', 'gold');
          }
          return;
        }
        this._closeModal(this.dom.modalGameover);
        this.startNewGame(this.state?.roomCode || null);
      });
      this.dom.btnShareResult.addEventListener('click', () => this._shareResult());
      this.dom.btnResultLobby.addEventListener('click', () => {
        this._closeModal(this.dom.modalGameover);
        this.returnToLobby();
      });
    }

    _syncAudioUi() {
      const bgmPct = Math.round(this.audio.bgmVolume * 100);
      const sfxPct = Math.round(this.audio.sfxVolume * 100);
      this.dom.sliderBgm.value = bgmPct;
      this.dom.valBgm.textContent = `${bgmPct}%`;
      this.dom.sliderSfx.value = sfxPct;
      this.dom.valSfx.textContent = `${sfxPct}%`;
      this.dom.toggleMute.checked = this.audio.muted;
      this.dom.lobbyMuteIcon.textContent = this.audio.muted ? '🔇' : '🔊';
    }

    /* ==================== PWA & Share ==================== */
    _initPwa() {
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
        navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
      }

      window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        this.deferredInstallPrompt = e;
        this._updatePwaButton();
      });

      window.addEventListener('appinstalled', () => {
        this.isPwaInstalled = true;
        this.deferredInstallPrompt = null;
        this._updatePwaButton();
        this.showToast('📲 已成功安裝「吹牛牌：心理博弈」！', 'safe');
      });

      this._updatePwaButton();
    }

    _updatePwaButton() {
      if (this.isPwaInstalled) {
        this.dom.btnInstallPwa.disabled = true;
        this.dom.installPwaText.textContent = '已安裝應用程式';
        this.dom.installPwaStatus.textContent = '✅ 已安裝 / 支援離線遊玩';
      } else if (this.deferredInstallPrompt) {
        this.dom.btnInstallPwa.disabled = false;
        this.dom.installPwaText.textContent = '安裝應用程式（Install PWA）';
        this.dom.installPwaStatus.textContent = '📲 點擊即可安裝至桌面，支援離線遊玩。';
      } else {
        this.dom.btnInstallPwa.disabled = true;
        this.dom.installPwaText.textContent = '安裝應用程式（Install PWA）';
        this.dom.installPwaStatus.textContent = '✅ 已安裝 / 支援離線遊玩（或使用瀏覽器「加入主畫面」功能）';
      }
    }

    async _handleInstallPwa() {
      if (!this.deferredInstallPrompt) return;
      this.deferredInstallPrompt.prompt();
      try {
        const { outcome } = await this.deferredInstallPrompt.userChoice;
        if (outcome === 'accepted') {
          this.deferredInstallPrompt = null;
          this._updatePwaButton();
        }
      } catch (_) {}
    }

    async _shareGame() {
      const shareData = {
        title: '🃏 吹牛牌：心理博弈（Liar\'s Deck）',
        text: '來一場真偽難辨的吹牛牌心理對決！看誰是抓包王與演技派 🃏',
        url: window.location.href,
      };
      if (navigator.share) {
        try {
          await navigator.share(shareData);
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      this._copyText(window.location.href, '🔗 已複製遊戲連結！');
    }

    async _shareResult() {
      const text = this.lastResultText || '🃏 我剛剛完成了一局《吹牛牌：心理博弈》！';
      if (navigator.share) {
        try {
          await navigator.share({
            title: '🃏 吹牛牌戰績分享',
            text,
            url: window.location.href,
          });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      this._copyText(`${text}\n${window.location.href}`, '📋 已複製本局戰績！');
    }

    async _copyText(text, successMsg) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
          this.showToast(successMsg, 'gold');
          return;
        }
      } catch (_) {}
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        this.showToast(successMsg, 'gold');
      } catch (_) {
        this.showToast('請手動複製連結', 'danger');
      }
      document.body.removeChild(ta);
    }

    /* ==================== Modals & Toasts ==================== */
    _openModal(el) {
      el.hidden = false;
    }

    _closeModal(el) {
      el.hidden = true;
    }

    _openMultiplayerModal() {
      if (this.mp.connected && this.onlineRoomState && this.onlineRoomState.phase === 'WAITING') {
        this._setMpWaitingView(true);
        this._renderOnlineWaitingRoom();
      } else {
        this._setMpWaitingView(false);
        if (!window.MultiplayerClient.isValidRoomCode(this.dom.mpRoomCode.textContent)) {
          const code = window.MultiplayerClient.generateRoomCode();
          this.dom.mpRoomCode.textContent = code;
          this.dom.btnMpCopyCode.disabled = false;
        }
      }
      this._openModal(this.dom.modalMultiplayer);
    }

    _initMultiplayerDefaults() {
      if (this.dom.inputWsUrl && this.mp.endpoint) {
        this.dom.inputWsUrl.value = this.mp.endpoint;
      }

      // Support invite links like ?room=0482&ws=wss://...
      try {
        const params = new URLSearchParams(window.location.search);
        const wsParam = params.get('ws');
        if (wsParam && this.dom.inputWsUrl) {
          this.dom.inputWsUrl.value = wsParam;
          this.mp.saveEndpoint(wsParam);
        }
        const roomParam = (params.get('room') || '').replace(/\D/g, '');
        if (window.MultiplayerClient.isValidRoomCode(roomParam)) {
          this.dom.inputJoinCode.value = roomParam;
          this._selectMpTab('mp-join');
          this._openModal(this.dom.modalMultiplayer);
          this.dom.mpJoinStatus.textContent = `已從邀請連結填入 4 碼房號 ${roomParam}，點擊「加入房間」即可連線！`;
        }
      } catch (_) {}
    }

    _selectMpTab(target) {
      document.querySelectorAll('[data-mp-tab]').forEach((b) => {
        const active = b.getAttribute('data-mp-tab') === target;
        b.classList.toggle('tab-btn--active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      document.getElementById('tab-mp-create').hidden = target !== 'mp-create';
      document.getElementById('tab-mp-join').hidden = target !== 'mp-join';
    }

    _setMpWaitingView(isConnectedWaiting) {
      if (this.dom.mpTabsBar) this.dom.mpTabsBar.hidden = isConnectedWaiting;
      if (this.dom.mpSetupView) this.dom.mpSetupView.hidden = isConnectedWaiting;
      if (this.dom.mpWaitingRoom) this.dom.mpWaitingRoom.hidden = !isConnectedWaiting;
    }

    _leaveOnlineRoom() {
      this.mp.disconnect({ clearSession: true });
      this.isOnlineMode = false;
      this.onlineRoomState = null;
      this.onlineHand = [];
      this.onlineSpeechByPlayer = {};
      this._setMpWaitingView(false);
      this.showToast('🚪 已離開多人房間', 'gold');
    }

    async _shareRoomInvite() {
      const code = this.mp.roomCode || this.dom.mpLiveRoomCode.textContent;
      if (!window.MultiplayerClient.isValidRoomCode(code)) return;

      const inviteUrl = new URL(window.location.origin + window.location.pathname);
      inviteUrl.searchParams.set('room', code);
      const endpoint = (this.dom.inputWsUrl.value || this.mp.endpoint || '').trim();
      if (endpoint) inviteUrl.searchParams.set('ws', endpoint);

      const urlStr = inviteUrl.toString();
      if (navigator.share) {
        try {
          await navigator.share({
            title: `🃏 加入吹牛牌房間 ${code}`,
            text: `房號 ${code}｜快來一起玩《吹牛牌：心理博弈》！`,
            url: urlStr,
          });
          return;
        } catch (err) {
          if (err && err.name === 'AbortError') return;
        }
      }
      this._copyText(urlStr, `🔗 已複製房間 ${code} 邀請連結！`);
    }

    showToast(message, variant = '') {
      const el = document.createElement('div');
      el.className = `toast ${variant ? `toast--${variant}` : ''}`;
      el.textContent = message;
      this.dom.toastContainer.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transition = 'opacity 0.25s ease';
        setTimeout(() => el.remove(), 260);
      }, 2600);
    }

    /* ==================== Timer Registry ==================== */
    _schedule(fn, ms) {
      const session = this.gameSessionId;
      const id = setTimeout(() => {
        this.activeTimers.delete(id);
        if (session === this.gameSessionId) fn();
      }, ms);
      this.activeTimers.add(id);
      return id;
    }

    _clearAllTimers() {
      this.activeTimers.forEach((id) => clearTimeout(id));
      this.activeTimers.clear();
      this.activeIntervals.forEach((id) => clearInterval(id));
      this.activeIntervals.clear();
      if (this.turnTimerInterval) {
        clearInterval(this.turnTimerInterval);
        this.turnTimerInterval = null;
      }
      if (this.challengeInterval) {
        clearInterval(this.challengeInterval);
        this.challengeInterval = null;
      }
      if (this.peekInterval) {
        clearInterval(this.peekInterval);
        this.peekInterval = null;
      }
      if (this.onlineDeadlineInterval) {
        clearInterval(this.onlineDeadlineInterval);
        this.onlineDeadlineInterval = null;
      }
    }

    /* ==================== Online Durable Objects Protocol ==================== */
    _handleOnlineMessage(msg) {
      if (!msg || typeof msg.type !== 'string') return;
      const payload = msg.payload || {};

      switch (msg.type) {
        case 'WELCOME':
          this.isOnlineMode = true;
          this.dom.mpLiveRoomCode.textContent = payload.roomCode || this.mp.roomCode || '----';
          this._setMpWaitingView(true);
          this.showToast(
            payload.reconnected
              ? `🔄 已重新連線至房間 ${payload.roomCode}`
              : `🌐 已加入房間 ${payload.roomCode}`,
            'safe'
          );
          break;

        case 'ROOM_STATE':
          this._syncOnlineRoomState(payload);
          break;

        case 'PRIVATE_HAND':
          this.onlineHand = Array.isArray(payload.hand) ? payload.hand : [];
          // Prune any selected card IDs that are no longer in our hand
          const validIds = new Set(this.onlineHand.map((c) => c.id));
          for (const id of Array.from(this.selectedCardIds)) {
            if (!validIds.has(id)) this.selectedCardIds.delete(id);
          }
          if (this.isOnlineMode && this.state && this.state.players[0]) {
            this.state.players[0].hand = this.onlineHand;
            this._renderHumanConsole();
          }
          break;

        case 'GAME_START':
          this.isOnlineMode = true;
          this.onlineSpeechByPlayer = {};
          this.selectedCardIds.clear();
          this._closeModal(this.dom.modalMultiplayer);
          this._closeModal(this.dom.modalGameover);
          this.dom.screenLobby.hidden = true;
          this.dom.screenGame.hidden = false;
          this.dom.btnSpectateSkip.hidden = true;
          this.dom.showdownReveal.hidden = true;
          this.dom.pileDisplay.hidden = false;
          this.audio.playBgm('game');
          break;

        case 'ROUND_START':
          this.onlineSpeechByPlayer = {};
          this.selectedCardIds.clear();
          this.dom.showdownReveal.hidden = true;
          this.dom.pileDisplay.hidden = false;
          this.dom.challengeBar.hidden = true;
          this.audio.playSfx('card_deal');
          this._setArenaStatus(`第 ${payload.roundNumber} 回合・指定牌面為【${payload.targetRank}】`);
          this._setArenaLog('系統已為存活玩家發滿 5 張新牌，心理博弈開始！');
          this.dom.hudTargetCard.classList.remove('pulse-target');
          void this.dom.hudTargetCard.offsetWidth;
          this.dom.hudTargetCard.classList.add('pulse-target');
          break;

        case 'ROUND_REDEAL':
          this.showToast('🃏 手牌已出清，系統重新發牌！', 'gold');
          break;

        case 'SKILL_USED': {
          const actor = this._findOnlinePlayer(payload.playerId);
          const actorLabel = actor ? `${actor.avatar} ${actor.name}` : '玩家';
          this.audio.playSfx('skill');
          if (payload.kind === 'spyglass') {
            const target = this._findOnlinePlayer(payload.targetId);
            const targetName = target ? target.name : '對手';
            this.onlineSpeechByPlayer[payload.playerId] = {
              text: `🕵️ 偷看 ${targetName}！`,
              type: 'skill',
            };
            this.showToast(`🕵️ ${actorLabel} 對 ${targetName} 發動了透視鏡！`, 'gold');
            this._setArenaLog(`${actorLabel} 明牌使用【🕵️ 透視鏡】偷看了 ${targetName} 的 ${payload.peekCount || 2} 張牌。`);
          } else if (payload.kind === 'boomerang') {
            const dirLabel = payload.direction === 1 ? '順時針 ↻' : '逆時針 ↺';
            this.onlineSpeechByPlayer[payload.playerId] = {
              text: '🔄 反轉順序！',
              type: 'skill',
            };
            this.showToast(`🔄 ${actorLabel} 發動迴旋鏢！順序反轉為「${dirLabel}」，出牌限時縮短為 8 秒`, 'gold');
            this._setArenaLog(`${actorLabel} 明牌使用【🔄 迴旋鏢】，出牌順序改為 ${dirLabel}！`);
          }
          break;
        }

        case 'SPYGLASS_RESULT':
          this._showOnlineSpyglassPeek(payload);
          break;

        case 'CARDS_PLAYED':
        case 'AUTO_PLAY': {
          const actor = this._findOnlinePlayer(payload.playerId);
          const actorLabel = actor ? `${actor.avatar} ${actor.name}` : '玩家';
          this.audio.playSfx('card_place');
          this.onlineSpeechByPlayer[payload.playerId] = {
            text: `宣告出了 ${payload.count} 張 ${payload.targetRank}`,
            type: '',
          };
          if (msg.type === 'AUTO_PLAY' && payload.playerId === this.mp.playerId) {
            this.showToast('⏱️ 出牌超時，伺服器已自動蓋出 1 張牌', 'danger');
          }
          this._setArenaStatus(`${actorLabel} 宣告出了 ${payload.count} 張【${payload.targetRank}】`);
          this._setArenaLog(
            payload.remainingCards === 0
              ? `${actorLabel} 已打光手牌！這是最後一次抓包機會！`
              : '6 秒質疑階段：懷疑吹牛就按下【🚨 抓！】'
          );
          break;
        }

        case 'CHALLENGE_EXPIRED': {
          const actor = this._findOnlinePlayer(payload.actorId);
          const actorLabel = actor ? `${actor.avatar} ${actor.name}` : '出牌者';
          this._setArenaLog(`無人質疑，${actorLabel} 安全過關！`);
          break;
        }

        case 'SHOWDOWN_RESULT':
          this._showOnlineShowdown(payload);
          break;

        case 'GAME_OVER':
          this._showOnlineGameOver(payload);
          break;

        case 'ERROR':
          this.showToast(`⚠️ ${payload.message || payload.code || '操作失敗'}`, 'danger');
          break;
      }
    }

    _handleOnlineDisconnect(info) {
      if (this.onlineDeadlineInterval) {
        clearInterval(this.onlineDeadlineInterval);
        this.onlineDeadlineInterval = null;
      }
      if (!this.isOnlineMode) return;
      this.showToast(
        info && info.reason ? `⚠️ 連線中斷：${info.reason}` : '⚠️ 已與多人房間斷開連線',
        'danger'
      );
      if (this.dom.screenGame.hidden) {
        this._setMpWaitingView(false);
      }
    }

    _findOnlinePlayer(playerId) {
      return this.onlineRoomState?.players?.find((p) => p.id === playerId) || null;
    }

    _mapOnlinePlayersToSeats(roomPlayers, myId) {
      // Rotate player list so local player is always at seat 0 (Bottom),
      // and opponents preserve clockwise order around the table.
      const myIdx = roomPlayers.findIndex((p) => p.id === myId);
      const rotated =
        myIdx === -1
          ? roomPlayers.slice()
          : [...roomPlayers.slice(myIdx), ...roomPlayers.slice(0, myIdx)];

      const toSeatObj = (p, seatIndex, isMe) => {
        const speech = this.onlineSpeechByPlayer[p.id] || { text: '', type: '' };
        const traitParts = [];
        if (p.isHost) traitParts.push('👑 房主');
        if (!p.connected) traitParts.push('離線');
        return {
          id: p.id,
          seatIndex,
          name: p.name,
          avatar: p.avatar,
          trait: traitParts.join(' · ') || '連線玩家',
          isHuman: isMe,
          hp: p.hp,
          alive: p.isAlive,
          connected: p.connected,
          cardCount: p.cardCount,
          hand: isMe ? this.onlineHand : [],
          speech: speech.text,
          speechType: speech.type,
          eliminatedOrder: p.eliminatedOrder,
          stats: p.stats || { catches: 0, bluffsPassed: 0, damageDealt: 0, damageTaken: 0 },
        };
      };

      const slots = [null, null, null, null];
      if (rotated[0]) slots[0] = toSeatObj(rotated[0], 0, true);
      const opponents = rotated.slice(1);

      if (opponents.length === 1) {
        // 2-player: opponent sits directly across at Top (seat 2)
        slots[2] = toSeatObj(opponents[0], 2, false);
      } else if (opponents.length === 2) {
        // 3-player clockwise: Bottom(0) -> Left(1) -> Right(3) -> Bottom(0)
        slots[1] = toSeatObj(opponents[0], 1, false);
        slots[3] = toSeatObj(opponents[1], 3, false);
      } else {
        // 4-player clockwise: Bottom(0) -> Left(1) -> Top(2) -> Right(3)
        opponents.slice(0, 3).forEach((opp, idx) => {
          slots[idx + 1] = toSeatObj(opp, idx + 1, false);
        });
      }

      return slots;
    }

    _syncOnlineRoomState(roomState) {
      this.onlineRoomState = roomState;
      this.isOnlineMode = true;
      if (typeof roomState.serverTime === 'number') {
        this.onlineClockOffsetMs = roomState.serverTime - Date.now();
      }

      if (roomState.phase === 'WAITING') {
        this._setMpWaitingView(true);
        this._renderOnlineWaitingRoom();
        return;
      }

      // Active match or game over: map authoritative ROOM_STATE into local render state
      this._closeModal(this.dom.modalMultiplayer);
      if (this.dom.screenGame.hidden) {
        this.dom.screenLobby.hidden = true;
        this.dom.screenGame.hidden = false;
        this.dom.btnSpectateSkip.hidden = true;
        this.audio.playBgm('game');
      }

      const seats = this._mapOnlinePlayersToSeats(roomState.players || [], this.mp.playerId);
      const activeSeatIdx = seats.findIndex((p) => p && p.id === roomState.currentTurnPlayerId);

      this.state = {
        roomCode: roomState.roomCode,
        roundNumber: roomState.roundNumber,
        targetRank: roomState.targetRank || 'A',
        direction: roomState.direction || 1,
        phase: roomState.phase,
        players: seats,
        currentTurnIdx: activeSeatIdx,
        tablePile: [],
        tablePileCount: roomState.tablePileCount || 0,
        lastPlay: roomState.lastPlay,
        turnLimitSeconds: roomState.turnLimitSeconds || 15,
      };

      if (roomState.phase === 'PLAY') {
        this.dom.showdownReveal.hidden = true;
        this.dom.pileDisplay.hidden = false;
        this.dom.challengeBar.hidden = true;
        const actor = seats[activeSeatIdx];
        if (actor) {
          this._setArenaStatus(`輪到 ${actor.avatar} ${actor.name} 出牌（目標：${this.state.targetRank}）`);
        }
      } else if (roomState.phase === 'CHALLENGE') {
        this.dom.showdownReveal.hidden = true;
        this.dom.pileDisplay.hidden = false;
        const me = seats[0];
        const canCatch = Boolean(me && me.alive && roomState.lastPlay && roomState.lastPlay.playerId !== me.id);
        this.dom.challengeBar.hidden = false;
        this.dom.btnCatch.disabled = !canCatch;
      } else if (roomState.phase === 'SHOWDOWN') {
        this.dom.challengeBar.hidden = true;
      } else if (roomState.phase === 'GAMEOVER') {
        this.dom.challengeBar.hidden = true;
        this.dom.turnTimerPill.hidden = true;
      }

      this._updateOnlineTimers(roomState);
      this._renderAll();
    }

    _renderOnlineWaitingRoom() {
      const rs = this.onlineRoomState;
      if (!rs) return;
      const players = rs.players || [];
      const isHost = rs.hostId === this.mp.playerId;

      this.dom.mpLiveRoomCode.textContent = rs.roomCode || this.mp.roomCode || '----';
      this.dom.mpRosterCount.textContent = `${players.length} / 4 人`;
      this.dom.mpRosterList.innerHTML = '';

      players.forEach((p) => {
        const isMe = p.id === this.mp.playerId;
        const li = document.createElement('li');
        li.className = `mp-roster-item ${isMe ? 'mp-roster-item--self' : ''}`;
        const badges = [];
        if (p.isHost) badges.push('<span class="mp-role-pill">👑 房主</span>');
        if (isMe) badges.push('<span class="mp-role-pill mp-role-pill--self">你</span>');
        if (!p.connected) badges.push('<span class="mp-role-pill mp-role-pill--offline">斷線中</span>');

        li.innerHTML = `
          <span class="mp-roster-left">
            <span class="emoji-icon" style="font-size:1.3rem">${this._escapeHtml(p.avatar)}</span>
            <span>${this._escapeHtml(p.name)}</span>
          </span>
          <span class="mp-roster-badges">${badges.join('')}</span>
        `;
        this.dom.mpRosterList.appendChild(li);
      });

      if (isHost) {
        this.dom.btnMpStartOnline.hidden = false;
        this.dom.btnMpStartOnline.disabled = players.length < 2;
        this.dom.mpWaitingStatus.textContent =
          players.length < 2
            ? '你是房主！請分享上方 4 碼房號或邀請連結，滿 2 人即可開始。'
            : `已達 ${players.length} 人！點擊「開始多人對局」立即發牌。`;
      } else {
        this.dom.btnMpStartOnline.hidden = true;
        this.dom.mpWaitingStatus.textContent = '已加入房間，等待房主開始多人對局…';
      }
    }

    _updateOnlineTimers(roomState) {
      if (this.onlineDeadlineInterval) {
        clearInterval(this.onlineDeadlineInterval);
        this.onlineDeadlineInterval = null;
      }

      const deadline = roomState.deadline;
      if (!deadline || (roomState.phase !== 'PLAY' && roomState.phase !== 'CHALLENGE')) {
        this.dom.turnTimerPill.hidden = true;
        return;
      }

      const isMyPlayTurn =
        roomState.phase === 'PLAY' && roomState.currentTurnPlayerId === this.mp.playerId;
      this.dom.turnTimerPill.hidden = !isMyPlayTurn;

      const totalMs =
        roomState.phase === 'CHALLENGE'
          ? CHALLENGE_SECONDS * 1000
          : (roomState.turnLimitSeconds || TURN_SECONDS_NORMAL) * 1000;

      let lastWholeSec = CHALLENGE_SECONDS;
      const tick = () => {
        if (!this.isOnlineMode || !this.onlineRoomState) {
          clearInterval(this.onlineDeadlineInterval);
          this.onlineDeadlineInterval = null;
          return;
        }
        const serverNow = Date.now() + this.onlineClockOffsetMs;
        const remainMs = Math.max(0, deadline - serverNow);

        if (roomState.phase === 'PLAY' && isMyPlayTurn) {
          const sec = Math.ceil(remainMs / 1000);
          this.dom.turnTimerText.textContent = `${sec}s`;
          this.dom.turnTimerFill.style.width = `${Math.max(0, Math.min(100, (remainMs / totalMs) * 100))}%`;
          this.dom.turnTimerPill.classList.toggle('is-urgent', sec <= 4);
        } else if (roomState.phase === 'CHALLENGE') {
          const secFloat = (remainMs / 1000).toFixed(1);
          const wholeSec = Math.ceil(remainMs / 1000);
          this.dom.challengeSeconds.textContent = secFloat;
          this.dom.challengeTimerFill.style.width = `${Math.max(0, Math.min(100, (remainMs / totalMs) * 100))}%`;
          if (wholeSec < lastWholeSec && wholeSec > 0 && wholeSec <= 3) {
            this.audio.playSfx('tick');
          }
          lastWholeSec = wholeSec;
        }

        if (remainMs <= 0) {
          clearInterval(this.onlineDeadlineInterval);
          this.onlineDeadlineInterval = null;
        }
      };

      tick();
      this.onlineDeadlineInterval = setInterval(tick, 80);
    }

    _showOnlineSpyglassPeek(payload) {
      const cards = Array.isArray(payload.cards) ? payload.cards : [];
      const durationMs = payload.durationMs || SPYGLASS_SECONDS * 1000;
      const target = this._findOnlinePlayer(payload.targetId);
      const targetLabel = target ? `${target.avatar} ${target.name}` : payload.targetName || '對手';

      this.dom.spyglassViewDesc.textContent = `你正在窺視 ${targetLabel} 的隨機 ${cards.length} 張手牌（本回合目標：${this.state?.targetRank || ''}）：`;
      this.dom.spyglassCardsPreview.innerHTML = '';
      cards.forEach((c) => {
        this.dom.spyglassCardsPreview.appendChild(
          this._createCardElement(c, { interactive: false, small: false })
        );
      });
      this._openModal(this.dom.modalSpyglassView);

      const start = performance.now();
      this.dom.peekCountdownBadge.textContent = `${(durationMs / 1000).toFixed(1)}s`;
      this.dom.peekProgressFill.style.width = '100%';

      if (this.peekInterval) clearInterval(this.peekInterval);
      this.peekInterval = setInterval(() => {
        const remain = Math.max(0, durationMs - (performance.now() - start));
        this.dom.peekCountdownBadge.textContent = `${(remain / 1000).toFixed(1)}s`;
        this.dom.peekProgressFill.style.width = `${(remain / durationMs) * 100}%`;
        if (remain <= 0) {
          clearInterval(this.peekInterval);
          this.peekInterval = null;
          this._closeModal(this.dom.modalSpyglassView);
        }
      }, 60);
    }

    _showOnlineShowdown(payload) {
      this.audio.playSfx('button_catch');
      const actor = this._findOnlinePlayer(payload.actorId);
      const challenger = this._findOnlinePlayer(payload.challengerId);
      const victim = this._findOnlinePlayer(payload.victimId);
      const actorLabel = actor ? `${actor.avatar} ${actor.name}` : '出牌者';
      const challengerLabel = challenger ? `${challenger.avatar} ${challenger.name}` : '質疑者';

      this.onlineSpeechByPlayer[payload.challengerId] = { text: '🚨 抓！你在吹牛！', type: 'alert' };
      this.onlineSpeechByPlayer[payload.victimId] = {
        text: payload.victimEliminated ? '💀 已淘汰' : `💔 -${payload.damage} HP`,
        type: 'alert',
      };

      this._setArenaStatus(`🚨 ${challengerLabel} 按下【抓！】質疑 ${actorLabel}！`);
      this._setArenaLog('開牌結算完成，即將進入下一回合…');

      this.dom.pileDisplay.hidden = true;
      this.dom.showdownReveal.hidden = false;
      this.dom.showdownCards.innerHTML = '';

      (payload.cards || []).forEach((card, i) => {
        const wrap = document.createElement('div');
        wrap.className = 'reveal-card-wrap';
        wrap.style.animationDelay = `${i * 0.12}s`;
        wrap.appendChild(this._createCardElement(card, { interactive: false, small: true }));

        const tag = document.createElement('span');
        tag.className = `reveal-tag ${card.isTruth ? 'reveal-tag--truth' : 'reveal-tag--lie'}`;
        tag.textContent = card.isTruth ? '✅ 真牌' : card.kind === 'bomb' ? '💣 炸彈×2' : '❌ 假牌';
        wrap.appendChild(tag);
        this.dom.showdownCards.appendChild(wrap);
      });

      this.dom.showdownVerdict.className = `showdown-verdict ${
        payload.lied ? 'showdown-verdict--caught' : 'showdown-verdict--safe'
      }`;
      if (payload.lied) {
        this.dom.showdownVerdict.textContent = payload.hasBomb
          ? `💥 抓包成功且引爆雙倍炸彈！${actorLabel} 扣除 ${payload.damage} HP！`
          : `🎯 抓包成功！${actorLabel} 吹牛露餡，扣除 1 HP！`;
      } else {
        this.dom.showdownVerdict.textContent = `🛡️ 冤枉好人！牌面全數為真，質疑者 ${challengerLabel} 扣除 1 HP！`;
      }

      setTimeout(() => {
        this.audio.playSfx('damage');
        if (this.state && this.state.players) {
          const victimSeat = this.state.players.findIndex((p) => p && p.id === payload.victimId);
          if (victimSeat !== -1) this._animateSeatDamage(victimSeat, payload.damage);
        }
        if (payload.victimEliminated && victim) {
          this.showToast(`💀 ${victim.avatar} ${victim.name} 血量歸零，遭到淘汰！`, 'danger');
        }
      }, 350);
    }

    _showOnlineGameOver(payload) {
      const rankings = payload.rankings || [];
      if (rankings.length === 0) return;

      const champion = rankings[0];
      const humanWon = champion.id === this.mp.playerId;
      const myEntry = rankings.find((p) => p.id === this.mp.playerId);
      const myRank = myEntry ? myEntry.rank : rankings.length;

      this.audio.playSfx(humanWon ? 'win' : 'damage');

      this.dom.gameoverHeader.classList.toggle('gameover-header--eliminated', !humanWon);
      this.dom.gameoverCrown.textContent = humanWon ? '🏆' : '💀';
      this.dom.gameoverBadge.textContent = humanWon ? 'VICTORY' : 'ELIMINATED';
      this.dom.gameoverBanner.textContent = humanWon
        ? '勝利！你是多人對戰的最終贏家'
        : `已淘汰・最終排名第 ${myRank} 名`;
      this.dom.gameoverChampion.textContent = `本局冠軍：${champion.avatar} ${champion.name}`;

      const rankLabels = ['🥇 1st', '🥈 2nd', '🥉 3rd', '4th'];
      this.dom.gameoverStatsBody.innerHTML = '';
      rankings.forEach((p, idx) => {
        const isMe = p.id === this.mp.playerId;
        const tr = document.createElement('tr');
        if (isMe) tr.className = 'stats-row--human';
        tr.innerHTML = `
          <td><strong>${rankLabels[idx] || `${idx + 1}th`}</strong></td>
          <td><span class="emoji-icon">${this._escapeHtml(p.avatar)}</span> ${this._escapeHtml(p.name)}</td>
          <td>${p.stats.catches} 次</td>
          <td>${p.stats.bluffsPassed} 次</td>
          <td>${p.stats.damageDealt} / ${p.stats.damageTaken}</td>
        `;
        this.dom.gameoverStatsBody.appendChild(tr);
      });

      const topCatcher = rankings.slice().sort((a, b) => b.stats.catches - a.stats.catches)[0];
      const topBluffer = rankings.slice().sort((a, b) => b.stats.bluffsPassed - a.stats.bluffsPassed)[0];
      const awards = [];
      if (topCatcher && topCatcher.stats.catches > 0) {
        awards.push(`🎯 抓包王：${topCatcher.avatar} ${topCatcher.name}（${topCatcher.stats.catches} 次）`);
      }
      if (topBluffer && topBluffer.stats.bluffsPassed > 0) {
        awards.push(`🎭 演技派：${topBluffer.avatar} ${topBluffer.name}（${topBluffer.stats.bluffsPassed} 次）`);
      }
      if (awards.length === 0) {
        awards.push(`🃏 共進行 ${payload.roundCount || 1} 回合多人心理博弈`);
      }
      this.dom.gameoverAwards.innerHTML = awards
        .map((txt) => `<span class="award-chip">${this._escapeHtml(txt)}</span>`)
        .join('');

      const myStats = myEntry?.stats || { catches: 0, bluffsPassed: 0, damageDealt: 0 };
      this.lastResultText = `🃏《吹牛牌：心理博弈》多人房 ${this.mp.roomCode || ''} 戰績\n結果：${humanWon ? '🏆 勝利 (1st)' : `第 ${myRank} 名`}\n抓包 ${myStats.catches} 次・偷雞 ${myStats.bluffsPassed} 次・輸出 ${myStats.damageDealt} 傷害！`;

      this._openModal(this.dom.modalGameover);
    }

    /* ==================== Screen & Game Lifecycle ==================== */
    returnToLobby() {
      this.gameSessionId++;
      this._clearAllTimers();
      if (this.isOnlineMode || this.mp.connected) {
        this.mp.disconnect({ clearSession: true, silent: true });
        this.isOnlineMode = false;
        this.onlineRoomState = null;
        this.onlineHand = [];
        this.onlineSpeechByPlayer = {};
        this._setMpWaitingView(false);
      }
      this._closeModal(this.dom.modalSpyglassPick);
      this._closeModal(this.dom.modalSpyglassView);
      this._closeModal(this.dom.modalGameover);
      this.dom.screenGame.hidden = true;
      this.dom.screenLobby.hidden = false;
      this.audio.playBgm('lobby');
    }

    startNewGame(roomCode = null) {
      this.isOnlineMode = false;
      this.onlineRoomState = null;
      this.onlineHand = [];
      this.onlineSpeechByPlayer = {};
      this.gameSessionId++;
      this._clearAllTimers();
      this.fastForward = false;
      this.selectedCardIds.clear();
      this._closeModal(this.dom.modalGameover);
      this._closeModal(this.dom.modalSpyglassPick);
      this._closeModal(this.dom.modalSpyglassView);

      const aiProfiles = window.AIController.getProfiles();
      const players = [
        {
          id: 'human',
          seatIndex: 0,
          name: this.playerName || '你',
          avatar: PLAYER_AVATARS[this.playerAvatarIdx],
          trait: '玩家',
          isHuman: true,
          hp: MAX_HP,
          alive: true,
          hand: [],
          speech: '',
          speechType: '',
          eliminatedOrder: null,
          stats: { catches: 0, bluffsPassed: 0, damageDealt: 0, damageTaken: 0 },
        },
        ...aiProfiles.map((p, idx) => ({
          ...p,
          seatIndex: idx + 1,
          isHuman: false,
          hp: MAX_HP,
          alive: true,
          hand: [],
          speech: '',
          speechType: '',
          eliminatedOrder: null,
          stats: { catches: 0, bluffsPassed: 0, damageDealt: 0, damageTaken: 0 },
        })),
      ];

      this.state = {
        roomCode,
        roundNumber: 0,
        targetRank: 'A',
        direction: 1, // 1 = clockwise (0->1->2->3), -1 = counter-clockwise
        phase: 'DEALING', // DEALING | PLAY | CHALLENGE | SHOWDOWN | GAMEOVER
        players,
        currentTurnIdx: 0,
        tablePile: [],
        lastPlay: null, // { playerId, seatIndex, cards, targetRank }
        eliminatedCounter: 0,
        usedSkillThisTurn: false,
        boomerangActiveThisTurn: false,
      };

      this.dom.screenLobby.hidden = true;
      this.dom.screenGame.hidden = false;
      this.dom.btnSpectateSkip.hidden = true;
      this.audio.playBgm('game');

      if (roomCode) {
        this.showToast(`🌐 已進入房間 ${roomCode}（AI 補位對戰）`, 'gold');
      }

      this._startNextRound(0);
    }

    _startNextRound(preferredStarterIdx) {
      if (!this.state) return;
      const alivePlayers = this.state.players.filter((p) => p.alive);
      if (alivePlayers.length <= 1) {
        this._finishGame();
        return;
      }

      this.state.roundNumber += 1;
      this.state.targetRank = TARGET_RANKS[Math.floor(Math.random() * TARGET_RANKS.length)];
      this.state.tablePile = [];
      this.state.lastPlay = null;
      this.state.phase = 'DEALING';
      this.selectedCardIds.clear();
      this.ai.resetRoundMemory();

      const deck = createDeck();
      this.state.players.forEach((p) => {
        p.speech = '';
        p.speechType = '';
        p.hand = p.alive ? deck.splice(0, HAND_SIZE) : [];
      });

      // Pick valid living starter
      let starterIdx = preferredStarterIdx % 4;
      if (!this.state.players[starterIdx].alive) {
        starterIdx = this._findNextPlayerIdx(starterIdx, true);
      }
      this.state.currentTurnIdx = starterIdx;

      this.dom.showdownReveal.hidden = true;
      this.dom.pileDisplay.hidden = false;
      this.dom.challengeBar.hidden = true;

      this.audio.playSfx('card_deal');
      this._setArenaStatus(`第 ${this.state.roundNumber} 回合・指定牌面為【${this.state.targetRank}】`);
      this._setArenaLog(`已為存活玩家發滿 ${HAND_SIZE} 張牌，由 ${this.state.players[starterIdx].avatar} ${this.state.players[starterIdx].name} 先攻。`);
      this._renderAll();

      // Pulse target badge
      this.dom.hudTargetCard.classList.remove('pulse-target');
      void this.dom.hudTargetCard.offsetWidth;
      this.dom.hudTargetCard.classList.add('pulse-target');

      this._schedule(() => this._beginTurn(), this.fastForward ? 350 : 1000);
    }

    _findNextPlayerIdx(fromIdx, requireCards = true) {
      const dir = this.state.direction;
      for (let step = 1; step <= 4; step++) {
        const idx = (fromIdx + dir * step + 4) % 4;
        const p = this.state.players[idx];
        if (p.alive && (!requireCards || p.hand.length > 0)) {
          return idx;
        }
      }
      return -1;
    }

    _beginTurn() {
      if (!this.state || this.state.phase === 'GAMEOVER') return;

      const livingWithCards = this.state.players.filter((p) => p.alive && p.hand.length > 0);
      if (livingWithCards.length === 0) {
        this.showToast('🃏 全員手牌出清，重新發牌！', 'gold');
        this._schedule(() => this._startNextRound(this.state.currentTurnIdx), 700);
        return;
      }

      // If only 1 player still holds cards and they were the last one who played, re-deal cleanly
      if (
        livingWithCards.length === 1 &&
        this.state.lastPlay &&
        this.state.lastPlay.playerId === livingWithCards[0].id
      ) {
        this.showToast('🃏 桌面無人能接續出牌，重新發牌！', 'gold');
        this._schedule(() => this._startNextRound(livingWithCards[0].seatIndex), 700);
        return;
      }

      const actor = this.state.players[this.state.currentTurnIdx];
      if (!actor.alive || actor.hand.length === 0) {
        const nextIdx = this._findNextPlayerIdx(this.state.currentTurnIdx, true);
        if (nextIdx === -1) {
          this._startNextRound(0);
          return;
        }
        this.state.currentTurnIdx = nextIdx;
        this._beginTurn();
        return;
      }

      this.state.phase = 'PLAY';
      this.state.usedSkillThisTurn = false;
      this.state.boomerangActiveThisTurn = false;
      this.selectedCardIds.clear();

      this._setArenaStatus(`輪到 ${actor.avatar} ${actor.name} 出牌（目標：${this.state.targetRank}）`);
      this._renderAll();

      if (actor.isHuman) {
        this._startHumanTurnTimer(TURN_SECONDS_NORMAL);
      } else {
        this._runAiTurn(actor);
      }
    }

    /* ==================== Human Turn & Timers ==================== */
    _startHumanTurnTimer(seconds) {
      if (this.turnTimerInterval) clearInterval(this.turnTimerInterval);
      this.turnTotalMs = seconds * 1000;
      this.turnRemainingMs = this.turnTotalMs;
      this.turnPaused = false;
      this.dom.turnTimerPill.hidden = false;
      this._updateTurnTimerUi();

      let lastTick = performance.now();
      this.turnTimerInterval = setInterval(() => {
        if (!this.state || this.state.phase !== 'PLAY' || !this.state.players[this.state.currentTurnIdx].isHuman) {
          clearInterval(this.turnTimerInterval);
          this.turnTimerInterval = null;
          this.dom.turnTimerPill.hidden = true;
          return;
        }
        const now = performance.now();
        const dt = now - lastTick;
        lastTick = now;
        if (this.turnPaused) return;

        this.turnRemainingMs = Math.max(0, this.turnRemainingMs - dt);
        this._updateTurnTimerUi();

        if (this.turnRemainingMs <= 0) {
          clearInterval(this.turnTimerInterval);
          this.turnTimerInterval = null;
          this.dom.turnTimerPill.hidden = true;
          this._autoPlayForHuman();
        }
      }, 100);
    }

    _shortenHumanTimerToBoomerang() {
      this.turnTotalMs = TURN_SECONDS_BOOMERANG * 1000;
      this.turnRemainingMs = Math.min(this.turnRemainingMs, TURN_SECONDS_BOOMERANG * 1000);
      this._updateTurnTimerUi();
    }

    _updateTurnTimerUi() {
      const sec = Math.ceil(this.turnRemainingMs / 1000);
      this.dom.turnTimerText.textContent = `${sec}s`;
      const pct = Math.max(0, Math.min(100, (this.turnRemainingMs / this.turnTotalMs) * 100));
      this.dom.turnTimerFill.style.width = `${pct}%`;
      this.dom.turnTimerPill.classList.toggle('is-urgent', sec <= 4);
    }

    _autoPlayForHuman() {
      const human = this.state.players[0];
      if (!human.alive || human.hand.length === 0) return;
      const randomCard = human.hand[Math.floor(Math.random() * human.hand.length)];
      this.showToast('⏱️ 出牌超時，系統已自動蓋出 1 張牌', 'danger');
      this._executeFaceDownPlay(human, [randomCard.id]);
    }

    _toggleCardSelection(cardId) {
      if (!this.state || this.state.phase !== 'PLAY') return;
      const actor = this.state.players[this.state.currentTurnIdx];
      if (!actor.isHuman) return;

      if (this.selectedCardIds.has(cardId)) {
        this.selectedCardIds.delete(cardId);
      } else {
        if (this.selectedCardIds.size >= 3) {
          this.showToast('每次最多只能選擇 3 張牌', 'gold');
          return;
        }
        this.selectedCardIds.add(cardId);
      }
      this.audio.playSfx('card_deal');
      this._renderHumanConsole();
    }

    _onHumanUseSkill() {
      if (!this.state || this.state.phase !== 'PLAY') return;
      const human = this.state.players[0];
      if (!human || this.state.currentTurnIdx !== 0 || this.selectedCardIds.size !== 1) return;

      const [cardId] = Array.from(this.selectedCardIds);
      const card = human.hand.find((c) => c.id === cardId);
      if (!card) return;

      if (card.kind === 'spyglass') {
        const targets = this.state.players.filter((p) => {
          if (!p || p.isHuman || !p.alive) return false;
          const cardCount = typeof p.cardCount === 'number' ? p.cardCount : p.hand.length;
          return cardCount > 0;
        });
        if (targets.length === 0) {
          this.showToast('目前沒有可偷看手牌的對手', 'gold');
          return;
        }
        this._openSpyglassPicker(card.id, targets);
      } else if (card.kind === 'boomerang') {
        if (this.isOnlineMode) {
          this.selectedCardIds.clear();
          this.mp.useSkill(card.id);
          return;
        }
        this._activateBoomerang(human, card.id);
      }
    }

    _openSpyglassPicker(cardId, targets) {
      this.dom.spyglassTargetList.innerHTML = '';
      targets.forEach((t) => {
        const count = typeof t.cardCount === 'number' ? t.cardCount : t.hand.length;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'target-pick-btn';
        btn.innerHTML = `
          <span class="target-pick-left">
            <span class="emoji-icon" style="font-size:1.35rem">${this._escapeHtml(t.avatar)}</span>
            <span>${this._escapeHtml(t.name)}</span>
          </span>
          <span class="target-pick-meta">手牌 ${count} 張 · ${'❤️'.repeat(t.hp)}</span>
        `;
        btn.addEventListener('click', () => {
          this._closeModal(this.dom.modalSpyglassPick);
          if (this.isOnlineMode) {
            this.selectedCardIds.clear();
            this.mp.useSkill(cardId, t.id);
            return;
          }
          this._activateSpyglassHuman(cardId, t);
        });
        this.dom.spyglassTargetList.appendChild(btn);
      });
      this._openModal(this.dom.modalSpyglassPick);
    }

    _activateSpyglassHuman(cardId, targetPlayer) {
      const human = this.state.players[0];
      const idx = human.hand.findIndex((c) => c.id === cardId);
      if (idx === -1) return;
      human.hand.splice(idx, 1);
      this.selectedCardIds.clear();
      this.state.usedSkillThisTurn = true;
      this.audio.playSfx('skill');

      const sampled = shuffle(targetPlayer.hand).slice(0, Math.min(2, targetPlayer.hand.length));
      human.speech = `🕵️ 偷看了 ${targetPlayer.name} 的牌`;
      human.speechType = 'skill';
      this._setArenaLog(`${human.avatar} ${human.name} 明牌發動【🕵️ 透視鏡】，窺視了 ${targetPlayer.avatar} ${targetPlayer.name} 的 ${sampled.length} 張手牌！`);
      this._renderAll();

      // Pause turn timer while viewing peek modal (4 seconds)
      this.turnPaused = true;
      this.dom.spyglassViewDesc.textContent = `你正在窺視 ${targetPlayer.avatar} ${targetPlayer.name} 的隨機 ${sampled.length} 張手牌（本回合目標：${this.state.targetRank}）：`;
      this.dom.spyglassCardsPreview.innerHTML = '';
      sampled.forEach((c) => {
        this.dom.spyglassCardsPreview.appendChild(this._createCardElement(c, { interactive: false, small: false }));
      });
      this._openModal(this.dom.modalSpyglassView);

      let remainMs = SPYGLASS_SECONDS * 1000;
      const start = performance.now();
      this.dom.peekCountdownBadge.textContent = '4.0s';
      this.dom.peekProgressFill.style.width = '100%';

      if (this.peekInterval) clearInterval(this.peekInterval);
      this.peekInterval = setInterval(() => {
        const elapsed = performance.now() - start;
        remainMs = Math.max(0, SPYGLASS_SECONDS * 1000 - elapsed);
        this.dom.peekCountdownBadge.textContent = `${(remainMs / 1000).toFixed(1)}s`;
        this.dom.peekProgressFill.style.width = `${(remainMs / (SPYGLASS_SECONDS * 1000)) * 100}%`;

        if (remainMs <= 0) {
          clearInterval(this.peekInterval);
          this.peekInterval = null;
          this._closeModal(this.dom.modalSpyglassView);
          this.turnPaused = false;
          if (human.hand.length === 0) {
            this._finishEmptySkillTurn(human);
          }
        }
      }, 60);
    }

    _activateBoomerang(player, cardId) {
      const idx = player.hand.findIndex((c) => c.id === cardId);
      if (idx === -1) return;
      player.hand.splice(idx, 1);
      this.selectedCardIds.clear();

      this.state.direction *= -1;
      this.state.usedSkillThisTurn = true;
      this.state.boomerangActiveThisTurn = true;
      this.audio.playSfx('skill');

      const dirLabel = this.state.direction === 1 ? '順時針 ↻' : '逆時針 ↺';
      player.speech = `🔄 反轉順序！`;
      player.speechType = 'skill';
      this.showToast(`🔄 ${player.name} 發動迴旋鏢！出牌順序反轉為「${dirLabel}」，出牌限時縮短為 8 秒`, 'gold');
      this._setArenaLog(`${player.avatar} ${player.name} 明牌發動【🔄 迴旋鏢】，出牌順序改為 ${dirLabel}！`);

      if (player.isHuman) {
        this._shortenHumanTimerToBoomerang();
      }
      this._renderAll();

      if (player.hand.length === 0) {
        this._finishEmptySkillTurn(player);
      }
    }

    _finishEmptySkillTurn(player) {
      if (this.turnTimerInterval) {
        clearInterval(this.turnTimerInterval);
        this.turnTimerInterval = null;
      }
      this.dom.turnTimerPill.hidden = true;
      this._setArenaLog(`${player.avatar} ${player.name} 使用技能後已無剩餘手牌，輪到下一位玩家。`);
      const nextIdx = this._findNextPlayerIdx(player.seatIndex, true);
      if (nextIdx === -1) {
        this._schedule(() => this._startNextRound(player.seatIndex), 800);
      } else {
        this.state.currentTurnIdx = nextIdx;
        this._schedule(() => this._beginTurn(), 800);
      }
    }

    _onHumanPlayCards() {
      if (!this.state || this.state.phase !== 'PLAY') return;
      const human = this.state.players[0];
      if (!human || this.state.currentTurnIdx !== 0) return;
      const ids = Array.from(this.selectedCardIds);
      if (ids.length < 1 || ids.length > 3) return;

      if (this.isOnlineMode) {
        this.selectedCardIds.clear();
        this.dom.btnPlayCards.disabled = true;
        this.mp.playCards(ids);
        return;
      }

      if (this.turnTimerInterval) {
        clearInterval(this.turnTimerInterval);
        this.turnTimerInterval = null;
      }
      this.dom.turnTimerPill.hidden = true;
      this._executeFaceDownPlay(human, ids);
    }

    /* ==================== AI Turn ==================== */
    _runAiTurn(aiPlayer) {
      aiPlayer.speech = '🤔 思考中…';
      aiPlayer.speechType = '';
      this._renderSeats();

      const thinkDelay = this.fastForward ? 260 : 950 + Math.floor(Math.random() * 850);
      this._schedule(() => {
        if (!this.state || this.state.phase !== 'PLAY') return;

        // 1. Optional Skill before playing face-down
        const skillDecision = this.ai.decideSkill(aiPlayer, this.state);
        if (skillDecision) {
          if (skillDecision.kind === 'spyglass') {
            const target = this.state.players.find((p) => p.id === skillDecision.targetId);
            const cIdx = aiPlayer.hand.findIndex((c) => c.id === skillDecision.cardId);
            if (target && cIdx !== -1) {
              aiPlayer.hand.splice(cIdx, 1);
              const peeked = shuffle(target.hand).slice(0, Math.min(2, target.hand.length));
              this.ai.recordPeek(aiPlayer.id, target.id, peeked);
              this.audio.playSfx('skill');
              aiPlayer.speech = `🕵️ 偷看 ${target.name}！`;
              aiPlayer.speechType = 'skill';
              this.showToast(`🕵️ ${aiPlayer.avatar} ${aiPlayer.name} 對 ${target.name} 發動了透視鏡！`, 'gold');
              this._setArenaLog(`${aiPlayer.avatar} ${aiPlayer.name} 明牌使用【🕵️ 透視鏡】偷看了 ${target.name} 的 2 張牌。`);
              this._renderAll();
            }
          } else if (skillDecision.kind === 'boomerang') {
            this._activateBoomerang(aiPlayer, skillDecision.cardId);
          }

          // After skill, AI plays face-down after short pause
          this._schedule(() => {
            if (!this.state || this.state.phase !== 'PLAY') return;
            if (aiPlayer.hand.length === 0) {
              this._finishEmptySkillTurn(aiPlayer);
              return;
            }
            const cardIds = this.ai.decidePlay(aiPlayer, this.state);
            this._executeFaceDownPlay(aiPlayer, cardIds);
          }, this.fastForward ? 250 : 900);
          return;
        }

        // 2. Normal face-down play
        const cardIds = this.ai.decidePlay(aiPlayer, this.state);
        this._executeFaceDownPlay(aiPlayer, cardIds);
      }, thinkDelay);
    }

    /* ==================== Face-Down Play & 6s Challenge Window ==================== */
    _executeFaceDownPlay(player, cardIds) {
      const played = [];
      cardIds.forEach((id) => {
        const idx = player.hand.findIndex((c) => c.id === id);
        if (idx !== -1) played.push(player.hand.splice(idx, 1)[0]);
      });
      if (played.length === 0) return;

      this.selectedCardIds.clear();
      this.state.tablePile.push(...played);
      this.state.lastPlay = {
        playerId: player.id,
        seatIndex: player.seatIndex,
        cards: played,
        targetRank: this.state.targetRank,
      };

      this.audio.playSfx('card_place');
      player.speech = `宣告出了 ${played.length} 張 ${this.state.targetRank}`;
      player.speechType = '';

      this._setArenaStatus(`${player.avatar} ${player.name} 宣告出了 ${played.length} 張【${this.state.targetRank}】`);
      this._setArenaLog(
        player.hand.length === 0
          ? `${player.avatar} ${player.name} 已打光所有手牌！這是最後一次抓包機會！`
          : `6 秒質疑階段：懷疑吹牛就按下【🚨 抓！】`
      );

      this._startChallengePhase(player);
    }

    _startChallengePhase(actor) {
      this.state.phase = 'CHALLENGE';
      const human = this.state.players[0];
      const humanCanCatch = human.alive && actor.id !== human.id;

      this.dom.challengeBar.hidden = false;
      this.dom.btnCatch.disabled = !humanCanCatch;
      this._renderAll();

      const totalMs = this.fastForward ? 1200 : CHALLENGE_SECONDS * 1000;
      const startTime = performance.now();
      let lastWholeSec = CHALLENGE_SECONDS;

      // Schedule AI challenge attempts (if any AI decides to call 抓!)
      const aiChallengers = this.state.players
        .filter((p) => !p.isHuman && p.alive && p.id !== actor.id)
        .map((aiP) => ({ player: aiP, decision: this.ai.decideChallenge(aiP, this.state) }))
        .filter((item) => item.decision.shouldChallenge)
        .sort((a, b) => a.decision.delayMs - b.decision.delayMs);

      if (aiChallengers.length > 0) {
        const first = aiChallengers[0];
        const delay = this.fastForward ? Math.min(500, Math.floor(first.decision.delayMs * 0.25)) : first.decision.delayMs;
        this._schedule(() => {
          if (this.state && this.state.phase === 'CHALLENGE') {
            this._triggerChallenge(first.player);
          }
        }, delay);
      }

      if (this.challengeInterval) clearInterval(this.challengeInterval);
      this.challengeInterval = setInterval(() => {
        if (!this.state || this.state.phase !== 'CHALLENGE') {
          clearInterval(this.challengeInterval);
          this.challengeInterval = null;
          return;
        }
        const elapsed = performance.now() - startTime;
        const remain = Math.max(0, totalMs - elapsed);
        const secFloat = (remain / 1000).toFixed(1);
        const wholeSec = Math.ceil(remain / 1000);

        this.dom.challengeSeconds.textContent = secFloat;
        this.dom.challengeTimerFill.style.width = `${(remain / totalMs) * 100}%`;

        if (!this.fastForward && wholeSec < lastWholeSec && wholeSec > 0 && wholeSec <= 3) {
          this.audio.playSfx('tick');
        }
        lastWholeSec = wholeSec;

        if (remain <= 0) {
          clearInterval(this.challengeInterval);
          this.challengeInterval = null;
          this._onChallengeExpired();
        }
      }, 60);
    }

    _onHumanChallenge() {
      if (!this.state || this.state.phase !== 'CHALLENGE') return;
      const human = this.state.players[0];
      if (!human || !human.alive || !this.state.lastPlay || this.state.lastPlay.playerId === human.id) return;
      if (this.isOnlineMode) {
        this.dom.btnCatch.disabled = true;
        this.mp.challenge();
        return;
      }
      this._triggerChallenge(human);
    }

    _onChallengeExpired() {
      if (!this.state || this.state.phase !== 'CHALLENGE') return;
      this.dom.challengeBar.hidden = true;

      const last = this.state.lastPlay;
      const actor = this.state.players.find((p) => p.id === last.playerId);
      const containedLie = last.cards.some((c) => !isTruthCard(c, last.targetRank));
      if (actor && containedLie) {
        actor.stats.bluffsPassed += 1;
      }

      this._setArenaLog(`無人質疑，${actor.avatar} ${actor.name} 安全過關！`);

      const nextIdx = this._findNextPlayerIdx(actor.seatIndex, true);
      if (nextIdx === -1) {
        this._schedule(() => this._startNextRound(actor.seatIndex), this.fastForward ? 300 : 800);
      } else {
        this.state.currentTurnIdx = nextIdx;
        this._schedule(() => this._beginTurn(), this.fastForward ? 250 : 650);
      }
    }

    /* ==================== Showdown & HP Deduction ==================== */
    _triggerChallenge(challenger) {
      if (this.challengeInterval) {
        clearInterval(this.challengeInterval);
        this.challengeInterval = null;
      }
      this.state.phase = 'SHOWDOWN';
      this.dom.challengeBar.hidden = true;
      this.audio.playSfx('button_catch');

      const last = this.state.lastPlay;
      const actor = this.state.players.find((p) => p.id === last.playerId);

      challenger.speech = '🚨 抓！你在吹牛！';
      challenger.speechType = 'alert';
      this._setArenaStatus(`🚨 ${challenger.avatar} ${challenger.name} 按下【抓！】質疑 ${actor.avatar} ${actor.name}！`);
      this._setArenaLog('開牌檢驗中，即將結算血量並進入下一回合…');
      this._renderSeats();

      // Reveal cards in center arena
      this.dom.pileDisplay.hidden = true;
      this.dom.showdownReveal.hidden = false;
      this.dom.showdownCards.innerHTML = '';

      const lied = last.cards.some((c) => !isTruthCard(c, last.targetRank));
      const hasBomb = last.cards.some((c) => c.kind === 'bomb');

      last.cards.forEach((card, i) => {
        const truth = isTruthCard(card, last.targetRank);
        const wrap = document.createElement('div');
        wrap.className = 'reveal-card-wrap';
        wrap.style.animationDelay = `${i * 0.12}s`;
        wrap.appendChild(this._createCardElement(card, { interactive: false, small: true }));

        const tag = document.createElement('span');
        tag.className = `reveal-tag ${truth ? 'reveal-tag--truth' : 'reveal-tag--lie'}`;
        tag.textContent = truth ? '✅ 真牌' : card.kind === 'bomb' ? '💣 炸彈×2' : '❌ 假牌';
        wrap.appendChild(tag);
        this.dom.showdownCards.appendChild(wrap);
      });

      const victim = lied ? actor : challenger;
      const winner = lied ? challenger : actor;
      const dmg = lied ? (hasBomb ? 2 : 1) : 1;

      if (lied) {
        challenger.stats.catches += 1;
        challenger.stats.damageDealt += dmg;
        actor.stats.damageTaken += dmg;
      } else {
        actor.stats.damageDealt += dmg;
        challenger.stats.damageTaken += dmg;
      }

      this.dom.showdownVerdict.className = `showdown-verdict ${lied ? 'showdown-verdict--caught' : 'showdown-verdict--safe'}`;
      if (lied) {
        this.dom.showdownVerdict.textContent = hasBomb
          ? `💥 抓包成功且引爆雙倍炸彈！${actor.avatar} ${actor.name} 扣除 ${dmg} HP！`
          : `🎯 抓包成功！${actor.avatar} ${actor.name} 吹牛露餡，扣除 1 HP！`;
      } else {
        this.dom.showdownVerdict.textContent = `🛡️ 冤枉好人！牌面全數為真，質疑者 ${challenger.avatar} ${challenger.name} 扣除 1 HP！`;
      }

      this._schedule(() => {
        this._applyDamage(victim, dmg, winner);
      }, this.fastForward ? 400 : 950);
    }

    _applyDamage(victim, dmg, winner) {
      victim.hp = Math.max(0, victim.hp - dmg);
      this.audio.playSfx('damage');

      if (victim.hp === 0 && victim.alive) {
        victim.alive = false;
        this.state.eliminatedCounter += 1;
        victim.eliminatedOrder = this.state.eliminatedCounter;
        victim.speech = '💀 已淘汰';
        victim.speechType = 'alert';
        this.showToast(`💀 ${victim.avatar} ${victim.name} 血量歸零，遭到淘汰！`, 'danger');
      } else {
        victim.speech = `💔 -${dmg} HP`;
        victim.speechType = 'alert';
      }

      this._renderAll();
      this._animateSeatDamage(victim.seatIndex, dmg);

      // If human just got eliminated while 2+ AIs remain, enable fast-forward button
      const alivePlayers = this.state.players.filter((p) => p.alive);
      if (!this.state.players[0].alive && alivePlayers.length > 1) {
        this.dom.btnSpectateSkip.hidden = false;
        this.fastForward = true;
        this._setArenaLog('你已被淘汰，正在加速觀戰剩餘玩家決戰（或點擊「快轉結算」）…');
      }

      if (alivePlayers.length <= 1) {
        this._schedule(() => this._finishGame(), this.fastForward ? 500 : 1800);
        return;
      }

      const nextStarter = victim.alive ? victim.seatIndex : winner.seatIndex;
      this._schedule(() => this._startNextRound(nextStarter), this.fastForward ? 700 : 2400);
    }

    _animateSeatDamage(seatIndex, dmg) {
      const container = this.dom.seats[seatIndex];
      if (!container) return;
      const card = container.querySelector('.seat-card') || this.dom.playerConsole;
      if (card) {
        card.classList.remove('seat-card--damaged');
        void card.offsetWidth;
        card.classList.add('seat-card--damaged');
        const badge = document.createElement('span');
        badge.className = 'damage-float';
        badge.textContent = `-${dmg} HP`;
        card.style.position = 'relative';
        card.appendChild(badge);
        setTimeout(() => badge.remove(), 1450);
      }
    }

    _fastResolveRemaining() {
      if (!this.state || this.state.phase === 'GAMEOVER') return;
      this._clearAllTimers();
      // Quickly simulate remaining AI showdown until 1 survivor remains
      let safety = 0;
      while (this.state.players.filter((p) => p.alive).length > 1 && safety < 40) {
        safety++;
        const alive = this.state.players.filter((p) => p.alive);
        const loser = alive[Math.floor(Math.random() * alive.length)];
        const others = alive.filter((p) => p.id !== loser.id);
        const hitter = others[Math.floor(Math.random() * others.length)];
        loser.hp = Math.max(0, loser.hp - 1);
        loser.stats.damageTaken += 1;
        hitter.stats.damageDealt += 1;
        if (Math.random() < 0.6) hitter.stats.catches += 1;
        if (loser.hp === 0) {
          loser.alive = false;
          this.state.eliminatedCounter += 1;
          loser.eliminatedOrder = this.state.eliminatedCounter;
        }
      }
      this._finishGame();
    }

    /* ==================== 2.4 Game Over Modal ==================== */
    _finishGame() {
      if (!this.state || this.state.phase === 'GAMEOVER') return;
      this._clearAllTimers();
      this.state.phase = 'GAMEOVER';
      this.dom.challengeBar.hidden = true;
      this.dom.turnTimerPill.hidden = true;
      this.dom.btnSpectateSkip.hidden = true;

      // Sort 1st ~ 4th: alive champion first, then descending elimination order
      const ranked = this.state.players.slice().sort((a, b) => {
        if (a.alive !== b.alive) return a.alive ? -1 : 1;
        return (b.eliminatedOrder || 0) - (a.eliminatedOrder || 0);
      });

      const champion = ranked[0];
      const humanWon = champion.isHuman;
      const humanRank = ranked.findIndex((p) => p.isHuman) + 1;

      this.audio.playSfx(humanWon ? 'win' : 'damage');

      this.dom.gameoverHeader.classList.toggle('gameover-header--eliminated', !humanWon);
      this.dom.gameoverCrown.textContent = humanWon ? '🏆' : '💀';
      this.dom.gameoverBadge.textContent = humanWon ? 'VICTORY' : 'ELIMINATED';
      this.dom.gameoverBanner.textContent = humanWon ? '勝利！你是最後的贏家' : `已淘汰・最終排名第 ${humanRank} 名`;
      this.dom.gameoverChampion.textContent = `本局冠軍：${champion.avatar} ${champion.name}`;

      // Awards
      const topCatcher = ranked.slice().sort((a, b) => b.stats.catches - a.stats.catches)[0];
      const topBluffer = ranked.slice().sort((a, b) => b.stats.bluffsPassed - a.stats.bluffsPassed)[0];

      const rankLabels = ['🥇 1st', '🥈 2nd', '🥉 3rd', '4th'];
      this.dom.gameoverStatsBody.innerHTML = '';
      ranked.forEach((p, idx) => {
        const tr = document.createElement('tr');
        if (p.isHuman) tr.className = 'stats-row--human';
        tr.innerHTML = `
          <td><strong>${rankLabels[idx]}</strong></td>
          <td><span class="emoji-icon">${p.avatar}</span> ${this._escapeHtml(p.name)}</td>
          <td>${p.stats.catches} 次</td>
          <td>${p.stats.bluffsPassed} 次</td>
          <td>${p.stats.damageDealt} / ${p.stats.damageTaken}</td>
        `;
        this.dom.gameoverStatsBody.appendChild(tr);
      });

      const awards = [];
      if (topCatcher && topCatcher.stats.catches > 0) {
        awards.push(`🎯 抓包王：${topCatcher.avatar} ${topCatcher.name}（${topCatcher.stats.catches} 次）`);
      }
      if (topBluffer && topBluffer.stats.bluffsPassed > 0) {
        awards.push(`🎭 演技派：${topBluffer.avatar} ${topBluffer.name}（${topBluffer.stats.bluffsPassed} 次）`);
      }
      if (awards.length === 0) {
        awards.push(`🃏 共進行 ${this.state.roundNumber} 回合心理博弈`);
      }

      this.dom.gameoverAwards.innerHTML = awards
        .map((txt) => `<span class="award-chip">${this._escapeHtml(txt)}</span>`)
        .join('');

      const humanPlayer = this.state.players[0];
      const myTitle =
        topCatcher?.id === 'human' && topCatcher.stats.catches > 0
          ? '🎯 抓包王'
          : topBluffer?.id === 'human' && topBluffer.stats.bluffsPassed > 0
          ? '🎭 演技派'
          : humanWon
          ? '🏆 牌桌主宰'
          : '🃏 心理博弈者';

      this.lastResultText = `🃏《吹牛牌：心理博弈》戰績分享\n結果：${humanWon ? '🏆 勝利 (1st)' : `第 ${humanRank} 名`}｜稱號：${myTitle}\n抓包 ${humanPlayer.stats.catches} 次・偷雞 ${humanPlayer.stats.bluffsPassed} 次・輸出 ${humanPlayer.stats.damageDealt} 傷害！`;

      this._renderAll();
      this._openModal(this.dom.modalGameover);
    }

    /* ==================== Rendering ==================== */
    _setArenaStatus(text) {
      this.dom.arenaStatusText.textContent = text;
    }

    _setArenaLog(text) {
      this.dom.arenaLog.textContent = text;
    }

    _renderAll() {
      if (!this.state) return;
      this._renderHud();
      this._renderSeats();
      this._renderPile();
      this._renderHumanConsole();
    }

    _renderHud() {
      const s = this.state;
      this.dom.hudRound.textContent = s.roomCode
        ? `房號 ${s.roomCode} · 第 ${s.roundNumber} 回合`
        : `第 ${s.roundNumber} 回合`;
      this.dom.hudTargetCard.textContent = s.targetRank;
      this.dom.hudTargetCard.classList.toggle('target-card-badge--red', s.targetRank === 'Q');

      const cw = s.direction === 1;
      this.dom.hudDirectionArrow.textContent = cw ? '↻' : '↺';
      this.dom.hudDirectionText.textContent = cw ? '順時針' : '逆時針';
      this.dom.hudDirection.classList.toggle('is-reversed', !cw);
    }

    _renderSeats() {
      const s = this.state;
      // Render opponent seats 1, 2, 3 (hide unused slots cleanly in 2-3 player online rooms)
      for (let i = 1; i <= 3; i++) {
        const p = s.players[i];
        const seatEl = this.dom.seats[i];
        if (!p) {
          seatEl.innerHTML = '';
          seatEl.classList.add('seat-slot--empty');
          continue;
        }
        seatEl.classList.remove('seat-slot--empty');

        const isActive = s.phase === 'PLAY' && s.currentTurnIdx === i;
        const cardCount = typeof p.cardCount === 'number' ? p.cardCount : p.hand.length;
        const heartsHtml = this._renderHearts(p.hp);
        const miniBacks = Array.from({ length: Math.min(cardCount, 8) }, () => '<span class="mini-back"></span>').join('');
        const speechHtml = p.speech
          ? `<div class="seat-speech ${p.speechType ? `seat-speech--${p.speechType}` : ''}">${this._escapeHtml(p.speech)}</div>`
          : '';

        seatEl.innerHTML = `
          <div class="seat-card ${isActive ? 'seat-card--active' : ''} ${!p.alive ? 'seat-card--eliminated' : ''}">
            <div class="seat-top-row">
              <div class="seat-avatar"><span class="emoji-icon">${this._escapeHtml(p.avatar)}</span></div>
              <div class="seat-identity">
                <div class="seat-name">${this._escapeHtml(p.name)}</div>
                <div class="seat-trait">${this._escapeHtml(p.trait)}</div>
              </div>
            </div>
            <div class="seat-stats-row">
              <div class="hp-hearts" aria-label="生命值 ${p.hp}">${heartsHtml}</div>
              <div class="hand-count-pill">
                <span class="mini-backs">${miniBacks}</span>
                <span>🃏 ${cardCount}</span>
              </div>
            </div>
            ${speechHtml}
          </div>
        `;
      }

      // Render Human seat summary (Index 0)
      const me = s.players[0];
      if (!me) return;
      const myTurn = s.phase === 'PLAY' && s.currentTurnIdx === 0;
      const statusTag = !me.alive
        ? '<span class="self-turn-tag self-turn-tag--dead">💀 已淘汰</span>'
        : myTurn
        ? '<span class="self-turn-tag">✨ 輪到你出牌</span>'
        : '';

      this.dom.seats[0].innerHTML = `
        <div class="self-badge">
          <div class="seat-avatar"><span class="emoji-icon">${this._escapeHtml(me.avatar)}</span></div>
          <div>
            <div class="seat-name">${this._escapeHtml(me.name)}</div>
            <div class="hp-hearts" aria-label="你的生命值 ${me.hp}">${this._renderHearts(me.hp)}</div>
          </div>
          ${statusTag}
        </div>
      `;
    }

    _renderHearts(hp) {
      let html = '';
      for (let h = 0; h < MAX_HP; h++) {
        html +=
          h < hp
            ? '<span class="emoji-icon">❤️</span>'
            : '<span class="emoji-icon hp-heart--lost">🖤</span>';
      }
      return html;
    }

    _renderPile() {
      const count =
        typeof this.state.tablePileCount === 'number'
          ? this.state.tablePileCount
          : this.state.tablePile.length;
      this.dom.pileMeta.textContent = `桌面蓋牌堆：${count} 張`;
      this.dom.pileCards.innerHTML = '';

      if (count === 0) {
        this.dom.pileCards.innerHTML = '<div class="pile-empty-slot"><span class="emoji-icon">🃏</span></div>';
        return;
      }

      const showCount = Math.min(count, 8);
      for (let i = 0; i < showCount; i++) {
        const card = document.createElement('div');
        card.className = 'table-card-back';
        const offsetX = (i - (showCount - 1) / 2) * 9;
        const rot = (i - (showCount - 1) / 2) * 4.5;
        card.style.transform = `translateX(${offsetX}px) rotate(${rot}deg)`;
        card.innerHTML = '<span class="emoji-icon">🃏</span>';
        this.dom.pileCards.appendChild(card);
      }
    }

    _renderHumanConsole() {
      const s = this.state;
      const human = s.players[0];
      const isMyTurn = s.phase === 'PLAY' && s.currentTurnIdx === 0 && human.alive;

      this.dom.playerConsole.classList.toggle('player-console--active', isMyTurn);

      // Selected cards & buttons
      const selectedCards = human.hand.filter((c) => this.selectedCardIds.has(c.id));
      const count = selectedCards.length;

      // Play button
      this.dom.btnPlayCards.disabled = !isMyTurn || count < 1 || count > 3;
      this.dom.btnPlayLabel.textContent = count > 0 ? `蓋牌出牌 (${count} 張)` : '蓋牌出牌';

      // Special Skill Button (Spyglass or Boomerang when single-selected on your turn)
      const singleCard = count === 1 ? selectedCards[0] : null;
      if (isMyTurn && singleCard && (singleCard.kind === 'spyglass' || singleCard.kind === 'boomerang')) {
        this.dom.btnUseSkill.hidden = false;
        if (singleCard.kind === 'spyglass') {
          this.dom.btnSkillIcon.textContent = '🕵️';
          this.dom.btnSkillLabel.textContent = '發動透視鏡';
        } else {
          this.dom.btnSkillIcon.textContent = '🔄';
          this.dom.btnSkillLabel.textContent = '發動迴旋鏢';
        }
      } else {
        this.dom.btnUseSkill.hidden = true;
      }

      // Dynamic hint
      if (!human.alive) {
        this.dom.playerHandHint.textContent = '💀 你已淘汰，可觀戰或點擊「快轉結算」查看戰績';
      } else if (isMyTurn) {
        if (singleCard && singleCard.kind === 'spyglass') {
          this.dom.playerHandHint.textContent = '💡 可按【發動透視鏡】明牌偷看對手 2 張牌，或直接【蓋牌出牌】虛張聲勢';
        } else if (singleCard && singleCard.kind === 'boomerang') {
          this.dom.playerHandHint.textContent = '💡 可按【發動迴旋鏢】立即反轉順序（限時縮短為 8 秒），或直接蓋牌';
        } else if (selectedCards.some((c) => c.kind === 'bomb')) {
          this.dom.playerHandHint.textContent = '⚠️ 已選取 💣 雙倍炸彈：安全過關無事，被抓包將扣 2 HP！';
        } else {
          this.dom.playerHandHint.textContent = `輪到你了！點擊選取 1～3 張牌蓋下（本回合指定牌：${s.targetRank}）`;
        }
      } else if (s.phase === 'CHALLENGE') {
        this.dom.playerHandHint.textContent =
          s.lastPlay && s.lastPlay.playerId === human.id
            ? '等待其他玩家決定是否抓包…'
            : '🚨 6 秒質疑中！覺得他在吹牛就按下中央【抓！】';
      } else {
        this.dom.playerHandHint.textContent = `等待其他玩家行動中…（本回合指定牌：${s.targetRank}）`;
      }

      // Render Hand Cards
      this.dom.playerHand.innerHTML = '';
      if (human.hand.length === 0) {
        const note = document.createElement('div');
        note.className = 'hand-empty-note';
        note.textContent = human.alive ? '✅ 本回合手牌已全數打出，安全觀望中！' : '💀 已退出本局牌桌';
        this.dom.playerHand.appendChild(note);
        return;
      }

      human.hand.forEach((card) => {
        const selected = this.selectedCardIds.has(card.id);
        const cardEl = this._createCardElement(card, {
          interactive: isMyTurn,
          selected,
          small: false,
          highlightTruth: isTruthCard(card, s.targetRank),
        });
        if (isMyTurn) {
          cardEl.addEventListener('click', () => this._toggleCardSelection(card.id));
        }
        this.dom.playerHand.appendChild(cardEl);
      });
    }

    _createCardElement(card, { interactive = false, selected = false, small = false, highlightTruth = false } = {}) {
      const meta = RANK_META[card.rank] || { label: card.rank, emoji: '🃏', tag: '', red: false };
      const el = document.createElement(interactive ? 'button' : 'div');
      if (interactive) el.type = 'button';

      const classes = ['playing-card'];
      if (small) classes.push('playing-card--sm');
      if (interactive) classes.push('playing-card--interactive');
      if (selected) classes.push('playing-card--selected');
      if (meta.red) classes.push('playing-card--red');
      if (card.kind === 'joker') classes.push('playing-card--joker');
      if (card.kind === 'spyglass' || card.kind === 'boomerang') classes.push('playing-card--special');
      if (card.kind === 'bomb') classes.push('playing-card--bomb');
      if (highlightTruth) classes.push('playing-card--target-match');
      el.className = classes.join(' ');

      const isEmojiCenter = card.kind !== 'base';
      const footerClass =
        highlightTruth || card.kind === 'joker'
          ? 'card-footer-tag card-footer-tag--truth'
          : card.kind === 'bomb'
          ? 'card-footer-tag card-footer-tag--bomb'
          : card.kind === 'spyglass' || card.kind === 'boomerang'
          ? 'card-footer-tag card-footer-tag--skill'
          : 'card-footer-tag';

      const footerText =
        card.kind === 'base' ? (highlightTruth ? '✅ 真牌' : '基礎牌') : meta.tag;

      el.innerHTML = `
        <div class="card-corner">
          <span>${meta.label}</span>
          <span class="emoji-icon">${meta.emoji}</span>
        </div>
        <div class="card-center-glyph ${isEmojiCenter ? 'card-center-glyph--emoji' : ''}">
          ${isEmojiCenter ? meta.emoji : meta.label}
        </div>
        <div class="${footerClass}">${footerText}</div>
      `;

      return el;
    }

    _escapeHtml(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    window.liarsDeckApp = new LiarsDeckApp();
  });
})();
