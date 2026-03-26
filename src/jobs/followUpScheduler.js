/**
 * FOLLOW-UP SCHEDULER
 *
 * One of the highest-ROI features of the system.
 * Most businesses lose leads simply because they don't follow up.
 *
 * Schedule:
 * - Step 1: 10 minutes after last message (if no reply)
 * - Step 2: 2 hours after last message (if still no reply)
 * - Step 3: Next day at 10 AM business time (final attempt)
 *
 * A follow-up is cancelled immediately if the customer replies.
 */

import cron from 'node-cron';
import supabase from '../services/supabase.js';
import { sendSMS } from '../services/smsService.js';
import { generateFollowUpMessage } from '../ai/conversationEngine.js';
import { isOptedOut, saveMessage } from '../services/leadService.js';
import logger from '../utils/logger.js';

const FOLLOW_UP_DELAYS = {
  1: 10 * 60 * 1000,      // 10 minutes
  2: 2 * 60 * 60 * 1000,  // 2 hours
  3: 22 * 60 * 60 * 1000, // ~22 hours (next day)
};

/**
 * Schedule a follow-up sequence for a conversation.
 * Replaces any existing pending follow-ups (idempotent).
 *
 * @param {object} business
 * @param {object} conversation
 * @param {object} conversationContext - What we know about the lead
 */
export async function scheduleFollowUpSequence(business, conversation, conversationContext = {}) {
  // Cancel existing pending follow-ups first
  await cancelFollowUps(conversation.id);

  const now = new Date();

  // Create all 3 follow-up records in one insert
  const followUps = Object.entries(FOLLOW_UP_DELAYS).map(([step, delayMs]) => ({
    conversation_id: conversation.id,
    business_id: business.id,
    phone: conversation.phone,
    sequence_step: parseInt(step),
    message_body: generateFollowUpMessage(business, parseInt(step), conversationContext),
    scheduled_at: new Date(now.getTime() + delayMs).toISOString(),
    status: 'pending',
  }));

  const { error } = await supabase.from('follow_ups').insert(followUps);

  if (error) {
    logger.error('Failed to schedule follow-ups', {
      conversation_id: conversation.id,
      error: error.message,
    });
  } else {
    logger.info('Follow-up sequence scheduled', {
      conversation_id: conversation.id,
      steps: 3,
    });
  }
}

/**
 * Cancel all pending follow-ups for a conversation.
 * Called when the customer replies.
 */
export async function cancelFollowUps(conversationId) {
  const { error } = await supabase
    .from('follow_ups')
    .update({ status: 'cancelled' })
    .eq('conversation_id', conversationId)
    .eq('status', 'pending');

  if (error) {
    logger.warn('Failed to cancel follow-ups', { conversationId, error: error.message });
  }
}

/**
 * Schedule a single review request (Growth plan feature).
 *
 * @param {object} business
 * @param {object} lead
 * @param {string} reviewLink - Google Maps review link
 * @param {number} delayHours - Hours after service to send (default: 2 hours)
 */
export async function scheduleReviewRequest(business, lead, reviewLink, delayHours = 2) {
  if (!business.review_requests_enabled) return;

  const { generateReviewRequestMessage } = await import('../ai/conversationEngine.js');
  const messageBody = generateReviewRequestMessage(business, lead.name, reviewLink);
  const scheduledAt = new Date(Date.now() + delayHours * 60 * 60 * 1000).toISOString();

  await supabase.from('review_requests').insert({
    business_id: business.id,
    lead_id: lead.id,
    phone: lead.phone,
    review_link: reviewLink,
    message_body: messageBody,
    scheduled_at: scheduledAt,
    status: 'pending',
  });

  logger.info('Review request scheduled', {
    business_id: business.id,
    lead_id: lead.id,
    scheduled_at: scheduledAt,
  });
}

// ─────────────────────────────────────────────────────────────
// CRON WORKER
// Runs every minute, sends any due follow-ups.
// ─────────────────────────────────────────────────────────────

let cronStarted = false;

export function startFollowUpWorker() {
  if (cronStarted) return;
  cronStarted = true;

  // Run every minute
  cron.schedule('* * * * *', async () => {
    await processDueFollowUps();
    await processDueReviewRequests();
  });

  logger.info('Follow-up worker started (runs every minute)');
}

