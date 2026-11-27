const test = require('node:test');
const assert = require('node:assert/strict');

const { ROLES } = require('./rbac');
const { PERMISSIONS, aPermission, permissionsDesRoles, creationDpaeSoumiseAuPlanning } = require('./permissions');

const ROLES_CONNUS = new Set(Object.values(ROLES));

test('chaque permission ne référence que des codes de rôle existants', () => {
  for (const [cle, roles] of Object.entries(PERMISSIONS)) {
    for (const roleCode of roles) assert.ok(ROLES_CONNUS.has(roleCode), `${cle} : rôle inconnu « ${roleCode} »`);
  }
});

test('le compte système n’a aucune permission', () => {
  assert.deepEqual(permissionsDesRoles(ROLES.SYSTEME), []);
});

// Seule exception : dpaeCreationSoumiseAuPlanning désigne le rôle dont les demandes DPAE passent
// d'abord par le Planning (Inspecteur Hôtellerie) ; l'Admin, lui, envoie directement à la RH.
test('Admin a toutes les permissions', () => {
  const sansAdmin = Object.keys(PERMISSIONS).filter((cle) => !aPermission(ROLES.ADMIN, cle));
  assert.deepEqual(sansAdmin, ['dpaeCreationSoumiseAuPlanning']);
});

// Planning = Accueil/Coordination + forçage + DPAE.
test('Planning a toutes les permissions d’Accueil/Coordination', () => {
  for (const cle of permissionsDesRoles(ROLES.ACCUEIL_COORDINATION)) {
    assert.ok(aPermission(ROLES.PLANNING, cle), cle);
  }
});

test('forçage de statut : Admin, Planning (Hôtellerie et Tertiaire) et RH uniquement', () => {
  assert.deepEqual([...PERMISSIONS.forcerStatut].sort(), [ROLES.ADMIN, ROLES.PLANNING, ROLES.PLANNING_TERTIAIRE, ROLES.RH].sort());
});

test('Planning Tertiaire a les mêmes permissions que Planning Hôtellerie, sans jamais traiter (valider) une DPAE', () => {
  const planning = new Set(permissionsDesRoles(ROLES.PLANNING));
  const tertiaire = new Set(permissionsDesRoles(ROLES.PLANNING_TERTIAIRE));
  // Seule différence en moins : « Suivi des formations » (aucun dossier Tertiaire ne passe en formation).
  assert.deepEqual([...planning].filter((cle) => !tertiaire.has(cle)), ['suiviFormation']);
  assert.deepEqual([...tertiaire].filter((cle) => !planning.has(cle)).sort(), ['gestionSitesTertiaire']);
});

test('Accueil/Coordination n’a aucun accès DPAE', () => {
  const dpae = permissionsDesRoles(ROLES.ACCUEIL_COORDINATION).filter((cle) => cle.startsWith('dpae'));
  assert.deepEqual(dpae, []);
});

test('une permission inconnue lève une erreur plutôt que de refuser silencieusement', () => {
  assert.throws(() => aPermission(ROLES.ADMIN, 'inexistante'), /Permission inconnue/);
});

test('plusieurs rôles : union des permissions (Planning Hôtellerie + RH)', () => {
  const roles = [ROLES.PLANNING, ROLES.RH];
  assert.ok(aPermission(roles, 'dpaeTraitementRh'));
  assert.ok(aPermission(roles, 'gestionRendezvous'));
  assert.ok(aPermission(roles, 'dpaeToutesEntites'));
  assert.ok(!aPermission(roles, 'administration'));
  const attendues = new Set([...permissionsDesRoles(ROLES.PLANNING), ...permissionsDesRoles(ROLES.RH)]);
  assert.deepEqual(new Set(permissionsDesRoles(roles)), attendues);
});

test('creationDpaeSoumiseAuPlanning : seulement si aucun rôle créateur n’envoie directement à la RH', () => {
  assert.equal(creationDpaeSoumiseAuPlanning([ROLES.INSPECTEUR_HOTELLERIE]), true);
  assert.equal(creationDpaeSoumiseAuPlanning([ROLES.INSPECTEUR_HOTELLERIE, ROLES.INSPECTEUR]), true);
  assert.equal(creationDpaeSoumiseAuPlanning([ROLES.INSPECTEUR_HOTELLERIE, ROLES.PLANNING]), false);
  // La RH ne crée pas de demande : elle ne change rien au circuit de l'Inspecteur.
  assert.equal(creationDpaeSoumiseAuPlanning([ROLES.INSPECTEUR_HOTELLERIE, ROLES.RH]), true);
  assert.equal(creationDpaeSoumiseAuPlanning([ROLES.PLANNING]), false);
});
