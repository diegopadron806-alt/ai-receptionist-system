/**
 * TWILIO WEBHOOK ROUTES
 *
 * These are the entry points for everything:
 * - POST /webhooks/sms/inbound   → Customer sent a text
 * - POST /webhooks/voice/status  → Call status update (missed call detection)
 *
 * Flow for inbound SMS:
 * 1. Validate Twilio signature
 * 2. Look up business by Twilio number
 * 3. Check opt-out status
 * 4. Check if human has taken over
 * 5. Get/create conversation + lead
 * 6. Load message history
 * 7. Generate AI response
 * 8. Send response
 * 9. Save messages
 * 10. Update lead data
 * 11. Schedule follow-ups if needed
 * 12. Alert staff if hot lead
 *
 * Flow for missed call:
 * 1. Detect no-answer/busy/failed status
 * 2. Look up business
 * 3. Get/create conversation
 * 4. Send text-back within 60 seconds
 * 5. Schedule follow-up sequence
 */

import { Router } from 'express';
import { validateTwilioSignature } from '../middleware/twilioSignature.js';
import {
  getBusinessByTwilioNumber,
  getOrCreateConversation,
  getOrCreateMissedCallConversation,
  getMessageHistory,
  saveMessage,
  updateLeadData,
  updateConversationContext,
  isOptedOut,
  recordOptOut,
  setHumanTakeover,
} from '../services/leadService.js';
import { sendSMS } from '../services/smsService.js';
import { generateResponse, generateMissedCallMessage } from '../ai/conversationEngine.js';
import { isBusinessOpen } from '../utils/businessHours.js';
import { isOptOut, isOptIn, OPT_OUT_CONFIRMATION, OPT_IN_CONFIRMATION } from '../utils/optOutHandler.js';
import { normalizePhone } from '../utils/phoneUtils.js';
import { sendHotLeadAlert, sendEscalationAlert, sendNewLeadNotification } from '../services/notificationService.js';
import { scheduleFollowUpSequence, cancelFollowUps } from '../jobs/followUpScheduler.js';
import supabase from '../services/supabase.js';
import logger from '../utils/logger.js';

const router = Router();

// Apply Twilio signature validation to all webhook routes
router.use(validateTwilioSignature);

