/**
 * AI CONVERSATION ENGINE
 *
 * The brain of the system. Receives a conversation history and business context,
 * calls Claude, and returns:
 * - The AI's response text
 * - Extracted lead data
 * - Detected urgency / hot lead status
 * - Any actions to take (notify staff, escalate, etc.)
 */

import Anthropic from '@anthropic-ai/sdk';
import { buildSystemPrompt, buildLeadExtractionPrompt } from './prompts/base.js';
import { autoShopPrompt } from './prompts/industries/autoShop.js';
import { barberPrompt } from './prompts/industries/barber.js';
import { hvacPrompt } from './prompts/industries/hvac.js';
import { towingPrompt } from './prompts/industries/towing.js';
import { generalPrompt } from './prompts/industries/general.js';
import { detectHotLead } from '../utils/hotLeadDetector.js';
import logger from '../utils/logger.js';

const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });

// Map industry slug → industry prompt
const INDUSTRY_PROMPTS = {
  auto_shop: autoShopPrompt,
  tire_shop: autoShopPrompt,
  mobile_mechanic: autoShopPrompt,
  dealership: autoShopPrompt,
  barber: barberPrompt,
  salon: barberPrompt,
  med_spa: barberPrompt,
  hvac: hvacPrompt,
  plumbing: hvacPrompt,
  electrician: hvacPrompt,
  roofing: hvacPrompt,
  towing: towingPrompt,
  roadside: towingPrompt,
  general: generalPrompt,
  lawn: generalPrompt,
  construction: generalPrompt,
};

/**
 * Generate an AI response for an inbound customer message.
 *
 * @param {object} params
 * @param {object} params.business - Business row from DB
 * @param {object} params.conversation - Conversation row from DB
 * @param {Array}  params.messageHistory - Array of {direction, body} message objects
 * @param {string} params.inboundMessage - The latest customer message
 * @param {boolean} params.isAfterHours - Whether it's currently after business hours
 * @returns {Promise<{responseText: string, extractedData: object, hotLead: boolean, hotLeadReason: string, shouldEscalate: boolean}>}
 */
export async function generateResponse({
  business,
  conversation,
  messageHistory,
  inboundMessage,
  isAfterHours,
}) {
  const industryPrompt = INDUSTRY_PROMPTS[business.industry] || generalPrompt;

  // Build system prompt: base + industry-specific instructions
  const systemPrompt = buildSystemPrompt(business, isAfterHours, conversation.stage)
    + '\n\n'
    + industryPrompt;

  // Format message history into Claude's messages format
  // Note: Claude requires alternating user/assistant messages
  const messages = buildMessageHistory(messageHistory, inboundMessage);

  logger.info('Calling Claude API', {
    business_id: business.id,
    conversation_id: conversation.id,
    message_count: messages.length,
  });

  let responseText;
  try {
    const response = await client.messages.create({
      model: business.ai_model || 'claude-sonnet-4-6',
      max_tokens: 300,   // Keep replies concise — SMS should be short
      system: systemPrompt,
      messages,
    });

    responseText = response.content[0].text.trim();
  } catch (err) {
    logger.error('Claude API error', { error: err.message });
    // Graceful fallback — never leave customer without a response
    responseText = `Hi! Thanks for reaching out to ${business.name}. We received your message and will follow up with you shortly. For urgent matters, please call us directly.`;
  }

  // Run lead extraction and hot lead detection in parallel
  const [extractedData, hotLeadResult] = await Promise.all([
    extractLeadData(messageHistory, inboundMessage, responseText),
    Promise.resolve(detectHotLead(inboundMessage, conversation.context)),
  ]);

  // Check if AI is suggesting escalation to human
  const shouldEscalate = checkShouldEscalate(responseText, inboundMessage);

  return {
    responseText,
    extractedData,
    hotLead: hotLeadResult.isHot,
    hotLeadReason: hotLeadResult.reason,
    shouldEscalate,
  };
}

/**
 * Generate the initial missed-call text-back message.
 * This is the first impression — make it count.
 *
 * @param {object} business
 * @param {boolean} isAfterHours
 * @returns {string}
 */
export function generateMissedCallMessage(business, isAfterHours) {
  if (business.custom_greeting) {
    return business.custom_greeting;
  }

  if (isAfterHours) {
    return business.after_hours_message
      || `Hi! You just called ${business.name} but we missed you — sorry about that! We're currently closed but your call matters to us. Reply with what you need and we'll get back to you first thing when we open. Or feel free to text us anytime!`;
  }

  return `Hi! You just called ${business.name} and we missed you — so sorry! We're with a customer right now. Reply here with what you need and we'll get right back to you. What can we help you with?`;
}

