// Accès données pour les rendez-vous — uniquement des requêtes, aucune règle métier ici
// (orchestrée par rappelService.js / rendezvousService.js), même découpage que dossierRepository.js.

// Rendez-vous à venir dans la fenêtre [maintenant, maintenant + fenetreHeures], pas encore
// confirmés/annulés ('prevu' uniquement, voir rendezvous.statut : 'prevu'|'confirme'|'absent'|
// 'annule'), et n'ayant pas déjà reçu de rappel — le NOT EXISTS sur `relances.rendezvous_id`
// (migration 029) est ce qui empêche un double envoi d'un run à l'autre du job de rappel (CLAUDE.md,
// besoin Accueil/Coordination "ne pas relancer en double", ici appliqué au rappel automatique).
const { colonneRoleEvaluateur } = require('../auth/utilisateurRepository');

function listerRendezvousARappeler(bd, entiteId, { fenetreHeures }) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .where('dossiers.entite_id', entiteId)
    .andWhere('rendezvous.statut', 'prevu')
    .andWhereRaw("rendezvous.date_heure BETWEEN now() AND now() + make_interval(hours => ?)", [fenetreHeures])
    .whereNotExists(function () {
      this.select(1).from('relances').whereRaw('relances.rendezvous_id = rendezvous.id');
    })
    .select(
      'rendezvous.id',
      'rendezvous.dossier_id',
      'rendezvous.type_rdv',
      'rendezvous.date_heure',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
    );
}

// Rendez-vous de test dont la FIN du créneau (date_heure + dureeCreneauMinutes — rendezvous ne
// porte qu'un instant de départ, voir generateurIcs.js DUREE_TEST_MINUTES, seule source de vérité
// pour cette durée) remonte à plus de delaiGraceHeures, toujours 'prevu' OU 'confirme' (jamais
// marqué absent/annulé par un agent — GestionRendezvous.jsx, ni replanifié — 'remplace'), sur un
// dossier toujours 'test_planifie' — candidats à la bascule automatique "Test non réalisé" (voir
// basculeTestNonRealiseService.js, tâche planifiée CLAUDE.md). Le filtre sur statuts.code évite
// d'inclure un dossier déjà sorti du parcours test (évalué, replanifié entre-temps...) ; la
// re-vérification finale du statut du RENDEZ-VOUS lui-même (au moment précis de la bascule, pas
// ici) reste portée par trouverRendezvousPourBasculeVerrouillee ci-dessous, contre une action
// manuelle concurrente survenue entre cette lecture et l'écriture.
//
// Délai de grâce de dureeCreneauMinutes/delaiGraceHeures :
// avant ce correctif, la bascule intervenait dès le prochain passage du cron une fois
// `date_heure` seule dépassée — trop tôt (un créneau 09h00-09h30 basculait potentiellement dès
// 09h01). dureeCreneauMinutes/delaiGraceHeures ne sont volontairement PAS des constantes figées
// ici (aucune règle métier dans cette couche, voir l'en-tête du fichier) : fournis par l'appelant
// (basculeTestNonRealiseService.js), seule source de vérité pour ces deux valeurs.
//
// whereIn('statut', ['prevu', 'confirme']) — CORRECTIF (audit 2026-09-13, dossier #114) :
// l'ancienne clause `'rendezvous.statut': 'prevu'` excluait TOUT rendez-vous 'confirme', quelle
// que soit la valeur de date_presence_confirmee, contredisant le paragraphe ci-dessous (déjà en
// place avant ce correctif) qui affirmait que 'confirme' seul ne devait PAS suffire à exclure —
// en pratique, un candidat qui confirme sa présence à l'avance (rendezvous.statut='confirme') puis
// ne se présente jamais, et qu'aucun formateur/inspecteur ne constate absent via un bouton dédié,
// restait bloqué indéfiniment en "Test planifié", jamais basculé. 'remplace'/'absent'/'annule'
// restent exclus (whereIn explicite plutôt qu'un whereNot, pour lister positivement les deux seuls
// statuts encore "vivants" avant tout verdict).
//
// whereNull sur date_presence_confirmee (migration 060, bouton "Présent(e)" — voir
// evaluationEngine.marquerPresenceConfirmee) : un formateur/inspecteur ayant constaté la présence
// du candidat exclut définitivement ce rendez-vous de la bascule automatique, même une fois le
// délai de grâce dépassé — c'est bien CETTE colonne, pas rendezvous.statut, qui porte le sens
// "présence réellement constatée par un humain" (voir STATUTS_AUTORISES, rendezvousService.js) :
// 'confirme' seul (présence annoncée à l'avance PAR LE CANDIDAT, jamais vérifiée sur place) ne
// suffit pas à exclure, d'où le whereIn ci-dessus plutôt qu'un filtre sur le seul statut.
function listerRendezvousTestNonRealisesAutomatiquement(bd, entiteId, { dureeCreneauMinutes, delaiGraceHeures }) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('statuts', 'statuts.id', 'dossiers.statut_id')
    .where({
      'dossiers.entite_id': entiteId,
      'rendezvous.type_rdv': 'test',
      'statuts.code': 'test_planifie',
    })
    .whereIn('rendezvous.statut', ['prevu', 'confirme'])
    .whereNull('rendezvous.date_presence_confirmee')
    .andWhereRaw('rendezvous.date_heure + make_interval(mins => ?) < now() - make_interval(hours => ?)', [
      dureeCreneauMinutes,
      delaiGraceHeures,
    ])
    .select('rendezvous.id', 'rendezvous.dossier_id', 'rendezvous.date_heure');
}

// Filet de sécurité "présence confirmée jamais évaluée" (audit 2026-09-21, angle mort constaté
// sur les dossiers #20/#21/#23 — voir basculeTestNonRealiseService.
// executerBasculePresenceConfirmeeSansEvaluation) : symétrique de
// listerRendezvousTestNonRealisesAutomatiquement ci-dessus, mais pour l'AUTRE moitié des rendez-
// vous exclus de cette première liste par son `whereNull('date_presence_confirmee')` — ici au
// contraire whereNotNull, précisément les rendez-vous qu'un formateur/inspecteur a constatés
// présents (bouton "Présent(e)", evaluationEngine.marquerPresenceConfirmee) sans jamais avoir
// ensuite soumis d'évaluation. `rendezvous.statut` encore 'prevu'/'confirme' (jamais 'honore') est
// la seule condition nécessaire pour détecter "aucune évaluation enregistrée" : voir le commentaire
// de CATEGORIES_STATUT_HISTORIQUE dans rendezvousService.js — 'honore' n'est posé QUE par
// evaluationEngine.enregistrerEvaluation, jamais par aucun autre chemin.
//
// Le délai se compte depuis date_presence_confirmee (constat de présence), PAS depuis date_heure
// comme ci-dessus : le créneau a par définition déjà eu lieu (présence constatée), c'est
// l'absence d'ÉVALUATION qui doit être détectée ici, sur son propre délai — voir
// DELAI_GRACE_PRESENCE_SANS_EVALUATION_HEURES pour la justification de sa durée (72h, distincte
// des 24h de grâce ci-dessus).
function listerRendezvousPresenceConfirmeeSansEvaluation(bd, entiteId, { delaiHeures }) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('statuts', 'statuts.id', 'dossiers.statut_id')
    .where({
      'dossiers.entite_id': entiteId,
      'rendezvous.type_rdv': 'test',
      'statuts.code': 'test_planifie',
    })
    .whereIn('rendezvous.statut', ['prevu', 'confirme'])
    .whereNotNull('rendezvous.date_presence_confirmee')
    .andWhereRaw('rendezvous.date_presence_confirmee < now() - make_interval(hours => ?)', [delaiHeures])
    .select('rendezvous.id', 'rendezvous.dossier_id', 'rendezvous.date_presence_confirmee');
}

