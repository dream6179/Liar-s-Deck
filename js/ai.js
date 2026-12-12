/**
 * 🤖 AIController — Three distinct tabletop personalities with memory,
 * card-counting intuition, special card skills, and bluffing psychology.
 */
(function () {
  const AI_PROFILES = [
    {
      id: 'ai-owl',
      name: '貓頭鷹',
      avatar: '🦉',
      trait: '謹慎學者',
      style: 'conservative',
      bluffRate: 0.24,
      challengeBias: -0.06,
      skillRate: 0.72,
    },
    {
      id: 'ai-fox',
      name: '阿狐',
      avatar: '🦊',
      trait: '狡猾賭徒',
      style: 'reckless',
      bluffRate: 0.56,
      challengeBias: 0.12,
      skillRate: 0.65,
    },
    {
      id: 'ai-wolf',
      name: '灰狼',
      avatar: '🐺',
      trait: '冷面分析',
      style: 'analytical',
      bluffRate: 0.36,
      challengeBias: 0.05,
      skillRate: 0.85,
    },
  ];

  function isTruthCard(card, targetRank) {
    return card.kind === 'joker' || (card.kind === 'base' && card.rank === targetRank);
  }

  class AIController {
    constructor() {
      // Round-scoped memory: { [aiId]: { peeked: { [targetPlayerId]: Card[] } } }
      this.memory = {};
    }

    resetRoundMemory() {
      this.memory = {};
    }

    recordPeek(aiId, targetId, cards) {
      if (!this.memory[aiId]) this.memory[aiId] = { peeked: {} };
      this.memory[aiId].peeked[targetId] = cards.slice();
    }

    static getProfiles() {
      return AI_PROFILES.map((p) => ({ ...p }));
    }

    /**
     * Optionally choose a face-up skill card (Spyglass or Boomerang) before face-down play.
     */
    decideSkill(player, state) {
      const hand = player.hand;
      if (hand.length <= 1) return null; // Keep at least 1 card to play face-down

      const spyglass = hand.find((c) => c.kind === 'spyglass');
      if (spyglass && Math.random() < (player.skillRate || 0.7)) {
        const opponents = state.players.filter(
          (p) => p.id !== player.id && p.alive && p.hand.length > 0
        );
        if (opponents.length > 0) {
          // Prefer opponent with most cards or highest HP
          opponents.sort((a, b) => b.hand.length - a.hand.length || b.hp - a.hp);
          return { cardId: spyglass.id, kind: 'spyglass', targetId: opponents[0].id };
        }
      }

      const boomerang = hand.find((c) => c.kind === 'boomerang');
      if (boomerang && Math.random() < 0.52) {
        return { cardId: boomerang.id, kind: 'boomerang' };
      }

      return null;
    }

    /**
     * Select 1~3 cards to place face down.
     */
    decidePlay(player, state) {
      const hand = player.hand;
      if (hand.length === 0) return [];

      const targetRank = state.targetRank;
      const truths = hand.filter((c) => isTruthCard(c, targetRank));
      const normalFakes = hand.filter((c) => !isTruthCard(c, targetRank) && c.kind !== 'bomb');
      const bomb = hand.find((c) => c.kind === 'bomb');

      const maxPlay = Math.min(3, hand.length);
      const bluffRoll = Math.random();

      // If AI holds truth cards and chooses to play honestly
      if (truths.length > 0 && bluffRoll > (player.bluffRate || 0.35)) {
        const count = Math.min(truths.length, Math.random() < 0.65 ? Math.min(2, truths.length) : maxPlay);
        // Prefer playing base target cards before Joker
        const sortedTruths = truths.slice().sort((a, b) => (a.kind === 'joker' ? 1 : 0) - (b.kind === 'joker' ? 1 : 0));
        return sortedTruths.slice(0, Math.max(1, count)).map((c) => c.id);
      }

      // Otherwise bluff (either forced because 0 truths, or intentional psychology)
      const chosen = [];

      // Reckless Fox or player at full HP may try to sneakily dump the Double Bomb
      if (bomb && (player.hp >= 3 || player.style === 'reckless') && Math.random() < 0.42) {
        chosen.push(bomb);
        // Often pairs bomb with 1 card to look less odd, or plays 1 card quietly
        if (truths.length > 0 && Math.random() < 0.45 && chosen.length < maxPlay) {
          chosen.push(truths[0]);
        }
        return chosen.map((c) => c.id);
      }

      // Mix 1 truth + 1 fake or play 1-2 fakes
      const wantCount =
        player.style === 'reckless'
          ? Math.min(maxPlay, Math.random() < 0.35 ? 3 : 2)
          : Math.min(maxPlay, Math.random() < 0.68 ? 1 : 2);

      if (truths.length > 0 && Math.random() < 0.4 && chosen.length < wantCount) {
        chosen.push(truths[0]);
      }

      const pool = [...normalFakes, ...(bomb ? [bomb] : []), ...truths.slice(chosen.length)];
      for (const c of pool) {
        if (chosen.length >= wantCount) break;
        if (!chosen.includes(c)) chosen.push(c);
      }

      if (chosen.length === 0) {
        chosen.push(hand[0]);
      }

      return chosen.slice(0, maxPlay).map((c) => c.id);
    }

    /**
     * Decide whether an AI wants to call 抓! (Challenge) during the 6-second window.
     */
    decideChallenge(aiPlayer, state) {
      const last = state.lastPlay;
      if (!last || last.playerId === aiPlayer.id || !aiPlayer.alive) {
        return { shouldChallenge: false, delayMs: 0 };
      }

      const targetRank = state.targetRank;
      const myTruthCount = aiPlayer.hand.filter((c) => isTruthCard(c, targetRank)).length;
      const claimedCount = last.cards.length;
      const totalTableCards = state.tablePile.length;

      // Base suspicion from number of cards claimed
      let suspicion = 0.14;
      if (claimedCount === 2) suspicion += 0.14;
      if (claimedCount === 3) suspicion += 0.36;

      // Deck math: only 6 target cards + 2 Jokers = 8 max true cards in entire 24-card deck!
      const knownAndClaimed = myTruthCount + totalTableCards;
      if (knownAndClaimed >= 8) {
        suspicion += 0.42;
      } else if (knownAndClaimed >= 6) {
        suspicion += 0.2;
      }

      // If the player who just played now has 0 cards left, high urgency to challenge
      const actor = state.players.find((p) => p.id === last.playerId);
      if (actor && actor.hand.length === 0) {
        suspicion += 0.26;
      }

      // Check Spyglass memory!
      const mem = this.memory[aiPlayer.id]?.peeked?.[last.playerId];
      if (mem && mem.length > 0) {
        const fakePeeked = mem.filter((c) => !isTruthCard(c, targetRank)).length;
        if (fakePeeked >= 2) suspicion += 0.28;
        else if (fakePeeked === 1) suspicion += 0.1;
        else suspicion -= 0.12;
      }

      // Caution when at 1 HP
      if (aiPlayer.hp === 1 && aiPlayer.style !== 'reckless') {
        suspicion -= 0.12;
      }

      // Personality bias
      suspicion += aiPlayer.challengeBias || 0;

      // Analytical Wolf trusts math even more strongly
      if (aiPlayer.style === 'analytical' && knownAndClaimed >= 7) {
        suspicion += 0.16;
      }

      const clamped = Math.max(0.05, Math.min(0.88, suspicion));
      const shouldChallenge = Math.random() < clamped;

      // Natural reaction time within 6-second window (1.4s ~ 4.7s)
      const delayMs = 1400 + Math.floor(Math.random() * 3300);
      return { shouldChallenge, delayMs };
    }
  }

  window.AIController = AIController;
})();
