/**
 * INTERNAL REST API
 *
 * Used by:
 * - Your agency dashboard (to manage clients)
 * - Future CRM integrations
 * - Business owner portal (to view leads, toggle AI, etc.)
 *
 * Auth: Simple Bearer token via WEBHOOK_SECRET for MVP.
 * In production, use Supabase Auth or JWT.
 */

import { Router } from 'express';
import supabase from '../services/supabase.js';
import {
  setHumanTakeover,
  setAITakeover,
  recordOptOut,
} from '../services/leadService.js';
import { scheduleReviewRequest } from '../jobs/followUpScheduler.js';
import { sendSMS } from '../services/smsService.js';
import logger from '../utils/logger.js';

const router = Router();

// ─── Simple auth middleware ───────────────────────────────────
function requireAuth(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || auth !== `Bearer ${process.env.WEBHOOK_SECRET}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

router.use(requireAuth);

// ─────────────────────────────────────────────────────────────
// BUSINESSES
// ─────────────────────────────────────────────────────────────

// GET /api/businesses — list all active businesses
router.get('/businesses', async (req, res) => {
  const { data, error } = await supabase
    .from('businesses')
    .select('id, name, industry, twilio_number, plan, active, created_at')
    .order('created_at', { ascending: false });

  if (error) return res.status(500).json({ error: error.message });
  res.json({ businesses: data });
});

// POST /api/businesses — create a new client business
router.post('/businesses', async (req, res) => {
  const {
    name, twilio_number, owner_phone, owner_email, industry,
    timezone, address, city, state, zip, website,
    business_hours, services, faqs, service_area, pricing_notes,
    plan, custom_greeting, after_hours_message,
  } = req.body;

  if (!name || !twilio_number || !owner_phone || !industry) {
    return res.status(400).json({ error: 'name, twilio_number, owner_phone, and industry are required' });
  }

  const { data, error } = await supabase
    .from('businesses')
    .insert({
      name, twilio_number, owner_phone, owner_email, industry,
      timezone, address, city, state, zip, website,
      business_hours, services, faqs, service_area, pricing_notes,
      plan: plan || 'mvp', custom_greeting, after_hours_message,
    })
    .select()
    .single();

  if (error) return res.status(400).json({ error: error.message });

  logger.info('New business created', { id: data.id, name: data.name });
  res.status(201).json({ business: data });
});

// PATCH /api/businesses/:id — update business config
router.patch('/businesses/:id', async (req, res) => {
  const allowedFields = [
    'name', 'owner_phone', 'owner_email', 'timezone', 'address', 'city', 'state',
    'zip', 'website', 'business_hours', 'services', 'faqs', 'service_area',
    'pricing_notes', 'plan', 'custom_greeting', 'after_hours_message',
    'ai_enabled', 'follow_up_enabled', 'review_requests_enabled', 'bilingual_enabled', 'active',
  ];

  const updates = {};
  for (const field of allowedFields) {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  }

  if (Object.keys(updates).length === 0) {
    return res.status(400).json({ error: 'No valid fields to update' });
  }

  const { data, error } = await supabase
    .from('businesses')
    .update(updates)
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) return res.status(400).json({ error: error.message });
  res.json({ business: data });
});

// ─────────────────────────────────────────────────────────────
// LEADS
// ─────────────────────────────────────────────────────────────

// GET /api/businesses/:businessId/leads — get leads for a business
router.get('/businesses/:businessId/leads', async (req, res) => {
  const { status, hot_lead, limit = 50, offset = 0 } = req.query;

  let query = supabase
    .from('leads')
    .select('*')
    .eq('business_id', req.params.businessId)
    .order('created_at', { ascending: false })
    .range(parseInt(offset), parseInt(offset) + parseInt(limit) - 1);

  if (status) query = query.eq('status', status);
  if (hot_lead === 'true') query = query.eq('hot_lead', true);

  const { data, error, count } = await query;
  if (error) return res.status(500).json({ error: error.message });
  res.json({ leads: data, total: count });
});

// PATCH /api/leads/:id — update lead status, notes, etc.
router.patch('/leads/:id', async (req, res) => {
  const allowed = ['name', 'email', 'service_requested', 'status', 'notes', 'urgency', 'appointment_interest', 'preferred_time'];
  const updates = {};
  for (const field of allowed) {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  }

  const { data, error } = await supabase
    .from('leads')
    .update(updates)
    .eq('id', req.params.id)
    .select()
    .single();

  if (error) return res.status(400).json({ error: error.message });
  res.json({ lead: data });
});

// POST /api/leads/:id/review-request — manually trigger review request
router.post('/leads/:id/review-request', async (req, res) => {
  const { review_link } = req.body;
  if (!review_link) return res.status(400).json({ error: 'review_link required' });

  const { data: lead } = await supabase.from('leads').select('*').eq('id', req.params.id).single();
  if (!lead) return res.status(404).json({ error: 'Lead not found' });

  const { data: business } = await supabase.from('businesses').select('*').eq('id', lead.business_id).single();
  if (!business) return res.status(404).json({ error: 'Business not found' });

  await scheduleReviewRequest(business, lead, review_link, 0); // send immediately
  res.json({ success: true, message: 'Review request queued' });
});

// ─────────────────────────────────────────────────────────────
// CONVERSATIONS
// ─────────────────────────────────────────────────────────────

// GET /api/businesses/:businessId/conversations — list conversations
router.get('/businesses/:businessId/conversations', async (req, res) => {
  const { status, limit = 25, offset = 0 } = req.query;

  let query = supabase
    .from('conversations')
    .select('*, lead:leads(name, service_requested, status, hot_lead)')
    .eq('business_id', req.params.businessId)
    .order('last_message_at', { ascending: false })
    .range(parseInt(offset), parseInt(offset) + parseInt(limit) - 1);

  if (status) query = query.eq('status', status);

  const { data, error } = await query;
  if (error) return res.status(500).json({ error: error.message });
  res.json({ conversations: data });
});

// GET /api/conversations/:id/messages — get full message thread
router.get('/conversations/:id/messages', async (req, res) => {
  const { data, error } = await supabase
    .from('messages')
    .select('*')
    .eq('conversation_id', req.params.id)
    .order('created_at', { ascending: true });

  if (error) return res.status(500).json({ error: error.message });
  res.json({ messages: data });
});

// POST /api/conversations/:id/takeover — human takes over AI
router.post('/conversations/:id/takeover', async (req, res) => {
  await setHumanTakeover(req.params.id);
  res.json({ success: true, message: 'AI paused. Human is now in control.' });
});

// POST /api/conversations/:id/resume-ai — re-enable AI
router.post('/conversations/:id/resume-ai', async (req, res) => {
  await setAITakeover(req.params.id);
  res.json({ success: true, message: 'AI resumed.' });
});

// POST /api/conversations/:id/send — send a manual message as the business
router.post('/conversations/:id/send', async (req, res) => {
  const { message } = req.body;
  if (!message) return res.status(400).json({ error: 'message required' });

  const { data: conversation } = await supabase
    .from('conversations')
    .select('*, business:businesses(twilio_number)')
    .eq('id', req.params.id)
    .single();

  if (!conversation) return res.status(404).json({ error: 'Conversation not found' });

  const sent = await sendSMS({
    to: conversation.phone,
    from: conversation.business.twilio_number,
    body: message,
  });

  await supabase.from('messages').insert({
    conversation_id: conversation.id,
    business_id: conversation.business_id,
    direction: 'outbound',
    body: message,
    from_number: conversation.business.twilio_number,
    to_number: conversation.phone,
    twilio_sid: sent?.sid,
    ai_generated: false,
    message_type: 'human',
  });

  res.json({ success: true, twilio_sid: sent?.sid });
});

// ─────────────────────────────────────────────────────────────
// ANALYTICS
// ─────────────────────────────────────────────────────────────

// GET /api/businesses/:businessId/analytics — dashboard stats
router.get('/businesses/:businessId/analytics', async (req, res) => {
  const { businessId } = req.params;

  const [leadsResult, hotLeadsResult, conversationsResult, followUpsResult] = await Promise.all([
    supabase.from('leads').select('status, source, created_at', { count: 'exact' }).eq('business_id', businessId),
    supabase.from('leads').select('id', { count: 'exact' }).eq('business_id', businessId).eq('hot_lead', true),
    supabase.from('conversations').select('status', { count: 'exact' }).eq('business_id', businessId),
    supabase.from('follow_ups').select('status', { count: 'exact' }).eq('business_id', businessId),
  ]);

  const leads = leadsResult.data || [];
  const byStatus = leads.reduce((acc, l) => {
    acc[l.status] = (acc[l.status] || 0) + 1;
    return acc;
  }, {});

  const bySource = leads.reduce((acc, l) => {
    acc[l.source] = (acc[l.source] || 0) + 1;
    return acc;
  }, {});

  res.json({
    total_leads: leadsResult.count || 0,
    hot_leads: hotLeadsResult.count || 0,
    total_conversations: conversationsResult.count || 0,
    follow_ups_sent: (followUpsResult.data || []).filter(f => f.status === 'sent').length,
    leads_by_status: byStatus,
    leads_by_source: bySource,
  });
});

// ─────────────────────────────────────────────────────────────
// HEALTH CHECK (no auth required)
// ─────────────────────────────────────────────────────────────
router.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), version: '1.0.0' });
});

export default router;
