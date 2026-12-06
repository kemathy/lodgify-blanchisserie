// Worker Cloudflare : prévient les blanchisseries à chaque départ Lodgify,
// pour un ou plusieurs logements regroupés en lieux.
//
// - Cron toutes les heures : correctifs et annulations envoyés dans l'heure ;
//   nouveaux ramassages annoncés les jours ouvrés, dans la plage d'envoi
//   (9 h – 19 h par défaut). Signal healthchecks.io à chaque passage.
// - Interface web (protégée par Cloudflare Access) : état, stock, logements,
//   lieux, articles, journal. La configuration vit dans Workers KV.

import { verifyAccess } from './auth.js';
import { calendarResponse, clearCalendarCache } from './calendar.js';
import { loadConfig, siteProperties } from './config.js';
import { addDays, formatDay, hourIn, isLaundryDay, normalizeBooking, todayIn } from './linen.js';
import { duePickups, planSite, renderPickupCancellation, renderPickups } from './planning.js';
import { handleUi } from './ui.js';

const LODGIFY = 'https://api.lodgify.com';
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
export const PICKUP_PREFIX = 'pickup:';
const RETENTION_DAYS = 30;
export const LOG_PREFIX = 'log:';
const LOG_TTL = 90 * 86400;
export const LAST_RUN_KEY = 'meta:lastRun';
const LAST_ALERTS_KEY = 'meta:lastAlerts';

// --- Lodgify ---------------------------------------------------------------------

const RETRIES = 4;
const LODGIFY_CACHE_KEY = 'cache:lodgify';
const LODGIFY_CACHE_FRESH_MS = 5 * 60 * 1000; // l'interface réutilise les données de moins de 5 min
const LODGIFY_CACHE_TTL = 24 * 3600; // secours si Lodgify refuse (429) : données de moins de 24 h

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Appel Lodgify, avec nouvelles tentatives espacées si Lodgify limite le débit (429) ou flanche (5xx). */
async function lodgifyGet(env, url, label) {
  const base = Number(env.LODGIFY_RETRY_MS ?? 1000);
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(url, {
      headers: { 'X-ApiKey': env.LODGIFY_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    if (res.ok) return res.json();
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= RETRIES) throw new Error(`Lodgify ${label} : HTTP ${res.status}`);
    const after = Number(res.headers.get('retry-after'));
    await sleep(Number.isFinite(after) && after > 0 ? Math.min(after, 20) * 1000 : base * 2 ** (attempt - 1));
  }
}

async function lodgifyList(env, path, params = {}) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = new URL(path, LODGIFY);
    for (const [k, v] of Object.entries({ page, size: PAGE_SIZE, ...params })) url.searchParams.set(k, String(v));
    const data = await lodgifyGet(env, url, `${path} ${params.stayFilter ?? ''}`.trim());
    const batch = Array.isArray(data) ? data : (data.items ?? data.Items ?? []);
    items.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return items;
}

export async function fetchProperties(env) {
  const list = await lodgifyList(env, '/v2/properties');
  return list
    .map((p) => ({ id: String(p.id ?? p.Id ?? ''), name: String(p.name ?? p.Name ?? '') }))
    .filter((p) => p.id);
}

/**
 * Séjours en cours + à venir + départs des derniers jours (linge sale peut-être
 * pas encore ramassé). Le filtre « Current » de Lodgify peut exclure une
 * réservation qui part aujourd'hui : on interroge donc les départs par date.
 * Appels l'un après l'autre : Lodgify refuse les rafales (429).
 */
export async function fetchBookings(env, today, daysBack = 3) {
  const common = { includeCount: true, includeTransactions: false, includeExternal: true, includeQuoteDetails: false, trash: false };
  const filters = [
    { stayFilter: 'Current' },
    { stayFilter: 'Upcoming' },
    ...Array.from({ length: daysBack + 1 }, (_, i) => ({ stayFilter: 'DepartureDate', stayFilterDate: addDays(today, -i) })),
  ];
  const byId = new Map();
  for (const f of filters) {
    for (const raw of await lodgifyList(env, '/v2/reservations/bookings', { ...common, ...f })) {
      const b = normalizeBooking(raw);
      if (b) byId.set(b.id, b);
    }
  }
  return [...byId.values()];
}

/** Liste des logements pour l'interface : depuis le cache s'il existe, sinon Lodgify. */
export async function cachedProperties(env) {
  const cached = await env.STATE.get(LODGIFY_CACHE_KEY, 'json').catch(() => null);
  if (cached && Date.now() - new Date(cached.fetchedAt) < LODGIFY_CACHE_FRESH_MS) return cached.properties;
  try {
    return await fetchProperties(env);
  } catch (err) {
    if (cached) return cached.properties;
    throw err;
  }
}

