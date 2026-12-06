// Interface web : état, stock, logements, lieux, articles, réglages, journal.
// HTML rendu côté serveur, formulaires classiques, aucun script.

import {
  BASES,
  FILL_ORDERS,
  INFANT_MODES,
  WEEKDAYS,
  defaultProperty,
  defaultSite,
  emails,
  loadConfig,
  loadConfigLog,
  saveConfig,
  slug,
} from './config.js';
import {
  LAST_RUN_KEY,
  cachedProperties,
  lodgifyErrorText,
  forgetPickups,
  loadLog,
  loadState,
  regKey,
  runPipeline,
  tracked,
} from './index.js';
import { clearCalendarCache, createToken, listTokens, revokeToken } from './calendar.js';
import { esc, formatDay } from './linen.js';
import { itemLines, renderPickups, stayItems, staySetup } from './planning.js';

// --- Gabarit ---------------------------------------------------------------------

const CSS = `
:root{color-scheme:light dark;--bg:#f6f5f2;--card:#fff;--txt:#1f1e1c;--mut:#6b6a66;--line:#e4e2dc;--acc:#1f5fa8;
--ok:#2f7d32;--okbg:#e7f3e8;--warn:#8a5a00;--warnbg:#fbefd9;--bad:#a12a2a;--badbg:#f9e3e3;--info:#1f5fa8;--infobg:#e3eefa}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--card:#1f1f1e;--txt:#ecebe8;--mut:#a3a29d;--line:#33322f;--acc:#9cc4f2;
--ok:#8fd694;--okbg:#1d3320;--warn:#f0c46c;--warnbg:#3a2e14;--bad:#f29a9a;--badbg:#3b1d1d;--info:#9cc4f2;--infobg:#17283c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
header{background:var(--card);border-bottom:1px solid var(--line)}header .in{max-width:960px;margin:0 auto;padding:10px 16px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}
header b{font-size:16px;margin-right:8px}nav{display:flex;flex-wrap:wrap;gap:4px}nav a{color:var(--txt);text-decoration:none;padding:5px 10px;border-radius:8px;font-size:14px}
nav a.on{background:var(--infobg);color:var(--info);font-weight:600}nav a:hover{background:var(--bg)}
main{max-width:960px;margin:0 auto;padding:18px 16px 48px}h1{font-size:21px;font-weight:600;margin:0 0 4px}h2{font-size:17px;font-weight:600;margin:26px 0 10px}
h3{font-size:15px;font-weight:600;margin:0}.sub{color:var(--mut);font-size:13px;margin:0 0 14px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:0 0 12px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.kpi b{display:block;font-size:19px;font-weight:600}.kpi span{color:var(--mut);font-size:13px}
.badge{display:inline-block;font-size:12px;font-weight:600;padding:3px 9px;border-radius:999px}
.ok{background:var(--okbg);color:var(--ok)}.warn{background:var(--warnbg);color:var(--warn)}.bad{background:var(--badbg);color:var(--bad)}.info{background:var(--infobg);color:var(--info)}
.mut{color:var(--mut);font-size:13px}.low{color:var(--bad);font-weight:600}ul{margin:6px 0;padding-left:20px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:6px 6px;border-bottom:1px solid var(--line);vertical-align:middle}
th{color:var(--mut);font-weight:500;font-size:12px}.n{text-align:right;font-variant-numeric:tabular-nums}.scroll{overflow-x:auto}
details{margin-top:10px}summary{cursor:pointer;color:var(--info);font-size:14px}
pre{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px 12px;font:13px/1.5 ui-monospace,Menlo,monospace;margin:8px 0 0}
label{display:block;font-size:13px;color:var(--mut);margin:10px 0 4px}label.inline{display:inline-flex;gap:6px;align-items:center;color:var(--txt);font-size:14px;margin:4px 12px 4px 0}
input,select,textarea{font:inherit;color:var(--txt);background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:7px 9px;width:100%}
input[type=checkbox],input[type=radio]{width:auto}input.num{width:80px;text-align:right}.fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:0 14px}
button{font:inherit;font-weight:600;border:1px solid var(--line);background:var(--card);color:var(--txt);border-radius:8px;padding:8px 14px;cursor:pointer}
button.primary{background:var(--acc);border-color:var(--acc);color:#fff}@media (prefers-color-scheme:dark){button.primary{color:#111}}
button.danger{color:var(--bad)}.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:14px}.flash{margin:0 0 14px}
footer{max-width:960px;margin:0 auto;padding:0 16px 30px;color:var(--mut);font-size:12px}footer a{color:var(--mut)}`;

const NAV = [
  ['/', 'État'],
  ['/stock', 'Stock'],
  ['/logements', 'Logements'],
  ['/lieux', 'Lieux'],
  ['/articles', 'Articles'],
  ['/calculs', 'Calculs'],
  ['/calendrier', 'Calendrier'],
  ['/reglages', 'Réglages'],
  ['/journal', 'Journal'],
];