// Filet de sécurité générique "rattrapage annulation test" (audit 2026-09-21, voir
// rattrapageAnnulationTestService.js) : tout dossier ENCORE test_planifie dont le DERNIER
// rendez-vous type='test' (le plus récent, id le plus élevé — jamais le plus ancien) est
// statut='annule' — quelle que soit la cause de cette annulation (PATCH manuel, sync Outlook, ou
// tout futur chemin non identifié), ce module de données ne le sait pas et n'a pas à le savoir.
//
// Correctif du 2026-09-23 (audit dossiers #46/#48/#49/#28/#63/#71/#65/#69/#68, angle mort constaté
// en amont sur le motif neutralise_par_forcage) : la version précédente prenait le PLUS ANCIEN
// rendez-vous 'annule' du dossier (`GROUP BY d.id` + `min(r.id)`), sans jamais vérifier qu'un
// rendez-vous plus récent (replanification légitime) n'avait pas entre-temps remplacé cette
// annulation — un dossier réellement replanifié (nouveau rendez-vous 'prevu'/'confirme', voire
// 'remplace'/'annule' plus récent que le premier) se faisait alors reclôturer à tort en
// test_non_realise. `JOIN LATERAL` (plutôt que `GROUP BY`/`min`) : pour CHAQUE dossier, ne retient
// que son dernier rendez-vous 'test' (peu importe son statut), et ne matche que si CELUI-LÀ
// précisément est 'annule' — un rendez-vous 'annule' plus ancien qu'un rendez-vous plus récent
// (quel que soit le statut de ce dernier) ne fait donc plus jamais matcher le dossier. Même garde
// en défense côté rendezvousService.resoudreTransitionAnnulationTest (appelé juste après avec
// `rendezvous_id` ci-dessous) : celle-ci protège contre un TROISIÈME rendez-vous créé entre la
// sélection ci-dessus et l'écriture, cette requête-ci protège contre le cas déjà présent avant
// même la sélection.
//
// Correctif complémentaire du 2026-09-23 (contrôle fonctionnel, dossier #129) : "le plus récent par
// id" ne suffit PAS — l'id d'un rendez-vous reflète l'ordre de CRÉATION, pas la date du créneau ni
// sa pertinence. Dossier #129 : rendez-vous 173 ('prevu', créneau du 24/09) a un id INFÉRIEUR aux
// rendez-vous 176/177 ('annule', créneaux plus anciens des 10/09 et 11/09, mais créés APRÈS 173) —
// le LATERAL ci-dessus retenait donc 177 comme "dernier" et aurait déclenché test_non_realise alors
// qu'un test bel et bien actif (173) existe. `AND NOT EXISTS (...)` : condition INDÉPENDANTE de
// l'id, en plus de la condition LATERAL ci-dessus (les deux doivent tenir) — un dossier portant ne
// serait-ce qu'UN rendez-vous 'test' encore 'prevu'/'confirme', quel que soit son id par rapport aux
// autres, ne matche jamais, point final.
//
// Double sécurité du bloc 2 : exclut en plus tout dossier dont le DERNIER
// rendez-vous test 'annule' porte le motif 'neutralise_par_forcage' (workflowEngine.forcerStatut,
// jamais une VRAIE annulation candidat) — ce cas ne devrait déjà plus jamais matcher (forcerStatut
// ne pose jamais 'annule' en arrivant sur 'test_planifie' lui-même dans l'usage normal), mais reste
// une garde peu coûteuse si un Admin force malgré tout un dossier VERS test_planifie avec un
// rendez-vous encore actif à neutraliser au passage : ce rattrapage n'a pas à s'en mêler, l'Admin
// vient justement d'agir consciemment. `LEFT JOIN` (pas `JOIN`) : un rendez-vous sans motif
// (motif_id NULL, ex. une VRAIE annulation via PATCH /rendezvous/:id sans motif_id renseigné avant
// ce chantier) doit continuer à matcher normalement, jamais être exclu par erreur faute de ligne
// `motifs` à joindre.
function listerDossiersAnnulesNonSynchronises(bd, entiteId) {
  return bd('dossiers as d')
    .join('statuts as s', 's.id', 'd.statut_id')
    .joinRaw(
      `JOIN LATERAL (
         SELECT r.id, r.statut, r.motif_id
         FROM rendezvous r
         WHERE r.dossier_id = d.id AND r.type_rdv = 'test'
         ORDER BY r.id DESC
         LIMIT 1
       ) AS dernier_rendezvous_test ON true`,
    )
    .leftJoin('motifs as motif_dernier_rendezvous_test', 'motif_dernier_rendezvous_test.id', 'dernier_rendezvous_test.motif_id')
    .where({ 'd.entite_id': entiteId, 's.code': 'test_planifie', 'dernier_rendezvous_test.statut': 'annule' })
    .andWhere(function () {
      this.whereNot('motif_dernier_rendezvous_test.code', 'neutralise_par_forcage').orWhereNull(
        'motif_dernier_rendezvous_test.code',
      );
    })
    .whereNotExists(function () {
      this.select(1)
        .from('rendezvous as r2')
        .whereRaw('r2.dossier_id = d.id')
        .andWhere('r2.type_rdv', 'test')
        .whereIn('r2.statut', ['prevu', 'confirme']);
    })
    .select('d.id as dossier_id', 'dernier_rendezvous_test.id as rendezvous_id');
}

// Marque la présence constatée du candidat, LE JOUR MÊME, par le formateur/inspecteur (bouton
// "Présent(e)", voir evaluationEngine.marquerPresenceConfirmee pour la vérification d'accès) —
// exclut ce rendez-vous de listerRendezvousTestNonRealisesAutomatiquement ci-dessus (whereNull sur
// cette même colonne), quel que soit le délai de grâce écoulé depuis. COALESCE plutôt qu'un simple
// now() : idempotent, un second clic (ou un rechargement) ne réécrase jamais le premier constat par
// un horodatage plus tardif.
function marquerPresenceConfirmee(bd, rendezvousId) {
  return bd('rendezvous')
    .where({ id: rendezvousId })
    .update({ date_presence_confirmee: bd.raw('COALESCE(date_presence_confirmee, now())') })
    .returning('*')
    .then(([rendezvous]) => rendezvous);
}

