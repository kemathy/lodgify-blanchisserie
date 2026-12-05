// Calcul des lots de blanchisserie à partir des réservations Lodgify.
// Module pur (aucun appel réseau) : tout se teste sans Cloudflare.
//
// Les dates sont manipulées en chaînes « AAAA-MM-JJ » (dates calendaires),
// jamais en heures : on évite ainsi tout piège de fuseau horaire.

const JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet',
  'août', 'septembre', 'octobre', 'novembre', 'décembre'];

// --- Dates --------------------------------------------------------------------

export function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** 0 = dimanche … 6 = samedi */
export function weekday(day) {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

/** Date du jour dans un fuseau donné (AAAA-MM-JJ). */
export function todayIn(tz, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
}

/** Heure (0-23) dans un fuseau donné. */
export function hourIn(tz, now = new Date()) {
  const h = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now);
  return Number(h);
}

/** « samedi 5 décembre » */
export function formatDay(day) {
  const d = new Date(`${day}T00:00:00Z`);
  return `${JOURS[d.getUTCDay()]} ${d.getUTCDate()} ${MOIS[d.getUTCMonth()]}`;
}

function pad(n) {
  return String(n).padStart(2, '0');
}

/** Dimanche de Pâques (algorithme de Meeus / Butcher). */
export function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${pad(month)}-${pad(day)}`;
}

const holidayCache = new Map();

/** Les 11 jours fériés de France métropolitaine (hors Alsace-Moselle). */
export function frenchHolidays(year) {
  if (!holidayCache.has(year)) {
    const p = easter(year);
    holidayCache.set(year, new Set([
      `${year}-01-01`,
      addDays(p, 1), // lundi de Pâques
      `${year}-05-01`,
      `${year}-05-08`,
      addDays(p, 39), // Ascension
      addDays(p, 50), // lundi de Pentecôte
      `${year}-07-14`,
      `${year}-08-15`,
      `${year}-11-01`,
      `${year}-11-11`,
      `${year}-12-25`,
    ]));
  }
  return holidayCache.get(year);
}

// --- Règles ---------------------------------------------------------------------

export const DEFAULT_RULES = Object.freeze({
  workdays: [1, 2, 3, 4, 5], // lundi → vendredi
  publicHolidays: true,
  noticeDays: 2,
  bedsDouble: 2,
  bedsSingle: 4,
  bathMats: 1,
});

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** Règles à partir des variables d'environnement du Worker. */
export function rulesFromEnv(env = {}) {
  const workdays = String(env.LAUNDRY_WORKDAYS ?? '')
    .split(',')
    .map((s) => Number.parseInt(s.trim(), 10))
    .filter((n) => n >= 0 && n <= 6);
  return {
    workdays: workdays.length ? workdays : DEFAULT_RULES.workdays,
    publicHolidays: String(env.PUBLIC_HOLIDAYS ?? 'true') !== 'false',
    noticeDays: int(env.NOTICE_DAYS, DEFAULT_RULES.noticeDays),
    bedsDouble: int(env.BEDS_DOUBLE, DEFAULT_RULES.bedsDouble),
    bedsSingle: int(env.BEDS_SINGLE, DEFAULT_RULES.bedsSingle),
    bathMats: int(env.BATH_MATS, DEFAULT_RULES.bathMats),
  };
}

export function isLaundryDay(day, rules) {
  if (!rules.workdays.includes(weekday(day))) return false;
  if (rules.publicHolidays && frenchHolidays(Number(day.slice(0, 4))).has(day)) return false;
  return true;
}

/** Le jour lui-même s'il est ouvré, sinon le suivant. */
export function nextLaundryDay(day, rules) {
  let d = day;
  for (let i = 0; i < 31; i += 1) {
    if (isLaundryDay(d, rules)) return d;
    d = addDays(d, 1);
  }
  return day;
}

/** Recule de `count` jours ouvrés (le jour de départ n'est pas compté). */
export function laundryDaysBefore(day, count, rules) {
  let d = day;
  let remaining = Math.max(count, 0);
  for (let guard = 0; remaining > 0 && guard < 62; guard += 1) {
    d = addDays(d, -1);
    if (isLaundryDay(d, rules)) remaining -= 1;
  }
  return d;
}

// --- Réservations -----------------------------------------------------------------

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function breakdownOf(g) {
  if (!g || typeof g !== 'object') return null;
  const a = num(g.adults);
  const c = num(g.children);
  const i = num(g.infants);
  return a + c + i > 0 ? { adults: a, children: c, infants: i } : null;
}

/**
 * Voyageurs d'une réservation : `guest_breakdown` en priorité. Le champ
 * `people` est déprécié par Lodgify et ne compte que les adultes : il ne sert
 * qu'en dernier recours.
 */
export function guestBreakdown(raw) {
  for (const key of ['total_guest_breakdown', 'guest_breakdown']) {
    const found = breakdownOf(raw?.[key]);
    if (found) return found;
  }
  let adults = 0;
  let children = 0;
  let infants = 0;
  let legacy = 0;
  for (const room of raw?.rooms ?? []) {
    const found = breakdownOf(room?.guest_breakdown);
    if (found) {
      adults += found.adults;
      children += found.children;
      infants += found.infants;
    } else {
      legacy += num(room?.people);
    }
  }
  if (adults + children + infants) return { adults: adults + legacy, children, infants };
  if (legacy) return { adults: legacy, children: 0, infants: 0 };
  return { adults: num(raw?.people), children: 0, infants: 0 };
}

const day10 = (s) => (typeof s === 'string' ? s.slice(0, 10) : '');

/** Normalise une réservation Lodgify v2. Renvoie null si inexploitable. */
export function normalizeBooking(raw) {
  const id = raw?.id ?? raw?.Id;
  const arrival = day10(raw?.arrival ?? raw?.date_arrival);
  const departure = day10(raw?.departure ?? raw?.date_departure);
  if (id == null || !arrival || !departure) return null;
  return {
    id: String(id),
    propertyId: String(raw.property_id ?? raw.propertyId ?? ''),
    propertyName: raw.property_name ?? raw.propertyName ?? '',
    arrival,
    departure,
    status: String(raw.status ?? '').toLowerCase(),
    canceled: Boolean(raw.canceled_at),
    ...guestBreakdown(raw),
  };
}

// --- Kits ---------------------------------------------------------------------------

/**
 * Répartition dans les lits : [doubles, simples, canapé].
 * Adultes par deux dans les doubles ; enfants et adulte seul dans les simples ;
 * surplus vers les doubles libres puis le canapé. 1 ou 2 personnes : un double.
 */
export function bedAllocation(adults, children, bedsDouble, bedsSingle) {
  const people = adults + children;
  if (people === 0) return [0, 0, 0];
  if (people <= 2 && bedsDouble) return [1, 0, 0];
  let doubles = Math.min(bedsDouble, Math.floor(adults / 2));
  let rest = people - 2 * doubles;
  const singles = Math.min(bedsSingle, rest);
  rest -= singles;
  const extra = Math.min(bedsDouble - doubles, Math.ceil(rest / 2));
  doubles += extra;
  rest = Math.max(0, rest - 2 * extra);
  return [doubles, singles, rest > 0 ? 1 : 0];
}

export function computeKits(booking, rules) {
  if (!booking) return null;
  let { adults, children } = booking;
  let assumed = false;
  let doubles;
  let singles;
  let sofa;
  if (adults + children === 0) {
    assumed = true;
    adults = 2 * rules.bedsDouble + rules.bedsSingle;
    children = 0;
    [doubles, singles, sofa] = [rules.bedsDouble, rules.bedsSingle, 0];
  } else {
    [doubles, singles, sofa] = bedAllocation(adults, children, rules.bedsDouble, rules.bedsSingle);
  }
  const guests = adults + children;
  const kits = {
    guests,
    adults,
    children,
    infants: assumed ? 0 : booking.infants,
    assumed,
    double: doubles,
    single: singles,
    sofa,
    towelsLarge: guests,
    towelsSmall: guests,
    bathMats: rules.bathMats,
  };
  kits.lines = kitLines(kits);
  kits.summary = kitSummary(kits);
  return kits;
}

function kitLines(k) {
  const out = [];
  if (k.double) out.push(`${k.double} kit(s) lit double (parure + drap housse + taie de traversin)`);
  if (k.single) out.push(`${k.single} kit(s) lit simple (parure + drap housse)`);
  if (k.sofa) out.push('1 parure pour le canapé convertible');
  out.push(`${k.towelsLarge} grande(s) et ${k.towelsSmall} petite(s) serviette(s)`);
  if (k.bathMats) out.push(`${k.bathMats} tapis de bain`);
  return out;
}

function kitSummary(k) {
  const parts = [`${k.double} double`, `${k.single} simple`];
  if (k.sofa) parts.push('canapé');
  parts.push(`${k.towelsLarge}+${k.towelsSmall} serv.`);
  if (k.bathMats) parts.push(`${k.bathMats} tapis`);
  return parts.join(', ');
}

// --- Lots -----------------------------------------------------------------------------

export function fingerprint(run) {
  return [
    run.departure,
    run.pickup,
    run.dirty.summary,
    run.nextArrival ?? '-',
    run.clean ? run.clean.summary : '-',
  ].join('|');
}

/**
 * Un lot par départ de réservation active.
 * @param {object[]} bookings réservations normalisées
 */
export function buildRuns(bookings, rules, { includeTentative = false, propertyId = '' } = {}) {
  const statuses = includeTentative ? ['booked', 'tentative'] : ['booked'];
  const active = bookings.filter(
    (b) => statuses.includes(b.status) && !b.canceled && (!propertyId || b.propertyId === propertyId),
  );
  const byProperty = new Map();
  for (const b of active) {
    if (!byProperty.has(b.propertyId)) byProperty.set(b.propertyId, []);
    byProperty.get(b.propertyId).push(b);
  }
  for (const list of byProperty.values()) list.sort((x, y) => x.arrival.localeCompare(y.arrival));

  const runs = active.map((b) => {
    const next = byProperty.get(b.propertyId).find((o) => o.id !== b.id && o.arrival >= b.departure) ?? null;
    const dirty = computeKits(b, rules);
    const clean = computeKits(next, rules);
    const turnover = Boolean(next && next.arrival === b.departure);
    const pickup = nextLaundryDay(b.departure, rules);
    const warnings = [];
    if (dirty.assumed) warnings.push(`nombre de voyageurs inconnu pour la réservation ${b.id} (capacité maximale retenue)`);
    if (clean?.assumed) warnings.push(`nombre de voyageurs inconnu pour la réservation ${next.id} (capacité maximale retenue)`);
    if (turnover) warnings.push(`arrivée le jour même du départ (${b.departure}) : linge propre à prévoir en stock`);
    if (next && !turnover && pickup >= next.arrival) {
      warnings.push(`départ du ${b.departure} : ramassage possible seulement le jour de l'arrivée suivante ou après`);
    }
    const run = {
      uid: `linen-${b.propertyId}-${b.departure}-${b.id}`,
      propertyId: b.propertyId,
      propertyName: b.propertyName,
      bookingId: b.id,
      departure: b.departure,
      pickup,
      notifyBy: laundryDaysBefore(b.departure, rules.noticeDays, rules),
      dirty,
      nextBookingId: next?.id ?? null,
      nextArrival: next?.arrival ?? null,
      clean,
      turnover,
      warnings,
    };
    run.fingerprint = fingerprint(run);
    return run;
  });
  return runs.sort((x, y) => x.departure.localeCompare(y.departure));
}

