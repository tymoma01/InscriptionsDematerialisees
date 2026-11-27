const db = require('../../db/knex');
const dossierRepository = require('../dossier/dossierRepository');
const notesDossierRepository = require('../dossier/notesDossierRepository');
const rendezvousRepository = require('./rendezvousRepository');
const motifRepository = require('../motifs/motifRepository');
const utilisateurRepository = require('../auth/utilisateurRepository');
const lieuRepository = require('../lieux/lieuRepository');
const graphCalendarService = require('../../integrations/calendrier/graphCalendarService');
const { DUREE_TEST_MINUTES } = require('../../integrations/notifications/generateurIcs');
const { ROLES } = require('../auth/rbac');
const { rolesAvecPermission } = require('../auth/permissions');
const { avecRoleEvaluateur, secteurDuDossier } = require('./roleEvaluateur');
const env = require('../../config/env');

const CATEGORIE_MOTIF_DESISTEMENT = 'desistement';
// « Autre motif » : toujours proposé en dernier, et seul motif exigeant une précision libre.
const CODE_MOTIF_AUTRE = 'autre';
const PRECISION_MOTIF_LONGUEUR_MAX = 200;
// Motifs posés uniquement par des traitements automatiques (bascule « test non réalisé »,
// synchronisation Outlook, NSPP formateur) : jamais proposés ni acceptés pour une saisie manuelle.
const CODES_MOTIFS_DESISTEMENT_SYSTEME = Object.freeze(['test_non_realise', 'annule_depuis_outlook']);

// Un même formateur peut désormais évaluer jusqu'à 2 candidats sur un même créneau exact (ajout
// métier — auparavant 1 seul) : constante simple plutôt que pilotée par la config d'entité, cette
// demande ne visait qu'ACCECIT et ne mentionne aucune variation par entité.
const CAPACITE_MAX_FORMATEUR_PAR_CRENEAU = 2;

// Workflow v4 (retrait de en_attente_verdict, responsable de projet, 2026-07-31) : la
// replanification reste possible à tout moment tant que le dossier est test_planifie, SAUF dans
// les DELAI_MIN_REPLANIFICATION_MINUTES minutes précédant le rendez-vous actuel — passé ce seuil,
// le formateur peut déjà être en train d'évaluer le candidat, et une replanification créerait un
// nouveau rendez-vous sans que personne n'ait prévenu ni le formateur ni le candidat déjà sur
// place. Ne s'applique volontairement PAS à une replanification depuis test_non_realise/invalide
// (voir verifierDelaiAvantReplanification ci-dessous) : dans ces deux cas le formateur a déjà agi
// sur l'ancien rendez-vous (absence constatée ou test évalué), il n'y a plus de créneau en cours à
// protéger — seule une replanification qui laisse le dossier en test_planifie (donc le même
// rendez-vous encore "en attente") est concernée.
const DELAI_MIN_REPLANIFICATION_MINUTES = 30;
const CODE_ACTION_REPLANIFIER_TEST = 'replanifier_test';
const STATUT_PROTEGE_PAR_DELAI_REPLANIFICATION = 'test_planifie';

// 'honore' (audit 2026-08-20, dossiers #89/#91/#85/#74/#69) : posé uniquement par
// evaluationEngine.enregistrerEvaluation quand une évaluation valide fait aboutir le dossier à
// valide_pret_embauche/valide_envoi_formation — le test a réellement eu lieu et conclu
// positivement, distinct de 'confirme' (présence confirmée À L'AVANCE, avant le test, jamais un
// constat a posteriori). Jamais choisi par un agent via changerStatutRendezvous ce jour (pas de
// bouton dédié) : listé ici pour que la validation de forme l'accepte quand
// evaluationEngine l'écrit via rendezvousRepository.mettreAJourStatutRendezvous.
const STATUTS_AUTORISES = ['prevu', 'confirme', 'absent', 'annule', 'honore'];
// Statuts qui constituent un désistement (CLAUDE.md, besoin Accueil/Coordination : "motif de
// désistement enregistré systématiquement, pour objectiver le phénomène et nourrir le futur
// tableau de bord") — 'absent' (non présenté le jour J) et 'annule' (désistement annoncé à
// l'avance) sont les deux façons dont un candidat ne donne pas suite à un rendez-vous.
const STATUTS_DESISTEMENT = ['absent', 'annule'];

// Statut technique posé automatiquement (jamais choisi par un agent — absent de
// STATUTS_AUTORISES/statutBodySchema ci-dessus, changerStatutRendezvous le rejetterait) sur
// l'ancien rendez-vous actif d'un dossier quand un nouveau rendez-vous du même type est créé (voir
// creerRendezvous ci-dessous) — corrige la cause racine des doublons observés en base (audit du
// 2026-08-13, dossier #88, rendez-vous 61-65) : jusqu'ici, aucune transition ne referme jamais
// l'ancien rendez-vous lors d'une replanification, les deux restaient 'prevu' en parallèle.
// N'a AUCUN effet sur categoriserStatutRendezvous/le panneau historique (voir plus bas) : "Replanifié"
// y était déjà déduit de "ce n'est pas le plus récent actif", jamais de la valeur exacte de
// `statut` — un rendez-vous à STATUT_REMPLACE continue donc de s'afficher "Replanifié" sans aucun
// changement de ce côté.
const STATUT_REMPLACE = 'remplace';

// Libellés des postes, propre à cette entité (voir Modularité, CLAUDE.md) — même mapping que
// invitationTestService.js/TableauDeBordAccueil.jsx/VerificationPieces.jsx/Planification.jsx,
// dupliqué plutôt que partagé (voir CLAUDE.md conventions du projet) : un code absent (poste
// ajouté au formulaire mais pas encore ici) retombe simplement sur le code brut plutôt que
// d'échouer. Utilisé ici pour le subject de l'événement Outlook (voir creerRendezvous ci-dessous).
const LIBELLES_POSTE_PAR_CODE_ACCECIT = {
  nettoyage: 'Nettoyage',
  vitrerie: 'Vitrerie',
  machiniste: 'Machiniste',
  chef_equipe: "Chef d'équipe",
  autres: 'Autres',
  femme_valet_chambre: 'Femme/Valet de chambre',
  cafetier: 'Cafétier(ère)',
  equipier: 'Équipier(ère)',
  gouvernant: 'Gouvernant(e)',
};
function libellePoste(code) {
  return LIBELLES_POSTE_PAR_CODE_ACCECIT[code] ?? code;
}

// Sujet des événements Outlook créés pour un FORMATEUR uniquement (jamais un inspecteur, voir son
// branchement dans creerRendezvous ci-dessous — décision utilisateur, 2026-08-28) : "<Position>
// <Prénom Nom du candidat>", tout en majuscules, la position étant une abréviation du poste testé
// plutôt que son libellé complet (LIBELLES_POSTE_PAR_CODE_ACCECIT ci-dessus, réservé à
// l'inspecteur/au corps de l'événement). Remplace l'ancien sujet "Test ACCECIT — {Formateur} /
// {Candidat} — {Poste(s)}", jugé trop long pour un repérage rapide dans le calendrier
// départemental formation@accecit.com.
//
// 'femme_valet_chambre' n'a pas de code poste distinct par genre (voir postesConstantes.js/
// BlocDisponibilites.jsx, une seule case à cocher côté formulaire) — FDC/VDC se décide donc à
// partir de candidats.civilite ('madame'/'monsieur', voir dossierRepository.
// trouverDossierAvecStatutParId, candidat_civilite). Repli 'FDC/VDC' accolé si la civilité est
// absente (dossier ancien/legacy) : garde une position affichée plutôt que de faire échouer la
// création de l'événement pour ce seul motif.
const ABREVIATIONS_POSTE_FORMATEUR_ACCECIT = {
  cafetier: 'CAF',
  equipier: 'EQP',
  gouvernant: 'GOV',
};
function abreviationPosteFormateur(code, civiliteCandidat) {
  if (code === 'femme_valet_chambre') {
    if (civiliteCandidat === 'madame') return 'FDC';
    if (civiliteCandidat === 'monsieur') return 'VDC';
    return 'FDC/VDC';
  }
  return ABREVIATIONS_POSTE_FORMATEUR_ACCECIT[code] ?? code.toUpperCase();
}

