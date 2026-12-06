// Calendrier iCal auquel s'abonner (iPhone, Infomaniak, Google…).
//
// Adresse : /calendrier/<jeton>.ics. Les applications d'agenda ne savent pas
// se connecter à Cloudflare Access : ce chemin est donc ouvert (application
// Access « Bypass » dédiée, voir le README) et protégé par un jeton long,
// propre à chaque abonné et révocable depuis l'interface.
//
// Les jetons ne sont jamais stockés en clair : seule leur empreinte SHA-256
// est gardée dans KV. Le jeton n'est affiché qu'une fois, à sa création.

import { addDays, formatDay } from './linen.js';
import { itemLines } from './planning.js';

export const TOKEN_PREFIX = 'caltok:';
const CACHE_PREFIX = 'cache:ics:';
const CACHE_TTL = 900; // 15 min : limite les appels à Lodgify quand plusieurs agendas s'abonnent

// --- Jetons -------------------------------------------------------------------------

export async function sha256(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Crée un jeton. Renvoie le jeton en clair (à afficher une seule fois) et sa fiche. */
export async function createToken(env, { label, scope, by }) {
  const token = randomToken();
  const hash = await sha256(token);
  const record = {
    id: hash.slice(0, 12),
    label: String(label ?? '').trim().slice(0, 80) || 'Abonnement',
    scope: String(scope || 'all'),
    createdAt: new Date().toISOString(),
    createdBy: by,
    lastUsedAt: null,
  };
  await env.STATE.put(TOKEN_PREFIX + hash, JSON.stringify(record));
  return { token, record };
}

export async function listTokens(env) {
  const page = await env.STATE.list({ prefix: TOKEN_PREFIX });
  const out = [];
  for (const k of page.keys) {
    const rec = await env.STATE.get(k.name, 'json');
    if (rec) out.push({ ...rec, key: k.name });
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export async function revokeToken(env, id) {
  const tokens = await listTokens(env);
  const found = tokens.find((t) => t.id === id);
  if (found) await env.STATE.delete(found.key);
  return found ?? null;
}

/** Vérifie un jeton présenté dans l'URL. Renvoie sa fiche ou null. */
export async function checkToken(env, token) {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token ?? '')) return null;
  const key = TOKEN_PREFIX + await sha256(token);
  const rec = await env.STATE.get(key, 'json');
  if (!rec) return null;
  // trace de la dernière utilisation, au plus une fois par heure
  const last = rec.lastUsedAt ? Date.parse(rec.lastUsedAt) : 0;
  if (Date.now() - last > 3600 * 1000) {
    await env.STATE.put(key, JSON.stringify({ ...rec, lastUsedAt: new Date().toISOString() })).catch(() => {});
  }
  return rec;
}

// --- Format iCalendar (RFC 5545) ------------------------------------------------------

function escapeText(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Coupe les lignes à 75 octets (en respectant les caractères UTF-8). */
function fold(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts = [];
  let current = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    const limit = parts.length ? 74 : 75; // les lignes de suite commencent par une espace
    if (size + n > limit) {
      parts.push(current);
      current = '';
      size = 0;
    }
    current += ch;
    size += n;
  }
  parts.push(current);
  return parts.join('\r\n ');
}

const ymd = (d) => d.replace(/-/g, '');
const stamp = (date) => date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function event({ uid, date, summary, description, now, category }) {
  return [
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART;VALUE=DATE:${ymd(date)}`,
    `DTEND;VALUE=DATE:${ymd(addDays(date, 1))}`,
    `SUMMARY:${escapeText(summary)}`,
    `DESCRIPTION:${escapeText(description)}`,
    `CATEGORIES:${escapeText(category)}`,
    'TRANSP:TRANSPARENT',
    'END:VEVENT',
  ];
}

/**
 * Construit le calendrier à partir de l'état (loadState) et du registre.
 * @param scope 'all' ou l'identifiant d'un lieu
 */
export function buildCalendar(state, { scope = 'all', now = new Date() } = {}) {
  const { config, plans, registry, today } = state;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//lodgify-blanchisserie//FR',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(scope === 'all' ? 'Blanchisserie' : `Blanchisserie – ${config.sites.find((s) => s.id === scope)?.name ?? scope}`)}`,
    'X-WR-TIMEZONE:Europe/Paris',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
  ];
  for (const plan of plans) {
    const { site, multi } = plan;
    if (scope !== 'all' && scope !== site.id) continue;
    const tag = config.sites.length > 1 ? ` – ${site.name}` : '';
    const seen = new Set();

    for (const p of plan.pickups) {
      seen.add(p.date);
      const deps = p.departures.map((s) => `${formatDay(s.departure)}${multi ? ` (${s.propertyName})` : ''}, ${s.setup.guests} voyageur(s)`);
      const status = p.announced ? 'Annoncé à la blanchisserie.' : `Annonce prévue le ${formatDay(p.notifyBy)}.`;
      const back = p.returnBy ? `Retour du linge propre au plus tard le ${formatDay(p.returnBy)}.` : 'Retour sans urgence.';
      lines.push(...event({
        uid: `ramassage-${site.id}-${p.date}@lodgify-blanchisserie`,
        date: p.date,
        summary: `Ramassage linge${tag}`,
        description: [status, `Départs : ${deps.join(' ; ') || 'aucun (annulé)'}.`, `Linge : ${itemLines(p.items, config.items).join(', ')}.`, back,
          ...p.warnings.map((w) => `⚠ ${w}`)].join('\n'),
        now,
        category: 'Ramassage',
      }));
      if (p.returnBy) {
        lines.push(...event({
          uid: `retour-${site.id}-${p.date}@lodgify-blanchisserie`,
          date: p.returnBy,
          summary: `Retour linge propre (limite)${tag}`,
          description: `Linge du ramassage du ${formatDay(p.date)}, nécessaire pour l'arrivée du ${formatDay(p.returnFor.arrival)} (${p.returnFor.setup.guests} pers.${multi ? `, ${p.returnFor.propertyName}` : ''}).`,
          now,
          category: 'Retour',
        }));
      }
      if (!p.announced && p.notifyBy > today) {
        lines.push(...event({
          uid: `annonce-${site.id}-${p.date}@lodgify-blanchisserie`,
          date: p.notifyBy,
          summary: `Annonce blanchisserie${tag}`,
          description: `Le mail annonçant le ramassage du ${formatDay(p.date)} partira ce jour-là.`,
          now,
          category: 'Annonce',
        }));
      }
    }

    // Ramassages passés (30 derniers jours) gardés dans l'historique de l'agenda
    for (const entry of registry.values()) {
      if (entry.siteId !== site.id || seen.has(entry.date) || entry.date >= today) continue;
      lines.push(...event({
        uid: `ramassage-${site.id}-${entry.date}@lodgify-blanchisserie`,
        date: entry.date,
        summary: `Ramassage linge${tag}`,
        description: `Ramassage passé. Linge : ${itemLines(entry.items ?? {}, config.items).join(', ')}.`,
        now,
        category: 'Ramassage',
      }));
      if (entry.returnBy) {
        lines.push(...event({
          uid: `retour-${site.id}-${entry.date}@lodgify-blanchisserie`,
          date: entry.returnBy,
          summary: `Retour linge propre (limite)${tag}`,
          description: `Linge du ramassage du ${formatDay(entry.date)}.`,
          now,
          category: 'Retour',
        }));
      }
    }
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** Réponse HTTP du calendrier, avec cache court en KV. */
export async function calendarResponse(env, token, loadState) {
  const rec = await checkToken(env, token);
  if (!rec) return new Response('Abonnement inconnu ou révoqué', { status: 404 });
  const cacheKey = CACHE_PREFIX + rec.scope;
  let body = await env.STATE.get(cacheKey);
  if (!body) {
    body = buildCalendar(await loadState(env), { scope: rec.scope });
    await env.STATE.put(cacheKey, body, { expirationTtl: CACHE_TTL }).catch(() => {});
  }
  return new Response(body, {
    headers: {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'inline; filename="blanchisserie.ics"',
      'cache-control': 'private, max-age=300',
      'x-robots-tag': 'noindex',
    },
  });
}

export async function clearCalendarCache(env) {
  const page = await env.STATE.list({ prefix: CACHE_PREFIX });
  for (const k of page.keys) await env.STATE.delete(k.name);
}
