const db = require('../../db/knex');
const dossierRepository = require('../dossier/dossierRepository');
const rendezvousRepository = require('../rendezvous/rendezvousRepository');
const evaluationRepository = require('./evaluationRepository');
const workflowEngine = require('../workflow/workflowEngine');
const { ROLES } = require('../auth/rbac');
const { listeDeRoles } = require('../auth/permissions');
const { envoyerEmailSiTransitionNonRetenu } = require('../dossier/notificationCandidatNonRetenuService');
const smartOfService = require('../../integrations/smartof/smartOfService');

// Moteur d'évaluation du test (voir docs/architecture-technique.md §1.5) : le contenu du
// questionnaire (questions, items) ne vient jamais d'ici — voir questionnaireEvaluation (migration
// 037), un questionnaire par poste recherché, avec repli générique si le poste n'a pas de
// questionnaire dédié (Modularité, CLAUDE.md). Seules les échelles de réponse ci-dessous sont
// communes à toute entité : ce n'est pas un vocabulaire métier comme les questions elles-mêmes,
// mais la forme même des types de question existants (grille_qcu / choix_multiple / oui_non) —
// même statut que les canaux de relance (petite énumération fixe, pas de table dédiée).
const RESULTATS_GLOBAUX_AUTORISES = ['valide', 'invalide'];
// aucune_connaissance/excellent : échelle du questionnaire bureau (Inspecteur, voir
// seedQuestionnairesEvaluation.js, questions savoir_etre/savoir_faire) — a_ameliorer déjà commun
// aux deux échelles. Union plutôt qu'une échelle configurable par questionnaire : la forme d'une
// question grille_qcu reste commune à toute entité (voir commentaire d'en-tête de ce fichier),
// seul le vocabulaire affiché diffère côté front (GrilleEvaluation.jsx, NIVEAUX_BUREAU vs ACQUIS).
const ACQUIS_AUTORISEES = ['acquis', 'non_acquis', 'a_ameliorer', 'aucune_connaissance', 'excellent'];
const CHOIX_MULTIPLE_VALEURS = ['coche', 'non_coche'];
// Type de question générique 'oui_non' (audit 2026-08-26, ex. "DEBUTANT(E)") : une seule réponse
// binaire par question, pas par item (voir resoudreEtValiderReponses ci-dessous, même traitement
// que texte_libre côté forme — un questionId sans questionItemId — mais avec un vocabulaire fermé
// contrairement au texte libre). Réutilisable par tout futur questionnaire ayant besoin d'une
// question fermée simple, pas câblé en dur pour ce seul critère.
const OUI_NON_AUTORISEES = ['oui', 'non'];
// Orientation du candidat en cas de verdict positif (workflow v3, simplification du parcours
// décidée avec la responsable de projet : plus d'étape de validation recruteur intermédiaire, le
// formateur statue directement sur l'issue finale du dossier) — sans objet si resultatGlobal
// vaut 'invalide', jamais lu dans ce cas (voir enregistrerEvaluation ci-dessous).
const ORIENTATIONS_AUTORISEES = ['envoi_formation', 'pret_embauche'];

// Vocabulaire de resultatGlobal/orientation (propre à evaluationEngine) traduit vers les
// codeAction de la machine à états du dossier — à ne pas confondre avec le statut de dossier
// "valide" (workflow hérité, plus jamais atteint pour une nouvelle évaluation), simple
// coïncidence de vocabulaire. Workflow v4 (voir enregistrerEvaluation ci-dessous, retrait de
// en_attente_verdict) : transition directe depuis test_planifie vers l'issue finale, plus de
// passage par un verdict intermédiaire ni par le recruteur — voir workflow.config.json.
const CODE_ACTION_PAR_ORIENTATION = {
  envoi_formation: 'valider_envoi_formation',
  pret_embauche: 'valider_pret_embauche',
};
const CODE_ACTION_INVALIDATION = 'invalider_test';
// Verdict positif d'un Inspecteur (postes bureau) : pas de notion de formation, donc pas de choix
// d'orientation à traduire — un seul chemin possible, réutilise directement le codeAction hôtel
// "prêt à l'embauche" (même statut final valide_pret_embauche, voir enregistrerEvaluation
// ci-dessous). Pas de nouveau statut/codeAction bureau : la sémantique de valider_pret_embauche
// s'applique déjà exactement à ce cas.
const CODE_ACTION_VALIDE_BUREAU = 'valider_pret_embauche';

// Secteurs exposés par l'API d'évaluation (paramètre `secteur` des vues Admin "Vue Formateur"/
// "Vue Inspecteur", audit 2026-09-29) -> vocabulaire typePoste du bloc 'disponibilites' (celui déjà
// utilisé par evaluationRepository et le filtre Inspecteur). Clés = valeurs publiques de l'API.
const TYPE_POSTE_PAR_SECTEUR = Object.freeze({ hotellerie: 'hotel', tertiaire: 'bureau' });

// Refus métier d'une évaluation incompatible avec le secteur du dossier — classe
// dédiée pour que la route la traduise en 400 avec son message, au lieu du 500 générique réservé
// aux erreurs inattendues (voir evaluations.routes.js).
class ErreurParcoursEvaluation extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErreurParcoursEvaluation';
  }
}

// Parcours d'évaluation ('tertiaire' ou 'hotellerie') déterminé par le SECTEUR DU DOSSIER (audit
// 2026-09-29, demande utilisateur) et non plus par le rôle de l'évaluateur : un Admin qui évalue un
// dossier Tertiaire doit suivre le parcours Tertiaire (pas d'orientation, validation directe, jamais
// de formation ni d'appel SmartOF). Repli sur le rôle UNIQUEMENT si le dossier n'a pas de typePoste
// (dossier ancien ou de test sans bloc 'disponibilites') : comportement historique conservé tel
// quel pour ce cas (Inspecteur -> Tertiaire, tout autre rôle -> Hôtellerie).
function resoudreParcoursEvaluation({ typePosteDossier, roleCode }) {
  if (typePosteDossier === 'bureau') return 'tertiaire';
  if (typePosteDossier === 'hotel') return 'hotellerie';
  const roles = listeDeRoles(roleCode);
  return roles.includes(ROLES.INSPECTEUR) && !roles.includes(ROLES.FORMATEUR) ? 'tertiaire' : 'hotellerie';
}

