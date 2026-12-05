import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, normalizeBooking } from '../src/linen.js';
import {
  duePickups,
  itemLines,
  parseStock,
  planPickups,
  planningFromEnv,
  renderPickupCancellation,
  renderPickups,
  reserveItems,
} from '../src/planning.js';
import { raw } from './helpers.js';

const RULES = { ...DEFAULT_RULES };
const PLAN = planningFromEnv({});
const TODAY = '2026-12-03'; // jeudi

const plan = (bookings, extra = {}) => planPickups(bookings.map(normalizeBooking), {
  rules: RULES, plan: PLAN, today: TODAY, ...extra,
});

// A part vendredi, B dimanche, C dimanche suivant, D arrive le 18
const A = raw(1, '2026-11-30', '2026-12-04', { adults: 4 });
const B = raw(2, '2026-12-04', '2026-12-06', { adults: 2, children: 2 });
const C = raw(3, '2026-12-11', '2026-12-13', { adults: 6 });
const D = raw(4, '2026-12-18', '2026-12-20', { adults: 2 });

describe('configuration', () => {
  it('lit le stock', () => {
    expect(parseStock('grande=40, main=10, inconnu=3')).toMatchObject({ grande: 40, main: 10, parure160: 8 });
    expect(PLAN).toMatchObject({ dirtyMaxDays: 3, teaTowels: 3, handTowels: 0, reserveSets: 1 });
  });

  it('calcule la réserve à pleine capacité', () => {
    expect(reserveItems(RULES, PLAN)).toMatchObject({ parure160: 2, parure90: 4, grande: 8, tapis: 1, torchon: 3 });
  });
});

describe('regroupement', () => {
  it('regroupe les départs de vendredi et dimanche en un ramassage le lundi', () => {
    const { pickups } = plan([A, B, C]);
    expect(pickups.map((p) => p.date)).toEqual(['2026-12-07', '2026-12-14']);
    expect(pickups[0].departures.map((s) => s.id)).toEqual(['1', '2']);
    expect(pickups[0].items).toMatchObject({ parure160: 3, parure90: 2, grande: 8, tapis: 2, torchon: 6 });
    expect(pickups[0].notifyBy).toBe('2026-12-03');
  });

  it('ne laisse jamais le linge sale plus de 3 jours', () => {
    const E = raw(5, '2026-12-08', '2026-12-09', { adults: 2 }); // mercredi
    const F = raw(6, '2026-12-09', '2026-12-13', { adults: 2 }); // dimanche suivant
    const { pickups } = plan([E, F]);
    expect(pickups.map((p) => p.date)).toEqual(['2026-12-09', '2026-12-14']);
  });

  it('ramasse dès que possible un départ isolé du samedi (lundi)', () => {
    const { pickups } = plan([raw(7, '2026-12-01', '2026-12-05')]);
    expect(pickups.map((p) => p.date)).toEqual(['2026-12-07']);
  });

  it('garde un ramassage déjà annoncé et y range un nouveau départ', () => {
    const announced = [{ date: '2026-12-07', departures: ['1'], items: {}, fingerprint: 'x' }];
    const { pickups } = plan([A, B], { announced });
    expect(pickups).toHaveLength(1);
    expect(pickups[0].announced).toBe(true);
    expect(pickups[0].departures.map((s) => s.id)).toEqual(['1', '2']);
  });

  it('ne reprend pas un départ déjà ramassé', () => {
    const announced = [{ date: '2026-12-01', departures: ['9'], items: {}, returnBy: '2026-12-02' }];
    const { pickups } = plan([raw(9, '2026-11-25', '2026-12-01')], { announced });
    expect(pickups).toEqual([]);
  });

  it('signale un ramassage annoncé devenu vide', () => {
    const announced = [{ date: '2026-12-07', departures: ['1'], items: {} }];
    const { pickups } = plan([raw(1, '2026-11-30', '2026-12-04', { status: 'Declined' })], { announced });
    expect(pickups).toHaveLength(1);
    expect(pickups[0].departures).toEqual([]);
  });
});

describe('stock et retours', () => {
  it('sans urgence quand le stock couvre les arrivées connues', () => {
    const { pickups } = plan([A, B, C]);
    expect(pickups[0].returnBy).toBeNull();
  });

  it('fixe la date de retour au dernier jour ouvré avant la préparation qui manquerait de linge', () => {
    const { pickups } = plan([A, B, C, D]);
    // torchons : 12 - réserve 3 ; A, B, C et D en consomment 3 chacun → le retour
    // du ramassage du lundi 7 est nécessaire pour préparer D (dimanche 13)
    expect(pickups[0].returnNeed).toBe('2026-12-13');
    expect(pickups[0].returnBy).toBe('2026-12-11');
    expect(pickups[0].returnFor.id).toBe('4');
    expect(pickups[0].shortItems).toEqual(['torchon']);
  });

  it('signale un stock insuffisant', () => {
    const small = { ...PLAN, stock: parseStock('grande=10') };
    const { shortages } = plan(
      [raw(1, '2026-12-04', '2026-12-05', { adults: 8 }), raw(2, '2026-12-05', '2026-12-06', { adults: 8 })],
      { plan: small },
    );
    expect(shortages).toEqual(['stock insuffisant le samedi 5 décembre : grande(s) serviette(s)']);
  });

  it('compte le linge encore à la blanchisserie', () => {
    const atLaundry = { grande: 20, petite: 20 };
    const announced = [{ date: '2026-12-02', departures: ['99'], items: atLaundry, returnBy: '2026-12-10' }];
    // 32 grandes serviettes - 4 dans les lits - 20 à la blanchisserie = 8 :
    // B (4) puis C (6) ne passent pas avant le retour du 10
    const { shortages } = plan([A, B, C], { announced });
    expect(shortages.join()).toContain('dimanche 6 décembre : grande(s) serviette(s), petite(s) serviette(s)');
  });
});

describe('annonces et messages', () => {
  it('sélectionne les ramassages à annoncer', () => {
    const { pickups } = plan([A, B, C]);
    expect(duePickups(pickups, TODAY).map((p) => p.date)).toEqual(['2026-12-07']);
    expect(duePickups(pickups, '2026-12-10').map((p) => p.date)).toEqual(['2026-12-14']);
  });

  it('rédige le mail', () => {
    const { pickups } = plan([A, B, C, D]);
    const msg = renderPickups(pickups.slice(0, 1), { greeting: 'Bonjour Madame,', signature: 'Hôte', propertyLabel: 'Gîte Test' });
    expect(msg.subject).toBe('Gîte Test – linge : ramassage du lundi 7 décembre');
    expect(msg.text).toContain('RAMASSAGE le lundi 7 décembre (linge des départs du vendredi 4 décembre et dimanche 6 décembre)');
    expect(msg.text).toContain('3 parure(s) lit double');
    expect(msg.text).toContain('au plus tard le vendredi 11 décembre au matin');
    expect(msg.sms).toContain('retour avant le vendredi 11 décembre');
    expect(itemLines({ grande: 2, main: 0 })).toEqual(['2 grande(s) serviette(s)']);
  });

  it('rédige une annulation', () => {
    expect(renderPickupCancellation(['2026-12-07']).subject).toContain('ramassage du lundi 7 décembre');
  });
});
