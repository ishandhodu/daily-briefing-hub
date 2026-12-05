export const TZ = 'America/New_York';

function localParts(date, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

// UTC offset of tz at the given instant, in minutes.
function offsetMinutes(date, tz) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
    .formatToParts(date)
    .find((p) => p.type === 'timeZoneName').value;
  const m = name.match(/GMT([+-])(\d{2}):(\d{2})/);
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

// UTC instant of local midnight for the given calendar day in tz.
function localMidnight(year, month, day, tz) {
  const guess = Date.UTC(year, month - 1, day);
  // Midnight is never inside a DST gap in America/New_York; refine once for safety.
  let result = guess - offsetMinutes(new Date(guess), tz) * 60000;
  result = guess - offsetMinutes(new Date(result), tz) * 60000;
  return new Date(result);
}

const pad = (n) => String(n).padStart(2, '0');

export function todayBounds(now = new Date(), tz = TZ) {
  const { year, month, day } = localParts(now, tz);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return {
    start: localMidnight(year, month, day, tz),
    end: localMidnight(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), tz),
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
  };
}

export function groupFor(date, allDay, tz = TZ) {
  if (allDay || !date) return 'anytime';
  const { hour } = localParts(date, tz);
  if (hour < 12) return 'morning';
  if (hour < 17) return 'afternoon';
  return 'evening';
}

export function formatTime(date, tz = TZ) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date).replace(/ /g, ' ');
}

// UTC instant for a zone-less wall-clock string like '2026-12-05T10:00:00' read in tz.
export function wallTimeToInstant(str, tz = TZ) {
  const m = String(str).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map((v) => Number(v ?? 0));
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let result = guess - offsetMinutes(new Date(guess), tz) * 60000;
  result = guess - offsetMinutes(new Date(result), tz) * 60000;
  return new Date(result);
}