// Plusieurs postes sélectionnés pour un même rendez-vous (ModalePlanificationTest.jsx, sélection
// multiple) : toutes les abréviations concaténées par '/' —
// aucun poste sélectionné : nom du candidat seul, sans préfixe de position.
function sujetEvenementFormateur(dossier, postesSelectionnes) {
  const nomCandidat = `${dossier.candidat_prenom} ${dossier.candidat_nom}`.toUpperCase();
  if (postesSelectionnes.length === 0) return nomCandidat;
  const position = postesSelectionnes
    .map((code) => abreviationPosteFormateur(code, dossier.candidat_civilite))
    .join('/');
  return `${position} ${nomCandidat}`;
}

// Placeholder de dev : tant que NODE_ENV n'est pas
// 'production' (voir config/env.js — vaut 'development' par défaut, y compris en local et sur un
// environnement de recette/staging non explicitement marqué prod), tout événement Outlook créé
// par ce module est préfixé "TEST PLATEFORME" pour qu'il ne soit jamais confondu avec un vrai test
// candidat sur le calendrier départemental partagé formation@/test-tertiaire@accecit.com. Retirer
// ce préfixe reviendra alors simplement à déployer avec NODE_ENV=production — aucun changement de
// code nécessaire à ce moment-là, voir le commentaire de NODE_ENV dans config/env.js.
// `env.NODE_ENV` lu par référence à chaque appel (jamais déstructuré au chargement du module) —
// même patron que SAUVEGARDE_EMAIL_ALERTE dans notificationEchecSauvegarde.js, nécessaire pour que
// les tests puissent muter le singleton env.js et voir l'effet sans recharger ce module.
function prefixerSujetHorsProd(sujet) {
  if (env.NODE_ENV === 'production') return sujet;
  return `TEST PLATEFORME — ${sujet}`;
}

// Erreurs métier distinctes d'une Error générique (500 opaque) : rendezvous.routes.js les
// traduit en 400/409 avec un message directement affichable à l'agent — même principe que
// ErreurInscriptionConflit dans dossierService.js.
class ErreurFormateurInvalide extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurFormateurInvalide';
  }
}

class ErreurMotifPrecision extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurMotifPrecision';
  }
}

class ErreurCreneauPris extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurCreneauPris';
  }
}

class ErreurDatePassee extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurDatePassee';
  }
}

class ErreurReplanificationTropTardive extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurReplanificationTropTardive';
  }
}

class ErreurLieuInvalide extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurLieuInvalide';
  }
}

class ErreurRendezvousDossierClos extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurRendezvousDossierClos';
  }
}

// Échec de l'appel Microsoft Graph au moment de créer l'événement réel sur le calendrier
// départemental (voir creerRendezvous ci-dessous) — distincte d'une Error générique pour que
// rendezvous.routes.js puisse renvoyer le message déjà traduit par traduireErreurGraph (401/403/
// 429...) plutôt que le message opaque du gestionnaire d'erreurs générique (app.js). Outlook est
// désormais la seule source de vérité pour la création d'un rendez-vous de test (décision
// utilisateur, 2026-08-26) : cette erreur est levée AVANT toute écriture Neon, donc rien n'est créé
// en base non plus quand elle survient — l'agent voit une erreur claire et peut retenter.
class ErreurPlanificationOutlook extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurPlanificationOutlook';
  }
}

// Audit du 2026-08-20 (dossier #32, RDV #82) : "Marquer absent" appliqué à un rendez-vous encore
// à venir (date_heure future) — rien ne l'empêchait. Une absence ne peut être constatée qu'une
// fois le créneau passé ; 'confirme'/'annule' restent autorisés à tout moment (une annulation
// s'annonce typiquement À L'AVANCE, contrairement à une absence qui se CONSTATE après coup).
class ErreurRendezvousDateNonPassee extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurRendezvousDateNonPassee';
  }
}

// Statuts de DOSSIER (pas de rendez-vous) au-delà desquels une action sur le rendez-vous de test
// associé n'a plus de sens : le dossier a déjà quitté test_planifie vers une issue (non réalisé,
// invalidé après évaluation, ou verdict final positif) — Confirmer la présence/Marquer absent/
// Marquer annulé porteraient alors sur un rendez-vous déjà tranché autrement (audit du 2026-08-20,
// dossier #84 : dossier basculé en test_non_realise par la tâche automatique, rendez-vous resté
// affiché "Prévu" avec ces 3 boutons toujours actifs, aucune vérification serveur ne les
// bloquait). Codes ACCECIT en dur, même patron que STATUTS_REPLANIFIABLES
// (frontend/pages/recruteur/Validation.jsx) : à faire évoluer en configuration si une autre entité
// réutilise ce composant (voir Modularité, CLAUDE.md) — copie tenue identique côté front, voir
// GestionRendezvous.jsx.
// 'test_realise' ajouté (workflow v5, audit 2026-08-21) : une fois le test confirmé réalisé par le
// formateur/inspecteur assigné, le rendez-vous est lui aussi tranché — Confirmer la présence/
// Marquer absent/Marquer annulé n'auraient plus de sens dessus, même raisonnement que pour les
// autres statuts déjà listés ici.
const STATUTS_DOSSIER_RENDEZVOUS_CLOS = [
  'test_realise',
  'test_non_realise',
  'invalide',
  'valide_envoi_formation',
  'valide_pret_embauche',
];

// dossierId vient toujours de l'URL (voir rendezvous.routes.js) : jamais traité sans confirmer
// au préalable qu'il appartient à l'entité résolue par entiteContext, même faille IDOR déjà
// corrigée pour les pièces justificatives et les relances.
async function verifierDossierAppartientEntite(bd, entite, dossierId) {
  const dossier = await dossierRepository.trouverDossierParId(bd, entite.id, dossierId);
  if (!dossier) {
    throw new Error(`Dossier "${dossierId}" introuvable pour l'entité « ${entite.code} ».`);
  }
}

async function listerRendezvous(entite, dossierId) {
  const bd = await db.obtenirKnex();
  await verifierDossierAppartientEntite(bd, entite, dossierId);
  return rendezvousRepository.listerRendezvousParDossier(bd, dossierId);
}

