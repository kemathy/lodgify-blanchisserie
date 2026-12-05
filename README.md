# lodgify-blanchisserie

Worker Cloudflare qui prévient automatiquement une **blanchisserie** à chaque
départ de voyageurs d'un logement géré dans **Lodgify** : linge sale à
récupérer, ramassages regroupés au mieux, et date limite de retour du linge
propre calculée à partir du stock.

- Gratuit (offre gratuite de Cloudflare Workers, de Brevo et de healthchecks.io).
- Aucune infrastructure à héberger, aucune base de données à entretenir.
- Correctif ou annulation envoyés automatiquement si une réservation déjà
  annoncée change.
- Filet de sécurité : si le Worker ne tourne pas ou échoue, healthchecks.io
  te prévient et tu traites à la main.

## Fonctionnement

Chaque jour à **9 h (heure de Paris)**, le Worker :

1. lit les réservations Lodgify (séjours en cours, à venir, départs des 3
   derniers jours) ;
2. **regroupe les départs en ramassages** : le linge sale n'attend jamais plus
   de `DIRTY_MAX_DAYS` jours (3 par défaut) au logement, et chaque ramassage
   est placé le plus tôt possible (premier jour ouvré après le dernier départ
   du groupe). Un départ le vendredi et un autre le dimanche donnent donc un
   seul ramassage le lundi ;
3. **calcule, grâce au stock de linge, la date limite de retour** du linge
   propre de chaque ramassage : le dernier jour ouvré avant la première
   préparation de lits que le stock, réserve de sécurité déduite, ne
   couvrirait plus. Sinon : « sans urgence ». La blanchisserie regroupe ses
   retours comme elle l'entend avant cette date ;
4. si c'est un jour ouvré, annonce en **un seul mail** les ramassages dont le
   **préavis** (`NOTICE_DAYS` jours ouvrés avant le ramassage) est atteint ;
5. compare les ramassages déjà annoncés à la situation du jour : **correctif**
   si le linge à récupérer change ou si le retour devient plus urgent,
   **annulation** si tous ses départs ont disparu ;
6. t'envoie un mail « ⚠️ point à vérifier » (`ALERT_TO`) en cas de nombre de
   voyageurs inconnu, de retour impossible à temps ou de **stock insuffisant** ;
7. envoie un signal à healthchecks.io (`/start`, puis succès ou `/fail`).

Avec les **webhooks Lodgify** branchés (étape 6), le même traitement se relance
à chaque changement de réservation : correctifs immédiats, et ramassage d'une
réservation de dernière minute annoncé dans la journée (entre 9 h et 19 h,
sinon le lendemain matin).

### Exemples (lundi → vendredi, préavis 2 jours ouvrés, sale 3 jours maximum)

| Départs | Ramassage | Annoncé le |
|---|---|---|
| Vendredi + dimanche | Lundi (un seul passage) | Jeudi |
| Samedi | Lundi | Jeudi |
| Mercredi + dimanche suivant | Mercredi, puis lundi | Lundi, puis jeudi |

Les jours fériés français (calculés automatiquement, Pâques compris) comptent
comme le week-end.

### Linge et stock

Par séjour : adultes **par deux dans les lits doubles** (parure, drap housse,
taie de traversin), enfants et adulte resté seul dans les **lits simples**
(parure, drap housse), surplus vers les doubles libres puis le canapé ; une ou
deux personnes occupent un seul lit double ; **bébés exclus**. Une grande et
une petite serviette par voyageur, `BATH_MATS` tapis de bain,
`TEA_TOWELS_PER_STAY` torchons et `HAND_TOWELS_PER_STAY` serviettes à mains.

Le linge propre sort du stock **le jour du départ précédent** (lits refaits
après le ménage), ou le jour de l'arrivée s'il n'y a pas de séjour juste avant.
`RESERVE_SETS` jeux complets restent toujours en réserve. Hypothèse prudente :
chaque lot revient au plus tard à sa date limite.

Le nombre de voyageurs est lu dans `guest_breakdown`. S'il est inconnu
(blocage propriétaire, canal qui ne le transmet pas), la capacité maximale est
retenue et une alerte part.

