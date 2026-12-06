import { describe, expect, it } from 'vitest';
import { DEFAULT_ITEMS } from '../src/config.js';
import { normalizeBooking } from '../src/linen.js';
import { duePickups, itemLines, planSite, renderPickupCancellation, renderPickups, reserveItems, stayItems, staySetup } from '../src/planning.js';
import { property, site } from './fixtures.js';
import { raw } from './helpers.js';

const TODAY = '2026-12-03'; // jeudi
const ITEMS = DEFAULT_ITEMS;
const P10 = property('10');

const plan = (bookings, extra = {}) => planSite(bookings.map(normalizeBooking), {
  site: site(), properties: [P10], items: ITEMS, today: TODAY, ...extra,
});

// A part vendredi, B dimanche, C dimanche suivant, D arrive le 18
const A = raw(1, '2026-11-30', '2026-12-04', { adults: 4 });
const B = raw(2, '2026-12-04', '2026-12-06', { adults: 2, children: 2 });
const C = raw(3, '2026-12-11', '2026-12-13', { adults: 6 });
const D = raw(4, '2026-12-18', '2026-12-20', { adults: 2 });

describe('articles', () => {
  it('calcule la réserve au plus grand logement du lieu', () => {
    const small = property('11', { bedsDouble: 1, bedsSingle: 0 });
    expect(reserveItems([P10, small], ITEMS, 1)).toMatchObject({ parure160: 2, parure90: 4, grande: 8, main: 2, tapis: 1, torchon: 3 });
  });

  it('gère les règles par lit et les quantités propres au logement', () => {
    const items = [...ITEMS, { key: 'alese', label: 'Alèse', basis: 'bed', qty: 1 }];
    const p = property('10', { qty: { main: 4 } });
    const r = planSite([normalizeBooking(raw(1, '2026-12-01', '2026-12-04', { adults: 2, children: 2 }))], {
      site: site(), properties: [p], items, today: TODAY,
    });
    expect(r.pickups[0].items).toMatchObject({ alese: 3, main: 4, parure160: 1, parure90: 2 });
  });
});

describe('règles de calcul', () => {
  const bb = { adults: 2, children: 0, infants: 1 };
  it('ignore les bébés par défaut, ou leur donne des serviettes, ou un lit', () => {
    expect(staySetup(bb, P10)).toMatchObject({ guests: 2, towelGuests: 2, doubles: 1, singles: 0 });
    expect(staySetup(bb, P10, { infants: 'towels' })).toMatchObject({ guests: 2, towelGuests: 3, doubles: 1, singles: 0 });
    expect(staySetup(bb, P10, { infants: 'bed' })).toMatchObject({ guests: 3, doubles: 1, singles: 1 });
    expect(stayItems(staySetup(bb, P10, { infants: 'towels' }), P10, ITEMS).grande).toBe(3);
  });
  it('voyageurs inconnus : logement plein, ou un nombre fixé', () => {
    expect(staySetup({ adults: 0, children: 0 }, P10)).toMatchObject({ assumed: true, doubles: 2, singles: 4 });
    expect(staySetup({ adults: 0, children: 0 }, P10, { unknownGuests: 4 })).toMatchObject({ assumed: true, guests: 4, doubles: 2, singles: 0 });
  });
  it('compte le linge du canapé-lit', () => {
    const items = [...ITEMS, { key: 'canape', label: 'Parure canapé', basis: 'sofa', qty: 1 }];
    expect(stayItems(staySetup({ adults: 9, children: 0 }, P10), P10, items).canape).toBe(1);
  });
  it('garde la réserve à pleine capacité quel que soit le réglage des inconnus', () => {
    expect(reserveItems([P10], ITEMS, 1).parure90).toBe(4);
  });
});

