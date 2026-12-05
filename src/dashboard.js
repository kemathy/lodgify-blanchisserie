// Page d'état : dernier passage, alertes, stock, prochains ramassages avec le
// contenu exact des mails, historique des envois. HTML autonome, sans script.

import { esc, formatDay } from './linen.js';
import { ITEMS, renderPickups } from './planning.js';

const CSS = `
:root{color-scheme:light dark;--bg:#f6f5f2;--card:#fff;--txt:#1f1e1c;--mut:#6b6a66;--line:#e4e2dc;
--ok:#2f7d32;--okbg:#e7f3e8;--warn:#8a5a00;--warnbg:#fbefd9;--bad:#a12a2a;--badbg:#f9e3e3;--info:#1f5fa8;--infobg:#e3eefa}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--card:#1f1f1e;--txt:#ecebe8;--mut:#a3a29d;--line:#33322f;
--ok:#8fd694;--okbg:#1d3320;--warn:#f0c46c;--warnbg:#3a2e14;--bad:#f29a9a;--badbg:#3b1d1d;--info:#9cc4f2;--infobg:#17283c}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--txt);font:15px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:820px;margin:0 auto;padding:20px 16px 48px}h1{font-size:22px;font-weight:600;margin:0 0 2px}
h2{font-size:17px;font-weight:600;margin:28px 0 10px}.sub{color:var(--mut);font-size:13px;margin:0 0 16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;margin:0 0 12px}
.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:10px}
.kpi{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 14px}.kpi b{display:block;font-size:20px;font-weight:600}
.kpi span{color:var(--mut);font-size:13px}.badge{display:inline-block;font-size:12px;font-weight:600;padding:3px 9px;border-radius:999px}
.ok{background:var(--okbg);color:var(--ok)}.warn{background:var(--warnbg);color:var(--warn)}.bad{background:var(--badbg);color:var(--bad)}
.info{background:var(--infobg);color:var(--info)}.mut{color:var(--mut);font-size:13px}ul{margin:6px 0;padding-left:20px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:6px 6px;border-bottom:1px solid var(--line)}
th{color:var(--mut);font-weight:500;font-size:12px}td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}
details{margin-top:10px}summary{cursor:pointer;color:var(--info);font-size:14px}
pre{white-space:pre-wrap;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px 12px;font:13px/1.5 ui-monospace,Menlo,monospace;margin:8px 0 0}
.low{color:var(--bad);font-weight:600}`;

function badge(cls, text) {
  return `<span class="badge ${cls}">${esc(text)}</span>`;
}

