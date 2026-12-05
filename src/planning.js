// Planification des passages de la blanchisserie à partir du stock de linge.
//
// Principe :
// - le linge sale ne doit pas attendre plus de DIRTY_MAX_DAYS jours au
//   logement : les départs proches sont regroupés en un seul ramassage, fait
//   le plus tôt possible (premier jour ouvré après le dernier départ du groupe) ;
// - le linge propre revient séparément : grâce au stock, on calcule pour
//   chaque ramassage la date limite de retour (avant la première préparation
//   de lit que le stock, réserve de sécurité déduite, ne couvrirait plus).
//   La blanchisserie regroupe ses retours comme elle l'entend avant cette date.
//
// Module pur : aucun appel réseau.

import { addDays, computeKits, esc, formatDay, isLaundryDay, laundryDaysBefore, nextLaundryDay } from './linen.js';

export const ITEMS = [
  ['parure160', 'parure(s) lit double'],
  ['drap160', 'drap(s) housse lit double'],
  ['taie', 'taie(s) de traversin'],
  ['parure90', 'parure(s) lit simple'],
  ['drap90', 'drap(s) housse lit simple'],
  ['grande', 'grande(s) serviette(s)'],
  ['petite', 'petite(s) serviette(s)'],
  ['main', 'serviette(s) à mains'],
  ['tapis', 'tapis de bain'],
  ['torchon', 'torchon(s)'],
];
const KEYS = ITEMS.map(([k]) => k);

// Inventaire de référence : 4 jeux (1 en place + 3 en stock).
export const DEFAULT_STOCK = Object.freeze({
  parure160: 8, drap160: 8, taie: 8, parure90: 16, drap90: 16,
  grande: 32, petite: 32, main: 16, tapis: 8, torchon: 12,
});

// --- Configuration -------------------------------------------------------------

/** « parure160=8, grande=32 » → objet complet (valeurs absentes = défaut). */
export function parseStock(text) {
  const stock = { ...DEFAULT_STOCK };
  for (const part of String(text ?? '').split(',')) {
    const [k, v] = part.split('=').map((s) => s?.trim());
    if (KEYS.includes(k) && Number.isFinite(Number(v))) stock[k] = Math.max(0, Math.floor(Number(v)));
  }
  return stock;
}

export function planningFromEnv(env = {}) {
  const int = (v, d) => (Number.isFinite(Number.parseInt(v, 10)) ? Number.parseInt(v, 10) : d);
  return {
    dirtyMaxDays: int(env.DIRTY_MAX_DAYS, 3),
    stock: parseStock(env.STOCK),
    teaTowels: int(env.TEA_TOWELS_PER_STAY, 3),
    handTowels: int(env.HAND_TOWELS_PER_STAY, 0),
    reserveSets: int(env.RESERVE_SETS, 1),
  };
}

// --- Articles ---------------------------------------------------------------------

const zero = () => Object.fromEntries(KEYS.map((k) => [k, 0]));
const plus = (a, b, n = 1) => Object.fromEntries(KEYS.map((k) => [k, (a[k] ?? 0) + n * (b[k] ?? 0)]));
const total = (items) => KEYS.reduce((s, k) => s + (items[k] ?? 0), 0);

/** Articles d'un séjour à partir de ses kits (lits + serviettes). */
export function stayItems(kits, plan) {
  return {
    parure160: kits.double,
    drap160: kits.double,
    taie: kits.double,
    parure90: kits.single,
    drap90: kits.single,
    grande: kits.towelsLarge,
    petite: kits.towelsSmall,
    main: plan.handTowels,
    tapis: kits.bathMats,
    torchon: plan.teaTowels,
  };
}

/** Réserve de sécurité : N jeux à pleine capacité. */
export function reserveItems(rules, plan) {
  const full = computeKits({ adults: 2 * rules.bedsDouble + rules.bedsSingle, children: 0, infants: 0 }, rules);
  return plus(zero(), stayItems(full, plan), plan.reserveSets);
}

export function itemLines(items) {
  return ITEMS.filter(([k]) => items[k] > 0).map(([k, label]) => `${items[k]} ${label}`);
}

