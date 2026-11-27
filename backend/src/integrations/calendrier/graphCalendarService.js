// Réutilise l'authentification Graph déjà en place pour SharePoint/OneDrive et l'envoi d'email
// (même app registration, mêmes secrets Key Vault graph-client-id/graph-client-secret/
// graph-tenant-id) — dupliquer la récupération des secrets/le ClientSecretCredential ici referait
// exactement ce que graphClient.js fait déjà (voir aussi graphMailProvider.js, même pattern).
// Nécessite d'ajouter la permission d'application "Calendars.ReadWrite" (consentement admin) à
// cette app registration — déjà accordée et testée côté Microsoft 365, un 403
// éventuel ici est donc un bug d'appel, pas un défaut de permission.
// Non déstructuré exprès, même raison que graphMailProvider.js : les tests mockent
// `graphClient.obtenirClientGraph` via `t.mock.method`, qui ne fonctionne que si l'appel passe
// par la propriété du module (une déstructuration figerait la référence dès le require).
const graphClient = require('../stockage/graphClient');
const { traduireErreurGraph } = require('../stockage/erreursGraph');

const PERMISSION_GRAPH_CALENDRIER = 'Calendars.ReadWrite';
// Code Graph d'un élément absent de la boîte interrogée (constaté en production, 2026-10-01).
const CODE_GRAPH_EVENEMENT_INTROUVABLE = 'ErrorItemNotFound';

// Calendriers départementaux partagés ACCECIT : les tests
// Inspecteur (postes bureau) et Formateur (postes hôtel) sont routés vers deux calendriers
// distincts par défaut, jamais la boîte personnelle de chaque formateur/inspecteur — sauf exception
// explicite (voir resoudreCalendrierPourUtilisateur/calendrier_personnel, migration 063, plus bas).
// CORRECTIF : formation@accecit.com, présenté ici comme une boîte "départementale
// partagée" neutre, s'est avéré être EN RÉALITÉ la boîte Microsoft 365 personnelle de Tiana (voir
// scripts/definirLieuxCalendrierFormateursAccecit.js) — gardé tel quel comme repli par rôle pour
// tout AUTRE formateur qui n'aurait pas sa propre exception, mais ne plus supposer qu'il s'agit
// d'une ressource neutre partageable sans conséquence. En dur ici, comme BOITE_EXPEDITRICE dans
// graphMailProvider.js : si une future entité utilise elle aussi Microsoft Graph pour ses
// calendriers de test avec un autre routage, en faire une valeur de configuration par entité
// plutôt que d'ajouter un branchement ici (voir Modularité, CLAUDE.md — ce module reste, comme
// rendezvousService.js qui l'appelle, volontairement "ACCECIT-flavored").
const CALENDRIER_PAR_ROLE = {
  formateur: 'formation@accecit.com',
  // test-tertiaire@accecit.com remplace tertiaire2@accecit.com — permissions
  // Calendars.ReadWrite déjà accordées et testées sur cette nouvelle boîte (voir
  // checklist-mise-en-prod.md), même app registration que ci-dessus.
  inspecteur: 'test-tertiaire@accecit.com',
};

function resoudreCalendrierParRole(roleCode) {
  const email = CALENDRIER_PAR_ROLE[roleCode];
  if (!email) {
    throw new Error(`Aucun calendrier Outlook configuré pour le rôle "${roleCode}".`);
  }
  return email;
}

// Exception compte par compte au routage par rôle ci-dessus (migration 063, demande utilisateur
// 2026-09-10) : un formateur/inspecteur dont `calendrier_personnel` est activé voit ses rendez-vous
// créés directement sur SA PROPRE boîte Microsoft 365 (`utilisateur.email`) plutôt que le
// calendrier départemental partagé — reste le comportement par défaut (`calendrier_personnel`
// false) pour tous les autres, cohérent avec la décision du 2026-08-26 ci-dessus. À utiliser à la
// place de resoudreCalendrierParRole partout où un utilisateur complet (pas seulement son
// role_code) est disponible — voir rendezvousService.js, seul appelant actuel des deux.
function resoudreCalendrierPourUtilisateur(utilisateur) {
  if (utilisateur.calendrier_personnel) {
    if (!utilisateur.email) {
      throw new Error(`Calendrier personnel demandé pour l'utilisateur #${utilisateur.id}, mais aucun email renseigné.`);
    }
    return utilisateur.email;
  }
  // Rôle principal s'il a un calendrier, sinon le premier rôle supplémentaire qui en a un (ex. un
  // Planning qui est aussi Formateur Hôtellerie).
  const roleCalendrier = CALENDRIER_PAR_ROLE[utilisateur.role_code]
    ? utilisateur.role_code
    : (utilisateur.roles_codes ?? []).find((code) => CALENDRIER_PAR_ROLE[code]) ?? utilisateur.role_code;
  return resoudreCalendrierParRole(roleCalendrier);
}

