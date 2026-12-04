const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const dossierRepository = require('../dossier/dossierRepository');
const journalAudit = require('../audit/journalAudit');
const azureOneDriveConnector = require('../../integrations/stockage/azureOneDriveConnector');
const graphCalendarService = require('../../integrations/calendrier/graphCalendarService');
const purgeRepository = require('./purgeRepository');
const purgeService = require('./purgeService');

const ENTITE = { id: 1, code: 'accecit', connecteur_stockage: 'azure_onedrive' };
const CANDIDAT_SANS_VIVIER = { candidatId: 10, regle: 'refus_definitif', dernierContact: '2026-01-05T10:00:00Z' };
const CANDIDAT_RECRUTE = { candidatId: 11, regle: 'recrute', dernierContact: '2016-06-01T10:00:00Z', validationDpae: '2016-05-01T10:00:00Z' };

// Base factice sans connexion ; `ordre` enregistre la séquence des opérations pour vérifier fichiers → base.
function mockerPurge(t, { candidats, pieces = {}, echecFichier = null }) {
  const ordre = [];
  const bd = {};
  bd.transaction = async (fn) => {
    ordre.push('transaction');
    return fn(bd);
  };
  t.mock.method(db, 'obtenirKnex', async () => bd);
  const lister = t.mock.method(purgeRepository, 'listerCandidatsAPurger', async () => candidats);
  t.mock.method(purgeRepository, 'listerReferencesPieces', async (_bd, id) => pieces[id] ?? []);
  t.mock.method(purgeRepository, 'listerDossiersStockage', async (_bd, id) => [{ id: id * 100 }]);
  t.mock.method(purgeRepository, 'archiverPreuvesVivier', async (_trx, id) => ordre.push(`archive ${id}`));
  t.mock.method(purgeRepository, 'mettreEnAttenteEvenementsOutlook', async (_trx, id) => ordre.push(`outlook ${id}`));
  const supprimer = t.mock.method(purgeRepository, 'supprimerCandidat', async (_trx, id) => {
    ordre.push(`suppression ${id}`);
    return { candidats: 1 };
  });
  t.mock.method(dossierRepository, 'trouverUtilisateurSysteme', async () => ({ id: 99 }));
  const fichiers = t.mock.method(azureOneDriveConnector, 'supprimer', async (reference) => {
    if (reference === echecFichier) throw new Error('Graph indisponible');
    ordre.push(`fichier ${reference}`);
  });
  t.mock.method(azureOneDriveConnector, 'supprimerDossierSiVide', async (dossierInfo) => ordre.push(`dossier ${dossierInfo.id}`));
  const audit = t.mock.method(journalAudit, 'enregistrerAction', async () => {});
  t.mock.method(console, 'error', () => {});
  return { ordre, lister, supprimer, fichiers, audit };
}

test('durées de la notice transmises à la sélection', async (t) => {
  const { lister } = mockerPurge(t, { candidats: [] });
  await purgeService.purgerEntite(ENTITE, { reel: true });
  assert.deepEqual(lister.mock.calls[0].arguments[1].durees, {
    recrute: '10 years',
    refusDefinitif: '1 month',
    sansVivier: '1 month',
    vivier: '6 months',
    preuveVivier: '2 years',
    evenementOutlook: '1 year',
    candidatureAbandonnee: '6 months',
  });
});

test('simulation par défaut : liste les éligibles sans rien supprimer', async (t) => {
  const { supprimer, fichiers, audit } = mockerPurge(t, { candidats: [CANDIDAT_SANS_VIVIER], pieces: { 10: ['ref-a'] } });
  const resultat = await purgeService.purgerEntite(ENTITE);
  assert.equal(resultat.reel, false);
  assert.equal(resultat.eligibles, 1);
  assert.equal(resultat.purges, 0);
  assert.equal(supprimer.mock.callCount(), 0);
  assert.equal(fichiers.mock.callCount(), 0);
  assert.equal(audit.mock.callCount(), 0);
});

