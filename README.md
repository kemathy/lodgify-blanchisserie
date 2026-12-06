# lodgify-blanchisserie

Worker Cloudflare qui prévient automatiquement les **blanchisseries** des
départs de voyageurs de logements gérés dans **Lodgify** : ramassages
regroupés au mieux, linge à récupérer, et date limite de retour du linge
propre calculée à partir du stock.

- Plusieurs logements, récupérés depuis Lodgify, regroupés en **lieux** (une
  adresse = un stock de linge, une blanchisserie, des ramassages communs).
- **Interface web** pour tout régler : stock, logements, lieux, articles,
  réglages, avec un journal des envois et des modifications.
- Protégée par **Cloudflare Access** (connexion par code reçu par mail).
- **Calendrier par abonnement** (iCal) : ramassages, dates limites de retour et
  annonces dans n'importe quel agenda, une adresse révocable par abonné.
- Gratuit : offres gratuites de Cloudflare Workers, Cloudflare Access (jusqu'à
  50 utilisateurs), Brevo et healthchecks.io.
- Aucune donnée personnelle dans ce dépôt : la configuration vit dans Workers
  KV, les clés dans les secrets du Worker.

## Documentation

- [Guide utilisateur](docs/utilisateur.md) : utilisation au quotidien, page par page, avec captures d'écran.
- [Guide administrateur](docs/administrateur.md) : installation, sécurité, exploitation, sauvegarde, dépannage.

Le lien **Aide ↗** de l'interface ouvre le guide utilisateur.

![Page État](docs/captures/etat.png)

## Fonctionnement

Toutes les heures, pour chaque lieu, le Worker :

1. lit les réservations Lodgify (séjours en cours, à venir, départs des
   derniers jours) des logements rattachés au lieu ;
2. **regroupe les départs en ramassages** : le linge sale n'attend jamais plus
   de N jours (3 par défaut) au lieu, et chaque ramassage est placé le plus tôt
   possible. Un départ le vendredi et un autre le dimanche, même dans deux
   logements différents du lieu, donnent un seul ramassage le lundi ;
3. **calcule la date limite de retour** du linge propre de chaque ramassage à
   partir du stock du lieu : dernier jour ouvré avant la première préparation
   de lits que le stock, réserve de sécurité déduite, ne couvrirait plus.
   Sinon : « sans urgence » ;
4. **annonce** par mail les ramassages dont le préavis est atteint, les jours
   ouvrés de la blanchisserie et dans la plage d'envoi (9 h – 19 h par défaut) ;
5. envoie **dans l'heure** un correctif si le linge à récupérer change ou si le
   retour devient plus urgent, et une annulation si toutes les réservations
   d'un ramassage sont annulées ;
6. envoie un mail « ⚠️ point à vérifier » quand la liste des alertes change
   (stock insuffisant, nombre de voyageurs inconnu, retour impossible à temps,
   lieu sans adresse de blanchisserie) ;
7. envoie un signal à healthchecks.io (`/start`, puis succès ou `/fail`).

### Calcul du linge

- **Lits** : adultes par deux dans les lits doubles, enfants et adulte resté
  seul dans les lits simples, surplus vers les doubles libres puis le canapé ;
  une ou deux personnes occupent un seul lit double ; bébés exclus. Ces règles
  se modifient dans la page Calculs.
- **Articles** : chacun se calcule par lit double, par lit simple, par lit,
  par voyageur, par séjour ou par canapé-lit utilisé, avec une quantité par défaut modifiable logement
  par logement. On peut ajouter ses propres articles (alèses, serviettes de
  plage…).
- **Stock** : un stock par lieu. Le linge propre sort du stock le jour du
  départ précédent dans le même logement (lits refaits après le ménage). La
  réserve de sécurité vaut N jeux complets du plus grand logement du lieu.
- **Voyageurs** : lus dans `guest_breakdown`. Si l'information manque, la
  capacité maximale du logement est retenue et une alerte part.

