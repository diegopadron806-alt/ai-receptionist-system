/**
 * TWILIO SIGNATURE VALIDATION MIDDLEWARE
 *
 * Every webhook from Twilio includes an X-Twilio-Signature header.
 * Validating it ensures the request actually came from Twilio,
 * not from someone trying to inject fake messages into your system.
 *
 * This is a SECURITY REQUIREMENT — never disable in production.
 */

import twilio from 'twilio';
import logger from '../utils/logger.js';

export function validateTwilioSignature(req, res, next) {
  // Skip validation in development/test for easier local testing
  if (process.env.NODE_ENV !== 'production') {
    return next();
  }

  const twilioSignature = req.headers['x-twilio-signature'];
  const url = `${process.env.BASE_URL}${req.originalUrl}`;
  const params = req.body;

  const isValid = twilio.validateRequest(
    process.env.TWILIO_AUTH_TOKEN,
    twilioSignature,
    url,
    params
  );

  if (!isValid) {
    logger.warn('Invalid Twilio signature — request rejected', {
      url,
      ip: req.ip,
    });
    return res.status(403).send('Forbidden');
  }

  next();
}