function page(ctx, title, body) {
  const flash = ctx.url.searchParams.get('ok');
  const err = ctx.url.searchParams.get('err');
  const nav = NAV.map(([href, label]) => `<a href="${href}" class="${ctx.url.pathname === href ? 'on' : ''}">${label}</a>`).join('')
    + `<a href="${esc(ctx.docsUrl)}" target="_blank" rel="noopener noreferrer">Aide ↗</a>`;
  return new Response(`<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)} – Blanchisserie</title><style>${CSS}</style></head><body>
<header><div class="in"><b>Blanchisserie</b><nav>${nav}</nav></div></header><main>
${flash ? `<div class="card ok flash">${esc(flash)}</div>` : ''}${err ? `<div class="card bad flash">${esc(err)}</div>` : ''}
${body}</main><footer>Connecté : ${esc(ctx.user)} · <a href="${esc(ctx.docsUrl)}" target="_blank" rel="noopener noreferrer">Documentation</a></footer></body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' },
  });
}

const redirect = (path, msg, kind = 'ok') => new Response(null, {
  status: 303,
  headers: { location: `${path}${msg ? `?${kind}=${encodeURIComponent(msg)}` : ''}` },
});

function badge(cls, text) {
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

function dt(iso, tz) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('fr-FR', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

const num = (name, value, attrs = '') => `<input class="num" type="number" min="0" name="${esc(name)}" value="${esc(value)}" ${attrs}>`;

// --- État ------------------------------------------------------------------------

function pickupStatus(p, today) {
  if (p.announced) return badge('ok', 'Annoncé');
  if (p.notifyBy <= today) return badge('warn', 'À annoncer au prochain passage');
  return badge('info', `Annonce prévue le ${formatDay(p.notifyBy)}`);
}

function pickupCard(plan, p, state) {
  const { site, multi } = plan;
  const { today, tz, registry, config } = state;
  const reg = registry.get(regKey(site.id, p.date));
  const msg = p.departures.length ? renderPickups([p], { site, items: config.items, multi }) : null;
  const back = p.returnBy
    ? `au plus tard le <b>${esc(formatDay(p.returnBy))}</b> (arrivée de ${p.returnFor.setup.guests} pers.${multi ? `, ${esc(p.returnFor.propertyName)}` : ''})`
    : 'sans urgence';
  const deps = p.departures
    .map((s) => `${esc(formatDay(s.departure))}${multi ? ` – ${esc(s.propertyName)}` : ''} (${s.setup.guests} pers.${s.setup.assumed ? ', inconnu' : ''})`)
    .join(', ');
  return `<div class="card">
    <div class="row"><h3>Ramassage du ${esc(formatDay(p.date))}</h3>${pickupStatus(p, today)}</div>
    <p class="mut" style="margin:4px 0 8px">${reg ? `annoncé le ${esc(dt(reg.notifiedAt, tz))}` : `annonce le ${esc(formatDay(p.notifyBy))}`}</p>
    <div><b>Départs :</b> ${deps || '<span class="low">aucun (annulation à envoyer)</span>'}</div>
    <div><b>Retour du propre :</b> ${back}</div>
    ${p.warnings.length ? `<ul>${p.warnings.map((w) => `<li class="low">${esc(w)}</li>`).join('')}</ul>` : ''}
    ${msg ? `<details><summary>Contenu du mail${p.announced ? ' (version actuelle)' : ''}</summary>
      <p class="mut" style="margin:8px 0 0"><b>À :</b> ${esc(site.laundry.to.join(', ') || 'aucune adresse')} · <b>Objet :</b> ${esc(msg.subject)}</p><pre>${esc(msg.text)}</pre></details>` : ''}
    ${reg ? `<form method="post" action="/actions/forget" class="actions"><input type="hidden" name="key" value="${esc(regKey(site.id, p.date))}">
      <button>Oublier l'annonce (sera réannoncé)</button></form>` : ''}
  </div>`;
}

async function pageState(env, ctx) {
  const [stateOrErr, lastRun] = await Promise.all([
    loadState(env).catch((err) => ({ error: err })),
    env.STATE.get(LAST_RUN_KEY, 'json'),
  ]);
  if (stateOrErr.error) {
    return page(ctx, 'État', `<h1>État</h1><div class="card bad">${esc(lodgifyErrorText(stateOrErr.error.message))}</div>`);
  }
  const state = stateOrErr;
  const { plans, tz, config } = state;
  if (!config.sites.length) {
    return page(ctx, 'État', `<h1>Bienvenue</h1><div class="card">
      <p>Pour commencer :</p><ol><li>renseigne l'expéditeur des mails dans <a href="/reglages">Réglages</a> ;</li>
      <li>crée un <a href="/lieux">lieu</a> (une adresse, une blanchisserie, un stock) ;</li>
      <li>rattache tes <a href="/logements">logements Lodgify</a> à ce lieu ;</li>
      <li>saisis le <a href="/stock">stock</a> de linge.</li></ol></div>`);
  }
  const all = plans.flatMap((p) => p.pickups);
  const alerts = [...new Set(plans.flatMap((pl) => [...pl.pickups.flatMap((p) => p.warnings), ...pl.shortages].map((w) => `${pl.site.name} : ${w}`)))];
  const health = !lastRun ? badge('info', 'Aucun passage') : lastRun.ok ? badge('ok', 'Dernier passage OK') : badge('bad', 'Dernier passage en échec');
  const next = all.filter((p) => p.date >= state.today).sort((a, b) => a.date.localeCompare(b.date))[0];
  const body = `
  <h1>État</h1><p class="sub">Au ${esc(dt(state.now.toISOString(), tz))} · passage toutes les heures · annonces entre ${config.general.sendFrom} h et ${config.general.sendUntil} h les jours ouvrés · données Lodgify de ${esc(dt(state.lodgifyAt, tz))}</p>
  ${state.lodgifyStale ? `<div class="card warn">Lodgify refuse pour l'instant : affichage des dernières données connues. ${esc(lodgifyErrorText(state.lodgifyStale))}</div>` : ''}
  <div class="grid">
    <div class="kpi"><span>Dernier passage</span><b>${esc(lastRun ? dt(lastRun.at, tz) : '—')}</b><span>${health}</span></div>
    <div class="kpi"><span>Prochain ramassage</span><b>${next ? esc(formatDay(next.date)) : '—'}</b><span>${next ? pickupStatus(next, state.today) : 'aucun départ connu'}</span></div>
    <div class="kpi"><span>Ramassages prévus</span><b>${all.length}</b><span>${all.filter((p) => p.announced).length} déjà annoncé(s)</span></div>
    <div class="kpi"><span>Alertes</span><b>${alerts.length}</b><span>${alerts.length ? badge('warn', 'à vérifier') : badge('ok', 'rien à signaler')}</span></div>
  </div>
  ${lastRun && !lastRun.ok ? `<div class="card bad" style="margin-top:12px">${esc(lastRun.error)}</div>` : ''}
  ${lastRun?.ok ? `<p class="mut">${esc(lastRun.mode)} · ${esc(lastRun.summary)}</p>` : ''}
  <form method="post" action="/actions/run" class="actions"><button class="primary">Lancer un passage maintenant</button>
    <span class="mut">Envoie ce qui est dû, même hors de la plage horaire.</span></form>
  <h2>Alertes</h2>${alerts.length ? `<div class="card"><ul>${alerts.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>` : '<div class="card mut">Aucune alerte.</div>'}
  ${plans.map((plan) => `<h2>${esc(plan.site.name)} <span class="mut">· ${plan.properties.map((p) => esc(p.name)).join(', ') || 'aucun logement actif'}</span></h2>
    ${plan.pickups.length ? plan.pickups.map((p) => pickupCard(plan, p, state)).join('') : '<div class="card mut">Aucun départ connu.</div>'}`).join('')}`;
  return page(ctx, 'État', body);
}

// --- Stock -------------------------------------------------------------------------

async function pageStock(env, ctx) {
  const state = await loadState(env).catch(() => null);
  const config = state?.config ?? await loadConfig(env);
  if (!config.sites.length) return page(ctx, 'Stock', '<h1>Stock</h1><div class="card mut">Crée d’abord un <a href="/lieux">lieu</a>.</div>');
  const body = config.sites.map((site) => {
    const plan = state?.plans.find((p) => p.site.id === site.id);
    const s = plan?.stockNow;
    const rows = config.items.map((i) => {
      const live = s
        ? `<td class="n">${s.out[i.key]}</td><td class="n">${s.clean[i.key]}</td><td class="n">${s.reserve[i.key]}</td>
           <td class="n ${s.clean[i.key] - s.reserve[i.key] < 0 ? 'low' : ''}">${s.clean[i.key] - s.reserve[i.key]}</td>`
        : '<td colspan="4" class="mut">—</td>';
      return `<tr><td>${esc(i.label)}</td><td class="n">${num(`q_${i.key}`, site.stock[i.key] ?? 0)}</td>${live}</tr>`;
    }).join('');
    return `<h2>${esc(site.name)}</h2><form method="post" action="/stock?site=${encodeURIComponent(site.id)}" class="card">
      <div class="scroll"><table><tr><th>Article</th><th class="n">Total</th><th class="n">Sorti</th><th class="n">Propre</th><th class="n">Rés.</th><th class="n">Dispo</th></tr>${rows}</table></div>
      <p class="mut">Total : tout le linge du lieu (placard, lits, sale, blanchisserie). Sorti : dans les lits, sale ou à la blanchisserie. Dispo : propre moins la réserve (${site.reserveSets} jeu(x) du plus grand logement).</p>
      <label>Motif de la modification</label><input name="reason" placeholder="Achat de 6 torchons, inventaire du 1er du mois…">
      <div class="actions"><button class="primary">Enregistrer le stock</button></div></form>`;
  }).join('');
  return page(ctx, 'Stock', `<h1>Stock de linge</h1><p class="sub">Un stock par lieu. Mets-le à jour après un achat, une perte ou un inventaire : les dates de retour en dépendent.</p>${state ? '' : '<div class="card warn">Lodgify ne répond pas : colonnes en direct indisponibles.</div>'}${body}`);
}

async function postStock(env, ctx, form) {
  const config = await loadConfig(env);
  const site = config.sites.find((s) => s.id === ctx.url.searchParams.get('site'));
  if (!site) return redirect('/stock', 'Lieu inconnu', 'err');
  const changes = {};
  for (const i of config.items) {
    const v = Number.parseInt(form.get(`q_${i.key}`), 10);
    if (Number.isFinite(v) && v >= 0 && v !== (site.stock[i.key] ?? 0)) {
      changes[i.label] = [site.stock[i.key] ?? 0, v];
      site.stock[i.key] = v;
    }
  }
  if (!Object.keys(changes).length) return redirect('/stock', 'Aucun changement');
  await saveConfig(env, config, { by: ctx.user, what: `Stock ${site.name}`, details: { changes, reason: String(form.get('reason') ?? '').slice(0, 200) } });
  return redirect('/stock', `Stock de ${site.name} enregistré`);
}

// --- Logements -----------------------------------------------------------------------

async function pageProperties(env, ctx) {
  const config = await loadConfig(env);
  let lodgify = [];
  let err = '';
  try { lodgify = await cachedProperties(env); } catch (e) { err = lodgifyErrorText(e.message); }
  const ids = new Set([...lodgify.map((p) => p.id), ...Object.keys(config.properties)]);
  const names = new Map(lodgify.map((p) => [p.id, p.name]));
  const cards = [...ids].map((id) => {
    const p = { ...defaultProperty(), ...(config.properties[id] ?? {}) };
    const name = names.get(id) || p.name || `Logement ${id}`;
    const gone = !names.has(id) && lodgify.length ? badge('warn', 'absent de Lodgify') : '';
    const state = p.enabled && p.siteId ? badge('ok', 'suivi') : badge('info', 'non suivi');
    const options = ['<option value="">— non suivi —</option>',
      ...config.sites.map((s) => `<option value="${esc(s.id)}" ${s.id === p.siteId ? 'selected' : ''}>${esc(s.name)}</option>`)].join('');
    const qty = config.items.map((i) => `<tr><td>${esc(i.label)}</td><td class="mut">${esc(BASES[i.basis])}</td>
      <td class="n">${num(`q_${i.key}`, p.qty[i.key] ?? '', `placeholder="${i.qty}"`)}</td></tr>`).join('');
    return `<form method="post" action="/logements?id=${encodeURIComponent(id)}" class="card">
      <div class="row"><h3>${esc(name)}</h3>${state}${gone}<span class="mut">#${esc(id)}</span></div>
      <input type="hidden" name="name" value="${esc(name)}">
      <div class="fields">
        <div><label>Lieu</label><select name="siteId">${options}</select></div>
        <div><label>Lits doubles</label>${num('bedsDouble', p.bedsDouble)}</div>
        <div><label>Lits simples</label>${num('bedsSingle', p.bedsSingle)}</div>
      </div>
      <label class="inline" style="margin-top:12px"><input type="checkbox" name="enabled" ${p.enabled ? 'checked' : ''}> Suivre ce logement (calcul du linge et annonces)</label>
      <details><summary>Linge par séjour (vide = valeur par défaut de l’article)</summary>
        <div class="scroll"><table><tr><th>Article</th><th>Règle</th><th class="n">Quantité</th></tr>${qty}</table></div></details>
      <div class="actions"><button class="primary">Enregistrer</button></div></form>`;
  }).join('');
  return page(ctx, 'Logements', `<h1>Logements</h1><p class="sub">Liste récupérée depuis Lodgify. Rattache chaque logement à un lieu pour le suivre.</p>
    ${err ? `<div class="card bad">${esc(err)}</div>` : ''}
    ${config.sites.length ? '' : '<div class="card warn">Crée d’abord un <a href="/lieux">lieu</a>.</div>'}${cards || '<div class="card mut">Aucun logement.</div>'}`);
}

async function postProperty(env, ctx, form) {
  const config = await loadConfig(env);
  const id = String(ctx.url.searchParams.get('id') ?? '');
  if (!/^\w{1,40}$/.test(id)) return redirect('/logements', 'Logement inconnu', 'err');
  const qty = {};
  for (const i of config.items) {
    const v = form.get(`q_${i.key}`);
    if (v !== null && v !== '') qty[i.key] = v;
  }
  const siteId = String(form.get('siteId') ?? '');
  config.properties[id] = {
    name: String(form.get('name') ?? ''),
    siteId,
    enabled: form.get('enabled') === 'on' && Boolean(siteId),
    bedsDouble: form.get('bedsDouble'),
    bedsSingle: form.get('bedsSingle'),
    qty,
  };
  await saveConfig(env, config, { by: ctx.user, what: `Logement ${config.properties[id].name || id}`, details: config.properties[id] });
  return redirect('/logements', `${config.properties[id].name || 'Logement'} enregistré`);
}

// --- Lieux ----------------------------------------------------------------------------

function siteForm(site, config) {
  const props = Object.entries(config.properties).filter(([, p]) => p.siteId === site.id);
  const days = [1, 2, 3, 4, 5, 6, 0].map((d) => `<label class="inline"><input type="checkbox" name="wd_${d}" ${site.workdays.includes(d) ? 'checked' : ''}> ${WEEKDAYS[d]}</label>`).join('');
  return `<form method="post" action="/lieux?id=${encodeURIComponent(site.id)}" class="card">
    <div class="row"><h3>${esc(site.name)}</h3><span class="mut">${props.length} logement(s) rattaché(s)</span></div>
    <div class="fields">
      <div><label>Nom du lieu (apparaît dans les mails)</label><input name="name" value="${esc(site.name)}" required></div>
      <div><label>Mail(s) de la blanchisserie</label><input name="to" value="${esc(site.laundry.to.join(', '))}" placeholder="contact@blanchisserie.fr"></div>
      <div><label>Copie à</label><input name="cc" value="${esc(site.laundry.cc.join(', '))}"></div>
      <div><label>Formule d’appel</label><input name="greeting" value="${esc(site.laundry.greeting)}"></div>
      <div><label>Signature</label><input name="signature" value="${esc(site.laundry.signature)}"></div>
      <div><label>SMS en plus (numéro +33…, facultatif)</label><input name="smsTo" value="${esc(site.laundry.smsTo)}"></div>
      <div><label>Expéditeur SMS Brevo (11 car. max)</label><input name="smsSender" value="${esc(site.laundry.smsSender)}"></div>
    </div>
    <label>Jours ouvrés de la blanchisserie</label><div>${days}</div>
    <label class="inline"><input type="checkbox" name="publicHolidays" ${site.publicHolidays ? 'checked' : ''}> Exclure les jours fériés français</label>
    <div class="fields">
      <div><label>Préavis (jours ouvrés avant le ramassage)</label>${num('noticeDays', site.noticeDays)}</div>
      <div><label>Linge sale : attente maximale (jours)</label>${num('dirtyMaxDays', site.dirtyMaxDays)}</div>
      <div><label>Réserve de sécurité (jeux complets)</label>${num('reserveSets', site.reserveSets)}</div>
    </div>
    <div class="actions"><button class="primary">Enregistrer</button>
      <button class="danger" formaction="/lieux/supprimer?id=${encodeURIComponent(site.id)}" ${props.length ? 'disabled title="Détache d’abord ses logements"' : ''}>Supprimer</button></div>
  </form>`;
}

async function pageSites(env, ctx) {
  const config = await loadConfig(env);
  return page(ctx, 'Lieux', `<h1>Lieux</h1><p class="sub">Un lieu = une adresse : un stock de linge, une blanchisserie, des ramassages communs à ses logements.</p>
    ${config.sites.map((s) => siteForm(s, config)).join('')}
    <form method="post" action="/lieux/nouveau" class="card"><h3>Nouveau lieu</h3><label>Nom</label><input name="name" required placeholder="Gîte des Pins">
      <div class="actions"><button class="primary">Créer</button></div></form>`);
}

async function postSite(env, ctx, form) {
  const config = await loadConfig(env);
  const site = config.sites.find((s) => s.id === ctx.url.searchParams.get('id'));
  if (!site) return redirect('/lieux', 'Lieu inconnu', 'err');
  Object.assign(site, {
    name: form.get('name'),
    workdays: [0, 1, 2, 3, 4, 5, 6].filter((d) => form.get(`wd_${d}`) === 'on'),
    publicHolidays: form.get('publicHolidays') === 'on',
    noticeDays: form.get('noticeDays'),
    dirtyMaxDays: form.get('dirtyMaxDays'),
    reserveSets: form.get('reserveSets'),
  });
  site.laundry = {
    to: emails(form.get('to')),
    cc: emails(form.get('cc')),
    greeting: form.get('greeting'),
    signature: form.get('signature'),
    smsTo: form.get('smsTo'),
    smsSender: form.get('smsSender'),
  };
  if (!site.workdays.length) return redirect('/lieux', 'Au moins un jour ouvré est nécessaire', 'err');
  await saveConfig(env, config, { by: ctx.user, what: `Lieu ${site.name}`, details: { ...site, stock: undefined } });
  return redirect('/lieux', `${site.name} enregistré`);
}

async function postNewSite(env, ctx, form) {
  const config = await loadConfig(env);
  const name = String(form.get('name') ?? '').trim();
  let id = slug(name) || 'lieu';
  while (config.sites.some((s) => s.id === id)) id = `${id}-2`;
  config.sites.push(defaultSite(id, name || 'Lieu'));
  await saveConfig(env, config, { by: ctx.user, what: `Création du lieu ${name}` });
  return redirect('/lieux', `${name} créé`);
}

async function postDeleteSite(env, ctx) {
  const config = await loadConfig(env);
  const id = ctx.url.searchParams.get('id');
  if (Object.values(config.properties).some((p) => p.siteId === id)) return redirect('/lieux', 'Détache d’abord ses logements', 'err');
  const site = config.sites.find((s) => s.id === id);
  config.sites = config.sites.filter((s) => s.id !== id);
  await saveConfig(env, config, { by: ctx.user, what: `Suppression du lieu ${site?.name ?? id}` });
  return redirect('/lieux', 'Lieu supprimé');
}

// --- Articles -------------------------------------------------------------------------

async function pageItems(env, ctx) {
  const config = await loadConfig(env);
  const bases = (sel) => Object.entries(BASES).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(v)}</option>`).join('');
  const rows = config.items.map((i) => `<tr>
    <td><input name="label_${esc(i.key)}" value="${esc(i.label)}"></td>
    <td><select name="basis_${esc(i.key)}">${bases(i.basis)}</select></td>
    <td class="n">${num(`qty_${i.key}`, i.qty)}</td>
    <td><label class="inline"><input type="checkbox" name="del_${esc(i.key)}"> retirer</label></td></tr>`).join('');
  return page(ctx, 'Articles', `<h1>Articles de linge</h1>
    <p class="sub">Chaque article se calcule par lit double, par lit simple, par lit, par voyageur ou par séjour. La quantité est la valeur par défaut, modifiable logement par logement.</p>
    <form method="post" action="/articles" class="card"><div class="scroll"><table>
      <tr><th>Libellé</th><th>Règle</th><th class="n">Quantité</th><th></th></tr>${rows}
      <tr><td><input name="new_label" placeholder="Nouvel article (ex. Serviette de plage)"></td><td><select name="new_basis">${bases('guest')}</select></td>
        <td class="n">${num('new_qty', 1)}</td><td class="mut">ajout</td></tr></table></div>
      <p class="mut">Retirer un article le supprime aussi du stock et des quantités par logement.</p>
      <div class="actions"><button class="primary">Enregistrer</button></div></form>`);
}

