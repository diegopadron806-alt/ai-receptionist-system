/**
 * LEAD SERVICE
 *
 * Manages lead creation and updates.
 * Every customer contact becomes a lead — even if they don't book.
 * Leads are the primary revenue metric for the business.
 */

import supabase from './supabase.js';
import logger from '../utils/logger.js';

/**
 * Get or create a conversation for a given business/phone combo.
 * This is the entry point for every inbound message.
 *
 * @param {string} businessId
 * @param {string} phone - Customer's E.164 phone number
 * @returns {Promise<object>} conversation row
 */
export async function getOrCreateConversation(businessId, phone) {
  // Try to find existing conversation
  const { data: existing, error: fetchError } = await supabase
    .from('conversations')
    .select('*, lead:leads(*)')
    .eq('business_id', businessId)
    .eq('phone', phone)
    .single();

  if (fetchError && fetchError.code !== 'PGRST116') {
    // PGRST116 = "not found" — any other error is a real problem
    logger.error('Error fetching conversation', { error: fetchError.message });
    throw fetchError;
  }

  if (existing) {
    return existing;
  }

  // Create a new lead record
  const { data: newLead, error: leadError } = await supabase
    .from('leads')
    .insert({ business_id: businessId, phone, source: 'inbound_sms' })
    .select()
    .single();

  if (leadError) {
    logger.error('Error creating lead', { error: leadError.message });
    throw leadError;
  }

  // Create conversation linked to the lead
  const { data: newConversation, error: convError } = await supabase
    .from('conversations')
    .insert({
      business_id: businessId,
      phone,
      lead_id: newLead.id,
    })
    .select()
    .single();

  if (convError) {
    logger.error('Error creating conversation', { error: convError.message });
    throw convError;
  }

  return { ...newConversation, lead: newLead };
}

/**
 * Get or create a conversation for a missed call.
 * Source is set to 'missed_call' for tracking.
 */
export async function getOrCreateMissedCallConversation(businessId, phone) {
  const { data: existing } = await supabase
    .from('conversations')
    .select('*, lead:leads(*)')
    .eq('business_id', businessId)
    .eq('phone', phone)
    .single();

  if (existing) return existing;

  const { data: newLead } = await supabase
    .from('leads')
    .insert({ business_id: businessId, phone, source: 'missed_call' })
    .select()
    .single();

  const { data: newConversation } = await supabase
    .from('conversations')
    .insert({ business_id: businessId, phone, lead_id: newLead.id })
    .select()
    .single();

  return { ...newConversation, lead: newLead };
}

/**
 * Update lead data with newly extracted information from AI.
 * Uses COALESCE logic — only fills in fields that are currently null.
 *
 * @param {string} leadId
 * @param {object} extractedData - From AI lead extraction
 * @param {boolean} hotLead
 * @param {string} hotLeadReason
 */
export async function updateLeadData(leadId, extractedData, hotLead = false, hotLeadReason = null) {
  if (!leadId) return;

  // Only update non-null extracted fields to avoid overwriting existing data
  const updates = {};
  const fields = [
    'name', 'service_requested', 'urgency', 'appointment_interest',
    'preferred_time', 'vehicle_year', 'vehicle_make', 'vehicle_model',
    'vehicle_issue', 'vehicle_drivable', 'service_address', 'notes',
  ];

  for (const field of fields) {
    if (extractedData[field] !== undefined && extractedData[field] !== null) {
      updates[field] = extractedData[field];
    }
  }

  if (hotLead) {
    updates.hot_lead = true;
    updates.hot_lead_reason = hotLeadReason;
    updates.status = 'qualified';
  }

  if (Object.keys(updates).length === 0) return;

  const { error } = await supabase
    .from('leads')
    .update(updates)
    .eq('id', leadId);

  if (error) {
    logger.error('Failed to update lead', { leadId, error: error.message });
  }
}

