/**
 * NOTIFICATION SERVICE
 *
 * Alerts business owners/staff when something important happens.
 * Speed is critical — a hot lead notification that arrives in 5 minutes
 * instead of 5 seconds can mean a lost job.
 *
 * Channels: SMS (primary), Email (secondary)
 */

import { sendSMSWithRetry } from './smsService.js';
import { formatPhoneDisplay } from '../utils/phoneUtils.js';
import logger from '../utils/logger.js';

/**
 * Send a hot lead alert to the business owner.
 * This should feel urgent and give them everything they need to call back.
 *
 * @param {object} business
 * @param {object} lead
 * @param {object} conversation
 * @param {string} latestMessage - The customer's message that triggered the alert
 * @param {string} hotLeadReason
 */
export async function sendHotLeadAlert(business, lead, conversation, latestMessage, hotLeadReason) {
  const customerPhone = formatPhoneDisplay(lead.phone);
  const customerName = lead.name || 'Unknown';
  const service = lead.service_requested || 'Not specified';
  const urgency = lead.urgency?.toUpperCase() || 'HIGH';

  const message = `🔥 HOT LEAD — ${business.name}

Customer: ${customerName}
Phone: ${customerPhone}
Service: ${service}
Urgency: ${urgency}

Their message: "${latestMessage.slice(0, 120)}"

${hotLeadReason ? `Alert reason: ${hotLeadReason}` : ''}

Call them back NOW — they're waiting.
Reply AGENT to this thread to take over the conversation.`;

  logger.info('Sending hot lead alert', {
    business_id: business.id,
    lead_id: lead.id,
    owner_phone: business.owner_phone,
  });

  await sendSMSWithRetry({
    to: business.owner_phone,
    from: process.env.TWILIO_PHONE_NUMBER,
    body: message,
  });

  // Also send email if configured
  if (business.owner_email && process.env.RESEND_API_KEY) {
    await sendEmailAlert({
      to: business.owner_email,
      subject: `🔥 Hot Lead - ${customerName} (${service})`,
      html: buildHotLeadEmailHtml(business, lead, conversation, latestMessage),
    });
  }
}

/**
 * Send a new lead notification (less urgent than hot lead).
 * Useful for after-hours leads or when they want all lead alerts.
 */
export async function sendNewLeadNotification(business, lead, latestMessage) {
  const customerPhone = formatPhoneDisplay(lead.phone);
  const customerName = lead.name || 'New customer';

  const message = `📱 New Lead — ${business.name}

${customerName} just texted: "${latestMessage.slice(0, 140)}"

Phone: ${customerPhone}
Source: ${lead.source?.replace(/_/g, ' ')}

They're in your AI chat. Reply AGENT to join the conversation.`;

  await sendSMSWithRetry({
    to: business.owner_phone,
    from: process.env.TWILIO_PHONE_NUMBER,
    body: message,
  });
}

/**
 * Notify staff that a human needs to take over (escalation).
 */
export async function sendEscalationAlert(business, lead, latestMessage) {
  const customerPhone = formatPhoneDisplay(lead.phone);
  const customerName = lead.name || 'A customer';

  const message = `⚠️ Needs Attention — ${business.name}

${customerName} needs to speak with a real person.

Their message: "${latestMessage.slice(0, 120)}"
Phone: ${customerPhone}

Reply AGENT from this number to take over the conversation. The AI has been paused.`;

  await sendSMSWithRetry({
    to: business.owner_phone,
    from: process.env.TWILIO_PHONE_NUMBER,
    body: message,
  });
}

// ─────────────────────────────────────────────────────────────
// EMAIL (via Resend)
// ─────────────────────────────────────────────────────────────

async function sendEmailAlert({ to, subject, html }) {
  try {
    const { Resend } = await import('resend');
    const resend = new Resend(process.env.RESEND_API_KEY);

    await resend.emails.send({
      from: process.env.FROM_EMAIL || 'alerts@yourdomain.com',
      to,
      subject,
      html,
    });
  } catch (err) {
    // Email is a nice-to-have — never block SMS flow if email fails
    logger.warn('Email alert failed (non-critical)', { error: err.message });
  }
}

function buildHotLeadEmailHtml(business, lead, conversation, latestMessage) {
  return `
<!DOCTYPE html>
<html>
<body style="font-family: sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
  <h2 style="color: #e53e3e;">🔥 Hot Lead Alert — ${business.name}</h2>
  <table style="width: 100%; border-collapse: collapse;">
    <tr><td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Customer</strong></td><td style="padding: 8px; border-bottom: 1px solid #eee;">${lead.name || 'Unknown'}</td></tr>
    <tr><td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Phone</strong></td><td style="padding: 8px; border-bottom: 1px solid #eee;">${formatPhoneDisplay(lead.phone)}</td></tr>
    <tr><td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Service</strong></td><td style="padding: 8px; border-bottom: 1px solid #eee;">${lead.service_requested || 'Not specified'}</td></tr>
    <tr><td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Urgency</strong></td><td style="padding: 8px; border-bottom: 1px solid #eee;">${lead.urgency}</td></tr>
    <tr><td style="padding: 8px; border-bottom: 1px solid #eee;"><strong>Source</strong></td><td style="padding: 8px; border-bottom: 1px solid #eee;">${lead.source?.replace(/_/g, ' ')}</td></tr>
    <tr><td style="padding: 8px;"><strong>Latest Message</strong></td><td style="padding: 8px;">"${latestMessage}"</td></tr>
  </table>
  <p style="margin-top: 20px; color: #666; font-size: 14px;">This lead is in an active AI conversation. Call them back or reply AGENT to your business SMS line to take over.</p>
</body>
</html>`;
}
