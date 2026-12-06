import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONFIG_KEY, normalizeConfig } from '../src/config.js';
import worker, { runPipeline, runScheduled } from '../src/index.js';
import { config, property, site } from './fixtures.js';
import { raw } from './helpers.js';

// --- Doublures -------------------------------------------------------------------

class MemoryKV {
  constructor() { this.data = new Map(); }
  async get(key, type) { const v = this.data.get(key); return v == null ? null : (type === 'json' ? JSON.parse(v) : v); }
  async put(key, value) { this.data.set(key, value); }
  async delete(key) { this.data.delete(key); }
  async list({ prefix }) {
    return { keys: [...this.data.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
  }
}

let bookings;
let calls;
let throttle = 0; // nombre de réponses 429 à renvoyer avant de répondre normalement
const LODGIFY_TODAY = '2026-12-03';

function fakeFetch(input, init = {}) {
  const url = new URL(String(input));
  calls.push({ url, init });
  if (url.hostname === 'api.lodgify.com' && throttle > 0) {
    throttle -= 1;
    return Promise.resolve(new Response('Too Many Requests', { status: 429 }));
  }
  if (url.hostname === 'api.lodgify.com' && url.pathname === '/v2/properties') {
    return Promise.resolve(new Response(JSON.stringify({ items: [{ id: 10, name: 'Gîte Test' }, { id: 11, name: 'Studio' }, { id: 12, name: 'Maison' }] })));
  }
  if (url.hostname === 'api.lodgify.com') {
    const filter = url.searchParams.get('stayFilter');
    const list = bookings.filter((b) => {
      if (filter === 'Current') return b.arrival <= LODGIFY_TODAY && b.departure > LODGIFY_TODAY;
      if (filter === 'Upcoming') return b.arrival > LODGIFY_TODAY;
      if (filter === 'DepartureDate') return b.departure === url.searchParams.get('stayFilterDate');
      return false;
    });
    return Promise.resolve(new Response(JSON.stringify({ items: list })));
  }
  return Promise.resolve(new Response('{}', { status: 201 }));
}

function makeEnv(cfg = config()) {
  const STATE = new MemoryKV();
  STATE.data.set(CONFIG_KEY, JSON.stringify(cfg));
  return { STATE, LODGIFY_RETRY_MS: '1', LODGIFY_API_KEY: 'k', BREVO_API_KEY: 'b', HC_PING_URL: 'https://hc-ping.com/uuid', DEV_NO_AUTH: 'true' };
}

const THURSDAY_9H = new Date('2026-12-03T08:00:00Z');
const at = (iso) => new Date(iso);
const mails = () => calls.filter((c) => c.url.pathname === '/v3/smtp/email').map((c) => JSON.parse(c.init.body));
const pings = () => calls.filter((c) => c.url.hostname === 'hc-ping.com').map((c) => c.url.pathname);
const pickupKeys = (e) => [...e.STATE.data.keys()].filter((k) => k.startsWith('pickup:'));
const storedConfig = (e) => normalizeConfig(JSON.parse(e.STATE.data.get(CONFIG_KEY)));

beforeEach(() => {
  calls = [];
  throttle = 0;
  bookings = [
    raw(1, '2026-11-30', '2026-12-04', { adults: 4 }),
    raw(2, '2026-12-04', '2026-12-06', { adults: 2, children: 2 }),
    raw(3, '2026-12-11', '2026-12-13', { adults: 6 }),
  ];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// --- Traitement ------------------------------------------------------------------

describe('traitement horaire', () => {
  it('annonce le ramassage groupé le jeudi à 9 h, une seule fois', async () => {
    const e = makeEnv();
    const report = await runScheduled(e, THURSDAY_9H);
    expect(report.sites[0].announced).toEqual(['2026-12-07']);
    const [mail] = mails();
    expect(mail.sender).toEqual({ email: 'hote@exemple.fr', name: 'Gîte Test' });
    expect(mail.to).toEqual([{ email: 'blanchisserie@exemple.fr' }]);
    expect(mail.cc).toEqual([{ email: 'hote@exemple.fr' }]);
    expect(mail.subject).toBe('Gîte Test – linge : ramassage du lundi 7 décembre');
    expect(pings()).toEqual(['/uuid/start', '/uuid']);
    expect(pickupKeys(e)).toEqual(['pickup:pins:2026-12-07']);

    calls = [];
    const again = await runScheduled(e, at('2026-12-03T09:00:00Z'));
    expect(again.sites[0].announced).toEqual([]);
    expect(mails()).toHaveLength(0);
  });

  it('n’annonce pas hors de la plage d’envoi ni le week-end', async () => {
    expect((await runPipeline(makeEnv(), { now: at('2026-12-03T06:00:00Z') })).sites[0].announced).toEqual([]); // 7 h
    expect((await runPipeline(makeEnv(), { now: at('2026-12-05T10:00:00Z') })).sites[0].announced).toEqual([]); // samedi
    expect((await runPipeline(makeEnv(), { now: at('2026-12-03T06:00:00Z'), force: true })).sites[0].announced).toEqual(['2026-12-07']);
  });

  it('envoie un correctif puis une annulation dans l’heure', async () => {
    const e = makeEnv();
    await runScheduled(e, THURSDAY_9H);
    calls = [];
    bookings[1] = raw(2, '2026-12-04', '2026-12-06', { adults: 6 });
    const r1 = await runPipeline(e, { now: at('2026-12-03T21:00:00Z') }); // 22 h : correctif quand même
    expect(r1.sites[0].corrected).toEqual(['2026-12-07']);
    expect(mails()[0].subject.startsWith('CORRECTIF')).toBe(true);

    bookings[0].status = 'Declined';
    bookings[1].status = 'Declined';
    calls = [];
    const r2 = await runPipeline(e, { now: at('2026-12-03T22:00:00Z') });
    expect(r2.sites[0].cancelled).toEqual(['2026-12-07']);
    expect(mails()[0].subject.startsWith('ANNULATION')).toBe(true);
    expect(pickupKeys(e)).toEqual([]);
  });

  it('traite chaque lieu séparément', async () => {
    const cfg = config({
      sites: [site('pins'), site('mer', { name: 'Maison de la mer', laundry: { to: ['autre@exemple.fr'] } })],
      properties: { 10: property('10'), 12: property('12', { siteId: 'mer', bedsDouble: 1, bedsSingle: 2 }) },
    });
    bookings.push(raw(7, '2026-12-01', '2026-12-05', { adults: 2, property: 12 }));
    const report = await runScheduled(makeEnv(cfg), THURSDAY_9H);
    expect(report.sites.map((s) => [s.site, s.announced])).toEqual([['pins', ['2026-12-07']], ['mer', ['2026-12-07']]]);
    expect(mails().filter((m) => !m.subject.startsWith('⚠️')).map((m) => [m.to[0].email, m.subject])).toEqual([
      ['blanchisserie@exemple.fr', 'Gîte Test – linge : ramassage du lundi 7 décembre'],
      ['autre@exemple.fr', 'Maison de la mer – linge : ramassage du lundi 7 décembre'],
    ]);
  });

  it('n’envoie rien sans adresse de blanchisserie et le signale une seule fois', async () => {
    const e = makeEnv(config({ sites: [site('pins', { laundry: { to: [] } })] }));
    const r = await runScheduled(e, THURSDAY_9H);
    expect(r.sites[0].announced).toEqual([]);
    expect(r.warnings.join()).toContain('aucune adresse de blanchisserie');
    expect(mails().map((m) => m.subject)).toEqual(['⚠️ Blanchisserie : point à vérifier (jeudi 3 décembre)']);
    calls = [];
    await runScheduled(e, at('2026-12-03T09:00:00Z'));
    expect(mails()).toHaveLength(0); // même alerte : pas de nouveau mail
  });

  it('signale l’échec à healthchecks et l’affiche', async () => {
    const e = makeEnv();
    vi.stubGlobal('fetch', vi.fn((input, init) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      return Promise.resolve(url.hostname === 'api.lodgify.com' ? new Response('non', { status: 401 }) : new Response('{}'));
    }));
    await expect(runScheduled(e, THURSDAY_9H)).rejects.toThrow('HTTP 401');
    expect(pings()).toEqual(['/uuid/start', '/uuid/fail']);
    expect(JSON.parse(e.STATE.data.get('meta:lastRun'))).toMatchObject({ ok: false });
  });
});

// --- Interface -------------------------------------------------------------------

describe('interface', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(THURSDAY_9H);
  });
  const get = async (e, path) => worker.fetch(new Request(`https://w.dev${path}`), e, {});
  const post = async (e, path, fields, origin = 'https://w.dev') => worker.fetch(new Request(`https://w.dev${path}`, {
    method: 'POST', headers: { origin }, body: new URLSearchParams(fields),
  }), e, {});

  it('exige Cloudflare Access hors développement', async () => {
    const e = { ...makeEnv(), DEV_NO_AUTH: undefined };
    expect((await get(e, '/')).status).toBe(503);
    expect((await get(e, '/health')).status).toBe(200);
    expect((await get({ ...e, ACCESS_TEAM_DOMAIN: 'x.cloudflareaccess.com', ACCESS_AUD: 'a' }, '/')).status).toBe(401);
  });

  it('refuse un formulaire venant d’une autre origine', async () => {
    expect((await post(makeEnv(), '/reglages', {}, 'https://pirate.example')).status).toBe(403);
  });

  it('affiche l’état avec le contenu des mails', async () => {
    const html = await (await get(makeEnv(), '/')).text();
    expect(html).toContain('Ramassage du lundi 7 décembre');
    expect(html).toContain('À annoncer au prochain passage');
    expect(html).toContain('Contenu du mail');
    expect(html).toContain('blanchisserie@exemple.fr');
    expect(html).not.toContain('<script');
    expect(html).toContain('href="https://github.com/kemathy/lodgify-blanchisserie/blob/main/docs/utilisateur.md"');
  });

  it('guide la première configuration', async () => {
    const html = await (await get(makeEnv(normalizeConfig({})), '/')).text();
    expect(html).toContain('Bienvenue');
  });

  it('modifie le stock et garde la trace', async () => {
    const e = makeEnv();
    expect(await (await get(e, '/stock')).text()).toContain('Torchon');
    const res = await post(e, '/stock?site=pins', { q_torchon: '18', q_grande: '32', reason: 'Achat de 6 torchons' });
    expect(res.status).toBe(303);
    expect(storedConfig(e).sites[0].stock.torchon).toBe(18);
    const journal = await (await get(e, '/journal')).text();
    expect(journal).toContain('Torchon : 12 → 18');
    expect(journal).toContain('Achat de 6 torchons');
    expect(journal).toContain('dev@local');
  });

  it('liste les logements Lodgify et les rattache à un lieu', async () => {
    const e = makeEnv();
    const html = await (await get(e, '/logements')).text();
    expect(html).toContain('Studio');
    expect(html).toContain('Maison');
    await post(e, '/logements?id=11', { name: 'Studio', siteId: 'pins', enabled: 'on', bedsDouble: '1', bedsSingle: '0', q_main: '1' });
    expect(storedConfig(e).properties['11']).toMatchObject({ siteId: 'pins', enabled: true, bedsDouble: 1, bedsSingle: 0, qty: { main: 1 } });
  });

  it('crée, modifie et supprime un lieu', async () => {
    const e = makeEnv();
    await post(e, '/lieux/nouveau', { name: 'Maison de la mer' });
    expect(storedConfig(e).sites.map((s) => s.id)).toEqual(['pins', 'maison-de-la-mer']);
    await post(e, '/lieux?id=maison-de-la-mer', {
      name: 'Maison de la mer', to: 'mer@exemple.fr', cc: '', greeting: 'Bonjour,', signature: 'S', smsTo: '', smsSender: '',
      wd_1: 'on', wd_3: 'on', publicHolidays: 'on', noticeDays: '1', dirtyMaxDays: '2', reserveSets: '0',
    });
    expect(storedConfig(e).sites[1]).toMatchObject({ workdays: [1, 3], noticeDays: 1, dirtyMaxDays: 2, reserveSets: 0, laundry: { to: ['mer@exemple.fr'] } });
    expect((await post(e, '/lieux/supprimer?id=pins', {})).headers.get('location')).toContain('err=');
    await post(e, '/lieux/supprimer?id=maison-de-la-mer', {});
    expect(storedConfig(e).sites.map((s) => s.id)).toEqual(['pins']);
  });

  it('ajoute et retire des articles', async () => {
    const e = makeEnv();
    await post(e, '/articles', { new_label: 'Serviette de plage', new_basis: 'guest', new_qty: '1', del_taie: 'on' });
    const keys = storedConfig(e).items.map((i) => i.key);
    expect(keys).toContain('serviette-de-plage');
    expect(keys).not.toContain('taie');
  });

  it('enregistre les réglages généraux', async () => {
    const e = makeEnv();
    await post(e, '/reglages', { mailFrom: 'contact@exemple.fr', mailFromName: 'X', alertTo: 'a@b.fr', sendFrom: '8', sendUntil: '20' });
    expect(storedConfig(e).general).toMatchObject({ mailFrom: 'contact@exemple.fr', sendFrom: 8, sendUntil: 20, alertTo: ['a@b.fr'] });
  });

  it('règle les calculs et simule la répartition', async () => {
    const e = makeEnv();
    let html = await (await get(e, '/calculs?logement=10&a=2&e=2&b=0')).text();
    expect(html).toContain('1 double + 2 simples');
    await post(e, '/calculs', { fillOrder: 'doubles', infants: 'towels', unknownGuests: '4', pairAdults: 'on' });
    expect(storedConfig(e).calc).toEqual({ pairAdults: true, smallGroupOneDouble: false, fillOrder: 'doubles', infants: 'towels', unknownGuests: 4 });
    html = await (await get(e, '/calculs?logement=10&a=2&e=2')).text();
    expect(html).toContain('2 doubles');
    await post(e, '/calculs', { reset: '1' });
    expect(storedConfig(e).calc).toMatchObject({ pairAdults: true, smallGroupOneDouble: true, fillOrder: 'singles', unknownGuests: 0 });
  });

  it('réessaie quand Lodgify limite le débit, et réutilise le cache', async () => {
    const e = makeEnv();
    throttle = 2;
    let html = await (await get(e, '/')).text();
    expect(html).toContain('Ramassage du');
    const lodgifyCalls = () => calls.filter((c) => c.url.hostname === 'api.lodgify.com').length;
    const before = lodgifyCalls();
    html = await (await get(e, '/')).text();
    expect(lodgifyCalls()).toBe(before); // cache de moins de 5 min
    // cache périmé + Lodgify qui refuse : dernières données, signalées
    const cached = JSON.parse(e.STATE.data.get('cache:lodgify'));
    e.STATE.data.set('cache:lodgify', JSON.stringify({ ...cached, fetchedAt: new Date(Date.now() - 3600e3).toISOString() }));
    throttle = 100;
    html = await (await get(e, '/')).text();
    expect(html).toContain('dernières données connues');
    expect(html).toContain('Ramassage du');
  });

  it('explique le refus de Lodgify sans données en cache', async () => {
    const e = makeEnv();
    throttle = 100;
    const html = await (await get(e, '/')).text();
    expect(html).toContain('Lodgify limite le nombre d');
  });

  it('lance un passage et permet d’oublier une annonce', async () => {
    const e = makeEnv();
    const res = await post(e, '/actions/run', {});
    expect(decodeURIComponent(res.headers.get('location'))).toContain('1 envoi(s) effectué(s)');
    expect(pickupKeys(e)).toEqual(['pickup:pins:2026-12-07']);
    const html = await (await get(e, '/')).text();
    expect(html).toContain('Annoncé');
    expect(await (await get(e, '/journal')).text()).toContain('Gîte Test – linge : ramassage du lundi 7 décembre');
    await post(e, '/actions/forget', { key: 'pins:2026-12-07' });
    expect(pickupKeys(e)).toEqual([]);
  });

  it('renvoie le plan en JSON', async () => {
    const body = await (await get(makeEnv(), '/api/plan')).json();
    expect(body.sites[0].site).toBe('pins');
  });
});