async function postItems(env, ctx, form) {
  const config = await loadConfig(env);
  config.items = config.items
    .filter((i) => form.get(`del_${i.key}`) !== 'on')
    .map((i) => ({ ...i, label: form.get(`label_${i.key}`) ?? i.label, basis: form.get(`basis_${i.key}`) ?? i.basis, qty: form.get(`qty_${i.key}`) ?? i.qty }));
  const label = String(form.get('new_label') ?? '').trim();
  if (label) {
    let key = slug(label);
    while (config.items.some((i) => i.key === key)) key = `${key}-2`;
    config.items.push({ key, label, basis: form.get('new_basis'), qty: form.get('new_qty') });
  }
  await saveConfig(env, config, { by: ctx.user, what: 'Articles', details: config.items });
  return redirect('/articles', 'Articles enregistrés');
}

// --- Calculs ------------------------------------------------------------------------------

const EXAMPLES = [
  [1, 0, 0], [2, 0, 0], [2, 1, 0], [2, 2, 0], [2, 0, 1], [3, 0, 0], [4, 0, 0], [4, 2, 0], [6, 0, 0],
];

function beds(setup) {
  const parts = [];
  if (setup.doubles) parts.push(`${setup.doubles} double${setup.doubles > 1 ? 's' : ''}`);
  if (setup.singles) parts.push(`${setup.singles} simple${setup.singles > 1 ? 's' : ''}`);
  if (setup.sofa) parts.push('canapé');
  return parts.join(' + ') || '—';
}