// --- Séjours ---------------------------------------------------------------------

/**
 * Séjours d'un logement, triés, avec leur date de préparation : le linge propre
 * est sorti du stock le jour du départ précédent (lits refaits par la personne
 * du ménage), ou le jour de l'arrivée s'il n'y a pas de séjour juste avant.
 */
export function stays(bookings, rules, plan, { includeTentative = false } = {}) {
  const ok = includeTentative ? ['booked', 'tentative'] : ['booked'];
  const list = bookings
    .filter((b) => ok.includes(b.status) && !b.canceled)
    .sort((x, y) => x.arrival.localeCompare(y.arrival))
    .map((b) => {
      const kits = computeKits(b, rules);
      return { ...b, kits, items: stayItems(kits, plan) };
    });
  list.forEach((s, i) => {
    const prev = list[i - 1];
    s.prepDate = prev && prev.departure <= s.arrival ? prev.departure : s.arrival;
  });
  return list;
}

// --- Ramassages -------------------------------------------------------------------

/** Dernier jour ouvré dans [from, to], ou null. */
function lastLaundryDayIn(from, to, rules) {
  for (let d = to; d >= from; d = addDays(d, -1)) if (isLaundryDay(d, rules)) return d;
  return null;
}

/**
 * Regroupe les départs en ramassages.
 * @param announced ramassages déjà annoncés { date, departures: [bookingId] }
 * @returns [{ date, departures: [stay], announced: bool, warnings }]
 */
export function groupPickups(staysList, announced, today, rules, plan) {
  const max = plan.dirtyMaxDays;
  const assigned = new Set(announced.flatMap((p) => p.departures));
  const pickups = announced
    .filter((p) => p.date >= today)
    .map((p) => ({ date: p.date, departures: [], announced: true, warnings: [] }));
  const byDate = new Map(pickups.map((p) => [p.date, p]));

  // Départs à ramasser : passés de moins de `max` jours, ou à venir.
  const candidates = staysList.filter((s) => s.departure >= addDays(today, -max));
  const pending = [];
  for (const s of candidates) {
    const known = announced.find((p) => p.departures.includes(s.id));
    if (known) {
      // déjà dans un ramassage annoncé (passé : rien à faire ; à venir : on l'y range)
      byDate.get(known.date)?.departures.push(s);
      continue;
    }
    // un ramassage déjà annoncé, pas encore passé, peut absorber ce départ
    const host = pickups.find((p) => p.announced && p.date >= s.departure && p.date <= addDays(s.departure, max));
    if (host && !assigned.has(s.id)) host.departures.push(s);
    else pending.push(s);
  }

  pending.sort((x, y) => x.departure.localeCompare(y.departure));
  while (pending.length) {
    const first = pending[0];
    const warnings = [];
    const start = first.departure < today ? today : first.departure;
    let limit = lastLaundryDayIn(start, addDays(first.departure, max), rules);
    if (!limit) {
      limit = nextLaundryDay(start, rules);
      warnings.push(`linge du départ du ${formatDay(first.departure)} : aucun jour ouvré dans les ${max} jours, ramassage le ${formatDay(limit)}`);
    }
    const group = [];
    while (pending.length && pending[0].departure <= limit) group.push(pending.shift());
    const lastDeparture = group[group.length - 1].departure;
    const date = nextLaundryDay(lastDeparture < today ? today : lastDeparture, rules);
    const existing = byDate.get(date);
    if (existing) {
      existing.departures.push(...group);
      existing.warnings.push(...warnings);
    } else {
      const p = { date, departures: group, announced: false, warnings };
      pickups.push(p);
      byDate.set(date, p);
    }
  }
  return pickups
    .filter((p) => p.departures.length || p.announced)
    .sort((x, y) => x.date.localeCompare(y.date));
}

// --- Stock et dates de retour ----------------------------------------------------------

/**
 * Ajoute à chaque ramassage sa date limite de retour du linge propre.
 * Hypothèse : chaque lot revient exactement à sa date limite (au plus tard),
 * et le linge des ramassages passés revient à la date limite annoncée.
 *
 * @param past ramassages déjà faits { date, items, returnBy } (linge encore à la blanchisserie)
 */