### Exemple de mail

```
Bonjour Madame,

RAMASSAGE le lundi 7 décembre (linge des départs du vendredi 4 décembre et dimanche 6 décembre)
Linge à récupérer : 3 parure(s) lit double ; 3 drap(s) housse lit double ; 3 taie(s) de traversin ; 2 parure(s) lit simple ; 2 drap(s) housse lit simple ; 8 grande(s) serviette(s) ; 8 petite(s) serviette(s) ; 2 tapis de bain ; 6 torchon(s).
Retour du linge propre : au plus tard le vendredi 11 décembre au matin (arrivée de 2 pers.).

Merci et bonne journée,
Signature
```

## Mise en service

Prérequis : Node.js 20+ sur ton poste.

### 1. Brevo (envoi des mails)

1. Crée un compte gratuit sur [brevo.com](https://www.brevo.com).
2. **Expéditeurs, domaines → Domaines** : ajoute ton domaine et crée chez ton
   hébergeur DNS les enregistrements proposés (DKIM, DMARC). Sans ça, les
   mails risquent de finir en spam.
3. **SMTP & API → Clés API** : crée une clé.

### 2. healthchecks.io (filet de sécurité)

Crée un check : planning **Cron** `0 9 * * *`, fuseau **Europe/Paris**,
marge (*grace*) **1 h 30**. Choisis le canal d'alerte (mail, Telegram, ntfy…).
Garde l'URL de ping `https://hc-ping.com/<uuid>`.

### 3. Cloudflare

```sh
git clone https://github.com/kemathy/lodgify-blanchisserie
cd lodgify-blanchisserie
npm install
npx wrangler login
npx wrangler kv namespace create STATE
```

Copie l'`id` affiché dans `wrangler.toml` (`[[kv_namespaces]]`), puis ajuste
si besoin les valeurs non personnelles de `[vars]` (préavis, lits, heure de
départ).

### 4. Secrets

Toutes les données personnelles et clés se déclarent comme **secrets**, jamais
dans `wrangler.toml` (dépôt public) :

```sh
npx wrangler secret put LODGIFY_API_KEY
npx wrangler secret put BREVO_API_KEY
npx wrangler secret put MAIL_FROM        # adresse d'expédition (domaine authentifié chez Brevo)
npx wrangler secret put MAIL_TO          # pour le test : TA propre adresse
npx wrangler secret put MAIL_CC          # facultatif : copie pour garder une trace
npx wrangler secret put ALERT_TO         # facultatif : points à vérifier
npx wrangler secret put PROPERTY_LABEL   # ex. Gîte du Lac
npx wrangler secret put GREETING         # ex. Bonjour Madame Dupont,
npx wrangler secret put SIGNATURE        # ex. Prénom Nom – Gîte du Lac
npx wrangler secret put ADMIN_TOKEN      # chaîne aléatoire : openssl rand -hex 16
npx wrangler secret put WEBHOOK_TOKEN    # autre chaîne aléatoire
npx wrangler secret put HC_PING_URL
```

### 5. Déploiement et test

```sh
npm test
npm run deploy
```

Le déploiement affiche l'URL du Worker, du type
`https://lodgify-blanchisserie.<compte>.workers.dev`.

- **Page d'état** à garder en favori (dernier passage, alertes, prochains
  ramassages avec le contenu exact des mails, stock de linge, historique des
  envois) : `https://…workers.dev/dashboard?token=<ADMIN_TOKEN>`
- **Aperçu sans envoi** au format JSON (ce qui partirait maintenant, ramassages prévus, alertes) :
  `https://…workers.dev/preview?token=<ADMIN_TOKEN>`
- **Envoi réel**, avec `MAIL_TO` = ton adresse :
  `curl -X POST "https://…workers.dev/run?token=<ADMIN_TOKEN>"`
- **Remise à zéro** après le test, pour que les ramassages soient de nouveau
  « à annoncer » (`&date=AAAA-MM-JJ` pour un seul) :
  `curl -X POST "https://…workers.dev/forget?token=<ADMIN_TOKEN>&all=1"`