function who([a, c, i]) {
  const parts = [`${a} adulte${a > 1 ? 's' : ''}`];
  if (c) parts.push(`${c} enfant${c > 1 ? 's' : ''}`);
  if (i) parts.push(`${i} bébé${i > 1 ? 's' : ''}`);
  return parts.join(' + ');
}

async function pageCalc(env, ctx) {
  const config = await loadConfig(env);
  const c = config.calc;
  const q = ctx.url.searchParams;
  const props = Object.entries(config.properties).map(([id, p]) => ({ id, ...p, name: p.name || `Logement ${id}` }));
  const custom = { id: '_', name: 'Logement personnalisé', bedsDouble: int(q.get('d'), 2), bedsSingle: int(q.get('s'), 4), qty: {} };
  const chosen = props.find((p) => p.id === q.get('logement')) ?? (q.get('logement') === '_' ? custom : props.find((p) => p.enabled) ?? props[0] ?? custom);
  const capacity = 2 * chosen.bedsDouble + chosen.bedsSingle;
  const rows = EXAMPLES.filter(([a, ch]) => a + ch <= capacity + 2);
  if (!rows.some(([a, ch]) => a + ch === capacity)) rows.push([capacity, 0, 0]);
  const tested = q.get('a') ? [int(q.get('a'), 2, 0, 40), int(q.get('e'), 0, 0, 40), int(q.get('b'), 0, 0, 10)] : null;
  const line = (comp, label = who(comp), mark = false) => {
    const setup = staySetup({ adults: comp[0], children: comp[1], infants: comp[2] }, chosen, c);
    const linen = itemLines(stayItems(setup, chosen, config.items), config.items);
    return `<tr${mark ? ' class="info"' : ''}><td>${esc(label)}${setup.assumed ? '<br><span class="mut">nombre inconnu</span>' : ''}</td><td>${esc(beds(setup))}</td>
      <td class="mut">${esc(linen.join(' ; ') || '—')}</td></tr>`;
  };
  const table = [tested ? line(tested, `${who(tested)} (test)`, true) : '', ...rows.map((r) => line(r)), line([0, 0, 0], 'Voyageurs inconnus')].join('');
  const opts = [...props.map((p) => `<option value="${esc(p.id)}" ${p.id === chosen.id ? 'selected' : ''}>${esc(p.name)} (${p.bedsDouble} doubles, ${p.bedsSingle} simples)</option>`),
    `<option value="_" ${chosen.id === '_' ? 'selected' : ''}>Autre configuration de lits…</option>`].join('');
  const radio = (name, map, value) => Object.entries(map).map(([k, label]) =>
    `<label class="inline"><input type="radio" name="${name}" value="${k}" ${value === k ? 'checked' : ''}> ${esc(label)}</label>`).join('<br>');
  return page(ctx, 'Calculs', `<h1>Calculs du linge</h1>
    <p class="sub">Comment les voyageurs d’une réservation sont répartis dans les lits. Le linge de chaque séjour en découle, avec les règles de la page <a href="/articles">Articles</a> et les quantités propres à chaque logement.</p>
    <form method="post" action="/calculs" class="card"><h3>Règles de répartition</h3>
      <label class="inline" style="margin-top:12px"><input type="checkbox" name="pairAdults" ${c.pairAdults ? 'checked' : ''}> Les adultes dorment par deux dans les lits doubles</label><br>
      <label class="inline"><input type="checkbox" name="smallGroupOneDouble" ${c.smallGroupOneDouble ? 'checked' : ''}> Une ou deux personnes n’occupent qu’un lit double (même un adulte et un enfant)</label>
      <label>Personnes restantes (enfants, adulte seul, surplus) : d’abord les…</label>${radio('fillOrder', FILL_ORDERS, c.fillOrder)}
      <p class="mut" style="margin:6px 0 0">S’il manque encore des lits : canapé-lit (article « par canapé-lit utilisé » dans Articles pour en compter le linge).</p>
      <label>Bébés</label>${radio('infants', INFANT_MODES, c.infants)}
      <label>Nombre de voyageurs inconnu (blocage, canal qui ne le transmet pas)</label>
      <div class="row">${num('unknownGuests', c.unknownGuests, 'max="40"')}<span class="mut">adulte(s) — 0 = logement plein, tous les lits faits (prudent)</span></div>
      <div class="actions"><button class="primary">Enregistrer</button><button name="reset" value="1">Revenir aux valeurs par défaut</button></div></form>
    <h2>Simulation</h2>
    <form method="get" action="/calculs" class="card"><div class="fields">
      <div><label>Logement</label><select name="logement">${opts}</select></div>
      ${chosen.id === '_' ? `<div><label>Lits doubles</label>${num('d', chosen.bedsDouble, 'max="20"')}</div><div><label>Lits simples</label>${num('s', chosen.bedsSingle, 'max="30"')}</div>` : ''}
      <div><label>Tester : adultes</label>${num('a', tested?.[0] ?? '', 'max="40"')}</div>
      <div><label>enfants</label>${num('e', tested?.[1] ?? '', 'max="40"')}</div>
      <div><label>bébés</label>${num('b', tested?.[2] ?? '', 'max="10"')}</div>
    </div><div class="actions"><button>Calculer</button></div></form>
    <div class="card scroll"><p class="mut" style="margin:0 0 6px">${esc(chosen.name)} : ${chosen.bedsDouble} lits doubles, ${chosen.bedsSingle} lits simples, capacité ${capacity} personnes. Règles enregistrées.</p>
      <table><tr><th>Voyageurs</th><th>Lits utilisés</th><th>Linge du séjour</th></tr>${table}</table></div>`);
}

