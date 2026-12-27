/**
 * Map constants — storage channel t.me/c/5671043431/<msg>
 * copyMessage uses from_chat_id + message_id (Bot API cannot fetch private t.me/c links as HTTP URLs).
 */

export const MAP_ENABLED = true;

export const MAP_IMAGE_CHAT_ID = -1005671043431;
/** Hidden Leaf Village map (main map). 2 is kept only as a fallback image. */
export const MAP_IMAGE_MESSAGE_ID = 2;
export const MAP_IMAGE_FALLBACK_MESSAGE_ID = 2;

/** Villages shown by /map. Only the Leaf village is playable for now. */
export const VILLAGES = {
  leaf: { key: 'leaf', name: 'Hidden Leaf Village', storageMessageId: 2, link: 'https://t.me/c/5671043431/2', available: true },
  sand: { key: 'sand', name: 'Hidden Sand Village', storageMessageId: 14, link: 'https://t.me/c/5671043431/14', available: false },
};

/** Storage message ids. null → reuse main map image (2). */
export const LOCATION_IMAGES = {
  home: 2,
  hokage: 15,
  ichiraku: 12,
  training: 8,
  gate: 16,
  store: 10,
  bbq: null,
  hotsprings: null,
};

/** Human-readable links (docs / logs only — not HTTP image URLs). */
export const LOCATION_LINKS = {
  home: 'https://t.me/c/5671043431/2',
  hokage: 'https://t.me/c/5671043431/15',
  ichiraku: 'https://t.me/c/5671043431/12',
  gate: 'https://t.me/c/5671043431/16',
  training: 'https://t.me/c/5671043431/8',
  store: 'https://t.me/c/5671043431/10',
};

export const LOCATIONS = {
  hokage: { key: 'hokage', emoji: '🏯', name: 'Hokage Office' },
  ichiraku: { key: 'ichiraku', emoji: '🍜', name: 'Ichiraku Ramen' },
  bbq: { key: 'bbq', emoji: '🍖', name: 'BBQ' },
  gate: { key: 'gate', emoji: '🚪', name: 'Village Gate' },
  training: { key: 'training', emoji: '🥷', name: 'Training Ground' },
  hotsprings: { key: 'hotsprings', emoji: '♨️', name: 'Hot Springs' },
  store: { key: 'store', emoji: '🏪', name: 'Stores' },
};

export const RAMEN_MENU = {
  classic: { emoji: '🍜', name: 'Basic Ramen', cost: 200, chakra: 40 },
  miso: { emoji: '🍥', name: "Naruto's Miso Ramen", cost: 250, chakra: 50 },
  dango: { emoji: '🍡', name: 'Dango Skewers', cost: 300, chakra: 60 },
};

export const FIELD_MEAL_MENU = {
  chakra_ramen: {
    emoji: '🍜', name: 'Chakra Ramen', cost: 1000,
    duration_pct: -10, reward_pct: 0,
  },
  warrior: {
    emoji: '⚔️', name: "Warrior's Ramen", cost: 1200,
    duration_pct: 0, reward_pct: 15,
  },
  spicy: {
    emoji: '🌶️', name: 'Spicy Ramen', cost: 1500,
    duration_pct: 0, reward_pct: 25,
  },
  special: {
    emoji: '🌟', name: 'Ichiraku Special', cost: 2500,
    duration_pct: -10, reward_pct: 15,
  },
};

export const BBQ_RECOVERY_INTERVAL_SEC = 30 * 60;
export const BBQ_RECOVERY_AMOUNT = 20;
export const MAX_CHAKRA = 100;
// Instant exhaustion recovery price at the BBQ, per shinobi who needs it.
export const BBQ_HEAL_COST = 200;