// Le cœur du besoin : passer un rendez-vous à 'absent' ou 'annule' SANS motif valide échoue —
// « systématiquement » n'est pas une option laissée à l'agent, c'est une règle imposée ici,
// jamais contournable depuis le front (même principe que la revalidation serveur des autres
// règles métier du projet — la validation front ne suffit jamais à elle seule).
async function changerStatutRendezvous(entite, { dossierId, rendezvousId, statut, motifCode, motifPrecision }, bdExistante = null) {
  if (!STATUTS_AUTORISES.includes(statut)) {
    throw new Error(`Statut de rendez-vous "${statut}" invalide (attendu : ${STATUTS_AUTORISES.join(', ')}).`);
  }

  const bd = bdExistante ?? (await db.obtenirKnex());

  // Remplace verifierDossierAppartientEntite (même vérification IDOR) : récupère en plus le code
  // et le libellé de statut du dossier, nécessaires pour le garde-fou
  // STATUTS_DOSSIER_RENDEZVOUS_CLOS ci-dessous, sans requête séparée.
  const dossier = await dossierRepository.trouverDossierAvecStatutParId(bd, entite.id, dossierId);
  if (!dossier) {
    throw new Error(`Dossier "${dossierId}" introuvable pour l'entité « ${entite.code} ».`);
  }
  // Défense en profondeur : GestionRendezvous.jsx masque déjà ces boutons dans ce cas, mais rien
  // n'empêchait jusqu'ici un appel API direct (ou un clic sur un bouton resté affiché par une
  // page non rafraîchie) de réussir silencieusement — voir audit du 2026-08-20.
  if (STATUTS_DOSSIER_RENDEZVOUS_CLOS.includes(dossier.statut_code)) {
    throw new ErreurRendezvousDossierClos(
      `Ce test est déjà clôturé (${dossier.statut_libelle}) : action sur le rendez-vous indisponible.`,
    );
  }

  const rendezvous = await rendezvousRepository.trouverRendezvousParId(bd, entite.id, rendezvousId);
  if (!rendezvous || rendezvous.dossier_id !== Number(dossierId)) {
    throw new Error(`Rendez-vous "${rendezvousId}" introuvable pour le dossier "${dossierId}".`);
  }

  // 'absent' seulement : une absence se CONSTATE après le créneau, jamais avant (voir
  // ErreurRendezvousDateNonPassee ci-dessus) — 'confirme'/'annule' restent autorisés à tout
  // moment, aucune contrainte de date sur eux.
  if (statut === 'absent' && new Date(rendezvous.date_heure) >= new Date()) {
    throw new ErreurRendezvousDateNonPassee(
      "Impossible de marquer ce rendez-vous absent : le créneau n'est pas encore passé.",
    );
  }

  let motifId = null;
  let precisionEnregistree = null;
  if (STATUTS_DESISTEMENT.includes(statut)) {
    if (!motifCode) {
      throw new Error(`Un motif de désistement est obligatoire pour passer un rendez-vous au statut "${statut}".`);
    }
    const motif = await motifRepository.trouverMotifParCode(bd, entite.id, CATEGORIE_MOTIF_DESISTEMENT, motifCode);
    if (!motif) {
      throw new Error(`Motif de désistement "${motifCode}" non configuré pour l'entité « ${entite.code} ».`);
    }
    motifId = motif.id;
    if (motif.code === CODE_MOTIF_AUTRE) {
      precisionEnregistree = verifierPrecisionMotif(motifPrecision);
    }
  }
  // Un statut hors désistement ('prevu'/'confirme') repart d'un motif nul : un motif de
  // désistement resterait trompeur si le rendez-vous est ensuite reprogrammé/reconfirmé.

  return rendezvousRepository.mettreAJourStatutRendezvous(bd, rendezvousId, { statut, motifId, motifPrecision: precisionEnregistree });
}

// Précision exigée pour « Autre motif » : renvoie le texte nettoyé, ou lève ErreurMotifPrecision.
function verifierPrecisionMotif(motifPrecision) {
  const precision = typeof motifPrecision === 'string' ? motifPrecision.trim() : '';
  if (!precision) {
    throw new ErreurMotifPrecision('Précisez le motif : la précision est obligatoire pour « Autre motif ».');
  }
  if (precision.length > PRECISION_MOTIF_LONGUEUR_MAX) {
    throw new ErreurMotifPrecision(`La précision du motif ne doit pas dépasser ${PRECISION_MOTIF_LONGUEUR_MAX} caractères.`);
  }
  return precision;
}

// Motifs proposés à un agent : sans les motifs réservés au système, « Autre motif » en dernier
// (tri stable, l'ordre de la base est conservé pour les autres).
function motifsDesistementSaisissables(motifs) {
  const proposes = motifs.filter((motif) => !CODES_MOTIFS_DESISTEMENT_SYSTEME.includes(motif.code));
  return [
    ...proposes.filter((motif) => motif.code !== CODE_MOTIF_AUTRE),
    ...proposes.filter((motif) => motif.code === CODE_MOTIF_AUTRE),
  ];
}

async function listerMotifsDesistement(entite) {
  const bd = await db.obtenirKnex();
  const motifs = await motifRepository.listerMotifsParCategorie(bd, entite.id, CATEGORIE_MOTIF_DESISTEMENT);
  return motifsDesistementSaisissables(motifs);
}

// Filtres imposés par le rôle sur GET /api/dossiers/rendezvous ("Suivi des tests") — sortis de
// la route (dossiers.routes.js) en fonction pure pour être testables sans infrastructure HTTP ni
// base (voir rendezvousService.test.js). Formateur/Inspecteur : ne voient que LEURS rendez-vous,
// quoi qu'envoie le client (formateurId forcé à leur propre id, comportement historique inchangé).
// Inspecteur EN PLUS : secteur Tertiaire uniquement
// (typePoste 'bureau'), même règle que evaluationEngine.listerRendezvousAEvaluer — la garde
// d'assignation (creerRendezvous plus bas) n'empêche pas à elle seule qu'un rendez-vous déjà
// assigné devienne Hôtellerie (postes modifiés après coup via "Modifier", dossier sans poste au
// moment de l'assignation). Tous les autres rôles : formateurId demandé par le client, aucun filtre
// de secteur.
// Plusieurs rôles (`roleCode` peut être la liste des rôles) : une restriction ne s'applique que si TOUS
// les rôles qui donnent accès à cette liste l'imposent (union des droits).
function filtresListeRendezvousTestParRole({ roleCode, utilisateurId, formateurIdDemande }) {
  const roles = rolesAvecPermission(roleCode, 'consultationRendezvousTest');
  const tousParmi = (codes) => roles.length > 0 && roles.every((code) => codes.includes(code));
  return {
    formateurId: tousParmi([ROLES.FORMATEUR, ROLES.INSPECTEUR]) ? utilisateurId : formateurIdDemande,
    // Formateur Tertiaire et Planning Tertiaire : secteur Tertiaire uniquement.
    typePoste: tousParmi([ROLES.INSPECTEUR, ROLES.PLANNING_TERTIAIRE]) ? 'bureau' : null,
  };
}