async function postCalc(env, ctx, form) {
  const config = await loadConfig(env);
  config.calc = form.get('reset') ? {} : {
    pairAdults: form.get('pairAdults') === 'on',
    smallGroupOneDouble: form.get('smallGroupOneDouble') === 'on',
    fillOrder: form.get('fillOrder'),
    infants: form.get('infants'),
    unknownGuests: form.get('unknownGuests'),
  };
  await saveConfig(env, config, { by: ctx.user, what: 'Règles de calcul', details: config.calc });
  return redirect('/calculs', form.get('reset') ? 'Règles par défaut rétablies' : 'Règles enregistrées');
}

const int = (v, d, min = 0, max = 99) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};

// --- Calendrier -------------------------------------------------------------------------

async function pageCalendar(env, ctx, created = null) {
  const tz = env.TZ || 'Europe/Paris';
  const [config, tokens] = await Promise.all([loadConfig(env), listTokens(env)]);
  const scopeName = (scope) => (scope === 'all' ? 'Tous les lieux' : config.sites.find((s) => s.id === scope)?.name ?? `${scope} (lieu supprimé)`);
  const rows = tokens.map((t) => `<tr><td>${esc(t.label)}</td><td>${esc(scopeName(t.scope))}</td>
    <td class="mut">${esc(dt(t.createdAt, tz))}<br>${esc(t.createdBy ?? '')}</td><td class="mut">${t.lastUsedAt ? esc(dt(t.lastUsedAt, tz)) : 'jamais'}</td>
    <td><form method="post" action="/calendrier/revoquer?id=${esc(t.id)}"><button class="danger">Révoquer</button></form></td></tr>`).join('');
  const options = ['<option value="all">Tous les lieux</option>', ...config.sites.map((s) => `<option value="${esc(s.id)}">${esc(s.name)}</option>`)].join('');
  const fresh = created ? (() => {
    const https = `${ctx.url.origin}/calendrier/${created.token}.ics`;
    const webcal = https.replace(/^https:/, 'webcal:');
    return `<div class="card ok"><h3>Abonnement « ${esc(created.record.label)} » créé</h3>
      <p>Copie cette adresse maintenant : elle ne sera plus jamais affichée (seule son empreinte est conservée).</p>
      <pre style="word-break:break-all">${esc(https)}</pre>
      <div class="actions"><a href="${esc(webcal)}"><button type="button" class="primary">S’abonner sur cet appareil</button></a></div>
      <p class="mut">iPhone : Réglages → Calendrier → Comptes → Ajouter un compte → Autre → Calendrier avec abonnement. Infomaniak, Google, Outlook : « Ajouter un calendrier par URL ».</p></div>`;
  })() : '';
  return page(ctx, 'Calendrier', `<h1>Calendrier par abonnement</h1>
    <p class="sub">Ramassages, dates limites de retour du linge propre et annonces prévues, dans n'importe quel agenda. Une adresse par abonné, révocable à tout moment. L'agenda relit l'abonnement à son rythme (environ toutes les heures sur iPhone, beaucoup moins souvent sur Google).</p>
    ${fresh}
    <h2>Abonnements</h2>${tokens.length ? `<div class="card scroll"><table><tr><th>Nom</th><th>Lieux</th><th>Créé</th><th>Dernière lecture</th><th></th></tr>${rows}</table></div>` : '<div class="card mut">Aucun abonnement.</div>'}
    <form method="post" action="/calendrier/nouveau" class="card"><h3>Nouvel abonnement</h3>
      <div class="fields"><div><label>Nom (pour s’y retrouver)</label><input name="label" placeholder="Mon iPhone, agenda partagé…" required></div>
      <div><label>Lieux</label><select name="scope">${options}</select></div></div>
      <div class="actions"><button class="primary">Créer l’adresse</button></div></form>`);
}