// ─────────────────────────────────────────────────────────────
// INBOUND SMS WEBHOOK
// Twilio calls this every time someone texts your business number.
// ─────────────────────────────────────────────────────────────
router.post('/sms/inbound', async (req, res) => {
  // Always respond to Twilio immediately with 200 — process async
  // This prevents Twilio from retrying and sending duplicate messages
  res.status(200).send('<Response></Response>');

  const { From, To, Body, MessageSid } = req.body;

  if (!From || !To || !Body) {
    logger.warn('Incomplete SMS webhook payload', { body: req.body });
    return;
  }

  const customerPhone = normalizePhone(From);
  const businessPhone = normalizePhone(To);
  const messageBody = Body.trim();

  logger.info('Inbound SMS received', {
    from: customerPhone,
    to: businessPhone,
    preview: messageBody.slice(0, 50),
  });

  try {
    // ── STEP 1: Look up business ──────────────────────────────
    const business = await getBusinessByTwilioNumber(businessPhone);
    if (!business) {
      logger.warn('No active business found for Twilio number', { businessPhone });
      return;
    }

    if (!business.ai_enabled) {
      logger.info('AI disabled for business', { business_id: business.id });
      return;
    }

    // ── STEP 2: Handle opt-out / opt-in ───────────────────────
    if (isOptOut(messageBody)) {
      await recordOptOut(business.id, customerPhone, messageBody.toLowerCase());
      await sendSMS({ to: customerPhone, from: businessPhone, body: OPT_OUT_CONFIRMATION });
      logger.info('Customer opted out', { business_id: business.id, phone: customerPhone });
      return;
    }

    if (isOptIn(messageBody)) {
      // Remove from opt-outs (manual re-subscribe)
      await supabase
        .from('opt_outs')
        .delete()
        .eq('business_id', business.id)
        .eq('phone', customerPhone);

      await supabase
        .from('conversations')
        .update({ status: 'active', ai_enabled: true })
        .eq('business_id', business.id)
        .eq('phone', customerPhone);

      await sendSMS({ to: customerPhone, from: businessPhone, body: OPT_IN_CONFIRMATION });
      return;
    }

    // ── STEP 3: Check opt-out status ──────────────────────────
    const optedOut = await isOptedOut(business.id, customerPhone);
    if (optedOut) {
      logger.info('Blocked message to opted-out customer', { phone: customerPhone });
      return;
    }

    // ── STEP 4: Get/create conversation + lead ────────────────
    const conversation = await getOrCreateConversation(business.id, customerPhone);

    // ── STEP 5: Check if human has taken over ─────────────────
    // If staff replied "AGENT" from their phone to take over, AI stays silent
    if (!conversation.ai_enabled || conversation.status === 'human_takeover') {
      logger.info('Human takeover active, AI skipping response', {
        conversation_id: conversation.id,
      });
      // Still save the inbound message for the record
      await saveMessage({
        conversationId: conversation.id,
        businessId: business.id,
        direction: 'inbound',
        body: messageBody,
        fromNumber: customerPhone,
        toNumber: businessPhone,
        twilioSid: MessageSid,
        messageType: 'sms',
      });
      return;
    }

    // ── STEP 6: Handle "AGENT" keyword from business owner ────
    // Business owner texts their own Twilio number with "AGENT" to take over
    // This is a special case — owner's number is different from customer's
    // We also allow "AI" to re-enable it
    if (customerPhone === normalizePhone(business.owner_phone)) {
      if (messageBody.toUpperCase() === 'AGENT') {
        // This means owner is replying to customer via the Twilio number — hand off
        await setHumanTakeover(conversation.id);
        logger.info('Human takeover initiated by owner', { conversation_id: conversation.id });
        return;
      }
    }

    // ── STEP 7: Cancel pending follow-ups (customer replied) ──
    await cancelFollowUps(conversation.id);

    // ── STEP 8: Save inbound message ──────────────────────────
    await saveMessage({
      conversationId: conversation.id,
      businessId: business.id,
      direction: 'inbound',
      body: messageBody,
      fromNumber: customerPhone,
      toNumber: businessPhone,
      twilioSid: MessageSid,
      messageType: 'sms',
    });

    // Update last customer message time for follow-up logic
    await supabase
      .from('conversations')
      .update({ last_customer_msg_at: new Date().toISOString() })
      .eq('id', conversation.id);

    // ── STEP 9: Load message history ─────────────────────────
    const messageHistory = await getMessageHistory(conversation.id, 20);

    // ── STEP 10: Check business hours ──────────────────────────
    const { isOpen } = isBusinessOpen(business.business_hours, business.timezone);

    // ── STEP 11: Generate AI response ─────────────────────────
    const {
      responseText,
      extractedData,
      hotLead,
      hotLeadReason,
      shouldEscalate,
    } = await generateResponse({
      business,
      conversation,
      messageHistory,
      inboundMessage: messageBody,
      isAfterHours: !isOpen,
    });

    // ── STEP 12: Send AI response ─────────────────────────────
    const sentMessage = await sendSMS({
      to: customerPhone,
      from: businessPhone,
      body: responseText,
    });

    // ── STEP 13: Save outbound message ────────────────────────
    await saveMessage({
      conversationId: conversation.id,
      businessId: business.id,
      direction: 'outbound',
      body: responseText,
      fromNumber: businessPhone,
      toNumber: customerPhone,
      twilioSid: sentMessage?.sid,
      twilioStatus: sentMessage?.status,
      aiGenerated: true,
      messageType: 'sms',
    });

    // ── STEP 14: Update lead data ─────────────────────────────
    const lead = conversation.lead || { id: conversation.lead_id };
    if (lead?.id && Object.keys(extractedData).length > 0) {
      await updateLeadData(lead.id, extractedData, hotLead, hotLeadReason);
    }

    // ── STEP 15: Update conversation context ──────────────────
    const updatedContext = { ...(conversation.context || {}), ...extractedData };
    await updateConversationContext(conversation.id, updatedContext);

    // ── STEP 16: Staff notifications ──────────────────────────
    const refreshedLead = { ...lead, ...extractedData };

    if (hotLead) {
      refreshedLead.hot_lead = true;
      refreshedLead.urgency = extractedData.urgency || 'high';
      await sendHotLeadAlert(business, refreshedLead, conversation, messageBody, hotLeadReason);
    } else if (shouldEscalate) {
      await setHumanTakeover(conversation.id);
      await sendEscalationAlert(business, refreshedLead, messageBody);
    } else if (messageHistory.length === 0) {
      // First message from this customer — notify business of new lead
      await sendNewLeadNotification(business, refreshedLead, messageBody);
    }

    // ── STEP 17: Schedule follow-up if no reply in 10 min ─────
    if (business.follow_up_enabled && !hotLead) {
      await scheduleFollowUpSequence(business, conversation, updatedContext);
    }

    logger.info('Inbound SMS processed successfully', {
      conversation_id: conversation.id,
      hot_lead: hotLead,
      should_escalate: shouldEscalate,
    });

  } catch (err) {
    logger.error('Error processing inbound SMS', {
      error: err.message,
      stack: err.stack,
      from: customerPhone,
      to: businessPhone,
    });
    // At this point we've already sent 200 to Twilio — try to send a fallback
    try {
      const business = await getBusinessByTwilioNumber(businessPhone);
      if (business) {
        await sendSMS({
          to: customerPhone,
          from: businessPhone,
          body: `Hi! Thanks for reaching out to ${business.name}. We received your message and will follow up shortly!`,
        });
      }
    } catch {
      // Best effort only
    }
  }
});

