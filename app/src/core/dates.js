// Date arithmetic on integer day numbers (days since 1970-01-01, UTC).
// Working with plain integers avoids every timezone off-by-one: an ISO date
// string maps to exactly one day number regardless of the host's TZ.

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86400000;

export const DEFAULT_WEEKEND = Object.freeze([0, 6]); // Sunday, Saturday

export function toDay(iso) {
  const m = ISO_DATE.exec(String(iso || '').slice(0, 10));
  if (!m) throw new Error(`Not an ISO date: ${iso}`);
  const [, y, mo, d] = m.map(Number);
  const ms = Date.UTC(y, mo - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    throw new Error(`Not a real calendar date: ${iso}`);
  }
  return ms / MS_PER_DAY;
}

export function fromDay(day) {
  return new Date(day * MS_PER_DAY).toISOString().slice(0, 10);
}

// 0 = Sunday … 6 = Saturday. 1970-01-01 was a Thursday (4).
export function weekday(day) {
  return (((day % 7) + 7) % 7 + 4) % 7;
}

export function isWorkingDay(day, weekend = DEFAULT_WEEKEND) {
  return !weekend.includes(weekday(day));
}

function assertWeekend(weekend) {
  if (!Array.isArray(weekend) || weekend.length >= 7 || weekend.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
    throw new Error('Weekend must list fewer than 7 weekday numbers between 0 (Sun) and 6 (Sat)');
  }
}

export function nextWorkingDay(day, weekend = DEFAULT_WEEKEND) {
  assertWeekend(weekend);
  let d = day;
  while (!isWorkingDay(d, weekend)) d += 1;
  return d;
}

// Signed count of working days moved when going from `from` to `to`.
// Both ends are expected to be working days; the count includes `to`, excludes `from`.
export function workingDaysBetween(from, to, weekend = DEFAULT_WEEKEND) {
  assertWeekend(weekend);
  if (from === to) return 0;
  const step = to > from ? 1 : -1;
  let count = 0;
  for (let d = from + step; step > 0 ? d <= to : d >= to; d += step) {
    if (isWorkingDay(d, weekend)) count += step;
  }
  return count;
}

// Move `offset` working days from a working day `start` (negative = backwards).
export function addWorkingDays(start, offset, weekend = DEFAULT_WEEKEND) {
  assertWeekend(weekend);
  let d = start;
  let remaining = offset;
  const step = offset >= 0 ? 1 : -1;
  while (remaining !== 0) {
    d += step;
    if (isWorkingDay(d, weekend)) remaining -= step;
  }
  return d;
}

/**
 * Re-date one template date relative to a moved anchor.
 * mode 'calendar': keep the exact calendar distance to the anchor.
 * mode 'working':  keep the distance in working days; a template date that
 *                  falls on a non-working day is first snapped forward and flagged.
 * Returns { from, to, offset, unit, flags[] } with ISO dates.
 */
export function redate(templateIso, oldAnchorIso, newAnchorIso, { mode = 'working', weekend = DEFAULT_WEEKEND, today } = {}) {
  const d = toDay(templateIso);
  const oldAnchor = toDay(oldAnchorIso);
  const newAnchor = toDay(newAnchorIso);
  const flags = [];
  let to;
  let offset;
  let unit;
  if (mode === 'calendar') {
    offset = d - oldAnchor;
    unit = 'days';
    to = newAnchor + offset;
  } else if (mode === 'working') {
    unit = 'working days';
    const a0 = nextWorkingDay(oldAnchor, weekend);
    const a1 = nextWorkingDay(newAnchor, weekend);
    if (a1 !== newAnchor) flags.push('anchor-moved-to-working-day');
    let src = d;
    if (!isWorkingDay(d, weekend)) {
      src = nextWorkingDay(d, weekend);
      flags.push('template-date-on-non-working-day');
    }
    offset = workingDaysBetween(a0, src, weekend);
    to = addWorkingDays(a1, offset, weekend);
  } else {
    throw new Error(`Unknown re-dating mode: ${mode}`);
  }
  if (today && to < toDay(today)) flags.push('in-the-past');
  return { from: fromDay(d), to: fromDay(to), offset, unit, flags };
}
