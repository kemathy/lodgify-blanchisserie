# lodgify-blanchisserie

Worker Cloudflare qui prévient automatiquement une **blanchisserie** à chaque
départ de voyageurs d'un logement géré dans **Lodgify** : linge sale à
récupérer, date de ramassage, linge propre à livrer pour l'arrivée suivante.

- Gratuit (offre gratuite de Cloudflare Workers, de Brevo et de healthchecks.io).
- Aucune infrastructure à héberger, aucune base de données à entretenir.
- Correctif ou annulation envoyés automatiquement si une réservation déjà
  annoncée change.
- Filet de sécurité : si le Worker ne tourne pas ou échoue, healthchecks.io
  te prévient et tu traites à la main.

## Fonctionnement

Chaque jour à **9 h (heure de Paris)**, le Worker :

1. lit les réservations Lodgify (séjours en cours, à venir, départs du jour) ;
2. calcule un **lot** par départ ;
3. si c'est un jour ouvré de la blanchisserie, envoie en **un seul mail** les
   lots dont le **préavis** est atteint et qui n'ont pas encore été annoncés ;
4. compare les lots déjà annoncés à la situation du jour : **correctif** si le
   nombre de voyageurs ou l'arrivée suivante a changé, **annulation** si la
   réservation a disparu ;
5. envoie un signal à healthchecks.io (`/start`, puis succès ou `/fail`).

Avec les **webhooks Lodgify** branchés (étape 6), le même traitement se relance
à chaque changement de réservation : les correctifs partent tout de suite, et
une réservation de dernière minute est annoncée dans la journée (entre 9 h et
19 h, sinon le lendemain matin).

### Préavis (2 jours ouvrés, lundi → vendredi)

| Départ | Annoncé le | Ramassage proposé |
|---|---|---|
| Vendredi | Mercredi | Vendredi |
| Samedi | Jeudi | Lundi |
| Dimanche | Jeudi | Lundi |
| Lundi | Jeudi | Lundi |
| Mercredi | Lundi | Mercredi |

Les jours fériés français (calculés automatiquement, Pâques compris) comptent
comme le week-end.

### Linge calculé

Adultes **par deux dans les lits doubles**, enfants et adulte resté seul dans
les **lits simples**, surplus vers les doubles libres puis le canapé. Une ou
deux personnes : un seul lit double. **Bébés exclus.** Une grande et une petite
serviette par voyageur, plus les tapis de bain.

Le nombre de voyageurs est lu dans `guest_breakdown` (adultes, enfants, bébés).
S'il est inconnu (blocage propriétaire, canal qui ne le transmet pas), le lot
retient la **capacité maximale** et un mail « ⚠️ point à vérifier » part vers
`ALERT_TO`. Même chose pour une arrivée le jour même d'un départ.

### Exemple de mail

```
Bonjour Madame,

DÉPART le samedi 5 décembre (départ des voyageurs à 11h) – 4 pers.
Linge sale à récupérer : 1 kit(s) lit double (parure + drap housse + taie de traversin) ; 2 kit(s) lit simple (parure + drap housse) ; 4 grande(s) et 4 petite(s) serviette(s) ; 1 tapis de bain.
Ramassage possible : lundi 7 décembre (départ hors jour ouvré).
PROCHAINE ARRIVÉE le vendredi 11 décembre – 6 pers. Linge propre à livrer avant : 2 kit(s) lit double (…) ; 2 kit(s) lit simple (…) ; 6 grande(s) et 6 petite(s) serviette(s) ; 1 tapis de bain.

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

- **Aperçu sans envoi** (ce qui partirait maintenant, lots à venir, alertes) :
  `https://…workers.dev/preview?token=<ADMIN_TOKEN>`
- **Envoi réel**, avec `MAIL_TO` = ton adresse :
  `curl -X POST "https://…workers.dev/run?token=<ADMIN_TOKEN>"`
- **Remise à zéro** après le test, pour que les lots soient de nouveau
  « à annoncer » :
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
| `CHECKOUT_TIME` | `11h` | Heure de départ affichée |

SMS en plus du mail (facultatif) : secrets `SMS_TO` (format `+33…`) et
`SMS_SENDER` (expéditeur enregistré chez Brevo, 11 caractères maximum).

## Entretien

- **Journaux** : `npm run logs`, ou le tableau de bord Cloudflare
  (Workers → lodgify-blanchisserie → Logs).
- **Changer un réglage** : modifier `wrangler.toml` puis `npm run deploy`, ou
  `npx wrangler secret put …` pour un secret.
- **Clé Lodgify renouvelée** : `npx wrangler secret put LODGIFY_API_KEY`.
- **Si healthchecks.io alerte** : ouvrir `/preview?token=…` pour voir l'erreur
  et les lots du jour, et prévenir la blanchisserie à la main si besoin.

## Développement

```sh
npm test        # 43 tests (calculs et Worker complet, réseau simulé)
npm run dev     # Worker local ; http://localhost:8787/__scheduled?cron=0+8+*+*+* lance le cron
```

Code : `src/linen.js` (calculs purs : dates, jours fériés, lits, lots,
messages) et `src/index.js` (Lodgify, Brevo, registre KV, healthchecks, routes HTTP).
