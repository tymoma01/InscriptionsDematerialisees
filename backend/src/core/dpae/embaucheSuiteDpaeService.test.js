const test = require('node:test');
const assert = require('node:assert/strict');

const dossierRepository = require('../dossier/dossierRepository');
const informationsPiecesRepository = require('../dossier/informationsPiecesRepository');
const notesDossierRepository = require('../dossier/notesDossierRepository');
const workflowEngine = require('../workflow/workflowEngine');
const journalAudit = require('../audit/journalAudit');
const demandeDpaeRepository = require('./demandeDpaeRepository');
const embaucheSuiteDpaeService = require('./embaucheSuiteDpaeService');

const ENTITE = { id: 1, code: 'accecit' };
const DEMANDE = { id: 12, type_demande: 'nouvelle_embauche', candidat_id: 7, date_debut: '2026-12-01' };
const PARAMETRES = { utilisateurId: 8, roleCode: 'rh', adresseIp: '127.0.0.1', maintenant: new Date(2026, 10, 27) };
const TRX = { id: 'trx' };

function preparer(t, { dateEmbaucheExistante = null, statut = 'valide_pret_embauche', libelle = 'Validé - prêt à l’embauche', pieces = {}, dossierLie = { id: 99 }, rendezvous = [] } = {}) {
  const etat = { notes: [], audits: [], moteur: [], forcages: [], dates: [] };
  t.mock.method(dossierRepository, 'trouverDernierDossierIdParCandidat', async () => dossierLie);
  t.mock.method(dossierRepository, 'trouverDossierAvecStatutParId', async () => ({ id: 99, statut_code: statut, statut_libelle: libelle, date_embauche: dateEmbaucheExistante }));
  t.mock.method(dossierRepository, 'mettreAJourDateEmbauche', async (_trx, ligne) => etat.dates.push(ligne));
  t.mock.method(informationsPiecesRepository, 'trouverParDossierId', async () => ({ pieceIdentiteACompleter: false, ribACompleter: false, ...pieces }));
  t.mock.method(demandeDpaeRepository, 'trouverUtilisateurAvecRole', async () => ({ prenom: 'Awa', nom: 'Diallo' }));
  t.mock.method(notesDossierRepository, 'ajouterNote', async (_trx, note) => etat.notes.push(note.contenu));
  t.mock.method(journalAudit, 'enregistrerAction', async (_trx, ligne) => etat.audits.push(ligne));
  t.mock.method(workflowEngine, 'appliquerTransition', async (_entite, parametres, trx) => {
    etat.moteur.push({ parametres, trx });
    return {};
  });
  t.mock.method(workflowEngine, 'forcerStatut', async (_entite, parametres, trx) => {
    etat.forcages.push({ parametres, trx });
    return { rendezvousNeutralises: rendezvous, motifNeutralisationCode: 'neutralise_par_forcage' };
  });
  return etat;
}

const lancer = (demande = DEMANDE) => embaucheSuiteDpaeService.marquerEmbaucheSuiteDpae(TRX, ENTITE, { demande, ...PARAMETRES });

test('prêt à l’embauche, pièces complètes : par le moteur, dans la transaction, avec date, note et audit', async (t) => {
  const etat = preparer(t);
  assert.deepEqual(await lancer(), { mode: 'moteur', dossierId: 99 });
  assert.equal(etat.moteur.length, 1);
  assert.equal(etat.moteur[0].trx, TRX);
  assert.equal(etat.moteur[0].parametres.codeAction, 'marquer_embauche');
  assert.equal(etat.moteur[0].parametres.ignorerControleRole, true);
  assert.equal(etat.forcages.length, 0);
  assert.deepEqual(etat.dates, [{ dossierId: 99, dateEmbauche: '2026-12-01' }]);
  assert.equal(etat.notes[0], 'Embauché suite à la validation de la DPAE n° 12 (Nouvelle embauche) par Awa Diallo le 27/11/2026.');
  assert.equal(etat.audits[0].action, 'dossier_embauche_suite_dpae');
  assert.equal(etat.audits[0].utilisateurId, 8);
  assert.equal(etat.audits[0].donnees.mode, 'moteur');
});