/** Message lisible pour une erreur Lodgify. */
export function lodgifyErrorText(message) {
  return /HTTP 429/.test(message)
    ? `Lodgify limite le nombre d'appels et refuse pour l'instant (HTTP 429). Réessaie dans une minute. (${message})`
    : `Lodgify ne répond pas : ${message}`;
}

/**
 * Logements et réservations Lodgify, mis en cache dans KV.
 * - fresh : toujours interroger Lodgify (passages planifiés et manuels) ;
 * - sinon (interface, calendrier) : cache de moins de 5 min, et en cas de refus
 *   de Lodgify, dernières données connues (moins de 24 h), signalées comme anciennes.
 */
export async function fetchLodgify(env, today, daysBack, { fresh = false, now = new Date() } = {}) {
  const cached = await env.STATE.get(LODGIFY_CACHE_KEY, 'json').catch(() => null);
  const usable = cached && cached.today === today && cached.daysBack >= daysBack;
  if (!fresh && usable && now - new Date(cached.fetchedAt) < LODGIFY_CACHE_FRESH_MS) return { ...cached, stale: false };
  try {
    const properties = await fetchProperties(env);
    const bookings = await fetchBookings(env, today, daysBack);
    const data = { today, daysBack, fetchedAt: now.toISOString(), properties, bookings };
    await env.STATE.put(LODGIFY_CACHE_KEY, JSON.stringify(data), { expirationTtl: LODGIFY_CACHE_TTL }).catch(() => {});
    return { ...data, stale: false };
  } catch (err) {
    if (!fresh && usable) return { ...cached, stale: true, error: err.message };
    throw err;
  }
}

// --- Envois (Brevo) -----------------------------------------------------------------

