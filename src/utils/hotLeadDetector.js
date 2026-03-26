/**
 * HOT LEAD DETECTOR
 *
 * Scans customer messages for signals that indicate a high-value,
 * time-sensitive lead that needs immediate staff notification.
 *
 * Businesses lose money every minute a hot lead goes unattended.
 */

const EMERGENCY_SIGNALS = [
  // Urgency
  'asap', 'right now', 'right away', 'immediately', 'urgent', 'emergency',
  'today', 'need today', 'right away', 'as soon as possible',
  // Distress
  'stranded', 'stuck', 'broke down', 'not starting', "won't start", "doesn't start",
  'broken down', 'dead battery', 'flat tire', 'on the highway', 'on the freeway',
  'no heat', 'no ac', 'no air', 'flooding', 'leaking', 'burst pipe', 'gas leak',
  'no power', 'no electricity', 'fire', 'smoke',
  // High intent
  'ready to book', 'ready to schedule', 'want to book', 'need an appointment',
  'how much', 'how soon', 'can you come today', 'available today',
  // High value signals
  'fleet', 'multiple vehicles', 'multiple cars', 'commercial', 'business account',
];

const HIGH_VALUE_SIGNALS = [
  'cash', 'i can pay', 'how much', 'price', 'quote', 'estimate',
  'ready now', 'can start', 'need it done',
];

/**
 * Detect whether an inbound message is a "hot lead."
 *
 * @param {string} message - The customer's message text
 * @param {object} conversationContext - What we know about this lead so far
 * @returns {{ isHot: boolean, reason: string, urgency: string }}
 */
export function detectHotLead(message, conversationContext = {}) {
  const normalizedMessage = message.toLowerCase();

  // Check emergency signals
  for (const signal of EMERGENCY_SIGNALS) {
    if (normalizedMessage.includes(signal)) {
      return {
        isHot: true,
        reason: `Emergency/urgency keyword detected: "${signal}"`,
        urgency: isEmergencyLevel(signal) ? 'emergency' : 'high',
      };
    }
  }

  // Check if existing context shows high urgency
  if (conversationContext.urgency === 'emergency' || conversationContext.urgency === 'high') {
    return {
      isHot: true,
      reason: 'Lead previously marked as urgent',
      urgency: conversationContext.urgency,
    };
  }

  // Check high-value signals (less urgent but still notify)
  for (const signal of HIGH_VALUE_SIGNALS) {
    if (normalizedMessage.includes(signal)) {
      return {
        isHot: true,
        reason: `High-intent keyword: "${signal}"`,
        urgency: 'high',
      };
    }
  }

  return { isHot: false, reason: null, urgency: 'normal' };
}

function isEmergencyLevel(signal) {
  const emergencyLevel = [
    'stranded', 'stuck', 'broke down', 'broken down', 'on the highway',
    'flooding', 'burst pipe', 'gas leak', 'no heat', 'fire', 'smoke',
    'no power',
  ];
  return emergencyLevel.includes(signal);
}
