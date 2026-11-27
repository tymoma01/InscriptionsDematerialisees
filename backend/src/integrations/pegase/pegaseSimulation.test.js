const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const demandeDpaeRepository = require('../../core/dpae/demandeDpaeRepository');
const notesDemandeDpaeRepository = require('../../core/dpae/notesDemandeDpaeRepository');
const journalAudit = require('../../core/audit/journalAudit');
const pegaseClient = require('./pegaseClient');
const pegaseSalarieRepository = require('./pegaseSalarieRepository');
const pegaseVerificationRepository = require('./pegaseVerificationRepository');
const pegaseVerificationService = require('./pegaseVerificationService');

// Mode simulé : jamais de vraie requête (fetch interdit), jamais de jeton Key Vault.
async function avecSimulation(valeur, nodeEnv, corps) {
  const avant = { simulation: process.env.PEGASE_SIMULATION, nodeEnv: process.env.NODE_ENV };
  if (valeur === undefined) delete process.env.PEGASE_SIMULATION;
  else process.env.PEGASE_SIMULATION = valeur;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
  try {
    return await corps();
  } finally {
    if (avant.simulation === undefined) delete process.env.PEGASE_SIMULATION;
    else process.env.PEGASE_SIMULATION = avant.simulation;
    if (avant.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = avant.nodeEnv;
  }
}

const BASE_HOTELLERIE = { code: 'hotellerie', secret: 'pegase-token', agence: '1', code_type_document: 'DS1' };
const BASE_TERTIAIRE = { code: 'tertiaire', secret: 'pegase-token-tertiaire', agence: '1', code_type_document: 'AGE' };

test('inactif par défaut et avec une autre valeur que « true »', async () => {
  const simulation = require('./pegaseSimulation');
  for (const valeur of [undefined, '', 'false', '1']) await avecSimulation(valeur, 'development', async () => assert.equal(simulation.simulationActive(), false));
});

test('refusé en production : PEGASE_SIMULATION=true + NODE_ENV=production -> erreur, aucune simulation', async () => {
  await avecSimulation('true', 'production', async () => {
    assert.throws(() => require('./pegaseSimulation').simulationActive(), /interdit en production/);
    await assert.rejects(() => pegaseClient.ouvrirSession(BASE_HOTELLERIE), /interdit en production/);
  });
});

test('client simulé : aucune requête réelle ni jeton, salariés fictifs par base, création et pièces simulées', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('requête réelle interdite');
  });
  await avecSimulation('true', 'development', async () => {
    const hotellerie = await pegaseClient.listerSalaries(await pegaseClient.ouvrirSession(BASE_HOTELLERIE));
    assert.deepEqual(hotellerie.map((salarie) => salarie.nom), ['DUPONT', '# F/VDC SOPHIE MARTIN', 'MARTIN']);
    const tertiaire = await pegaseClient.listerSalaries(await pegaseClient.ouvrirSession(BASE_TERTIAIRE));
    assert.deepEqual(tertiaire.map((salarie) => salarie.nom), ['LEFEBVRE']);

    const session = await pegaseClient.ouvrirSession(BASE_HOTELLERIE);
    const id = await pegaseClient.creerSalarie(session, { nom: 'X' });
    assert.match(id, /^99\d{4}$/);
    await pegaseClient.ajouterDocument(session, { personnelId: id, nomFichier: 'a.pdf', contenu: Buffer.from('x'), libelle: 'RIB', codeTypeDocument: 'DS1' });
    await assert.rejects(() => pegaseClient.ouvrirSession(BASE_HOTELLERIE, { identite: { nom: 'Panne', prenom: 'Léa' } }), /indisponible/);
  });
  assert.equal(fetchMock.mock.calls.length, 0);
});

const enregistrees = [];
// Vérification de bout en bout avec le client simulé (seules la base et le journal sont simulés).
function preparerVerification(t) {
  t.mock.method(db, 'obtenirKnex', async () => ({ transaction: async (rappel) => rappel({}) }));
  t.mock.method(demandeDpaeRepository, 'trouverDemandeParId', async () => null);
  enregistrees.length = 0;
  t.mock.method(pegaseSalarieRepository, 'trouverSuivi', async () => null);
  t.mock.method(pegaseVerificationRepository, 'enregistrerVerification', async (_bd, ligne) => {
    enregistrees.push(ligne);
    return { id: 1, date_verification: new Date() };
  });
  t.mock.method(pegaseVerificationRepository, 'trouverDerniereVerification', async () => null);
  t.mock.method(notesDemandeDpaeRepository, 'ajouterNote', async () => 1);
  t.mock.method(journalAudit, 'enregistrerAction', async () => {});
}
const ENTITE = {
  id: 1,
  pegase_actif: true,
  pegase_config: { bases: { hotellerie: { secret: 'pegase-token', agence: '1', code_type_document: 'DS1' }, tertiaire: { secret: 'pegase-token-tertiaire', agence: '1', code_type_document: 'AGE' } } },
};
// Vérification de validation : le résultat est lu dans l'enregistrement conservé (résultat, base, fiches).
const verifier = async (nom, prenom, division = 'hotellerie') => {
  const demande = { id: 42, version: 1, statut: 'envoyee', type_demande: 'nouvelle_embauche', salarie_deja_employe: false, salarie_nom: nom, salarie_prenom: prenom, candidat_id: null, division };
  demandeDpaeRepository.trouverDemandeParId.mock.mockImplementation(async () => demande);
  enregistrees.length = 0;
  try {
    await pegaseVerificationService.preparerValidation(ENTITE, 42, { version: 1, utilisateurId: 5, adresseIp: 'x' });
  } catch (erreur) {
    if (!(erreur instanceof pegaseVerificationService.ErreurChoixPegaseRequis)) throw erreur;
  }
  const { resultat, base, correspondances } = enregistrees[0];
  return { resultat, base, correspondances };
};

test('scénarios à l’écran : aucun salarié, salarié trouvé, fiche « # F/VDC … » + homonyme, indisponible, base Tertiaire', async (t) => {
  preparerVerification(t);
  await avecSimulation('true', 'development', async () => {
    assert.equal((await verifier('Nouveau', 'Test')).resultat, 'aucun');

    const camille = await verifier('Dupont', 'Camille');
    assert.equal(camille.resultat, 'trouve');
    assert.equal(camille.correspondances.length, 1);

    const sophie = await verifier('Martin', 'Sophie');
    assert.equal(sophie.correspondances.length, 2);
    assert.ok(sophie.correspondances.some((fiche) => fiche.nom === '# F/VDC SOPHIE MARTIN'));

    const panne = await verifier('Panne', 'Léa');
    assert.equal(panne.resultat, 'indisponible');

    assert.equal((await verifier('Lefebvre', 'Karim', 'hotellerie')).resultat, 'aucun');
    const karim = await verifier('Lefebvre', 'Karim', 'tertiaire');
    assert.equal(karim.resultat, 'trouve');
    assert.equal(karim.base, 'tertiaire');
  });
});