// ─────────────────────────────────────────────────────────────
// VOICE STATUS CALLBACK
// Twilio calls this when a call ends. We check for missed calls.
// Configure in Twilio: Voice → Phone Number → Status Callback URL
// ─────────────────────────────────────────────────────────────
router.post('/voice/status', async (req, res) => {
  res.status(200).send('<Response></Response>');

  const { CallStatus, To, From, CallDuration } = req.body;

  logger.info('Voice status callback', { status: CallStatus, to: To, from: From });

  // We only care about missed calls (no-answer, busy, or very short calls)
  const isMissedCall = ['no-answer', 'busy', 'failed'].includes(CallStatus)
    || (CallStatus === 'completed' && parseInt(CallDuration || '0') < 10);

  if (!isMissedCall) return;

  const customerPhone = normalizePhone(From);
  const businessPhone = normalizePhone(To);

  if (!customerPhone || !businessPhone) return;

  try {
    const business = await getBusinessByTwilioNumber(businessPhone);
    if (!business || !business.ai_enabled) return;

    // Check opt-out
    const optedOut = await isOptedOut(business.id, customerPhone);
    if (optedOut) return;

    const { isOpen } = isBusinessOpen(business.business_hours, business.timezone);
    const textBackMessage = generateMissedCallMessage(business, !isOpen);

    // Get or create conversation/lead
    const conversation = await getOrCreateMissedCallConversation(business.id, customerPhone);

    // Update lead source to missed_call if it's a fresh lead
    if (conversation.lead?.source === 'inbound_sms') {
      await supabase
        .from('leads')
        .update({ source: 'missed_call' })
        .eq('id', conversation.lead_id || conversation.lead?.id);
    }

    // Send text-back
    const sent = await sendSMS({
      to: customerPhone,
      from: businessPhone,
      body: textBackMessage,
    });

    // Save message
    await saveMessage({
      conversationId: conversation.id,
      businessId: business.id,
      direction: 'outbound',
      body: textBackMessage,
      fromNumber: businessPhone,
      toNumber: customerPhone,
      twilioSid: sent?.sid,
      aiGenerated: false,
      messageType: 'missed_call_alert',
    });

    // Schedule follow-ups
    if (business.follow_up_enabled) {
      await scheduleFollowUpSequence(business, conversation, {});
    }

    logger.info('Missed call text-back sent', {
      business_id: business.id,
      customer: customerPhone,
      call_status: CallStatus,
    });

  } catch (err) {
    logger.error('Error processing missed call', { error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────
// INBOUND VOICE — TwiML Response
// When a customer calls, play a brief message while we send the text.
// Configure in Twilio: Voice → Phone Number → Incoming Calls webhook
// ─────────────────────────────────────────────────────────────
router.post('/voice/inbound', async (req, res) => {
  const { To } = req.body;
  const businessPhone = normalizePhone(To);

  let businessName = 'this business';
  try {
    const business = await getBusinessByTwilioNumber(businessPhone);
    if (business) businessName = business.name;
  } catch {
    // Use default
  }

  // TwiML — play a message, then hang up (or forward to real number)
  res.set('Content-Type', 'text/xml');
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="Polly.Joanna" rate="95%">
    Hi, thanks for calling ${businessName}. We're unable to take your call right now, but don't hang up — we're sending you a text message right now so we can help you quickly. Talk to you in a second!
  </Say>
  <Hangup/>
</Response>`);
});

export default router;