// Vue d'ensemble des rendez-vous de test de l'entité, tous dossiers confondus (page
// Planification côté Coordination) — contrairement à listerRendezvous ci-dessus, ne prend pas de
// dossierId : rien à vérifier côté IDOR, la portée est déjà l'entité entière (voir
// entiteContext), pas un dossier précis.
// Postes recherchés exposés à plat (postesBureau/postesHotel) pour la colonne "Poste" de
// Planification.jsx — même patron que dossierService.listerDossiers.
async function listerRendezvousTest(entite, { aVenirSeulement, formateurId, dateDebut, dateFin, typePoste } = {}) {
  const bd = await db.obtenirKnex();
  const rendezvous = await rendezvousRepository.listerRendezvousTest(bd, entite.id, {
    aVenirSeulement,
    formateurId,
    dateDebut,
    dateFin,
    typePoste,
  });
  return rendezvous.map(({ donnees_disponibilites, donnees_coordonnees, statut_force, ...reste }) => ({
    ...reste,
    postesBureau: donnees_disponibilites?.posteBureau ?? [],
    postesHotel: donnees_disponibilites?.posteHotel ?? [],
    // Colonne "Expérience", même patron que postesBureau/postesHotel
    // ci-dessus.
    experience: donnees_disponibilites?.experience ?? null,
    // Colonne "Code postal", extrait du bloc 'coordonnees' — même patron que
    // dossierService.listerDossiers (candidat_telephone/candidat_email).
    candidat_code_postal: donnees_coordonnees?.codePostal ?? null,
    // Badge "Statut forcé manuellement" (audit 2026-09-22, dossiers #16/#54) — `statut_force` brut
    // (rendezvousRepository.listerRendezvousTest) vaut `null` quand le dossier n'a encore aucun
    // changement de statut tracé, jamais `false` : coercion explicite ici plutôt que de laisser
    // `null` filtrer jusqu'au front (même principe que les `?? []`/`?? null` ci-dessus, un booléen
    // affiché ne doit jamais être ambigu).
    statutForce: statut_force === true,
  }));
}

// Historique des rendez-vous de test, pour un ou plusieurs dossiers (page Planification côté
// Coordination, bouton "Voir l'historique des rendez-vous sélectionnés") — contrairement à
// listerRendezvousTest ci-dessus (une ligne par rendez-vous À VENIR, tous dossiers confondus),
// couvre TOUT l'historique (passé et futur) des dossiers demandés, utile pour visualiser d'un
// coup d'œil les tentatives de test successives d'un candidat (cas de replanification multiple,
// ex. dossiers #74/#88 identifiés lors de l'audit du 2026-08-13).
//
// `rendezvous.statut` (colonne DB : 'prevu'|'confirme'|'absent'|'annule', voir
// rendezvousService.STATUTS_AUTORISES) ne porte AUCUNE valeur "honoré"/"réalisé" — un test conduit
// se déduit uniquement de l'EXISTENCE d'une ligne `evaluations` liée (evaluations.rendezvous_id,
// migration 020), jamais mise à jour sur `rendezvous.statut` lui-même (voir
// evaluationEngine.enregistrerEvaluation, qui n'écrit que dans `evaluations` + la transition de
// statut du DOSSIER, jamais rendezvous.statut). Et aucune transition ne referme non plus
// automatiquement un ancien rendez-vous encore 'prevu'/'confirme' lors d'une replanification (voir
// trouverRendezvousTestActifDossier ci-dessus, déjà commenté sur ce point) : un dossier replanifié
// plusieurs fois accumule donc plusieurs lignes 'prevu' pour un même dossier, dont une seule
// (la plus récente) représente réellement le créneau attendu — les autres sont implicitement
// "Replanifié", sans qu'aucune colonne ne le dise explicitement en base.
const CATEGORIES_STATUT_HISTORIQUE = Object.freeze({
  A_VENIR: 'a_venir',
  HONORE: 'honore',
  MANQUE: 'manque',
  ANNULE: 'annule',
  REPLANIFIE: 'replanifie',
  // Rendez-vous 'prevu'/'confirme' encore actif (le plus récent de son dossier) mais dont la date
  // est déjà passée sans qu'aucune évaluation n'ait été enregistrée ni qu'un statut 'absent' n'ait
  // été posé — ni "à venir" (date passée) ni "manqué"/"honoré" (aucune action enregistrée) : reste
  // une action en attente côté Accueil/Coordination ou formateur, distincte des 5 catégories
  // demandées mais nécessaire pour ne pas mentir sur une date passée en l'affichant "à venir".
  A_TRAITER: 'a_traiter',
  // Rendez-vous actif ('prevu'/'confirme', sans évaluation) dont le DOSSIER a pourtant déjà quitté
  // 'test_planifie' — distinct de A_TRAITER ci-dessus : ici il n'y a plus rien à
  // traiter, le dossier a déjà été refermé par ailleurs (typiquement le filet de sécurité 72h
  // "présence confirmée sans évaluation", basculeTestNonRealiseService.
  // executerBasculePresenceConfirmeeSansEvaluation, qui transitionne le DOSSIER sans jamais toucher
  // rendezvous.statut, par choix — voir son commentaire d'en-tête). Ce cas ne peut structurellement
  // se produire QUE via ce filet : toute autre sortie de 'test_planifie' neutralise déjà les
  // rendez-vous actifs restants (statuts.neutralise_rendezvous_actifs, migration 051) ou pose
  // evaluation_id (couvert par HONORE ci-dessus).
  CLOS_SANS_ACTION: 'clos_sans_action',
});

// Seul statut dossier depuis lequel un rendez-vous 'prevu'/'confirme' actif reste réellement
// actionnable (CLOS_SANS_ACTION ci-dessus) — liste BLANCHE (un seul code à maintenir) plutôt que
// liste noire des statuts "clos" (qui varieraient par entité et qu'il faudrait deviner à l'avance,
// voir Modularité CLAUDE.md) : même principe que STATUT_PROTEGE_PAR_DELAI_REPLANIFICATION ci-dessus,
// déjà un code ACCECIT en dur dans ce même fichier (rendezvousService.js n'a pas la contrainte de
// généricité stricte de workflowEngine.js, qui lui ne nomme jamais aucun statut).
const STATUT_DOSSIER_RENDEZVOUS_ACTIONNABLE = 'test_planifie';

// `estRendezvousActif` : vrai si CE rendez-vous est le plus récent parmi les 'prevu'/'confirme'
// sans évaluation de son dossier (voir trouverRendezvousTestActifDossier) — calculé une fois par
// dossier par l'appelant, pas ici (cette fonction reste une pure fonction de catégorisation).
// `rendezvous.dossier_statut_code` (voir rendezvousRepository.listerHistoriqueRendezvousParDossiers)
// sert uniquement à CLOS_SANS_ACTION ci-dessous.
function categoriserStatutRendezvous(rendezvous, estRendezvousActif) {
  if (rendezvous.evaluation_id) return CATEGORIES_STATUT_HISTORIQUE.HONORE;
  if (rendezvous.statut === 'annule') return CATEGORIES_STATUT_HISTORIQUE.ANNULE;
  if (rendezvous.statut === 'absent') return CATEGORIES_STATUT_HISTORIQUE.MANQUE;
  if (!estRendezvousActif) return CATEGORIES_STATUT_HISTORIQUE.REPLANIFIE;
  if (rendezvous.dossier_statut_code !== STATUT_DOSSIER_RENDEZVOUS_ACTIONNABLE) {
    return CATEGORIES_STATUT_HISTORIQUE.CLOS_SANS_ACTION;
  }
  return new Date(rendezvous.date_heure).getTime() > Date.now()
    ? CATEGORIES_STATUT_HISTORIQUE.A_VENIR
    : CATEGORIES_STATUT_HISTORIQUE.A_TRAITER;
}