export function returnDeadlines(pickups, staysList, past, today, rules, plan) {
  const reserve = reserveItems(rules, plan);
  const stock = plan.stock;

  // Linge hors du placard aujourd'hui
  let out = zero();
  for (const s of staysList) {
    // dans les lits (séjour préparé ou en cours) ou sale en attente de ramassage
    const inBeds = s.prepDate <= today && s.departure > today;
    const dirtyWaiting = s.departure <= today && pickups.some((p) => p.departures.includes(s));
    if (inBeds || dirtyWaiting) out = plus(out, s.items);
  }
  const returns = []; // { date, items }
  for (const p of past) {
    if (p.returnBy && p.returnBy >= today) {
      out = plus(out, p.items);
      returns.push({ date: p.returnBy, items: p.items });
    }
  }

  // Préparations à venir (sorties de linge propre)
  const preps = staysList.filter((s) => s.prepDate > today).sort((x, y) => x.prepDate.localeCompare(y.prepDate));

  const shortages = [];
  for (const p of pickups) {
    p.items = p.departures.reduce((acc, s) => plus(acc, s.items), zero());
    // Simulation sans le retour de ce ramassage
    let clean = plus(stock, out, -1);
    const events = [
      ...returns.map((r) => ({ date: r.date, kind: 0, items: r.items })),
      ...preps.map((s) => ({ date: s.prepDate, kind: 1, items: s.items, stay: s })),
    ].sort((x, y) => x.date.localeCompare(y.date) || x.kind - y.kind);
    p.returnBy = null;
    p.returnFor = null;
    for (const e of events) {
      if (e.kind === 0) { clean = plus(clean, e.items); continue; }
      const after = plus(clean, e.items, -1);
      const short = KEYS.filter((k) => after[k] < reserve[k]);
      if (e.date >= p.date && short.length) {
        // livraison possible au plus tard le dernier jour ouvré avant la préparation
        p.returnNeed = e.date;
        p.returnBy = lastLaundryDayIn(p.date, e.date, rules) ?? e.date;
        p.returnFor = e.stay;
        p.shortItems = short;
        break;
      }
      clean = after;
    }
    if (p.returnBy && (p.returnBy <= p.date || !isLaundryDay(p.returnBy, rules))) {
      p.warnings.push(`linge propre nécessaire dès le ${formatDay(p.returnNeed)} : retour le jour même du ramassage ou hors jour ouvré, puiser dans la réserve`);
    }
    // ce lot revient à sa date limite (ou en fin d'horizon s'il n'y en a pas)
    returns.push({ date: p.returnBy ?? addDays(p.date, 7), items: p.items });
  }

  // Stock structurellement insuffisant, même si tout revient à temps
  let clean = plus(stock, out, -1);
  const all = [
    ...returns.map((r) => ({ date: r.date, kind: 0, items: r.items })),
    ...preps.map((s) => ({ date: s.prepDate, kind: 1, items: s.items })),
  ].sort((x, y) => x.date.localeCompare(y.date) || x.kind - y.kind);
  for (const e of all) {
    clean = plus(clean, e.items, e.kind === 0 ? 1 : -1);
    const neg = KEYS.filter((k) => clean[k] < 0);
    if (neg.length) shortages.push(`stock insuffisant le ${formatDay(e.date)} : ${neg.map((k) => ITEMS.find(([x]) => x === k)[1]).join(', ')}`);
  }
  const stockNow = { total: { ...stock }, out, clean: plus(stock, out, -1), reserve };
  return { pickups, shortages: [...new Set(shortages)], stockNow };
}

// --- Plan complet --------------------------------------------------------------------------

export function pickupFingerprint(p) {
  return [p.date, KEYS.map((k) => p.items[k]).join('.'), p.returnBy ?? '-'].join('|');
}