async function postNewToken(env, ctx, form) {
  const config = await loadConfig(env);
  const scope = String(form.get('scope') ?? 'all');
  if (scope !== 'all' && !config.sites.some((s) => s.id === scope)) return redirect('/calendrier', 'Lieu inconnu', 'err');
  const created = await createToken(env, { label: form.get('label'), scope, by: ctx.user });
  await saveConfig(env, config, { by: ctx.user, what: `Abonnement calendrier créé : ${created.record.label}` });
  return pageCalendar(env, ctx, created);
}

async function postRevokeToken(env, ctx) {
  const found = await revokeToken(env, String(ctx.url.searchParams.get('id') ?? ''));
  if (!found) return redirect('/calendrier', 'Abonnement inconnu', 'err');
  await saveConfig(env, await loadConfig(env), { by: ctx.user, what: `Abonnement calendrier révoqué : ${found.label}` });
  return redirect('/calendrier', `Abonnement « ${found.label} » révoqué`);
}

// --- Réglages généraux ------------------------------------------------------------------

async function pageSettings(env, ctx) {
  const { general: g } = await loadConfig(env);
  return page(ctx, 'Réglages', `<h1>Réglages généraux</h1>
    <form method="post" action="/reglages" class="card"><div class="fields">
      <div><label>Adresse d’expédition (domaine authentifié chez Brevo)</label><input name="mailFrom" value="${esc(g.mailFrom)}" required></div>
      <div><label>Nom d’expéditeur</label><input name="mailFromName" value="${esc(g.mailFromName)}"></div>
      <div><label>Alertes (« point à vérifier ») envoyées à</label><input name="alertTo" value="${esc(g.alertTo.join(', '))}"></div>
      <div><label>Annonces à partir de (heure)</label>${num('sendFrom', g.sendFrom, 'max="23"')}</div>
      <div><label>Annonces jusqu’à (heure, exclue)</label>${num('sendUntil', g.sendUntil, 'max="24"')}</div>
    </div>
    <label class="inline" style="margin-top:12px"><input type="checkbox" name="includeTentative" ${g.includeTentative ? 'checked' : ''}> Compter aussi les réservations provisoires (tentative)</label>
    <div class="actions"><button class="primary">Enregistrer</button></div></form>`);
}

