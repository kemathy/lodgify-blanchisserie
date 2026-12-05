// Worker Cloudflare : prévient la blanchisserie à chaque départ Lodgify.
//
// - Cron quotidien (9 h, heure de Paris) : envoie les lots dont le préavis est
//   atteint et qui n'ont pas encore été annoncés, puis envoie un signal à
//   healthchecks.io (filet de sécurité).
// - Webhook Lodgify : relance le même traitement à chaque changement de
//   réservation (correctifs et annulations envoyés tout de suite, réservations
//   de dernière minute annoncées dans la journée).
// - Le registre des lots annoncés est gardé dans Workers KV.

import { addDays, formatDay, hourIn, isLaundryDay, normalizeBooking, rulesFromEnv, todayIn } from './linen.js';
import {
  duePickups,
  itemLines,
  planPickups,
  planningFromEnv,
  renderPickupCancellation,
  renderPickups,
} from './planning.js';
import { renderDashboard } from './dashboard.js';

const LODGIFY = 'https://api.lodgify.com';
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const KEY_PREFIX = 'pickup:';
const RETENTION_DAYS = 30;
const LOG_PREFIX = 'log:';
const LOG_TTL = 90 * 86400;
const LAST_RUN_KEY = 'meta:lastRun';

// --- Configuration ---------------------------------------------------------------

export function config(env) {
  const list = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    tz: env.TZ || 'Europe/Paris',
    runHour: Number.parseInt(env.RUN_HOUR ?? '9', 10),
    webhookHours: [Number.parseInt(env.WEBHOOK_SEND_FROM ?? '9', 10), Number.parseInt(env.WEBHOOK_SEND_UNTIL ?? '19', 10)],
    rules: rulesFromEnv(env),
    plan: planningFromEnv(env),
    includeTentative: String(env.INCLUDE_TENTATIVE ?? 'false') === 'true',
    propertyId: String(env.PROPERTY_ID ?? ''),
    propertyLabel: env.PROPERTY_LABEL || '',
    greeting: env.GREETING || 'Bonjour,',
    signature: env.SIGNATURE || '',
    mailFrom: env.MAIL_FROM,
    mailFromName: env.MAIL_FROM_NAME || env.PROPERTY_LABEL || 'Gîte',
    mailTo: list(env.MAIL_TO),
    mailCc: list(env.MAIL_CC),
    alertTo: list(env.ALERT_TO),
    smsTo: env.SMS_TO || '',
    smsSender: env.SMS_SENDER || '',
  };
}

// --- Lodgify ---------------------------------------------------------------------

async function lodgifyBookings(env, params) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const url = new URL('/v2/reservations/bookings', LODGIFY);
    const query = {
      page,
      size: PAGE_SIZE,
      includeCount: true,
      includeTransactions: false,
      includeExternal: true,
      includeQuoteDetails: false,
      trash: false,
      ...params,
    };
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const res = await fetch(url, {
      headers: { 'X-ApiKey': env.LODGIFY_API_KEY, Accept: 'application/json' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`Lodgify ${params.stayFilter} : HTTP ${res.status}`);
    const data = await res.json();
    const batch = Array.isArray(data) ? data : (data.items ?? data.Items ?? []);
    items.push(...batch);
    if (batch.length < PAGE_SIZE) break;
  }
  return items;
}

/**
 * Séjours en cours + à venir + départs des derniers jours (linge sale peut-être
 * pas encore ramassé). Le filtre « Current » de Lodgify peut exclure une
 * réservation qui part aujourd'hui : on interroge donc explicitement les
 * départs par date.
 */