test('purge réelle : fichiers puis dossiers OneDrive avant la base, preuve vivier et événements Outlook mis de côté avant la suppression', async (t) => {
  const { ordre, audit } = mockerPurge(t, {
    candidats: [CANDIDAT_SANS_VIVIER, CANDIDAT_RECRUTE],
    pieces: { 10: ['ref-a', 'ref-b'] },
  });
  const resultat = await purgeService.purgerEntite(ENTITE, { reel: true });
  assert.deepEqual(ordre, [
    'fichier ref-a',
    'fichier ref-b',
    'dossier 1000',
    'transaction',
    'archive 10',
    'outlook 10',
    'suppression 10',
    'dossier 1100',
    'transaction',
    'archive 11',
    'outlook 11',
    'suppression 11',
  ]);
  assert.equal(resultat.purges, 2);
  const trace = audit.mock.calls[0].arguments[1];
  assert.equal(trace.action, 'purge_rgpd_candidat');
  assert.equal(trace.cibleId, 10);
  assert.equal(trace.utilisateurId, 99);
  assert.equal(trace.donnees.regle, 'refus_definitif');
  assert.equal(trace.donnees.fichiers, 2);
  assert.equal(audit.mock.calls[1].arguments[1].donnees.regle, 'recrute');
});

test('un fichier qui résiste : le candidat reste intact en base (repris au passage suivant), les autres sont purgés', async (t) => {
  const { supprimer } = mockerPurge(t, {
    candidats: [CANDIDAT_SANS_VIVIER, CANDIDAT_RECRUTE],
    pieces: { 10: ['ref-ko'], 11: ['ref-ok'] },
    echecFichier: 'ref-ko',
  });
  const resultat = await purgeService.purgerEntite(ENTITE, { reel: true });
  assert.equal(resultat.echecs, 1);
  assert.equal(resultat.purges, 1);
  assert.deepEqual(
    supprimer.mock.calls.map((appel) => appel.arguments[1]),
    [11],
  );
});

test('preuves vivier : rien n’est supprimé en simulation', async (t) => {
  const supprimer = t.mock.method(purgeRepository, 'supprimerPreuvesVivierExpirees', async () => 3);
  assert.equal(await purgeService.purgerPreuvesVivierExpirees(), 0);
  assert.equal(supprimer.mock.callCount(), 0);
});

function mockerOutlook(t, { echec = null } = {}) {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  const lister = t.mock.method(purgeRepository, 'listerEvenementsOutlookExpires', async () => ({
    enAttente: [{ id: 1, calendrier: 'formation@accecit.com', outlookEventId: 'evt-1' }],
    rendezvous: [{ id: 7, calendrier: 'formation@accecit.com', outlookEventId: 'evt-7' }],
  }));
  const supprimerEvenement = t.mock.method(graphCalendarService, 'supprimerEvenement', async (_calendrier, id) => {
    if (id === echec) throw new Error('Graph indisponible');
  });
  const retirer = t.mock.method(purgeRepository, 'retirerEvenementEnAttente', async () => {});
  const detacher = t.mock.method(purgeRepository, 'detacherEvenementOutlook', async () => {});
  t.mock.method(console, 'error', () => {});
  return { lister, supprimerEvenement, retirer, detacher };
}

test('événements Outlook de plus d’un an : supprimés de l’agenda, puis retirés de la file ou détachés du rendez-vous', async (t) => {
  const { lister, supprimerEvenement, retirer, detacher } = mockerOutlook(t);
  const resultat = await purgeService.purgerEvenementsOutlook({ reel: true });
  assert.equal(lister.mock.calls[0].arguments[1], '1 year');
  assert.deepEqual(
    supprimerEvenement.mock.calls.map((appel) => appel.arguments),
    [
      ['formation@accecit.com', 'evt-1'],
      ['formation@accecit.com', 'evt-7'],
    ],
  );
  assert.deepEqual(retirer.mock.calls[0].arguments[1], 1);
  assert.deepEqual(detacher.mock.calls[0].arguments.slice(1), [7, 'evt-7']);
  assert.deepEqual(resultat, { eligibles: 2, supprimes: 2, echecs: 0 });
});

test('événement Outlook qui résiste : gardé dans la file pour le passage suivant ; simulation sans aucun appel Graph', async (t) => {
  const { supprimerEvenement, retirer } = mockerOutlook(t, { echec: 'evt-1' });
  const resultat = await purgeService.purgerEvenementsOutlook({ reel: true });
  assert.equal(retirer.mock.callCount(), 0);
  assert.equal(resultat.echecs, 1);
  supprimerEvenement.mock.resetCalls();
  const simulation = await purgeService.purgerEvenementsOutlook();
  assert.equal(supprimerEvenement.mock.callCount(), 0);
  assert.equal(simulation.eligibles, 2);
});