// Filtres (formateurId, typePoste) imposés par le rôle aux listes /a-faire, /historique et
// /historique/creneaux — fonction pure, testable sans base (voir evaluationEngine.test.js).
// `vue` : 'a_faire' ou 'historique' (les créneaux suivent la même résolution que l'historique, dont
// ils énumèrent les valeurs possibles).
// - Formateur : ses propres rendez-vous/évaluations, aucun filtre secteur (inchangé).
// - Inspecteur : tout le secteur bureau, tous Inspecteurs confondus (inchangé).
// - Admin AVEC `secteur` (vues "Vue Formateur"/"Vue Inspecteur", audit 2026-09-29) : tout le
//   secteur demandé, tous évaluateurs confondus, filtrable par `formateurIdDemande`.
// - Admin SANS `secteur` : comportement antérieur conservé (à faire : tout ; historique : ses
//   propres évaluations).
// `secteur`/`formateurIdDemande` ne sont JAMAIS lus pour un autre rôle que l'Admin — un Formateur
// ou un Inspecteur qui les envoie n'obtient rien de plus qu'avant (la route ne les transmet déjà
// que pour l'Admin ; double garde ici).
// Plusieurs rôles (`roleCode` peut être la liste des rôles) : union. Formateur Hôtellerie + Formateur
// Tertiaire : ses propres rendez-vous/évaluations OU tout le secteur bureau.
function filtresEvaluationsParRole({ roleCode, utilisateurId, vue, secteur, formateurIdDemande }) {
  const roles = listeDeRoles(roleCode);
  if (roles.includes(ROLES.INSPECTEUR) && roles.includes(ROLES.FORMATEUR)) {
    return { formateurId: { id: utilisateurId, ouTypePoste: 'bureau' }, typePoste: null };
  }
  if (roles.includes(ROLES.INSPECTEUR)) return { formateurId: null, typePoste: 'bureau' };
  if (roles.includes(ROLES.ADMIN)) {
    const typePoste = TYPE_POSTE_PAR_SECTEUR[secteur];
    if (typePoste) return { formateurId: formateurIdDemande ?? null, typePoste };
    return { formateurId: vue === 'a_faire' ? null : utilisateurId, typePoste: null };
  }
  return { formateurId: utilisateurId, typePoste: null };
}

// Vérifie que le poste choisi par le formateur (quand plusieurs postes sont déclarés sur le
// dossier, voir GrilleEvaluation.jsx) correspond réellement à un poste attendu pour CE rendez-vous
// — jamais de confiance dans ce qu'un client envoie, un formateur ne doit pas pouvoir demander le
// questionnaire d'un poste sans rapport. posteCode absent (null/undefined) est toujours accepté :
// retombe sur le questionnaire générique.
//
// postesSelectionnes (Phase 1, planification RDV, voir rendezvous.postes_selectionnes — migration
// 039) : le(s) poste(s) que l'agent Accueil a retenus pour CE test précis, prioritaires sur les
// postes déclarés au dossier quand renseignés (non vide) — repli sur
// evaluationRepository.trouverPostesDossier (comportement inchangé) si vide, ex. anciens
// rendez-vous créés avant cette colonne, ou aucun poste décoché à la planification.
async function resoudrePosteCode(bd, dossierId, posteCode, postesSelectionnes = []) {
  if (!posteCode) return null;
  let postesAutorises = postesSelectionnes;
  if (postesAutorises.length === 0) {
    const { posteBureau, posteHotel } = await evaluationRepository.trouverPostesDossier(bd, dossierId);
    postesAutorises = [...posteBureau, ...posteHotel];
  }
  if (!postesAutorises.includes(posteCode)) {
    throw new Error(`Le poste "${posteCode}" ne correspond à aucun poste déclaré pour ce dossier.`);
  }
  return posteCode;
}

// Valide que les réponses reçues couvrent EXACTEMENT le questionnaire résolu (ni item manquant,
// ni réponse en trop) — même exigence que l'ancienne grille de critères : une grille partielle
// est refusée plutôt qu'enregistrée à moitié. reponsesRecues : [{ questionCode, questionItemCode?,
// valeur }], jamais d'identifiant numérique envoyé par le client (les codes sont stables, pas les
// id internes). Retourne les réponses résolues avec les id réels : [{ questionId, questionItemId,
// valeur }].
function resoudreEtValiderReponses(questions, reponsesRecues) {
  const reponsesParCle = new Map((reponsesRecues ?? []).map((r) => [`${r.questionCode}:${r.questionItemCode ?? ''}`, r.valeur]));
  const clesAttendues = new Set();
  const resolues = [];

  for (const question of questions) {
    if (question.type_question === 'texte_libre') {
      const cle = `${question.code}:`;
      clesAttendues.add(cle);
      const valeur = reponsesParCle.get(cle);
      if (question.obligatoire && (!valeur || !valeur.trim())) {
        throw new Error(`Réponse obligatoire manquante pour la question "${question.libelle}".`);
      }
      resolues.push({ questionId: question.id, questionItemId: null, valeur: valeur ?? '' });
      continue;
    }

    // oui_non : une seule réponse par question, pas par item (même forme que texte_libre
    // ci-dessus, questionItemId null) mais vocabulaire fermé — contrairement à texte_libre,
    // toujours exigée quel que soit `obligatoire` (comme un item grille_qcu, voir plus bas : ni
    // "oui" ni "non" ne représente une absence de réponse).
    if (question.type_question === 'oui_non') {
      const cle = `${question.code}:`;
      clesAttendues.add(cle);
      const valeur = reponsesParCle.get(cle);
      if (!OUI_NON_AUTORISEES.includes(valeur)) {
        throw new Error(
          `Réponse "${valeur}" invalide pour « ${question.libelle} » (attendu : ${OUI_NON_AUTORISEES.join(', ')}).`,
        );
      }
      resolues.push({ questionId: question.id, questionItemId: null, valeur });
      continue;
    }

    const valeursAutorisees = question.type_question === 'grille_qcu' ? ACQUIS_AUTORISEES : CHOIX_MULTIPLE_VALEURS;
    for (const item of question.items) {
      const cle = `${question.code}:${item.code}`;
      clesAttendues.add(cle);
      const valeur = reponsesParCle.get(cle);
      if (!valeursAutorisees.includes(valeur)) {
        throw new Error(
          `Réponse "${valeur}" invalide pour « ${question.libelle} — ${item.libelle} » (attendu : ${valeursAutorisees.join(', ')}).`,
        );
      }
      resolues.push({ questionId: question.id, questionItemId: item.id, valeur });
    }
  }

  if (reponsesParCle.size !== clesAttendues.size || ![...clesAttendues].every((cle) => reponsesParCle.has(cle))) {
    throw new Error('Les réponses soumises ne correspondent pas au questionnaire configuré pour ce poste.');
  }

  return resolues;
}