// Graph attend un datetime SANS suffixe de fuseau dans le corps de dateTimeTimeZone (le fuseau est
// porté séparément par le champ `timeZone`, toujours 'UTC' ici) — contrairement à un ISO complet
// avec offset utilisé partout ailleurs dans ce projet (ex. rendezvous.date_heure). `dateIso` reçu
// ici est un ISO complet (avec offset ou 'Z') ; on le fait transiter par un objet Date pour repartir
// d'une représentation UTC propre, puis on retire le seul 'Z' que toISOString() ajoute.
function versDateTimeGraphUtc(dateIso) {
  return new Date(dateIso).toISOString().replace('Z', '');
}

// Tous les événements du calendrier départemental sur la plage demandée — le calendrier hebdomadaire
// (CalendrierHebdomadaireDisponibilite.jsx) est purement informatif depuis l'audit 2026-08-26 (ne
// bloque plus aucune sélection, voir `desactive` côté front), donc plus de filtrage par personne
// ici : un calendrier partagé par département doit refléter TOUTE l'activité du département, pas
// seulement celle du formateur/inspecteur actuellement sélectionné dans le dropdown. Filtrage par
// organisateur/participant retiré le même jour (audit complémentaire) — c'était la cause du bug
// "rien ne s'affiche" pour un inspecteur/formateur donné : les événements réels du calendrier
// partagé (créés directement dans Outlook par l'équipe, ex. "MEP TOM Ford", "CROUS DAVIEL") ont pour
// organisateur la boîte départementale elle-même et pour attendees des collègues divers — jamais la
// personne précise sélectionnée côté app — donc l'ancien filtre organisateur===personne||
// attendees.includes(personne) excluait systématiquement tout, même quand Graph renvoyait bien des
// événements (vérifié par appel direct à calendarView : 18 événements bruts sur tertiaire2@accecit.com
// pour la semaine du 24/08, tous éliminés par ce filtre).
// `Prefer: outlook.timezone="UTC"` explicite plutôt que de compter sur le défaut Graph (UTC sans
// header, mais non garanti selon la version d'API) : dateTime renvoyé sans suffixe de fuseau,
// toujours interprété comme UTC ici.
async function obtenirDisponibilites(emailCalendrier, dateDebutIso, dateFinIso) {
  let reponse;
  try {
    // `obtenirClientGraph()` inclus dans ce try (audit 2026-08-27, pas seulement l'appel
    // `.get()` plus bas) : la construction du client va chercher les secrets Key Vault puis
    // acquiert un token Microsoft, deux appels réseau qui peuvent échouer avec le même genre
    // d'erreur réseau (timeout, hôte injoignable) qu'un échec de `calendarView` lui-même — les
    // deux méritent la même traduction en message métier lisible plutôt qu'une erreur technique
    // brute remontée telle quelle jusqu'à rendezvousService/l'API.
    const client = await graphClient.obtenirClientGraph();
    reponse = await client
      .api(`/users/${emailCalendrier}/calendarView`)
      .header('Prefer', 'outlook.timezone="UTC"')
      .query({ startDateTime: dateDebutIso, endDateTime: dateFinIso })
      .select('start,end,subject,isAllDay')
      // Volume hebdomadaire par département largement sous cette limite en pratique (quelques
      // dizaines de tests/semaine au plus) — pas de gestion de pagination (@odata.nextLink) ici,
      // à revisiter si ce volume change significativement.
      .top(250)
      .get();
  } catch (erreur) {
    throw traduireErreurGraph(erreur, `lecture du calendrier "${emailCalendrier}"`, {
      permission: PERMISSION_GRAPH_CALENDRIER,
    });
  }

  // `subject` peut être absent/vide (événement privé, ou champ jamais renseigné côté Outlook) —
  // le repli ("Occupé") est décidé côté front (CalendrierHebdomadaireDisponibilite.jsx), pas ici :
  // ce service reste une transcription fidèle de ce que Graph renvoie, `sujet` peut donc valoir
  // `null`. `journeeEntiere` (renommé depuis `isAllDay` Graph, convention française du projet) :
  // permet au front de regrouper ces événements dans un bandeau dédié plutôt que de les répéter sur
  // chaque créneau de 15 min de la journée (audit lisibilité 2026-08-26).
  return (reponse.value ?? []).map((evenement) => ({
    debut: `${evenement.start.dateTime}Z`,
    fin: `${evenement.end.dateTime}Z`,
    sujet: evenement.subject || null,
    journeeEntiere: evenement.isAllDay === true,
  }));
}

