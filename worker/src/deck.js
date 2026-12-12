/**
 * 🃏 Server-authoritative 24-card deck & rule evaluator for Liar's Deck.
 * Uses Web Crypto CSPRNG (crypto.getRandomValues) to prevent seed/PRNG prediction.
 */

export const TARGET_RANKS = ['A', 'K', 'Q'];

/**
 * Unbiased cryptographically secure integer in [0, max).
 */
export function randomInt(max) {
  if (max <= 1) return 0;
  const maxUint32 = 0xffffffff;
  const limit = maxUint32 - ((maxUint32 + 1) % max);
  const buf = new Uint32Array(1);
  let value;
  do {
    crypto.getRandomValues(buf);
    value = buf[0];
  } while (value > limit);
  return value % max;
}

/**
 * Generate a short cryptographically secure ID string.
 */
export function randomId(prefix = 'id', bytes = 8) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  const hex = Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${hex}`;
}

/**
 * Cryptographically shuffled copy of an array (Fisher-Yates).
 */
export function shuffle(items) {
  const copy = items.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Pick a random target rank ('A', 'K', or 'Q').
 */
export function pickRandomTargetRank() {
  return TARGET_RANKS[randomInt(TARGET_RANKS.length)];
}

/**
 * Create and shuffle the exact 24-card Liar's Deck:
 * - Base cards (18): A x 6, K x 6, Q x 6
 * - Wildcard (2): Joker x 2
 * - Special cards (4, always treated as fake if revealed on challenge):
 *   - Spyglass (透視鏡) x 2
 *   - Boomerang (迴旋鏢) x 1
 *   - Double Bomb (雙倍炸彈) x 1
 */
export function createShuffledDeck() {
  const cards = [];
  let seq = 1;
  const add = (kind, rank, count) => {
    for (let i = 0; i < count; i++) {
      cards.push({ id: `c${seq++}`, kind, rank });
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

/**
 * Determine if a single card counts as a true card for the round's targetRank.
 * - Joker is always true.
 * - Base card matching targetRank is true.
 * - All special cards (spyglass, boomerang, bomb) are ALWAYS false when revealed.
 */
export function isTruthCard(card, targetRank) {
  return card.kind === 'joker' || (card.kind === 'base' && card.rank === targetRank);
}

/**
 * Evaluate a CHALLENGE against the last played face-down cards.
 */
export function evaluateChallenge(cards, targetRank) {
  const revealedCards = cards.map((card) => ({
    ...card,
    isTruth: isTruthCard(card, targetRank),
  }));
  const lied = revealedCards.some((c) => !c.isTruth);
  const hasBomb = revealedCards.some((c) => c.kind === 'bomb');
  const damage = lied ? (hasBomb ? 2 : 1) : 1;

  return {
    lied,
    hasBomb,
    damage,
    revealedCards,
  };
}
