// Accès données pour les utilisateurs internes (auth) — uniquement des requêtes, aucune règle
// métier ici (orchestrée par authService.js), même découpage que dossierRepository.js.

// Scopé par entiteId : un utilisateur appartient à une seule entité (voir
// docs/schema-bdd-proposition.md), la résolution se fait donc toujours dans le contexte de
// l'entité résolue par entiteContext pour la requête en cours — jamais une recherche globale.
function trouverParEmail(bd, entiteId, email) {
  return bd('utilisateurs')
    .join('roles', 'roles.id', 'utilisateurs.role_id')
    .where({ 'utilisateurs.entite_id': entiteId, 'utilisateurs.email': email, 'utilisateurs.actif': true })
    .select(
      'utilisateurs.id',
      'utilisateurs.entite_id',
      'utilisateurs.nom',
      'utilisateurs.prenom',
      'utilisateurs.email',
      'utilisateurs.mot_de_passe_hash',
      'roles.code as role_code',
      'roles.libelle as role_libelle',
    )
    .first();
}

// Filtre « l'utilisateur porte l'un de ces rôles », en rôle principal OU supplémentaire. La requête doit
// joindre `roles` sur le rôle principal (utilisateurs.role_id).
function filtrerParRoles(requete, rolesCodes) {
  return requete.where(function porteUnDesRoles() {
    this.whereIn('roles.code', rolesCodes).orWhereExists(function roleSupplementaire() {
      this.select(1)
        .from('utilisateur_roles_supplementaires as urs')
        .join('roles as role_supplementaire', 'role_supplementaire.id', 'urs.role_id')
        .whereRaw('urs.utilisateur_id = utilisateurs.id')
        .whereIn('role_supplementaire.code', rolesCodes);
    });
  });
}

// Codes de tous les rôles de l'utilisateur (principal en tête), en colonne `roles_codes`.
function colonneRolesCodes(bd) {
  return bd.raw(
    `ARRAY[roles.code] || ARRAY(SELECT r.code FROM utilisateur_roles_supplementaires urs JOIN roles r ON r.id = urs.role_id
       WHERE urs.utilisateur_id = utilisateurs.id ORDER BY r.id) AS roles_codes`,
  );
}

function mettreAJourDerniereConnexion(bd, utilisateurId, date) {
  return bd('utilisateurs').where({ id: utilisateurId }).update({ derniere_connexion: date });
}

// Écran admin de gestion des comptes (voir core/auth/utilisateurService.js) — le rôle système
// (voir rbac.js, ROLES.SYSTEME) n'est jamais un compte à gérer depuis cet écran : il n'apparaît
// jamais dans cette liste.
function listerUtilisateurs(bd, entiteId) {
  return bd('utilisateurs')
    .join('roles', 'roles.id', 'utilisateurs.role_id')
    .where({ 'utilisateurs.entite_id': entiteId })
    .andWhereNot('roles.code', 'systeme')
    .select(
      'utilisateurs.id',
      'utilisateurs.nom',
      'utilisateurs.prenom',
      'utilisateurs.email',
      'utilisateurs.telephone',
      'utilisateurs.actif',
      'utilisateurs.derniere_connexion',
      'utilisateurs.date_creation',
      'roles.code as role_code',
      'roles.libelle as role_libelle',
      bd.raw(
        `COALESCE((SELECT json_agg(json_build_object('code', r.code, 'libelle', r.libelle) ORDER BY r.id)
           FROM utilisateur_roles_supplementaires urs JOIN roles r ON r.id = urs.role_id
           WHERE urs.utilisateur_id = utilisateurs.id), '[]'::json) AS roles_supplementaires`,
      ),
    )
    .orderBy('utilisateurs.nom', 'asc');
}

// Rôles supplémentaires d'un compte (migration 103), hors rôle principal.
function listerRolesSupplementaires(bd, utilisateurId) {
  return bd('utilisateur_roles_supplementaires')
    .join('roles', 'roles.id', 'utilisateur_roles_supplementaires.role_id')
    .where('utilisateur_roles_supplementaires.utilisateur_id', utilisateurId)
    .select('roles.id', 'roles.code', 'roles.libelle')
    .orderBy('roles.id', 'asc');
}

async function remplacerRolesSupplementaires(trx, utilisateurId, roleIds) {
  await trx('utilisateur_roles_supplementaires').where({ utilisateur_id: utilisateurId }).del();
  if (roleIds.length === 0) return;
  await trx('utilisateur_roles_supplementaires').insert(roleIds.map((roleId) => ({ utilisateur_id: utilisateurId, role_id: roleId })));
}

function retirerRoleSupplementaire(trx, utilisateurId, roleId) {
  return trx('utilisateur_roles_supplementaires').where({ utilisateur_id: utilisateurId, role_id: roleId }).del();
}