// Relecture verrouillée (FOR UPDATE) d'un rendez-vous précis, juste avant la bascule automatique
// (voir basculeTestNonRealiseService.js) — revérifie l'état RÉEL du rendez-vous au moment exact de
// l'écriture, pas seulement au moment de listerRendezvousTestNonRealisesAutomatiquement ci-dessus :
// un agent a pu le confirmer/marquer absent/annulé entre les deux. FOR UPDATE verrouille la ligne
// le temps de la transaction, pour qu'une mise à jour concurrente de rendezvous.statut
// (changerStatutRendezvous) attende que cette transaction se termine plutôt que de risquer une
// bascule sur une valeur déjà obsolète — `trx` obligatoire (jamais `bd` seul), un verrou FOR UPDATE
// n'a de sens que dans une transaction.
function trouverRendezvousPourBasculeVerrouillee(trx, rendezvousId) {
  return trx('rendezvous').where({ id: rendezvousId }).forUpdate().first();
}

// Scopé par entiteId (jointure vers dossiers) : un rendezvousId est un entier séquentiel, donc
// devinable — sans ce filtre, un agent authentifié d'une entité pourrait agir sur le rendez-vous
// d'une autre entité en devinant son id, même faille IDOR déjà corrigée pour les pièces
// justificatives et les relances (voir pieceJustificativeService.js / relanceService.js).
function trouverRendezvousParId(bd, entiteId, rendezvousId) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .where({ 'rendezvous.id': rendezvousId, 'dossiers.entite_id': entiteId })
    .select('rendezvous.*')
    .first();
}

// Garde en défense de rendezvousService.resoudreTransitionAnnulationTest (audit 2026-09-23, même
// correctif que listerDossiersAnnulesNonSynchronises ci-dessus) : vrai si un rendez-vous type='test'
// plus récent (id strictement supérieur, peu importe son statut) existe sur ce dossier — dans ce
// cas, `rendezvousId` n'est plus le rendez-vous pertinent, la transition test_non_realise ne doit
// pas être composée. `id` (SERIAL, jamais réutilisé) comme proxy de récence, même principe que
// listerHistoriqueRendezvousDossiers/GestionRendezvous.jsx.
// `.first()` seul (pas de `.then(Boolean)` enchaîné, voir le commentaire de marquerPresenceConfirmee
// plus haut sur ce même fichier de test) : reste un query builder Knex testable en génération de SQL
// (.toString()) — l'appelant (`if (await ...)`) coerce déjà correctement un row/`undefined` en booléen
// sans avoir besoin de Boolean() explicite ici.
function existeRendezvousTestPlusRecent(bd, dossierId, rendezvousId) {
  return bd('rendezvous')
    .where({ dossier_id: dossierId, type_rdv: 'test' })
    .andWhere('id', '>', rendezvousId)
    .first();
}

// Garde en défense complémentaire (audit 2026-09-23, contrôle fonctionnel dossier #129) :
// existeRendezvousTestPlusRecent ci-dessus compare des id, un proxy de CRÉATION, pas de pertinence —
// dossier #129, rendez-vous 173 ('prevu', créneau du 24/09) a un id INFÉRIEUR à 176/177 ('annule',
// créneaux plus anciens mais créés après 173) : existeRendezvousTestPlusRecent(dossier, 177) renvoie
// FALSE alors qu'un test actif existe bel et bien. Condition INDÉPENDANTE de l'id : vrai dès qu'un
// rendez-vous 'test' 'prevu'/'confirme' existe sur ce dossier, quel que soit son id par rapport à
// `rendezvousId` — les deux gardes s'additionnent (voir resoudreTransitionAnnulationTest), aucune ne
// remplace l'autre.
function existeRendezvousTestActif(bd, dossierId) {
  return bd('rendezvous')
    .where({ dossier_id: dossierId, type_rdv: 'test' })
    .whereIn('statut', ['prevu', 'confirme'])
    .first();
}

// Jointure sur motifs pour exposer le libellé du motif de désistement (pas seulement motif_id) —
// évite au consommateur (écran coordination) une seconde requête par ligne. dossierId est déjà
// vérifié comme appartenant à l'entité par rendezvousService avant d'appeler cette fonction,
// même principe que pieceJustificativeRepository.listerPiecesParDossier.
// note_planification (migration 049) exposée directement, colonne du rendez-vous lui-même — pas
// de jointure nécessaire pour elle.
// planifie_par_* : même mécanisme que cree_par_*/cree_le dans listerHistoriqueRendezvousParDossiers
// ci-dessous (leftJoin journal_audit, rendezvous n'a lui-même aucune colonne auteur, voir migration
// 018) — repris ici plutôt qu'une nouvelle colonne dédiée sur `rendezvous`, pour ne pas dupliquer
// une traçabilité déjà fiable. planifie_par_role_libelle (roles.libelle, déjà en base pour le RBAC,
// voir rbac.js) ajouté en plus de prenom/nom — aucune requête supplémentaire, une seule jointure de
// plus sur une table déjà minuscule (quelques lignes). NULL pour tout rendez-vous sans entrée
// journal_audit correspondante (même cas que cree_par_* : scripts de dev, migrations de données) —
// à GestionRendezvous.jsx de composer l'affichage nom+rôle en conséquence, jamais en devinant.
function listerRendezvousParDossier(bd, dossierId) {
  return bd('rendezvous')
    .leftJoin('motifs', 'motifs.id', 'rendezvous.motif_id')
    .leftJoin('journal_audit as audit_planification', function () {
      this.on('audit_planification.cible_id', '=', 'rendezvous.id')
        .andOn('audit_planification.table_cible', '=', bd.raw('?', ['rendezvous']))
        .andOnIn('audit_planification.action', ['rendezvous_cree', 'rendezvous_cree_avec_transitions']);
    })
    .leftJoin('utilisateurs as agent_planificateur', 'agent_planificateur.id', 'audit_planification.utilisateur_id')
    .leftJoin('roles as role_planificateur', 'role_planificateur.id', 'agent_planificateur.role_id')
    // Formateur/inspecteur ASSIGNÉ à ce rendez-vous (rendezvous.formateur_id) — distinct de
    // agent_planificateur ci-dessus (qui a PLANIFIÉ le rendez-vous, pas forcément la même
    // personne). Sert au libellé "Test avec {Rôle} {Nom}" de GestionRendezvous.jsx (audit
    // 2026-08-27, remplace le titre générique fixe "Test").
    .leftJoin('utilisateurs as formateur_assigne', 'formateur_assigne.id', 'rendezvous.formateur_id')
    .leftJoin('roles as role_formateur_assigne', 'role_formateur_assigne.id', 'formateur_assigne.role_id')
    .where({ 'rendezvous.dossier_id': dossierId })
    .select(
      'rendezvous.id',
      'rendezvous.type_rdv',
      'rendezvous.date_heure',
      'rendezvous.statut',
      'rendezvous.note_planification',
      // formateur_id/lieu_id/postes_selectionnes (audit 2026-08-24, préremplissage de la
      // replanification groupée depuis "Dossiers candidats") — absents jusqu'ici de ce select
      // (aucun consommateur n'en avait besoin), ajoutés en pur ajout de colonnes : aucun appelant
      // existant (GestionRendezvous.jsx, Tests.jsx) ne casse en recevant des clés en plus qu'il
      // n'utilise pas.
      'rendezvous.formateur_id',
      'rendezvous.lieu_id',
      'rendezvous.postes_selectionnes',
      'motifs.code as motif_code',
      'motifs.libelle as motif_libelle',
      'rendezvous.motif_precision',
      'agent_planificateur.prenom as planifie_par_prenom',
      'agent_planificateur.nom as planifie_par_nom',
      'role_planificateur.libelle as planifie_par_role_libelle',
      'formateur_assigne.prenom as formateur_prenom',
      'formateur_assigne.nom as formateur_nom',
      'role_formateur_assigne.libelle as formateur_role_libelle',
      // Date/heure de saisie de la note de planification —
      // même colonne journal_audit.date_action que cree_le dans
      // listerHistoriqueRendezvousParDossiers ci-dessous : l'écriture de note_planification n'a
      // lieu qu'à la création du rendez-vous (jamais modifiée après coup, voir
      // ModalePlanificationTest.jsx), donc la date de CETTE entrée journal_audit est bien celle de
      // la saisie de la note, pas seulement celle du rendez-vous. NULL dans le même cas que
      // planifie_par_* (rendez-vous créé hors API).
      'audit_planification.date_action as planifie_le',
    )
    // Tri à deux niveaux :
    // 1. Le(s) rendez-vous ACTIF(S) (statut != 'remplace' — prevu/confirme/absent/annule, voir
    //    GestionRendezvous.jsx varianteStatutRendezvous) toujours en tête, quelle que soit sa date
    //    de planification par rapport aux rendez-vous 'remplace' plus récemment (re)planifiés :
    //    trier uniquement par planifie_le plaçait sinon le rendez-vous actif au milieu de la
    //    liste, entouré de rendez-vous 'remplace' plus récents en planification mais sans
    //    pertinence pour l'agent (voir orderByRaw ci-dessous, `statut = 'remplace'` vaut false
    //    pour l'actif, qui trie donc avant `true` en ASC).
    // 2. Les rendez-vous 'remplace', ENTRE EUX, restent triés par date de PLANIFICATION
    //    (planifie_le, quand l'agent a enregistré CE rendez-vous, pas date_heure — quand le test
    //    aura/a eu lieu), du plus récent au plus ancien — tri déjà en place, conservé tel quel.
    //    NULLS LAST : un rendez-vous sans entrée journal_audit (planifie_le NULL, voir son
    //    commentaire plus haut — scripts de dev, migrations de données) retombe en fin de liste
    //    plutôt qu'en tête.
    .orderByRaw("(rendezvous.statut = 'remplace') asc")
    .orderBy([{ column: 'audit_planification.date_action', order: 'desc', nulls: 'last' }]);
}