export async function fetchBookings(env, today, daysBack = 3) {
  const recent = Array.from({ length: daysBack + 1 }, (_, i) => addDays(today, -i));
  const lists = await Promise.all([
    lodgifyBookings(env, { stayFilter: 'Current' }),
    lodgifyBookings(env, { stayFilter: 'Upcoming' }),
    ...recent.map((day) => lodgifyBookings(env, { stayFilter: 'DepartureDate', stayFilterDate: day })),
  ]);
  const byId = new Map();
  for (const raw of lists.flat()) {
    const b = normalizeBooking(raw);
    if (b) byId.set(b.id, b);
  }
  return [...byId.values()];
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

async function logSent(env, kind, to, msg) {
  const at = new Date().toISOString();
  await env.STATE.put(
    `${LOG_PREFIX}${at}:${Math.random().toString(36).slice(2, 8)}`,
    JSON.stringify({ at, kind, to, subject: msg.subject, text: msg.text }),
    { expirationTtl: LOG_TTL },
  );
}

async function loadLog(env, limit = 20) {
  const page = await env.STATE.list({ prefix: LOG_PREFIX });
  const names = page.keys.map((k) => k.name).sort().reverse().slice(0, limit);
  const entries = await Promise.all(names.map((n) => env.STATE.get(n, 'json')));
  return entries.filter(Boolean);
}

async function sendMail(env, cfg, to, msg, { cc = [], kind = 'message' } = {}) {
  if (!to.length) return;
  await logSent(env, kind, [...to, ...cc], msg).catch((err) => console.error('journal', err));
  await brevo(env, '/smtp/email', {
    sender: { email: cfg.mailFrom, name: cfg.mailFromName },
    to: to.map((email) => ({ email })),
    ...(cc.length ? { cc: cc.map((email) => ({ email })) } : {}),
    replyTo: { email: cfg.mailFrom },
    subject: msg.subject,
    htmlContent: msg.html,
    textContent: msg.text,
  });
}

async function sendSms(env, cfg, content) {
  if (!cfg.smsTo || !cfg.smsSender) return;
  await brevo(env, '/transactionalSMS/sms', {
    sender: cfg.smsSender,
    recipient: cfg.smsTo,
    content,
    type: 'transactional',
  });
}

async function notifyLaundry(env, cfg, msg, kind) {
  await sendMail(env, cfg, cfg.mailTo, msg, { cc: cfg.mailCc, kind });
  await sendSms(env, cfg, msg.sms);
}

// --- Registre (KV) ------------------------------------------------------------------

async function loadRegistry(env) {
  const entries = new Map();
  let cursor;
  do {
    const page = await env.STATE.list({ prefix: KEY_PREFIX, cursor });
    for (const key of page.keys) {
      const value = await env.STATE.get(key.name, 'json');
      if (value) entries.set(key.name.slice(KEY_PREFIX.length), value);
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return entries;
}

async function remember(env, pickup, nowIso, previous) {
  const expires = new Date(`${pickup.date}T00:00:00Z`).getTime() / 1000 + RETENTION_DAYS * 86400;
  await env.STATE.put(
    KEY_PREFIX + pickup.date,
    JSON.stringify({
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

// --- Traitement principal --------------------------------------------------------------

/**
 * @param {object} opts
 *   - mode : 'cron' | 'webhook' | 'manual'
 *   - dryRun : calcule sans rien envoyer ni enregistrer
 *   - now : Date (tests)
 */
export async function computePlan(env, now = new Date()) {
  const cfg = config(env);
  const today = todayIn(cfg.tz, now);
  const hour = hourIn(cfg.tz, now);
  let bookings = await fetchBookings(env, today, cfg.plan.dirtyMaxDays);
  if (cfg.propertyId) bookings = bookings.filter((b) => b.propertyId === cfg.propertyId);
  const registry = await loadRegistry(env);
  const announced = [...registry.values()];
  const { pickups, shortages, stockNow } = planPickups(bookings, {
    rules: cfg.rules,
    plan: cfg.plan,
    today,
    announced,
    includeTentative: cfg.includeTentative,
  });
  const msgOpts = { greeting: cfg.greeting, signature: cfg.signature, propertyLabel: cfg.propertyLabel };
  return { cfg, today, hour, now, pickups, shortages, stockNow, registry, msgOpts };
}

export async function runPipeline(env, { mode = 'cron', dryRun = false, now = new Date() } = {}) {
  const { cfg, today, hour, pickups, shortages, registry, msgOpts } = await computePlan(env, now);

  // 1. Ramassages déjà annoncés : correctif, annulation ou mise à jour silencieuse
  const corrections = [];
  const cancellations = [];
  const silent = [];
  for (const p of pickups.filter((x) => x.announced)) {
    const before = registry.get(p.date);
    if (!p.departures.length) {
      cancellations.push(p.date);
    } else if (p.fingerprint !== before.fingerprint) {
      const itemsChanged = JSON.stringify(p.items) !== JSON.stringify(before.items);
      const earlier = p.returnBy && (!before.returnBy || p.returnBy < before.returnBy);
      (itemsChanged || earlier ? corrections : silent).push(p);
    }
  }

  // 2. Nouveaux ramassages à annoncer
  let canAnnounce = isLaundryDay(today, cfg.rules);
  if (mode === 'webhook') canAnnounce = canAnnounce && hour >= cfg.webhookHours[0] && hour < cfg.webhookHours[1];
  const pending = canAnnounce ? duePickups(pickups, today).filter((p) => !p.announced) : [];

  const warnings = [...new Set([...pending, ...corrections].flatMap((p) => p.warnings))];
  const report = {
    mode,
    today,
    announced: pending.map((p) => p.date),
    corrected: corrections.map((p) => p.date),
    cancelled: cancellations,
    warnings,
    shortages,
    pickups: pickups.map((p) => ({
      date: p.date,
      announceOn: p.notifyBy,
      announced: p.announced,
      departures: p.departures.map((s) => `${s.departure} (${s.kits.guests} pers., résa ${s.id})`),
      items: itemLines(p.items ?? {}),
      returnBy: p.returnBy,
      warnings: p.warnings,
    })),
  };
  if (pending.length) report.message = renderPickups(pending, msgOpts);
  if (dryRun) return report;

  const nowIso = now.toISOString();
  if (pending.length) {
    await notifyLaundry(env, cfg, report.message, 'annonce');
    for (const p of pending) await remember(env, p, nowIso);
  }
  if (corrections.length) {
    await notifyLaundry(env, cfg, renderPickups(corrections, { ...msgOpts, correction: true }), 'correctif');
    for (const p of corrections) await remember(env, p, nowIso, registry.get(p.date));
  }
  for (const p of silent) await remember(env, p, nowIso, registry.get(p.date));
  if (cancellations.length) {
    await notifyLaundry(env, cfg, renderPickupCancellation(cancellations, msgOpts), 'annulation');
    for (const d of cancellations) await env.STATE.delete(KEY_PREFIX + d);
  }

  const alerts = [...warnings, ...shortages];
  if (alerts.length && cfg.alertTo.length && (pending.length || corrections.length || mode === 'cron')) {
    await sendMail(env, cfg, cfg.alertTo, {
      subject: `⚠️ Blanchisserie : point à vérifier (${formatDay(today)})`,
      text: `À vérifier :\n- ${alerts.join('\n- ')}`,
      html: `<p>À vérifier :</p><ul>${alerts.map((w) => `<li>${w}</li>`).join('')}</ul>`,
    }, { kind: 'alerte' });
  }
  return report;
}

// --- Healthchecks.io -------------------------------------------------------------------

async function ping(env, suffix = '', body = '') {
  if (!env.HC_PING_URL) return;
  try {
    await fetch(`${env.HC_PING_URL}${suffix}`, { method: 'POST', body, signal: AbortSignal.timeout(10000) });
  } catch (err) {
    console.error('healthchecks injoignable', err);
  }
}

function summarize(report) {
  return `ramassages annoncés ${report.announced.length}, correctifs ${report.corrected.length}, annulations ${report.cancelled.length}`;
}

/** Exécute le traitement et mémorise le résultat du passage (page d'état). */
async function tracked(env, mode, now) {
  try {
    const report = await runPipeline(env, { mode, now });
    await env.STATE.put(LAST_RUN_KEY, JSON.stringify({ at: now.toISOString(), mode, ok: true, summary: summarize(report) }));
    return report;
  } catch (err) {
    await env.STATE.put(LAST_RUN_KEY, JSON.stringify({ at: now.toISOString(), mode, ok: false, error: String(err?.message || err) }))
      .catch(() => {});
    throw err;
  }
}

async function scheduled(env, now = new Date()) {
  const cfg = config(env);
  if (hourIn(cfg.tz, now) !== cfg.runHour) return null; // l'autre cron (heure d'été / d'hiver)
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

// --- HTTP ---------------------------------------------------------------------------------

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function authorized(url, secret) {
  return Boolean(secret) && url.searchParams.get('token') === secret;
}

async function handleFetch(request, env) {
  const url = new URL(request.url);
  try {
    switch (`${request.method} ${url.pathname}`) {
      case 'GET /':
      case 'GET /health':
        return new Response('ok');

      // Page d'état lisible (navigateur)
      case 'GET /dashboard': {
        if (!authorized(url, env.ADMIN_TOKEN)) return new Response('Jeton manquant ou invalide', { status: 401 });
        const [plan, lastRun, log] = await Promise.all([
          computePlan(env, new Date()),
          env.STATE.get(LAST_RUN_KEY, 'json'),
          loadLog(env),
        ]);
        return new Response(renderDashboard({ ...plan, lastRun, log }), {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'referrer-policy': 'no-referrer',
            'x-robots-tag': 'noindex',
          },
        });
      }

      // Aperçu sans envoi : ce qui partirait maintenant
      case 'GET /preview':
        if (!authorized(url, env.ADMIN_TOKEN)) return json({ error: 'token' }, 401);
        return json(await runPipeline(env, { mode: 'manual', dryRun: true }));

      // Exécution manuelle (envoie réellement)
      case 'POST /run':
        if (!authorized(url, env.ADMIN_TOKEN)) return json({ error: 'token' }, 401);
        return json(await tracked(env, 'manual', new Date()));

      // Oublie un ramassage annoncé (après un test) : ?date=AAAA-MM-JJ ou ?all=1
      case 'POST /forget': {
        if (!authorized(url, env.ADMIN_TOKEN)) return json({ error: 'token' }, 401);
        const uids = url.searchParams.get('all') === '1'
          ? [...(await loadRegistry(env)).keys()]
          : url.searchParams.getAll('date');
        for (const d of uids) await env.STATE.delete(KEY_PREFIX + d);
        return json({ forgotten: uids });
      }

      // Webhook Lodgify : le contenu importe peu, on relit l'API
      case 'POST /webhook':
        if (!authorized(url, env.WEBHOOK_TOKEN)) return json({ error: 'token' }, 401);
        return json(await tracked(env, 'webhook', new Date()));

      default:
        return json({ error: 'not found' }, 404);
    }
  } catch (err) {
    console.error(err);
    return json({ error: String(err?.message || err) }, 500);
  }
}

export default {
  fetch: handleFetch,
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduled(env, new Date(event.scheduledTime)));
  },
};

export { scheduled as runScheduled };