export function planPickups(bookings, { rules, plan, today, announced = [], includeTentative = false }) {
  const list = stays(bookings, rules, plan, { includeTentative });
  const past = announced.filter((p) => p.date < today);
  const pickups = groupPickups(list, announced, today, rules, plan);
  const { shortages, stockNow } = returnDeadlines(pickups, list, past, today, rules, plan);
  for (const p of pickups) {
    p.notifyBy = laundryDaysBefore(p.date, rules.noticeDays, rules);
    p.fingerprint = pickupFingerprint(p);
    for (const s of p.departures) {
      if (s.kits.assumed) p.warnings.push(`nombre de voyageurs inconnu pour la réservation ${s.id} (capacité maximale retenue)`);
    }
    if (p.returnFor?.kits.assumed) p.warnings.push(`nombre de voyageurs inconnu pour la réservation ${p.returnFor.id} (capacité maximale retenue)`);
  }
  return { pickups, shortages, stockNow, stays: list };
}

/** Ramassages à annoncer aujourd'hui : préavis atteint, pas encore passés. */
export function duePickups(pickups, today) {
  return pickups.filter((p) => p.date >= today && p.notifyBy <= today);
}

// --- Messages --------------------------------------------------------------------------------

function listDays(departures) {
  const days = [...new Set(departures.map((s) => s.departure))].map(formatDay);
  return days.length > 1 ? `${days.slice(0, -1).join(', ')} et ${days.at(-1)}` : days[0];
}

export function renderPickups(pickups, opts = {}) {
  const greeting = opts.greeting || 'Bonjour,';
  const signature = opts.signature || '';
  const label = opts.propertyLabel || 'Gîte';
  const text = [];
  const html = [];
  const sms = [];
  for (const p of pickups) {
    const lines = itemLines(p.items);
    const head = `RAMASSAGE le ${formatDay(p.date)} (linge des départs du ${listDays(p.departures)})`;
    const back = p.returnBy
      ? `Retour du linge propre : au plus tard le ${formatDay(p.returnBy)} au matin (arrivée de ${p.returnFor.kits.guests} pers.).`
      : 'Retour du linge propre : sans urgence, notre stock couvre les arrivées connues à ce jour.';
    text.push(head, `Linge à récupérer : ${lines.join(' ; ')}.`, back, '');
    html.push(`<h3>${head}</h3>`, `<p><b>Linge à récupérer :</b><br>${lines.join('<br>')}</p>`, `<p>${back}</p>`);
    sms.push(`Ramassage ${formatDay(p.date)} (${total(p.items)} pièces), retour ${p.returnBy ? `avant le ${formatDay(p.returnBy)}` : 'sans urgence'}.`);
  }
  const prefix = opts.correction ? 'CORRECTIF – ' : '';
  const intro = opts.correction ? 'Ce message annule et remplace le précédent.\n\n' : '';
  return {
    subject: `${prefix}${label} – linge : ramassage du ${formatDay(pickups[0].date)}`,
    text: `${greeting}\n\n${intro}${text.join('\n')}Merci et bonne journée,${signature ? `\n${signature}` : ''}`,
    html: `<p>${esc(greeting)}</p>${opts.correction ? '<p><b>Ce message annule et remplace le précédent.</b></p>' : ''}${html.join('')}<p>Merci et bonne journée,${signature ? `<br>${esc(signature)}` : ''}</p>`,
    sms: `${opts.correction ? 'CORRECTIF ' : ''}${label} : ${sms.join(' ')} Détail par mail.`,
  };
}

export function renderPickupCancellation(dates, opts = {}) {
  const greeting = opts.greeting || 'Bonjour,';
  const signature = opts.signature || '';
  const label = opts.propertyLabel || 'Gîte';
  const lines = dates.map((d) => `Le ramassage du ${formatDay(d)} est annulé (réservation annulée).`);
  return {
    subject: `ANNULATION – ${label} – linge : ramassage du ${formatDay(dates[0])}`,
    text: `${greeting}\n\n${lines.join('\n')}\n\nMerci,${signature ? `\n${signature}` : ''}`,
    html: `<p>${esc(greeting)}</p><p>${lines.join('<br>')}</p><p>Merci,${signature ? `<br>${esc(signature)}` : ''}</p>`,
    sms: `ANNULATION ${label} : ${lines.join(' ')}`,
  };
}
