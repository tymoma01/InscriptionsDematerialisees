// Entité (Hôtellerie / Tertiaire) d'une demande DPAE et périmètre de chaque rôle. Une demande est
// « Tertiaire » quand sa division l'est ; toute autre (Hôtellerie, « autre », ancienne demande sans
// division) relève de l'Hôtellerie. Le périmètre d'un rôle vient de rbac.js (ENTITE_DPAE_PAR_ROLE) ; un
// rôle sans entité (Admin, RH) voit et traite les deux.

const { ENTITES, ENTITE_DPAE_PAR_ROLE, PLANNING_PAR_ENTITE } = require('../auth/rbac');
const { listeDeRoles, rolesAvecPermission } = require('../auth/permissions');

const DIVISION_TERTIAIRE = 'tertiaire';

const LIBELLE_ENTITE = Object.freeze({ [ENTITES.HOTELLERIE]: 'Hôtellerie', [ENTITES.TERTIAIRE]: 'Tertiaire' });

// Qui traite les demandes de chaque entité, pour le message de refus.
const TRAITEMENT_PAR_ENTITE = Object.freeze({
  [ENTITES.HOTELLERIE]: 'Planning Hôtellerie et la RH',
  [ENTITES.TERTIAIRE]: 'Planning Tertiaire et la RH',
});

function entiteDeLaDivision(division) {
  return division === DIVISION_TERTIAIRE ? ENTITES.TERTIAIRE : ENTITES.HOTELLERIE;
}

function entiteDeLaDemande(demande) {
  return entiteDeLaDivision(demande?.division);
}

// Entité à laquelle un rôle — ou la liste des rôles d'un utilisateur — est limité, ou null (aucune
// limite). Plusieurs rôles : seuls comptent ceux qui ont la permission `cle` (l'accès en question) ;
// l'union de leurs entités s'applique, donc un rôle sans limite ou deux entités différentes = null.
function entiteDuRole(roles, cle = 'dpaeConsultation') {
  const codes = listeDeRoles(roles);
  const concernes = rolesAvecPermission(codes, cle);
  const entites = new Set((concernes.length > 0 ? concernes : codes).map((code) => ENTITE_DPAE_PAR_ROLE[code] ?? null));
  if (entites.size !== 1) return null;
  return [...entites][0];
}

function demandeDansLePerimetre(roles, demande) {
  const entiteRole = entiteDuRole(roles);
  return entiteRole === null || entiteRole === entiteDeLaDemande(demande);
}

// Message clair du refus d'accès à une demande d'une autre entité ; null si l'accès est dans le périmètre.
function messageRefusEntite(roles, demande) {
  if (demandeDansLePerimetre(roles, demande)) return null;
  const entite = entiteDeLaDemande(demande);
  return `Cette demande concerne l'entité ${LIBELLE_ENTITE[entite]} : elle est traitée par le ${TRAITEMENT_PAR_ENTITE[entite]}.`;
}

// Planning d'une entité : sert à choisir les destinataires des notifications « Planning ».
function roleDePlanningDeLEntite(entite) {
  return PLANNING_PAR_ENTITE[entite];
}

module.exports = {
  DIVISION_TERTIAIRE,
  entiteDeLaDivision,
  entiteDeLaDemande,
  entiteDuRole,
  demandeDansLePerimetre,
  messageRefusEntite,
  roleDePlanningDeLEntite,
};
