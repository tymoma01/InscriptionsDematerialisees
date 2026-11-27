// Accès données pour l'évaluation du test — uniquement des requêtes, aucune règle métier ici
// (orchestrée par evaluationEngine.js), même découpage que dossierRepository.js.

// Vocabulaire des créneaux par typePoste — dupliqué depuis dossierService.js (CRENEAUX_HOTEL/
// CRENEAUX_BUREAU, non exportées ; même choix de duplication que POSTE_HOTEL_LIBELLES/
// POSTE_BUREAU_LIBELLES côté front, HistoriqueEvaluations.jsx). Utilisé par
// construireCreneauxDisponibles ci-dessous. ORDRE CHRONOLOGIQUE volontaire (pas alphabétique —
// '18h-21h' triait avant '6h-9h' en comparaison de chaînes, bug signalé audit 2026-09-18).
const CRENEAUX_PAR_TYPE_POSTE = {
  bureau: ['6h-9h', '9h-18h', '18h-21h'],
  hotel: ['matin', 'midi', 'soir'],
};

// Questionnaire pour un poste donné (voir migration 037, scripts/seedQuestionnairesEvaluation.js)
// — repli sur le questionnaire générique (poste_code NULL) si aucun questionnaire dédié n'existe
// pour ce poste (poste bureau, ou poste hôtel pas encore configuré, voir Modularité, CLAUDE.md :
// permet d'ajouter des postes plus tard sans faire échouer une évaluation).
async function trouverQuestionnairePourPoste(bd, entiteId, posteCode) {
  const dedie = posteCode
    ? await bd('questionnaires_evaluation').where({ entite_id: entiteId, poste_code: posteCode }).first()
    : null;
  if (dedie) return dedie;
  return bd('questionnaires_evaluation').where({ entite_id: entiteId, poste_code: null }).first();
}

// Questions du questionnaire avec leurs items (grille_qcu/choix_multiple uniquement — un
// texte_libre n'a pas d'item, voir migration 037), dans l'ordre de la grille.
async function listerQuestionsAvecItems(bd, questionnaireId) {
  const questions = await bd('questions_evaluation')
    .where({ questionnaire_id: questionnaireId })
    .orderBy('ordre', 'asc');
  const items = await bd('question_items_evaluation')
    .whereIn(
      'question_id',
      questions.map((question) => question.id),
    )
    .orderBy('ordre', 'asc');
  const itemsParQuestion = new Map();
  for (const item of items) {
    if (!itemsParQuestion.has(item.question_id)) itemsParQuestion.set(item.question_id, []);
    itemsParQuestion.get(item.question_id).push(item);
  }
  return questions.map((question) => ({ ...question, items: itemsParQuestion.get(question.id) ?? [] }));
}

// Rendez-vous de type 'test', assignés au formateur, pas encore confirmés/absent/annulés côté
// candidat ('prevu'/'confirme' uniquement) et n'ayant pas déjà d'évaluation enregistrée (voir
// enregistrerEvaluation) — c'est ce NOT EXISTS qui fait disparaître un rendez-vous de la liste
// "à évaluer" une fois l'évaluation soumise, sans avoir besoin d'un statut dédié.
//
// Filtres évaluateur communs aux listes ci-dessous. `formateurId` : id (ses seules lignes), null (aucun
// filtre) ou { id, ouTypePoste } (ses lignes OU tout ce secteur : Formateur Hôtellerie + Tertiaire).
function filtrerFormateurEtSecteur(requete, colonneFormateur, formateurId, typePoste) {
  if (formateurId?.ouTypePoste) {
    requete.where(function sesLignesOuLeSecteur() {
      this.where(colonneFormateur, formateurId.id).orWhereRaw("bloc_disponibilites.donnees ->> 'typePoste' = ?", [formateurId.ouTypePoste]);
    });
  } else if (formateurId !== null) {
    requete.where(colonneFormateur, formateurId);
  }
  if (typePoste !== null) requete.whereRaw("bloc_disponibilites.donnees ->> 'typePoste' = ?", [typePoste]);
}

