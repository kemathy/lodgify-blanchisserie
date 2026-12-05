// Worker Cloudflare : prévient la blanchisserie à chaque départ Lodgify.
//
// - Cron quotidien (9 h, heure de Paris) : envoie les lots dont le préavis est
//   atteint et qui n'ont pas encore été annoncés, puis envoie un signal à
//   healthchecks.io (filet de sécurité).
// - Webhook Lodgify : relance le même traitement à chaque changement de
//   réservation (correctifs et annulations envoyés tout de suite, réservations
//   de dernière minute annoncées dans la journée).
// - Le registre des lots annoncés est gardé dans Workers KV.

import {
  buildRuns,
  dueRuns,
  hourIn,
  isLaundryDay,
  normalizeBooking,
  renderCancellation,
  renderMessages,
  rulesFromEnv,
  todayIn,
} from './linen.js';

const LODGIFY = 'https://api.lodgify.com';
const PAGE_SIZE = 50;
const MAX_PAGES = 10;
const KEY_PREFIX = 'sent:';
const RETENTION_DAYS = 14;

// --- Configuration ---------------------------------------------------------------

export function config(env) {
  const list = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return {
    tz: env.TZ || 'Europe/Paris',
    runHour: Number.parseInt(env.RUN_HOUR ?? '9', 10),
    webhookHours: [Number.parseInt(env.WEBHOOK_SEND_FROM ?? '9', 10), Number.parseInt(env.WEBHOOK_SEND_UNTIL ?? '19', 10)],
    rules: rulesFromEnv(env),
    includeTentative: String(env.INCLUDE_TENTATIVE ?? 'false') === 'true',
    propertyId: String(env.PROPERTY_ID ?? ''),
    propertyLabel: env.PROPERTY_LABEL || '',
    greeting: env.GREETING || 'Bonjour,',
    signature: env.SIGNATURE || '',
    checkout: env.CHECKOUT_TIME || '',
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
 * Séjours en cours + à venir + départs du jour. Le filtre « Current » de
 * Lodgify peut exclure une réservation qui part aujourd'hui : on interroge donc
 * aussi explicitement les départs du jour.
 */
export async function fetchBookings(env, today) {
  const lists = await Promise.all([
    lodgifyBookings(env, { stayFilter: 'Current' }),
    lodgifyBookings(env, { stayFilter: 'Upcoming' }),
    lodgifyBookings(env, { stayFilter: 'DepartureDate', stayFilterDate: today }),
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

async function sendMail(env, cfg, to, msg, { cc = [] } = {}) {
  if (!to.length) return;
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

async function notifyLaundry(env, cfg, msg) {
  await sendMail(env, cfg, cfg.mailTo, msg, { cc: cfg.mailCc });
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

async function remember(env, run, nowIso) {
  const expires = new Date(`${run.departure}T00:00:00Z`).getTime() / 1000 + RETENTION_DAYS * 86400;
  await env.STATE.put(
    KEY_PREFIX + run.uid,
    JSON.stringify({
      notifiedAt: nowIso,
      fingerprint: run.fingerprint,
      departure: run.departure,
      propertyId: run.propertyId,
      propertyName: run.propertyName,
      bookingId: run.bookingId,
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
export async function runPipeline(env, { mode = 'cron', dryRun = false, now = new Date() } = {}) {
  const cfg = config(env);
  const today = todayIn(cfg.tz, now);
  const hour = hourIn(cfg.tz, now);
  const bookings = await fetchBookings(env, today);
  const runs = buildRuns(bookings, cfg.rules, { includeTentative: cfg.includeTentative, propertyId: cfg.propertyId });
  const registry = await loadRegistry(env);
  const current = new Map(runs.map((r) => [r.uid, r]));
  const msgOpts = { greeting: cfg.greeting, signature: cfg.signature, checkout: cfg.checkout, propertyLabel: cfg.propertyLabel };

  // 1. Lots déjà annoncés qui ont changé ou disparu
  const corrections = [];
  const cancellations = [];
  for (const [uid, entry] of registry) {
    const run = current.get(uid);
    if (run) {
      if (run.fingerprint !== entry.fingerprint) corrections.push(run);
    } else if (entry.departure >= today) {
      cancellations.push({ uid, ...entry });
    }
  }

  // 2. Nouveaux lots à annoncer
  let canAnnounce = isLaundryDay(today, cfg.rules);
  if (mode === 'webhook') canAnnounce = canAnnounce && hour >= cfg.webhookHours[0] && hour < cfg.webhookHours[1];
  const pending = canAnnounce ? dueRuns(runs, today).filter((r) => !registry.has(r.uid)) : [];

  const report = {
    mode,
    today,
    announced: pending.map((r) => r.uid),
    corrected: corrections.map((r) => r.uid),
    cancelled: cancellations.map((c) => c.uid),
    warnings: [...pending, ...corrections].flatMap((r) => r.warnings),
    upcoming: runs.filter((r) => r.departure >= today).map((r) => ({
      uid: r.uid,
      departure: r.departure,
      notifyBy: r.notifyBy,
      pickup: r.pickup,
      dirty: r.dirty.summary,
      nextArrival: r.nextArrival,
      clean: r.clean?.summary ?? null,
      announced: registry.has(r.uid),
      warnings: r.warnings,
    })),
  };

  if (pending.length) report.message = renderMessages(pending, msgOpts);
  if (dryRun) return report;

  const nowIso = now.toISOString();
  if (pending.length) {
    await notifyLaundry(env, cfg, report.message);
    for (const run of pending) await remember(env, run, nowIso);
  }
  if (corrections.length) {
    await notifyLaundry(env, cfg, renderMessages(corrections, { ...msgOpts, correction: true }));
    for (const run of corrections) await remember(env, run, nowIso);
  }
  if (cancellations.length) {
    await notifyLaundry(env, cfg, renderCancellation(cancellations, msgOpts));
    for (const c of cancellations) await env.STATE.delete(KEY_PREFIX + c.uid);
  }
  if (report.warnings.length && cfg.alertTo.length) {
    await sendMail(env, cfg, cfg.alertTo, {
      subject: `⚠️ Blanchisserie : point à vérifier (${today})`,
      text: `Envoyé à la blanchisserie, mais à vérifier :\n- ${report.warnings.join('\n- ')}`,
      html: `<p>Envoyé à la blanchisserie, mais à vérifier :</p><ul>${report.warnings.map((w) => `<li>${w}</li>`).join('')}</ul>`,
    });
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

async function scheduled(env, now = new Date()) {
  const cfg = config(env);
  if (hourIn(cfg.tz, now) !== cfg.runHour) return null; // l'autre cron (heure d'été / d'hiver)
  await ping(env, '/start');
  try {
    const report = await runPipeline(env, { mode: 'cron', now });
    await ping(env, '', `annoncés ${report.announced.length}, correctifs ${report.corrected.length}, annulations ${report.cancelled.length}`);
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

      // Aperçu sans envoi : ce qui partirait maintenant
      case 'GET /preview':
        if (!authorized(url, env.ADMIN_TOKEN)) return json({ error: 'token' }, 401);
        return json(await runPipeline(env, { mode: 'manual', dryRun: true }));

      // Exécution manuelle (envoie réellement)
      case 'POST /run':
        if (!authorized(url, env.ADMIN_TOKEN)) return json({ error: 'token' }, 401);
        return json(await runPipeline(env, { mode: 'manual' }));

      // Oublie un lot annoncé (après un test) : ?uid=… ou ?all=1
      case 'POST /forget': {
        if (!authorized(url, env.ADMIN_TOKEN)) return json({ error: 'token' }, 401);
        const uids = url.searchParams.get('all') === '1'
          ? [...(await loadRegistry(env)).keys()]
          : url.searchParams.getAll('uid');
        for (const uid of uids) await env.STATE.delete(KEY_PREFIX + uid);
        return json({ forgotten: uids });
      }

      // Webhook Lodgify : le contenu importe peu, on relit l'API
      case 'POST /webhook':
        if (!authorized(url, env.WEBHOOK_TOKEN)) return json({ error: 'token' }, 401);
        return json(await runPipeline(env, { mode: 'webhook' }));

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