describe('regroupement', () => {
  it('regroupe vendredi et dimanche en un ramassage le lundi', () => {
    const { pickups } = plan([A, B, C]);
    expect(pickups.map((p) => p.date)).toEqual(['2026-12-07', '2026-12-14']);
    expect(pickups[0].departures.map((s) => s.id)).toEqual(['1', '2']);
    expect(pickups[0].items).toMatchObject({ parure160: 3, parure90: 2, grande: 8, main: 4, tapis: 2, torchon: 6 });
    expect(pickups[0].notifyBy).toBe('2026-12-03');
  });

  it('ne laisse jamais le linge sale plus de 3 jours', () => {
    const { pickups } = plan([raw(5, '2026-12-08', '2026-12-09'), raw(6, '2026-12-09', '2026-12-13')]);
    expect(pickups.map((p) => p.date)).toEqual(['2026-12-09', '2026-12-14']);
  });

  it('regroupe les départs de plusieurs logements du même lieu', () => {
    const P11 = property('11', { name: 'Studio', bedsDouble: 1, bedsSingle: 0 });
    const r = planSite([A, raw(9, '2026-12-02', '2026-12-05', { adults: 2, property: 11 })].map(normalizeBooking), {
      site: site(), properties: [P10, P11], items: ITEMS, today: TODAY,
    });
    expect(r.pickups).toHaveLength(1);
    expect(r.pickups[0].date).toBe('2026-12-07');
    expect(r.pickups[0].departures.map((s) => s.propertyName)).toEqual(['Gîte Test', 'Studio']);
    const msg = renderPickups(r.pickups, { site: site(), items: ITEMS, multi: true });
    expect(msg.text).toContain('vendredi 4 décembre (Gîte Test) et samedi 5 décembre (Studio)');
  });

  it('ignore les logements hors du lieu', () => {
    const { pickups } = plan([raw(9, '2026-12-02', '2026-12-05', { property: 99 })]);
    expect(pickups).toEqual([]);
  });

  it('garde un ramassage annoncé et y range un nouveau départ', () => {
    const { pickups } = plan([A, B], { announced: [{ date: '2026-12-07', departures: ['1'], items: {} }] });
    expect(pickups).toHaveLength(1);
    expect(pickups[0].announced).toBe(true);
    expect(pickups[0].departures.map((s) => s.id)).toEqual(['1', '2']);
  });

  it('ne reprend pas un départ déjà ramassé', () => {
    const { pickups } = plan([raw(9, '2026-11-25', '2026-12-01')], { announced: [{ date: '2026-12-01', departures: ['9'], items: {}, returnBy: '2026-12-02' }] });
    expect(pickups).toEqual([]);
  });
});

describe('stock et retours', () => {
  it('sans urgence quand le stock couvre les arrivées connues', () => {
    expect(plan([A, B, C]).pickups[0].returnBy).toBeNull();
  });

  it('fixe la date de retour au dernier jour ouvré avant la préparation qui manquerait de linge', () => {
    const { pickups } = plan([A, B, C, D]);
    expect(pickups[0].returnNeed).toBe('2026-12-13');
    expect(pickups[0].returnBy).toBe('2026-12-11');
    expect(pickups[0].returnFor.id).toBe('4');
    expect(pickups[0].shortItems).toEqual(['torchon']);
  });

  it('signale un stock insuffisant', () => {
    const r = plan([raw(1, '2026-12-04', '2026-12-05', { adults: 8 }), raw(2, '2026-12-05', '2026-12-06', { adults: 8 })], {
      site: site('pins', { stock: { grande: 10, petite: 40, parure160: 9, drap160: 9, taie: 9, parure90: 9, drap90: 9, main: 9, tapis: 9, torchon: 9 } }),
    });
    expect(r.shortages).toEqual(['stock insuffisant le samedi 5 décembre : Grande serviette']);
  });

  it('décrit le stock du jour', () => {
    const { stockNow } = plan([A, B, C]);
    expect(stockNow.out.parure160).toBe(2); // A dans les lits
    expect(stockNow.clean.parure160).toBe(6);
    expect(stockNow.reserve.parure160).toBe(2);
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
    const msg = renderPickups(pickups.slice(0, 1), { site: site(), items: ITEMS });
    expect(msg.subject).toBe('Gîte Test – linge : ramassage du lundi 7 décembre');
    expect(msg.text.startsWith('Bonjour Madame,')).toBe(true);
    expect(msg.text).toContain('RAMASSAGE le lundi 7 décembre (linge des départs du vendredi 4 décembre et dimanche 6 décembre)');
    expect(msg.text).toContain('3 × Parure lit double');
    expect(msg.text).toContain('au plus tard le vendredi 11 décembre au matin (arrivée de 2 pers.)');
    expect(msg.text.endsWith('Hôte')).toBe(true);
    expect(msg.sms).toContain('retour avant le vendredi 11 décembre');
    expect(itemLines({ grande: 2, main: 0 }, ITEMS)).toEqual(['2 × Grande serviette']);
  });

  it('rédige une annulation', () => {
    expect(renderPickupCancellation(['2026-12-07'], { site: site() }).subject).toBe('ANNULATION – Gîte Test – linge : ramassage du lundi 7 décembre');
  });
});
