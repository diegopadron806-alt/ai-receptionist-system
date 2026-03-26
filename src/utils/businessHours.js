/**
 * BUSINESS HOURS UTILITY
 *
 * Determines whether a business is currently open based on their
 * configured hours and timezone. Used to switch between normal
 * and after-hours AI responses.
 */

/**
 * Check if a business is currently open.
 *
 * @param {object} businessHours - JSONB from DB: { mon: {open, close, closed}, ... }
 * @param {string} timezone - IANA timezone string e.g. "America/Chicago"
 * @returns {{ isOpen: boolean, nextOpenTime: string | null }}
 */
export function isBusinessOpen(businessHours, timezone) {
  if (!businessHours || !timezone) {
    // If not configured, assume open (don't block leads)
    return { isOpen: true, nextOpenTime: null };
  }

  const now = new Date();
  const localNow = toLocalTime(now, timezone);
  const dayKey = getDayKey(localNow.getDay());
  const todayHours = businessHours[dayKey];

  if (!todayHours || todayHours.closed) {
    return { isOpen: false, nextOpenTime: getNextOpenTime(businessHours, localNow, timezone) };
  }

  const currentMinutes = localNow.getHours() * 60 + localNow.getMinutes();
  const openMinutes = timeToMinutes(todayHours.open);
  const closeMinutes = timeToMinutes(todayHours.close);

  if (currentMinutes >= openMinutes && currentMinutes < closeMinutes) {
    return { isOpen: true, nextOpenTime: null };
  }

  return { isOpen: false, nextOpenTime: getNextOpenTime(businessHours, localNow, timezone) };
}

/**
 * Format the next open time into a human-readable string.
 * e.g. "Monday at 8:00 AM"
 */
export function formatNextOpenTime(businessHours, timezone) {
  const now = new Date();
  const localNow = toLocalTime(now, timezone);
  return getNextOpenTime(businessHours, localNow, timezone);
}

// ─────────────────────────────────────────────────────────────
// PRIVATE HELPERS
// ─────────────────────────────────────────────────────────────

function toLocalTime(date, timezone) {
  // Convert UTC date to local time in the business's timezone
  const localString = date.toLocaleString('en-US', { timeZone: timezone });
  return new Date(localString);
}

function getDayKey(dayOfWeek) {
  const keys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  return keys[dayOfWeek];
}

function timeToMinutes(timeStr) {
  if (!timeStr) return 0;
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatTime(timeStr) {
  if (!timeStr) return '';
  const [hours, minutes] = timeStr.split(':').map(Number);
  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  return `${displayHours}:${String(minutes).padStart(2, '0')} ${period}`;
}

const DAY_NAMES = {
  sun: 'Sunday', mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday',
  thu: 'Thursday', fri: 'Friday', sat: 'Saturday',
};
const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

function getNextOpenTime(businessHours, localNow, timezone) {
  const currentDayIndex = localNow.getDay(); // 0=Sun
  const currentDayKey = getDayKey(currentDayIndex);
  const currentMinutes = localNow.getHours() * 60 + localNow.getMinutes();

  // Check rest of today first
  const todayHours = businessHours[currentDayKey];
  if (todayHours && !todayHours.closed) {
    const openMinutes = timeToMinutes(todayHours.open);
    if (currentMinutes < openMinutes) {
      return `today at ${formatTime(todayHours.open)}`;
    }
  }

  // Check next 6 days
  for (let i = 1; i <= 6; i++) {
    const nextDayIndex = (currentDayIndex + i) % 7;
    const nextDayKey = getDayKey(nextDayIndex);
    const nextDayHours = businessHours[nextDayKey];
    if (nextDayHours && !nextDayHours.closed) {
      const dayName = i === 1 ? 'tomorrow' : DAY_NAMES[nextDayKey];
      return `${dayName} at ${formatTime(nextDayHours.open)}`;
    }
  }

  return null;
}
