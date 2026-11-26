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

test('droits : dpaePegaseVerification = mêmes rôles que dpaeCreation et dpaeModification ; dpaeTraitementRh inchangé (RH, Admin)', () => {
  assert.deepEqual([...PERMISSIONS.dpaePegaseVerification].sort(), [...PERMISSIONS.dpaeCreation].sort());
  assert.deepEqual([...PERMISSIONS.dpaePegaseVerification].sort(), [...PERMISSIONS.dpaeModification].sort());
  assert.deepEqual([...PERMISSIONS.dpaeTraitementRh].sort(), ['admin', 'rh']);
});

test('POST /pegase/verifier : réservé aux rôles qui créent ou modifient une DPAE ; RH, Accueil/Coordination et Formateur refusés', () => {
  const garde = couche('post', '/pegase/verifier')[0].handle;
  for (const roleCode of ['planning', 'planning_tertiaire', 'admin', 'inspecteur_hotellerie', 'inspecteur']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['rh', 'accueil_coordination', 'formateur']) assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
});

test('POST /pegase/verifier : identité obligatoire (400) ; la division d’un rôle du Tertiaire est imposée', async (t) => {
  const verifier = t.mock.method(pegaseVerificationService, 'verifierDepuisFormulaire', async () => ({ resultat: 'aucun', correspondances: [] }));
  let { res } = await appeler('post', '/pegase/verifier', { roleCode: 'planning', body: { salarieNom: 'Martin', division: 'hotellerie' } });
  assert.equal(res.statut, 400);
  assert.equal(verifier.mock.calls.length, 0);

  ({ res } = await appeler('post', '/pegase/verifier', { roleCode: 'planning_tertiaire', body: { salarieNom: 'Martin', salariePrenom: 'Julie', division: 'hotellerie' } }));
  assert.equal(res.statut, 200);
  assert.equal(verifier.mock.calls[0].arguments[1].division, 'tertiaire');
  assert.equal(verifier.mock.calls[0].arguments[1].utilisateurId, 9);
});

test('POST /pegase/verifier : requête sans entité refusée (400, message clair), aucune vérification', async (t) => {
  const verifier = t.mock.method(pegaseVerificationService, 'verifierDepuisFormulaire', async () => ({}));
  for (const division of [undefined, '', 'autre']) {
    const { res } = await appeler('post', '/pegase/verifier', { roleCode: 'planning', body: { salarieNom: 'Martin', salariePrenom: 'Julie', division } });
    assert.equal(res.statut, 400, String(division));
    assert.match(res.corps.erreur, /Entité de la demande manquante/);
  }
  assert.equal(verifier.mock.calls.length, 0);
});

test('POST /pegase/verifier : en modification, seul celui qui peut modifier la demande peut la vérifier', async (t) => {
  t.mock.method(demandeDpaeService, 'obtenirDemande', async () => ({ id: 7, demandeur_id: 3, division: 'hotellerie' }));
  t.mock.method(demandeDpaeService, 'verifierEntiteAccessible', () => {});
  t.mock.method(demandeDpaeService, 'peutModifierDemande', () => false);
  const verifier = t.mock.method(pegaseVerificationService, 'verifierDepuisFormulaire', async () => ({}));
  const { res } = await appeler('post', '/pegase/verifier', { roleCode: 'inspecteur_hotellerie', body: { salarieNom: 'Martin', salariePrenom: 'Julie', division: 'hotellerie', demandeId: 7 } });
  assert.equal(res.statut, 403);
  assert.equal(verifier.mock.calls.length, 0);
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

test('GET /:id : la dernière vérification Pégase est jointe à la fiche', async (t) => {
  t.mock.method(demandeDpaeService, 'obtenirDemande', async () => ({ id: 7, statut: 'envoyee', demandeur_id: 9 }));
  t.mock.method(demandeDpaeService, 'verifierEntiteAccessible', () => {});
  t.mock.method(demandeDpaeService, 'peutConsulterDemande', () => true);
  t.mock.method(pegaseSalarieService, 'suiviPourDemande', async () => null);
  t.mock.method(pegaseVerificationService, 'derniereVerificationPourDemande', async () => ({ resultat: 'trouve', correspondances: [{ id: '900' }] }));
  const { res } = await appeler('get', '/:id', { params: { id: '7' } });
  assert.equal(res.corps.verificationPegase.resultat, 'trouve');
});

test('POST / et PUT /:id : la vérification du formulaire est rattachée après l’enregistrement, sans jamais le faire échouer', async (t) => {
  const appliquer = t.mock.method(pegaseVerificationService, 'appliquerApresEnregistrement', async () => {
    throw new Error('incident');
  });
  t.mock.method(demandeDpaeService, 'modifierDemande', async () => ({ statut: 'envoyee', version: 4, noteEnregistree: true }));
  const corps = {
    typeDemande: 'nouvelle_embauche', salarieNom: 'Martin', salariePrenom: 'Léa', salarieDejaEmploye: true, sitesAffectationIds: [10], poste: 'equipier',
    typeContrat: 'cdi', dateDebut: '2026-10-12', verifBesoinHotel: true, verifTousJoursInclus: true, verifNonPlanification: true,
    version: 3, noteModification: 'Correction', verificationPegaseId: 12, pegasePersonnelIdChoisi: '900',
  };
  const { res } = await appeler('put', '/:id', { params: { id: '7' }, body: corps, roleCode: 'planning' });
  assert.equal(res.statut, 200);
  assert.deepEqual(appliquer.mock.calls[0].arguments.slice(1), [7, { utilisateurId: 9, adresseIp: '127.0.0.1', verificationId: 12, pegasePersonnelId: '900' }]);
});