async function processDueFollowUps() {
  const now = new Date().toISOString();

  // Fetch all pending follow-ups that are due
  const { data: dueFollowUps, error } = await supabase
    .from('follow_ups')
    .select('*, conversation:conversations(status, ai_enabled, phone, business_id)')
    .eq('status', 'pending')
    .lte('scheduled_at', now)
    .limit(50); // Process in batches

  if (error) {
    logger.error('Error fetching due follow-ups', { error: error.message });
    return;
  }

  if (!dueFollowUps || dueFollowUps.length === 0) return;

  logger.info(`Processing ${dueFollowUps.length} due follow-ups`);

  for (const followUp of dueFollowUps) {
    await processFollowUp(followUp);
  }
}

async function processFollowUp(followUp) {
  try {
    const conversation = followUp.conversation;

    // Skip if conversation is closed, opted out, or human took over
    if (!conversation || ['opted_out', 'closed', 'human_takeover'].includes(conversation.status)) {
      await supabase
        .from('follow_ups')
        .update({ status: 'cancelled' })
        .eq('id', followUp.id);
      return;
    }

    // Check if there's been a recent customer reply (cancel if so)
    const { data: recentMsg } = await supabase
      .from('messages')
      .select('created_at')
      .eq('conversation_id', followUp.conversation_id)
      .eq('direction', 'inbound')
      .gte('created_at', new Date(Date.now() - FOLLOW_UP_DELAYS[1]).toISOString()) // within 2 hours
      .order('created_at', { ascending: false })
      .limit(1)
      .single();

    if (recentMsg) {
      // Customer replied recently — cancel all pending follow-ups
      await cancelFollowUps(followUp.conversation_id);
      return;
    }

    // Check opt-out
    const optedOut = await isOptedOut(followUp.business_id, followUp.phone);
    if (optedOut) {
      await supabase
        .from('follow_ups')
        .update({ status: 'cancelled' })
        .eq('id', followUp.id);
      return;
    }

    // Get the business Twilio number
    const { data: business } = await supabase
      .from('businesses')
      .select('twilio_number, name')
      .eq('id', followUp.business_id)
      .single();

    if (!business) return;

    // Send the follow-up
    const sent = await sendSMS({
      to: followUp.phone,
      from: business.twilio_number,
      body: followUp.message_body,
    });

    // Mark as sent
    await supabase
      .from('follow_ups')
      .update({ status: 'sent', sent_at: new Date().toISOString() })
      .eq('id', followUp.id);

    // Save to message log
    await supabase.from('messages').insert({
      conversation_id: followUp.conversation_id,
      business_id: followUp.business_id,
      direction: 'outbound',
      body: followUp.message_body,
      from_number: business.twilio_number,
      to_number: followUp.phone,
      twilio_sid: sent?.sid,
      ai_generated: true,
      message_type: 'follow_up',
    });

    logger.info('Follow-up sent', {
      follow_up_id: followUp.id,
      step: followUp.sequence_step,
      to: followUp.phone,
    });

  } catch (err) {
    logger.error('Error processing follow-up', {
      follow_up_id: followUp.id,
      error: err.message,
    });
  }
}

async function processDueReviewRequests() {
  const now = new Date().toISOString();

  const { data: dueRequests } = await supabase
    .from('review_requests')
    .select('*, business:businesses(twilio_number, review_requests_enabled)')
    .eq('status', 'pending')
    .lte('scheduled_at', now)
    .limit(20);

  if (!dueRequests || dueRequests.length === 0) return;

  for (const request of dueRequests) {
    try {
      if (!request.business?.review_requests_enabled) {
        await supabase.from('review_requests').update({ status: 'cancelled' }).eq('id', request.id);
        continue;
      }

      const optedOut = await isOptedOut(request.business_id, request.phone);
      if (optedOut) {
        await supabase.from('review_requests').update({ status: 'cancelled' }).eq('id', request.id);
        continue;
      }

      await sendSMS({
        to: request.phone,
        from: request.business.twilio_number,
        body: request.message_body,
      });

      await supabase
        .from('review_requests')
        .update({ status: 'sent', sent_at: new Date().toISOString() })
        .eq('id', request.id);

      logger.info('Review request sent', { request_id: request.id });
    } catch (err) {
      logger.error('Error sending review request', { request_id: request.id, error: err.message });
    }
  }
}
