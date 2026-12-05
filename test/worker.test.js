import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { runPipeline, runScheduled } from '../src/index.js';
import { raw } from './helpers.js';

// --- Doublures : KV en mémoire et réseau simulé -------------------------------------------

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

function fakeFetch(input, init = {}) {
  const url = new URL(typeof input === 'string' ? input : input.toString());
  calls.push({ url, init });
  if (url.hostname === 'api.lodgify.com') {
    const filter = url.searchParams.get('stayFilter');
    const today = '2026-12-03';
    const list = bookings.filter((b) => {
      if (filter === 'Current') return b.arrival <= today && b.departure > today;
      if (filter === 'Upcoming') return b.arrival > today;
      if (filter === 'DepartureDate') return b.departure === url.searchParams.get('stayFilterDate');
      return false;
    });
    return Promise.resolve(new Response(JSON.stringify({ count: list.length, items: list })));
  }
  return Promise.resolve(new Response('{}', { status: 201 }));
}

const env = () => ({
  STATE: new MemoryKV(),
  LODGIFY_API_KEY: 'k',
  BREVO_API_KEY: 'b',
  ADMIN_TOKEN: 'admin',
  WEBHOOK_TOKEN: 'hook',
  HC_PING_URL: 'https://hc-ping.com/uuid',
  MAIL_FROM: 'hote@exemple.fr',
  MAIL_TO: 'blanchisserie@exemple.fr',
  MAIL_CC: 'hote@exemple.fr',
  ALERT_TO: 'hote@exemple.fr',
  GREETING: 'Bonjour Madame,',
  SIGNATURE: 'Hôte',
  PROPERTY_LABEL: 'Gîte Test',
});

// jeudi 3 décembre 2026, 9 h à Paris
const THURSDAY_9H = new Date('2026-12-03T08:00:00Z');

const mails = () => calls.filter((c) => c.url.pathname === '/v3/smtp/email').map((c) => JSON.parse(c.init.body));
const pings = () => calls.filter((c) => c.url.hostname === 'hc-ping.com').map((c) => c.url.pathname);