Quand tout est bon : `npx wrangler secret put MAIL_TO` avec l'adresse de la
blanchisserie.

### 6. Webhooks Lodgify (recommandé)

Lodgify exige une URL différente par abonnement : le paramètre `e` sert
seulement à les distinguer.

```sh
URL="https://lodgify-blanchisserie.<compte>.workers.dev/webhook?token=<WEBHOOK_TOKEN>"
for E in booking_change booking_status_change_declined booking_new_status_booked; do
  curl -s -X POST https://api.lodgify.com/webhooks/v1/subscribe \
    -H "X-ApiKey: <LODGIFY_API_KEY>" -H "Content-Type: application/json" \
    -d "{\"event\": \"$E\", \"target_url\": \"$URL&e=$E\"}"
done
```

Le Worker ne se fie pas au contenu du webhook : il relit l'API Lodgify à
chaque appel, ce qui le rend insensible aux doublons et à l'ordre d'arrivée.

## Configuration (`[vars]` de `wrangler.toml`)

| Variable | Défaut | Rôle |
|---|---|---|
| `TZ` | `Europe/Paris` | Fuseau de référence |
| `RUN_HOUR` | `9` | Heure du traitement quotidien |
| `WEBHOOK_SEND_FROM` / `WEBHOOK_SEND_UNTIL` | `9` / `19` | Plage où un webhook peut déclencher une annonce |
| `LAUNDRY_WORKDAYS` | `1,2,3,4,5` | Jours ouvrés de la blanchisserie (0 = dimanche) |
| `PUBLIC_HOLIDAYS` | `true` | Exclure les jours fériés français |
| `NOTICE_DAYS` | `2` | Préavis en jours ouvrés |
| `PROPERTY_ID` | vide | Limiter à un logement (vide = tous) |
| `BEDS_DOUBLE` / `BEDS_SINGLE` | `2` / `4` | Lits du logement |
| `BATH_MATS` | `1` | Tapis de bain par rotation |
| `INCLUDE_TENTATIVE` | `false` | Compter aussi les réservations provisoires |
| `DIRTY_MAX_DAYS` | `3` | Jours maximum d'attente du linge sale au logement |
| `RESERVE_SETS` | `1` | Jeux complets gardés en réserve |
| `TEA_TOWELS_PER_STAY` | `3` | Torchons par séjour |
| `HAND_TOWELS_PER_STAY` | `0` | Serviettes à mains par séjour |
| `STOCK` | 4 jeux | Stock total par article : `parure160`, `drap160`, `taie`, `parure90`, `drap90`, `grande`, `petite`, `main`, `tapis`, `torchon` |

SMS en plus du mail (facultatif) : secrets `SMS_TO` (format `+33…`) et
`SMS_SENDER` (expéditeur enregistré chez Brevo, 11 caractères maximum).

## Entretien

- **Journaux** : `npm run logs`, ou le tableau de bord Cloudflare
  (Workers → lodgify-blanchisserie → Logs).
- **Changer un réglage** : modifier `wrangler.toml` puis `npm run deploy`, ou
  `npx wrangler secret put …` pour un secret.
- **Clé Lodgify renouvelée** : `npx wrangler secret put LODGIFY_API_KEY`.
- **Stock modifié** (achat, perte, linge abîmé) : mettre à jour `STOCK` dans
  `wrangler.toml` puis `npm run deploy`.
- **Si healthchecks.io alerte** : ouvrir `/dashboard?token=…` pour voir l'erreur
  et le plan des ramassages, et prévenir la blanchisserie à la main si besoin.

## Développement

```sh
npm test        # 52 tests (calculs, planification, Worker complet avec réseau simulé)
npm run dev     # Worker local ; http://localhost:8787/__scheduled?cron=0+8+*+*+* lance le cron
```

Code : `src/linen.js` (dates, jours fériés, voyageurs, lits),
`src/planning.js` (regroupement des ramassages, stock, dates de retour,
messages), `src/dashboard.js` (page d'état) et `src/index.js` (Lodgify, Brevo, registre KV, healthchecks,
routes HTTP).