async function brevo(env, path, body) {
  const res = await fetch(`https://api.brevo.com/v3${path}`, {
    method: 'POST',
    headers: { 'api-key': env.BREVO_API_KEY, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Brevo ${path} : HTTP ${res.status} ${await res.text()}`);
}

async function logSent(env, entry) {
  const at = new Date().toISOString();
  await env.STATE.put(`${LOG_PREFIX}${at}:${Math.random().toString(36).slice(2, 8)}`, JSON.stringify({ at, ...entry }), {
    expirationTtl: LOG_TTL,
  });
}

export async function loadLog(env, limit = 30) {
  const page = await env.STATE.list({ prefix: LOG_PREFIX });
  const names = page.keys.map((k) => k.name).sort().reverse().slice(0, limit);
  return (await Promise.all(names.map((n) => env.STATE.get(n, 'json')))).filter(Boolean);
}

async function sendMail(env, general, { to, cc = [] }, msg, meta) {
  if (!to.length) return;
  if (!general.mailFrom) throw new Error('Adresse d\'expédition non configurée (Réglages généraux)');
  await brevo(env, '/smtp/email', {
    sender: { email: general.mailFrom, name: general.mailFromName || 'Blanchisserie' },
    to: to.map((email) => ({ email })),
    ...(cc.length ? { cc: cc.map((email) => ({ email })) } : {}),
    replyTo: { email: general.mailFrom },
    subject: msg.subject,
    htmlContent: msg.html,
    textContent: msg.text,
  });
  await logSent(env, { ...meta, to: [...to, ...cc], subject: msg.subject, text: msg.text }).catch(() => {});
}

async function notifyLaundry(env, general, site, msg, kind) {
  await sendMail(env, general, { to: site.laundry.to, cc: site.laundry.cc }, msg, { kind, siteId: site.id, siteName: site.name });
  if (site.laundry.smsTo && site.laundry.smsSender) {
    await brevo(env, '/transactionalSMS/sms', {
      sender: site.laundry.smsSender,
      recipient: site.laundry.smsTo,
      content: msg.sms,
      type: 'transactional',
    });
  }
}

// --- Registre des ramassages annoncés (KV) -------------------------------------------

export async function loadRegistry(env) {
  const entries = new Map();
  let cursor;
  do {
    const page = await env.STATE.list({ prefix: PICKUP_PREFIX, cursor });
    for (const key of page.keys) {
      const value = await env.STATE.get(key.name, 'json');
      if (value) entries.set(key.name.slice(PICKUP_PREFIX.length), value);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return entries;
}

export const regKey = (siteId, date) => `${siteId}:${date}`;

async function remember(env, siteId, pickup, nowIso, previous) {
  const expires = new Date(`${pickup.date}T00:00:00Z`).getTime() / 1000 + RETENTION_DAYS * 86400;
  await env.STATE.put(
    PICKUP_PREFIX + regKey(siteId, pickup.date),
    JSON.stringify({
      siteId,
      date: pickup.date,
      departures: pickup.departures.map((s) => s.id),
      items: pickup.items,
      returnBy: pickup.returnBy,
      fingerprint: pickup.fingerprint,
      notifiedAt: previous?.notifiedAt ?? nowIso,
      updatedAt: nowIso,
    }),
    { expiration: Math.max(Math.floor(expires), Math.floor(Date.now() / 1000) + 3600) },
  );
}

export async function forgetPickups(env, keys) {
  for (const k of keys) await env.STATE.delete(PICKUP_PREFIX + k);
}

// --- Calcul de l'état ------------------------------------------------------------------

/** Tout ce qu'il faut pour planifier (et pour la page d'état). */
export async function loadState(env, now = new Date(), { fresh = false } = {}) {
  const config = await loadConfig(env);
  const tz = env.TZ || 'Europe/Paris';
  const today = todayIn(tz, now);
  const hour = hourIn(tz, now);
  const daysBack = Math.max(3, ...config.sites.map((s) => s.dirtyMaxDays));
  const [lodgify, registry] = await Promise.all([
    fetchLodgify(env, today, daysBack, { fresh, now }),
    loadRegistry(env),
  ]);
  const { properties: lodgifyProperties, bookings } = lodgify;
  const names = new Map(lodgifyProperties.map((p) => [p.id, p.name]));
  const plans = config.sites.map((site) => {
    const properties = siteProperties(config, site.id).map((p) => ({ ...p, name: names.get(p.id) || p.name || `Logement ${p.id}` }));
    const announced = [...registry.values()].filter((e) => e.siteId === site.id);
    const plan = planSite(bookings, {
      site,
      properties,
      items: config.items,
      today,
      announced,
      includeTentative: config.general.includeTentative,
      calc: config.calc,
    });
    return { ...plan, properties, multi: properties.length > 1 };
  });
  return { config, tz, today, hour, now, lodgifyProperties, bookings, registry, plans,
    lodgifyAt: lodgify.fetchedAt, lodgifyStale: lodgify.stale ? lodgify.error : null };
}

// --- Traitement --------------------------------------------------------------------------

/**
 * @param opts
 *   - force : annoncer même hors de la plage horaire d'envoi (bouton « Lancer maintenant »)
 *   - dryRun : calcule sans rien envoyer ni enregistrer
 */
export async function runPipeline(env, { now = new Date(), force = false, dryRun = false } = {}) {
  const state = await loadState(env, now, { fresh: !dryRun });
  const { config, today, hour, registry, plans } = state;
  const { general } = config;
  const nowIso = now.toISOString();
  const report = { today, sites: [], warnings: [] };

  for (const plan of plans) {
    const { site, pickups, shortages, rules, multi } = plan;
    const msgOpts = { site, items: config.items, multi };
    const corrections = [];
    const silent = [];
    const cancellations = [];
    for (const p of pickups.filter((x) => x.announced)) {
      const before = registry.get(regKey(site.id, p.date));
      if (!p.departures.length) cancellations.push(p.date);
      else if (p.fingerprint !== before.fingerprint) {
        const itemsChanged = JSON.stringify(p.items) !== JSON.stringify(before.items);
        const earlier = p.returnBy && (!before.returnBy || p.returnBy < before.returnBy);
        (itemsChanged || earlier ? corrections : silent).push(p);
      }
    }
    const inHours = hour >= general.sendFrom && hour < general.sendUntil;
    const canAnnounce = isLaundryDay(today, rules) && (inHours || force);
    const pending = canAnnounce ? duePickups(pickups, today).filter((p) => !p.announced) : [];

    const warnings = [...new Set([...pickups.flatMap((p) => p.warnings), ...shortages])];
    const noRecipient = !site.laundry.to.length && Boolean(pending.length || corrections.length || cancellations.length);
    if (noRecipient) warnings.push('aucune adresse de blanchisserie, rien n\'a été envoyé');
    report.sites.push({
      site: site.id,
      announced: noRecipient ? [] : pending.map((p) => p.date),
      corrected: noRecipient ? [] : corrections.map((p) => p.date),
      cancelled: noRecipient ? [] : cancellations,
    });
    report.warnings.push(...warnings.map((w) => `${site.name} : ${w}`));
    if (dryRun || noRecipient) continue;

    if (pending.length) {
      await notifyLaundry(env, general, site, renderPickups(pending, msgOpts), 'annonce');
      for (const p of pending) await remember(env, site.id, p, nowIso);
    }
    if (corrections.length) {
      await notifyLaundry(env, general, site, renderPickups(corrections, { ...msgOpts, correction: true }), 'correctif');
      for (const p of corrections) await remember(env, site.id, p, nowIso, registry.get(regKey(site.id, p.date)));
    }
    for (const p of silent) await remember(env, site.id, p, nowIso, registry.get(regKey(site.id, p.date)));
    if (cancellations.length) {
      await notifyLaundry(env, general, site, renderPickupCancellation(cancellations, msgOpts), 'annulation');
      await forgetPickups(env, cancellations.map((d) => regKey(site.id, d)));
    }
  }

  if (!dryRun && report.sites.some((x) => x.announced.length || x.corrected.length || x.cancelled.length)) {
    await clearCalendarCache(env).catch(() => {});
  }

  // Alertes : un mail seulement quand la liste change (le cron tourne toutes les heures)
  if (!dryRun && general.alertTo.length) {
    const signature = JSON.stringify([...report.warnings].sort());
    const last = await env.STATE.get(LAST_ALERTS_KEY);
    if (report.warnings.length && signature !== last) {
      await sendMail(env, general, { to: general.alertTo }, {
        subject: `⚠️ Blanchisserie : point à vérifier (${formatDay(today)})`,
        text: `À vérifier :\n- ${report.warnings.join('\n- ')}`,
        html: `<p>À vérifier :</p><ul>${report.warnings.map((w) => `<li>${w.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</li>`).join('')}</ul>`,
      }, { kind: 'alerte' });
    }
    if (signature !== last) await env.STATE.put(LAST_ALERTS_KEY, signature);
  }
  return report;
}

export function summarize(report) {
  const sum = (k) => report.sites.reduce((n, s) => n + s[k].length, 0);
  return `ramassages annoncés ${sum('announced')}, correctifs ${sum('corrected')}, annulations ${sum('cancelled')}`;
}

/** Exécute le traitement et mémorise le résultat du passage. */
export async function tracked(env, mode, now = new Date(), opts = {}) {
  try {
    const report = await runPipeline(env, { now, ...opts });
    await env.STATE.put(LAST_RUN_KEY, JSON.stringify({ at: now.toISOString(), mode, ok: true, summary: summarize(report) }));
    return report;
  } catch (err) {
    await env.STATE.put(LAST_RUN_KEY, JSON.stringify({ at: now.toISOString(), mode, ok: false, error: String(err?.message || err) }))
      .catch(() => {});
    throw err;
  }
}

// --- Healthchecks.io ---------------------------------------------------------------------

async function ping(env, suffix = '', body = '') {
  if (!env.HC_PING_URL) return;
  try {
    await fetch(`${env.HC_PING_URL}${suffix}`, { method: 'POST', body, signal: AbortSignal.timeout(10000) });
  } catch (err) {
    console.error('healthchecks injoignable', err);
  }
}

export async function runScheduled(env, now = new Date()) {
  await ping(env, '/start');
  try {
    const report = await tracked(env, 'cron', now);
    await ping(env, '', summarize(report));
    return report;
  } catch (err) {
    await ping(env, '/fail', String(err?.stack || err));
    throw err;
  }
}

// --- HTTP --------------------------------------------------------------------------------

async function handleFetch(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/health') return new Response('ok');

  // Calendrier par abonnement : hors Cloudflare Access (application « Bypass » sur
  // ce chemin), protégé par un jeton propre à chaque abonné.
  const cal = url.pathname.match(/^\/calendrier\/([A-Za-z0-9_-]+)\.ics$/);
  if (request.method === 'GET' && cal) {
    try {
      return await calendarResponse(env, cal[1], loadState);
    } catch (err) {
      console.error(err);
      return new Response('Calendrier momentanément indisponible', { status: 503 });
    }
  }

  const auth = await verifyAccess(request, env);
  if (!auth.email) {
    const msg = auth.error === 'config'
      ? 'Cloudflare Access n\'est pas configuré : déclarer ACCESS_TEAM_DOMAIN et ACCESS_AUD (voir le README).'
      : 'Accès refusé : connexion Cloudflare Access requise.';
    return new Response(msg, { status: auth.status ?? 401, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
  // Protection CSRF : les formulaires doivent venir de la même origine
  if (request.method === 'POST') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return new Response('Origine refusée', { status: 403 });
  }
  try {
    return await handleUi(request, env, ctx, { user: auth.email, url });
  } catch (err) {
    console.error(err);
    return new Response(`Erreur : ${err?.message || err}`, { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
}

export default {
  fetch: handleFetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduled(env, new Date(event.scheduledTime)));
  },
};