// Garde IDOR/ownership commune à marquerPresenceConfirmee/listerQuestionnaire/enregistrerEvaluation
// ci-dessous (écran "Évaluations à venir") : un Formateur (secteur Hôtel) ne peut agir que sur SES
// propres rendez-vous. Admin (accès total) ET Inspecteur (secteur Bureau, audit 2026-09-10, demande
// utilisateur) en sont exemptés — les Inspecteurs travaillent sur un calendrier partagé unique
// (test-tertiaire@accecit.com), n'importe lequel doit pouvoir traiter le rendez-vous d'un autre,
// cohérent avec la liste elle-même non filtrée par identité pour ce rôle (voir
// listerRendezvousAEvaluer ci-dessous). N'affecte PAS obtenirDetailEvaluation (Historique des
// évaluations, écran distinct, volontairement non touché ici) ni listerHistorique.
//
// Garde secteur : l'exemption d'assignation ci-dessus
// dispense l'Inspecteur de la vérif formateur_id, mais pas de secteur — sans ce second contrôle, un
// Inspecteur qui connaît (ou devine) l'ID d'un rendez-vous Hôtel assigné à un Formateur pourrait
// agir dessus malgré le filtre déjà posé côté liste (listerRendezvousAEvaluer, typePoste='bureau') :
// ce filtre ne protège que l'écran, jamais un appel direct à l'action avec un rendezvousId arbitraire
// (même raisonnement IDOR que le reste de cette garde). Passe désormais par
// evaluationRepository.trouverPostesDossier (déjà utilisé pour résoudre le poste évalué) plutôt
// qu'une requête dédiée — d'où le passage à async/bd en paramètre. Formateur/Admin : aucun changement,
// cette vérification ne s'exécute que dans la branche Inspecteur.
async function verifierAssignationRendezvous(bd, rendezvous, formateurId, roleCode) {
  // Plusieurs rôles : union (un Formateur Hôtellerie traite son propre rendez-vous quel que soit le secteur).
  const roles = listeDeRoles(roleCode);
  if (roles.includes(ROLES.ADMIN)) return;
  const estAssigne = rendezvous.formateur_id === formateurId;
  if (!estAssigne && !roles.includes(ROLES.INSPECTEUR)) {
    throw new Error("Ce rendez-vous n'est pas assigné à ce formateur.");
  }
  if (roles.includes(ROLES.INSPECTEUR) && !(estAssigne && roles.includes(ROLES.FORMATEUR))) {
    const { typePoste } = await evaluationRepository.trouverPostesDossier(bd, rendezvous.dossier_id);
    if (typePoste === 'hotel') {
      throw new Error('Ce rendez-vous concerne le secteur Hôtel, réservé aux Formateurs Hôtellerie.');
    }
  }
}

// Marque la présence constatée du candidat, LE JOUR MÊME, par le formateur/inspecteur (bouton
// "Présent(e)", ListeEvaluationsAFaire.jsx, audit 2026-09-09) — n'écrit QUE
// rendezvous.date_presence_confirmee (migration 060), jamais rendezvous.statut ni
// dossiers.statut_id : le badge "Prévu" affiché sur cette page ne doit pas changer suite à ce clic
// (décision utilisateur), contrairement à 'confirme' (présence confirmée À L'AVANCE par le
// candidat, sémantique distincte — voir rendezvousService.js, commentaire de STATUTS_AUTORISES).
// Seul effet réel : exclure ce rendez-vous de la bascule automatique "Test non réalisé" (voir
// rendezvousRepository.listerRendezvousTestNonRealisesAutomatiquement), même une fois le délai de
// grâce de 24h dépassé. Même garde IDOR/ownership que listerQuestionnaire ci-dessous (voir
// verifierAssignationRendezvous).
async function marquerPresenceConfirmee(entite, { rendezvousId, formateurId, roleCode }) {
  const bd = await db.obtenirKnex();
  const rendezvous = await rendezvousRepository.trouverRendezvousParId(bd, entite.id, rendezvousId);
  if (!rendezvous) {
    throw new Error(`Rendez-vous "${rendezvousId}" introuvable pour l'entité « ${entite.code} ».`);
  }
  await verifierAssignationRendezvous(bd, rendezvous, formateurId, roleCode);
  return rendezvousRepository.marquerPresenceConfirmee(bd, rendezvousId);
}

// Questionnaire résolu pour le poste choisi (ou générique) — appelé par le front avant
// d'afficher la grille (voir GrilleEvaluation.jsx). Ne revalide rien d'autre que l'accès au
// rendez-vous : la validation complète des réponses n'a lieu qu'à la soumission
// (enregistrerEvaluation), jamais ici (lecture seule).
async function listerQuestionnaire(entite, { rendezvousId, formateurId, roleCode, posteCode }) {
  const bd = await db.obtenirKnex();
  const rendezvous = await rendezvousRepository.trouverRendezvousParId(bd, entite.id, rendezvousId);
  if (!rendezvous) {
    throw new Error(`Rendez-vous "${rendezvousId}" introuvable pour l'entité « ${entite.code} ».`);
  }
  await verifierAssignationRendezvous(bd, rendezvous, formateurId, roleCode);

  const posteCodeResolu = await resoudrePosteCode(bd, rendezvous.dossier_id, posteCode, rendezvous.postes_selectionnes);
  const questionnaire = await evaluationRepository.trouverQuestionnairePourPoste(bd, entite.id, posteCodeResolu);
  if (!questionnaire) {
    throw new Error(`Aucun questionnaire d'évaluation configuré pour l'entité « ${entite.code} ».`);
  }
  return evaluationRepository.listerQuestionsAvecItems(bd, questionnaire.id);
}