### Exemple de mail

```
Bonjour Madame,

RAMASSAGE le lundi 7 décembre (linge des départs du vendredi 4 décembre (Les Pins) et samedi 5 décembre (Studio))
Linge à récupérer : 3 × Parure lit double ; 3 × Drap housse lit double ; 3 × Taie de traversin ; 6 × Grande serviette ; 6 × Petite serviette ; 4 × Serviette à mains ; 2 × Tapis de bain ; 6 × Torchon.
Retour du linge propre : au plus tard le vendredi 11 décembre au matin (arrivée de 6 pers., Les Pins).

Merci et bonne journée,
Signature
```

## L'interface

| Page | Contenu |
|---|---|
| **État** | Dernier passage, alertes, prochains ramassages de chaque lieu avec leur statut (annoncé, à annoncer, date d'annonce prévue), la date limite de retour et le contenu exact du mail. Boutons « Lancer un passage maintenant » et « Oublier l'annonce ». |
| **Stock** | Quantités par lieu et par article, avec en direct ce qui est sorti, propre, en réserve et disponible. Motif de chaque modification. |
| **Logements** | Logements récupérés depuis Lodgify : lieu de rattachement, suivi oui/non, lits, linge par séjour. |
| **Lieux** | Blanchisserie (mails, copie, SMS facultatif), formule d'appel, signature, jours ouvrés, jours fériés, préavis, attente maximale du linge sale, réserve. |
| **Articles** | Catalogue des articles et règle de calcul. |
| **Calculs** | Règles de répartition des voyageurs dans les lits (bébés, voyageurs inconnus…), avec simulation par logement. |
| **Calendrier** | Adresses d'abonnement iCal : création (tous les lieux ou un seul), date de dernière lecture, révocation. L'adresse n'est affichée qu'une fois ; seule son empreinte SHA-256 est conservée. |
| **Réglages** | Expéditeur des mails, destinataires des alertes, plage d'envoi, réservations provisoires. |
| **Journal** | Envois des 90 derniers jours (avec le texte) et modifications de configuration (qui, quand, quoi). |

## Mise en service

Prérequis : Node.js 20+ sur ton poste.

### 1. Brevo (envoi des mails)

1. Crée un compte gratuit sur [brevo.com](https://www.brevo.com).
2. **Expéditeurs, domaines → Domaines** : ajoute ton domaine et crée chez ton
   hébergeur DNS les enregistrements proposés (DKIM, DMARC).
3. **SMTP & API → Clés API** : crée une clé.

### 2. healthchecks.io (filet de sécurité)

Crée un check de type **Cron** `0 * * * *`, fuseau **Europe/Paris**, marge
(*grace*) **2 h**, et choisis le canal d'alerte. Garde l'URL de ping
`https://hc-ping.com/<uuid>`.

### 3. Cloudflare : déploiement

```sh
git clone https://github.com/kemathy/lodgify-blanchisserie
cd lodgify-blanchisserie
npm install
npx wrangler login
npx wrangler kv namespace create STATE     # ou reprendre l'id de l'espace existant
                                           # l'id va dans ta copie locale de wrangler.toml, jamais dans le dépôt
npx wrangler secret put LODGIFY_API_KEY
npx wrangler secret put BREVO_API_KEY
npx wrangler secret put HC_PING_URL
npm test
npm run deploy
```

Le déploiement affiche l'URL `https://lodgify-blanchisserie.<compte>.workers.dev`.
Tant que l'étape 4 n'est pas faite, l'interface répond « Cloudflare Access
n'est pas configuré ».

### 4. Cloudflare Access (authentification)

1. Tableau de bord Cloudflare → **Workers & Pages → lodgify-blanchisserie →
   Settings → Domains & Routes** : à côté de *workers.dev*, clique sur
   **Enable Cloudflare Access**. La première fois, Cloudflare te demande de
   choisir un nom d'équipe Zero Trust (offre gratuite).
2. **Manage Cloudflare Access** : dans la règle (*policy*), autorise les
   adresses mail des personnes qui doivent accéder à l'interface. Méthode de
   connexion par défaut : code à usage unique envoyé par mail.
3. Note les deux valeurs dont le Worker a besoin pour vérifier lui-même la
   connexion :
   - **nom d'équipe** : Zero Trust → Settings → *Team domain*, du type
     `monequipe.cloudflareaccess.com` ;
   - **AUD** : Zero Trust → Access → Applications → l'application du Worker →
     *Application Audience (AUD) Tag*.
4. Déclare-les :

```sh
npx wrangler secret put ACCESS_TEAM_DOMAIN
npx wrangler secret put ACCESS_AUD
```

5. **Ouvrir le chemin du calendrier** (les applications d'agenda ne savent pas
   se connecter à Access) : Zero Trust → Access → Applications → **Add an
   application** → *Self-hosted*. Domaine : le même que le Worker
   (`lodgify-blanchisserie.<compte>.workers.dev`), chemin `calendrier`.
   Règle : action **Bypass**, *Include* → *Everyone*. Cette application, plus
   précise, prime sur celle qui protège le reste du Worker ; les adresses du
   calendrier restent protégées par leur jeton.

Le Worker vérifie la signature du jeton Access à chaque requête : même si
Access était désactivé par erreur, l'interface resterait fermée.

### 5. Première configuration (dans l'interface)

1. **Réglages** : adresse d'expédition (domaine authentifié chez Brevo), nom
   d'expéditeur, destinataires des alertes.
2. **Lieux** : crée un lieu, avec **ta propre adresse** comme blanchisserie
   pour commencer, la formule d'appel et la signature.
3. **Logements** : rattache chaque logement Lodgify à son lieu, coche
   « Suivre », vérifie les lits et le linge par séjour.
4. **Stock** : saisis les quantités totales de chaque article.
5. **État** : vérifie les ramassages prévus et le contenu des mails, puis
   « Lancer un passage maintenant » : tu reçois le mail.
6. Si tout est bon : « Oublier l'annonce » sur le ramassage de test, puis
   remplace ton adresse par celle de la blanchisserie dans **Lieux**.
7. **Calendrier** : crée une adresse par appareil ou par personne et
   abonne-toi (bouton « S'abonner sur cet appareil », ou « ajouter un
   calendrier par URL » dans Infomaniak, Google, Outlook).

## Entretien

- **Stock** : à mettre à jour après chaque achat, perte ou inventaire (page
  Stock) ; les dates de retour en dépendent.
- **Si healthchecks.io alerte** : ouvrir la page État pour voir l'erreur et le
  plan des ramassages, et prévenir la blanchisserie à la main si besoin.
- **Journaux techniques** : `npm run logs` ou le tableau de bord Cloudflare.
- **Clé Lodgify ou Brevo renouvelée** : `npx wrangler secret put …`.
- **Mise à jour du code** : `git pull && npm test && npm run deploy` (la
  configuration en KV est conservée).

## Développement

```sh
echo "DEV_NO_AUTH=true" > .dev.vars   # désactive Access en local uniquement
npm test        # 81 tests (calculs, planification, authentification, Worker et interface)
npm run dev     # http://localhost:8787 ; /__scheduled?cron=0+*+*+*+* lance un passage
```

Code :

- `src/linen.js` : dates, jours fériés, voyageurs, répartition dans les lits ;
- `src/planning.js` : séjours, regroupement des ramassages, stock, dates de retour, messages ;
- `src/config.js` : modèle de configuration (KV), normalisation, journal ;
- `src/auth.js` : vérification du jeton Cloudflare Access ;
- `src/calendar.js` : calendrier iCal, jetons d'abonnement ;
- `src/index.js` : Lodgify, Brevo, registre des annonces, passage horaire, healthchecks ;
- `src/ui.js` : interface web.