// Renvoie { rendezvous, notes } plutôt qu'un simple tableau de rendez-vous — `notes` (notes_dossier,
// voir notesDossierRepository.listerNotesParDossiers) est une liste à part, PAS rattachée à un
// rendez-vous précis (aucune colonne rendezvous_id sur notes_dossier) : impossible de savoir avec
// certitude à quel rendez-vous une note donnée se rapporte. Décision utilisateur du 2026-08-13 :
// affichées séparément, une fois par candidat (PanneauHistoriqueRendezvous.jsx, bloc "Notes du
// dossier"), plutôt que sous une ligne de rendez-vous précise en devinant un rattachement — le
// motif (annulé/absent) et le commentaire d'évaluation, eux, sont bien rattachés à un rendez-vous
// exact (voir rendezvousRepository.listerHistoriqueRendezvousParDossiers) et restent donc portés
// par chaque ligne de `rendezvous` (motif_libelle/evaluation_commentaire).
async function listerHistoriqueRendezvousDossiers(entite, dossierIds) {
  if (dossierIds.length === 0) return { rendezvous: [], notes: [] };

  const bd = await db.obtenirKnex();
  const [rendezvous, notes] = await Promise.all([
    rendezvousRepository.listerHistoriqueRendezvousParDossiers(bd, entite.id, dossierIds),
    notesDossierRepository.listerNotesParDossiers(bd, entite.id, dossierIds),
  ]);

  // Regroupe par dossier pour déterminer, par dossier, quel rendez-vous est "actif" (voir
  // catégorisation ci-dessus) — même définition que trouverRendezvousTestActifDossier (le plus
  // récent parmi 'prevu'/'confirme' sans évaluation), appliquée ici en mémoire sur la liste déjà
  // chargée plutôt que par un aller-retour DB supplémentaire par dossier.
  const parDossier = new Map();
  for (const rdv of rendezvous) {
    if (!parDossier.has(rdv.dossier_id)) parDossier.set(rdv.dossier_id, []);
    parDossier.get(rdv.dossier_id).push(rdv);
  }

  const idActifParDossier = new Map();
  for (const [dossierId, rendezvousDuDossier] of parDossier) {
    const actif = rendezvousDuDossier
      .filter((rdv) => !rdv.evaluation_id && ['prevu', 'confirme'].includes(rdv.statut))
      .reduce(
        (plusRecent, rdv) => (!plusRecent || new Date(rdv.date_heure) > new Date(plusRecent.date_heure) ? rdv : plusRecent),
        null,
      );
    idActifParDossier.set(dossierId, actif?.id ?? null);
  }

  return {
    rendezvous: rendezvous.map((rdv) => ({
      ...rdv,
      statutCategorise: categoriserStatutRendezvous(rdv, rdv.id === idActifParDossier.get(rdv.dossier_id)),
    })),
    notes,
  };
}

// Tous les événements du calendrier départemental (calendrier Outlook, pas seulement Neon) sur une
// plage de dates — alimente le calendrier hebdomadaire de ModalePlanificationTest.jsx, purement
// informatif depuis l'audit 2026-08-26 (plus de filtrage par personne, voir
// graphCalendarService.obtenirDisponibilites). `formateurId` reçu (jamais `email` directement,
// décision utilisateur) sert uniquement à résoudre, côté serveur, QUEL calendrier départemental
// interroger via le role_code (formation@ pour un formateur, tertiaire2@ pour un inspecteur) — plus
// à filtrer les événements retournés, qui reflètent désormais toute l'activité du département.
async function obtenirDisponibilitesFormateur(entite, { formateurId, debut, fin }) {
  const bd = await db.obtenirKnex();
  const utilisateur = avecRoleEvaluateur(await utilisateurRepository.trouverUtilisateurParId(bd, entite.id, formateurId));
  if (!utilisateur) {
    throw new ErreurFormateurInvalide(
      `Utilisateur "${formateurId}" introuvable ou n'a pas le rôle formateur/inspecteur pour l'entité « ${entite.code} ».`,
    );
  }
  // resoudreCalendrierPourUtilisateur (pas resoudreCalendrierParRole seul, migration 063) : si ce
  // formateur/inspecteur a sa propre boîte comme calendrier de test (calendrier_personnel), ses
  // événements y vivent, pas sur le calendrier départemental — les y chercher ici manquerait
  // justement les créneaux à éviter.
  const emailCalendrier = graphCalendarService.resoudreCalendrierPourUtilisateur(utilisateur);
  try {
    return await graphCalendarService.obtenirDisponibilites(emailCalendrier, debut, fin);
  } catch (erreur) {
    throw new ErreurPlanificationOutlook(erreur.message);
  }
}