function dt(iso, tz) {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('fr-FR', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

function status(p, today) {
  if (p.announced) return badge('ok', 'Annoncé');
  if (p.notifyBy <= today) return badge('warn', 'À annoncer au prochain passage');
  return badge('info', `Annonce prévue le ${formatDay(p.notifyBy)}`);
}

/**
 * @param d { cfg, today, now, pickups, shortages, stockNow, registry, lastRun, log, msgOpts }
 */
export function renderDashboard(d) {
  const { cfg, today, pickups, shortages, stockNow, registry, lastRun, log, msgOpts } = d;
  const tz = cfg.tz;
  const label = cfg.propertyLabel || 'Logement';

  const lastOk = lastRun?.ok;
  const health = !lastRun
    ? badge('info', 'Aucun passage enregistré')
    : lastOk ? badge('ok', 'Dernier passage OK') : badge('bad', 'Dernier passage en échec');

  const next = pickups.find((p) => p.date >= today);
  const alerts = [...new Set([...pickups.flatMap((p) => p.warnings), ...shortages])];

  const kpis = `
  <div class="grid">
    <div class="kpi"><span>Dernier passage</span><b>${esc(lastRun ? dt(lastRun.at, tz) : '—')}</b><span>${health}</span></div>
    <div class="kpi"><span>Prochain ramassage</span><b>${next ? esc(formatDay(next.date)) : '—'}</b><span>${next ? status(next, today) : 'aucun départ connu'}</span></div>
    <div class="kpi"><span>Ramassages prévus</span><b>${pickups.length}</b><span>${pickups.filter((p) => p.announced).length} déjà annoncé(s)</span></div>
    <div class="kpi"><span>Alertes</span><b>${alerts.length}</b><span>${alerts.length ? badge('warn', 'à vérifier') : badge('ok', 'rien à signaler')}</span></div>
  </div>`;

  const lastRunCard = lastRun
    ? `<div class="card"><div class="row">${health}<span class="mut">${esc(dt(lastRun.at, tz))} · ${esc(lastRun.mode)}</span></div>
       <p class="mut" style="margin:8px 0 0">${esc(lastRun.summary || '')}</p>
       ${lastRun.error ? `<pre>${esc(lastRun.error)}</pre>` : ''}</div>`
    : '';

  const alertsCard = alerts.length
    ? `<div class="card"><ul>${alerts.map((a) => `<li>${esc(a)}</li>`).join('')}</ul></div>`
    : '<div class="card mut">Aucune alerte.</div>';

  const stockRows = ITEMS.filter(([k]) => stockNow.total[k] > 0).map(([k, lbl]) => {
    const usable = stockNow.clean[k] - stockNow.reserve[k];
    return `<tr><td>${esc(lbl.replace(/\(s\)/g, 's'))}</td><td class="n">${stockNow.total[k]}</td>
      <td class="n">${stockNow.out[k]}</td><td class="n">${stockNow.clean[k]}</td><td class="n">${stockNow.reserve[k]}</td>
      <td class="n ${usable < 0 ? 'low' : ''}">${usable}</td></tr>`;
  }).join('');
  const stockCard = `<div class="card" style="overflow-x:auto"><table>
    <tr><th>Article</th><th class="n">Total</th><th class="n">Sorti</th><th class="n">Propre</th><th class="n">Rés.</th><th class="n">Dispo</th></tr>${stockRows}</table>
    <p class="mut" style="margin:8px 0 0">Sorti : dans les lits, sale en attente ou à la blanchisserie (retour supposé à la date limite annoncée). Dispo : propre moins la réserve.</p></div>`;

  const pickupCards = pickups.length
    ? pickups.map((p) => {
      const msg = p.departures.length ? renderPickups([p], msgOpts) : null;
      const reg = registry.get(p.date);
      const back = p.returnBy
        ? `au plus tard le <b>${esc(formatDay(p.returnBy))}</b> (arrivée de ${p.returnFor.kits.guests} pers.)`
        : 'sans urgence';
      return `<div class="card">
        <div class="row"><b style="font-size:16px">Ramassage du ${esc(formatDay(p.date))}</b>${status(p, today)}</div>
        <p class="mut" style="margin:4px 0 8px">${reg ? `annoncé le ${esc(dt(reg.notifiedAt, tz))}` : `annonce le ${esc(formatDay(p.notifyBy))} à ${cfg.runHour} h`}</p>
        <div><b>Départs :</b> ${p.departures.map((s) => `${esc(formatDay(s.departure))} (${s.kits.guests} pers.${s.kits.assumed ? ', inconnu' : ''})`).join(', ') || '<span class="low">aucun (annulation à envoyer)</span>'}</div>
        <div><b>Retour du propre :</b> ${back}</div>
        ${p.warnings.length ? `<ul>${p.warnings.map((w) => `<li class="low">${esc(w)}</li>`).join('')}</ul>` : ''}
        ${msg ? `<details><summary>Contenu du mail${p.announced ? ' (version actuelle)' : ''}</summary>
          <p class="mut" style="margin:8px 0 0"><b>Objet :</b> ${esc(msg.subject)}</p><pre>${esc(msg.text)}</pre></details>` : ''}
      </div>`;
    }).join('')
    : '<div class="card mut">Aucun départ connu pour l’instant.</div>';

  const logCards = log.length
    ? log.map((e) => `<div class="card"><div class="row">${badge(e.kind === 'annonce' ? 'ok' : e.kind === 'alerte' ? 'warn' : 'info', e.kind)}
        <span class="mut">${esc(dt(e.at, tz))} · ${esc((e.to || []).join(', '))}</span></div>
        <details><summary>${esc(e.subject)}</summary><pre>${esc(e.text)}</pre></details></div>`).join('')
    : '<div class="card mut">Aucun envoi pour l’instant.</div>';

  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Blanchisserie – ${esc(label)}</title><style>${CSS}</style></head><body><main>
<h1>Blanchisserie – ${esc(label)}</h1>
<p class="sub">État au ${esc(dt(d.now.toISOString(), tz))} · passage quotidien à ${cfg.runHour} h · linge sale ${cfg.plan.dirtyMaxDays} j max · préavis ${cfg.rules.noticeDays} j ouvrés</p>
${kpis}
<h2>Dernier passage</h2>${lastRunCard || '<div class="card mut">Le Worker n’a pas encore tourné.</div>'}
<h2>Alertes</h2>${alertsCard}
<h2>Prochains ramassages</h2>${pickupCards}
<h2>Stock de linge</h2>${stockCard}
<h2>Historique des envois</h2>${logCards}
</main></body></html>`;
}
