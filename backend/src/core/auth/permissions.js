// Matrice des permissions — SOURCE UNIQUE des droits par rôle, côté serveur ET côté front.
//
// Chaque clé est une permission (une action ou un écran), chaque valeur la liste des codes de rôle
// qui l'ont. Les routes la vérifient via requirePermission('cle') (api/middlewares/rbac.middleware.js) ;
// le front la reçoit avec la session (`utilisateur.permissions`, liste des clés accordées au rôle
// connecté, voir permissionsDesRoles ci-dessous et auth.routes.js) et n'a donc AUCUNE liste de rôles
// à maintenir : ajouter un rôle ou modifier un droit se fait ici, et nulle part ailleurs.
//
// Les permissions d'écran (suffixe implicite « page… », ex. suiviTests, nouvelleInscription) ne
// gardent aucune route API : elles décident seulement de l'affichage d'un onglet ou d'un bouton.
// La sécurité reste portée par les permissions d'API de la page elle-même.
const { ROLES, ROLES_PLANNING } = require('./rbac');

const {
  ACCUEIL_COORDINATION,
  FORMATEUR,
  INSPECTEUR,
  INSPECTEUR_HOTELLERIE,
  ADMIN,
  RH,
} = ROLES;

// Les Planning (Hôtellerie et Tertiaire) ont tous les droits d'Accueil/Coordination (plus le forçage
// de statut) : une seule définition, leur périmètre (entité) est appliqué à part.
const PLANNINGS = [...ROLES_PLANNING];
const ACCUEIL = [ACCUEIL_COORDINATION, ...PLANNINGS];

