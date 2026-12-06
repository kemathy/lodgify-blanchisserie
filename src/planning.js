// Planification des passages de la blanchisserie, lieu par lieu.
//
// Un lieu regroupe un ou plusieurs logements Lodgify qui partagent une adresse,
// un stock de linge et une blanchisserie.
//
// - Le linge sale n'attend pas plus de `dirtyMaxDays` jours au lieu : les
//   départs proches (tous logements du lieu confondus) sont regroupés en un
//   seul ramassage, fait le plus tôt possible.
// - Le linge propre revient séparément : grâce au stock du lieu, on calcule
//   pour chaque ramassage la date limite de retour (dernier jour ouvré avant
//   la première préparation de lits que le stock, réserve déduite, ne
//   couvrirait plus). La blanchisserie regroupe ses retours avant cette date.
//
// Module pur : aucun appel réseau.

import { DEFAULT_CALC, addDays, bedAllocation, esc, formatDay, isLaundryDay, laundryDaysBefore, nextLaundryDay } from './linen.js';

// --- Articles ---------------------------------------------------------------------

const zero = (keys) => Object.fromEntries(keys.map((k) => [k, 0]));
const plus = (keys, a, b, n = 1) => Object.fromEntries(keys.map((k) => [k, (a[k] ?? 0) + n * (b[k] ?? 0)]));
const total = (items) => Object.values(items).reduce((s, v) => s + v, 0);

/** Lits utilisés et voyageurs d'une réservation, selon les lits du logement. */
export function staySetup(booking, property, calc = DEFAULT_CALC) {
  const c = { ...DEFAULT_CALC, ...calc };
  let { adults, children } = booking;
  const infants = booking.infants ?? 0;
  if (c.infants === 'bed') children += infants;
  let assumed = false;
  let doubles;
  let singles;
  let sofa;
  if (adults + children === 0) {
    assumed = true;
    if (c.unknownGuests > 0) {
      adults = c.unknownGuests;
      children = 0;
      [doubles, singles, sofa] = bedAllocation(adults, 0, property.bedsDouble, property.bedsSingle, c);
    } else return fullSetup(property);
  } else {
    [doubles, singles, sofa] = bedAllocation(adults, children, property.bedsDouble, property.bedsSingle, c);
  }
  const guests = adults + children;
  const towelGuests = guests + (c.infants === 'towels' && !assumed ? infants : 0);
  return { guests, towelGuests, adults, children, infants: assumed ? 0 : infants, assumed, doubles, singles, sofa };
}

/** Logement plein : tous les lits faits (voyageurs inconnus par défaut, réserve). */
export function fullSetup(property) {
  const guests = 2 * property.bedsDouble + property.bedsSingle;
  return { guests, towelGuests: guests, adults: guests, children: 0, infants: 0, assumed: true,
    doubles: property.bedsDouble, singles: property.bedsSingle, sofa: 0 };
}

/** Articles nécessaires à un séjour. */
export function stayItems(setup, property, items) {
  const out = {};
  for (const item of items) {
    const q = property.qty?.[item.key] ?? item.qty;
    const n = {
      double: setup.doubles,
      single: setup.singles,
      bed: setup.doubles + setup.singles,
      guest: setup.towelGuests ?? setup.guests,
      sofa: setup.sofa,
      stay: 1,
    }[item.basis] ?? 0;
    out[item.key] = n * q;
  }
  return out;
}

/** Réserve : N jeux à pleine capacité du plus grand logement du lieu (article par article). */
export function reserveItems(properties, items, sets) {
  const keys = items.map((i) => i.key);
  const res = zero(keys);
  for (const p of properties) {
    const full = stayItems(fullSetup(p), p, items);
    for (const k of keys) res[k] = Math.max(res[k], full[k] * sets);
  }
  return res;
}

export function itemLines(items, catalog) {
  return catalog.filter((i) => items[i.key] > 0).map((i) => `${items[i.key]} × ${i.label}`);
}

// --- Séjours ---------------------------------------------------------------------

/**
 * Séjours des logements d'un lieu, avec leur date de préparation : le linge
 * propre sort du stock le jour du départ précédent dans le même logement (lits
 * refaits après le ménage), ou le jour de l'arrivée sinon.
 */
export function siteStays(bookings, properties, items, { includeTentative = false, calc = DEFAULT_CALC } = {}) {
  const ok = includeTentative ? ['booked', 'tentative'] : ['booked'];
  const out = [];
  for (const p of properties) {
    const list = bookings
      .filter((b) => b.propertyId === String(p.id) && ok.includes(b.status) && !b.canceled)
      .sort((x, y) => x.arrival.localeCompare(y.arrival));
    list.forEach((b, i) => {
      const prev = list[i - 1];
      const setup = staySetup(b, p, calc);
      out.push({
        ...b,
        propertyName: p.name || b.propertyName || `Logement ${p.id}`,
        setup,
        items: stayItems(setup, p, items),
        prepDate: prev && prev.departure <= b.arrival ? prev.departure : b.arrival,
      });
    });
  }
  return out.sort((x, y) => x.arrival.localeCompare(y.arrival));
}