// Planifie un nouveau rendez-vous pour un dossier (ex. rendez-vous de test, CLAUDE.md étape
// "Envoi en test" : "attribution selon poste et disponibilité, date fixée, notification envoyée
// au formateur concerné"). Ne déclenche aucune transition de statut du dossier ici — c'est une
// action distincte (voir transitions.routes.js, codeAction "planifier_test" pour ACCECIT),
// exactement comme changerStatutRendezvous ci-dessus ne touche jamais dossiers.statut non plus.
//
// bdExistante : voir le commentaire équivalent dans workflowEngine.appliquerTransition — permet
// à planificationRendezvousService de faire participer cette création à une transaction déjà
// ouverte, pour que la création du rendez-vous et la transition de statut qui suit réussissent
// ou échouent ensemble.
// postesSelectionnes (Phase 1, informatif — voir evaluationEngine.resoudrePosteCode) : défaut
// tableau vide, même défaut que la colonne `rendezvous.postes_selectionnes` (migration 039) —
// jamais validé contre les postes réellement déclarés du dossier ici, ce module ne connaît pas ce
// vocabulaire (voir Modularité, CLAUDE.md) ; une valeur incohérente reste sans conséquence
// puisque purement informative pour le formateur, jamais utilisée pour une décision d'accès.
async function creerRendezvous(
  entite,
  { dossierId, typeRdv, dateHeure, formateurId, lieuId, postesSelectionnes = [], notePlanification },
  bdExistante = null,
) {
  // Ne jamais se fier uniquement au front (calendrier grisé + <input min>, voir
  // CalendrierDisponibiliteFormateur.jsx/ModalePlanificationTest.jsx) — même principe que les
  // autres règles métier de ce module (voir changerStatutRendezvous ci-dessus). Comparaison
  // d'instants réels (Date#getTime()), pas de dates calendaires : dateHeure est un datetime ISO
  // complet avec fuseau (voir creationRendezvousSchema, .datetime({offset:true})), donc "avant
  // maintenant" ne dépend d'aucun fuseau horaire particulier ici — contrairement au calendrier
  // front, qui doit lui choisir un fuseau (Europe/Paris) pour décider quel jour est "aujourd'hui".
  if (new Date(dateHeure).getTime() < Date.now()) {
    throw new ErreurDatePassee("La date du rendez-vous ne peut pas être antérieure à aujourd'hui.");
  }

  const bd = bdExistante ?? (await db.obtenirKnex());
  // trouverDossierAvecStatutParId (pas verifierDossierAppartientEntite, même vérification IDOR
  // mais sans les postes déclarés) : le bloc 'disponibilites' joint ici sert au garde-fou
  // secteur/rôle ci-dessous, voir son commentaire.
  const dossier = await dossierRepository.trouverDossierAvecStatutParId(bd, entite.id, dossierId);
  if (!dossier) {
    throw new Error(`Dossier "${dossierId}" introuvable pour l'entité « ${entite.code} ».`);
  }

  let formateurIdValide = null;
  let formateur = null;
  if (formateurId != null) {
    // INSPECTEUR accepté ici aussi (assignation à un test bureau) — le champ reste nommé
    // formateur_id en base (colonne historique, voir migration 018), mais porte indifféremment un
    // formateur (hôtel) ou un inspecteur (bureau) depuis l'ajout de ce second rôle. Rôle principal ou
    // supplémentaire ; qui porte les deux est vu sous celui du secteur du dossier.
    formateur = avecRoleEvaluateur(await utilisateurRepository.trouverUtilisateurParId(bd, entite.id, formateurId), secteurDuDossier(dossier));
    if (!formateur) {
      throw new ErreurFormateurInvalide(
        `Utilisateur "${formateurId}" introuvable ou n'a pas le rôle formateur/inspecteur pour l'entité « ${entite.code} ».`,
      );
    }

    // Secteur du dossier (Hôtellerie vs Tertiaire/Bureau) — dérivé des postes déclarés au bloc
    // 'disponibilites' (posteBureau/posteHotel, jamais tous deux peuplés en même temps, voir
    // dossierService.donneesInscriptionSchema) : même extraction que dossierService.obtenirDossier/
    // listerDossiers et que ModalePlanificationTest.jsx côté front (secteurDossier). Un formateur
    // ne peut plus être assigné à un dossier bureau, ni un inspecteur à un dossier hôtel — jusqu'ici
    // une discipline procédurale seulement (voir rbac.js), désormais une vraie garde technique
    // (audit 2026-08-25, corrige le front qui se contentait jusque-là de proposer les deux onglets
    // sans jamais empêcher l'assignation inverse au moment de l'envoi). `secteurDossier` reste null
    // si aucun poste n'est déclaré (dossier de test/legacy sans bloc 'disponibilites', voir
    // dossierRepository) : aucun blocage dans ce cas, cohérent avec le front (les deux onglets
    // restent visibles, ModalePlanificationTest.jsx).
    const posteBureauDossier = dossier.donnees_disponibilites?.posteBureau ?? [];
    const posteHotelDossier = dossier.donnees_disponibilites?.posteHotel ?? [];
    const secteurDossier = posteBureauDossier.length > 0 ? 'bureau' : posteHotelDossier.length > 0 ? 'hotel' : null;
    if (secteurDossier === 'bureau' && formateur.role_code === ROLES.FORMATEUR) {
      throw new ErreurFormateurInvalide(
        `Le dossier "${dossierId}" recherche un poste bureau — seul un Formateur Tertiaire peut y être assigné, pas un Formateur Hôtellerie.`,
      );
    }
    if (secteurDossier === 'hotel' && formateur.role_code === ROLES.INSPECTEUR) {
      throw new ErreurFormateurInvalide(
        `Le dossier "${dossierId}" recherche un poste hôtel — seul un Formateur Hôtellerie peut y être assigné, pas un Formateur Tertiaire.`,
      );
    }

    formateurIdValide = formateur.id;

    // Un même formateur ne peut pas être assigné à plus de CAPACITE_MAX_FORMATEUR_PAR_CRENEAU
    // rendez-vous 'prevu'/'confirme' au même horaire exact — voir
    // rendezvousRepository.compterRendezvousFormateurAuCreneau.
    const nombreDejaPresents = await rendezvousRepository.compterRendezvousFormateurAuCreneau(
      bd,
      formateurIdValide,
      dateHeure,
    );
    if (nombreDejaPresents >= CAPACITE_MAX_FORMATEUR_PAR_CRENEAU) {
      throw new ErreurCreneauPris(
        `Ce formateur a déjà ${CAPACITE_MAX_FORMATEUR_PAR_CRENEAU} rendez-vous prévus à ce créneau (créneau complet).`,
      );
    }
  }

  let lieuIdValide = null;
  let lieu = null;
  if (lieuId != null) {
    lieu = await lieuRepository.trouverLieuParId(bd, entite.id, lieuId);
    if (!lieu || !lieu.actif) {
      throw new ErreurLieuInvalide(`Lieu "${lieuId}" introuvable ou inactif pour l'entité « ${entite.code} ».`);
    }
    lieuIdValide = lieu.id;
  }

  // Outlook D'ABORD, Neon ENSUITE : Outlook devient la seule
  // source de vérité pour la disponibilité réelle d'un formateur/inspecteur — si cet appel échoue
  // (token expiré, créneau pris entre-temps côté Outlook, erreur réseau...), RIEN n'est écrit en
  // Neon non plus (l'exécution s'arrête ici, avant l'ouverture de la transaction plus bas). Hors
  // transaction Neon volontairement : un appel HTTP externe lent ne doit jamais garder une
  // connexion DB ouverte (même principe que invitationTestService.envoyerInvitationTest, best-
  // effort et exécuté après coup) — seul bémol assumé : quand cette fonction est appelée avec
  // bdExistante déjà ouverte par planificationRendezvousService.js (flux "avec-transitions"), ces
  // deux appels Graph s'exécutent PENDANT que cette transaction externe est ouverte (elle a été
  // ouverte par l'appelant avant de nous appeler) — connexion tenue un peu plus longtemps que
  // l'idéal le temps des deux requêtes Graph, compromis accepté plutôt que de fractionner
  // davantage la garantie d'atomicité création+transition qui a corrigé l'incident du dossier 62.
  //
  // Uniquement si un formateur/inspecteur est assigné : aucun calendrier départemental à cibler
  // sinon (ex. typeRdv 'signature_contrat', qui n'assigne jamais de formateur_id). Portée hors du
  // bloc `if` (audit 2026-08-28, consolidation de la notification formateur) : `ancienRendezVousActif`
  // sert non seulement à libérer l'ancien événement Outlook ci-dessous, mais aussi à distinguer une
  // replanification d'une planification initiale une fois remonté jusqu'à l'appelant (voir la
  // valeur de retour de cette fonction, plus bas) — invitationTestService.envoyerInvitationTest en
  // a besoin pour construire un texte unique "initialement prévu le ... replanifié pour le ..."
  // plutôt que d'envoyer un second email distinct pour l'ancien créneau.
  let outlookEventIdCree = null;
  // Boîte où l'événement est créé, enregistrée sur le rendez-vous (migration 072) : toute lecture ou
  // suppression ultérieure de l'événement la réutilise telle quelle.
  let outlookCalendrierCree = null;
  let ancienRendezVousActif = null;
  if (formateurIdValide) {
    // Voir obtenirDisponibilitesFormateur ci-dessus pour le détail (migration 063).
    const emailCalendrier = graphCalendarService.resoudreCalendrierPourUtilisateur(formateur);

    // Ancien rendez-vous 'test' actif de ce dossier, s'il en existe un — cherché AVANT toute
    // écriture, pour libérer son événement Outlook une fois le nouveau confirmé (voir plus bas,
    // corrige la fuite identifiée à l'audit du 2026-08-26 : sans ça, un rendez-vous replanifié
    // laissait son ancien créneau marqué "occupé" indéfiniment sur le calendrier départemental,
    // recréant exactement le risque de double réservation que ce chantier vise à éliminer).
    // `?? null` (jamais `undefined`, ce que renvoie Knex `.first()` sans résultat) : garantit une
    // valeur de retour homogène pour `ancienRendezVous` ci-dessous, que ce bloc s'exécute ou non.
    ancienRendezVousActif = (await rendezvousRepository.trouverRendezvousTestActifDossier(bd, dossierId)) ?? null;

    // FORMATEUR : "<Position> <Prénom Nom du candidat>" en majuscules (voir
    // sujetEvenementFormateur ci-dessus pour le détail, décision utilisateur 2026-08-28).
    // INSPECTEUR (calendrier bureau, jamais concerné par cette demande) : garde l'ancien format
    // "Test ACCECIT — {Inspecteur} / {Candidat} — {Poste(s)}" —
    // Segment "— {Poste(s)}" omis si aucun poste retenu pour CE rendez-vous précis
    // (postesSelectionnes, jamais les postes déclarés à l'inscription — voir
    // formaterLignePostesHtml, invitationTestService.js, même choix). Ne s'applique qu'aux
    // événements créés à partir de maintenant — aucune mise à jour rétroactive des événements déjà
    // présents sur le calendrier Outlook (ce bloc ne fait que POST un nouvel événement).
    let sujet;
    if (formateur.role_code === ROLES.FORMATEUR) {
      sujet = sujetEvenementFormateur(dossier, postesSelectionnes);
    } else {
      const sujetPostes = postesSelectionnes.length > 0 ? ` — ${postesSelectionnes.map(libellePoste).join(', ')}` : '';
      sujet = `Test ACCECIT — ${formateur.prenom} ${formateur.nom} / ${dossier.candidat_prenom} ${dossier.candidat_nom}${sujetPostes}`;
    }
    sujet = prefixerSujetHorsProd(sujet);

    let evenementCree;
    try {
      evenementCree = await graphCalendarService.creerEvenement(emailCalendrier, {
        sujet,
        corps:
          `<p>Dossier #${dossierId} — ${dossier.candidat_prenom} ${dossier.candidat_nom}</p>` +
          (postesSelectionnes.length > 0 ? `<p>Poste(s) : ${postesSelectionnes.join(', ')}</p>` : '') +
          (notePlanification ? `<p>Note : ${notePlanification}</p>` : ''),
        debutIso: dateHeure,
        finIso: new Date(new Date(dateHeure).getTime() + DUREE_TEST_MINUTES * 60 * 1000).toISOString(),
        lieuLibelle: lieu?.adresse,
        participantEmail: formateur.email,
      });
    } catch (erreur) {
      throw new ErreurPlanificationOutlook(erreur.message);
    }
    outlookEventIdCree = evenementCree.id;
    outlookCalendrierCree = emailCalendrier;

    // Suppression de l'ancien événement APRÈS que le nouveau soit confirmé (jamais avant) : si la
    // création du nouveau avait échoué, on ne veut surtout pas avoir déjà supprimé un créneau
    // toujours valide. Best-effort, non bloquant : un échec ici ne doit pas remettre en cause une
    // planification déjà confirmée côté Outlook ET sur le point de l'être côté Neon — juste
    // journalisé, comme le reste des nettoyages secondaires de ce module (voir
    // invitationTestService.js pour le même principe côté email/SMS).
    // Supprimé dans la boîte où il a été CRÉÉ (outlook_calendrier, migration 072, correctif
    // 2026-10-01) — jamais une boîte recalculée d'après l'option actuelle du formateur. Repli sur
    // l'ancienne résolution seulement pour une ligne que la migration n'aurait pas pu remplir.
    if (ancienRendezVousActif?.outlook_event_id && ancienRendezVousActif.formateur_id) {
      try {
        let ancienCalendrier = ancienRendezVousActif.outlook_calendrier ?? null;
        if (!ancienCalendrier) {
          const ancienFormateur = await utilisateurRepository.trouverUtilisateurParId(
            bd,
            entite.id,
            ancienRendezVousActif.formateur_id,
          );
          if (ancienFormateur) ancienCalendrier = graphCalendarService.resoudreCalendrierPourUtilisateur(ancienFormateur);
        }
        if (ancienCalendrier) {
          await graphCalendarService.supprimerEvenement(ancienCalendrier, ancienRendezVousActif.outlook_event_id);
        }
      } catch (erreur) {
        console.error(
          `Échec de la suppression de l'ancien événement Outlook ${ancienRendezVousActif.outlook_event_id} ` +
            `(dossier ${dossierId}) :`,
          erreur.message,
        );
      }
    }
  }

  // Neutralise l'éventuel rendez-vous du même type déjà actif ('prevu'/'confirme') pour ce
  // dossier, puis crée le nouveau — les deux dans la MÊME transaction, jamais l'un sans l'autre.
  // Corrige la cause racine des doublons observés (audit du 2026-08-13, dossier #88, rendez-vous
  // 61-65) : jusqu'ici, replanifier ne referme jamais l'ancien rendez-vous, les deux restaient
  // 'prevu' en parallèle, avec un statut/formateur/motif identique dans certains cas. Règle métier
  // validée avec Florence : la replanification reste libre et sans restriction tant que le dossier
  // est en test_planifie — ce correctif ne bloque JAMAIS la création, il neutralise seulement ce
  // qui devient obsolète UNE FOIS que la nouvelle création a de toute façon déjà réussi les
  // vérifications ci-dessus. Aucune suppression : seul `statut` passe à STATUT_REMPLACE (voir
  // rendezvousRepository.neutraliserRendezvousActifsDossier), toutes les autres colonnes (date,
  // formateur, motif éventuel) restent intactes pour la traçabilité et l'historique par dossier —
  // categoriserStatutRendezvous continue de l'afficher "Replanifié" dans le panneau historique
  // sans aucun changement de ce côté (il ne teste que "est-ce le plus récent actif ?", jamais la
  // valeur exacte de `statut`).
  const executerCreation = (trx) =>
    rendezvousRepository
      .neutraliserRendezvousActifsDossier(trx, { dossierId, typeRdv, statutRemplace: STATUT_REMPLACE })
      .then(() =>
        rendezvousRepository.creerRendezvous(trx, {
          dossierId,
          typeRdv,
          dateHeure,
          formateurId: formateurIdValide,
          lieuId: lieuIdValide,
          postesSelectionnes,
          notePlanification,
          outlookEventId: outlookEventIdCree,
          outlookCalendrier: outlookCalendrierCree,
        }),
      );

  // bdExistante : déjà une transaction ouverte par l'appelant (voir planificationRendezvousService.js,
  // qui enchaîne création + transitions de statut dans une seule transaction) — la réutiliser telle
  // quelle plutôt que d'en ouvrir une seconde imbriquée. Sinon (appel direct, POST /api/dossiers/
  // :dossierId/rendezvous sans transitions), ouvrir sa propre transaction ici : neutraliser
  // l'ancien et créer le nouveau doivent réussir ou échouer ensemble, même hors du flux
  // "avec-transitions".
  const nouveauRendezvous = await (bdExistante ? executerCreation(bdExistante) : bd.transaction(executerCreation));

  // `ancienRendezVous` ajouté au résultat — jamais retiré des champs existants
  // du rendez-vous créé, qui restent directement accessibles (rendezvous.id, .date_heure, ...) pour
  // les deux appelants existants (POST / et planifierRendezvousAvecTransitions) : seule une
  // propriété EN PLUS est ajoutée. `null` pour une planification initiale (aucun rendez-vous actif
  // ne préexistait) — c'est justement cette valeur qu'invitationTestService.envoyerInvitationTest
  // utilise pour décider si un texte "replanifié" doit remplacer le texte "nouveau candidat".
  return { ...nouveauRendezvous, ancienRendezVous: ancienRendezVousActif };
}