test('autre statut (test planifié) : passage forcé, statut précédent dans la note, même transaction', async (t) => {
  const etat = preparer(t, { statut: 'test_planifie', libelle: 'Test planifié' });
  assert.equal((await lancer()).mode, 'force');
  assert.equal(etat.moteur.length, 0);
  assert.equal(etat.forcages[0].trx, TRX);
  assert.equal(etat.forcages[0].parametres.statutCode, 'embauche');
  assert.equal(etat.forcages[0].parametres.dateEmbauche, '2026-12-01');
  assert.match(etat.notes[0], /\(statut précédent : Test planifié, passage forcé\)\.$/);
  assert.equal(etat.audits.at(-1).donnees.mode, 'force');
  assert.equal(etat.audits.at(-1).donnees.statutAvant, 'test_planifie');
});

test('pièces à compléter : passage forcé, même depuis « prêt à l’embauche », et la note le mentionne', async (t) => {
  const etat = preparer(t, { pieces: { ribACompleter: true } });
  assert.equal((await lancer()).mode, 'force');
  assert.equal(etat.moteur.length, 0);
  assert.match(etat.notes[0], /informations à compléter : RIB/);
  assert.deepEqual(etat.audits.at(-1).donnees.piecesACompleter, ['RIB']);
});

test('rendez-vous neutralisés par le forçage : une ligne d’audit chacun', async (t) => {
  const etat = preparer(t, { statut: 'test_planifie', rendezvous: [{ id: 5, statutAvant: 'prevu' }] });
  await lancer();
  assert.ok(etat.audits.some((audit) => audit.action === 'rendezvous_neutralise_force' && audit.cibleId === 5));
});

test('date de début absente : date du jour, signalée dans la note', async (t) => {
  const etat = preparer(t);
  await lancer({ ...DEMANDE, date_debut: null });
  assert.deepEqual(etat.dates, [{ dossierId: 99, dateEmbauche: '2026-11-27' }]);
  assert.match(etat.notes[0], /date du jour, date de début de la DPAE absente/);
  assert.equal(etat.audits[0].donnees.dateEmbaucheParDefaut, true);
});

test('date de début reçue comme Date : lue en date locale', async (t) => {
  const etat = preparer(t);
  await lancer({ ...DEMANDE, date_debut: new Date(2026, 11, 1) });
  assert.equal(etat.dates[0].dateEmbauche, '2026-12-01');
});

test('déjà Embauché : rien (ni statut, ni note, ni audit)', async (t) => {
  const etat = preparer(t, { statut: 'embauche', libelle: 'Embauché' });
  assert.equal(await lancer(), null);
  assert.deepEqual([etat.moteur.length, etat.forcages.length, etat.notes.length, etat.audits.length], [0, 0, 0, 0]);
});

test('Refus définitif : statut inchangé, note explicative', async (t) => {
  const etat = preparer(t, { statut: 'blackliste', libelle: 'Refus définitif' });
  assert.equal((await lancer()).mode, 'inchange');
  assert.equal(etat.moteur.length + etat.forcages.length, 0);
  assert.match(etat.notes[0], /^Statut non passé en Embauché : dossier en refus définitif/);
});

test('avenant lié à un dossier « prêt à l’embauche » : Embauché par le moteur, type de DPAE dans la note', async (t) => {
  const etat = preparer(t);
  assert.equal((await lancer({ ...DEMANDE, type_demande: 'changement_horaires_affectation' })).mode, 'moteur');
  assert.match(etat.notes[0], /DPAE n° 12 \(Avenant\)/);
  assert.equal(etat.audits[0].donnees.typeDemande, 'changement_horaires_affectation');
});

test('avenant lié à un dossier déjà Embauché : rien, date d’embauche conservée', async (t) => {
  const etat = preparer(t, { statut: 'embauche', libelle: 'Embauché', dateEmbaucheExistante: '2026-09-01' });
  assert.equal(await lancer({ ...DEMANDE, type_demande: 'changement_horaires_affectation' }), null);
  assert.deepEqual([etat.moteur.length, etat.forcages.length, etat.dates.length, etat.notes.length, etat.audits.length], [0, 0, 0, 0, 0]);
});