// --- Ramassages -------------------------------------------------------------------

function lastLaundryDayIn(from, to, rules) {
  for (let d = to; d >= from; d = addDays(d, -1)) if (isLaundryDay(d, rules)) return d;
  return null;
}

/**
 * Regroupe les départs en ramassages.
 * @param announced ramassages déjà annoncés du lieu { date, departures: [bookingId] }
 */
export function groupPickups(stays, announced, today, rules, maxDays) {
  const pickups = announced
    .filter((p) => p.date >= today)
    .map((p) => ({ date: p.date, departures: [], announced: true, warnings: [] }));
  const byDate = new Map(pickups.map((p) => [p.date, p]));

  const pending = [];
  for (const s of stays.filter((x) => x.departure >= addDays(today, -maxDays))) {
    const known = announced.find((p) => p.departures.includes(s.id));
    if (known) {
      byDate.get(known.date)?.departures.push(s); // ramassage passé : rien à faire
      continue;
    }
    const host = pickups.find((p) => p.announced && p.date >= s.departure && p.date <= addDays(s.departure, maxDays));
    if (host) host.departures.push(s);
    else pending.push(s);
  }

  pending.sort((x, y) => x.departure.localeCompare(y.departure));
  while (pending.length) {
    const first = pending[0];
    const warnings = [];
    const start = first.departure < today ? today : first.departure;
    let limit = lastLaundryDayIn(start, addDays(first.departure, maxDays), rules);
    if (!limit) {
      limit = nextLaundryDay(start, rules);
      warnings.push(`linge du départ du ${formatDay(first.departure)} : aucun jour ouvré dans les ${maxDays} jours, ramassage le ${formatDay(limit)}`);
    }
    const group = [];
    while (pending.length && pending[0].departure <= limit) group.push(pending.shift());
    const last = group[group.length - 1].departure;
    const date = nextLaundryDay(last < today ? today : last, rules);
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
  return pickups.filter((p) => p.departures.length || p.announced).sort((x, y) => x.date.localeCompare(y.date));
}

// --- Stock et dates de retour --------------------------------------------------------

/**
 * Ajoute à chaque ramassage sa date limite de retour, et décrit le stock du jour.
 * Hypothèse : chaque lot revient au plus tard à sa date limite.
 * @param past ramassages passés du lieu { date, items, returnBy } (linge encore à la blanchisserie)
 */
export function returnDeadlines(pickups, stays, past, today, rules, { stock, reserve, keys, labels }) {
  let out = zero(keys);
  for (const s of stays) {
    const inBeds = s.prepDate <= today && s.departure > today;
    const dirtyWaiting = s.departure <= today && pickups.some((p) => p.departures.includes(s));
    if (inBeds || dirtyWaiting) out = plus(keys, out, s.items);
  }
  const returns = [];
  for (const p of past) {
    if (p.returnBy && p.returnBy >= today) {
      out = plus(keys, out, p.items ?? {});
      returns.push({ date: p.returnBy, items: p.items ?? {} });
    }
  }
  const preps = stays.filter((s) => s.prepDate > today).sort((x, y) => x.prepDate.localeCompare(y.prepDate));
  const timeline = (extra) => [
    ...extra.map((r) => ({ date: r.date, kind: 0, items: r.items })),
    ...preps.map((s) => ({ date: s.prepDate, kind: 1, items: s.items, stay: s })),
  ].sort((x, y) => x.date.localeCompare(y.date) || x.kind - y.kind);

  for (const p of pickups) {
    p.items = p.departures.reduce((acc, s) => plus(keys, acc, s.items), zero(keys));
    let clean = plus(keys, stock, out, -1);
    p.returnBy = null;
    p.returnFor = null;
    for (const e of timeline(returns)) {
      if (e.kind === 0) { clean = plus(keys, clean, e.items); continue; }
      const after = plus(keys, clean, e.items, -1);
      const short = keys.filter((k) => after[k] < reserve[k]);
      if (e.date >= p.date && short.length) {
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
    returns.push({ date: p.returnBy ?? addDays(p.date, 7), items: p.items });
  }

  const shortages = new Set();
  let clean = plus(keys, stock, out, -1);
  for (const e of timeline(returns)) {
    clean = plus(keys, clean, e.items, e.kind === 0 ? 1 : -1);
    const neg = keys.filter((k) => clean[k] < 0);
    if (neg.length) shortages.add(`stock insuffisant le ${formatDay(e.date)} : ${neg.map((k) => labels[k]).join(', ')}`);
  }
  return { shortages: [...shortages], stockNow: { total: { ...stock }, out, clean: plus(keys, stock, out, -1), reserve } };
}

// --- Plan d'un lieu ----------------------------------------------------------------------

export function pickupFingerprint(p, keys) {
  return [p.date, keys.map((k) => p.items[k] ?? 0).join('.'), p.returnBy ?? '-'].join('|');
}

/**
 * @param site       lieu (config normalisée)
 * @param properties logements actifs du lieu ({ id, name, bedsDouble, bedsSingle, qty })
 * @param items      catalogue d'articles
 * @param announced  ramassages déjà annoncés de ce lieu
 */
export function planSite(bookings, { site, properties, items, today, announced = [], includeTentative = false, calc = DEFAULT_CALC }) {
  const keys = items.map((i) => i.key);
  const labels = Object.fromEntries(items.map((i) => [i.key, i.label]));
  const rules = { workdays: site.workdays, publicHolidays: site.publicHolidays, noticeDays: site.noticeDays };
  const stays = siteStays(bookings, properties, items, { includeTentative, calc });
  const pickups = groupPickups(stays, announced, today, rules, site.dirtyMaxDays);
  const reserve = reserveItems(properties, items, site.reserveSets);
  const stock = Object.fromEntries(keys.map((k) => [k, site.stock?.[k] ?? 0]));
  const past = announced.filter((p) => p.date < today);
  const { shortages, stockNow } = returnDeadlines(pickups, stays, past, today, rules, { stock, reserve, keys, labels });
  for (const p of pickups) {
    p.siteId = site.id;
    p.notifyBy = laundryDaysBefore(p.date, site.noticeDays, rules);
    p.fingerprint = pickupFingerprint(p, keys);
    for (const s of p.departures) {
      if (s.setup.assumed) p.warnings.push(`nombre de voyageurs inconnu pour la réservation ${s.id} (${s.propertyName}) : capacité maximale retenue`);
    }
    if (p.returnFor?.setup.assumed) {
      p.warnings.push(`nombre de voyageurs inconnu pour la réservation ${p.returnFor.id} (${p.returnFor.propertyName}) : capacité maximale retenue`);
    }
  }
  return { site, rules, pickups, shortages, stockNow, stays };
}

/** Ramassages à annoncer aujourd'hui : préavis atteint, pas encore passés. */
export function duePickups(pickups, today) {
  return pickups.filter((p) => p.date >= today && p.notifyBy <= today);
}

// --- Messages ----------------------------------------------------------------------------

function departureList(departures, multi) {
  const parts = departures.map((s) => `${formatDay(s.departure)}${multi ? ` (${s.propertyName})` : ''}`);
  const uniq = [...new Set(parts)];
  return uniq.length > 1 ? `${uniq.slice(0, -1).join(', ')} et ${uniq.at(-1)}` : uniq[0];
}

/**
 * Mail (texte + HTML) et SMS pour une liste de ramassages d'un même lieu.
 * @param opts { site, items, multi, correction }
 */
export function renderPickups(pickups, { site, items, multi = false, correction = false }) {
  const { greeting, signature } = site.laundry;
  const text = [];
  const html = [];
  const sms = [];
  for (const p of pickups) {
    const lines = itemLines(p.items, items);
    const head = `RAMASSAGE le ${formatDay(p.date)} (linge des départs du ${departureList(p.departures, multi)})`;
    const back = p.returnBy
      ? `Retour du linge propre : au plus tard le ${formatDay(p.returnBy)} au matin (arrivée de ${p.returnFor.setup.guests} pers.${multi ? `, ${p.returnFor.propertyName}` : ''}).`
      : 'Retour du linge propre : sans urgence, notre stock couvre les arrivées connues à ce jour.';
    text.push(head, `Linge à récupérer : ${lines.join(' ; ')}.`, back, '');
    html.push(`<h3>${esc(head)}</h3>`, `<p><b>Linge à récupérer :</b><br>${lines.map(esc).join('<br>')}</p>`, `<p>${esc(back)}</p>`);
    sms.push(`Ramassage ${formatDay(p.date)} (${total(p.items)} pièces), retour ${p.returnBy ? `avant le ${formatDay(p.returnBy)}` : 'sans urgence'}.`);
  }
  const prefix = correction ? 'CORRECTIF – ' : '';
  return {
    subject: `${prefix}${site.name} – linge : ramassage du ${formatDay(pickups[0].date)}`,
    text: `${greeting}\n\n${correction ? 'Ce message annule et remplace le précédent.\n\n' : ''}${text.join('\n')}Merci et bonne journée,${signature ? `\n${signature}` : ''}`,
    html: `<p>${esc(greeting)}</p>${correction ? '<p><b>Ce message annule et remplace le précédent.</b></p>' : ''}${html.join('')}<p>Merci et bonne journée,${signature ? `<br>${esc(signature)}` : ''}</p>`,
    sms: `${correction ? 'CORRECTIF ' : ''}${site.name} : ${sms.join(' ')} Détail par mail.`,
  };
}

export function renderPickupCancellation(dates, { site }) {
  const { greeting, signature } = site.laundry;
  const lines = dates.map((d) => `Le ramassage du ${formatDay(d)} est annulé (réservation annulée).`);
  return {
    subject: `ANNULATION – ${site.name} – linge : ramassage du ${formatDay(dates[0])}`,
    text: `${greeting}\n\n${lines.join('\n')}\n\nMerci,${signature ? `\n${signature}` : ''}`,
    html: `<p>${esc(greeting)}</p><p>${lines.map(esc).join('<br>')}</p><p>Merci,${signature ? `<br>${esc(signature)}` : ''}</p>`,
    sms: `ANNULATION ${site.name} : ${lines.join(' ')}`,
  };
}