// formateurId === null : aucun filtre par formateur (voir evaluationEngine.listerRendezvousAEvaluer,
// audit RBAC — Admin voit tous les rendez-vous à évaluer, tous formateurs/inspecteurs confondus,
// cohérent avec le contournement déjà en place côté soumission — enregistrerEvaluation accepte
// déjà un Admin sur un rendez-vous qui ne lui est pas assigné). Formateur/Inspecteur reçoivent
// toujours leur propre id ici (jamais null), cette règle est décidée par l'appelant, pas ici (voir
// commentaire d'en-tête de ce fichier : aucune règle métier dans cette couche).
//
// dossiers.statut_id IN ('test_planifie', 'test_realise') (workflow v5, audit 2026-08-21 — élargi
// depuis la seule égalité 'test_planifie' du workflow v2/v4) : cette liste sert aussi de support à
// "Confirmer que le test a eu lieu" (voir dossier_statut_code exposé ci-dessous,
// ListeEvaluationsAFaire.jsx) — affiché uniquement tant que le dossier reste test_planifie.
// "Évaluer" reste lui affiché dans les DEUX statuts (audit 2026-08-26, corrige la régression où il
// restait masqué tant que "Confirmer" n'avait pas été cliqué séparément) — evaluationEngine.
// enregistrerEvaluation applique lui-même confirmer_test_realise en premier si besoin. Un rendez-vous
// disparaît toujours de cette liste une fois son dossier passé à test_non_realise (voir
// evaluationEngine.enregistrerEvaluation / ListeEvaluationsAFaire.jsx, bouton "Test non réalisé")
// ou à l'une des issues finales (invalide/valide_*) — sans ce filtre, ce même rendez-vous resterait
// affiché comme "à évaluer" alors que la seule action possible dessus a déjà été prise.
//
// Jointure gauche vers dossier_donnees_formulaire (bloc 'disponibilites', JSONB, migration 013)
// pour exposer le(s) poste(s) recherché(s) — nécessaire pour charger le bon questionnaire côté
// front (voir GrilleEvaluation.jsx), même patron que dossierRepository.trouverCoordonneesCandidat.
// LEFT JOIN plutôt qu'un JOIN strict : un dossier sans bloc disponibilites enregistré (ne devrait
// pas arriver en usage normal, mais pas de raison de faire disparaître le rendez-vous pour autant)
// retombe simplement sur `donnees` null, traité comme "aucun poste connu" côté evaluationEngine.
//
// typePoste (audit 2026-09-10, corrige l'écran Inspecteur qui montrait aussi le secteur Hôtel
// depuis que formateurId=null ne filtre plus rien pour ce rôle, voir evaluationEngine.
// listerRendezvousAEvaluer) : filtre optionnel sur bloc_disponibilites.donnees->>'typePoste', même
// whereRaw que statistiquesRepository.filtrerPosteDossier (l'opérateur ->> doit être du SQL, pas un
// nom de colonne littéral — voir son commentaire, bug 2026-08-10). null = aucun filtre (Formateur/
// Admin, comportement inchangé) — seul l'appelant (evaluationEngine) décide qui reçoit quoi, aucune
// règle métier ici (voir commentaire d'en-tête de ce fichier).
function listerRendezvousAEvaluer(bd, entiteId, formateurId, typePoste = null) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .join('statuts', 'statuts.id', 'dossiers.statut_id')
    // Jointure vers l'utilisateur assigné (formateur/inspecteur), même patron que
    // rendezvousRepository.listerRendezvousTest — nécessaire pour exposer formateur_nom/
    // formateur_prenom (audit 2026-09-10, colonne "Assigné à" de ListeEvaluationsAFaire.jsx, ajoutée
    // pour que l'Inspecteur sache qui est prévu sur chaque créneau une fois la liste dé-filtrée par
    // identité — voir evaluationEngine.listerRendezvousAEvaluer). leftJoin (pas join strict) : ne
    // doit jamais faire disparaître un rendez-vous de la liste si formateur_id était un jour null.
    .leftJoin('utilisateurs', 'utilisateurs.id', 'rendezvous.formateur_id')
    .leftJoin('dossier_donnees_formulaire as bloc_disponibilites', function () {
      this.on('bloc_disponibilites.dossier_id', '=', 'dossiers.id').andOn(
        'bloc_disponibilites.bloc_code',
        '=',
        bd.raw('?', ['disponibilites']),
      );
    })
    .where({
      'dossiers.entite_id': entiteId,
      'rendezvous.type_rdv': 'test',
    })
    .modify((requete) => {
      filtrerFormateurEtSecteur(requete, 'rendezvous.formateur_id', formateurId, typePoste);
    })
    .whereIn('statuts.code', ['test_planifie', 'test_realise'])
    .whereIn('rendezvous.statut', ['prevu', 'confirme'])
    .whereNotExists(function () {
      this.select(1).from('evaluations').whereRaw('evaluations.rendezvous_id = rendezvous.id');
    })
    .select(
      'rendezvous.id',
      'rendezvous.dossier_id',
      'rendezvous.date_heure',
      // Toujours 'prevu' ou 'confirme' ici (voir whereIn ci-dessus) — exposé quand même pour
      // l'affichage/la recherche côté front (ListeEvaluationsAFaire.jsx, badge de statut + champ
      // "Rechercher", audit 2026-08-20), même patron que rendezvousRepository.listerRendezvousTest
      // (Suivi des tests).
      'rendezvous.statut',
      // 'test_planifie' ou 'test_realise' (voir whereIn ci-dessus) — pilote côté front lequel des
      // deux boutons afficher par ligne ("Confirmer que le test a eu lieu" vs "Évaluer", voir
      // ListeEvaluationsAFaire.jsx, workflow v5 audit 2026-08-21).
      'statuts.code as dossier_statut_code',
      // Postes RETENUS pour CE rendez-vous précis (migration 039), distincts de
      // donnees_disponibilites (postes DÉCLARÉS à l'inscription) ci-dessous — sert à
      // GrilleEvaluation.jsx à pré-cocher les cases de postesCandidats déjà retenues au moment de
      // la planification (ModalePlanificationTest.jsx), même source de donnée que les emails de
      // convocation (voir invitationTestService.js).
      'rendezvous.postes_selectionnes',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
      'utilisateurs.prenom as formateur_prenom',
      'utilisateurs.nom as formateur_nom',
      'bloc_disponibilites.donnees as donnees_disponibilites',
    )
    .orderBy('rendezvous.date_heure', 'asc');
}