async function postSettings(env, ctx, form) {
  const config = await loadConfig(env);
  config.general = {
    mailFrom: form.get('mailFrom'),
    mailFromName: form.get('mailFromName'),
    alertTo: emails(form.get('alertTo')),
    sendFrom: form.get('sendFrom'),
    sendUntil: form.get('sendUntil'),
    includeTentative: form.get('includeTentative') === 'on',
  };
  await saveConfig(env, config, { by: ctx.user, what: 'Réglages généraux', details: config.general });
  return redirect('/reglages', 'Réglages enregistrés');
}

// --- Journal ------------------------------------------------------------------------------

async function pageJournal(env, ctx) {
  const tz = env.TZ || 'Europe/Paris';
  const [log, configLog] = await Promise.all([loadLog(env), loadConfigLog(env)]);
  const kinds = { annonce: 'ok', correctif: 'info', annulation: 'warn', alerte: 'bad' };
  const sent = log.length ? log.map((e) => `<div class="card"><div class="row">${badge(kinds[e.kind] ?? 'info', e.kind)}
    <span class="mut">${esc(dt(e.at, tz))}${e.siteName ? ` · ${esc(e.siteName)}` : ''} · ${esc((e.to || []).join(', '))}</span></div>
    <details><summary>${esc(e.subject)}</summary><pre>${esc(e.text)}</pre></details></div>`).join('') : '<div class="card mut">Aucun envoi.</div>';
  const changes = configLog.length ? `<div class="card scroll"><table><tr><th>Date</th><th>Par</th><th>Modification</th></tr>
    ${configLog.map((c) => `<tr><td>${esc(dt(c.at, tz))}</td><td>${esc(c.by)}</td><td>${esc(c.what)}${c.details?.changes
      ? `<br><span class="mut">${Object.entries(c.details.changes).map(([k, [a, b]]) => `${esc(k)} : ${a} → ${b}`).join(' · ')}${c.details.reason ? ` — ${esc(c.details.reason)}` : ''}</span>` : ''}</td></tr>`).join('')}
    </table></div>` : '<div class="card mut">Aucune modification.</div>';
  return page(ctx, 'Journal', `<h1>Journal</h1><h2>Envois (90 jours)</h2>${sent}<h2>Modifications de configuration</h2>${changes}`);
}