// Scopé par entiteId : un utilisateurId est un entier séquentiel, donc devinable — sans ce
// filtre, un admin d'une entité pourrait lire/modifier le compte d'une autre entité en devinant
// son id, même faille IDOR déjà corrigée pour les dossiers/pièces/relances. Jointure sur roles
// pour que utilisateurService puisse refuser d'éditer un compte système même si son id est
// deviné/forgé (l'exclusion de listerUtilisateurs ne suffit pas à elle seule, voir
// utilisateurService.mettreAJourUtilisateur).
// `roles.libelle` inclus (audit 2026-08-28, écran "Mon profil") : affiché en lecture seule côté
// formateur/inspecteur connecté — les autres appelants (mettreAJourUtilisateur, invitationTestService)
// ignorent simplement ce champ supplémentaire, même principe que role_code (ajout non disruptif).
function trouverUtilisateurParId(bd, entiteId, utilisateurId) {
  return bd('utilisateurs')
    .join('roles', 'roles.id', 'utilisateurs.role_id')
    .where({ 'utilisateurs.id': utilisateurId, 'utilisateurs.entite_id': entiteId })
    .select('utilisateurs.*', 'roles.code as role_code', 'roles.libelle as role_libelle', colonneRolesCodes(bd))
    .first();
}

// email est UNIQUE au niveau base mais PAS scopé par entité (migration 003) — un même email ne
// peut appartenir qu'à un seul compte, tous entités confondues ; la recherche d'unicité avant
// création doit donc rester globale, pas filtrée par entiteId.
function trouverUtilisateurParEmailGlobal(bd, email) {
  return bd('utilisateurs').where({ email }).first();
}

function trouverRoleParCode(bd, code) {
  return bd('roles').where({ code }).first();
}

// Rôles assignables depuis l'écran admin — systeme exclu : ce n'est pas un niveau de permission
// réel pour un humain, seulement un marqueur d'attribution pour les transitions automatiques
// (voir rbac.js). `assignable = true` (migration 055, audit du rôle Recruteur 2026-08-27) : un
// rôle peut rester en base (comptes existants qui le portent encore, historique) sans plus jamais
// être proposable à la création/modification d'un compte — Recruteur en est le premier cas
// (assignable = false), sans que la ligne `roles` elle-même soit supprimée.
function listerRolesAssignables(bd) {
  return bd('roles').whereNot('code', 'systeme').andWhere('assignable', true).orderBy('id', 'asc');
}

// Utilisateurs actifs d'un ou plusieurs rôles donnés pour l'entité — sert par ex. à peupler le
// sélecteur de formateur/inspecteur lors de la planification d'un test (voir
// rendezvous.routes.js), sans passer par l'écran de gestion des comptes (admin uniquement, voir
// utilisateurs.routes.js) : un agent Accueil/Coordination doit pouvoir lister les formateurs/
// inspecteurs sans avoir les droits d'administration. rolesCodes en tableau (whereIn) plutôt qu'un
// seul code : sert à fusionner formateurs et inspecteurs en une seule requête triée
// (utilisateurService.listerFormateursEtInspecteurs), plutôt que deux appels à fusionner en JS.
// role_code inclus dans la sélection (absent avant l'ajout du rôle Inspecteur) : nécessaire côté
// front pour distinguer formateurs/inspecteurs dans la liste combinée (voir
// ModalePlanificationTest.jsx, filtre par groupe) — sans lui, /api/formateurs renvoyait une liste
// fusionnée sans aucun moyen de savoir qui appartient à quel rôle.
// `utilisateurs.par_defaut` inclus (migration 059, audit planification des tests 2026-09-07) —
// sert à présélectionner le champ Formateur/Inspecteur de ModalePlanificationTest.jsx/
// ModaleReplanificationGroupee.jsx selon le secteur du dossier, même principe que
// `lieux.par_defaut` (migration 054) pour le champ Lieu.
// `utilisateurs.lieu_par_defaut_id` inclus (migration 063, demande utilisateur 2026-09-10) — lieu
// à présélectionner quand CE formateur/inspecteur précis est choisi, prioritaire côté front sur le
// lieu par défaut du secteur (voir planificationParDefaut.js, trouverLieuParDefautPourFormateur) :
// deux formateurs du même secteur (ex. hôtel) peuvent ainsi avoir chacun leur propre lieu par
// défaut, ce que `lieux.par_defaut` seul (un par secteur, pas par formateur) ne permet pas.
// Rôle principal OU supplémentaire : un utilisateur apparaît une fois par rôle demandé qu'il porte (ex.
// Formateur Hôtellerie ET Formateur Tertiaire : dans les deux groupes), `role_code` valant ce rôle.
// `par_defaut` ne vaut que pour le rôle principal (index unique par (entite_id, role_id), migration 059).
async function listerUtilisateursParRoles(bd, entiteId, rolesCodes) {
  const utilisateurs = await bd('utilisateurs')
    .join('roles', 'roles.id', 'utilisateurs.role_id')
    .where({ 'utilisateurs.entite_id': entiteId, 'utilisateurs.actif': true })
    .modify((requete) => filtrerParRoles(requete, rolesCodes))
    .select(
      'utilisateurs.id',
      'utilisateurs.nom',
      'utilisateurs.prenom',
      'roles.code as role_code',
      'utilisateurs.par_defaut',
      'utilisateurs.lieu_par_defaut_id',
      colonneRolesCodes(bd),
    )
    .orderBy('utilisateurs.nom', 'asc');
  return utilisateurs.flatMap(({ roles_codes: rolesDuCompte, ...utilisateur }) =>
    (rolesDuCompte ?? [utilisateur.role_code])
      .filter((code) => rolesCodes.includes(code))
      .map((code) => ({ ...utilisateur, role_code: code, par_defaut: code === utilisateur.role_code && utilisateur.par_defaut })),
  );
}