// Vue d'ensemble des rendez-vous de test, tous dossiers confondus (page Planification côté
// Coordination, CLAUDE.md : "planifie les tests") — 'test' explicitement plutôt qu'un paramètre
// type_rdv générique : même choix que evaluationRepository.listerRendezvousAEvaluer, cette page
// ne parle que de tests, pas de rendez-vous en général (ex. signature de contrat, à venir).
// formateur_id étant nullable, leftJoin (un rendez-vous pas encore assigné doit rester listé).
// dateDebut/dateFin : bornes du jour au format 'AAAA-MM-JJ' (dateFin exclusive), utilisées par le
// calendrier de disponibilité d'un formateur (voir CalendrierDisponibiliteFormateur.jsx) pour ne
// charger que le mois affiché. Comparées telles quelles à date_heure (timestamptz) : la précision
// est à la journée, suffisante pour un calendrier — pas de conversion de fuseau applicative ici,
// même niveau de simplicité que le reste du filtrage par date de ce dépôt (aVenirSeulement
// ci-dessous compare aussi directement à bd.fn.now()).
// Jointure gauche vers dossier_donnees_formulaire (bloc 'disponibilites', JSONB, migration 013)
// pour exposer le(s) poste(s) recherché(s) sur la colonne "Poste" de Planification.jsx — même
// patron que dossierRepository.listerDossiers / evaluationRepository.listerRendezvousAEvaluer.
// Keyed sur dossiers.id (pas rendezvous.id) : le bloc est propre au dossier, pas au rendez-vous.
//
// Même patron pour le bloc 'coordonnees' (audit 2026-09-09, colonne "Code postal") — absent
// jusqu'ici de cette requête (voir l'ancien commentaire de rechercheCorrespond, Planification.jsx :
// "cette page n'a de toute façon pas de téléphone à chercher"), ajouté ici comme
// dossierRepository.listerDossiers le fait déjà pour "Dossiers candidats".
//
// Jointure vers `statuts` (audit 2026-09-13, séparation colonnes "Statut"/"Rendez-vous" sur
// Planification.jsx) — statut_code/statut_libelle du DOSSIER, absents jusqu'ici de cette requête
// (voir le commentaire de STATUTS_REPLANIFIABLES_ACCECIT, Planification.jsx : "les rendez-vous
// chargés ici ne portent pas le statut du DOSSIER, seulement celui du rendez-vous lui-même") —
// même patron `join('statuts', 'statuts.id', 'dossiers.statut_id')` + `statuts.code as
// statut_code`/`statuts.libelle as statut_libelle` que dossierRepository.listerDossiers. join
// (pas leftJoin) : un dossier a toujours un statut_id non nul (colonne NOT NULL, migration 004),
// même choix que dossierRepository.listerDossiers.
//
// typePoste (audit 2026-09-29, demande utilisateur : l'Inspecteur ne doit voir que le secteur
// Tertiaire sur "Suivi des tests") : filtre optionnel sur bloc_disponibilites.donnees->>'typePoste',
// clause IDENTIQUE à evaluationRepository.listerRendezvousAEvaluer (même vocabulaire 'bureau'/
// 'hotel'). null/undefined = aucun filtre (tous les autres rôles, comportement inchangé). Un
// dossier sans bloc 'disponibilites' (typePoste NULL) est exclu dès qu'un typePoste est demandé —
// même comportement que l'écran d'évaluation de l'Inspecteur.
function listerRendezvousTest(bd, entiteId, { aVenirSeulement, formateurId, dateDebut, dateFin, typePoste } = {}) {
  const requete = bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .join('statuts', 'statuts.id', 'dossiers.statut_id')
    .leftJoin('utilisateurs', 'utilisateurs.id', 'rendezvous.formateur_id')
    // motif_code : Planification.jsx (colonne "Rendez-vous") en a besoin
    // pour distinguer un rendez-vous annulé par un candidat d'un rendez-vous annulé par un forçage
    // de statut Admin (motif 'neutralise_par_forcage') — même libellé "Annulé" en base
    // (rendezvous.statut) mais affichage différent souhaité, voir libelleAfficheRendezvous/
    // varianteAfficheeRendezvous côté front.
    .leftJoin('motifs', 'motifs.id', 'rendezvous.motif_id')
    .leftJoin('dossier_donnees_formulaire as bloc_disponibilites', function () {
      this.on('bloc_disponibilites.dossier_id', '=', 'dossiers.id').andOn(
        'bloc_disponibilites.bloc_code',
        '=',
        bd.raw('?', ['disponibilites']),
      );
    })
    .leftJoin('dossier_donnees_formulaire as bloc_coordonnees', function () {
      this.on('bloc_coordonnees.dossier_id', '=', 'dossiers.id').andOn(
        'bloc_coordonnees.bloc_code',
        '=',
        bd.raw('?', ['coordonnees']),
      );
    })
    // LEFT JOIN LATERAL vers le DERNIER événement journal_audit portant sur le statut de ce dossier
    // (audit 2026-09-22, dossiers #16/#54 : deux dossiers affichés "Test réalisé" sans qu'aucun
    // rendez-vous n'ait jamais été honoré) — même technique que dossierRepository.listerDossiers
    // (rendezvous_actif) pour garantir AU PLUS UNE ligne par dossier. `table_cible =
    // 'historique_statuts'` regroupe TOUTES les origines d'un changement de statut dossier (voir
    // transitions.routes.js : 'dossier_transition_<codeAction>' pour le parcours normal,
    // 'changement_statut_force' pour /forcer-statut, 'dossier_marque_embauche' pour la transition
    // dédiée marquer-embauche) — seule la PLUS RÉCENTE nous intéresse ici : c'est elle qui explique
    // le statut actuellement affiché. Si elle vaut 'changement_statut_force', ce statut a été posé
    // par un Admin sans passer par une évaluation réelle (workflowEngine.forcerStatut ignore
    // volontairement `transitions_statut`/évaluation, voir son commentaire) — c'est le seul cas
    // qu'on signale (contrairement à 'dossier_marque_embauche', qui passe lui par
    // workflowEngine.appliquerTransition et respecte donc le parcours normal, voir
    // embaucheService.marquerEmbauche).
    .joinRaw(
      `LEFT JOIN LATERAL (
         SELECT ja.action, ja.utilisateur_id, ja.date_action, ja.donnees
         FROM journal_audit ja
         WHERE ja.cible_id = dossiers.id
           AND ja.table_cible = 'historique_statuts'
         ORDER BY ja.date_action DESC
         LIMIT 1
       ) AS dernier_changement_statut ON true`,
    )
    .leftJoin('utilisateurs as agent_changement_statut', 'agent_changement_statut.id', 'dernier_changement_statut.utilisateur_id')
    .where({ 'dossiers.entite_id': entiteId, 'rendezvous.type_rdv': 'test' })
    .select(
      'rendezvous.id',
      'rendezvous.dossier_id',
      'rendezvous.date_heure',
      'rendezvous.statut',
      'motifs.code as motif_code',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
      // Abréviation FDC/VDC du poste femme/valet de chambre dans « Suivi des tests ».
      'candidats.civilite as candidat_civilite',
      'statuts.code as dossier_statut_code',
      'statuts.libelle as dossier_statut_libelle',
      'utilisateurs.prenom as formateur_prenom',
      'utilisateurs.nom as formateur_nom',
      'bloc_disponibilites.donnees as donnees_disponibilites',
      'bloc_coordonnees.donnees as donnees_coordonnees',
      bd.raw("dernier_changement_statut.action = 'changement_statut_force' as statut_force"),
      'dernier_changement_statut.date_action as statut_force_le',
      'agent_changement_statut.prenom as statut_force_par_prenom',
      'agent_changement_statut.nom as statut_force_par_nom',
      bd.raw("dernier_changement_statut.donnees ->> 'commentaire' as statut_force_commentaire"),
    )
    .orderBy('rendezvous.date_heure', 'asc');

  if (aVenirSeulement) {
    requete.andWhere('rendezvous.date_heure', '>=', bd.fn.now()).whereIn('rendezvous.statut', ['prevu', 'confirme']);
  }
  if (formateurId) {
    requete.andWhere('rendezvous.formateur_id', formateurId);
  }
  if (typePoste) {
    requete.whereRaw("bloc_disponibilites.donnees ->> 'typePoste' = ?", [typePoste]);
  }
  if (dateDebut) {
    requete.andWhere('rendezvous.date_heure', '>=', dateDebut);
  }
  if (dateFin) {
    requete.andWhere('rendezvous.date_heure', '<', dateFin);
  }
  // Un calendrier de disponibilité ne doit montrer comme "occupé" que ce qui bloque
  // effectivement un nouveau créneau (même convention que compterRendezvousFormateurAuCreneau) —
  // un rendez-vous absent/annulé a libéré la place. Seulement quand une borne de date est fournie
  // : aVenirSeulement gère déjà ce filtre pour son propre usage (page Planification), pas la
  // peine de dupliquer le whereIn si les deux sont absents (comportement historique inchangé).
  if ((dateDebut || dateFin) && !aVenirSeulement) {
    requete.whereIn('rendezvous.statut', ['prevu', 'confirme']);
  }

  return requete;
}