// Rendez-vous de test à évaluer (pas encore évalués) — voir evaluationRepository.
// listerRendezvousAEvaluer pour le détail du filtre. Expose les postes déclarés sur le dossier
// (donnees_disponibilites, JSONB brut) pour que le front sache s'il doit proposer un choix de
// questionnaire (plusieurs postes hôtel cochés sur un même dossier — le formulaire d'inscription
// le permet, voir BlocDisponibilites.jsx) ou le résoudre seul (un unique poste).
//
// Admin (audit RBAC 2026-08-31, corrige le comportement précédent où cet écran restait vide pour
// ce rôle) : voit TOUS les rendez-vous à évaluer, tous formateurs/inspecteurs confondus, en passant
// formateurId=null au repository (aucun filtre par formateur) — cohérent avec enregistrerEvaluation
// ci-dessous, qui autorise déjà un Admin à soumettre une évaluation sur un rendez-vous qui ne lui
// est pas assigné.
//
// Inspecteur : même repli formateurId=null qu'Admin — un
// seul groupe d'Inspecteurs par entité dans ce moteur (contrairement aux Formateurs, potentiellement
// plusieurs), l'écran "Évaluations à venir" doit donc leur montrer TOUTES les évaluations à venir du
// secteur bureau, tous Inspecteurs confondus, pas seulement les leurs — la colonne formateur_nom/
// formateur_prenom (voir evaluationRepository ci-dessus) reste affichée pour savoir qui est assigné
// à quoi. Formateur seul garde la restriction stricte à ses propres rendez-vous : décision limitée
// à l'écran Inspecteur, ne change rien pour pages/formateur/Evaluation.jsx (même composant
// ListeEvaluationsAFaire.jsx, mais roleCode différent en entrée ici).
//
// typePoste='bureau' pour l'Inspecteur (audit 2026-09-10, corrige la régression du repli
// formateurId=null ci-dessus : sans lui, l'Inspecteur voyait aussi les rendez-vous du secteur Hôtel
// assignés à un Formateur, faute de tout filtre de remplacement) — même vocabulaire typePoste
// 'bureau'/'hotel' que le filtre "Entité" Hôtellerie/Tertiaire du tableau de bord Indicateurs (voir
// statistiquesRepository.filtrerPosteDossier), pas un nouveau champ. Admin garde typePoste=null
// (aucun filtre, accès total, inchangé) — seul l'Inspecteur est scopé au secteur bureau.
//
// Ownership toujours revérifiée à l'action (marquerPresenceConfirmee/listerQuestionnaire/
// enregistrerEvaluation ci-dessous comparent rendezvous.formateur_id à formateurId, sans notion de
// secteur) : cet élargissement ET ce filtre secteur ne touchent QUE la liste — un Inspecteur peut
// toujours agir sur n'importe quel rendez-vous bureau assigné à un autre Inspecteur, comportement
// inchangé.
//
// Admin avec `secteur` : voir filtresEvaluationsParRole ci-dessus. typePoste
// exposé : GrilleEvaluation.jsx choisit le parcours (orientation, échelle,
// aide-mémoire) selon le secteur du dossier, même règle que resoudreParcoursEvaluation.
async function listerRendezvousAEvaluer(entite, formateurId, roleCode, { secteur, formateurIdDemande } = {}) {
  const bd = await db.obtenirKnex();
  const filtres = filtresEvaluationsParRole({ roleCode, utilisateurId: formateurId, vue: 'a_faire', secteur, formateurIdDemande });
  const rendezvous = await evaluationRepository.listerRendezvousAEvaluer(bd, entite.id, filtres.formateurId, filtres.typePoste);
  return rendezvous.map(({ donnees_disponibilites, ...reste }) => ({
    ...reste,
    postesBureau: donnees_disponibilites?.posteBureau ?? [],
    postesHotel: donnees_disponibilites?.posteHotel ?? [],
    typePoste: donnees_disponibilites?.typePoste ?? null,
  }));
}