beforeEach(() => {
  calls = [];
  bookings = [
    raw(1, '2026-11-30', '2026-12-04', { adults: 4 }), // départ vendredi
    raw(2, '2026-12-04', '2026-12-06', { adults: 2, children: 2 }), // départ dimanche
    raw(3, '2026-12-11', '2026-12-13', { adults: 6 }),
  ];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => vi.unstubAllGlobals());

describe('traitement quotidien', () => {
  it('annonce un seul ramassage le jeudi pour les départs de vendredi et dimanche', async () => {
    const e = env();
    const report = await runScheduled(e, THURSDAY_9H);
    expect(report.announced).toEqual(['2026-12-07']);
    expect(report.pickups.map((p) => p.date)).toEqual(['2026-12-07', '2026-12-14']);
    const [mail] = mails();
    expect(mail.to).toEqual([{ email: 'blanchisserie@exemple.fr' }]);
    expect(mail.cc).toEqual([{ email: 'hote@exemple.fr' }]);
    expect(mail.subject).toBe('Gîte Test – linge : ramassage du lundi 7 décembre');
    expect(mail.textContent).toContain('linge des départs du vendredi 4 décembre et dimanche 6 décembre');
    expect(mail.textContent).toContain('Retour du linge propre');
    expect(pings()).toEqual(['/uuid/start', '/uuid']);

    calls = [];
    const again = await runScheduled(e, THURSDAY_9H);
    expect(again.announced).toEqual([]);
    expect(mails()).toHaveLength(0);
    expect(pings()).toEqual(['/uuid/start', '/uuid']); // le signal part même sans envoi
  });

  it('ignore le cron qui ne tombe pas à 9 h', async () => {
    expect(await runScheduled(env(), new Date('2026-12-03T07:00:00Z'))).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('n’annonce rien le week-end', async () => {
    const report = await runScheduled(env(), new Date('2026-12-05T08:00:00Z'));
    expect(report.announced).toEqual([]);
  });

  it('envoie un correctif puis une annulation', async () => {
    const e = env();
    await runScheduled(e, THURSDAY_9H);
    calls = [];

    bookings[1] = raw(2, '2026-12-04', '2026-12-06', { adults: 6 });
    const report = await runPipeline(e, { mode: 'webhook', now: new Date('2026-12-03T14:00:00Z') });
    expect(report.corrected).toEqual(['2026-12-07']);
    expect(mails()[0].subject.startsWith('CORRECTIF')).toBe(true);
    expect(mails()[0].textContent).toContain('4 parure(s) lit double');

    calls = [];
    expect((await runPipeline(e, { mode: 'webhook', now: new Date('2026-12-03T14:05:00Z') })).corrected).toEqual([]);

    bookings[0].status = 'Declined';
    bookings[1].status = 'Declined';
    calls = [];
    const cancelled = await runPipeline(e, { mode: 'webhook', now: new Date('2026-12-03T15:00:00Z') });
    expect(cancelled.cancelled).toEqual(['2026-12-07']);
    expect(mails()[0].subject.startsWith('ANNULATION')).toBe(true);
    expect([...e.STATE.data.keys()].filter((k) => k.startsWith('pickup:'))).toEqual([]);
  });

  it('alerte si le nombre de voyageurs est inconnu', async () => {
    bookings[0] = raw(1, '2026-11-30', '2026-12-04', { adults: 0 });
    await runScheduled(env(), THURSDAY_9H);
    const alert = mails().find((m) => m.subject.startsWith('⚠️'));
    expect(alert.textContent).toContain('nombre de voyageurs inconnu');
  });

  it('signale l’échec à healthchecks', async () => {
    vi.stubGlobal('fetch', vi.fn((input, init) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      if (url.hostname === 'api.lodgify.com') return Promise.resolve(new Response('nope', { status: 401 }));
      return Promise.resolve(new Response('{}'));
    }));
    await expect(runScheduled(env(), THURSDAY_9H)).rejects.toThrow('HTTP 401');
    expect(pings()).toEqual(['/uuid/start', '/uuid/fail']);
  });
});

describe('HTTP', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(THURSDAY_9H);
  });
  afterEach(() => vi.useRealTimers());

  const call = (e, method, path) => worker.fetch(new Request(`https://w.dev${path}`, { method }), e);

  it('protège les routes par jeton', async () => {
    const e = env();
    expect((await call(e, 'GET', '/health')).status).toBe(200);
    expect((await call(e, 'GET', '/preview')).status).toBe(401);
    expect((await call(e, 'POST', '/webhook?token=admin')).status).toBe(401);
  });

  it('donne un aperçu sans rien envoyer', async () => {
    const res = await call(env(), 'GET', '/preview?token=admin');
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.pickups.length).toBe(2);
    expect(mails()).toHaveLength(0);
  });

  it('oublie un ramassage pour rejouer un test', async () => {
    const e = env();
    await runScheduled(e, THURSDAY_9H);
    const res = await call(e, 'POST', '/forget?token=admin&all=1');
    expect((await res.json()).forgotten).toEqual(['2026-12-07']);
    expect([...e.STATE.data.keys()].filter((k) => k.startsWith('pickup:'))).toEqual([]);
  });

  it('affiche la page d’état', async () => {
    const e = env();
    expect((await call(e, 'GET', '/dashboard')).status).toBe(401);

    let res = await call(e, 'GET', '/dashboard?token=admin');
    let html = await res.text();
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(html).toContain('Le Worker n’a pas encore tourné');
    expect(html).toContain('Ramassage du lundi 7 décembre');
    expect(html).toContain('À annoncer au prochain passage');
    expect(html).toContain('Annonce prévue le jeudi 10 décembre');
    expect(html).toContain('Contenu du mail');
    expect(html).toContain('linge des départs du vendredi 4 décembre et dimanche 6 décembre');
    expect(html).toContain('Stock de linge');
    expect(html).toContain('Aucun envoi pour l’instant');

    await call(e, 'POST', '/run?token=admin');
    html = await (await call(e, 'GET', '/dashboard?token=admin')).text();
    expect(html).toContain('Dernier passage OK');
    expect(html).toContain('Gîte Test – linge : ramassage du lundi 7 décembre');
    expect(html).toContain('annonce</span>');
    expect(html).not.toContain('<script');
  });
});