// Crée l'événement réel sur le calendrier départemental — jamais d'`attendees` (audit 2026-08-28,
// corrige une double notification) : le calendrier cible (formation@/tertiaire2@) appartient déjà
// au département concerné, l'événement y est créé directement, aucun participant à inviter. Un
// `attendee` sur ce payload déclenchait l'envoi natif d'une invitation Outlook standard au
// formateur/inspecteur (boutons Accepté/À confirmer/Refusé/Proposer un nouvel horaire) EN PLUS de
// notre propre email personnalisé ("Nouveau candidat à évaluer", voir invitationTestService.js) —
// et son équivalent "Annulé : ..." lors de la suppression de l'événement au moment d'une
// replanification (voir supprimerEvenement plus bas, appelé par rendezvousService.js) : deux
// notifications pour une seule action, dont une jamais voulue. `participantEmail` conservé
// uniquement pour identifier la personne dans le message d'erreur ci-dessous en cas d'échec —
// `organizer` reste de toute façon imposé par Graph comme la boîte départementale elle-même en
// contexte App-only, jamais modifiable ici.
async function creerEvenement(emailCalendrier, { sujet, corps, debutIso, finIso, lieuLibelle, participantEmail }) {
  const client = await graphClient.obtenirClientGraph();
  const payload = {
    subject: sujet,
    body: { contentType: 'HTML', content: corps ?? '' },
    start: { dateTime: versDateTimeGraphUtc(debutIso), timeZone: 'UTC' },
    end: { dateTime: versDateTimeGraphUtc(finIso), timeZone: 'UTC' },
  };
  if (lieuLibelle) {
    payload.location = { displayName: lieuLibelle };
  }

  try {
    return await client.api(`/users/${emailCalendrier}/events`).post(payload);
  } catch (erreur) {
    throw traduireErreurGraph(erreur, `création de l'événement pour "${participantEmail}"`, {
      permission: PERMISSION_GRAPH_CALENDRIER,
    });
  }
}

// Lit l'état ACTUEL d'un événement précis (voir syncCalendrierManuelService.js, dossier "un agent
// modifie/annule un test directement dans Outlook") — un formateur/inspecteur ou un agent
// Accueil/Coordination peut déplacer ou supprimer l'événement à même le calendrier départemental,
// en dehors de l'app : c'est ce que ce sync détecte, périodiquement, en relisant chaque événement
// par son id plutôt qu'en diffant tout le calendrier (voir obtenirDisponibilites ci-dessus, qui
// reste, lui, un usage purement informatif/non scopé à nos propres rendez-vous).
// Renvoie null ("événement supprimé") UNIQUEMENT sur 404 ErrorItemNotFound — c'est le signal
// qu'utilise l'appelant pour détecter une annulation manuelle. Correctif 2026-10-01 : auparavant,
// tout 404 valait suppression ; or Graph répond aussi 404 (autre code, ex. ErrorInvalidUser) pour
// une BOÎTE inconnue — jamais une preuve que l'événement a disparu. Toute autre réponse (autre 404,
// 401, 403, 5xx, erreur réseau) lève une erreur, qui garde `statusCode`/`codeGraph` de la réponse
// d'origine pour la trace (voir syncCalendrierManuelService.js). `Prefer: outlook.timezone="UTC"` :
// même raison qu'obtenirDisponibilites, nécessaire pour comparer `start.dateTime` à
// rendezvous.date_heure sans ambiguïté de fuseau.
async function obtenirEvenement(emailCalendrier, outlookEventId) {
  const client = await graphClient.obtenirClientGraph();
  try {
    return await client
      .api(`/users/${emailCalendrier}/events/${outlookEventId}`)
      .header('Prefer', 'outlook.timezone="UTC"')
      .select('start,end,subject')
      .get();
  } catch (erreur) {
    if (erreur?.statusCode === 404 && erreur?.code === CODE_GRAPH_EVENEMENT_INTROUVABLE) return null;
    const traduite = traduireErreurGraph(erreur, `lecture de l'événement "${outlookEventId}" dans "${emailCalendrier}"`, {
      permission: PERMISSION_GRAPH_CALENDRIER,
    });
    traduite.statusCode = erreur?.statusCode ?? null;
    traduite.codeGraph = erreur?.code ?? null;
    throw traduite;
  }
}

// Libère le créneau lors d'une replanification (voir rendezvousService.creerRendezvous, corrige la
// fuite identifiée à l'audit du 2026-08-26 : sans cet appel, l'ancien événement restait occupé
// indéfiniment sur le calendrier départemental même une fois le rendez-vous Neon neutralisé).
// 404 traité comme un succès (même principe que graphUploadFichier.js/azureOneDriveConnector.js,
// "item déjà absent") : l'événement a pu être supprimé manuellement dans Outlook entre-temps, ça
// ne doit jamais faire échouer la nouvelle planification déjà confirmée par ailleurs.
async function supprimerEvenement(emailCalendrier, outlookEventId) {
  const client = await graphClient.obtenirClientGraph();
  try {
    await client.api(`/users/${emailCalendrier}/events/${outlookEventId}`).delete();
  } catch (erreur) {
    if (erreur?.statusCode === 404) return;
    throw traduireErreurGraph(erreur, `suppression de l'événement "${outlookEventId}"`, {
      permission: PERMISSION_GRAPH_CALENDRIER,
    });
  }
}

module.exports = {
  CALENDRIER_PAR_ROLE,
  resoudreCalendrierParRole,
  resoudreCalendrierPourUtilisateur,
  obtenirDisponibilites,
  creerEvenement,
  obtenirEvenement,
  supprimerEvenement,
};
