# Guide administrateur

Ce guide couvre l'installation, la sécurité, l'exploitation et le dépannage.
Pour l'usage au quotidien, voir le [guide utilisateur](utilisateur.md).

## Sommaire

1. [Architecture](#1-architecture)
2. [Comptes et prérequis](#2-comptes-et-prérequis)
3. [Installation](#3-installation)
4. [Secrets et variables](#4-secrets-et-variables)
5. [Données stockées](#5-données-stockées)
6. [Sécurité](#6-sécurité)
7. [Exploitation](#7-exploitation)
8. [Sauvegarde et restauration](#8-sauvegarde-et-restauration)
9. [Limites et quotas](#9-limites-et-quotas)
10. [Dépannage](#10-dépannage)
11. [Développement](#11-développement)

---

## 1. Architecture

```
                 ┌──────────────── Cloudflare ────────────────┐
 Lodgify API ◄───┤  Worker « lodgify-blanchisserie »          │
 (réservations,  │   ├─ cron toutes les heures ───────────────┼──► Brevo (mails, SMS) ──► blanchisseries
  logements)     │   ├─ interface web  ◄── Cloudflare Access ◄┼─── utilisateurs (code par mail)
                 │   ├─ /calendrier/<jeton>.ics (Bypass) ◄────┼─── applications d'agenda
                 │   └─ Workers KV « STATE » (config, registre,│
                 │      journaux, jetons, cache)               │
                 └────────────────────────────────────────────┘
                              │ signal à chaque passage
                              ▼
                       healthchecks.io ──► alerte si aucun signal
```

- **Aucun serveur à maintenir** : un Worker Cloudflare et un espace Workers KV.
- **Un passage par heure** (`0 * * * *`), qui :
  1. lit la configuration dans KV ;
  2. interroge Lodgify (logements, séjours en cours et à venir, départs des
     derniers jours) ;
  3. calcule, lieu par lieu, les ramassages, les dates limites de retour et
     les alertes ;
  4. envoie les mails par l'API Brevo et met à jour le registre des annonces ;
  5. envoie un signal à healthchecks.io.
- **Pas de webhooks Lodgify** : Cloudflare Access protège tout le Worker, et
  Lodgify ne sait pas s'authentifier. Le passage horaire les remplace :
  correctifs et annulations partent dans l'heure.

Code source :

| Fichier | Rôle |
|---|---|
| `src/linen.js` | Dates, jours fériés français (Pâques calculé), voyageurs, répartition dans les lits (règles `DEFAULT_CALC`) |
| `src/planning.js` | Séjours, regroupement des ramassages, stock, dates de retour, textes des mails |
| `src/config.js` | Modèle de configuration, normalisation des saisies, journal des modifications |
| `src/auth.js` | Vérification du jeton Cloudflare Access |
| `src/calendar.js` | Calendrier iCal, jetons d'abonnement, cache |
| `src/index.js` | Appels Lodgify et Brevo, registre, passage horaire, routage HTTP |
| `src/ui.js` | Interface web (HTML rendu côté serveur, sans JavaScript) |

## 2. Comptes et prérequis

| Service | Usage | Offre |
|---|---|---|
| Cloudflare | Worker, KV, Access | Gratuite (Workers, KV, Zero Trust jusqu'à 50 utilisateurs) |
| Brevo | Envoi des mails (et SMS facultatifs) | Gratuite pour ce volume ; SMS payants à l'unité |
| healthchecks.io | Alerte si le Worker ne tourne plus | Gratuite |
| Lodgify | Source des réservations | Clé API (Paramètres → Public API) |
| Un nom de domaine | Adresse d'expédition des mails, authentifiée chez Brevo | Celui que tu possèdes déjà |

Sur le poste d'installation : Node.js 20 ou plus récent, git.

## 3. Installation

### 3.1 Brevo

1. Crée un compte sur brevo.com.
2. **Expéditeurs, domaines → Domaines** : ajoute ton domaine et crée chez ton
   hébergeur DNS les enregistrements DKIM et DMARC proposés. Attends la
   validation (quelques minutes à quelques heures).
3. **SMTP & API → Clés API** : crée une clé dédiée à ce Worker.
4. SMS (facultatif) : achète des crédits et enregistre un expéditeur
   alphanumérique (11 caractères maximum).

### 3.2 healthchecks.io

Crée un check de type **Cron** : `0 * * * *`, fuseau **Europe/Paris**, marge
(*grace*) **2 h**. Choisis le canal d'alerte (mail, Telegram, ntfy…). Note
l'URL de ping `https://hc-ping.com/<uuid>`.

La marge de 2 h évite une alerte pour un incident ponctuel : si un passage
échoue, le suivant rattrape les envois en attente.

### 3.3 Worker et KV

```sh
git clone https://github.com/kemathy/lodgify-blanchisserie
cd lodgify-blanchisserie
npm install
npx wrangler login
npx wrangler kv namespace create STATE
```

Copie l'identifiant de l'espace KV dans **ta copie locale** de
`wrangler.toml` (ligne `id = "A_REMPLACER"`). Ne le committe pas : le dépôt
est public. Pour éviter de le committer par erreur :

```sh
git update-index --skip-worktree wrangler.toml
```

(À annuler avec `--no-skip-worktree` avant un `git pull` si `wrangler.toml` a
changé dans le dépôt.)

Puis déclare les secrets et déploie :

```sh
npx wrangler secret put LODGIFY_API_KEY
npx wrangler secret put BREVO_API_KEY
npx wrangler secret put HC_PING_URL
npm test
npm run deploy
```

L'URL du Worker s'affiche (`https://lodgify-blanchisserie.<compte>.workers.dev`).
Tant que Cloudflare Access n'est pas configuré, l'interface répond « Cloudflare
Access n'est pas configuré » (code 503) : c'est voulu, elle n'est jamais
ouverte par défaut.

### 3.4 Cloudflare Access

1. Tableau de bord Cloudflare → **Workers & Pages → lodgify-blanchisserie →
   Settings → Domains & Routes** → *workers.dev* → **Enable Cloudflare
   Access**. La première fois, choisis un nom d'équipe Zero Trust (offre
   gratuite).
2. **Manage Cloudflare Access** → règle (*policy*) : action **Allow**,
   *Include* → *Emails* → les adresses autorisées. Méthode de connexion :
   *One-time PIN* (code par mail), activée par défaut.
3. Relève :
   - le **nom d'équipe** : Zero Trust → Settings → *Team domain*
     (`monequipe.cloudflareaccess.com`) ;
   - l'**AUD** : Zero Trust → Access → Applications → application du Worker
     → *Application Audience (AUD) Tag*.
4. Déclare-les :

```sh
npx wrangler secret put ACCESS_TEAM_DOMAIN
npx wrangler secret put ACCESS_AUD
```

5. **Ouvre le chemin du calendrier** : Zero Trust → Access → Applications →
   **Add an application** → *Self-hosted*. Domaine : celui du Worker, chemin
   `calendrier`. Règle : action **Bypass**, *Include* → *Everyone*. Cette
   application, plus précise, prime sur celle qui protège le Worker ; tout le
   reste de l'interface reste derrière Access.

Vérifications :

- `https://…workers.dev/` → page de connexion Cloudflare, puis l'application ;
- `https://…workers.dev/health` → `ok` ;
- `https://…workers.dev/calendrier/inconnu.ics` → « Abonnement inconnu ou
  révoqué » (404), sans page de connexion.

### 3.5 Première configuration

Dans l'interface, dans cet ordre (détails dans le [guide utilisateur](utilisateur.md)) :

1. **Réglages** : adresse d'expédition (domaine authentifié chez Brevo), nom
   d'expéditeur, destinataires des alertes ;
2. **Lieux** : un lieu par adresse, avec **ta propre adresse** comme
   blanchisserie pour commencer ;
3. **Logements** : rattacher et suivre chaque logement ;
4. **Stock** : quantités totales ;
5. **État** : « Lancer un passage maintenant », vérifier le mail reçu,
   « Oublier l'annonce », puis mettre la vraie adresse de la blanchisserie ;
6. **Calendrier** : créer les abonnements.

## 4. Secrets et variables

| Nom | Type | Rôle |
|---|---|---|
| `LODGIFY_API_KEY` | secret | Clé API Lodgify |
| `BREVO_API_KEY` | secret | Clé API Brevo |
| `HC_PING_URL` | secret | URL de ping healthchecks.io (facultatif, mais recommandé) |
| `ACCESS_TEAM_DOMAIN` | secret | Nom d'équipe Zero Trust, ex. `monequipe.cloudflareaccess.com` |
| `ACCESS_AUD` | secret | AUD de l'application Access du Worker |
| `TZ` | variable (`wrangler.toml`) | Fuseau de référence, `Europe/Paris` |
| `DOCS_URL` | variable facultative | Lien « Aide » de l'interface (par défaut, ce dépôt) |
| `DEV_NO_AUTH` | `.dev.vars` uniquement | `true` désactive Access en développement local. **Ne jamais le déclarer en production.** |

Tout le reste (lieux, logements, stock, articles, adresses, messages) se règle
dans l'interface et vit dans KV.

Lister ou changer un secret :

```sh
npx wrangler secret list
npx wrangler secret put BREVO_API_KEY
```

## 5. Données stockées

Tout est dans l'espace KV lié sous le nom `STATE`.

| Clé | Contenu | Durée de vie |
|---|---|---|
| `config` | Configuration complète (réglages, règles de calcul, articles, lieux et stocks, logements) | permanente |
| `configlog:<date>:<id>` | Modification de configuration : qui, quand, quoi | 1 an |
| `pickup:<lieu>:<date>` | Ramassage annoncé : départs, linge, date limite, empreinte | jusqu'à 30 jours après le ramassage |
| `log:<date>:<id>` | Mail envoyé : type, destinataires, objet, texte | 90 jours |
| `caltok:<sha256>` | Abonnement au calendrier : nom, lieux, auteur, dates (jamais le jeton en clair) | jusqu'à révocation |
| `cache:ics:<portée>` | Calendrier généré | 15 minutes |
| `cache:lodgify` | Dernières données Lodgify (logements, réservations) | 24 h (réutilisées 5 min, ou en secours si Lodgify refuse) |
| `meta:lastRun` | Résultat du dernier passage | écrasé à chaque passage |
| `meta:lastAlerts` | Dernière liste d'alertes envoyée (évite les doublons) | écrasé |

**Données personnelles** : prénoms éventuels dans les signatures, adresses mail
des blanchisseries et des utilisateurs, noms des logements. Elles restent dans
le compte Cloudflare : le dépôt public n'en contient aucune. Les noms et
coordonnées des voyageurs ne sont ni stockés ni envoyés.

## 6. Sécurité

- **Authentification** : Cloudflare Access devant tout le Worker. Le Worker
  vérifie en plus le jeton signé `Cf-Access-Jwt-Assertion` (RS256 avec les
  clés publiques de l'équipe, audience, émetteur, expiration). Si Access était
  désactivé par erreur, l'interface resterait fermée (401 ou 503).
- **Formulaires** : refus de toute requête POST dont l'en-tête `Origin` diffère
  de l'origine du Worker (protection CSRF). Toutes les saisies sont normalisées
  et bornées avant d'être enregistrées ; tout le texte affiché est échappé.
- **Calendrier** : un jeton aléatoire de 256 bits par abonné ; seule son
  empreinte SHA-256 est stockée ; révocation immédiate depuis l'interface. Le
  calendrier ne contient ni nom ni coordonnées de voyageurs.
- **Ajouter ou retirer un utilisateur** : Zero Trust → Access → Applications →
  application du Worker → règle → liste des adresses. Les sessions en cours
  expirent selon la durée réglée dans l'application (24 h par défaut) ; pour
  couper tout de suite : Zero Trust → My Team → Users → *Revoke session*.
- **Clés compromises** : régénère la clé chez Lodgify ou Brevo, puis
  `npx wrangler secret put …`. Pour le calendrier, révoque les abonnements
  concernés.
- **Dépôt public** : n'y committe jamais `wrangler.toml` avec l'identifiant
  KV, ni `.dev.vars`, ni aucune donnée de configuration.

## 7. Exploitation

**Surveillance**

- healthchecks.io prévient si aucun passage réussi n'a eu lieu depuis plus de
  2 h.
- La page **État** affiche le dernier passage et son erreur éventuelle.
- Les mails « ⚠️ point à vérifier » signalent les problèmes de données (stock,
  voyageurs inconnus, lieu sans adresse).

**Journaux techniques**

```sh
npm run logs        # flux en direct (wrangler tail)
```

ou tableau de bord Cloudflare → Workers & Pages → lodgify-blanchisserie →
**Logs** (observabilité activée dans `wrangler.toml`).

**Mettre à jour le code**

```sh
git pull
npm install
npm test
npm run deploy
```

La configuration dans KV est conservée. En cas de problème, revenir à la
version précédente :

```sh
npx wrangler deployments list
npx wrangler rollback
```

**Lancer un passage à la demande** : bouton « Lancer un passage maintenant »
de la page État. Le plan calculé, sans aucun envoi, est disponible au format
JSON sur `/api/plan` (derrière Access).

## 8. Sauvegarde et restauration

La configuration tient dans une seule clé KV :

```sh
# sauvegarde
npx wrangler kv key get config --binding STATE --remote > config-$(date +%F).json
# restauration
npx wrangler kv key put config --binding STATE --remote --path config-2026-12-06.json
```

Garde ces fichiers hors du dépôt : ils contiennent les adresses mail.

Le registre des annonces (`pickup:*`) n'a pas besoin de sauvegarde. S'il est
perdu, les ramassages à venir sont réannoncés au passage suivant.

## 9. Limites et quotas

| Élément | Consommation | Limite de l'offre gratuite |
|---|---|---|
| Requêtes Worker | 24 passages par jour, plus l'interface et les lectures du calendrier | 100 000 par jour |
| Écritures KV | environ 30 à 60 par jour (dernier passage, journaux, annonces) | 1 000 par jour |
| Lectures KV | quelques centaines par jour | 100 000 par jour |
| Appels Lodgify | environ 7 par passage, faits l'un après l'autre ; l'interface et le calendrier réutilisent les données de moins de 5 min (clé `cache:lodgify`) | 750 par minute selon Lodgify, moins en pratique |
| Mails Brevo | quelques-uns par semaine | 300 par jour |

Les calculs suivent au plus 500 réservations par filtre (10 pages de 50).

## 10. Dépannage

| Symptôme | Cause probable | Solution |
|---|---|---|
| « Cloudflare Access n'est pas configuré » (503) | `ACCESS_TEAM_DOMAIN` ou `ACCESS_AUD` absent | Les déclarer (§ 3.4) |
| « Accès refusé » (401) après connexion | AUD erroné, ou Access activé sur une autre application | Comparer l'AUD avec celui de l'application qui protège le Worker |
| « Lodgify limite le nombre d'appels… (HTTP 429) » | Lodgify refuse les rafales d'appels, parfois bien en dessous de sa limite affichée (les adresses de sortie de Cloudflare sont partagées) | Le Worker réessaie seul (4 tentatives espacées) et l'interface affiche alors les dernières données connues. Si cela persiste, patienter quelques minutes ; le passage horaire suivant rattrape les envois |
| Dernier passage en échec : « Lodgify … HTTP 401 » | Clé Lodgify invalide ou révoquée | Nouvelle clé, `wrangler secret put LODGIFY_API_KEY` |
| « Brevo /smtp/email : HTTP 401 » | Clé Brevo invalide | Nouvelle clé, `wrangler secret put BREVO_API_KEY` |
| « Brevo … HTTP 400 » (expéditeur) | Adresse d'expédition hors du domaine authentifié | Corriger dans Réglages, ou authentifier le domaine chez Brevo |
| « Adresse d'expédition non configurée » | Réglages incomplets | Renseigner l'adresse d'expédition |
| Mails reçus en spam | DKIM ou DMARC absents ou invalides | Vérifier le domaine dans Brevo ; demander à la blanchisserie d'ajouter l'adresse à ses contacts |
| Le calendrier demande une connexion | Application Bypass absente ou mauvais chemin | § 3.4, étape 5 |
| Calendrier : 404 | Abonnement révoqué ou adresse mal copiée | Créer un nouvel abonnement |
| Calendrier pas à jour | Rythme de l'application d'agenda (plusieurs heures chez Google) et cache de 15 min | Patienter, ou forcer l'actualisation dans l'agenda |
| healthchecks alerte mais la page État dit OK | `HC_PING_URL` absent ou erroné | `npx wrangler secret list`, puis le corriger |
| Un logement n'apparaît pas | Pas encore dans Lodgify, ou clé API d'un autre compte | Vérifier dans Lodgify |

## 11. Développement

```sh
npm install
echo "DEV_NO_AUTH=true" > .dev.vars    # Access désactivé en local uniquement
npm test                               # tests (vitest)
npm run dev                            # http://localhost:8787
# passage horaire en local : http://localhost:8787/__scheduled?cron=0+*+*+*+*
```

Les tests couvrent les calculs (dates, lits, regroupement, stock), la
configuration, la vérification des jetons Access (clés RSA générées pour
l'occasion), le calendrier et le Worker complet avec réseau et KV simulés.

Les captures d'écran de la documentation sont produites avec des données
fictives, en rendant les pages du Worker en local.