function trouverEvaluationParRendezvous(bd, rendezvousId) {
  return bd('evaluations').where({ rendezvous_id: rendezvousId }).first();
}

// Sous-requête corrélée renvoyant le(s) poste(s) évalués (evaluations_postes, migration 040) sous
// forme de tableau Postgres, plutôt qu'un JOIN + GROUP BY : évite de devoir regrouper toutes les
// autres colonnes sélectionnées (candidat, statut...) juste pour cette agrégation. NULL (aucune
// ligne) si évaluation générique — même sémantique que l'ancienne colonne evaluations.poste_code
// NULL, voir migration 040.
const SOUS_REQUETE_POSTES_CODES = `(
  select array_agg(ep.poste_code order by ep.poste_code)
  from evaluations_postes ep
  where ep.evaluation_id = evaluations.id
) as postes_codes`;

// Historique des évaluations déjà soumises — entiteId filtré via la jointure dossiers, même
// patron que listerRendezvousAEvaluer ci-dessus. formateurId/typePoste : même contrat que
// listerRendezvousAEvaluer (null = aucun filtre), voir evaluationEngine.listerHistorique pour qui
// reçoit quoi selon le rôle — aucune règle métier ici (voir commentaire d'en-tête de ce fichier).
// Formateur (secteur Hôtel) : formateur_id toujours renseigné, comportement inchangé. Inspecteur
// (audit 2026-09-17, demande utilisateur — même calendrier/périmètre partagé que "Évaluations à
// venir") : formateurId=null, typePoste='bureau' à la place, même jointure vers
// dossier_donnees_formulaire que listerRendezvousAEvaluer pour ce filtre.
//
// leftJoin utilisateurs : expose formateur_prenom/formateur_nom pour la colonne
// "Inspecteur" de HistoriqueEvaluations.jsx (affichée seulement côté Inspecteur, voir
// `afficherInspecteur` dans ce composant — n'a de sens qu'une fois la liste dé-filtrée par identité
// pour ce rôle, ci-dessus), même patron que listerRendezvousAEvaluer/"Assigné à". Toujours
// sélectionné, même pour le Formateur (jamais consommé côté front dans ce cas) — plus simple que de
// conditionner la requête elle-même, aucune règle métier à faire vivre ici (voir commentaire
// d'en-tête de ce fichier). leftJoin (pas join strict) : ne doit jamais faire disparaître une
// évaluation de l'historique si formateur_id était un jour null.
// creneau (audit 2026-09-17, demande utilisateur : filtre "Créneaux souhaités" de
// HistoriqueEvaluations.jsx) : donnees->'creneaux' est un TABLEAU JSONB (candidat pouvant cocher
// plusieurs créneaux au formulaire, voir BlocDisponibilites.jsx) — containment `@>` plutôt
// qu'égalité `->>`, même opérateur que statistiquesRepository.filtrerPosteDossier (donnees->
// 'posteBureau'/'posteHotel'). `->`/`->>` doit rester du SQL (whereRaw), jamais un nom de colonne
// littéral (bug 2026-08-10, voir statistiquesRepository.js) — même précaution ici.
//
// creneaux/jours (tableaux ou null) : à l'intérieur d'un groupe, une évaluation correspond si le
// dossier a AU MOINS UN des choix demandés (opérateur jsonb `?|`, `\\?` = point d'interrogation
// littéral pour knex) ; les deux groupes, le formateur et le typePoste se cumulent (ET). `jours` =
// donnees -> 'joursDisponibles' (jours déclarés par le candidat à l'inscription).
function listerEvaluationsParFormateur(bd, entiteId, formateurId, typePoste = null, creneaux = null, jours = null) {
  return bd('evaluations')
    .join('dossiers', 'dossiers.id', 'evaluations.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .leftJoin('utilisateurs', 'utilisateurs.id', 'evaluations.formateur_id')
    .leftJoin('dossier_donnees_formulaire as bloc_disponibilites', function () {
      this.on('bloc_disponibilites.dossier_id', '=', 'dossiers.id').andOn(
        'bloc_disponibilites.bloc_code',
        '=',
        bd.raw('?', ['disponibilites']),
      );
    })
    .where({ 'dossiers.entite_id': entiteId })
    .modify((requete) => {
      filtrerFormateurEtSecteur(requete, 'evaluations.formateur_id', formateurId, typePoste);
      if (creneaux?.length) requete.whereRaw("bloc_disponibilites.donnees -> 'creneaux' \\?| ?::text[]", [creneaux]);
      if (jours?.length) requete.whereRaw("bloc_disponibilites.donnees -> 'joursDisponibles' \\?| ?::text[]", [jours]);
    })
    .select(
      'evaluations.id',
      'evaluations.dossier_id',
      'evaluations.resultat_global',
      'evaluations.orientation',
      'evaluations.date_evaluation',
      'utilisateurs.prenom as formateur_prenom',
      'utilisateurs.nom as formateur_nom',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
      bd.raw(SOUS_REQUETE_POSTES_CODES),
      // creneaux (audit 2026-09-18, demande utilisateur : colonne "Créneau" de
      // HistoriqueEvaluations.jsx) : bloc_disponibilites déjà joint ci-dessus (jusqu'ici utilisé
      // seulement au WHERE, jamais exposé dans la réponse) — même donnée que le filtre "Créneaux
      // souhaités", pas de nouvelle jointure ni de nouvel endpoint.
      bd.raw("bloc_disponibilites.donnees -> 'creneaux' as creneaux"),
    )
    .orderBy('evaluations.date_evaluation', 'desc');
}

// Réduit les lignes brutes (une par dossier, `creneaux` = donnees -> 'creneaux', déjà un tableau JS
// grâce au driver pg pour une colonne JSONB) aux valeurs distinctes réellement observées,
// RESTREINTES au vocabulaire attendu pour ce typePoste (audit 2026-09-18, correctif : le select
// "Créneaux souhaités" de l'Inspecteur affichait matin/midi, vocabulaire hôtel, alors que ce rôle
// reste cantonné au secteur bureau) — "distinct trouvé en base" ne suffisait pas seul : rien en
// base n'empêche un dossier bureau incohérent de contenir un code hôtel dans son `creneaux` (seule
// la validation Zod à l'écriture l'interdit, voir dossierService.js, pas une contrainte SQL ; ex.
// une ligne créée avant l'introduction du vocabulaire bureau). Parcourt le VOCABULAIRE (déjà dans
// l'ordre chronologique ci-dessus), jamais les valeurs observées elles-mêmes : un tri alphabétique
// de chaînes aurait mis '18h-21h' avant '6h-9h' (second bug signalé dans le même audit), l'ordre du
// vocabulaire l'évite sans tri séparé à écrire. typePoste=null (Formateur/Admin — aucun appelant
// actuel, voir evaluationEngine.listerCreneauxDisponibles, mais le filtre reste requis même en
// interne, voir listerEvaluationsParFormateur ci-dessus) : vocabulaire complet bureau + hôtel,
// aucune restriction. Extraite de listerCreneauxDisponibles ci-dessous pour rester testable sans
// base réelle (voir evaluationRepository.test.js) — cette fonction ne fait aucun accès DB.
function construireCreneauxDisponibles(lignes, typePoste = null) {
  const creneauxDistincts = new Set();
  for (const { creneaux } of lignes) {
    for (const creneau of creneaux ?? []) creneauxDistincts.add(creneau);
  }
  const vocabulaire =
    typePoste !== null
      ? (CRENEAUX_PAR_TYPE_POSTE[typePoste] ?? [])
      : [...CRENEAUX_PAR_TYPE_POSTE.bureau, ...CRENEAUX_PAR_TYPE_POSTE.hotel];
  return vocabulaire.filter((creneau) => creneauxDistincts.has(creneau));
}

// Valeurs de "Créneaux souhaités" réellement présentes dans l'historique visible par l'appelant
// (audit 2026-09-17, demande utilisateur : alimente le select de HistoriqueEvaluations.jsx —
// jamais une liste figée type CRENEAUX_BUREAU/CRENEAUX_HOTEL de BlocDisponibilites.schema.js, qui
// mélangerait en plus les deux vocabulaires hôtel/bureau alors que cet écran reste scopé secteur
// par rôle, voir listerEvaluationsParFormateur ci-dessus). Même périmètre entité/formateurId/
// typePoste que listerEvaluationsParFormateur (creneau lui-même exclu : c'est justement ce qu'on
// énumère). Agrégation/filtrage vocabulaire en JS (construireCreneauxDisponibles ci-dessus) plutôt
// qu'un jsonb_array_elements_text en SQL (élément par élément d'un tableau JSONB) : périmètre déjà
// restreint par role/secteur, pas besoin de la complexité d'un LATERAL pour quelques dizaines de
// lignes.
async function listerCreneauxDisponibles(bd, entiteId, formateurId, typePoste = null) {
  const lignes = await bd('evaluations')
    .join('dossiers', 'dossiers.id', 'evaluations.dossier_id')
    .leftJoin('dossier_donnees_formulaire as bloc_disponibilites', function () {
      this.on('bloc_disponibilites.dossier_id', '=', 'dossiers.id').andOn(
        'bloc_disponibilites.bloc_code',
        '=',
        bd.raw('?', ['disponibilites']),
      );
    })
    .where({ 'dossiers.entite_id': entiteId })
    .modify((requete) => {
      filtrerFormateurEtSecteur(requete, 'evaluations.formateur_id', formateurId, typePoste);
    })
    .select(bd.raw("bloc_disponibilites.donnees -> 'creneaux' as creneaux"));

  return construireCreneauxDisponibles(lignes, typePoste);
}

// Une évaluation donnée, scopée par entité (jointure dossiers) — utilisé pour vérifier l'accès
// avant de renvoyer le détail des réponses (voir evaluationEngine.obtenirDetailEvaluation), même
// garde IDOR que trouverDossierParId/trouverRendezvousParId ailleurs dans le projet.
function trouverEvaluationParId(bd, entiteId, evaluationId) {
  return bd('evaluations')
    .join('dossiers', 'dossiers.id', 'evaluations.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .where({ 'evaluations.id': evaluationId, 'dossiers.entite_id': entiteId })
    .select(
      'evaluations.*',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
      bd.raw(SOUS_REQUETE_POSTES_CODES),
    )
    .first();
}

// Évaluation la plus RÉCENTE d'un dossier (jamais par rendezvous_id ici, contrairement à
// trouverEvaluationParRendezvous ci-dessus) — un dossier peut avoir eu plusieurs rendez-vous de
// test au fil du temps (replanification après invalidation/absence, voir STATUTS_REPLANIFIABLES,
// Validation.jsx) et donc potentiellement plusieurs évaluations ; seule la dernière soumise a un
// sens pour la consultation back-office (demande utilisateur 2026-09-10 : rendre les critères de
// test visibles depuis la fiche dossier, une fois le test effectué). Même colonnes que
// trouverEvaluationParId (postes_codes agrégé inclus) pour rester compatible avec
// evaluationEngine.construireDetailEvaluation, qui construit le même objet de sortie pour les deux.
function trouverEvaluationParDossier(bd, entiteId, dossierId) {
  return bd('evaluations')
    .join('dossiers', 'dossiers.id', 'evaluations.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .where({ 'evaluations.dossier_id': dossierId, 'dossiers.entite_id': entiteId })
    .select('evaluations.*', 'candidats.prenom as candidat_prenom', 'candidats.nom as candidat_nom', bd.raw(SOUS_REQUETE_POSTES_CODES))
    .orderBy('evaluations.date_evaluation', 'desc')
    .first();
}

// Détail des réponses d'une évaluation déjà soumise, dans l'ordre du questionnaire — lecture
// seule (voir DetailEvaluation.jsx), jamais utilisé pour reconstruire une grille modifiable.
// leftJoin sur question_items_evaluation : nullable pour une question 'texte_libre' (une seule
// réponse par question, pas par item, voir migration 037).
function listerReponsesEvaluation(bd, evaluationId) {
  return bd('evaluation_reponses')
    .join('questions_evaluation', 'questions_evaluation.id', 'evaluation_reponses.question_id')
    .leftJoin('question_items_evaluation', 'question_items_evaluation.id', 'evaluation_reponses.question_item_id')
    .where('evaluation_reponses.evaluation_id', evaluationId)
    .select(
      'questions_evaluation.code as question_code',
      'questions_evaluation.libelle as question_libelle',
      'questions_evaluation.type_question',
      'questions_evaluation.ordre as question_ordre',
      'question_items_evaluation.code as item_code',
      'question_items_evaluation.libelle as item_libelle',
      'question_items_evaluation.ordre as item_ordre',
      'evaluation_reponses.valeur',
    )
    .orderBy(['questions_evaluation.ordre', 'question_items_evaluation.ordre']);
}

// Postes déclarés au bloc 'disponibilites' du formulaire d'inscription (JSONB, voir
// dossier_donnees_formulaire, migration 013) — sert à valider côté serveur qu'un posteCode reçu
// du front correspond bien à un poste réellement déclaré pour ce dossier, jamais de confiance
// dans ce qu'un client déclare (voir evaluationEngine.enregistrerEvaluation/listerQuestionnaire).
// typePoste (audit 2026-09-10, garde secteur verifierAssignationRendezvous) : ajouté au même
// endroit plutôt qu'une requête dédiée, cette ligne est déjà chargée pour posteBureau/posteHotel
// — même vocabulaire 'bureau'/'hotel' que listerRendezvousAEvaluer/statistiquesRepository.
async function trouverPostesDossier(bd, dossierId) {
  const ligne = await bd('dossier_donnees_formulaire')
    .where({ dossier_id: dossierId, bloc_code: 'disponibilites' })
    .first();
  const donnees = ligne?.donnees ?? {};
  return {
    typePoste: donnees.typePoste ?? null,
    posteBureau: donnees.posteBureau ?? [],
    posteHotel: donnees.posteHotel ?? [],
  };
}

async function enregistrerEvaluation(bd, { dossierId, rendezvousId, formateurId, resultatGlobal, orientation, commentaire }) {
  // Le(s) poste(s) effectivement évalués vivent désormais dans evaluations_postes (migration 040,
  // un bloc pouvant en empiler plusieurs sous un même verdict) — plus de colonne poste_code
  // renseignée ici, voir enregistrerPostesEvaluation ci-dessous.
  const [evaluation] = await bd('evaluations')
    .insert({
      dossier_id: dossierId,
      rendezvous_id: rendezvousId,
      formateur_id: formateurId,
      resultat_global: resultatGlobal,
      orientation: orientation ?? null,
      commentaire,
    })
    .returning('id');
  return evaluation.id;
}

// Un poste évalué = une ligne (evaluations_postes, migration 040) — posteCodes ne contient que
// les postes réellement résolus par bloc (toujours résolus/validés côté serveur,
// evaluationEngine.resoudrePosteCode, jamais la valeur brute envoyée par le client) ; un bloc
// générique (posteCode null) n'a pas de ligne ici, même sémantique que l'ancienne colonne
// evaluations.poste_code NULL.
function enregistrerPostesEvaluation(bd, evaluationId, posteCodes) {
  if (posteCodes.length === 0) return Promise.resolve();
  return bd('evaluations_postes').insert(
    posteCodes.map((posteCode) => ({ evaluation_id: evaluationId, poste_code: posteCode })),
  );
}

// reponses : [{ questionId, questionItemId, valeur }] — un insert groupé plutôt qu'une par
// réponse, le questionnaire entier est validé avant d'écrire quoi que ce soit (voir
// evaluationEngine.enregistrerEvaluation). questionItemId absent (undefined) pour une question
// texte_libre, convertie ici en null (colonne nullable, voir migration 037).
function enregistrerReponses(bd, evaluationId, reponses) {
  return bd('evaluation_reponses').insert(
    reponses.map(({ questionId, questionItemId, valeur }) => ({
      evaluation_id: evaluationId,
      question_id: questionId,
      question_item_id: questionItemId ?? null,
      valeur,
    })),
  );
}

module.exports = {
  trouverQuestionnairePourPoste,
  listerQuestionsAvecItems,
  listerRendezvousAEvaluer,
  trouverEvaluationParRendezvous,
  trouverEvaluationParDossier,
  trouverPostesDossier,
  enregistrerEvaluation,
  enregistrerPostesEvaluation,
  enregistrerReponses,
  listerEvaluationsParFormateur,
  listerCreneauxDisponibles,
  construireCreneauxDisponibles,
  trouverEvaluationParId,
  listerReponsesEvaluation,
};