// Enregistre une évaluation complète (résultat global + orientation éventuelle + réponses au(x)
// questionnaire(s) résolu(s) pour le ou les postes choisis) pour un rendez-vous de test. `blocs`
// (voir GrilleEvaluation.jsx : questionnaires empilés séparément, un bloc par poste sélectionné)
// est `[{ posteCode, reponses }]` — un seul verdict global (resultatGlobal/orientation/commentaire)
// couvre l'ensemble des blocs, mais chaque bloc est résolu et revalidé côté serveur contre SON
// PROPRE questionnaire, jamais fusionné dans un même espace de clés avant validation :
// questions_evaluation n'est unique que par (questionnaire_id, code) (migration 037), deux postes
// différents peuvent réutiliser le même questionCode — les fusionner créerait des collisions
// silencieuses. Chaque bloc doit couvrir EXACTEMENT son questionnaire résolu, ni plus ni moins —
// une grille partielle est refusée plutôt qu'enregistrée à moitié (resoudreEtValiderReponses).
async function enregistrerEvaluation(
  entite,
  { rendezvousId, formateurId, roleCode, resultatGlobal, orientation, commentaire, blocs },
) {
  if (!RESULTATS_GLOBAUX_AUTORISES.includes(resultatGlobal)) {
    throw new Error(`Résultat global "${resultatGlobal}" invalide (attendu : ${RESULTATS_GLOBAUX_AUTORISES.join(', ')}).`);
  }
  // Orientation obligatoire uniquement en cas de verdict positif (voir ORIENTATIONS_AUTORISEES
  // ci-dessus) — sans objet, et ignorée, si le test est invalidé. Sans objet non plus pour un
  // Inspecteur (postes bureau) : le bureau n'a pas de notion de formation, l'évaluation reste
  // binaire (valide/invalide) comme pour un Formateur, sans champ supplémentaire à choisir —
  // seul le rôle du soumetteur distingue les deux cas, pas une caractéristique du dossier
  // (scope procédural, voir rbac.js).
  if (!commentaire || !commentaire.trim()) {
    throw new Error('Un commentaire est obligatoire pour toute évaluation.');
  }
  if (!Array.isArray(blocs) || blocs.length === 0) {
    throw new Error('Au moins un bloc de réponses (un par poste évalué) est obligatoire.');
  }

  const bd = await db.obtenirKnex();

  const rendezvous = await rendezvousRepository.trouverRendezvousParId(bd, entite.id, rendezvousId);
  if (!rendezvous) {
    throw new Error(`Rendez-vous "${rendezvousId}" introuvable pour l'entité « ${entite.code} ».`);
  }
  if (rendezvous.type_rdv !== 'test') {
    throw new Error(`Le rendez-vous "${rendezvousId}" n'est pas un rendez-vous de test.`);
  }
  // Seul le formateur assigné à CE rendez-vous (ou un admin/inspecteur, voir
  // verifierAssignationRendezvous) peut l'évaluer — rendezvous.formateur_id porte cette assignation
  // depuis la planification (CLAUDE.md, étape "Envoi en test" : "notification envoyée au formateur
  // concerné"), ce n'est pas à n'importe quel FORMATEUR de la remplacer (secteur Hôtel : reste
  // strict). Secteur Bureau (Inspecteur) : calendrier partagé, exemption volontaire.
  await verifierAssignationRendezvous(bd, rendezvous, formateurId, roleCode);

  // Parcours selon le SECTEUR DU DOSSIER, plus selon le rôle — voir
  // resoudreParcoursEvaluation. Vérifié AVANT toute écriture : un refus ne laisse aucune trace
  // partielle. Tertiaire : aucune orientation possible, et "envoi en formation" refusé
  // explicitement quel que soit l'évaluateur (Admin compris) — règle métier "aucun dossier
  // Tertiaire en formation". Une orientation "prêt à l'embauche" envoyée par erreur reste ignorée
  // (persistée NULL), comme avant pour l'Inspecteur. Hôtellerie : orientation obligatoire pour un
  // verdict positif (inchangé).
  const { typePoste: typePosteDossier } = await evaluationRepository.trouverPostesDossier(bd, rendezvous.dossier_id);
  const parcours = resoudreParcoursEvaluation({ typePosteDossier, roleCode });
  if (parcours === 'tertiaire' && orientation === 'envoi_formation') {
    throw new ErreurParcoursEvaluation(
      'Ce dossier relève du secteur Tertiaire : il ne peut pas être orienté en formation. Validez-le sans orientation (prêt à l’embauche) ou invalidez le test.',
    );
  }
  if (resultatGlobal === 'valide' && parcours === 'hotellerie' && !ORIENTATIONS_AUTORISEES.includes(orientation)) {
    throw new Error(`Orientation "${orientation}" invalide (attendu : ${ORIENTATIONS_AUTORISEES.join(', ')}).`);
  }

  const dejaEvaluee = await evaluationRepository.trouverEvaluationParRendezvous(bd, rendezvousId);
  if (dejaEvaluee) {
    throw new Error(`Le rendez-vous "${rendezvousId}" a déjà été évalué.`);
  }

  // posteCodesResolus : seulement les postes réellement résolus (jamais le repli générique, sans
  // objet pour evaluations_postes — voir evaluationRepository.enregistrerPostesEvaluation). Rejette
  // un même poste résolu dans deux blocs différents : violerait l'unicité (evaluation_id,
  // poste_code) de la table, et n'a de toute façon aucun sens pour un formateur (voir migration 040).
  const posteCodesVus = new Set();
  const posteCodesResolus = [];
  let reponsesResolues = [];

  for (const bloc of blocs) {
    const posteCodeResolu = await resoudrePosteCode(bd, rendezvous.dossier_id, bloc.posteCode, rendezvous.postes_selectionnes);
    if (posteCodeResolu) {
      if (posteCodesVus.has(posteCodeResolu)) {
        throw new Error(`Le poste "${posteCodeResolu}" est présent dans plusieurs blocs de réponses.`);
      }
      posteCodesVus.add(posteCodeResolu);
      posteCodesResolus.push(posteCodeResolu);
    }

    const questionnaire = await evaluationRepository.trouverQuestionnairePourPoste(bd, entite.id, posteCodeResolu);
    if (!questionnaire) {
      throw new Error(`Aucun questionnaire d'évaluation configuré pour l'entité « ${entite.code} ».`);
    }
    const questions = await evaluationRepository.listerQuestionsAvecItems(bd, questionnaire.id);
    if (questions.length === 0) {
      throw new Error(`Aucune question configurée pour ce questionnaire (entité « ${entite.code} »).`);
    }

    reponsesResolues = reponsesResolues.concat(resoudreEtValiderReponses(questions, bloc.reponses));
  }

  // Au moins un poste réellement résolu (jamais seulement le repli générique) — voir audit :
  // resoudrePosteCode retourne `null` silencieusement pour un bloc sans posteCode (ligne 58), ce
  // qui permettait jusqu'ici d'enregistrer une évaluation valide sans aucune ligne
  // evaluations_postes (dossier sans poste déclaré, cas GrilleEvaluation.jsx traité juste au-dessus
  // de son écran de sélection). Vérifié ici plutôt que dans la boucle : le repli générique reste
  // légitime PENDANT la résolution (questionnaire générique, voir trouverQuestionnairePourPoste),
  // seul le résultat global (aucun poste résolu sur l'ensemble des blocs) doit être rejeté.
  if (posteCodesResolus.length === 0) {
    throw new Error('Au moins un poste doit être sélectionné pour évaluer ce dossier.');
  }

  return bd.transaction(async (trx) => {
    const evaluationId = await evaluationRepository.enregistrerEvaluation(trx, {
      dossierId: rendezvous.dossier_id,
      rendezvousId,
      formateurId,
      resultatGlobal,
      // Toujours NULL pour un Inspecteur, quoi qu'un client envoie (jamais de confiance dans le
      // payload) : le bureau n'a pas de notion d'orientation, voir la validation plus haut.
      orientation: resultatGlobal === 'valide' && parcours === 'hotellerie' ? orientation : null,
      commentaire,
    });
    await evaluationRepository.enregistrerReponses(trx, evaluationId, reponsesResolues);
    await evaluationRepository.enregistrerPostesEvaluation(trx, evaluationId, posteCodesResolus);

    // Fait avancer le dossier dans la même transaction que l'évaluation elle-même (même patron
    // que planificationRendezvousService.planifierRendezvousAvecTransitions) — pas sur le simple
    // clic "Évaluer" qui ouvre la grille : annuler la grille avant soumission ne doit rien avancer
    // (voir Evaluation.jsx, bouton "Annuler"), donc cette transition n'est déclenchée qu'ici, au
    // moment où l'évaluation est réellement soumise.
    //
    // Workflow v4 (retrait de en_attente_verdict, responsable de projet, 2026-07-31) : transition
    // directe test_planifie -> issue finale, en une seule étape, plus de statut intermédiaire —
    // en_attente_verdict n'était de toute façon jamais observé comme état de repos (les deux
    // transitions v3 avaient déjà lieu dans la même transaction), il ne servait donc qu'à bloquer
    // à tort toute replanification une fois le test réalisé. Conséquence directe : un dossier ne
    // peut plus jamais être à la fois "évalué" et encore "test_planifie" au même instant — c'est
    // ce qui empêche une replanification concurrente de s'appliquer après coup sur un rendez-vous
    // déjà évalué (workflowEngine.appliquerTransition revérifie toujours le statut réel du dossier
    // en base, jamais une valeur mise en cache côté client) sans garde-fou supplémentaire à écrire
    // ici. roleCode reste celui du formateur/inspecteur connecté (transition_roles l'autorise
    // explicitement pour FORMATEUR et INSPECTEUR, voir seedTransitionRoles.js).
    //
    // Inspecteur (bureau) : CODE_ACTION_PAR_ORIENTATION ne connaît que envoi_formation/
    // pret_embauche (orientation reste toujours NULL pour un Inspecteur, voir plus haut) —
    // CODE_ACTION_PAR_ORIENTATION[null] vaudrait undefined et ferait échouer
    // workflowEngine.appliquerTransition ("Action \"undefined\" non autorisée"). Un verdict positif
    // bureau va donc directement à valider_pret_embauche, réutilisé tel quel : le bureau n'a pas de
    // notion de formation, son seul verdict positif correspond exactement à ce que ce statut porte
    // déjà pour le hôtel — pas de statut/codeAction bureau distinct.
    // Confirmation du "test réalisé" appliquée ICI, dans la MÊME transaction que le verdict —
    // audit 2026-08-28 (retrait du bouton "Confirmer que le test a eu lieu" comme action
    // indépendante, ListeEvaluationsAFaire.jsx) : cette confirmation ne doit plus être possible SANS
    // évaluation soumise dans le même geste, exactement ce que fait ce bloc. Avant cet audit, un
    // bouton dédié permettait de confirmer le test réalisé sans jamais soumettre de grille — constaté
    // sur le dossier #88, resté bloqué à test_realise sans évaluation associée (corrigé en évaluant
    // ce dossier via ce même chemin). L'invariant "jamais évalué tout en restant test_planifie" (voir
    // commentaire plus haut, workflow v4) reste intact : valider_envoi_formation/
    // valider_pret_embauche/invalider_test ne partent toujours QUE de test_realise
    // (workflow.config.json, inchangé) — cette transition supplémentaire, dans la MÊME transaction,
    // fait passer par cet état intermédiaire sans jamais s'y arrêter (jamais persisté seul), plutôt
    // que d'assouplir la machine à états elle-même. Ignoré si déjà test_realise — cas résiduel pour
    // un dossier confirmé avant ce correctif (ex. #88 ci-dessus) : retenter confirmer_test_realise
    // échouerait alors ("Action non autorisée depuis le statut courant"), cette transition n'ayant
    // qu'une seule origine possible (test_planifie).
    const dossierAvantVerdict = await dossierRepository.trouverDossierAvecStatutParId(trx, entite.id, rendezvous.dossier_id);
    if (dossierAvantVerdict?.statut_code === 'test_planifie') {
      await workflowEngine.appliquerTransition(
        entite,
        {
          dossierId: rendezvous.dossier_id,
          codeAction: 'confirmer_test_realise',
          commentaire: 'Test confirmé réalisé automatiquement lors de la soumission de l’évaluation.',
          utilisateurId: formateurId,
          roleCode,
        },
        trx,
      );
    }

    let codeActionFinal;
    if (resultatGlobal !== 'valide') {
      codeActionFinal = CODE_ACTION_INVALIDATION;
    } else if (parcours === 'tertiaire') {
      codeActionFinal = CODE_ACTION_VALIDE_BUREAU;
    } else {
      codeActionFinal = CODE_ACTION_PAR_ORIENTATION[orientation];
    }
    await workflowEngine.appliquerTransition(
      entite,
      {
        dossierId: rendezvous.dossier_id,
        codeAction: codeActionFinal,
        commentaire,
        utilisateurId: formateurId,
        roleCode,
      },
      trx,
    );

    // Audit 2026-08-20 (dossiers #89/#91/#85/#74/#69) : un verdict positif fait avancer le
    // dossier vers valide_pret_embauche/valide_envoi_formation mais ne touchait jusqu'ici jamais
    // rendezvous.statut, resté "prevu" indéfiniment — la fiche dossier affichait alors à la fois
    // "Prévu" sur le rendez-vous ET "Ce test est déjà clôturé" (GestionRendezvous.jsx,
    // STATUTS_DOSSIER_RENDEZVOUS_CLOS).
    //
    // Correctif 2026-09-26 (rendez-vous test orphelins au statut 'remplace', voir
    // scripts/reparerRendezvousEvaluesRemplaces.js) : 'honore' est désormais posé QUEL QUE SOIT le
    // verdict, y compris invalider_test — jusqu'ici, ce commentaire affirmait à tort que
    // rendezvous.statut "reste prevu" pour un verdict négatif. En réalité l'appel
    // workflowEngine.appliquerTransition juste au-dessus a DÉJÀ neutralisé ce même rendez-vous en
    // 'remplace' (test_realise -> invalide porte, lui aussi, neutralise_rendezvous_actifs=true —
    // exactement comme les statuts positifs) : sans cette écriture, le rendez-vous qui vient
    // d'être évalué restait affiché "Remplacé" (sémantique : supplanté par un autre rendez-vous —
    // faux ici, ce rendez-vous a réellement eu lieu) au lieu de "Réalisé". 'honore' signifie que le
    // test a eu lieu et a été évalué, indépendamment de son résultat — un dossier invalidé peut
    // toujours être reprogrammé ensuite (voir STATUTS_REPLANIFIABLES côté front), ce nouveau
    // rendez-vous restera, lui, "prevu" jusqu'à sa propre évaluation.
    await rendezvousRepository.mettreAJourStatutRendezvous(trx, rendezvousId, { statut: 'honore', motifId: null });

    return { evaluationId, codeActionFinal, dossierId: rendezvous.dossier_id };
  }).then(async ({ evaluationId, codeActionFinal, dossierId }) => {
    // Après le commit : aucun e-mail si la transaction est annulée. Ne lève jamais.
    await envoyerEmailSiTransitionNonRetenu(entite, { codeAction: codeActionFinal, dossierId, utilisateurId: formateurId });
    // Appel SmartOF déclenché APRÈS la transaction (pas dans trx ci-dessus) : c'est un appel
    // réseau vers un tiers, potentiellement lent — le tenir dans la transaction garderait la
    // connexion DB ouverte (et les lignes qu'elle verrouille) pendant toute la durée de cet
    // appel, pour un besoin qui n'a de toute façon pas à être atomique avec l'évaluation elle-même
    // (voir smartOfService.js : un échec SmartOF n'annule jamais l'évaluation déjà enregistrée,
    // il est seulement journalisé). Uniquement pour valider_envoi_formation (CLAUDE.md, étape 9 :
    // "une fois le test validé, appel à l'API SmartOF") — jamais pour valider_pret_embauche
    // (Inspecteur/bureau, décision utilisateur 2026-08-21 : hors périmètre pour l'instant, voir
    // smartOfService.js) ni pour invalider_test.
    if (codeActionFinal === CODE_ACTION_PAR_ORIENTATION.envoi_formation) {
      // Formateur Hôtellerie en tête : l'envoi en formation relève du parcours Hôtellerie.
      const rolesSmartOf = Array.isArray(roleCode) ? [...roleCode].sort((a, b) => (b === ROLES.FORMATEUR) - (a === ROLES.FORMATEUR)) : roleCode;
      await smartOfService.envoyerCandidatEnFormation(entite, { dossierId: rendezvous.dossier_id, roleCode: rolesSmartOf });
    }
    return { evaluationId };
  });
}

