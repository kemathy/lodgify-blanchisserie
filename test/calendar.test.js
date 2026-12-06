import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildCalendar, checkToken, createToken, listTokens, revokeToken, sha256 } from '../src/calendar.js';
import { CONFIG_KEY } from '../src/config.js';
import { normalizeBooking } from '../src/linen.js';
import { planSite } from '../src/planning.js';
import worker from '../src/index.js';
import { config, property, site } from './fixtures.js';
import { raw } from './helpers.js';

class MemoryKV {
  constructor() { this.data = new Map(); }
  async get(key, type) { const v = this.data.get(key); return v == null ? null : (type === 'json' ? JSON.parse(v) : v); }
  async put(key, value) { this.data.set(key, value); }
  async delete(key) { this.data.delete(key); }
  async list({ prefix }) { return { keys: [...this.data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; }
}

const BOOKINGS = [
  raw(1, '2026-11-30', '2026-12-04', { adults: 4 }),
  raw(2, '2026-12-04', '2026-12-06', { adults: 2, children: 2 }),
  raw(3, '2026-12-11', '2026-12-13', { adults: 6 }),
  raw(4, '2026-12-18', '2026-12-20', { adults: 2 }),
];
const TODAY = '2026-12-03';

function state(extra = {}) {
  const cfg = config();
  const s = cfg.sites[0];
  const plan = planSite(BOOKINGS.map(normalizeBooking), { site: s, properties: [property('10')], items: cfg.items, today: TODAY });
  return { config: cfg, today: TODAY, registry: new Map(), plans: [{ ...plan, properties: [property('10')], multi: false }], ...extra };
}

describe('format iCalendar', () => {
  it('produit des événements journée entière pour ramassages, retours et annonces', () => {
    const ics = buildCalendar(state(), { now: new Date('2026-12-03T08:00:00Z') });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('UID:ramassage-pins-2026-12-07@lodgify-blanchisserie');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261207');
    expect(ics).toContain('DTEND;VALUE=DATE:20261208');
    expect(ics).toContain('SUMMARY:Ramassage linge');
    expect(ics).toContain('UID:retour-pins-2026-12-07@lodgify-blanchisserie');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261211');
    expect(ics).toContain('UID:annonce-pins-2026-12-14@lodgify-blanchisserie');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261210');
    for (const line of ics.split('\r\n')) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(ics.replace(/\r\n /g, '')).toContain('Départs : vendredi 4 décembre\\, 4 voyageur(s) \\; dimanche 6 décembre\\, 4 voyageur(s).');
  });

  it('garde les ramassages passés du registre', () => {
    const registry = new Map([['pins:2026-12-01', { siteId: 'pins', date: '2026-12-01', items: { grande: 4 }, returnBy: '2026-12-08' }]]);
    const ics = buildCalendar(state({ registry }), { now: new Date() });
    expect(ics).toContain('UID:ramassage-pins-2026-12-01@lodgify-blanchisserie');
    expect(ics).toContain('Ramassage passé. Linge : 4 × Grande serviette.');
  });

  it('filtre par lieu', () => {
    expect(buildCalendar(state(), { scope: 'autre' })).not.toContain('BEGIN:VEVENT');
  });
});

describe('jetons', () => {
  it('ne stocke que l’empreinte et se révoque', async () => {
    const env = { STATE: new MemoryKV() };
    const { token, record } = await createToken(env, { label: 'Mon iPhone', scope: 'all', by: 'hote@exemple.fr' });
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect([...env.STATE.data.keys()]).toEqual([`caltok:${await sha256(token)}`]);
    expect(JSON.stringify([...env.STATE.data.values()])).not.toContain(token);
    expect((await checkToken(env, token)).label).toBe('Mon iPhone');
    expect((await listTokens(env))[0].lastUsedAt).not.toBeNull();
    expect(await checkToken(env, 'x'.repeat(43))).toBeNull();
    await revokeToken(env, record.id);
    expect(await checkToken(env, token)).toBeNull();
  });
});

describe('route publique et interface', () => {
  let calls;
  beforeEach(() => {
    calls = 0;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T08:00:00Z'));
    vi.stubGlobal('fetch', vi.fn(async (input) => {
      const url = new URL(String(input));
      calls += 1;
      if (url.pathname === '/v2/properties') return new Response(JSON.stringify({ items: [{ id: 10, name: 'Gîte Test' }] }));
      const f = url.searchParams.get('stayFilter');
      const list = BOOKINGS.filter((b) => (f === 'Current' ? b.arrival <= TODAY && b.departure > TODAY
        : f === 'Upcoming' ? b.arrival > TODAY : f === 'DepartureDate' ? b.departure === url.searchParams.get('stayFilterDate') : false));
      return new Response(JSON.stringify({ items: list }));
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  const env = () => {
    const STATE = new MemoryKV();
    STATE.data.set(CONFIG_KEY, JSON.stringify(config()));
    return { STATE, DEV_NO_AUTH: 'true', LODGIFY_API_KEY: 'k' };
  };
  const req = (path, init) => new Request(`https://w.dev${path}`, init);

  it('crée un abonnement dans l’interface, sert le calendrier sans Access, puis le révoque', async () => {
    const e = env();
    const created = await worker.fetch(req('/calendrier/nouveau', { method: 'POST', headers: { origin: 'https://w.dev' }, body: new URLSearchParams({ label: 'Mon iPhone', scope: 'all' }) }), e, {});
    const html = await created.text();
    const url = html.match(/https:\/\/w\.dev\/calendrier\/([A-Za-z0-9_-]+)\.ics/);
    expect(url).not.toBeNull();
    expect(html).toContain('webcal://w.dev/calendrier/');

    const noAuth = { ...e, DEV_NO_AUTH: undefined }; // Access non configuré : seul le calendrier répond
    const res = await worker.fetch(req(`/calendrier/${url[1]}.ics`), noAuth, {});
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar');
    expect(await res.text()).toContain('SUMMARY:Ramassage linge');
    const before = calls;
    await worker.fetch(req(`/calendrier/${url[1]}.ics`), noAuth, {});
    expect(calls).toBe(before); // servi depuis le cache

    const list = await (await worker.fetch(req('/calendrier'), e, {})).text();
    expect(list).toContain('Mon iPhone');
    expect(list).not.toContain(url[1]); // jamais réaffiché
    const id = list.match(/revoquer\?id=([a-f0-9]{12})/)[1];
    await worker.fetch(req(`/calendrier/revoquer?id=${id}`, { method: 'POST', headers: { origin: 'https://w.dev' } }), e, {});
    expect((await worker.fetch(req(`/calendrier/${url[1]}.ics`), noAuth, {})).status).toBe(404);
    expect((await worker.fetch(req('/calendrier'), noAuth, {})).status).toBe(503); // la page de gestion reste derrière Access
  });

  it('refuse un jeton inconnu', async () => {
    expect((await worker.fetch(req(`/calendrier/${'a'.repeat(43)}.ics`), env(), {})).status).toBe(404);
  });
});