// Appelée par planificationRendezvousService AVANT de créer le nouveau rendez-vous, pour toute
// replanification (voir en-tête de fichier pour la portée exacte du garde-fou). `transitions`
// reçu tel quel depuis l'appelant, sans que celui-ci ait besoin de connaître le codeAction —
// planificationRendezvousService reste générique (voir Modularité, CLAUDE.md), c'est cette
// fonction, déjà ACCECIT-flavored (voir CAPACITE_MAX_FORMATEUR_PAR_CRENEAU ci-dessus), qui
// interprète le vocabulaire de transitions propre à ACCECIT. Ne fait rien (retour silencieux) si
// aucune des conditions du garde-fou n'est réunie : action différente, dossier déjà ailleurs que
// test_planifie, ou aucun rendez-vous actif à protéger.
async function verifierDelaiAvantReplanification(entite, dossierId, transitions, bdExistante = null) {
  if (!transitions.some((transition) => transition.codeAction === CODE_ACTION_REPLANIFIER_TEST)) {
    return;
  }

  const bd = bdExistante ?? (await db.obtenirKnex());

  const dossier = await dossierRepository.trouverDossierParId(bd, entite.id, dossierId);
  if (!dossier || dossier.statut_code !== STATUT_PROTEGE_PAR_DELAI_REPLANIFICATION) {
    return;
  }

  const rendezvousActuel = await rendezvousRepository.trouverRendezvousTestActifDossier(bd, dossierId);
  if (!rendezvousActuel) {
    return;
  }

  const seuil = new Date(rendezvousActuel.date_heure).getTime() - DELAI_MIN_REPLANIFICATION_MINUTES * 60_000;
  if (Date.now() >= seuil) {
    throw new ErreurReplanificationTropTardive(
      `Impossible de replanifier : le rendez-vous actuel est dans moins de ${DELAI_MIN_REPLANIFICATION_MINUTES} minutes (ou déjà passé) — le formateur peut déjà être en train d'évaluer le candidat.`,
    );
  }
}