// Historique des évaluations déjà soumises. Un candidat peut avoir plusieurs entrées si repassé
// un test pour un poste différent (poste_code distinct par ligne, voir migration 038) :
// volontairement pas dédupliqué par candidat.
//
// Inspecteur (audit 2026-09-17, demande utilisateur, corrige l'écran resté privé par formateur_id
// alors que "Évaluations à venir" est déjà une vue partagée pour ce rôle depuis l'audit 2026-09-10,
// voir listerRendezvousAEvaluer ci-dessous) : même repli formateurId=null + typePoste='bureau' que
// listerRendezvousAEvaluer — un seul groupe d'Inspecteurs par entité, l'historique doit donc
// montrer les évaluations de TOUS les Inspecteurs, pas seulement les siennes, sur le même périmètre
// secteur bureau. Formateur (secteur Hôtel) garde la restriction stricte à ses propres évaluations
// (typePoste=null, comportement inchangé) ; Admin également inchangé (reste filtré à ses propres
// évaluations comme avant cet audit — hors périmètre de la demande, qui ne porte que sur
// Inspecteur/Formateur).
// creneau (audit 2026-09-17, demande utilisateur, filtre "Créneaux souhaités" de
// HistoriqueEvaluations.jsx) : filtre indépendant du rôle, combiné en ET avec formateurId/typePoste
// ci-dessus par listerEvaluationsParFormateur — jamais de confiance dans une valeur non fournie,
// `null` signifie "aucun filtre" (même convention que formateurId/typePoste, voir commentaire
// d'en-tête d'evaluationRepository.js).
// Admin avec `secteur` : tout le secteur, filtrable par évaluateur
// (evaluations.formateur_id) — voir filtresEvaluationsParRole.
async function listerHistorique(entite, formateurId, roleCode, creneaux = null, { secteur, formateurIdDemande, jours = null } = {}) {
  const bd = await db.obtenirKnex();
  const filtres = filtresEvaluationsParRole({ roleCode, utilisateurId: formateurId, vue: 'historique', secteur, formateurIdDemande });
  return evaluationRepository.listerEvaluationsParFormateur(bd, entite.id, filtres.formateurId, filtres.typePoste, creneaux, jours);
}