/**
 * Generate a follow-up message for a given sequence step.
 *
 * @param {object} business
 * @param {number} step - 1 | 2 | 3
 * @param {object} conversationContext - What we know about the lead so far
 * @returns {string}
 */
export function generateFollowUpMessage(business, step, conversationContext = {}) {
  const firstName = conversationContext.name
    ? ` ${conversationContext.name.split(' ')[0]}`
    : '';

  const serviceRef = conversationContext.service_requested
    ? ` about ${conversationContext.service_requested}`
    : '';

  const messages = {
    1: `Hey${firstName}! Just checking in — did you still need help${serviceRef}? We're here and ready to assist whenever you're ready.`,
    2: `Hi${firstName}, just wanted to make sure your message didn't slip through the cracks. ${business.name} here. Still happy to help with whatever you needed${serviceRef}. Just reply here!`,
    3: `Last check-in from ${business.name}${firstName ? `, ${firstName}` : ''}! We don't want to bother you, but wanted to make sure you got the help you needed. If you're still looking, just reply and we'll pick up right where we left off.`,
  };

  return messages[step] || messages[1];
}

/**
 * Generate a review request message (Growth plan feature).
 *
 * @param {object} business
 * @param {string} customerName
 * @param {string} reviewLink - Google Maps or Yelp link
 * @returns {string}
 */
export function generateReviewRequestMessage(business, customerName, reviewLink) {
  const firstName = customerName ? customerName.split(' ')[0] : 'there';
  return `Hey ${firstName}! It was great helping you at ${business.name}. If you had a good experience, would you mind leaving us a quick review? It only takes 60 seconds and really helps our small business. Here's the link: ${reviewLink} — Thank you so much! 🙏`;
}

// ─────────────────────────────────────────────────────────────
// PRIVATE HELPERS
// ─────────────────────────────────────────────────────────────

/**
 * Convert flat message history to Claude's alternating user/assistant format.
 * Claude requires: user → assistant → user → assistant...
 */
function buildMessageHistory(messageHistory, inboundMessage) {
  const messages = [];

  for (const msg of messageHistory) {
    const role = msg.direction === 'inbound' ? 'user' : 'assistant';
    // Avoid consecutive same-role messages — merge if needed
    if (messages.length > 0 && messages[messages.length - 1].role === role) {
      messages[messages.length - 1].content += '\n' + msg.body;
    } else {
      messages.push({ role, content: msg.body });
    }
  }

  // Add the new inbound message
  if (messages.length > 0 && messages[messages.length - 1].role === 'user') {
    messages[messages.length - 1].content += '\n' + inboundMessage;
  } else {
    messages.push({ role: 'user', content: inboundMessage });
  }

  return messages;
}

/**
 * Use Claude to extract structured lead data from the conversation.
 * Runs as a separate, lightweight call to keep the main response fast.
 */
async function extractLeadData(messageHistory, inboundMessage, aiResponse) {
  const fullConversation = [
    ...messageHistory.map(m => `${m.direction === 'inbound' ? 'Customer' : 'AI'}: ${m.body}`),
    `Customer: ${inboundMessage}`,
    `AI: ${aiResponse}`,
  ].join('\n');

  try {
    const response = await client.messages.create({
      model: 'claude-haiku-4-5-20251001',  // Use faster/cheaper model for extraction
      max_tokens: 400,
      messages: [{ role: 'user', content: buildLeadExtractionPrompt(fullConversation) }],
    });

    const rawText = response.content[0].text.trim();
    // Strip markdown code fences if Claude wrapped in them
    const jsonText = rawText.replace(/^```json?\n?/, '').replace(/\n?```$/, '');
    return JSON.parse(jsonText);
  } catch (err) {
    logger.warn('Lead extraction failed, returning empty context', { error: err.message });
    return {};
  }
}

/**
 * Detect whether the AI response indicates a human should take over.
 */
function checkShouldEscalate(responseText, inboundMessage) {
  const escalationPhrases = [
    'get a real person',
    'have someone call you',
    'have a staff member',
    'have our team',
    'someone will call',
    'flagging this',
    'flag this',
    'escalate',
    'call 911',
  ];

  const combined = (responseText + ' ' + inboundMessage).toLowerCase();
  return escalationPhrases.some(phrase => combined.includes(phrase));
}