function mockerAbandon(t, dossierIds) {
  const bd = { transaction: async (fn) => fn(bd) };
  t.mock.method(db, 'obtenirKnex', async () => bd);
  const lister = t.mock.method(purgeRepository, 'listerDossiersAbandonnes', async () => dossierIds);
  t.mock.method(dossierRepository, 'trouverStatutParCode', async () => ({ id: 17 }));
  t.mock.method(dossierRepository, 'trouverUtilisateurSysteme', async () => ({ id: 99 }));
  const changer = t.mock.method(dossierRepository, 'enregistrerChangementStatut', async () => {});
  const memoriser = t.mock.method(dossierRepository, 'memoriserStatutAvantBlacklist', async () => {});
  const audit = t.mock.method(journalAudit, 'enregistrerAction', async () => {});
  return { lister, changer, memoriser, audit };
}

test('candidatures abandonnées : Inscrit, En attente de pièces, Test non planifié et Test non réalisé sans activité depuis six mois passent en Invalidé', async (t) => {
  const { lister, changer, audit } = mockerAbandon(t, [3, 4]);
  const resultat = await purgeService.invaliderCandidaturesAbandonnees(ENTITE, { reel: true });
  assert.deepEqual(lister.mock.calls[0].arguments[1], {
    entiteId: 1,
    statuts: ['nouveau', 'en_attente_pieces', 'test_non_planifie', 'test_non_realise'],
    duree: '6 months',
  });
  assert.deepEqual(
    changer.mock.calls.map((appel) => [appel.arguments[1].dossierId, appel.arguments[1].statutId, appel.arguments[1].utilisateurId]),
    [
      [3, 17, 99],
      [4, 17, 99],
    ],
  );
  assert.equal(audit.mock.calls[0].arguments[1].action, 'dossier_invalide_sans_activite');
  assert.deepEqual(resultat, { eligibles: 2, invalides: 2, echecs: 0, dossierIds: [3, 4] });
});

test('candidatures abandonnées en simulation : comptées, aucun statut changé', async (t) => {
  const { changer } = mockerAbandon(t, [3]);
  const resultat = await purgeService.invaliderCandidaturesAbandonnees(ENTITE);
  assert.equal(resultat.eligibles, 1);
  assert.equal(changer.mock.callCount(), 0);
});

function mockerRefus(t, dossiers) {
  const mocks = mockerAbandon(t, []);
  const lister = t.mock.method(purgeRepository, 'listerDossiersNonRetenusExpires', async () => dossiers);
  return { ...mocks, lister };
}

test('candidatures non retenues expirées : passent en Refus définitif, statut d’avant mémorisé', async (t) => {
  const { lister, changer, memoriser, audit } = mockerRefus(t, [
    { id: 5, statutId: 30 },
    { id: 6, statutId: 31 },
  ]);
  const resultat = await purgeService.refuserCandidaturesNonRetenues(ENTITE, { reel: true });
  assert.equal(lister.mock.calls[0].arguments[1].durees.sansVivier, '1 month');
  assert.equal(lister.mock.calls[0].arguments[1].durees.vivier, '6 months');
  assert.deepEqual(
    changer.mock.calls.map((appel) => [appel.arguments[1].dossierId, appel.arguments[1].statutId, appel.arguments[1].utilisateurId]),
    [
      [5, 17, 99],
      [6, 17, 99],
    ],
  );
  assert.deepEqual(
    memoriser.mock.calls.map((appel) => appel.arguments[1]),
    [
      { dossierId: 5, statutId: 30 },
      { dossierId: 6, statutId: 31 },
    ],
  );
  assert.equal(audit.mock.calls[0].arguments[1].action, 'dossier_refus_definitif_sans_activite');
  assert.deepEqual(resultat, { eligibles: 2, refuses: 2, echecs: 0, dossierIds: [5, 6] });
});

test('candidatures non retenues en simulation : comptées, aucun statut changé', async (t) => {
  const { changer } = mockerRefus(t, [{ id: 5, statutId: 30 }]);
  const resultat = await purgeService.refuserCandidaturesNonRetenues(ENTITE);
  assert.equal(resultat.eligibles, 1);
  assert.equal(changer.mock.callCount(), 0);
});

test('candidatures abandonnées : le statut d’avant n’est pas mémorisé', async (t) => {
  const { memoriser } = mockerAbandon(t, [3]);
  await purgeService.invaliderCandidaturesAbandonnees(ENTITE, { reel: true });
  assert.equal(memoriser.mock.callCount(), 0);
});
