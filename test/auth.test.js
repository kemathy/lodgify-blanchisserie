import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resetCertCache, verifyAccess } from '../src/auth.js';

const TEAM = 'equipe.cloudflareaccess.com';
const AUD = 'aud-123';
let keys;
let jwk;

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function sign(payload, { kid = 'k1', key = keys.privateKey } = {}) {
  const h = b64url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const p = b64url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}
const now = Date.UTC(2026, 11, 5, 12);
const valid = () => ({ aud: [AUD], iss: `https://${TEAM}`, email: 'hote@exemple.fr', exp: now / 1000 + 600, iat: now / 1000 });
const fetchImpl = async () => new Response(JSON.stringify({ keys: [{ ...jwk, kid: 'k1' }] }));
const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
const req = (token) => new Request('https://w.dev/', { headers: token ? { 'cf-access-jwt-assertion': token } : {} });

beforeAll(async () => {
  keys = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  jwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
});
beforeEach(() => resetCertCache());

describe('Cloudflare Access', () => {
  it('accepte un jeton valide', async () => {
    expect(await verifyAccess(req(await sign(valid())), env, { fetchImpl, now })).toEqual({ email: 'hote@exemple.fr' });
  });

  it('refuse sans configuration', async () => {
    expect((await verifyAccess(req('x'), {}, { fetchImpl, now })).status).toBe(503);
  });

  it('refuse sans jeton', async () => {
    expect((await verifyAccess(req(), env, { fetchImpl, now })).error).toBe('missing');
  });

  it('refuse une mauvaise audience, un jeton expiré ou un autre émetteur', async () => {
    expect((await verifyAccess(req(await sign({ ...valid(), aud: ['autre'] })), env, { fetchImpl, now })).error).toBe('aud');
    expect((await verifyAccess(req(await sign({ ...valid(), exp: now / 1000 - 1 })), env, { fetchImpl, now })).error).toBe('exp');
    expect((await verifyAccess(req(await sign({ ...valid(), iss: 'https://pirate.example' })), env, { fetchImpl, now })).error).toBe('iss');
  });

  it('refuse une signature falsifiée ou une clé inconnue', async () => {
    const other = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'],
    );
    expect((await verifyAccess(req(await sign(valid(), { key: other.privateKey })), env, { fetchImpl, now })).error).toBe('signature');
    expect((await verifyAccess(req(await sign(valid(), { kid: 'k2' })), env, { fetchImpl, now })).error).toBe('kid');
  });

  it('laisse passer en développement local', async () => {
    expect(await verifyAccess(req(), { DEV_NO_AUTH: 'true' })).toEqual({ email: 'dev@local' });
  });
});
