# Architecture technique globale — InscriptionsDematerialisees

**Statut** : document de cadrage, à faire relire par le développeur senior avant implémentation détaillée.

**Sources** : `CLAUDE.md` (contraintes produit et modularité), `docs/schema-bdd-proposition.md` (schéma validé, 23 tables), arborescence existante de `backend/` et `frontend/` (squelette de dossiers/fichiers déjà créé, pour l'instant vide ou stub — ce document en explicite le rôle prévu).

Ce document répond à trois questions structurantes de CLAUDE.md :
1. Comment le **moteur générique** se sépare de la **configuration par entité** ?
2. Comment les **connecteurs de stockage** (Azure OneDrive / OVH) sont-ils abstraits ?
3. Comment les **intégrations SmartOF et AllMySMS** sont-elles isolées du cœur du moteur ?

---

## 1. Séparation moteur générique / configuration par entité

### 1.1 Principe

CLAUDE.md l'énonce comme contrainte n°1 du projet : *"Ne pas coder le parcours ACCECIT en dur [...] doit être piloté par une configuration propre à chaque entité, pas par du code métier figé."*

Concrètement, deux zones de code ne se mélangent jamais :

| Zone | Contenu | Emplacement |
|---|---|---|
| **Moteur générique** | Logique valable pour n'importe quelle entité : machine à états, rendu de formulaire par blocs, moteur d'évaluation, RBAC, audit | `backend/src/core/**`, `frontend/src/core/**` |
| **Configuration par entité** | Données propres à ACCECIT ou Adaptel : statuts, transitions, blocs actifs, critères d'évaluation, thème visuel | `backend/src/entites/<code_entite>/*.config.json`, tables `entites`, `statuts`, `transitions_statut`, `motifs`, `entite_blocs_formulaire`, `criteres_evaluation` (schéma validé) ; `frontend/src/entites/<code_entite>/theme.js` |

Le test de CLAUDE.md — *"est-ce générique (va dans le moteur) ou spécifique à cette entité (va dans sa config) ?"* — se traduit en une règle simple : si l'ajout nécessite d'insérer une ligne dans une table `entite_id`-scopée ou une clé dans un fichier `*.config.json`, c'est de la configuration ; si l'ajout nécessite de modifier un fichier sous `core/`, il doit rester valable pour toute entité, faute de quoi la contrainte de modularité est rompue.

### 1.2 Résolution de l'entité (middleware `entiteContext`)

Décision déjà actée avec le développeur senior : la résolution se fait par sous-domaine (`accecit.xxx.fr`, `adaptel.xxx.fr`). Le fichier `backend/src/api/middlewares/entiteContext.middleware.js` (actuellement un stub) est le point d'entrée unique de cette résolution :

- extrait le sous-domaine de `req.hostname`,
- charge la ligne correspondante de la table `entites` (code, connecteur_stockage, sms_actif, smartof_actif, durée de conservation),
- attache le résultat à `req.entite`,
- s'exécute **avant** toute route métier, de sorte qu'aucun contrôleur n'a besoin de reconnaître explicitement ACCECIT ou Adaptel — il consulte `req.entite`.

Tout code qui aurait besoin de savoir "est-ce ACCECIT ?" en dur dans `core/` est un signal que la contrainte de modularité est violée ; ce genre de branchement doit être remplacé par une lecture de configuration (`req.entite.smartof_actif`, `req.entite.connecteur_stockage`, etc.).

### 1.3 Moteur de workflow configurable

Le cœur du moteur (`backend/src/core/workflow/workflowEngine.js`, avec `workflowConfig.schema.js` pour la validation de forme) ne connaît aucun statut ni transition nommés en dur. Il lit :

- `statuts` (table, scoped par `entite_id`) : liste des statuts possibles, avec `est_initial`/`est_final`,
- `transitions_statut` + `transition_roles` : quelles transitions sont permises, depuis quel statut, vers quel statut, par quel rôle, avec ou sans motif obligatoire,
- `motifs` : vocabulaire des motifs (désistement, absence, invalidation, refus), propre à chaque entité.

La machine à états ACCECIT décrite dans CLAUDE.md (Nouveau → ... → Sous contrat/Refusé, avec boucles de reprogrammation) devient un jeu de lignes en base pour `entite_id = accecit`, pas un `switch/case`. `backend/src/entites/accecit/workflow.config.json` sert de source pour le seed initial de ces lignes (script d'amorçage, pas logique applicative) ; le moteur lui-même ne lit que la base.

Chaque transition exécutée est journalisée dans `historique_statuts` (append-only), qui synchronise `dossiers.statut_id` via le trigger `sync_dossier_statut` (voir migration `010_creation_table_historique_statuts.js`) — le moteur écrit dans `historique_statuts`, jamais directement dans `dossiers.statut_id`.

### 1.4 Formulaire modulaire par blocs

Même principe côté formulaire :

- `backend/src/core/formulaire/blocRegistry.js` : catalogue des types de blocs que le moteur sait afficher/valider (correspond à la table `blocs_disponibles`) — ajouter un bloc réellement nouveau reste du code (composant React + entrée de registre), mais l'**activation, l'ordre et la configuration** d'un bloc pour une entité donnée sont pilotés par `entite_blocs_formulaire` (colonne `config` en JSONB : champs obligatoires, libellés surchargés).
- `backend/src/core/formulaire/blocValidator.js` : validation générique (zod) pilotée par la config du bloc, pas par des règles ACCECIT figées.
- Les données saisies vont dans `dossier_donnees_formulaire` (JSONB par bloc), à l'exception du NIR qui reste en colonnes dédiées et chiffrées dans `candidats` (voir §1.6) — c'est la seule donnée sensible qui sort volontairement du schéma générique JSONB, car elle est universelle à toute entité et nécessite un traitement cryptographique spécifique.
- Côté front, `frontend/src/core/formulaire/BlocRenderer.jsx` consomme la config active de l'entité pour composer dynamiquement le formulaire ; `frontend/src/core/formulaire/blocs/Bloc*.jsx` sont les composants génériques par type de bloc (infos perso, coordonnées, situation pro, provenance, consentement).

### 1.5 Évaluation du test

`backend/src/core/evaluation/evaluationEngine.js` lit `criteres_evaluation` (scoped par entité) pour construire dynamiquement la grille d'évaluation présentée au formateur (`frontend/src/pages/formateur/Evaluation.jsx`). Les critères ACCECIT (hygiène, assiduité, respect des consignes, temps de service) n'apparaissent dans aucun fichier de code — uniquement en lignes de table, comme les statuts.

### 1.6 Ce qui reste volontairement hors configuration

Trois éléments restent communs à toutes les entités par décision déjà actée (`docs/schema-bdd-proposition.md`, "Décisions déjà actées") et ne sont donc pas configurables :
- la table `roles` (RBAC) : les 4 rôles (accueil/coordination, recruteur, formateur, admin) sont conceptuellement identiques d'une entité à l'autre,
- le chiffrement applicatif du NIR (colonnes `nir`/`nir_iv` sur `candidats`) : traitement universel, pas une variation métier,
- le rattachement d'un candidat à une seule entité (pas de profil partagé entre ACCECIT et Adaptel).

### 1.7 Architecture de stockage des données sensibles — décision figée (2026-07-16)

Le NIR est un identifiant réglementé qui exige une protection renforcée ; les pièces justificatives (CNI, RIB, attestations) sont des fichiers déjà couverts par le DPA Microsoft 365 en place. Ces deux catégories de données sensibles suivent donc des chemins de stockage différents, chacun choisi pour sa raison propre plutôt que par défaut :

**NIR — reste dans Neon, mais jamais en clair.**
- Chiffrement symétrique **AES-256-GCM**, appliqué côté application (Node.js) avant toute écriture en base — jamais de NIR en clair transmis à Postgres.
- La clé de chiffrement vit dans **Azure Key Vault** — jamais dans le code, jamais dans une variable d'environnement en clair (voir [[decision-nir-keyvault]]).
- Colonnes `nir` (texte chiffré) + `nir_iv` (IV/nonce nécessaire au déchiffrement) sur `candidats` — aucune des deux ne permet de reconstituer le NIR sans passer par la clé Key Vault.
- Le déchiffrement n'a lieu **qu'à la volée, côté serveur**, pour les usages qui le nécessitent explicitement (ex. transmission à SmartOF) — jamais côté client/frontend, jamais persisté en clair ailleurs (logs, cache, exports).
- Implémentation en **couche réutilisable** : `backend/src/core/securite/nirCipher.js` (chiffrer/déchiffrer) — aucun module métier ne doit réimplémenter AES-256-GCM ad hoc ; tout accès au NIR passe par ce service.

**Pièces justificatives — jamais dans Neon, uniquement une référence.**
- Le fichier binaire (scan CNI, RIB, attestations) est stocké sur **OneDrive/SharePoint via Microsoft Graph API** (`azureOneDriveConnector.js`, §2), jamais en base.
- Neon ne conserve qu'une **référence** (id de fichier / URL / métadonnée) dans `pieces_justificatives.reference_stockage` — cohérent avec l'interface `StorageConnector` déjà décrite en §2.
- **Pourquoi pas Neon pour ces fichiers aussi** : Microsoft 365 (OneDrive/SharePoint) a un DPA déjà en place et vérifié pour ACCECIT, alors que le statut du DPA Neon (DPA GDPR existant, mais entité contractante Neon vs Databricks à clarifier, et protections contractuelles réservées au plan payant "Scale" — voir [[decision-neon-db]]) est encore en cours de clarification. Ne pas ajouter un nouveau sous-traitant non stabilisé pour des fichiers qui ont déjà une voie de stockage conforme.

---

## 2. Abstraction des connecteurs de stockage documentaire

### 2.1 Interface commune

CLAUDE.md est explicite : *"Le connecteur de stockage doit être un module interchangeable (interface commune upload/download/suppression), pas un appel direct codé en dur à une API de stockage donnée."*

`backend/src/integrations/stockage/StorageConnector.js` définit ce contrat, indépendant de tout prestataire :

```
upload(dossierId, fichier)     → reference_stockage
download(referenceStockage)    → flux/buffer du fichier
supprimer(referenceStockage)   → void
lister(dossierId)              → liste de references_stockage
```

Chaque implémentation concrète respecte cette signature :
- `azureOneDriveConnector.js` — implémentation ACCECIT, via `@microsoft/microsoft-graph-client` + `@azure/identity` (déjà en dépendances du backend),
- `ovhConnector.js` — implémentation Adaptel, via l'API S3-compatible d'OVH (`@aws-sdk/client-s3`, déjà en dépendance ; le choix S3-compatible vs API native OVH reste à trancher, cf. `.env.example`).

### 2.2 Sélection par entité (`storageFactory.js`)

`backend/src/integrations/stockage/storageFactory.js` est le seul point du code qui choisit une implémentation concrète, à partir de `req.entite.connecteur_stockage` (colonne `entites.connecteur_stockage`, valeurs `'azure_onedrive'` | `'ovh'` selon le schéma validé) :

```
storageFactory(codeConnecteur) → instance conforme à StorageConnector
```

Aucun autre module du moteur n'importe `azureOneDriveConnector` ou `ovhConnector` directement — tout passe par `storageFactory`, qui retourne un objet respectant l'interface commune. Ainsi, brancher un troisième prestataire pour une future entité ne touche que ce dossier `integrations/stockage/` : une nouvelle classe + une nouvelle valeur possible de `connecteur_stockage`.

### 2.3 Ce qui traverse la frontière

Seule la référence renvoyée par le connecteur (`reference_stockage`, `nom_fichier`) est persistée en base, dans `pieces_justificatives` — jamais le contenu binaire du fichier (cohérent avec *"documents stockés en cloud dédié à l'entité"*, hors du périmètre de la base PostgreSQL).

---

## 3. Isolation des intégrations SmartOF et AllMySMS

### 3.1 Principe commun

CLAUDE.md est précis sur les deux intégrations : elles doivent être des **modules optionnels, activables par entité**, sans dépendance dure dans le cœur du moteur — une entité qui n'utilise ni l'un ni l'autre doit pouvoir fonctionner sans que le moteur "sache" qu'ils existent.

Le mécanisme d'activation est le même pour les deux : un booléen sur `entites` (`smartof_actif`, `sms_actif`), lu au moment où le moteur de workflow ou de relance a besoin de déclencher l'intégration. Le moteur appelle une interface, jamais directement le SDK/l'API du prestataire.

### 3.2 SmartOF

- `backend/src/integrations/smartof/smartOfClient.js` : appel HTTP à l'API SmartOF (endpoint, authentification — détails à documenter séparément, comme prévu par CLAUDE.md).
- `backend/src/integrations/smartof/smartOfMapper.js` : traduit les champs internes (`candidats`, `dossiers`, `dossier_donnees_formulaire`) vers le format attendu par SmartOF — c'est la seule couche qui connaît à la fois le modèle interne et le modèle SmartOF, pour que ni l'un ni l'autre ne "fuite" dans le reste du code.
- Déclenchement : à la validation du test (transition de workflow vers le statut équivalent à "Test validé"), le moteur constate `req.entite.smartof_actif === true` et invoque le client — sans quoi il ne fait rien. Le résultat (succès/échec, id candidat côté SmartOF) est journalisé dans `smartof_sync`, hors du cœur du moteur (schéma validé, §9) : une entité sans SmartOF n'a simplement aucune ligne dans cette table.
- SmartOF reste le SI de référence pour la gestion des formations : ce projet ne duplique pas cette donnée, il transmet et journalise l'appel.

### 3.3 AllMySMS (sms) + Microsoft Graph (email)

- `backend/src/integrations/notifications/NotificationProvider.js` : interface commune (`envoyer(destinataire, canal, message, options)`), sur le même principe que `StorageConnector` — pensée pour qu'un futur changement de prestataire SMS/email ne modifie qu'un fichier. `options.sujet`/`options.piecesJointes` (2026-07-30) : ajoutés pour la convocation au test (email + `.ics` joint, voir `invitationTestService.js`).
- **Décision du 2026-08-05 : AllMySMS ne couvre plus le canal email, seulement le SMS.** Vérification faite auprès de la documentation officielle AllMySMS : ce prestataire ne propose pas d'envoi d'email réel — leur seul service proche, Mail2SMS, fait l'inverse (convertir un email reçu en SMS). Le canal email bascule donc sur Microsoft Graph (`backend/src/integrations/notifications/graphMailProvider.js`), en réutilisant l'app registration/les secrets Key Vault déjà en place pour SharePoint/OneDrive (`graph-client-id`/`graph-client-secret`/`graph-tenant-id`, voir §2) — permission d'application supplémentaire requise : `Mail.Send` (consentement admin), en plus de `Files.ReadWrite.All` déjà accordée pour le stockage. Boîte d'expédition : `inscriptions@accecit.com` (`POST /v1.0/users/inscriptions@accecit.com/sendMail`), en dur pour ACCECIT comme `NOM_BIBLIOTHEQUE` dans `azureOneDriveConnector.js` — à faire évoluer vers une valeur de configuration par entité si une autre entité utilise elle aussi Graph pour ses emails.
- `backend/src/integrations/notifications/notificationFactory.js` : ne renvoie plus directement `allMySmsProvider`, mais un petit dispatcher qui route par `canal` (`'email'` → `graphMailProvider`, `'sms'` → `allMySmsProvider`) — les appelants (`invitationTestService.js`, `relanceService.js`, `rappelService.js`) n'ont pas changé, ils appellent toujours `notificationFactory()` une seule fois puis `.envoyer(destinataire, canal, ...)` avec un canal qui varie d'un appel à l'autre.
- `backend/src/integrations/stockage/erreursGraph.js` : `traduireErreurGraph` accepte désormais un troisième paramètre optionnel `{ permission }` (défaut `"Files.ReadWrite.All"`, surchargé en `"Mail.Send"` par `graphMailProvider.js`) pour que le message d'erreur 403 cite la bonne permission Graph selon l'appelant ; code `ErrorAccessDenied` (observé sur `/sendMail`) ajouté au même titre qu'`AccessDenied`/`Forbidden` (API fichiers).
- `backend/src/integrations/notifications/allMySmsProvider.js` : reste l'implémentation du canal SMS uniquement désormais. Identifiants (`ALLMYSMS_API_LOGIN`/`ALLMYSMS_API_PASSWORD`) non encore récupérés à ce stade (2026-07-30) — aucun envoi SMS réel n'est possible tant qu'ils ne sont pas renseignés.
- `backend/src/integrations/notifications/generateurIcs.js` (2026-07-30, participants + horaire UTC corrigés le 2026-08-04) : génère le fichier `.ics` joint à la convocation (lib `ics`), durée de créneau par défaut 1h (`rendezvous.date_heure` ne porte qu'un instant de départ), lieu en dur (adresse ACCECIT déjà affichée en pied de page back-office) faute de champ "lieu" dédié sur `rendezvous`/`entites`. `DTSTART` encodé en UTC (`startOutputType: 'utc'`, suffixe `Z`) — la version initiale encodait une heure "flottante" Europe/Paris (aucun suffixe/`TZID`), que tout client calendrier interprète dans SON PROPRE fuseau plutôt que Paris ; corrigé après inspection de la sortie brute (`ics` ne propose que 'local' flottant ou 'utc' absolu dans cette version, pas de `VTIMEZONE`). `attendees` : candidat systématiquement (si son email est connu), formateur/inspecteur assigné en plus si `rendezvous.formateur_id` est renseigné (lookup dans `invitationTestService.js` via `utilisateurRepository.trouverUtilisateurParId`) — absent d'un rendez-vous pas encore assigné. `organizer` toujours volontairement omis à ce stade (voir point ouvert ci-dessous, inchangé par le chantier du 2026-08-05) : sans `email`, `ics` produit une ligne `ORGANIZER` sans valeur après les deux-points, invalide en iCalendar (RFC 5545).
- Cas d'usage déclenchés par le moteur ou par la coordination : convocation au test (`invitationTestService.js`, appelée par `planificationRendezvousService.js` après validation de la transaction — planification initiale et replanification, jamais dans la même transaction que la création du rendez-vous), relance manuelle sms/email (`relanceService.js`, envoi réel depuis le 2026-07-30 — pour ces deux canaux, le champ `resultat` de `relances` n'est plus un choix de l'agent mais déterminé par le succès/échec technique de l'envoi ; `'telephone'` reste un choix libre, décrivant un appel passé hors de l'application), rappel automatique de créneau (`rappelService.js`, inchangé). Chaque envoi est journalisé dans `relances` (canal, utilisateur à l'origine, résultat) — ce qui répond directement au besoin terrain *"historique des relances par candidat, pour ne pas relancer en double"*.
- Comme pour SmartOF, l'activation est conditionnée à `req.entite.sms_actif` ; si `false`, le moteur n'invoque ni `allMySmsProvider` ni `graphMailProvider` (le booléen couvre encore les deux canaux, pas de champ `email_actif` distinct à ce stade).
- **Point ouvert restant (2026-08-04, à remonter à Thomas) — expéditeur SMS toujours non documenté/configuré** : le payload envoyé à AllMySMS (`allMySmsProvider.js`) ne porte que `login`/`password`/destinataire/message, aucun champ `from`/`expediteur`/`sender_id` ; l'identité d'expédition SMS dépend donc entièrement d'un réglage côté compte AllMySMS jamais vérifié ni documenté ici. Le volet email de ce point ouvert est résolu par la décision du 2026-08-05 ci-dessus (`inscriptions@accecit.com`) — cette même adresse pourrait aussi lever le blocage `organizer` de `generateurIcs.js`, mais ce changement n'a pas été demandé dans ce chantier et reste donc en l'état.
- **Point ouvert (2026-08-05, à remonter à Thomas) — DNS `accecit.com` non authentifié pour Microsoft 365, envoi réel non confirmé livré** : test d'envoi réel effectué le 2026-08-05 via `graphMailProvider.js` (`inscriptions@accecit.com` → une adresse Gmail personnelle) — Microsoft Graph répond `202 Accepted`, mais le message n'a été retrouvé ni en boîte de réception ni en spam côté destinataire (vérifié : recherche "Tous les messages" incluse). Cause probable identifiée par un contrôle DNS public sur `accecit.com` : le MX (`mailinblack.com`) et le SPF (`v=spf1 include:spf.mailinblack.com ~all`) ne couvrent que MailInBlack, jamais `include:spf.protection.outlook.com` (M365/Exchange Online) — aucun enregistrement DKIM M365 (`selector1`/`selector2._domainkey`) ni DMARC (`_dmarc.accecit.com`, NXDOMAIN) non plus, alors qu'un TXT `MS=ms92902825` confirme que `accecit.com` est bien un domaine vérifié dans un tenant M365. Un email envoyé par ce tenant échoue donc l'alignement SPF/DKIM/DMARC aux yeux du destinataire, ce qui peut aller jusqu'au rejet silencieux à la réception (pas systématiquement un simple classement en spam) selon la politique du serveur destinataire. **Diagnostic non confirmable plus loin depuis l'application** : l'app registration ne porte que `Mail.Send`, pas `Mail.Read` (403 `ErrorAccessDenied` en tentant de lire Éléments envoyés/boîte de réception d'`inscriptions@accecit.com` pour vérifier un NDR) — un accès admin M365 (centre d'administration Exchange, Suivi des messages/Message trace) est nécessaire pour confirmer le statut réel de cet envoi. **À trancher/corriger avant toute mise en production du canal email** : ajouter `include:spf.protection.outlook.com` au SPF, configurer le DKIM M365, poser un DMARC — indépendamment du fait que le code de `graphMailProvider.js` lui-même est validé (permissions Graph correctes, payload accepté, tests unitaires verts).

### 3.3 bis Pégase (création du salarié)

- Déclenchement : validation par la RH (ou l'Admin) d'une demande DPAE (`demandeDpaeService.valider`, permission `dpaeTraitementRh`). Aucun Planning ne valide : Hôtellerie comme Tertiaire, le Planning transmet la demande à la RH ou la renvoie à son auteur ; la RH traite les deux entités. Validation de type `nouvelle_embauche`, salarié **non** « déjà employé ». Envoi en arrière-plan, après la transaction : un incident Pégase ne bloque jamais la validation. Activé par `entites.pegase_actif` ; config dans `entites.pegase_config` (agence par division, type de document Pégase des pièces).
- **Salarié déjà employé** (case « déjà employé » cochée, ou avenant : changement d'horaires, prolongation, passage en CDI…) : rien n'est écrit dans Pégase, seul son id est recherché et gardé dans `pegase_salaries` (statut `retrouve`, migration 093). Recherche dans la base du type de poste du dossier candidat lié, sinon dans celle de l'Entité de la demande ; identité du dossier lié (NIR, puis nom + prénom + date de naissance), sinon nom et prénom de la DPAE, retenus seulement si un seul salarié de la base les porte. Homonymes ou salarié introuvable : statut `erreur` avec un message sur la fiche, relance possible.
- **Une base Pégase par division** (Hôtellerie, Tertiaire), chacune avec son token : `entites.pegase_config.bases.<division>` = `{ secret, agence, code_type_document, url? }`. **La base est celle du type de poste recherché à l'inscription** (champ obligatoire du bloc « disponibilités », dossier le plus récent du candidat) : `pegase_config.base_par_type_poste` = Bureau → Tertiaire, Hôtel → Hôtellerie. Il n'y a pas de base par défaut. L'Entité de la DPAE est pré-remplie depuis ce même type de poste à la sélection du candidat ; si elle le contredit (DPAE « Tertiaire » pour un candidat « Hôtel »), l'envoi s'arrête avec un message sur la fiche plutôt que de trancher, un salarié créé dans la mauvaise base ne pouvant pas être supprimé. Une Entité vide ou « Autre » laisse décider le dossier. Hôtellerie : agence HOTEL (`"1"`), documents en « Dossier salarié » (`DS1`). Tertiaire : agence ACCECIT TERTIAIRE (`"1"`), documents en « Dossier Administratif ACCECIT » (`AGE`), cette base n'ayant pas de type « Dossier salarié » (migration 089, qui pose aussi `base_par_type_poste`). Si l'agence ou le type de document d'une base est vide, l'envoi s'arrête avec un message clair sur la fiche. `pegase_salaries.base` garde la base du salarié créé : un id Pégase n'a de sens que dans sa base.
- `backend/src/integrations/pegase/pegaseClient.js` : web services IDSoft (doc « Web Services Appli Externe v1.58 »), serveur par défaut `https://extranet.accecit.com:3053/externepegase/rest` (le même qu'EclaAccecit). Tokens dans Key Vault : `pegase-token` (Hôtellerie) et `pegase-token-tertiaire` en production, avec le suffixe `-dev` ailleurs. Les secrets `-dev` sont volontairement absents, pour qu'un `npm run dev` ne crée jamais de salarié dans un Pégase réel. Droits nécessaires de l'utilisateur Pégase : « Etat civil d'un salarié » et « Documents associés du salarié ».
- `pegaseMapper.js` (pur) : fiche `PUT /personnel` et contrôle de doublon. Le champ `nom` de la fiche vaut « # POSTE PRÉNOM NOM » en majuscules (libellé du poste de la DPAE, « F/VDC » pour Femme/Valet de chambre) : le « # » repère les salariés créés par l'application. `personnels` ne se filtre ni par NIR ni par nom : la liste complète (salariés visibles `cache=0` et cachés `cache=1` ; `cache=-1` renvoie une liste vide malgré la doc) est lue, puis comparée sur les 13 premiers chiffres du NIR, ou à défaut sur nom + prénom + date de naissance. Pégase n'expose aucun référentiel des pays et nationalités : leurs identifiants sont déduits des salariés existants. Département de naissance lu dans le NIR.
- `pegaseSalarieService.js` : orchestration. Résultat dans `pegase_salaries` (une ligne par demande : `cree` / `doublon` / `retrouve` / `erreur`, id Pégase, avertissements, pièces envoyées). Le salarié créé est enregistré avant l'envoi des pièces (`PUT /ajoutDocPersonnel`) : une relance (`POST /api/dpae/:id/pegase/relancer`, permission `dpaeRelancePegase`) ne recrée jamais le salarié et ne renvoie que les pièces manquantes. État affiché sur la fiche DPAE (`SuiviPegase.jsx`).
- Hors périmètre pour l'instant : contrat de travail, mutuelle, IBAN/BIC et titre d'identité (en attente de la reconnaissance automatique des pièces), mise à jour de la fiche d'un salarié déjà employé.

### 3.4 Pourquoi cette isolation compte pour la réutilisabilité

Les deux intégrations vivent exclusivement sous `backend/src/integrations/`, jamais sous `backend/src/core/`. Un `grep` de "smartof", "allmysms" ou "graphMailProvider" dans `core/` doit renvoyer zéro résultat : c'est le test de non-régression le plus simple pour vérifier que l'isolation n'a pas été rompue au fil du développement.

---

## 4. Schéma en un coup d'œil : qui pilote quoi

| Ce qui varie par entité | Table(s) / fichier(s) | Ce qui reste fixe (moteur) |
|---|---|---|
| Statuts et transitions | `statuts`, `transitions_statut`, `transition_roles`, `workflow.config.json` (seed) | `workflowEngine.js` |
| Motifs (désistement, absence, invalidation, refus) | `motifs` | Contrainte `motif_requis` sur les transitions |
| Blocs de formulaire actifs/ordre/config | `entite_blocs_formulaire`, `formulaire.config.json` (seed) | `blocRegistry.js`, `blocValidator.js`, `BlocRenderer.jsx` |
| Critères d'évaluation | `criteres_evaluation`, `evaluation.config.json` (seed) | `evaluationEngine.js` |
| Pièces justificatives exigées | `types_pieces` | `pieces_justificatives` |
| Connecteur de stockage | `entites.connecteur_stockage` | `StorageConnector.js` (interface), `storageFactory.js` (sélection) |
| Activation SmartOF | `entites.smartof_actif` | `smartOfClient.js`, `smartOfMapper.js` |
| Activation SMS/email | `entites.sms_actif` | `NotificationProvider.js`, `allMySmsProvider.js` |
| Durée de conservation RGPD | `entites.duree_conservation_mois` | Job de purge (à implémenter, hors périmètre de ce document) |
| Thème visuel | `frontend/src/entites/<code>/theme.js` | Composants génériques `core/` |

Cette table est le résumé opérationnel de la contrainte de modularité de CLAUDE.md : toute nouvelle entité (une troisième après ACCECIT et Adaptel) doit pouvoir être onboardée en remplissant la colonne de gauche, sans toucher à la colonne de droite.

---

## 5. Sauvegarde de la base Neon

Sauvegarde quotidienne (`pg_dump -Fc` chiffré AES-256-GCM, uploadé sur SharePoint `Backups/Neon/Inscriptions`,
rétention 30 jours), en complément du PITR natif Neon (limité à 6h sur le plan gratuit). Non
spécifique à une entité (une seule base Neon partagée) : n'utilise donc pas `storageFactory.js`,
appelle directement Microsoft Graph avec les credentials déjà en place pour les pièces
justificatives. Détail complet (secrets à créer, procédure de test de restauration, dépannage) :
[`docs/sauvegarde-neon.md`](./sauvegarde-neon.md).

---

## 6. Environnements Neon (prod vs dev) — deux secrets Key Vault distincts

Depuis le commit `dd0dd62` (2026-09-03), `backend/src/db/config.js` sélectionne le secret Key
Vault Neon à utiliser selon `NODE_ENV` (voir `backend/src/config/env.js`) :

| `NODE_ENV` | Secret Key Vault (`SecretsForInscriptions`) | Utilisé par |
|---|---|---|
| `production` | `neon-connection-string` | Le conteneur déployé sur Azure Container Apps (`inscriptions-backend`) — `Dockerfile` fixe `ENV NODE_ENV=production` en dur. |
| tout le reste (défaut si absent) | `neon-connection-string-dev` | `npm run dev` en local, scripts lancés à la main sans `NODE_ENV=production` explicite. |

**⚠️ Incident du 2026-09-04** : les deux secrets ont été créés à 30 secondes d'intervalle le
2026-09-03 (voir `az keyvault secret show ... --query attributes.created`), et leurs valeurs ont
ensuite été confondues à deux reprises pendant le dépannage — une fois en pensant à tort que la
base contenant le plus de lignes ("68 dossiers") était forcément la prod, l'inverse en réalité
(cette base contenait les fixtures de développement ; la vraie base de prod venait d'être créée,
donc légitimement quasi vide). Un candidat a bien fini par s'inscrire dans la bonne base une fois
le bon secret remis en place, confirmant le flux réparé.

**Le nom du secret ne suffit pas à distinguer les deux bases en cas de doute — le compte de lignes
non plus** (une base de prod toute neuve peut être plus vide qu'une base de dev pleine de
fixtures). Avant de toucher à l'un de ces deux secrets, vérifier plutôt :

1. **Quelle révision Container Apps tourne réellement en ce moment** et depuis quand :
   ```
   az containerapp revision list --name inscriptions-backend --resource-group Inscriptions \
     --query "[].{name:name, created:properties.createdTime, active:properties.active}" -o table
   ```
2. **Le contenu réel de la base pointée par `neon-connection-string`**, en lecture seule
   uniquement, jamais en écriture tant que le doute n'est pas levé :
   ```
   CONN=$(az keyvault secret show --vault-name SecretsForInscriptions \
     --name neon-connection-string --query value -o tsv)
   psql "$CONN" -c "SELECT count(*) FROM dossiers;"
   ```
   Et croiser le résultat avec ce que l'équipe métier (Accueil/Coordination) sait du nombre réel de
   candidats inscrits — pas seulement avec l'intuition "plus de lignes = plus probablement la
   prod".
3. **Demander confirmation à la personne qui a créé/modifié le secret en dernier** (`az keyvault
   secret show ... --query attributes.updated`) avant tout échange de valeurs — c'est une opération
   à fort impact (bascule immédiate du trafic de prod vers une autre base) qui ne doit jamais être
   déduite seule de la taille des tables.

Toute écriture (seed, échange de secrets, redémarrage du conteneur pour vider le cache mémoire de
la connection string dans `backend/src/core/securite/keyVaultClient.js`) reste une action à
confirmer explicitement avec l'humain avant exécution, quelle que soit la confiance dans le
diagnostic — cet incident a justement eu lieu après un diagnostic qui semblait solide sur le
moment.

---

## 7. Synchronisation rendez-vous ↔ statut dossier

`rendezvous.statut` (`prevu`/`confirme`/`honore`/`absent`/`annule`/`remplace`) et `dossiers.statut_id`
vivent dans deux tables indépendantes. **Il n'existe aucun mécanisme générique unique qui les
synchronise automatiquement** — contrairement à `historique_statuts → dossiers.statut_id`, qui,
lui, est un vrai trigger PostgreSQL (`sync_dossier_statut()`, migration 010). Chaque statut de
rendez-vous a son propre comportement, à connaître au cas par cas :

| `rendezvous.statut` | Effet automatique sur le dossier | Mécanisme |
|---|---|---|
| `prevu` | Aucun en soi | La création d'un rendez-vous passe systématiquement par `planificationRendezvousService.planifierRendezvousAvecTransitions`, qui exige au moins une transition dossier dans la MÊME transaction (voir §7.2) — ce n'est donc jamais réellement "sans effet", juste porté par un autre mécanisme. |
| `confirme` | Aucun (intentionnel) | Confirmer sa présence à l'avance n'est pas "le test a eu lieu" ; seul `honore` (posé après coup) doit avoir un effet. Ne change rien à l'éligibilité à la bascule automatique `test_non_realise` (voir `absent` ci-dessous). |
| `honore` | Le dossier a déjà transité vers une issue positive (`valide_envoi_formation`/`valide_pret_embauche`) | Automatique, mais dans le sens **dossier → rendez-vous** : posé par `evaluationEngine.enregistrerEvaluation`, dans la même transaction que la transition finale du dossier. Câblé en dur dans ce service, pas généralisé par le moteur de workflow. |
| `absent` | `test_non_realise` | Automatique, deux chemins : (1) bouton "Test non réalisé" (NSPP) → `clotureRendezvousAvecTransitionService`, ou (2) bascule automatique (`basculeTestNonRealiseService`, délai de grâce 24h). Les deux posent `rendezvous.statut='absent'` + motif de désistement dédié ET la transition dossier dans la même transaction. |
| `annule` | `test_non_realise`, **si** le dossier est encore `test_planifie` au moment de l'annulation | Automatique depuis le 2026-09-21 (voir §7.4) — **corrige** l'ancien comportement "Aucun (choix assumé)" ci-dessous, qui laissait le dossier affiché "Test planifié" indéfiniment malgré un rendez-vous annulé (dossiers PROD #29/#41 entre autres, constatés lors de l'audit du même jour). Composé sur les **deux** chemins qui posent `annule` : `PATCH /rendezvous/:id` (`rendezvous.routes.js`, via `clotureRendezvousAvecTransitionService`) et `syncCalendrierManuelService.js` (composition inline, sa propre transaction, voir §7.4) — même mécanisme que `absent` ci-dessus, décision utilisateur explicite "pour la cohérence du code". La reprogrammation reste à l'initiative de l'agent (`replanifier_test`, disponible depuis `test_non_realise`) : seul l'AFFICHAGE du dossier cesse de mentir, rien d'autre du workflow ne change. |
| `remplace` | Sans objet — sentinel technique, jamais un événement réel côté candidat | Posé par `rendezvousRepository.neutraliserRendezvousActifsDossier`, dans deux contextes distincts : (a) une transition dossier dont le statut **d'arrivée** porte `neutralise_rendezvous_actifs=true` (config par entité, migration 051) ; (b) systématiquement par `workflowEngine.forcerStatut` (Admin), quelle que soit la destination. |

### 7.1 `forcerStatut` neutralise toujours, `appliquerTransition` seulement si configuré

`appliquerTransition` (transitions normales, `transitions_statut`) ne neutralise les rendez-vous
actifs QUE si le statut de destination porte `neutralise_rendezvous_actifs=true` — correct pour un
parcours normal, où le rendez-vous précis concerné est déjà fermé en amont par l'appelant qui
connaît CE rendez-vous et pourquoi (ex. `clotureRendezvousAvecTransitionService` pour
`test_non_realise`).

`forcerStatut` (saut arbitraire vers n'importe quel statut, réservé Admin, hors de toute transition
déclarée) neutralise **systématiquement** les rendez-vous actifs depuis le 2026-09-09, quelle que
soit la destination — ce n'était pas le cas avant cette date, ce qui a laissé un dossier forcé vers
`test_non_realise` avec un rendez-vous resté `prevu` pour une date future (dossier #127, DEV,
corrigé le 2026-09-19 via `scripts/corrigerRendezvousDesynchronises.js`, script déjà existant pour
cette classe de bug depuis l'audit du dossier #84). Vérifié le 2026-09-19 : aucun dossier PROD n'est
dans ce cas (les deux usages de `forcerStatut` en PROD à cette date sont tous deux postérieurs au
correctif).

### 7.2 Atomicité création + transitions

`planificationRendezvousService.planifierRendezvousAvecTransitions` crée le rendez-vous et applique
la liste de transitions fournie par l'appelant (front, `CaptureTablette.jsx`, construite à partir de
`GET /transitions`) dans une **seule transaction DB** — un échec sur une transition annule aussi la
création du rendez-vous (corrige l'incident historique du dossier #62 : rendez-vous orphelin créé
sans transition correspondante).

Ceci protège contre une transition invalide (mauvaise origine), mais pas contre une liste de
transitions **valide individuellement** mais incohérente avec le fait qu'un rendez-vous vient d'être
créé — ex. une transition dont la destination neutralise les rendez-vous actifs, appliquée juste
après avoir planifié un nouveau rendez-vous. **Invariant a posteriori** (audit 2026-09-19) : après
application des transitions, le rendez-vous fraîchement créé est relu ; s'il n'est plus
`prevu`/`confirme` (donc neutralisé par sa propre liste de transitions), la transaction est rejetée
(`ErreurRendezvousNeutraliseParSesPropresTransitions`, HTTP 409) — jamais de rendez-vous "planifié
puis aussitôt neutralisé" persisté. Générique : ne connaît aucun codeAction/statut ACCECIT en dur,
seulement le contrat "un rendez-vous fraîchement créé doit rester actif".

### 7.3 Écran "Suivi des tests" — une ligne par candidat, pas par rendez-vous

`Planification.jsx` regroupe déjà les rendez-vous par candidat (`rendezvousParCandidat`) : le
rendez-vous à venir le plus proche s'il y en a un, sinon le plus récent par date, quel que soit son
statut — quand ce rendez-vous représentatif est `annule`/`remplace` (aucun rendez-vous actif à
afficher à la place), le badge "Rendez-vous" reste affiché tel quel, sans repère supplémentaire
(un ajout en ce sens, testé le 2026-09-19, a été retiré le même jour, décision utilisateur). Le
détail complet reste consultable via "Voir l'historique des rendez-vous sélectionnés"
(`PanneauHistoriqueRendezvous.jsx`).

**Colonnes "Rendez-vous" et "Statut" désormais toujours découplées (audit 2026-09-21) :** jusqu'à
cette date, la colonne "Rendez-vous" appliquait sa propre dérivation locale
(`rendezvousPrevuExpire`) : un rendez-vous encore `prevu` en base, mais dont `date_heure` était
dépassée, s'affichait "Non réalisé" — une valeur qui n'a **jamais existé** dans
`rendezvous.statut` (voir le tableau en tête de §7, aucune des 6 valeurs réelles ne s'appelle
ainsi). Ce raccourci masquait précisément l'angle mort corrigé en §7.5 ci-dessous : un dossier
pouvait afficher "Test planifié" dans la colonne Statut tout en affichant "Non réalisé" dans la
colonne Rendez-vous, alors qu'aucune des deux ne reflétait un événement réellement survenu.
Retiré des deux endroits où il existait (`Planification.jsx` et `GestionRendezvous.jsx`, même
fonction dupliquée dans les deux fichiers, voir convention CLAUDE.md) : la colonne "Rendez-vous"
affiche désormais toujours le statut RÉEL du rendez-vous (`Prévu`/`Présence confirmée`/`Réalisé`/
`NSPP`/`Annulé`/`Remplacé`), quelle que soit la date — c'est désormais uniquement à la colonne
"Statut" (dossier) qu'il revient de signaler "Test non réalisé", via les mécanismes du tableau
ci-dessus et de §7.4/§7.5.

### 7.4 `annule` → `test_non_realise` (audit 2026-09-21)

`rendezvousService.resoudreTransitionAnnulationTest(entite, { dossierId, rendezvousId }, bd)` :
fonction de décision pure (ACCECIT-flavored, même raison que `verifierDelaiAvantReplanification` —
ce fichier interprète le vocabulaire de transitions propre à ACCECIT, jamais le moteur générique) —
renvoie `[]` (jamais une erreur) si le rendez-vous n'est pas de type `test`, ou si le dossier n'est
plus `test_planifie` au moment de l'appel (déjà refermé autrement entre-temps) ; sinon renvoie
`[{ codeAction: 'test_non_realise', commentaire }]`. N'écrit jamais rien elle-même.

`PATCH /api/dossiers/:dossierId/rendezvous/:rendezvousId` (`rendezvous.routes.js`) appelle cette
fonction pour construire `transitions`, puis compose `changerStatutRendezvous('annule')` et
`workflowEngine.appliquerTransition` dans une seule transaction via
`clotureRendezvousAvecTransitionService.cloturerRendezvousAvecTransition` — même mécanisme que le
bouton NSPP (`absent`), demande utilisateur explicite "pour la cohérence du code". `transitions: []`
pour `prevu`/`confirme` (jamais concernés) équivaut exactement à l'ancien comportement
(`changerStatutRendezvous` seul), aucune régression sur ces deux statuts.

Réutilise le MÊME `codeAction`/statut de destination que `absent` (`test_non_realise`) plutôt qu'un
second statut dossier dédié — la distinction entre les deux causes reste portée par (a) le motif de
désistement du rendez-vous lui-même (déjà obligatoire pour `annule`, distinct de `test_non_realise`
qui reste réservé à `absent`) et (b) l'action `journal_audit` distincte posée par la route
(`dossier_transition_test_non_realise_annulation`, à ne pas confondre avec
`dossier_transition_test_non_realise_automatique` du délai de grâce 24h ni
`dossier_transition_test_non_realise` du bouton NSPP).

`transition_roles` pour `test_non_realise` inclut désormais `ACCUEIL_COORDINATION` en plus de
`FORMATEUR`/`ADMIN`/`SYSTEME` (voir `scripts/seedTransitionRoles.js`) — l'acteur de cette transition
est le VRAI agent qui annule (jamais l'utilisateur système, contrairement à la bascule 24h) : sa
trace dans `historique_statuts`/`journal_audit` reste honnête sur qui a déclenché quoi.

**Second chemin manqué au premier passage, corrigé le même jour (audit de suivi 2026-09-21,
constaté sur 12 dossiers PROD — #27/#29/#30/#37/#41/#42/#52/#53/#60/#62/#73/#85) :**
`syncCalendrierManuelService.js` (détection d'une suppression d'événement Outlook, cron horaire —
voir §7 tableau, motif dédié `annule_depuis_outlook`) pose lui aussi `rendezvous.statut='annule'`,
via un point d'entrée totalement distinct de `PATCH /rendezvous/:id` — non couvert par la première
passe de ce correctif. Composé désormais de la même façon (`resoudreTransitionAnnulationTest` +
`workflowEngine.appliquerTransition`), mais **sans** passer par
`cloturerRendezvousAvecTransition` : ce module tient déjà sa propre transaction par rendez-vous
(verrouillage `FOR UPDATE` contre une action concurrente, voir son en-tête) et
`cloturerRendezvousAvecTransition` ouvre systématiquement la sienne — l'imbriquer aurait cassé
l'atomicité. Composition inline à la place, dans la transaction déjà ouverte, même patron que
`basculeTestNonRealiseService.executerBasculeTestNonRealise` (qui a la même contrainte). Action
`journal_audit` dédiée : `dossier_transition_test_non_realise_annulation_sync_outlook`.

**Rattrapage ponctuel** (`scripts/rattraperAnnulationsSyncOutlookNonSynchronisees.js`, même patron
que `scripts/corrigerRendezvousDesynchronises.js` pour le dossier #127) : les dossiers déjà
`annule` via ce chemin AVANT le correctif restent bloqués indéfiniment — aucun nouvel événement ne
se déclenche sur un rendez-vous déjà `annule`. Sélection dynamique (dossier encore `test_planifie`
+ au moins un rendez-vous `test`/`annule`), réutilise `resoudreTransitionAnnulationTest` telle
quelle. Vérifié sur DEV le 2026-09-21 (rendez-vous de test synthétique inséré directement en base,
statut `annule`, motif `annule_depuis_outlook`, sur un dossier `test_planifie` existant) : bascule
correcte vers `test_non_realise`, aucun autre rendez-vous du dossier touché, idempotence confirmée
sur un second passage (0 candidat restant).

### 7.5 Filet de sécurité "présence confirmée jamais évaluée" (audit 2026-09-21, dossiers #20/#21/#23)

Angle mort distinct de `annule` ci-dessus : `listerRendezvousTestNonRealisesAutomatiquement` (§
absent, tableau ci-dessus) exclut **définitivement** — pas seulement "pas encore" — tout
rendez-vous dont `date_presence_confirmee` est renseigné (`whereNull`, voir son commentaire
d'en-tête dans `rendezvousRepository.js`). Un rendez-vous "Présent(e)" confirmé par un
formateur/inspecteur, jamais suivi d'une évaluation soumise, ne rentrait donc dans AUCUN des
mécanismes de synchronisation existants — dossier bloqué en `test_planifie` sans limite de temps.

`basculeTestNonRealiseService.executerBasculePresenceConfirmeeSansEvaluation(entite)` — même
fichier, même cron horaire (`basculeTestNonRealiseJob.executerPourToutesLesEntitesActives`, un
`try`/`catch` indépendant de la bascule `absent` pour qu'un échec de l'un n'empêche jamais
l'autre) :

- Sélection (`rendezvousRepository.listerRendezvousPresenceConfirmeeSansEvaluation`) : dossier
  `test_planifie`, `rendezvous.type_rdv='test'`, `statut` encore `prevu`/`confirme` (jamais
  `honore` — seule valeur qu'`evaluationEngine.enregistrerEvaluation` pose, donc seul signal fiable
  d'"aucune évaluation enregistrée"), `date_presence_confirmee` **non nul**, et **`date_presence_
  confirmee` + 72h < maintenant**.
- **Délai de 72h, pas 24h** (`DELAI_GRACE_PRESENCE_SANS_EVALUATION_HEURES`, distinct de
  `DELAI_GRACE_BASCULE_HEURES` de la bascule `absent`) : le compte à rebours démarre à la
  confirmation de présence (le créneau a par définition déjà eu lieu), pas à `date_heure`. Choisi
  pour couvrir un test réalisé un vendredi et évalué le lundi suivant (weekend non travaillé) sans
  déclencher à tort — 24h aurait basculé ce cas dès le samedi.
- **Ne touche JAMAIS `rendezvous.statut` ni `date_presence_confirmee`** — contrainte utilisateur
  explicite, vérifiée par un test dédié
  (`basculeTestNonRealiseService.test.js`, "ne doit JAMAIS appeler changerStatutRendezvous") : appel
  direct à `workflowEngine.appliquerTransition` sur le dossier uniquement, jamais composé avec
  `rendezvousService.changerStatutRendezvous` (contrairement à `absent`/`annule` ci-dessus). Le
  rendez-vous continue donc d'afficher son statut réel (ex. "Présence confirmée") dans la colonne
  "Rendez-vous" pendant que la colonne "Statut" affiche "Test non réalisé" — les deux colonnes
  restent des informations indépendantes (voir §7.3), jamais l'une déduite de l'autre.
- Action `journal_audit` dédiée : `dossier_transition_test_non_realise_presence_sans_evaluation_
  automatique`.
- Idempotent par construction, même raisonnement que la bascule `absent` : un dossier déjà basculé
  ne réapparaît plus au run suivant (`statuts.code = 'test_planifie'` fait partie du filtre de
  sélection).

Vérifié en conditions réelles sur DEV le 2026-09-21 (script ad hoc, non conservé) : les 3 dossiers
fixtures reproduisant ce cas (`CANDIDAT1 CANDIDAT1`/`CasC VERIF-BASCULE-C-PRESENT`/
`Hotel TEST-SEED 04`, présence confirmée le 2026-09-09/10) basculent correctement vers
`test_non_realise`, leurs 3 rendez-vous restant byte-for-byte inchangés ; un second passage
immédiat ne trouve plus aucun dossier éligible (idempotence confirmée).

### 7.6 Filet de sécurité horaire "rattrapage annulation test" (audit de suivi 2026-09-21)

Le correctif §7.4 ne compose la transition qu'AU MOMENT où `rendezvous.statut` passe à `annule` —
sur les deux chemins connus à cette date (`PATCH /rendezvous/:id`, `syncCalendrierManuelService.js`).
Un dossier déjà `annule` **avant** ces deux correctifs, ou basculé par un **troisième chemin**
aujourd'hui inconnu qui poserait `annule` sans composer la transition (exactement le trou constaté
sur `syncCalendrierManuelService.js` avant son propre correctif), resterait bloqué en
"Test planifié" indéfiniment — aucun nouvel événement ne se déclenche sur un rendez-vous déjà
`annule`.

`rattrapageAnnulationTestService.executerRattrapageAnnulationTest(entite)` — même patron que
`basculeTestNonRealiseService.executerBasculeTestNonRealise` (un dossier par transaction, jamais un
lot entier), démarré par `jobs/rattrapageAnnulationTestCron.js` (`'0 * * * *'`, verrou en mémoire
anti-chevauchement, chargé en dev ET en prod via `ACTIVER_CRONS_INTERNES`/`server.js` — même
mécanisme d'enregistrement que `basculeTestNonRealiseCron.js`/`syncCalendrierManuelCron.js`) :

- Sélection (`rendezvousRepository.listerDossiersAnnulesNonSynchronises`) : dossier ENCORE
  `test_planifie` portant au moins un rendez-vous `type_rdv='test'` `statut='annule'` — **aucune
  condition sur le motif ni sur l'origine de l'annulation**, contrairement à un correctif ciblé sur
  un chemin précis : reste utile même si tous les chemins connus restent corrects indéfiniment.
- Réutilise `rendezvousService.resoudreTransitionAnnulationTest` telle quelle (même fonction de
  décision que §7.4/§7.5) — un dossier qui ne remplirait plus les conditions au moment précis de
  l'écriture (déjà refermé autrement entre-temps) est ignoré, jamais une erreur. Idempotent par
  construction : un dossier déjà corrigé (par ce cron ou par une transition immédiate) ne
  réapparaît plus au run suivant.
- Action `journal_audit` dédiée par dossier corrigé — `dossier_transition_test_non_realise_
  annulation_rattrapage` — distincte de `..._annulation` (PATCH manuel), `..._annulation_sync_
  outlook` et `..._automatique` (bascule 24h absence) : trace que CETTE transition précise vient du
  filet de sécurité horaire, pas d'un événement identifié. Action de passage supplémentaire,
  `cron_rattrapage_annulation_test`, même patron que `cron_bascule_test_non_realise` — confirme que
  le cron tourne bien même sur un run à 0 correction.
- `scripts/rattraperAnnulationsTestNonSynchronisees.js` (ex-`rattraperAnnulationsSyncOutlookNon
  Synchronisees.js`, renommé une fois ce filet devenu générique) reste disponible pour forcer une
  correction immédiate sans attendre le prochain passage horaire — même rôle que
  `scripts/executerBasculeTestNonRealise.js`, appelle désormais la même fonction de service que le
  cron.

Vérifié sur DEV le 2026-09-21 : job complet (`rattrapageAnnulationTestJob.
executerPourToutesLesEntitesActives`, pas seulement la fonction de service) exécuté deux fois sur un
dossier candidat synthétique — 1er passage : dossier corrigé (`test_planifie` → `test_non_realise`),
`cron_rattrapage_annulation_test` journalisé pour les deux entités actives (`accecit` ET `adaptel`,
cette dernière à 0 candidat sans cas particulier, confirmant la généricité) ; 2e passage : 0
candidat, idempotence confirmée.

---

## Prochaines étapes techniques (suite à la décision § 1.7)

1. **Service de chiffrement NIR** : créer `backend/src/core/securite/nirCipher.js` (AES-256-GCM, fonctions `chiffrer(nirClair)` / `dechiffrer(nirChiffre, iv)`), remplaçant la logique ad hoc actuellement absente — aucun autre module ne doit accéder au NIR sans passer par ce service.
2. **Clé de chiffrement dans Azure Key Vault** : créer le secret (nom à définir, ex. `nir-encryption-key`), configurer l'accès applicatif (Managed Identity en prod, `az login`/`DefaultAzureCredential` en local) — bloqué en attente des accès Azure (cf. [[decision-nir-keyvault]]).
3. **Fondations de l'intégration Graph API** : compléter `backend/src/integrations/stockage/azureOneDriveConnector.js` (actuellement stub) pour l'upload/download/suppression réels via `@microsoft/microsoft-graph-client` + `@azure/identity` ; vérifier l'auth (app registration, permissions Graph `Files.ReadWrite` scopées au dossier ACCECIT).

## Points laissés ouverts (hors périmètre de ce document)

- Mapping détaillé des champs SmartOF (endpoint, auth, structure du payload) — à documenter séparément comme prévu par CLAUDE.md.
- Choix S3-compatible vs API native pour le connecteur OVH (`.env.example` note ce point comme non tranché).
~~Emplacement et rotation de la clé de chiffrement du NIR~~ — **tranché le 2026-07-16** : Azure Key Vault retenu (accès en attente côté équipe, cf. point ouvert n°4 de `docs/schema-bdd-proposition.md`).
- Job de purge RGPD (candidats non retenus, `duree_conservation_mois`) — non implémenté à ce stade.
- Authentification par session et RBAC (design déjà décrit par CLAUDE.md, mais `auth.middleware.js`/`rbac.middleware.js`/`core/auth/*` toujours vides — toutes les routes API actuelles sont donc non protégées) : voir point ouvert n°5 de `docs/schema-bdd-proposition.md` pour le détail et les questions restant à trancher.