// --- Actions ---------------------------------------------------------------------------------

async function postRun(env, ctx) {
  try {
    const report = await tracked(env, `manuel (${ctx.user})`, new Date(), { force: true });
    const n = report.sites.reduce((s, x) => s + x.announced.length + x.corrected.length + x.cancelled.length, 0);
    return redirect('/', n ? `${n} envoi(s) effectué(s)` : 'Passage effectué, rien à envoyer');
  } catch (err) {
    return redirect('/', err.message, 'err');
  }
}

async function postForget(env, ctx, form) {
  const key = String(form.get('key') ?? '');
  if (!/^[\w-]+:\d{4}-\d{2}-\d{2}$/.test(key)) return redirect('/', 'Ramassage inconnu', 'err');
  await forgetPickups(env, [key]);
  await saveConfig(env, await loadConfig(env), { by: ctx.user, what: `Annonce oubliée : ${key}` });
  return redirect('/', 'Annonce oubliée : le ramassage sera réannoncé au prochain passage');
}

// --- Routage ---------------------------------------------------------------------------------

export const DEFAULT_DOCS_URL = 'https://github.com/kemathy/lodgify-blanchisserie/blob/main/docs/utilisateur.md';

export async function handleUi(request, env, _workerCtx, baseCtx) {
  const ctx = { ...baseCtx, docsUrl: env.DOCS_URL || DEFAULT_DOCS_URL };
  const route = `${request.method} ${ctx.url.pathname}`;
  const form = request.method === 'POST' ? await request.formData().catch(() => new FormData()) : null;
  if (form) await clearCalendarCache(env).catch(() => {});
  switch (route) {
    case 'GET /': return pageState(env, ctx);
    case 'GET /stock': return pageStock(env, ctx);
    case 'POST /stock': return postStock(env, ctx, form);
    case 'GET /logements': return pageProperties(env, ctx);
    case 'POST /logements': return postProperty(env, ctx, form);
    case 'GET /lieux': return pageSites(env, ctx);
    case 'POST /lieux': return postSite(env, ctx, form);
    case 'POST /lieux/nouveau': return postNewSite(env, ctx, form);
    case 'POST /lieux/supprimer': return postDeleteSite(env, ctx);
    case 'GET /articles': return pageItems(env, ctx);
    case 'POST /articles': return postItems(env, ctx, form);
    case 'GET /calculs': return pageCalc(env, ctx);
    case 'POST /calculs': return postCalc(env, ctx, form);
    case 'GET /calendrier': return pageCalendar(env, ctx);
    case 'POST /calendrier/nouveau': return postNewToken(env, ctx, form);
    case 'POST /calendrier/revoquer': return postRevokeToken(env, ctx);
    case 'GET /reglages': return pageSettings(env, ctx);
    case 'POST /reglages': return postSettings(env, ctx, form);
    case 'GET /journal': return pageJournal(env, ctx);
    case 'POST /actions/run': return postRun(env, ctx);
    case 'POST /actions/forget': return postForget(env, ctx, form);
    case 'GET /api/plan':
      return new Response(JSON.stringify(await runPipeline(env, { dryRun: true }), null, 2), {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    default:
      return page(ctx, 'Introuvable', '<h1>Page introuvable</h1>');
  }
}

