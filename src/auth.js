// Authentification par Cloudflare Access.
//
// Access se place devant le Worker et n'y laisse passer que les personnes
// autorisées. Par sécurité, le Worker vérifie lui-même le jeton signé qu'Access
// ajoute à chaque requête (en-tête Cf-Access-Jwt-Assertion) : sans cette
// vérification, une désactivation accidentelle d'Access ouvrirait l'interface.
//
// Variables (secrets) : ACCESS_TEAM_DOMAIN (ex. monequipe.cloudflareaccess.com)
// et ACCESS_AUD (« Application Audience (AUD) Tag » de l'application Access).
// En local uniquement : DEV_NO_AUTH=true dans .dev.vars.

let certCache = { team: '', at: 0, keys: [] };
const CERT_TTL = 3600 * 1000;

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

async function certs(team, fetchImpl) {
  if (certCache.team === team && Date.now() - certCache.at < CERT_TTL) return certCache.keys;
  const res = await fetchImpl(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Cloudflare Access : certificats indisponibles (HTTP ${res.status})`);
  const { keys = [] } = await res.json();
  certCache = { team, at: Date.now(), keys };
  return keys;
}

export function resetCertCache() {
  certCache = { team: '', at: 0, keys: [] };
}

/**
 * Vérifie le jeton Access. Renvoie { email } ou { error }.
 */
export async function verifyAccess(request, env, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (env.DEV_NO_AUTH === 'true') return { email: 'dev@local' };
  const team = String(env.ACCESS_TEAM_DOMAIN ?? '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  const aud = String(env.ACCESS_AUD ?? '');
  if (!team || !aud) return { error: 'config', status: 503 };

  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return { error: 'missing', status: 401 };
  const parts = token.split('.');
  if (parts.length !== 3) return { error: 'malformed', status: 401 };

  try {
    const header = b64urlJson(parts[0]);
    const payload = b64urlJson(parts[1]);
    if (header.alg !== 'RS256') return { error: 'alg', status: 401 };
    const jwk = (await certs(team, fetchImpl)).find((k) => k.kid === header.kid);
    if (!jwk) return { error: 'kid', status: 401 };
    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    const ok = await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      b64urlBytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!ok) return { error: 'signature', status: 401 };
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) return { error: 'aud', status: 401 };
    if (payload.iss !== `https://${team}`) return { error: 'iss', status: 401 };
    const t = Math.floor(now / 1000);
    if (typeof payload.exp !== 'number' || payload.exp < t) return { error: 'exp', status: 401 };
    if (typeof payload.nbf === 'number' && payload.nbf > t + 60) return { error: 'nbf', status: 401 };
    return { email: payload.email || payload.common_name || 'inconnu' };
  } catch (err) {
    return { error: String(err?.message || err), status: 401 };
  }
}
