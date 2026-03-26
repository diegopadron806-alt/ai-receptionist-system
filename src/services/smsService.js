/**
 * SMS SERVICE
 * All outbound SMS through Twilio goes through here.
 * Handles rate limiting, error handling, and message logging.
 */

import twilio from 'twilio';
import logger from '../utils/logger.js';

const twilioClient = twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN
);

/**
 * Send an SMS message.
 *
 * @param {object} params
 * @param {string} params.to - Recipient phone number (E.164)
 * @param {string} params.from - Sender phone number (your Twilio number, E.164)
 * @param {string} params.body - Message text
 * @returns {Promise<{sid: string, status: string} | null>}
 */
export async function sendSMS({ to, from, body }) {
  // Safety: never send empty messages
  if (!body || !body.trim()) {
    logger.warn('Attempted to send empty SMS', { to, from });
    return null;
  }

  // Safety: cap message length (SMS = 160 chars, MMS allows more but keep it concise)
  const trimmedBody = body.trim().slice(0, 1600);

  try {
    const message = await twilioClient.messages.create({
      to,
      from: from || process.env.TWILIO_PHONE_NUMBER,
      body: trimmedBody,
    });

    logger.info('SMS sent', { to, from, sid: message.sid, status: message.status });
    return { sid: message.sid, status: message.status };
  } catch (err) {
    // Twilio error codes: https://www.twilio.com/docs/api/errors
    logger.error('SMS send failed', {
      to,
      from,
      errorCode: err.code,
      errorMessage: err.message,
    });

    // Don't throw — log and return null so callers can handle gracefully
    return null;
  }
}

/**
 * Send SMS with retry (for critical messages like hot lead alerts).
 * Retries up to 3 times with exponential backoff.
 */
export async function sendSMSWithRetry({ to, from, body }, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const result = await sendSMS({ to, from, body });
    if (result) return result;

    if (attempt < maxRetries) {
      const delay = 1000 * Math.pow(2, attempt - 1); // 1s, 2s, 4s
      logger.info(`SMS retry ${attempt}/${maxRetries} in ${delay}ms`, { to });
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  return null;
}