// Valeurs de "Créneaux souhaités" à proposer dans le select du même écran (audit 2026-09-17,
// demande utilisateur) — même résolution formateurId/typePoste par rôle que listerHistorique
// ci-dessus (les options doivent correspondre exactement à ce que la liste peut contenir), creneau
// lui-même toujours null ici : on énumère justement ce filtre, pas question de le poser en même
// temps.
async function listerCreneauxDisponibles(entite, formateurId, roleCode, { secteur, formateurIdDemande } = {}) {
  const bd = await db.obtenirKnex();
  const filtres = filtresEvaluationsParRole({ roleCode, utilisateurId: formateurId, vue: 'historique', secteur, formateurIdDemande });
  return evaluationRepository.listerCreneauxDisponibles(bd, entite.id, filtres.formateurId, filtres.typePoste);
}

// Détail en lecture seule d'une évaluation déjà soumise (voir DetailEvaluation.jsx) — jamais
// modifiable depuis cet écran. Vérifie que l'évaluation appartient bien à CE formateur (ou à un
// admin) avant de renvoyer quoi que ce soit, même garde IDOR que listerQuestionnaire/
// enregistrerEvaluation ci-dessus.
//
// Inspecteur (audit 2026-09-17, suite à l'élargissement de listerHistorique ci-dessous) : exempté
// de la vérif d'appartenance comme Admin, cohérent avec la liste elle-même non filtrée par identité
// pour ce rôle. Mais PAS sans garde secteur, même raisonnement IDOR que verifierAssignationRendezvous
// (Garde secteur, plus haut) : sans elle, un Inspecteur qui devine/connaît un evaluationId Hôtel
// soumis par un Formateur pourrait consulter son détail malgré le filtre bureau déjà posé côté liste
// — ce filtre ne protège que l'écran, jamais un appel direct avec un evaluationId arbitraire.
// Assemble la réponse { evaluation, questions } commune à obtenirDetailEvaluation (formateur/
// inspecteur, sa propre évaluation) et obtenirDetailEvaluationDossier (accueil/coordination/admin,
// n'importe quel dossier de l'entité) ci-dessous — extrait pour ne pas dupliquer la reconstruction
// question/items depuis les lignes plates de evaluation_reponses.
function construireDetailEvaluation(evaluation, lignes) {
  const questionsParCode = new Map();
  for (const ligne of lignes) {
    if (!questionsParCode.has(ligne.question_code)) {
      questionsParCode.set(ligne.question_code, {
        code: ligne.question_code,
        libelle: ligne.question_libelle,
        type_question: ligne.type_question,
        items: [],
        valeur: null,
      });
    }
    const question = questionsParCode.get(ligne.question_code);
    if (ligne.item_code) {
      question.items.push({ code: ligne.item_code, libelle: ligne.item_libelle, valeur: ligne.valeur });
    } else {
      question.valeur = ligne.valeur;
    }
  }

  return {
    evaluation: {
      id: evaluation.id,
      resultatGlobal: evaluation.resultat_global,
      orientation: evaluation.orientation,
      // Agrégé côté requête (evaluationRepository.trouverEvaluationParId/ParDossier,
      // evaluations_postes, migration 040) — tableau vide si évaluation générique (aucun poste dédié).
      postesCodes: evaluation.postes_codes ?? [],
      commentaire: evaluation.commentaire,
      dateEvaluation: evaluation.date_evaluation,
      dossierId: evaluation.dossier_id,
      candidatPrenom: evaluation.candidat_prenom,
      candidatNom: evaluation.candidat_nom,
    },
    questions: [...questionsParCode.values()],
  };
}