/**
 * Update conversation context (the running JSON of what we know about the lead).
 */
export async function updateConversationContext(conversationId, newContext, stage = null) {
  const updates = { context: newContext };
  if (stage) updates.stage = stage;
  updates.last_message_at = new Date().toISOString();

  const { error } = await supabase
    .from('conversations')
    .update(updates)
    .eq('id', conversationId);

  if (error) {
    logger.error('Failed to update conversation context', { conversationId, error: error.message });
  }
}

/**
 * Save a message (inbound or outbound) to the database.
 */
export async function saveMessage({
  conversationId,
  businessId,
  direction,
  body,
  fromNumber,
  toNumber,
  twilioSid = null,
  twilioStatus = null,
  aiGenerated = false,
  messageType = 'sms',
}) {
  const { error } = await supabase.from('messages').insert({
    conversation_id: conversationId,
    business_id: businessId,
    direction,
    body,
    from_number: fromNumber,
    to_number: toNumber,
    twilio_sid: twilioSid,
    twilio_status: twilioStatus,
    ai_generated: aiGenerated,
    message_type: messageType,
  });

  if (error) {
    logger.error('Failed to save message', { conversationId, error: error.message });
  }
}

/**
 * Get recent message history for a conversation (for AI context window).
 * Returns the last N messages to keep the prompt focused.
 */
export async function getMessageHistory(conversationId, limit = 20) {
  const { data, error } = await supabase
    .from('messages')
    .select('direction, body, created_at, ai_generated')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (error) {
    logger.error('Failed to fetch message history', { conversationId, error: error.message });
    return [];
  }

  return data || [];
}

/**
 * Get business by Twilio number.
 * This is the primary lookup on every inbound webhook.
 */
export async function getBusinessByTwilioNumber(twilioNumber) {
  const { data, error } = await supabase
    .from('businesses')
    .select('*')
    .eq('twilio_number', twilioNumber)
    .eq('active', true)
    .single();

  if (error) {
    if (error.code === 'PGRST116') return null;
    logger.error('Failed to fetch business', { twilioNumber, error: error.message });
    throw error;
  }

  return data;
}

/**
 * Check if a phone number has opted out for a specific business.
 */
export async function isOptedOut(businessId, phone) {
  const { data } = await supabase
    .from('opt_outs')
    .select('id')
    .eq('business_id', businessId)
    .eq('phone', phone)
    .single();

  return !!data;
}

/**
 * Record an opt-out.
 */
export async function recordOptOut(businessId, phone, triggerWord) {
  await supabase.from('opt_outs').upsert(
    { business_id: businessId, phone, trigger_word: triggerWord },
    { onConflict: 'business_id,phone' }
  );

  // Also update lead and conversation
  await supabase
    .from('leads')
    .update({ opted_out: true, opted_out_at: new Date().toISOString() })
    .eq('business_id', businessId)
    .eq('phone', phone);

  await supabase
    .from('conversations')
    .update({ status: 'opted_out', ai_enabled: false })
    .eq('business_id', businessId)
    .eq('phone', phone);

  // Cancel pending follow-ups
  const { data: conv } = await supabase
    .from('conversations')
    .select('id')
    .eq('business_id', businessId)
    .eq('phone', phone)
    .single();

  if (conv) {
    await supabase
      .from('follow_ups')
      .update({ status: 'cancelled' })
      .eq('conversation_id', conv.id)
      .eq('status', 'pending');
  }
}

/**
 * Set conversation to human takeover mode (AI paused).
 */
export async function setHumanTakeover(conversationId) {
  await supabase
    .from('conversations')
    .update({ status: 'human_takeover', ai_enabled: false })
    .eq('id', conversationId);
}

/**
 * Re-enable AI for a conversation (human hands back control).
 */
export async function setAITakeover(conversationId) {
  await supabase
    .from('conversations')
    .update({ status: 'active', ai_enabled: true })
    .eq('id', conversationId);
}
