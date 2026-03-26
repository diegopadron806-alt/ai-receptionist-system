/**
 * PHONE UTILITIES
 * Normalize and validate phone numbers to E.164 format (+1XXXXXXXXXX)
 */

import { parsePhoneNumber, isValidPhoneNumber } from 'libphonenumber-js';

/**
 * Normalize a phone number to E.164 format.
 * @param {string} phone - Raw phone number from Twilio or user input
 * @param {string} defaultCountry - ISO country code, defaults to 'US'
 * @returns {string | null} - E.164 string or null if invalid
 */
export function normalizePhone(phone, defaultCountry = 'US') {
  if (!phone) return null;
  try {
    const parsed = parsePhoneNumber(phone, defaultCountry);
    return parsed.isValid() ? parsed.format('E.164') : null;
  } catch {
    return null;
  }
}

/**
 * Validate that a phone number is a real US number.
 */
export function isValidUSPhone(phone) {
  if (!phone) return false;
  try {
    return isValidPhoneNumber(phone, 'US');
  } catch {
    return false;
  }
}

/**
 * Format a phone number for display: (555) 123-4567
 */
export function formatPhoneDisplay(phone) {
  if (!phone) return '';
  try {
    const parsed = parsePhoneNumber(phone, 'US');
    return parsed.formatNational();
  } catch {
    return phone;
  }
}