/** Lots à notifier aujourd'hui : préavis atteint, départ pas encore passé. */
export function dueRuns(runs, today) {
  return runs.filter((r) => r.departure >= today && r.notifyBy <= today);
}

// --- Messages -------------------------------------------------------------------------------

/**
 * Textes prêts à envoyer.
 * @param {object} opts { greeting, signature, checkout, correction, propertyLabel }
 */
export function renderMessages(runs, opts = {}) {
  const greeting = opts.greeting || 'Bonjour,';
  const signature = opts.signature || '';
  const checkout = opts.checkout ? ` (départ des voyageurs à ${opts.checkout})` : '';
  const label = opts.propertyLabel || runs[0]?.propertyName || 'Gîte';
  const text = [];
  const html = [];
  const sms = [];
  for (const r of runs) {
    const head = `DÉPART le ${formatDay(r.departure)}${checkout} – ${r.dirty.guests} pers.`;
    const pickup = formatDay(r.pickup) + (r.pickup !== r.departure ? ' (départ hors jour ouvré)' : '');
    text.push(head, `Linge sale à récupérer : ${r.dirty.lines.join(' ; ')}.`, `Ramassage possible : ${pickup}.`);
    html.push(
      `<h3>${esc(head)}</h3>`,
      `<p><b>Linge sale :</b><br>${r.dirty.lines.map(esc).join('<br>')}</p>`,
      `<p><b>Ramassage possible :</b> ${esc(pickup)}</p>`,
    );
    if (r.clean) {
      const arrival = formatDay(r.nextArrival);
      text.push(`PROCHAINE ARRIVÉE le ${arrival} – ${r.clean.guests} pers. Linge propre à livrer avant : ${r.clean.lines.join(' ; ')}.`);
      html.push(
        `<p><b>Prochaine arrivée :</b> ${esc(arrival)} – ${r.clean.guests} pers.<br>`
          + `<b>Linge propre à livrer :</b><br>${r.clean.lines.map(esc).join('<br>')}</p>`,
      );
      sms.push(`Départ ${formatDay(r.departure)}, ramassage dès ${formatDay(r.pickup)}. Arrivée ${arrival} (${r.clean.guests} pers.) : ${r.clean.summary}.`);
    } else {
      text.push('Pas de prochaine arrivée connue à ce jour.');
      html.push('<p>Pas de prochaine arrivée connue à ce jour.</p>');
      sms.push(`Départ ${formatDay(r.departure)}, ramassage dès ${formatDay(r.pickup)}. Pas d'arrivée prévue.`);
    }
    text.push('');
  }
  const prefix = opts.correction ? 'CORRECTIF – ' : '';
  const replaces = opts.correction ? 'Ce message annule et remplace le précédent.\n\n' : '';
  return {
    subject: `${prefix}${label} – linge : départ du ${formatDay(runs[0].departure)}`,
    text: `${greeting}\n\n${replaces}${text.join('\n')}Merci et bonne journée,${signature ? `\n${signature}` : ''}`,
    html: `<p>${esc(greeting)}</p>${opts.correction ? '<p><b>Ce message annule et remplace le précédent.</b></p>' : ''}`
      + `${html.join('')}<p>Merci et bonne journée,${signature ? `<br>${esc(signature)}` : ''}</p>`,
    sms: `${opts.correction ? 'CORRECTIF ' : ''}${label} : ${sms.join(' ')} Détail par mail.`,
  };
}

/** Textes d'annulation pour des lots notifiés puis disparus. */
export function renderCancellation(snapshots, opts = {}) {
  const greeting = opts.greeting || 'Bonjour,';
  const signature = opts.signature || '';
  const label = opts.propertyLabel || snapshots[0]?.propertyName || 'Gîte';
  const lines = snapshots.map((s) => `Le départ du ${formatDay(s.departure)} est annulé : pas de ramassage ce jour-là.`);
  return {
    subject: `ANNULATION – ${label} – linge : départ du ${formatDay(snapshots[0].departure)}`,
    text: `${greeting}\n\n${lines.join('\n')}\n\nMerci,${signature ? `\n${signature}` : ''}`,
    html: `<p>${esc(greeting)}</p><p>${lines.map(esc).join('<br>')}</p><p>Merci,${signature ? `<br>${esc(signature)}` : ''}</p>`,
    sms: `ANNULATION ${label} : ${lines.join(' ')}`,
  };
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
