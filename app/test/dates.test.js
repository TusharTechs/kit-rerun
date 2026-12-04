import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  addWorkingDays, fromDay, isWorkingDay, nextWorkingDay, redate, toDay, weekday, workingDaysBetween,
} from '../src/core/dates.js';

const SUN_ONLY = [0];
const dayArb = fc.integer({ min: toDay('2020-01-01'), max: toDay('2035-12-31') });
const weekendArb = fc.constantFrom([0, 6], [0], [5, 6], [6]);

describe('day numbers', () => {
  it('round-trips ISO dates', () => {
    expect(fromDay(toDay('2027-02-15'))).toBe('2027-02-15');
    expect(fromDay(toDay('2024-02-29'))).toBe('2024-02-29');
  });

  it('rejects impossible dates', () => {
    expect(() => toDay('2027-02-30')).toThrow(/real calendar date/);
    expect(() => toDay('15/02/2027')).toThrow(/ISO date/);
  });

  it('knows the weekday', () => {
    expect(weekday(toDay('1970-01-01'))).toBe(4); // Thursday
    expect(weekday(toDay('2027-02-15'))).toBe(1); // Monday
    expect(weekday(toDay('2027-02-13'))).toBe(6); // Saturday
  });

  it('is independent of the host timezone', () => {
    fc.assert(fc.property(dayArb, (d) => toDay(fromDay(d)) === d));
  });
});

describe('working days', () => {
  it('counts working days between two dates, signed', () => {
    const mon = toDay('2027-02-15');
    const fri = toDay('2027-02-19');
    const nextMon = toDay('2027-02-22');
    expect(workingDaysBetween(mon, fri)).toBe(4);
    expect(workingDaysBetween(mon, nextMon)).toBe(5);
    expect(workingDaysBetween(nextMon, mon)).toBe(-5);
    expect(workingDaysBetween(mon, mon)).toBe(0);
  });

  it('honours a custom weekend', () => {
    const mon = toDay('2027-02-15');
    const nextMon = toDay('2027-02-22');
    expect(workingDaysBetween(mon, nextMon, SUN_ONLY)).toBe(6);
  });

  it('property: addWorkingDays inverts workingDaysBetween', () => {
    fc.assert(fc.property(dayArb, dayArb, weekendArb, (a, b, weekend) => {
      const wa = nextWorkingDay(a, weekend);
      const wb = nextWorkingDay(b, weekend);
      return addWorkingDays(wa, workingDaysBetween(wa, wb, weekend), weekend) === wb;
    }));
  });

  it('property: addWorkingDays always lands on a working day', () => {
    fc.assert(fc.property(dayArb, fc.integer({ min: -400, max: 400 }), weekendArb, (a, off, weekend) => {
      const start = nextWorkingDay(a, weekend);
      return isWorkingDay(addWorkingDays(start, off, weekend), weekend);
    }));
  });

  it('rejects a weekend that leaves no working days', () => {
    expect(() => nextWorkingDay(0, [0, 1, 2, 3, 4, 5, 6])).toThrow(/Weekend/);
  });
});

describe('redate', () => {
  it('shifts by calendar days', () => {
    const r = redate('2027-01-11', '2027-02-15', '2027-03-15', { mode: 'calendar' });
    expect(r).toMatchObject({ from: '2027-01-11', to: '2027-02-08', offset: -35, unit: 'days', flags: [] });
  });

  it('shifts by working days and keeps the weekday rhythm', () => {
    // template: anchor Mon 15 Feb, task due Mon 1 Feb (−10 wd); new anchor Mon 15 Mar
    const r = redate('2027-02-01', '2027-02-15', '2027-03-15', { mode: 'working' });
    expect(r).toMatchObject({ to: '2027-03-01', offset: -10, unit: 'working days', flags: [] });
  });

  it('snaps and flags a template date that falls on a weekend', () => {
    const r = redate('2027-02-13', '2027-02-15', '2027-03-15', { mode: 'working' }); // Saturday
    expect(r.flags).toContain('template-date-on-non-working-day');
    expect(r.to).toBe('2027-03-15');
  });

  it('moves a weekend anchor to the next working day and says so', () => {
    const r = redate('2027-02-15', '2027-02-15', '2027-03-13', { mode: 'working' }); // new anchor is Saturday
    expect(r.flags).toContain('anchor-moved-to-working-day');
    expect(r.to).toBe('2027-03-15');
  });

  it('flags dates that land in the past', () => {
    const r = redate('2027-01-01', '2027-02-15', '2026-12-20', { mode: 'calendar', today: '2026-12-04' });
    expect(r.flags).toContain('in-the-past');
  });

  it('property: working-day re-dating preserves order', () => {
    fc.assert(fc.property(dayArb, dayArb, dayArb, dayArb, (x, y, a0, a1) => {
      const [p, q] = x <= y ? [x, y] : [y, x];
      const rp = toDay(redate(fromDay(p), fromDay(a0), fromDay(a1)).to);
      const rq = toDay(redate(fromDay(q), fromDay(a0), fromDay(a1)).to);
      return rp <= rq;
    }));
  });

  it('property: calendar re-dating preserves exact differences', () => {
    fc.assert(fc.property(dayArb, dayArb, dayArb, dayArb, (x, y, a0, a1) => {
      const opts = { mode: 'calendar' };
      const rx = toDay(redate(fromDay(x), fromDay(a0), fromDay(a1), opts).to);
      const ry = toDay(redate(fromDay(y), fromDay(a0), fromDay(a1), opts).to);
      return ry - rx === y - x;
    }));
  });

  it('property: same anchor in working mode is the identity for working-day inputs', () => {
    fc.assert(fc.property(dayArb, dayArb, (x, a) => {
      const wx = nextWorkingDay(x);
      const wa = nextWorkingDay(a);
      return redate(fromDay(wx), fromDay(wa), fromDay(wa)).to === fromDay(wx);
    }));
  });
});
