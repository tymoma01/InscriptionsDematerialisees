// Accès données pour `transitions_statut` (migration 005) — uniquement des requêtes, aucune
// règle métier ici (orchestrée par workflowEngine.js), même découpage que dossierRepository.js.

// La transition permise depuis le statut courant d'un dossier pour une action donnée — c'est
// cette ligne (ou son absence) qui détermine si l'action est possible du tout, pas un
// switch/case en dur (voir Modularité, CLAUDE.md).
//
// Jointure vers statuts (migration 051) pour exposer neutralise_rendezvous_actifs du statut
// D'ARRIVÉE — lu par workflowEngine.appliquerTransition juste après avoir écrit la transition,
// pour neutraliser (jamais supprimer) tout rendez-vous encore actif du dossier quand ce statut le
// demande (voir son commentaire). Champ de configuration comme motif_requis ci-dessous, jamais un
// statut nommé en dur ici.
function trouverTransition(bd, entiteId, statutOrigineId, codeAction) {
  return bd('transitions_statut')
    .join('statuts', 'statuts.id', 'transitions_statut.statut_destination_id')
    .where({
      'transitions_statut.entite_id': entiteId,
      'transitions_statut.statut_origine_id': statutOrigineId,
      'transitions_statut.code_action': codeAction,
    })
    .select(
      'transitions_statut.id',
      'transitions_statut.statut_destination_id',
      'transitions_statut.motif_requis',
      'statuts.code as statut_destination_code',
      'statuts.neutralise_rendezvous_actifs as statut_destination_neutralise_rendezvous_actifs',
    )
    .first();
}

// Un rôle est autorisé sur une transition s'il existe une ligne `transition_roles` pour ce
// couple (migration 006) — table jusqu'ici non exploitée (voir workflowEngine.js pour la
// politique "fail closed" appliquée quand aucune ligne n'existe pour une transition donnée).
// `roles` : un code ou la liste des rôles de l'utilisateur (autorisé si l'un d'eux l'est).
async function transitionAutoriseePourRole(bd, transitionId, roles) {
  const ligne = await bd('transition_roles')
    .join('roles', 'roles.id', 'transition_roles.role_id')
    .where({ 'transition_roles.transition_id': transitionId })
    .whereIn('roles.code', [].concat(roles))
    .first();
  return Boolean(ligne);
}

// Transitions possibles depuis le statut courant d'un dossier POUR UN RÔLE DONNÉ (jointure sur
// transition_roles + roles) — avec le libellé du statut d'arrivée, sert au front à savoir quelles
// actions proposer sans coder de code_action en dur (voir Modularité, CLAUDE.md). Une transition
// sans ligne transition_roles n'apparaît pour aucun rôle (fail closed, cohérent avec
// transitionAutoriseePourRole).
// Plusieurs rôles : une transition autorisée pour plusieurs d'entre eux n'apparaît qu'une fois (distinct).
function listerTransitionsAutoriseesDepuisStatut(bd, entiteId, statutOrigineId, roles) {
  return bd('transitions_statut')
    .join('statuts', 'statuts.id', 'transitions_statut.statut_destination_id')
    .join('transition_roles', 'transition_roles.transition_id', 'transitions_statut.id')
    .join('roles', 'roles.id', 'transition_roles.role_id')
    .where({
      'transitions_statut.entite_id': entiteId,
      'transitions_statut.statut_origine_id': statutOrigineId,
    })
    .whereIn('roles.code', [].concat(roles))
    .distinct(
      'transitions_statut.id',
      'transitions_statut.code_action',
      'transitions_statut.motif_requis',
      'statuts.code as statut_destination_code',
      'statuts.libelle as statut_destination_libelle',
    );
}

module.exports = { trouverTransition, transitionAutoriseePourRole, listerTransitionsAutoriseesDepuisStatut };