async function obtenirDetailEvaluation(entite, { evaluationId, formateurId, roleCode }) {
  const bd = await db.obtenirKnex();
  const evaluation = await evaluationRepository.trouverEvaluationParId(bd, entite.id, evaluationId);
  if (!evaluation) {
    throw new Error(`Évaluation "${evaluationId}" introuvable pour l'entité « ${entite.code} ».`);
  }
  const estProprietaire = evaluation.formateur_id === formateurId;
  const roles = listeDeRoles(roleCode);
  if (!estProprietaire && !roles.includes(ROLES.ADMIN) && !roles.includes(ROLES.INSPECTEUR)) {
    throw new Error("Cette évaluation n'appartient pas à ce formateur.");
  }
  if (!estProprietaire && !roles.includes(ROLES.ADMIN) && roles.includes(ROLES.INSPECTEUR)) {
    const { typePoste } = await evaluationRepository.trouverPostesDossier(bd, evaluation.dossier_id);
    if (typePoste === 'hotel') {
      throw new Error('Cette évaluation concerne le secteur Hôtel, réservé aux Formateurs Hôtellerie.');
    }
  }

  const lignes = await evaluationRepository.listerReponsesEvaluation(bd, evaluationId);
  return construireDetailEvaluation(evaluation, lignes);
}

// Consultation par dossier (pas par evaluationId) pour Accueil/Coordination et Admin, depuis la
// fiche dossier (Validation.jsx, demande utilisateur 2026-09-10 : "rendre visible les critères de
// validation de test ... seulement quand un test a été effectué") — aucune vérification
// d'appartenance à un formateur ici, contrairement à obtenirDetailEvaluation ci-dessus : ces deux
// rôles consultent n'importe quel dossier de leur entité, pas seulement leurs propres évaluations
// soumises (voir consultationDossiers, dossiers.routes.js). `null` (pas une erreur) si
// aucun test n'a encore été évalué pour ce dossier — c'est un état normal et fréquent (la plupart
// des dossiers n'ont pas encore de test réalisé), pas une exception à traiter comme un échec côté
// front (voir dossiers.routes.js, GET /:dossierId/evaluation).
async function obtenirDetailEvaluationDossier(entite, dossierId) {
  const bd = await db.obtenirKnex();
  const evaluation = await evaluationRepository.trouverEvaluationParDossier(bd, entite.id, dossierId);
  if (!evaluation) return null;

  const lignes = await evaluationRepository.listerReponsesEvaluation(bd, evaluation.id);
  return construireDetailEvaluation(evaluation, lignes);
}

module.exports = {
  ErreurParcoursEvaluation,
  TYPE_POSTE_PAR_SECTEUR,
  resoudreParcoursEvaluation,
  filtresEvaluationsParRole,
  marquerPresenceConfirmee,
  listerQuestionnaire,
  listerRendezvousAEvaluer,
  enregistrerEvaluation,
  listerHistorique,
  listerCreneauxDisponibles,
  obtenirDetailEvaluation,
  obtenirDetailEvaluationDossier,
};
