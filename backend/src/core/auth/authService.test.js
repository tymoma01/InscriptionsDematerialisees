const { test } = require('node:test');
const assert = require('node:assert/strict');

const authService = require('./authService');

const PLANNING = { id: 7, entite_id: 1, nom: 'DUPONT', prenom: 'Léa', email: 'lea@exemple.fr', actif: true, role_code: 'planning', role_libelle: 'Planning Hôtellerie' };

test('construireUtilisateurSession : rôle principal, puis tous les rôles (principal en tête)', () => {
  const session = authService.construireUtilisateurSession(PLANNING, [{ id: 6, code: 'rh', libelle: 'RH' }]);
  assert.equal(session.roleCode, 'planning');
  assert.deepEqual(session.rolesCodes, ['planning', 'rh']);
  assert.deepEqual(session.roles, [
    { code: 'planning', libelle: 'Planning Hôtellerie' },
    { code: 'rh', libelle: 'RH' },
  ]);
});
