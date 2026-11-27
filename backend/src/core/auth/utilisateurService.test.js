const { test } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const utilisateurRepository = require('./utilisateurRepository');
const utilisateurService = require('./utilisateurService');

// mettreAJourMonProfil (audit 2026-08-28, écran self-service "Mon profil") — seuls
// telephone/recevoirEmailPlanification passent par ce chemin, jamais nom/prenom/email/roleCode
// (voir moi.routes.js pour la garantie que utilisateurId vient toujours de la session, jamais
// d'un autre compte).

test('mettreAJourMonProfil ne transmet à la mise à jour que les champs fournis (telephone seul)', async (t) => {
  const bd = {};
  t.mock.method(db, 'obtenirKnex', async () => bd);
  const mettreAJourMock = t.mock.method(utilisateurRepository, 'mettreAJourUtilisateur', async () => ({ id: 7 }));

  await utilisateurService.mettreAJourMonProfil(7, { telephone: '0601020304' });

  assert.deepEqual(mettreAJourMock.mock.calls[0].arguments.slice(1), [7, { telephone: '0601020304' }]);
});

test('mettreAJourMonProfil convertit un téléphone vide en null (suppression du numéro), même convention que mettreAJourUtilisateur', async (t) => {
  const bd = {};
  t.mock.method(db, 'obtenirKnex', async () => bd);
  const mettreAJourMock = t.mock.method(utilisateurRepository, 'mettreAJourUtilisateur', async () => ({ id: 7 }));

  await utilisateurService.mettreAJourMonProfil(7, { telephone: '' });

  assert.deepEqual(mettreAJourMock.mock.calls[0].arguments[2], { telephone: null });
});

test('mettreAJourMonProfil transmet recevoirEmailPlanification seul quand telephone est absent', async (t) => {
  const bd = {};
  t.mock.method(db, 'obtenirKnex', async () => bd);
  const mettreAJourMock = t.mock.method(utilisateurRepository, 'mettreAJourUtilisateur', async () => ({ id: 7 }));

  await utilisateurService.mettreAJourMonProfil(7, { recevoirEmailPlanification: false });

  assert.deepEqual(mettreAJourMock.mock.calls[0].arguments[2], { recevoir_email_planification: false });
});

test('mettreAJourMonProfil combine les deux champs quand les deux sont fournis', async (t) => {
  const bd = {};
  t.mock.method(db, 'obtenirKnex', async () => bd);
  const mettreAJourMock = t.mock.method(utilisateurRepository, 'mettreAJourUtilisateur', async () => ({ id: 7 }));

  await utilisateurService.mettreAJourMonProfil(7, { telephone: '0601020304', recevoirEmailPlanification: true });

  assert.deepEqual(mettreAJourMock.mock.calls[0].arguments[2], {
    telephone: '0601020304',
    recevoir_email_planification: true,
  });
});

// Rôles supplémentaires (bascule de rôle actif, voir authService.changerRoleActif).
const ROLES_TEST = {
  planning: { id: 3, code: 'planning', assignable: true },
  admin: { id: 5, code: 'admin', assignable: true },
  rh: { id: 6, code: 'rh', assignable: true },
  formateur: { id: 4, code: 'formateur', assignable: true },
  recruteur: { id: 9, code: 'recruteur', assignable: false },
};
const bdAvecTransaction = () => ({ transaction: async (rappel) => rappel({}) });

function simulerRepository(t, cible = { id: 7, role_id: 3, role_code: 'planning' }) {
  t.mock.method(utilisateurRepository, 'trouverRoleParCode', async (_bd, code) => ROLES_TEST[code] ?? null);
  t.mock.method(utilisateurRepository, 'trouverUtilisateurParId', async () => cible);
  t.mock.method(utilisateurRepository, 'mettreAJourUtilisateur', async () => cible);
  return {
    remplacer: t.mock.method(utilisateurRepository, 'remplacerRolesSupplementaires', async () => {}),
    retirer: t.mock.method(utilisateurRepository, 'retirerRoleSupplementaire', async () => {}),
  };
}

test('mettreAJourUtilisateur enregistre les rôles supplémentaires, sans le rôle principal ni doublon', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => bdAvecTransaction());
  const { remplacer } = simulerRepository(t);

  await utilisateurService.mettreAJourUtilisateur({ id: 1 }, 7, { rolesSupplementaires: ['rh', 'planning', 'rh', 'formateur'] }, 1);

  assert.deepEqual(remplacer.mock.calls[0].arguments.slice(1), [7, [6, 4]]);
});

test('mettreAJourUtilisateur refuse un rôle supplémentaire non assignable ou système', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => bdAvecTransaction());
  simulerRepository(t);

  await assert.rejects(
    utilisateurService.mettreAJourUtilisateur({ id: 1 }, 7, { rolesSupplementaires: ['recruteur'] }, 1),
    utilisateurService.ErreurUtilisateurInvalide,
  );
  await assert.rejects(
    utilisateurService.mettreAJourUtilisateur({ id: 1 }, 7, { rolesSupplementaires: ['systeme'] }, 1),
    utilisateurService.ErreurUtilisateurInvalide,
  );
});

test('mettreAJourUtilisateur sans liste : un nouveau rôle principal sort des rôles supplémentaires, les autres restent', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => bdAvecTransaction());
  const { remplacer, retirer } = simulerRepository(t);

  await utilisateurService.mettreAJourUtilisateur({ id: 1 }, 7, { roleCode: 'rh' }, 1);

  assert.equal(remplacer.mock.callCount(), 0);
  assert.deepEqual(retirer.mock.calls[0].arguments.slice(1), [7, 6]);
});

test("mettreAJourUtilisateur refuse Admin comme rôle supplémentaire, et tout rôle supplémentaire sur un compte Admin", async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => bdAvecTransaction());
  simulerRepository(t);
  await assert.rejects(
    utilisateurService.mettreAJourUtilisateur({ id: 1 }, 7, { rolesSupplementaires: ['admin'] }, 1),
    utilisateurService.ErreurUtilisateurInvalide,
  );
  await assert.rejects(
    utilisateurService.mettreAJourUtilisateur({ id: 1 }, 7, { roleCode: 'admin', rolesSupplementaires: ['rh'] }, 1),
    utilisateurService.ErreurUtilisateurInvalide,
  );
});

test('mettreAJourUtilisateur : un compte qui devient Admin perd ses rôles supplémentaires', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => bdAvecTransaction());
  const { remplacer } = simulerRepository(t);

  await utilisateurService.mettreAJourUtilisateur({ id: 1 }, 7, { roleCode: 'admin' }, 1);

  assert.deepEqual(remplacer.mock.calls[0].arguments.slice(1), [7, []]);
});