// Motif dédié (audit 2026-09-21, angle mort constaté sur les dossiers #29/#41 entre autres) : un
// rendez-vous de test annulé ('annule') laissait jusqu'ici le dossier affiché "Test planifié"
// indéfiniment — seul 'absent' déclenchait déjà une synchronisation (voir
// clotureRendezvousAvecTransitionService.js/basculeTestNonRealiseService.js), 'annule' restait un
// angle mort documenté mais non traité (docs/architecture-technique.md §7, "design intentionnel").
// ACCECIT-flavored, même raison que verifierDelaiAvantReplanification ci-dessus (ce fichier
// interprète le vocabulaire de transitions propre à ACCECIT — codeAction/statuts — jamais connu du
// moteur générique workflowEngine.js).
//
// Décide SEULEMENT si la transition doit être tentée — ne l'applique jamais elle-même (voir
// rendezvous.routes.js, qui compose via clotureRendezvousAvecTransitionService.
// cloturerRendezvousAvecTransition — même mécanisme que NSPP/la bascule automatique 24h, demande
// utilisateur explicite "pour la cohérence du code") : renvoie toujours un tableau, jamais une
// erreur — [] quand la transition ne s'applique pas (rendez-vous hors type 'test', ou dossier déjà
// ailleurs que test_planifie, ex. déjà refermé autrement entre-temps) plutôt que de faire échouer
// une annulation par ailleurs parfaitement valide.
//
// Réutilise le MÊME codeAction 'test_non_realise' que le cas 'absent' (même statut dossier de
// destination, voir workflow.config.json) — la distinction entre les deux causes reste portée par
// le rendez-vous lui-même (son propre motif de désistement, déjà obligatoire pour 'annule', voir
// changerStatutRendezvous/STATUTS_DESISTEMENT ci-dessus) et par l'action de journal distincte posée
// par l'appelant (voir rendezvous.routes.js), jamais par un second codeAction dupliqué en
// configuration pour la même destination.
const CODE_ACTION_TEST_NON_REALISE = 'test_non_realise';
async function resoudreTransitionAnnulationTest(entite, { dossierId, rendezvousId }, bd) {
  const rendezvous = await rendezvousRepository.trouverRendezvousParId(bd, entite.id, rendezvousId);
  if (!rendezvous || rendezvous.type_rdv !== 'test') return [];

  const dossier = await dossierRepository.trouverDossierAvecStatutParId(bd, entite.id, dossierId);
  if (!dossier || dossier.statut_code !== STATUT_PROTEGE_PAR_DELAI_REPLANIFICATION) return [];

  // Garde en défense (audit 2026-09-23, même correctif que
  // rendezvousRepository.listerDossiersAnnulesNonSynchronises) : si un rendez-vous 'test' plus
  // récent que celui-ci existe déjà sur le dossier (peu importe son statut), `rendezvousId` n'est
  // plus le rendez-vous pertinent — une replanification a eu lieu entre-temps, ne pas reclôturer le
  // dossier à tort. Protège les DEUX appelants (rendezvous.routes.js, syncCalendrierManuelService.js)
  // contre un rendez-vous créé entre leur propre sélection et cet appel, en plus de protéger le
  // filet de sécurité horaire (rattrapageAnnulationTestService.js) contre un rendez-vous 'annule'
  // devenu obsolète depuis la sélection de listerDossiersAnnulesNonSynchronises.
  if (await rendezvousRepository.existeRendezvousTestPlusRecent(bd, dossierId, rendezvousId)) return [];

  // Garde en défense complémentaire (audit 2026-09-23, contrôle fonctionnel dossier #129) : l'id
  // n'est qu'un proxy de CRÉATION, pas de pertinence — un rendez-vous 'test' 'prevu'/'confirme' peut
  // avoir un id INFÉRIEUR à `rendezvousId` (créé avant, mais toujours actif aujourd'hui) et passer
  // au travers du garde-fou ci-dessus. Vrai dès qu'un rendez-vous actif existe sur ce dossier, quel
  // que soit son id.
  if (await rendezvousRepository.existeRendezvousTestActif(bd, dossierId)) return [];

  return [{ codeAction: CODE_ACTION_TEST_NON_REALISE, commentaire: 'Test non réalisé (rendez-vous annulé).' }];
}

module.exports = {
  listerRendezvous,
  changerStatutRendezvous,
  listerMotifsDesistement,
  motifsDesistementSaisissables,
  CODE_MOTIF_AUTRE,
  verifierPrecisionMotif,
  CODES_MOTIFS_DESISTEMENT_SYSTEME,
  PRECISION_MOTIF_LONGUEUR_MAX,
  ErreurMotifPrecision,
  listerRendezvousTest,
  filtresListeRendezvousTestParRole,
  listerHistoriqueRendezvousDossiers,
  CATEGORIES_STATUT_HISTORIQUE,
  STATUT_REMPLACE,
  creerRendezvous,
  obtenirDisponibilitesFormateur,
  verifierDelaiAvantReplanification,
  resoudreTransitionAnnulationTest,
  ErreurFormateurInvalide,
  ErreurCreneauPris,
  ErreurDatePassee,
  ErreurReplanificationTropTardive,
  ErreurLieuInvalide,
  ErreurRendezvousDossierClos,
  ErreurPlanificationOutlook,
};