// Historique complet (passé ET futur, tous statuts) des rendez-vous de test d'un ou plusieurs
// dossiers (voir rendezvousService.listerHistoriqueRendezvousDossiers, page Planification côté
// Coordination) — contrairement à listerRendezvousTest ci-dessus, aucun filtre `aVenirSeulement`
// ni whereIn sur statut : c'est justement tout l'historique, y compris les tentatives passées
// (replanifiées, manquées, honorées), qui intéresse cet écran. Jointure gauche vers `evaluations`
// (migration 020) : c'est la présence d'une ligne évaluation, pas rendezvous.statut, qui indique
// qu'un test a réellement eu lieu (voir rendezvousService.categoriserStatutRendezvous) —
// `evaluations.rendezvous_id` n'a pas de contrainte UNIQUE mais un rendez-vous n'est en pratique
// jamais évalué deux fois (evaluationEngine.enregistrerEvaluation rejette une évaluation déjà
// existante), donc ce leftJoin ne duplique jamais une ligne rendez-vous.
//
// motif_libelle/evaluation_commentaire : les deux seules sources de "note" réellement rattachées
// à CE rendez-vous précis (contrairement aux notes_dossier, jamais liées à un rendez-vous — voir
// notesDossierRepository.listerNotesParDossiers, affichées séparément par
// rendezvousService.listerHistoriqueRendezvousDossiers). Mutuellement exclusifs en pratique : un
// motif n'existe que sur un rendez-vous 'absent'/'annule' (migration 031), un commentaire
// d'évaluation seulement s'il existe une évaluation liée — jamais les deux en même temps, voir
// rendezvousService.categoriserStatutRendezvous (l'évaluation prime toujours sur le statut brut).
// leftJoin vers journal_audit pour exposer qui a créé ce rendez-vous (colonnes cree_le/
// cree_par_prenom/cree_par_nom) — rendezvous n'a lui-même aucune colonne auteur (voir migration
// 018), la seule trace existante est l'entrée journal_audit écrite par rendezvous.routes.js à la
// création (action 'rendezvous_cree' ou 'rendezvous_cree_avec_transitions', voir journalAudit.js).
// table_cible/cible_id (pas de colonne rendezvous_id dédiée sur journal_audit) identifient la
// ligne au même titre qu'une FK classique. Un même rendezvous.id ne peut correspondre qu'à UNE
// seule de ces deux actions (routes POST / et POST /avec-transitions mutuellement exclusives) :
// ce leftJoin ne duplique donc jamais une ligne rendez-vous, comme le leftJoin evaluations plus
// haut. cree_le/cree_par_* restent NULL (jamais '-' ni une valeur devinée) pour tout rendez-vous
// sans entrée correspondante — notamment ceux insérés hors API (scripts de dev type
// backend/scripts/creerRendezvousTest.js) — à l'appelant (PanneauHistoriqueRendezvous.jsx)
// d'afficher explicitement "non tracé" plutôt que de laisser croire à une création anonyme.
function listerHistoriqueRendezvousParDossiers(bd, entiteId, dossierIds) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .join('statuts', 'statuts.id', 'dossiers.statut_id')
    .leftJoin('utilisateurs', 'utilisateurs.id', 'rendezvous.formateur_id')
    .leftJoin('motifs', 'motifs.id', 'rendezvous.motif_id')
    .leftJoin('evaluations', 'evaluations.rendezvous_id', 'rendezvous.id')
    .leftJoin('journal_audit as audit_creation', function () {
      this.on('audit_creation.cible_id', '=', 'rendezvous.id')
        .andOn('audit_creation.table_cible', '=', bd.raw('?', ['rendezvous']))
        .andOnIn('audit_creation.action', ['rendezvous_cree', 'rendezvous_cree_avec_transitions']);
    })
    .leftJoin('utilisateurs as agent_createur', 'agent_createur.id', 'audit_creation.utilisateur_id')
    // Date du DERNIER changement de statut du dossier (pas seulement un forçage admin, contrairement
    // à l'usage qu'en fait listerRendezvousTest ci-dessus) — sert à horodater le badge "Dossier clos"
    // (rendezvousService.categoriserStatutRendezvous, catégorie CLOS_SANS_ACTION) dans le tooltip de
    // PanneauHistoriqueRendezvous.jsx : la date à laquelle le dossier a quitté 'test_planifie', pas
    // celle du rendez-vous lui-même (resté 'prevu'/'confirme', jamais mis à jour par le filet 72h qui
    // a produit cette bascule, voir basculeTestNonRealiseService.
    // executerBasculePresenceConfirmeeSansEvaluation). Même patron LEFT JOIN LATERAL que
    // listerRendezvousTest (une seule ligne garantie par dossier, la plus récente).
    .joinRaw(
      `LEFT JOIN LATERAL (
         SELECT ja.date_action
         FROM journal_audit ja
         WHERE ja.cible_id = dossiers.id
           AND ja.table_cible = 'historique_statuts'
         ORDER BY ja.date_action DESC
         LIMIT 1
       ) AS dernier_changement_statut_dossier ON true`,
    )
    .where({ 'dossiers.entite_id': entiteId, 'rendezvous.type_rdv': 'test' })
    .whereIn('rendezvous.dossier_id', dossierIds)
    .select(
      'rendezvous.id',
      'rendezvous.dossier_id',
      'rendezvous.date_heure',
      'rendezvous.statut',
      'motifs.code as motif_code',
      'motifs.libelle as motif_libelle',
      'rendezvous.motif_precision',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
      'utilisateurs.prenom as formateur_prenom',
      'utilisateurs.nom as formateur_nom',
      'evaluations.id as evaluation_id',
      'evaluations.resultat_global as evaluation_resultat',
      'evaluations.commentaire as evaluation_commentaire',
      'audit_creation.date_action as cree_le',
      'agent_createur.prenom as cree_par_prenom',
      'agent_createur.nom as cree_par_nom',
      // Statut ACTUEL du dossier (pas celui du rendez-vous) — voir
      // rendezvousService.categoriserStatutRendezvous, catégorie CLOS_SANS_ACTION.
      'statuts.code as dossier_statut_code',
      'statuts.libelle as dossier_statut_libelle',
      'dernier_changement_statut_dossier.date_action as dossier_statut_change_le',
    )
    .orderBy([{ column: 'rendezvous.dossier_id' }, { column: 'rendezvous.date_heure', order: 'desc' }]);
}

