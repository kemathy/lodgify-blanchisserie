import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RULES,
  bedAllocation,
  computeKits,
  easter,
  formatDay,
  frenchHolidays,
  guestBreakdown,
  hourIn,
  laundryDaysBefore,
  nextLaundryDay,
  normalizeBooking,
  rulesFromEnv,
  todayIn,
} from '../src/linen.js';
import { raw } from './helpers.js';

const RULES = { ...DEFAULT_RULES };

describe('dates', () => {
  it('calcule Pâques et les jours fériés', () => {
    expect(easter(2027)).toBe('2027-03-28');
    const h = frenchHolidays(2027);
    expect(h.has('2027-03-29')).toBe(true); // lundi de Pâques
    expect(h.has('2027-05-06')).toBe(true); // Ascension
    expect(h.has('2027-05-17')).toBe(true); // Pentecôte
    expect(h.size).toBe(11);
  });

  it('formate en français', () => {
    expect(formatDay('2026-12-05')).toBe('samedi 5 décembre');
  });

  it('donne la date et l’heure de Paris', () => {
    const now = new Date('2026-12-05T23:30:00Z');
    expect(todayIn('Europe/Paris', now)).toBe('2026-12-06');
    expect(hourIn('Europe/Paris', new Date('2026-12-07T08:00:00Z'))).toBe(9);
    expect(hourIn('Europe/Paris', new Date('2027-06-07T07:00:00Z'))).toBe(9);
  });

  it('saute week-ends et jours fériés pour le ramassage', () => {
    expect(nextLaundryDay('2026-12-05', RULES)).toBe('2026-12-07');
    expect(nextLaundryDay('2026-12-25', RULES)).toBe('2026-12-28');
    expect(nextLaundryDay('2026-12-25', { ...RULES, publicHolidays: false })).toBe('2026-12-25');
  });

  it.each([
    ['2026-12-05', '2026-12-03'], // samedi → jeudi
    ['2026-12-06', '2026-12-03'], // dimanche → jeudi
    ['2026-12-07', '2026-12-03'], // lundi → jeudi
    ['2026-12-09', '2026-12-07'], // mercredi → lundi
    ['2026-12-29', '2026-12-24'], // Noël sauté
  ])('préavis de 2 jours ouvrés : départ %s → %s', (departure, expected) => {
    expect(laundryDaysBefore(departure, 2, RULES)).toBe(expected);
  });
});

describe('voyageurs', () => {
  it('préfère guest_breakdown à people (déprécié)', () => {
    expect(guestBreakdown({ rooms: [{ people: 2, guest_breakdown: { adults: 2, children: 2, infants: 1 } }] }))
      .toEqual({ adults: 2, children: 2, infants: 1 });
  });
  it('accepte un guest_breakdown global', () => {
    expect(guestBreakdown({ guest_breakdown: { adults: 3, children: 1 }, rooms: [{ people: 3 }] }))
      .toEqual({ adults: 3, children: 1, infants: 0 });
  });
  it('se replie sur people', () => {
    expect(guestBreakdown({ rooms: [{ people: 4 }] })).toEqual({ adults: 4, children: 0, infants: 0 });
    expect(guestBreakdown({ people: 5 })).toEqual({ adults: 5, children: 0, infants: 0 });
  });
});

describe('lits', () => {
  it.each([
    [1, 0, [1, 0, 0]],
    [2, 0, [1, 0, 0]],
    [1, 1, [1, 0, 0]],
    [2, 2, [1, 2, 0]],
    [3, 0, [1, 1, 0]],
    [4, 0, [2, 0, 0]],
    [6, 0, [2, 2, 0]],
    [2, 4, [1, 4, 0]],
    [8, 0, [2, 4, 0]],
    [0, 3, [0, 3, 0]],
    [2, 6, [2, 4, 0]],
    [8, 1, [2, 4, 1]],
  ])('%i adultes + %i enfants → %j', (a, c, expected) => {
    expect(bedAllocation(a, c, 2, 4)).toEqual(expected);
  });

  it('suit les règles paramétrées', () => {
    expect(bedAllocation(4, 0, 2, 4, { pairAdults: false })).toEqual([0, 4, 0]);
    expect(bedAllocation(1, 1, 2, 4, { smallGroupOneDouble: false })).toEqual([0, 2, 0]);
    expect(bedAllocation(2, 2, 2, 4, { fillOrder: 'doubles' })).toEqual([2, 0, 0]);
    expect(bedAllocation(2, 2, 2, 4)).toEqual([1, 2, 0]);
  });

  it('exclut les bébés', () => {
    const k = computeKits(normalizeBooking(raw(1, '2026-12-01', '2026-12-05', { adults: 2, children: 1, infants: 1 })), RULES);
    expect([k.guests, k.double, k.single, k.towelsLarge, k.bathMats]).toEqual([3, 1, 1, 3, 1]);
  });

  it('retient la capacité maximale si les voyageurs sont inconnus', () => {
    const k = computeKits(normalizeBooking(raw(1, '2026-12-01', '2026-12-05', { adults: 0 })), RULES);
    expect([k.assumed, k.double, k.single, k.guests]).toEqual([true, 2, 4, 8]);
  });
});

describe('configuration', () => {
  it('lit les variables d’environnement', () => {
    const r = rulesFromEnv({ LAUNDRY_WORKDAYS: '1, 3', NOTICE_DAYS: '3', BEDS_DOUBLE: '1', PUBLIC_HOLIDAYS: 'false' });
    expect(r).toEqual({ workdays: [1, 3], publicHolidays: false, noticeDays: 3, bedsDouble: 1, bedsSingle: 4, bathMats: 1 });
    expect(rulesFromEnv({})).toEqual({ ...DEFAULT_RULES });
  });
});
