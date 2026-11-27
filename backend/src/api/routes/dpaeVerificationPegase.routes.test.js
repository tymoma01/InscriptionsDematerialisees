const test = require('node:test');
const assert = require('node:assert/strict');

const demandeDpaeService = require('../../core/dpae/demandeDpaeService');
const pegaseVerificationService = require('../../integrations/pegase/pegaseVerificationService');
const pegaseSalarieService = require('../../integrations/pegase/pegaseSalarieService');
const { PERMISSIONS } = require('../../core/auth/permissions');
const dpaeRouter = require('./dpae.routes');

// Pégase est simulé : aucune requête réelle, aucune base.
function couche(methode, chemin) {
  const trouvee = dpaeRouter.stack.find((c) => c.route && c.route.path === chemin && c.route.methods[methode]);
  assert.ok(trouvee, `route ${methode.toUpperCase()} ${chemin} introuvable`);
  return trouvee.route.stack;
}

function executerGarde(garde, roleCode) {
  const res = { statut: null, status: (code) => ((res.statut = code), res), json: () => res };
  let autorise = false;
  garde({ utilisateur: { id: 1, roleCode } }, res, () => {
    autorise = true;
  });
  return { autorise, statut: res.statut };
}

async function appeler(methode, chemin, { params = {}, body = {}, roleCode = 'rh', entite = { id: 1, code: 'accecit', pegase_actif: true } } = {}) {
  const res = { statut: 200, corps: null };
  res.status = (code) => ((res.statut = code), res);
  res.json = (corps) => ((res.corps = corps), res);
  res.end = () => res;
  let erreur = null;
  await couche(methode, chemin)[1].handle({ params, body, query: {}, entite, utilisateur: { id: 9, roleCode }, ip: '127.0.0.1' }, res, (e) => {
    erreur = e;
  });
  return { res, erreur };
}

test('droits : dpaeTraitementRh (RH, Admin) ; la permission de vérification depuis le formulaire n’existe plus', () => {
  assert.deepEqual([...PERMISSIONS.dpaeTraitementRh].sort(), ['admin', 'rh']);
  assert.equal(PERMISSIONS.dpaePegaseVerification, undefined);
});

test('aucune route de vérification Pégase hors validation', () => {
  assert.equal(dpaeRouter.stack.some((c) => c.route && c.route.path === '/pegase/verifier'), false);
});

test('PATCH /:id/valider : correspondance -> 409 avec le code et la liste ; le choix « Annuler » n’appelle jamais la validation', async (t) => {
  t.mock.method(pegaseVerificationService, 'preparerValidation', async () => {
    throw new pegaseVerificationService.ErreurChoixPegaseRequis({
      code: 'pegase_correspondance',
      message: 'Un salarié identique existe déjà dans Pégase.',
      base: 'hotellerie',
      libelleBase: 'Hôtellerie',
      correspondances: [{ id: '900' }],
    });
  });
  const valider = t.mock.method(demandeDpaeService, 'valider', async () => {});
  const { res } = await appeler('patch', '/:id/valider', { params: { id: '7' }, body: { version: 3 } });
  assert.equal(res.statut, 409);
  assert.equal(res.corps.code, 'pegase_correspondance');
  assert.deepEqual(res.corps.correspondances, [{ id: '900' }]);
  assert.equal(valider.mock.calls.length, 0);
});

test('PATCH /:id/valider : le choix de la RH est transmis à la vérification, puis la validation a lieu comme avant', async (t) => {
  const preparer = t.mock.method(pegaseVerificationService, 'preparerValidation', async () => {});
  const valider = t.mock.method(demandeDpaeService, 'valider', async () => {});
  const { res } = await appeler('patch', '/:id/valider', { params: { id: '7' }, body: { version: 3, choixPegase: { action: 'utiliser', pegasePersonnelId: '900' } } });
  assert.equal(res.statut, 204);
  assert.deepEqual(preparer.mock.calls[0].arguments[2].choix, { action: 'utiliser', pegasePersonnelId: '900' });
  assert.deepEqual(valider.mock.calls[0].arguments.slice(1), [7, 9, { version: 3, adresseIp: '127.0.0.1', roleCode: 'rh' }]);
});

test('PATCH /:id/valider : choix inconnu refusé (400), rien n’est validé', async (t) => {
  t.mock.method(pegaseVerificationService, 'preparerValidation', async () => {});
  const valider = t.mock.method(demandeDpaeService, 'valider', async () => {});
  const { res } = await appeler('patch', '/:id/valider', { params: { id: '7' }, body: { version: 3, choixPegase: { action: 'forcer_tout' } } });
  assert.equal(res.statut, 400);
  assert.equal(valider.mock.calls.length, 0);
});

test('PATCH /:id/valider : garde inchangée (RH et Admin seulement)', () => {
  const garde = couche('patch', '/:id/valider')[0].handle;
  for (const roleCode of ['rh', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['planning', 'planning_tertiaire', 'inspecteur_hotellerie']) assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
});

test('GET /:id : la fiche ne porte plus de vérification issue du formulaire', async (t) => {
  t.mock.method(demandeDpaeService, 'obtenirDemande', async () => ({ id: 7, statut: 'envoyee', demandeur_id: 9 }));
  t.mock.method(demandeDpaeService, 'verifierEntiteAccessible', () => {});
  t.mock.method(demandeDpaeService, 'peutConsulterDemande', () => true);
  t.mock.method(pegaseSalarieService, 'suiviPourDemande', async () => null);
  const { res } = await appeler('get', '/:id', { params: { id: '7' } });
  assert.equal(res.corps.verificationPegase, undefined);
});