// Rendez-vous de test actuellement "actif" d'un dossier (voir rendezvousService.
// verifierDelaiAvantReplanification) : le plus récent par date_heure parmi les rendez-vous 'test'
// encore 'prevu'/'confirme' — un rendez-vous 'absent'/'annule' a déjà été traité par le formateur
// (ou l'agent), il ne bloque plus rien. S'il existe plusieurs lignes 'prevu' pour ce dossier
// (aucune transition ne referme automatiquement l'ancien rendez-vous lors d'une replanification,
// voir ListeEvaluationsAFaire.jsx), c'est la plus récente qui représente le créneau réellement
// attendu par le formateur.
function trouverRendezvousTestActifDossier(bd, dossierId) {
  return bd('rendezvous')
    .where({ dossier_id: dossierId, type_rdv: 'test' })
    .whereIn('statut', ['prevu', 'confirme'])
    .orderBy('date_heure', 'desc')
    .first();
}

// Tous les rendez-vous encore actifs ('prevu'/'confirme') d'un dossier, quel que soit leur type —
// lecture seule, pour signaler à l'agent ce qu'un changement de statut laisserait en place.
function listerRendezvousActifsDossier(bd, dossierId) {
  return bd('rendezvous')
    .where({ dossier_id: dossierId })
    .whereIn('statut', ['prevu', 'confirme'])
    .orderBy('date_heure', 'asc')
    .select('id', 'type_rdv', 'date_heure', 'statut');
}

function mettreAJourStatutRendezvous(bd, rendezvousId, { statut, motifId, motifPrecision = null }) {
  return bd('rendezvous')
    .where({ id: rendezvousId })
    .update({ statut, motif_id: motifId, motif_precision: motifPrecision })
    .returning('*')
    .then(([rendezvous]) => rendezvous);
}

// Rendez-vous de test actifs ('prevu'/'confirme') dont l'événement Outlook est connu — cible du
// job de synchronisation manuelle (syncCalendrierManuelService.js) : un agent (formateur/inspecteur
// assigné, ou Accueil/Coordination) peut déplacer ou annuler l'événement directement dans Outlook,
// en dehors de l'app. formateur_id obligatoire (whereNotNull) : aucun calendrier départemental à
// vérifier sinon (voir graphCalendarService.resoudreCalendrierParRole — seul un rendez-vous assigné
// en a un, voir rendezvousService.creerRendezvous). type_rdv='test' explicite en plus (même si
// aujourd'hui redondant avec formateur_id non nul, aucun autre type n'assignant de formateur — voir
// rendezvousService.creerRendezvous) : même défense en profondeur que
// listerRendezvousTestNonRealisesAutomatiquement ci-dessus. Jointures identiques à
// listerRendezvousParLieu (coordonnées candidat + infos formateur/rôle) : évite une requête
// supplémentaire par rendez-vous pour la note dossier / l'email candidat. La boîte à interroger est
// `outlook_calendrier` (boîte de création, migration 072), jamais recalculée d'après le rôle.
function listerRendezvousActifsAvecEvenementOutlook(bd, entiteId) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .join('utilisateurs', 'utilisateurs.id', 'rendezvous.formateur_id')
    .join('roles', 'roles.id', 'utilisateurs.role_id')
    .where({ 'dossiers.entite_id': entiteId, 'rendezvous.type_rdv': 'test' })
    .whereIn('rendezvous.statut', ['prevu', 'confirme'])
    .whereNotNull('rendezvous.outlook_event_id')
    .whereNotNull('rendezvous.formateur_id')
    .select(
      'rendezvous.id',
      'rendezvous.dossier_id',
      'rendezvous.date_heure',
      'rendezvous.outlook_event_id',
      // Boîte de création de l'événement (migration 072) — la seule que la synchronisation lit.
      'rendezvous.outlook_calendrier',
      // formateur_id (audit 2026-09-02, notification "toutes parties prenantes" sur annulation/
      // déplacement détecté via sync — voir syncCalendrierManuelService.js) : le JOIN ci-dessus sur
      // utilisateurs le garantit déjà non NULL pour chaque ligne renvoyée (whereNotNull plus haut),
      // simple ajout au SELECT pour que invitationTestService.envoyerNotificationAnnulationTest/
      // notificationDeplacementManuelService.envoyerNotificationDeplacementManuel (qui en ont
      // besoin pour résoudre l'email du formateur/inspecteur) n'aient pas à refaire une requête.
      'rendezvous.formateur_id',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
      'utilisateurs.prenom as formateur_prenom',
      'utilisateurs.nom as formateur_nom',
      colonneRoleEvaluateur(bd, 'formateur_role_code'),
    );
}

