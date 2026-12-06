# Guide utilisateur

Ce guide explique comment utiliser l'application au quotidien : suivre les
ramassages de linge, tenir le stock à jour, régler les logements et les
blanchisseries, s'abonner au calendrier.

Pour l'installation et l'exploitation technique, voir le
[guide administrateur](administrateur.md).

> Les captures d'écran de ce guide utilisent des données fictives.

## Sommaire

1. [À quoi sert l'application](#1-à-quoi-sert-lapplication)
2. [Se connecter](#2-se-connecter)
3. [Ce qui se passe automatiquement](#3-ce-qui-se-passe-automatiquement)
4. [Page État](#4-page-état)
5. [Page Stock](#5-page-stock)
6. [Page Logements](#6-page-logements)
7. [Page Lieux](#7-page-lieux)
8. [Page Articles](#8-page-articles)
9. [Page Calculs](#9-page-calculs)
10. [Page Calendrier](#10-page-calendrier)
11. [Page Réglages](#11-page-réglages)
12. [Page Journal](#12-page-journal)
13. [Les mails envoyés à la blanchisserie](#13-les-mails-envoyés-à-la-blanchisserie)
14. [Que faire si…](#14-que-faire-si)
15. [Comment le linge est calculé](#15-comment-le-linge-est-calculé)

---

## 1. À quoi sert l'application

À chaque départ de voyageurs, il faut que la blanchisserie vienne chercher le
linge sale, puis rapporte du linge propre avant une prochaine arrivée.
L'application s'en charge à partir des réservations Lodgify :

- elle **regroupe** les départs proches en un seul ramassage ;
- elle **prévient la blanchisserie par mail**, avec quelques jours de préavis,
  en détaillant le linge à récupérer ;
- elle indique **jusqu'à quand** le linge propre peut revenir, grâce au stock :
  tant que le stock suffit, la blanchisserie n'a pas besoin de se presser ;
- elle envoie un **correctif** ou une **annulation** si une réservation change ;
- elle te **prévient** quand quelque chose mérite ton attention (stock
  insuffisant, nombre de voyageurs inconnu…).

Quelques mots utilisés partout :

| Terme | Signification |
|---|---|
| **Logement** | Un bien loué dans Lodgify. |
| **Lieu** | Une adresse. Elle regroupe un ou plusieurs logements qui partagent le même stock de linge, la même blanchisserie et les mêmes ramassages. |
| **Ramassage** | Passage de la blanchisserie pour emporter le linge sale d'un ou plusieurs départs. |
| **Retour** | Livraison du linge propre, séparée du ramassage. La blanchisserie la fait quand elle veut avant la date limite. |
| **Préavis** | Nombre de jours ouvrés entre le mail et le ramassage. |
| **Réserve** | Linge propre toujours gardé de côté, jamais compté comme disponible. |

## 2. Se connecter

1. Ouvre l'adresse de l'application (fournie par l'administrateur).
2. Cloudflare te demande ton adresse mail : saisis celle qui a été autorisée.
3. Tu reçois un code à six chiffres par mail : saisis-le.

La connexion reste valable un moment (24 h par défaut). Si ton adresse n'est
pas autorisée, demande à l'administrateur de l'ajouter.

Le lien **Aide ↗** en haut de chaque page renvoie vers ce guide.

## 3. Ce qui se passe automatiquement

L'application tourne **toutes les heures**, sans que tu aies à intervenir.

| Quoi | Quand |
|---|---|
| Annonce d'un ramassage | Les jours ouvrés de la blanchisserie, entre 9 h et 19 h (réglable), dès que le préavis est atteint. |
| Correctif (linge ou date de retour modifiés) | Dans l'heure qui suit le changement de réservation, à toute heure. |
| Annulation (toutes les réservations du ramassage annulées) | Dans l'heure, à toute heure. |
| Mail « ⚠️ point à vérifier » | Quand la liste des alertes change. |

Exemple avec une blanchisserie ouverte du lundi au vendredi, un préavis de
2 jours ouvrés et un linge sale qui n'attend pas plus de 3 jours :

| Départs | Ramassage | Mail envoyé le |
|---|---|---|
| Vendredi et dimanche | Lundi (un seul passage) | Jeudi |
| Samedi | Lundi | Jeudi |
| Mercredi, puis dimanche suivant | Mercredi, puis lundi | Lundi, puis jeudi |

Les jours fériés français comptent comme le week-end.

Une réservation de dernière minute est annoncée au passage suivant, même si
son préavis est déjà dépassé.

## 4. Page État

C'est la page d'accueil : elle montre ce qui va se passer.

![Page État](captures/etat.png)

**En haut, quatre indicateurs** : dernier passage (OK ou en échec), prochain
ramassage, nombre de ramassages prévus, nombre d'alertes.

**Lancer un passage maintenant** exécute tout de suite ce que le passage
horaire ferait, y compris en dehors de la plage d'envoi. Utile après une
modification, ou pour tester.

**Alertes** : la liste des points à vérifier (voir [Que faire si…](#14-que-faire-si)).

**Un bloc par lieu**, avec ses ramassages. Pour chacun :

- un **statut** :
  - *Annoncé* : le mail est parti (date et heure indiquées) ;
  - *À annoncer au prochain passage* : le préavis est atteint, le mail partira
    au prochain passage dans la plage d'envoi ;
  - *Annonce prévue le …* : le mail partira ce jour-là ;
- les **départs** concernés, avec le logement et le nombre de voyageurs ;
- la **date limite de retour** du linge propre, ou « sans urgence » ;
- les éventuels **avertissements**, en rouge ;
- **Contenu du mail** : le texte exact envoyé (ou qui sera envoyé) à la
  blanchisserie ;
- **Oublier l'annonce** (ramassages déjà annoncés) : l'application considère
  que le mail n'est jamais parti et l'enverra de nouveau au prochain passage.
  À utiliser après un test, ou si la blanchisserie dit ne pas avoir reçu le mail.

Sur téléphone, la page s'affiche sur une colonne :

<img src="captures/etat-mobile.png" alt="Page État sur mobile" width="320">

## 5. Page Stock

Un stock par lieu, article par article.

![Page Stock](captures/stock.png)

| Colonne | Signification |
|---|---|
| **Total** | Tout le linge du lieu, où qu'il soit : placard, lits, sale, blanchisserie. **C'est la seule colonne que tu modifies.** |
| **Sorti** | Linge dans les lits, sale en attente de ramassage ou à la blanchisserie. |
| **Propre** | Linge propre au placard (total moins sorti). |
| **Rés.** | Réserve de sécurité (réglée dans Lieux). |
| **Dispo** | Propre moins réserve. En rouge s'il est négatif. |

Mets le total à jour **après chaque achat, perte, linge abîmé ou inventaire**,
et indique un **motif** : il apparaît dans le Journal. Les dates de retour
annoncées à la blanchisserie dépendent directement de ces chiffres.

« Sorti » suppose que le linge revient au plus tard à la date limite annoncée.
S'il revient plus tôt, l'application ne le sait pas, mais ses calculs restent
prudents.

## 6. Page Logements

La liste est récupérée automatiquement depuis Lodgify. Un logement ajouté
dans Lodgify apparaît ici, « non suivi ».

![Page Logements](captures/logements.png)

Pour chaque logement :

1. choisis son **lieu** ;
2. coche **Suivre ce logement** ;
3. indique le nombre de **lits doubles** et de **lits simples** ;
4. si besoin, ouvre **Linge par séjour** pour changer une quantité pour ce
   logement uniquement (par exemple 1 serviette à mains au lieu de 2 dans un
   studio). Une case vide reprend la valeur par défaut de l'article.

Un logement non suivi est ignoré : ni calcul, ni mail. Un logement supprimé de
Lodgify est signalé « absent de Lodgify ».

## 7. Page Lieux

Un lieu correspond à une adresse : un stock, une blanchisserie, des ramassages
communs à ses logements.

![Page Lieux](captures/lieux.png)

| Champ | Rôle |
|---|---|
| **Nom du lieu** | Apparaît dans l'objet et le texte des mails. |
| **Mail(s) de la blanchisserie** | Destinataires des annonces. Plusieurs adresses possibles, séparées par des virgules. Sans adresse, rien n'est envoyé et une alerte te prévient. |
| **Copie à** | Pour garder une trace des mails (par exemple ta propre adresse). |
| **Formule d'appel**, **Signature** | Début et fin des mails. |
| **SMS en plus** | Facultatif : numéro au format +33… et expéditeur SMS enregistré chez Brevo. Le SMS reprend l'essentiel du mail. |
| **Jours ouvrés** | Jours où la blanchisserie ramasse et livre. |
| **Exclure les jours fériés français** | Les jours fériés sont traités comme le week-end. |
| **Préavis** | Jours ouvrés entre le mail et le ramassage. |
| **Linge sale : attente maximale** | Nombre de jours au-delà duquel le linge sale ne doit pas rester au lieu. Plus il est grand, plus les ramassages sont regroupés. |
| **Réserve de sécurité** | Nombre de jeux complets (du plus grand logement du lieu) toujours gardés propres. |

**Créer un lieu** : en bas de la page. **Supprimer un lieu** : possible
seulement quand plus aucun logement n'y est rattaché.

Pour **tester** sans déranger la blanchisserie, mets ta propre adresse comme
blanchisserie, lance un passage depuis la page État, puis remets la bonne
adresse.

## 8. Page Articles

Le catalogue des articles de linge suivis.

![Page Articles](captures/articles.png)

Chaque article a une **règle de calcul** et une **quantité par défaut** :

| Règle | Exemple |
|---|---|
| par lit double | 1 parure, 1 drap housse, 1 taie de traversin par lit double occupé |
| par lit simple | 1 parure, 1 drap housse par lit simple occupé |
| par lit | 1 alèse par lit occupé, double ou simple |
| par voyageur | 1 grande et 1 petite serviette par voyageur |
| par séjour | 2 serviettes à mains, 1 tapis de bain, 3 torchons par séjour |
| par canapé-lit utilisé | 1 parure de canapé-lit quand les lits ne suffisent pas |

Le nombre de lits occupés et de voyageurs dépend des règles de la page
[Calculs](#9-page-calculs).

Pour **ajouter** un article (serviettes de plage, alèses…), remplis la
dernière ligne. Pour **retirer** un article, coche « retirer » : il disparaît
aussi du stock et des quantités par logement. Pense ensuite à saisir son stock
dans la page Stock.

## 9. Page Calculs

Règle comment les voyageurs d'une réservation sont répartis dans les lits, et
montre le résultat avant de l'appliquer aux vraies réservations.

![Page Calculs](captures/calculs.png)

**Règles de répartition**

| Règle | Par défaut | Effet |
|---|---|---|
| Les adultes dorment par deux dans les lits doubles | oui | Décoché : les adultes sont traités comme les enfants (lits simples d'abord). |
| Une ou deux personnes n'occupent qu'un lit double | oui | Décoché : un adulte et un enfant prennent un double et un simple, par exemple. |
| Personnes restantes : d'abord les… | lits simples, puis lits doubles libres | « lits doubles libres, puis lits simples » : 2 adultes + 2 enfants occupent 2 doubles au lieu de 1 double + 2 simples. |
| Bébés | ne comptent pas | « serviettes seulement » : une grande et une petite serviette en plus par bébé. « comptés comme des enfants » : un lit et des serviettes. |
| Nombre de voyageurs inconnu | 0 = logement plein | Un nombre N : on prévoit le linge de N adultes. Le logement plein est plus prudent. |

S'il ne reste plus de lit, l'application compte un **canapé-lit**. Pour en
prévoir le linge, crée un article « par canapé-lit utilisé » dans la page
Articles.

**Revenir aux valeurs par défaut** rétablit les règles d'origine.

**Simulation** : choisis un logement (ou « Autre configuration de lits… »),
éventuellement une composition à tester, puis **Calculer**. Le tableau montre,
avec les règles enregistrées, les lits utilisés et le linge du séjour pour
les compositions courantes, la capacité maximale et le cas « voyageurs
inconnus ».

Les règles s'appliquent à tous les logements et à tous les ramassages non
encore ramassés : si une annonce déjà envoyée change, un correctif part au
passage suivant. La réserve de sécurité reste calculée sur le logement plein.

## 10. Page Calendrier

Pour voir ramassages et retours dans ton agenda habituel (iPhone, Infomaniak,
Google, Outlook…).

![Page Calendrier](captures/calendrier.png)

**Créer un abonnement** :

1. donne-lui un nom (« Mon iPhone », « Agenda partagé »…) et choisis les
   lieux (tous, ou un seul) ;
2. **copie l'adresse affichée** : elle ne sera plus jamais montrée ;
3. abonne-toi :
   - sur l'appareil où tu es : bouton **S'abonner sur cet appareil** ;
   - iPhone : Réglages → Calendrier → Comptes → Ajouter un compte → Autre →
     Calendrier avec abonnement ;
   - Infomaniak, Google, Outlook : « Ajouter un calendrier » → « À partir
     d'une URL ».

Le calendrier contient, sur la journée entière :

- **Ramassage linge** : statut, départs, linge, date limite de retour ;
- **Retour linge propre (limite)** : à la date limite ;
- **Annonce blanchisserie** : le jour où le mail partira.

Les mises à jour arrivent au rythme de ton agenda : environ toutes les heures
sur iPhone, beaucoup moins souvent sur Google.

Crée **une adresse par personne ou par appareil** : si un téléphone est perdu
ou si quelqu'un ne doit plus y avoir accès, clique sur **Révoquer** à sa
ligne, sans toucher aux autres. La colonne « Dernière lecture » montre si un
abonnement est encore utilisé.

L'adresse donne accès au calendrier sans connexion : ne la partage pas
publiquement.

## 11. Page Réglages

![Page Réglages](captures/reglages.png)

| Champ | Rôle |
|---|---|
| **Adresse d'expédition** | Adresse qui envoie les mails. Elle doit appartenir au domaine déclaré chez Brevo (voir le guide administrateur). |
| **Nom d'expéditeur** | Nom affiché dans la boîte de réception de la blanchisserie. |
| **Alertes envoyées à** | Qui reçoit les mails « ⚠️ point à vérifier ». |
| **Annonces à partir de / jusqu'à** | Plage horaire d'envoi des nouvelles annonces. Les correctifs et annulations partent à toute heure. |
| **Réservations provisoires** | Compter aussi les réservations au statut « tentative » dans Lodgify. |

## 12. Page Journal

![Page Journal](captures/journal.png)

- **Envois** (90 derniers jours) : chaque mail envoyé, avec son type
  (annonce, correctif, annulation, alerte), ses destinataires et son texte.
- **Modifications** : qui a changé quoi et quand (stock avec son motif,
  lieux, logements, articles, réglages, abonnements au calendrier).

## 13. Les mails envoyés à la blanchisserie

**Annonce**

```
Objet : Gîte des Pins – linge : ramassage du lundi 7 décembre

Bonjour Madame,

RAMASSAGE le lundi 7 décembre (linge des départs du vendredi 4 décembre (Gîte des Pins), samedi 5 décembre (Studio des Pins) et dimanche 6 décembre (Gîte des Pins))
Linge à récupérer : 4 × Parure lit double ; 4 × Drap housse lit double ; 4 × Taie de traversin ; 2 × Parure lit simple ; 2 × Drap housse lit simple ; 10 × Grande serviette ; 10 × Petite serviette ; 5 × Serviette à mains ; 3 × Tapis de bain ; 8 × Torchon.
Retour du linge propre : au plus tard le vendredi 11 décembre au matin (arrivée de 8 pers., Gîte des Pins).

Merci et bonne journée,
L'équipe du Gîte des Pins
```

Le nom du logement n'apparaît entre parenthèses que si le lieu en compte
plusieurs.

**Correctif** : même contenu, objet préfixé par « CORRECTIF – » et la mention
« Ce message annule et remplace le précédent. ».

**Annulation** : « ANNULATION – … : Le ramassage du lundi 7 décembre est
annulé (réservation annulée). »

## 14. Que faire si…

**healthchecks.io t'alerte (l'application ne tourne plus)**
Ouvre la page État : la carte « Dernier passage » affiche l'erreur. En
attendant le retour à la normale, préviens la blanchisserie à la main en
t'aidant de la page État, qui reste consultable tant que Lodgify répond.
Transmets l'erreur à l'administrateur.

**« Lodgify limite le nombre d'appels » (HTTP 429)**
Lodgify refuse temporairement les appels. L'application réessaie seule et, si
elle a des données de moins de 24 h, les affiche avec un avertissement.
Patiente une minute puis recharge la page. Les passages horaires rattrapent
les envois.

**« Stock insuffisant le … »**
Même si tout le linge revient à temps, il n'y en a pas assez pour les
arrivées prévues. Achète du linge (puis mets à jour le stock), ou demande un
retour plus rapide à la blanchisserie.

**« Nombre de voyageurs inconnu »**
La réservation ne précise pas le nombre de voyageurs (blocage propriétaire,
canal qui ne le transmet pas). L'application prévoit la capacité maximale du
logement (ou le nombre réglé dans la page Calculs). Corrige la réservation dans Lodgify si possible : un correctif
partira tout seul.

**« Linge propre nécessaire dès le … : retour le jour même ou hors jour ouvré »**
Le stock ne permet pas d'attendre un retour normal : le linge propre doit
venir de la réserve ou d'un retour exceptionnel. Vérifie avec la
blanchisserie, ou augmente le stock.

**« Aucune adresse de blanchisserie »**
Renseigne le mail de la blanchisserie dans la page Lieux, puis lance un
passage depuis la page État.

**La blanchisserie ferme pour congés**
Les jours ouvrés sont les mêmes chaque semaine : il n'existe pas de fermeture
exceptionnelle. Le temps des congés, mets ta propre adresse comme
destinataire dans Lieux et organise les ramassages toi-même (ou avec une autre
blanchisserie), puis remets son adresse à son retour.

**La blanchisserie dit ne pas avoir reçu le mail**
Vérifie dans le Journal qu'il est parti et à quelle adresse. Pour le renvoyer :
« Oublier l'annonce » sur la page État, puis « Lancer un passage maintenant ».
Si les mails arrivent en spam chez elle, signale-le à l'administrateur.

**Changer de blanchisserie**
Modifie les adresses dans Lieux. Les ramassages déjà annoncés ne sont pas
renvoyés à la nouvelle : utilise « Oublier l'annonce » si nécessaire.

**Ajouter un nouveau logement**
Crée-le dans Lodgify, puis dans la page Logements : rattache-le à un lieu,
coche « Suivre », indique ses lits. Ajoute son linge au stock du lieu.

## 15. Comment le linge est calculé

**Répartition dans les lits**, avec les règles par défaut (modifiables dans
la page [Calculs](#9-page-calculs)) : les adultes vont par deux dans les lits
doubles ; les enfants et l'adulte resté seul vont dans les lits simples ; le
surplus déborde vers les lits doubles encore libres, puis vers le canapé. Une
ou deux personnes n'occupent qu'un lit double. Les bébés ne comptent pas (lit
parapluie).

| Voyageurs (logement 2 doubles + 4 simples, règles par défaut) | Lits utilisés |
|---|---|
| 2 adultes | 1 double |
| 2 adultes + 2 enfants | 1 double + 2 simples |
| 3 adultes | 1 double + 1 simple |
| 4 adultes | 2 doubles |
| 6 adultes | 2 doubles + 2 simples |
| 8 personnes | 2 doubles + 4 simples |

**Sortie du linge propre** : le linge d'un séjour quitte le placard le jour
du départ précédent dans le même logement (les lits sont refaits juste après
le ménage), ou le jour de l'arrivée s'il n'y a pas de séjour juste avant.

**Regroupement** : le premier départ non ramassé fixe une limite (départ +
attente maximale) ; tous les départs jusqu'au dernier jour ouvré avant cette
limite partent dans le même ramassage, placé le premier jour ouvré après le
dernier de ces départs.

**Date limite de retour** : l'application simule le stock jour après jour.
La date limite est le dernier jour ouvré avant la première préparation de lits
que le stock propre, réserve déduite, ne couvrirait plus sans ce linge. Si
aucune arrivée connue n'est concernée : « sans urgence ».