const PERMISSIONS = {
  // --- Administration ---
  administration: [ADMIN],

  // --- Dossiers candidats ---
  listeDossiers: [...ACCUEIL, ADMIN, RH, INSPECTEUR_HOTELLERIE],
  consultationDossiers: [...ACCUEIL, ADMIN, RH],
  lectureInscription: [...ACCUEIL, ADMIN, RH, FORMATEUR, INSPECTEUR, INSPECTEUR_HOTELLERIE],
  modificationInscription: [...ACCUEIL, ADMIN],
  // Horodatage de dernière modification (actualisation automatique) : tout le back-office.
  toutBackOffice: [...ACCUEIL, ADMIN, RH, FORMATEUR, INSPECTEUR, INSPECTEUR_HOTELLERIE],
  gestionTransitions: [...ACCUEIL, ADMIN, FORMATEUR, INSPECTEUR],
  // Forçage de statut : mêmes droits pour Admin, Planning et RH (mêmes statuts cibles, mêmes effets).
  forcerStatut: [ADMIN, ...PLANNINGS, RH],
  marquerEmbauche: [...ACCUEIL, ADMIN],
  // Blacklistage : tout le back-office ; retrait : l'Admin seulement.
  blacklister: [...ACCUEIL, ADMIN, RH, FORMATEUR, INSPECTEUR, INSPECTEUR_HOTELLERIE],
  // Candidat déjà embauché : blacklistage réservé à ces trois rôles.
  blacklisterEmbauche: [...PLANNINGS, RH, ADMIN],
  retirerBlacklist: [ADMIN],
  // Notes d'un dossier : la RH les lit et en ajoute comme le Planning (jamais de modification ni suppression).
  ajoutNotesDossier: [...ACCUEIL, ADMIN, RH, FORMATEUR, INSPECTEUR],
  lectureNotesDossier: [...ACCUEIL, ADMIN, RH, FORMATEUR, INSPECTEUR, INSPECTEUR_HOTELLERIE],

  // Vivier (filtre, compteurs et export Excel de « Dossiers candidats ») : jamais les autres rôles.
  vivierDossiers: [ADMIN, RH],
  // Retrait de l'accord vivier à la demande du candidat (fiche dossier) : l'accueil reçoit ces demandes.
  vivierRetrait: [...ACCUEIL, ADMIN, RH],

  // --- Pièces justificatives ---
  gestionPieces: [...ACCUEIL, ADMIN],
  consultationPieces: [...ACCUEIL, ADMIN, RH, FORMATEUR, INSPECTEUR],
  exportPieces: [...ACCUEIL, ADMIN, RH],
  exportPiecesGroupe: [...ACCUEIL, ADMIN],
  // Pièce d'identité et RIB confirmés (IBAN en clair) : jamais Formateur/Inspecteur, comme l'export.
  lectureInformationsPieces: [...ACCUEIL, ADMIN, RH],

  // --- Tests, relances, formation ---
  gestionRendezvous: [...ACCUEIL, ADMIN],
  lectureRendezvous: [...ACCUEIL, ADMIN, FORMATEUR, INSPECTEUR, INSPECTEUR_HOTELLERIE],
  consultationRendezvousTest: [...ACCUEIL, ADMIN, RH, FORMATEUR, INSPECTEUR],
  lectureDisponibilites: [...ACCUEIL, ADMIN],
  lectureFormateurs: [...ACCUEIL, ADMIN],
  gestionLieux: [...ACCUEIL, ADMIN],
  gestionRelances: [...ACCUEIL, ADMIN],
  lectureRelances: [...ACCUEIL, ADMIN, FORMATEUR, INSPECTEUR],
  evaluation: [ADMIN, FORMATEUR, INSPECTEUR],
  // Aucun dossier Tertiaire (secteur de l'Inspecteur et du Planning Tertiaire) ne passe en formation.
  suiviFormation: [ACCUEIL_COORDINATION, ROLES.PLANNING, ADMIN, FORMATEUR],
  lectureFormation: [...ACCUEIL, ADMIN, FORMATEUR, INSPECTEUR, INSPECTEUR_HOTELLERIE],

  // --- Tableau de bord ---
  statistiques: [...ACCUEIL, ADMIN, RH, INSPECTEUR_HOTELLERIE],

  // --- DPAE (Accueil/Coordination n'a aucun accès) ---
  // Le Formateur Tertiaire (INSPECTEUR) crée et suit SES demandes du Tertiaire ; le périmètre d'entité de
  // chaque rôle (Hôtellerie / Tertiaire) est appliqué par core/dpae/entiteDpae.js.
  dpaeCreation: [...PLANNINGS, ADMIN, INSPECTEUR_HOTELLERIE, INSPECTEUR],
  // Traitement d'une demande envoyée (valider, rejeter, mettre en attente) : la RH et l'Admin, pour les deux
  // entités. Jamais le Planning : la validation crée le salarié dans Pégase, elle reste une décision RH.
  dpaeTraitementRh: [RH, ADMIN],
  // Relance de la création du salarié dans Pégase (et de l'envoi de ses pièces) après un échec.
  dpaeRelancePegase: [RH, ADMIN],
  dpaeConsultation: [ADMIN, RH, ...PLANNINGS, INSPECTEUR_HOTELLERIE, INSPECTEUR],
  // Parmi eux, qui voit TOUTES les demandes de son entité (les autres : seulement les leurs).
  dpaeConsultationToutes: [ADMIN, RH, ...PLANNINGS, INSPECTEUR_HOTELLERIE],
  // Modification d'une demande encore « À traiter » ou « En attente » : les rôles qui peuvent
  // modifier au moins leurs propres demandes (comme la création)…
  dpaeModification: [...PLANNINGS, ADMIN, INSPECTEUR_HOTELLERIE, INSPECTEUR],
  // … et, parmi eux, ceux qui peuvent modifier la demande de n'importe quel auteur (les autres :
  // seulement les leurs). Règle par demande : demandeDpaeService.peutModifierDemande.
  dpaeModificationToutes: [...PLANNINGS, ADMIN],
  // Passage par le Planning : l'Inspecteur Hôtellerie et le Formateur Tertiaire soumettent leurs demandes au
  // Planning de leur entité (qui les transmet à la RH ou les leur renvoie) ; les autres rôles créateurs les
  // envoient directement à la RH.
  dpaeCreationSoumiseAuPlanning: [INSPECTEUR_HOTELLERIE, INSPECTEUR],
  // Planning : transmettre à la RH et renvoyer à l'auteur (chaque Planning dans son entité).
  dpaeValidationPlanning: [...PLANNINGS, ADMIN],
  // Voir les demandes « À valider par le Planning » et « Renvoyée à l'inspecteur » : tous les rôles
  // de consultation sauf la RH, qui n'en a connaissance qu'une fois la demande transmise.
  dpaeVoitFilePlanning: [ADMIN, ...PLANNINGS, INSPECTEUR_HOTELLERIE, INSPECTEUR],
  // Classer une demande sans suite (avant toute décision de la RH) : les rôles qui peuvent le faire sur
  // leurs propres demandes… et, parmi eux, ceux qui le peuvent sur celles de n'importe quel auteur.
  dpaeClassementSansSuite: [INSPECTEUR_HOTELLERIE, INSPECTEUR, ...PLANNINGS, ADMIN],
  dpaeClassementSansSuiteToutes: [...PLANNINGS, ADMIN],
  dpaeTableauDeBord: [ADMIN, RH, ...PLANNINGS],
  // Renvoyer une demande corrigée au Planning (« Renvoyée à l'inspecteur » -> « À valider par le Planning ») :
  // l'auteur (Inspecteur Hôtellerie, Formateur Tertiaire), ou l'Admin.
  dpaeEnvoiPlanning: [INSPECTEUR_HOTELLERIE, INSPECTEUR, ADMIN],
  dpaeEnvoiPlanningToutes: [ADMIN],
  // Renvoyer à la RH une demande « En attente » une fois complétée : l'auteur, ou le Planning et
  // l'Admin pour toute demande.
  dpaeRetransmissionRh: [INSPECTEUR_HOTELLERIE, INSPECTEUR, ...PLANNINGS, ADMIN],
  dpaeRetransmissionRhToutes: [...PLANNINGS, ADMIN],
  // Réactiver une demande classée sans suite : l'Admin seulement.
  dpaeReactivation: [ADMIN],
  // Repasser une demande « Traitée » en « Validée » : l'Admin seulement.
  dpaeRetourValidee: [ADMIN],
  // Notes d'une demande : tous les rôles de consultation ; l'auteur seulement sur ses propres
  // demandes (dpaeNotesToutes pour les autres).
  dpaeNotes: [ADMIN, RH, ...PLANNINGS, INSPECTEUR_HOTELLERIE, INSPECTEUR],
  dpaeNotesToutes: [ADMIN, RH, ...PLANNINGS],
  // Renommer les sites d'affectation du Tertiaire depuis le formulaire (leur création est ouverte aux demandeurs).
  gestionSitesTertiaire: [ROLES.PLANNING_TERTIAIRE, ADMIN],
  // Voir et filtrer les demandes des deux entités (Hôtellerie et Tertiaire) : les autres rôles sont limités à la leur.
  dpaeToutesEntites: [ADMIN, RH],
  // Recherche d'un candidat pour le champ « Nom » d'une demande.
  rechercheCandidats: [...PLANNINGS, ADMIN, INSPECTEUR_HOTELLERIE, INSPECTEUR, RH],

  // --- Permissions d'écran (aucune route API associée) ---
  nouvelleInscription: [...ACCUEIL, ADMIN],
  suiviTests: [...ACCUEIL, ADMIN, FORMATEUR, INSPECTEUR],
  cloche: [ADMIN, RH, ...PLANNINGS, INSPECTEUR_HOTELLERIE, INSPECTEUR],
};