// Ne touche QUE date_heure (voir syncCalendrierManuelService.js, "déplacé manuellement depuis
// Outlook") — contrairement à une replanification depuis l'app (rendezvousService.creerRendezvous),
// qui crée toujours une NOUVELLE ligne et neutralise l'ancienne : ici, c'est le MÊME événement
// Outlook (même outlook_event_id) qui a simplement changé d'horaire, donc la même ligne
// `rendezvous` est mise à jour en place, sans neutralisation ni nouvelle ligne.
function mettreAJourDateHeureRendezvous(bd, rendezvousId, dateHeure) {
  return bd('rendezvous')
    .where({ id: rendezvousId })
    .update({ date_heure: dateHeure })
    .returning('*')
    .then(([rendezvous]) => rendezvous);
}

// Neutralise le(s) rendez-vous du même dossier+type encore actif(s) ('prevu'/'confirme') — voir
// rendezvousService.creerRendezvous, appelée juste avant la création d'un nouveau rendez-vous pour
// corriger la cause racine des doublons (audit du 2026-08-13, dossier #88 rendez-vous 61-65) :
// jusqu'ici, rien ne referme l'ancien rendez-vous lors d'une replanification, les deux restaient
// 'prevu' en parallèle. Ne touche QUE `statut` (contrairement à mettreAJourStatutRendezvous
// ci-dessus, pensée pour un agent qui choisit aussi `motif_id`) : toutes les autres colonnes
// (date_heure, formateur_id, motif_id existant...) restent intactes, aucune suppression — la
// traçabilité/l'historique par dossier (listerHistoriqueRendezvousParDossiers) continue de les
// exposer avec leurs données d'origine. `whereIn('statut', ...)` plutôt qu'un seul id récupéré via
// trouverRendezvousTestActifDossier : neutralise tout doublon déjà présent (auto-cicatrisation
// d'un dossier ayant accumulé plusieurs rendez-vous actifs avant ce correctif), pas seulement le
// plus récent.
// `typeRdv` désormais optionnel (audit 2026-08-21, workflowEngine.appliquerTransition) : ce moteur
// générique ne connaît aucun type de rendez-vous en dur (voir son commentaire d'en-tête) et doit
// pouvoir neutraliser TOUS les rendez-vous actifs d'un dossier passant à un statut clos, quel que
// soit leur type — les appelants existants (rendezvousService.creerRendezvous) continuent de
// fournir `typeRdv` explicitement, comportement inchangé pour eux.
// `motifId` optionnel (bloc 2, audit 2026-09-23, workflowEngine.forcerStatut) : SANS lui, le
// comportement reste STRICTEMENT celui d'avant ce correctif — seul `statut` écrit, jamais
// `motif_id` (appliquerTransition, l'autre appelant, ne le fournit jamais). AVEC lui, `motif_id` est
// écrit dans la MÊME requête UPDATE que `statut`, jamais une écriture séparée.
//
// Renvoie désormais un objet par rendez-vous neutralisé (id/statutAvant/outlookEventId/formateurId)
// plutôt qu'un simple `{ id }` (`.returning('id')` seul, avant ce correctif) : `RETURNING` ne
// renvoie que l'état APRÈS écriture, jamais l'ancien `statut` — un SELECT préalable (verrouillé,
// `.forUpdate()`, toujours dans la même transaction que l'UPDATE qui suit) est donc nécessaire pour
// que l'appelant (transitions.routes.js, POST /forcer-statut) puisse journaliser le VRAI statut
// d'origine de chaque rendez-vous ET supprimer son événement Outlook le cas échéant
// (`outlook_event_id`/`formateur_id`, jamais exposés jusqu'ici par cette fonction).
// `statutApres` ajouté (audit 2026-09-26, workflowEngine.appliquerTransition) : appliquerTransition
// journalise désormais lui aussi, par rendez-vous, une entrée 'rendezvous_neutralise_transition'
// (voir son commentaire) — jusqu'ici il ignorait intégralement cette valeur de retour, ce n'est plus
// le cas. `statutApres` est simplement `statutRemplace` reporté par ligne, plutôt que de faire
// deviner l'appelant : ce paramètre est déjà connu de cette fonction au moment de l'UPDATE.
async function neutraliserRendezvousActifsDossier(bd, { dossierId, typeRdv, statutRemplace, motifId }) {
  const requeteSelection = bd('rendezvous')
    .where({ dossier_id: dossierId })
    .whereIn('statut', ['prevu', 'confirme'])
    .forUpdate();
  if (typeRdv) requeteSelection.andWhere({ type_rdv: typeRdv });

  const avant = await requeteSelection.select('id', 'statut', 'outlook_event_id', 'outlook_calendrier', 'formateur_id');
  if (avant.length === 0) return [];

  const donneesEcrites = { statut: statutRemplace };
  if (motifId !== undefined) donneesEcrites.motif_id = motifId;

  await bd('rendezvous')
    .whereIn(
      'id',
      avant.map((ligne) => ligne.id),
    )
    .update(donneesEcrites);

  return avant.map((ligne) => ({
    id: ligne.id,
    statutAvant: ligne.statut,
    statutApres: statutRemplace,
    outlookEventId: ligne.outlook_event_id,
    // Boîte où l'événement a été créé (migration 072) — c'est là qu'il faut le supprimer.
    outlookCalendrier: ligne.outlook_calendrier,
    formateurId: ligne.formateur_id,
  }));
}

// Nombre de candidats déjà assignés à ce formateur au même horaire exact (voir
// rendezvousService.creerRendezvous, CAPACITE_MAX_FORMATEUR_PAR_CRENEAU) — 'prevu'/'confirme'
// uniquement : un rendez-vous marqué absent ou annulé libère la place, il ne doit pas compter
// dans l'occupation du créneau.
async function compterRendezvousFormateurAuCreneau(bd, formateurId, dateHeure) {
  const ligne = await bd('rendezvous')
    .where({ formateur_id: formateurId, date_heure: dateHeure })
    .whereIn('statut', ['prevu', 'confirme'])
    .count({ total: '*' })
    .first();
  return Number(ligne.total);
}