test('prolongation liée à un dossier « Test planifié » : passage forcé', async (t) => {
  const etat = preparer(t, { statut: 'test_planifie', libelle: 'Test planifié' });
  assert.equal((await lancer({ ...DEMANDE, type_demande: 'prolongation' })).mode, 'force');
  assert.match(etat.notes[0], /\(Prolongation\).*statut précédent : Test planifié, passage forcé/);
});

test('tout type de DPAE est concerné (passage CDI, ajout/retrait de jours)', async (t) => {
  preparer(t);
  for (const type of ['passage_cdi', 'ajout_retrait_jours']) assert.equal((await lancer({ ...DEMANDE, type_demande: type })).mode, 'moteur');
});

test('date d’embauche déjà enregistrée : jamais écrasée (moteur comme forçage), signalée dans la note', async (t) => {
  let etat = preparer(t, { dateEmbaucheExistante: '2026-09-01' });
  await lancer();
  assert.equal(etat.dates.length, 0);
  assert.match(etat.notes[0], /date d'embauche déjà enregistrée, conservée/);
  t.mock.restoreAll();
  etat = preparer(t, { statut: 'test_planifie', dateEmbaucheExistante: new Date(2026, 8, 1) });
  await lancer();
  assert.equal(etat.forcages[0].parametres.dateEmbauche, '2026-09-01');
});

test('DPAE sans dossier candidat lié (ou candidat sans dossier) : aucun changement', async (t) => {
  const etat = preparer(t);
  assert.equal(await lancer({ ...DEMANDE, candidat_id: null }), null);
  t.mock.method(dossierRepository, 'trouverDernierDossierIdParCandidat', async () => undefined);
  assert.equal(await lancer(), null);
  assert.deepEqual([etat.moteur.length, etat.forcages.length, etat.notes.length], [0, 0, 0]);
});

// `ignorerControleRole` saute le contrôle du rôle : il ne doit jamais venir d'une requête HTTP.
test('ignorerControleRole : seul embaucheSuiteDpaeService l’active ; aucune route ni service HTTP ne le transmet', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const racine = path.join(__dirname, '..', '..');
  const fichiers = [];
  (function parcourir(dossier) {
    for (const entree of fs.readdirSync(dossier, { withFileTypes: true })) {
      const chemin = path.join(dossier, entree.name);
      if (entree.isDirectory()) parcourir(chemin);
      else if (chemin.endsWith('.js') && !chemin.endsWith('.test.js')) fichiers.push(chemin);
    }
  })(racine);
  const utilisateurs = fichiers.filter((chemin) => fs.readFileSync(chemin, 'utf8').includes('ignorerControleRole')).map((chemin) => path.relative(racine, chemin));
  assert.deepEqual(utilisateurs.sort(), ['core/dpae/embaucheSuiteDpaeService.js', 'core/workflow/workflowEngine.js']);
});

test('ignorerControleRole : seule la valeur true le déclenche (une chaîne venue d’un client ne suffit pas)', async (t) => {
  const workflowRepository = require('../workflow/workflowRepository');
  t.mock.method(dossierRepository, 'trouverDossierParId', async () => ({ statut_id: 1 }));
  t.mock.method(workflowRepository, 'trouverTransition', async () => ({ id: 3 }));
  t.mock.method(workflowRepository, 'transitionAutoriseePourRole', async () => false);
  await assert.rejects(
    workflowEngine.appliquerTransition(ENTITE, { dossierId: 99, codeAction: 'marquer_embauche', commentaire: 'x', utilisateurId: 8, roleCode: 'rh', ignorerControleRole: 'true' }, TRX),
    /non autorisé/,
  );
});

test('erreur du moteur : propagée (la validation sera annulée), aucune note ni audit', async (t) => {
  const etat = preparer(t);
  t.mock.method(workflowEngine, 'appliquerTransition', async () => {
    throw new Error('échec moteur');
  });
  await assert.rejects(lancer(), /échec moteur/);
  assert.equal(etat.notes.length, 0);
  assert.equal(etat.audits.length, 0);
});
