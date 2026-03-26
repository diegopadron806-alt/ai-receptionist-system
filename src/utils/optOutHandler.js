/**
 * OPT-OUT HANDLER
 *
 * TCPA compliance is non-negotiable.
 * Any customer who sends a stop word must be immediately opted out
 * and never messaged again (unless they opt back in with START).
 *
 * Note: Twilio handles opt-outs at the carrier level automatically,
 * but we track them in our own DB as well for full compliance.
 */

// TCPA-required stop words (and common variations)
const STOP_WORDS = [
  'stop', 'cancel', 'quit', 'unsubscribe', 'end',
  'stopall', 'remove', 'opt out', 'optout',
];

// Re-opt-in words
const START_WORDS = ['start', 'yes', 'subscribe', 'optin', 'opt in', 'unstop'];

/**
 * Check if a message is an opt-out request.
 * @param {string} message
 * @returns {boolean}
 */
export function isOptOut(message) {
  const normalized = message.trim().toLowerCase();
  return STOP_WORDS.includes(normalized);
}

/**
 * Check if a message is an opt-in (re-subscribe) request.
 * @param {string} message
 * @returns {boolean}
 */
export function isOptIn(message) {
  const normalized = message.trim().toLowerCase();
  return START_WORDS.includes(normalized);
}

/**
 * The legally compliant opt-out confirmation message.
 * Per TCPA: must confirm opt-out, state no more messages will be sent.
 */
export const OPT_OUT_CONFIRMATION =
  'You have been unsubscribed and will no longer receive messages from this number. Reply START at any time to re-subscribe.';

/**
 * The opt-in confirmation message.
 */
export const OPT_IN_CONFIRMATION =
  "You're back! You'll now receive messages from us again. Reply STOP at any time to unsubscribe.";