// Rôle évaluateur (Formateur Hôtellerie / Tertiaire) du formateur d'un rendez-vous, en colonne `alias` :
// son rôle principal s'il en est un, sinon son premier rôle supplémentaire évaluateur. La requête doit
// joindre `utilisateurs` (le formateur) et `roles` sur son rôle principal.
function colonneRoleEvaluateur(bd, alias) {
  return bd.raw(
    `CASE WHEN roles.code IN ('formateur', 'inspecteur') THEN roles.code
       ELSE (SELECT r.code FROM utilisateur_roles_supplementaires urs JOIN roles r ON r.id = urs.role_id
             WHERE urs.utilisateur_id = utilisateurs.id AND r.code IN ('formateur', 'inspecteur') ORDER BY r.id LIMIT 1)
     END AS ??`,
    [alias],
  );
}

// Bascule transactionnelle de l'utilisateur par défaut d'un rôle (migration 059) — même patron que
// lieuRepository.definirLieuParDefaut : désactive d'abord tout autre utilisateur par_defaut=true du
// même (entite_id, role_id), puis active celui-ci, dans la transaction `trx` fournie par
// l'appelant. Index unique partiel idx_utilisateurs_un_defaut_par_role (migration 059) reste le
// garde-fou final si deux requêtes concurrentes tentaient la même bascule en même temps.
async function definirUtilisateurParDefaut(trx, entiteId, utilisateurId, roleId) {
  await trx('utilisateurs')
    .where({ entite_id: entiteId, role_id: roleId, par_defaut: true })
    .andWhereNot({ id: utilisateurId })
    .update({ par_defaut: false });
  return trx('utilisateurs').where({ id: utilisateurId, entite_id: entiteId }).update({ par_defaut: true }).returning('*');
}

// Lieu par défaut d'UN formateur/inspecteur précis (migration 063, demande utilisateur
// 2026-09-10) — simple UPDATE, contrairement à definirUtilisateurParDefaut ci-dessus : aucune
// bascule nécessaire, rien n'empêche plusieurs utilisateurs de partager le même lieu par défaut
// (voir le commentaire de la migration). `lieuId` peut être `null` pour retirer l'association
// (retour au lieu par défaut du secteur, voir planificationParDefaut.js côté front).
function definirLieuParDefautUtilisateur(trx, entiteId, utilisateurId, lieuId) {
  return trx('utilisateurs').where({ id: utilisateurId, entite_id: entiteId }).update({ lieu_par_defaut_id: lieuId }).returning('*');
}

// Bascule le routage Outlook de CE formateur/inspecteur précis vers sa propre boîte plutôt que le
// calendrier départemental partagé (migration 063, voir graphCalendarService.resoudreCalendrierPourUtilisateur)
// — même simplicité que definirLieuParDefautUtilisateur ci-dessus, aucune contrainte d'unicité.
function definirCalendrierPersonnel(trx, entiteId, utilisateurId, calendrierPersonnel) {
  return trx('utilisateurs')
    .where({ id: utilisateurId, entite_id: entiteId })
    .update({ calendrier_personnel: calendrierPersonnel })
    .returning('*');
}

async function creerUtilisateur(bd, { entiteId, roleId, nom, prenom, email, telephone = null, motDePasseHash }) {
  const [utilisateur] = await bd('utilisateurs')
    .insert({ entite_id: entiteId, role_id: roleId, nom, prenom, email, telephone, mot_de_passe_hash: motDePasseHash })
    .returning('*');
  return utilisateur;
}

async function mettreAJourUtilisateur(bd, utilisateurId, champs) {
  const [utilisateur] = await bd('utilisateurs').where({ id: utilisateurId }).update(champs).returning('*');
  return utilisateur;
}

module.exports = {
  trouverParEmail,
  mettreAJourDerniereConnexion,
  listerUtilisateurs,
  trouverUtilisateurParId,
  trouverUtilisateurParEmailGlobal,
  trouverRoleParCode,
  filtrerParRoles,
  colonneRolesCodes,
  colonneRoleEvaluateur,
  listerRolesAssignables,
  listerRolesSupplementaires,
  remplacerRolesSupplementaires,
  retirerRoleSupplementaire,
  listerUtilisateursParRoles,
  definirUtilisateurParDefaut,
  definirLieuParDefautUtilisateur,
  definirCalendrierPersonnel,
  creerUtilisateur,
  mettreAJourUtilisateur,
};