for (const cle of Object.keys(PERMISSIONS)) Object.freeze(PERMISSIONS[cle]);
Object.freeze(PERMISSIONS);

// Un utilisateur peut porter plusieurs rôles (rôle principal + rôles supplémentaires) : ses droits sont
// l'UNION de ceux de ses rôles. Chaque fonction accepte un code de rôle seul ou la liste des rôles.
function listeDeRoles(roles) {
  return [].concat(roles ?? []);
}

// Tous les rôles d'un utilisateur de session (principal + supplémentaires). Une session ouverte avant
// l'arrivée des rôles supplémentaires n'a que `roleCode`.
function rolesDeLUtilisateur(utilisateur) {
  if (!utilisateur) return [];
  return utilisateur.rolesCodes?.length ? utilisateur.rolesCodes : [utilisateur.roleCode];
}

// Rôles à transmettre aux règles métier (qui acceptent un code ou une liste) : le code seul pour un
// compte à un seul rôle — comportement strictement inchangé —, la liste sinon.
function rolesDe(utilisateur) {
  const roles = rolesDeLUtilisateur(utilisateur);
  return roles.length === 1 ? roles[0] : roles;
}

function verifierCle(cle) {
  const roles = PERMISSIONS[cle];
  if (!roles) throw new Error(`Permission inconnue : « ${cle} »`);
  return roles;
}

function aPermission(roles, cle) {
  const autorises = verifierCle(cle);
  return listeDeRoles(roles).some((roleCode) => autorises.includes(roleCode));
}

// Parmi `roles`, ceux qui ont la permission : sert à appliquer la restriction (entité, périmètre) des
// seuls rôles qui donnent accès à l'action concernée.
function rolesAvecPermission(roles, cle) {
  const autorises = verifierCle(cle);
  return listeDeRoles(roles).filter((roleCode) => autorises.includes(roleCode));
}

// Clés accordées à au moins un des rôles — envoyées au front avec la session.
function permissionsDesRoles(roles) {
  return Object.keys(PERMISSIONS).filter((cle) => aPermission(roles, cle));
}

// Une demande DPAE passe par le Planning seulement si AUCUN des rôles créateurs de l'utilisateur ne
// l'envoie directement à la RH (dpaeCreationSoumiseAuPlanning restreint, il n'ouvre rien : l'union ne
// s'applique pas). Ex. Inspecteur + Planning Hôtellerie : envoi direct, comme le Planning.
function creationDpaeSoumiseAuPlanning(roles) {
  const createurs = rolesAvecPermission(roles, 'dpaeCreation');
  return createurs.length > 0 && createurs.every((roleCode) => aPermission(roleCode, 'dpaeCreationSoumiseAuPlanning'));
}

module.exports = { PERMISSIONS, listeDeRoles, rolesDeLUtilisateur, rolesDe, aPermission, rolesAvecPermission, permissionsDesRoles, creationDpaeSoumiseAuPlanning };