// Toujours créé au statut 'prevu' (voir rendezvousService.STATUTS_AUTORISES) — un rendez-vous ne
// naît jamais confirmé/absent/annulé, ces statuts ne se posent qu'après coup via
// mettreAJourStatutRendezvous. formateurId/lieuId peuvent être nuls (rendez-vous pas encore
// assigné à un formateur, ou sans lieu précisé) : voir rendezvousService.creerRendezvous pour la
// validation en amont (rôle formateur, lieu actif de l'entité).
// notePlanification : note libre optionnelle pour le formateur/inspecteur (migration 049) —
// undefined/chaîne vide stockés NULL (?? null, jamais ''), pour que l'email/l'affichage puissent
// se contenter d'un test de vérité simple (voir invitationTestService.js/GestionRendezvous.jsx)
// plutôt que devoir aussi distinguer une chaîne vide d'une valeur absente.
async function creerRendezvous(
  bd,
  { dossierId, typeRdv, dateHeure, formateurId, lieuId, postesSelectionnes = [], notePlanification, outlookEventId, outlookCalendrier },
) {
  const [rendezvous] = await bd('rendezvous')
    .insert({
      dossier_id: dossierId,
      type_rdv: typeRdv,
      date_heure: dateHeure,
      formateur_id: formateurId,
      lieu_id: lieuId,
      statut: 'prevu',
      // JSON.stringify explicite (même patron que dossierRepository.enregistrerDonneesBloc) :
      // ne pas laisser le driver pg deviner la sérialisation d'un tableau JS pour une colonne
      // jsonb (migration 039).
      postes_selectionnes: JSON.stringify(postesSelectionnes),
      note_planification: notePlanification || null,
      // Id de l'événement Microsoft Graph déjà créé (voir rendezvousService.creerRendezvous,
      // migration 053) — null pour un rendez-vous sans formateur/inspecteur assigné (aucun
      // calendrier départemental à cibler, ex. signature_contrat).
      outlook_event_id: outlookEventId ?? null,
      // Boîte dans laquelle cet événement a été créé (migration 072, correctif 2026-10-01) : toute
      // lecture/suppression ultérieure de l'événement doit viser CETTE boîte, jamais une boîte
      // recalculée d'après l'option actuelle du formateur, qui peut changer après la création.
      outlook_calendrier: outlookCalendrier ?? null,
    })
    .returning('*');
  return rendezvous;
}

// Rendez-vous référençant un lieu donné, tous statuts/dates confondus (passés ET futurs, voir
// lieuService.supprimerLieu — la suppression d'un lieu doit tenir compte de tout l'historique, pas
// seulement des créneaux à venir, contrairement à listerRendezvousTest ci-dessus). Jointure vers
// dossier_donnees_formulaire (bloc 'coordonnees') en plus de candidats : email/téléphone
// nécessaires pour la notification de changement d'adresse (voir
// notificationChangementLieuService.js), résolus ici en une seule requête plutôt qu'un lookup par
// rendez-vous (même raisonnement que dossierRepository.listerDossiers pour ce même bloc). Jointure
// gauche vers utilisateurs (formateur_id, nullable) en plus — même patron que listerRendezvousTest
// ci-dessus : sert à ce que le .ics regénéré pour cette notification (voir generateurIcs.js)
// reprenne le même participant formateur que l'.ics de la convocation initiale, pas seulement le
// candidat. Jointure gauche vers roles en plus : formateur_role_code
// (formateur/inspecteur) nécessaire pour construireLienEvaluation (voir formatageEmail.js) —
// distingue /formateur/evaluations de /inspecteur/evaluations dans le lien envoyé par
// notificationChangementLieuService.js, même donnée que formateur.role_code déjà disponible côté
// invitationTestService.js (utilisateurRepository.trouverUtilisateurParId, qui joint roles).
function listerRendezvousParLieu(bd, entiteId, lieuId) {
  return bd('rendezvous')
    .join('dossiers', 'dossiers.id', 'rendezvous.dossier_id')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .leftJoin('utilisateurs', 'utilisateurs.id', 'rendezvous.formateur_id')
    .leftJoin('roles', 'roles.id', 'utilisateurs.role_id')
    .leftJoin('dossier_donnees_formulaire as bloc_coordonnees', function () {
      this.on('bloc_coordonnees.dossier_id', '=', 'dossiers.id').andOn(
        'bloc_coordonnees.bloc_code',
        '=',
        bd.raw('?', ['coordonnees']),
      );
    })
    .where({ 'dossiers.entite_id': entiteId, 'rendezvous.lieu_id': lieuId })
    .select(
      'rendezvous.id',
      'rendezvous.dossier_id',
      'rendezvous.date_heure',
      'rendezvous.statut',
      'candidats.prenom as candidat_prenom',
      'candidats.nom as candidat_nom',
      'bloc_coordonnees.donnees as donnees_coordonnees',
      'utilisateurs.prenom as formateur_prenom',
      'utilisateurs.nom as formateur_nom',
      'utilisateurs.email as formateur_email',
      colonneRoleEvaluateur(bd, 'formateur_role_code'),
    )
    .orderBy('rendezvous.date_heure', 'asc');
}

// Migration en masse (voir lieuService.supprimerLieu, appelée dans la même transaction que la
// suppression du lieu d'origine — la FK rendezvous.lieu_id, migration 045, n'a pas de ON DELETE
// CASCADE/SET NULL, la migration doit donc précéder la suppression). Pas de filtre entiteId ici :
// lieuIdOrigine/lieuIdDestination sont déjà vérifiés comme appartenant à l'entité courante par
// l'appelant (lieuRepository.trouverLieuParId) avant que cette fonction ne soit invoquée.
function migrerRendezvousVersLieu(trx, { lieuIdOrigine, lieuIdDestination }) {
  return trx('rendezvous').where({ lieu_id: lieuIdOrigine }).update({ lieu_id: lieuIdDestination });
}

module.exports = {
  listerRendezvousARappeler,
  listerRendezvousTestNonRealisesAutomatiquement,
  listerRendezvousPresenceConfirmeeSansEvaluation,
  listerDossiersAnnulesNonSynchronises,
  trouverRendezvousPourBasculeVerrouillee,
  marquerPresenceConfirmee,
  trouverRendezvousParId,
  existeRendezvousTestPlusRecent,
  existeRendezvousTestActif,
  listerRendezvousParDossier,
  listerRendezvousTest,
  listerHistoriqueRendezvousParDossiers,
  mettreAJourStatutRendezvous,
  listerRendezvousActifsAvecEvenementOutlook,
  mettreAJourDateHeureRendezvous,
  compterRendezvousFormateurAuCreneau,
  trouverRendezvousTestActifDossier,
  listerRendezvousActifsDossier,
  neutraliserRendezvousActifsDossier,
  creerRendezvous,
  listerRendezvousParLieu,
  migrerRendezvousVersLieu,
};
