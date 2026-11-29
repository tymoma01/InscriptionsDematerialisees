const test = require('node:test');
const assert = require('node:assert/strict');
const knex = require('knex');

const db = require('../../db/knex');
const journalAudit = require('../audit/journalAudit');
const notificationService = require('../notifications/notificationService');
const { PERMISSIONS, aPermission } = require('../auth/permissions');
const demandeDpaeRepository = require('./demandeDpaeRepository');
const notesDemandeDpaeRepository = require('./notesDemandeDpaeRepository');
const { mockerUtilisateurs } = require('./utilisateursDpaeFactices');
const demandeDpaeService = require('./demandeDpaeService');
const statutsDpae = require('./statutsDpae');

// « DPAE traitée » (Validée -> Traitée, RH et Admin) et retour « Repasser en Validée » (Admin seulement).
const ENTITE = { id: 1, code: 'accecit' };
const DEMANDEUR_ID = 16;
const RH_ID = 3;
const VERSION = 4;

const demande = (statut) => ({
  id: 7, entite_id: 1, demandeur_id: DEMANDEUR_ID, statut, version: VERSION, date_envoi_rh: new Date('2026-10-01T10:00:00Z'), salarie_nom: 'Martin', salarie_prenom: 'Sophie',
});

function mockerBase(t, demandeLue) {
  const etat = { ecritures: [] };
  t.mock.method(db, 'obtenirKnex', async () => ({
    transaction: async (callback) => {
      const trx = { ecritures: [] };
      const resultat = await callback(trx);
      etat.ecritures.push(...trx.ecritures);
      return resultat;
    },
  }));
  t.mock.method(demandeDpaeRepository, 'trouverDemandeParId', async () => demandeLue);
  mockerUtilisateurs(t);
  t.mock.method(demandeDpaeRepository, 'listerIdsUtilisateursActifsParRole', async () => []);
  const traiteeMock = t.mock.method(demandeDpaeRepository, 'marquerDpaeTraitee', async (trx, id, parametres) => {
    trx.ecritures.push(['traitee', id, parametres]);
    return 1;
  });
  const retourMock = t.mock.method(demandeDpaeRepository, 'repasserEnValidee', async (trx, id, parametres) => {
    trx.ecritures.push(['retour', id, parametres]);
    return 1;
  });
  const noteMock = t.mock.method(notesDemandeDpaeRepository, 'ajouterNote', async (trx, note) => {
    trx.ecritures.push(['note', note]);
    return 55;
  });
  const auditMock = t.mock.method(journalAudit, 'enregistrerAction', async (trx, entree) => {
    trx.ecritures.push(['audit', entree]);
  });
  const notificationsMock = t.mock.method(notificationService, 'creerNotifications', async (trx, notifications) => {
    trx.ecritures.push(['notifications', notifications]);
  });
  return { etat, traiteeMock, retourMock, noteMock, auditMock, notificationsMock };
}

const traiter = (roleCode = 'rh', utilisateurId = RH_ID) => demandeDpaeService.traiter(ENTITE, 7, utilisateurId, { version: VERSION, adresseIp: '10.0.0.1', roleCode });
const repasser = (roleCode = 'admin', utilisateurId = 1) => demandeDpaeService.repasserEnValidee(ENTITE, 7, utilisateurId, { version: VERSION, adresseIp: '10.0.0.1', roleCode });

test('SQL : le traitement pose date et auteur sans toucher à la décision ; le retour les efface', () => {
  const bd = knex({ client: 'pg' });
  const traitement = demandeDpaeRepository.marquerDpaeTraitee(bd, 7, { statutDepart: 'validee', version: 4, statut: 'traitee', utilisateurId: 3 }).toSQL();
  assert.match(traitement.sql, /"traitee_par_utilisateur_id" = \?/);
  assert.match(traitement.sql, /"date_traitee" = CURRENT_TIMESTAMP|"date_traitee" = now\(\)/i);
  assert.doesNotMatch(traitement.sql, /date_traitement|traite_par_utilisateur_id/);
  assert.match(traitement.sql, /where "id" = \? and "statut" = \? and "version" = \?$/);
  const retour = demandeDpaeRepository.repasserEnValidee(bd, 7, { statutDepart: 'traitee', version: 5, statut: 'validee' }).toSQL();
  assert.match(retour.sql, /"traitee_par_utilisateur_id" = \?/);
  assert.match(retour.sql, /"date_traitee" = \?/);
  assert.doesNotMatch(retour.sql, /date_traitement/);
  assert.equal(retour.bindings.filter((valeur) => valeur === null).length, 2);
});

test('« Traitée » : après « Validée », seule transition depuis « Validée », aucune modification possible', () => {
  assert.deepEqual(statutsDpae.CODES_STATUTS_DPAE.slice(4, 6), ['validee', 'traitee']);
  assert.deepEqual(statutsDpae.TRANSITIONS.filter(({ de }) => de === 'validee').map(({ action }) => action), ['traiter']);
  assert.deepEqual(statutsDpae.TRANSITIONS.filter(({ de }) => de === 'traitee').map(({ action }) => action), ['repasser_validee']);
  assert.equal(statutsDpae.trouverTransition(statutsDpae.ACTION_MODIFIER, 'traitee'), undefined);
  for (const statut of statutsDpae.CODES_STATUTS_DPAE.filter((code) => code !== 'validee')) {
    assert.equal(statutsDpae.trouverTransition(statutsDpae.ACTION_TRAITER, statut), undefined, statut);
  }
  // Ni « traitée » ni son retour ne font de « Validée » ou « Traitée » des statuts à décider.
  assert.deepEqual([...statutsDpae.STATUTS_A_DECIDER], ['a_valider_planning', 'renvoyee_inspecteur', 'envoyee', 'en_attente']);
});

test('droits : traiter = RH et Admin (y compris RH en rôle supplémentaire) ; retour = Admin seul', () => {
  assert.equal(statutsDpae.permissionPourAction(statutsDpae.ACTION_TRAITER), 'dpaeTraitementRh');
  assert.equal(statutsDpae.permissionPourAction(statutsDpae.ACTION_REPASSER_VALIDEE), 'dpaeRetourValidee');
  assert.deepEqual([...PERMISSIONS.dpaeTraitementRh].sort(), ['admin', 'rh']);
  assert.deepEqual([...PERMISSIONS.dpaeRetourValidee], ['admin']);
  assert.equal(aPermission(['planning', 'rh'], 'dpaeTraitementRh'), true);
  assert.equal(aPermission(['planning', 'rh'], 'dpaeRetourValidee'), false);
  for (const roleCode of ['planning', 'planning_tertiaire', 'inspecteur_hotellerie', 'inspecteur', 'accueil_coordination', 'formateur']) {
    assert.equal(aPermission(roleCode, 'dpaeTraitementRh'), false, roleCode);
  }
});

test('traiter depuis « Validée » : date et auteur, note automatique, audit, notification du demandeur seulement', async (t) => {
  const { etat, traiteeMock, noteMock, auditMock, notificationsMock } = mockerBase(t, demande('validee'));
  await traiter();
  assert.deepEqual(traiteeMock.mock.calls[0].arguments.slice(1), [7, { statutDepart: 'validee', version: VERSION, statut: 'traitee', utilisateurId: RH_ID }]);
  assert.equal(noteMock.mock.calls[0].arguments[1].demandeId, 7);
  assert.equal(noteMock.mock.calls[0].arguments[1].auteurId, RH_ID);
  assert.match(noteMock.mock.calls[0].arguments[1].contenu, /DPAE marquée comme traitée par Alice DURAND3/);
  const actions = auditMock.mock.calls.map((appel) => appel.arguments[1].action);
  assert.deepEqual(actions, ['note_demande_dpae_creation', 'demande_dpae_traitee']);
  const audit = auditMock.mock.calls[1].arguments[1];
  assert.deepEqual({ tableCible: audit.tableCible, cibleId: audit.cibleId, utilisateurId: audit.utilisateurId, adresseIp: audit.adresseIp }, { tableCible: 'demandes_dpae', cibleId: 7, utilisateurId: RH_ID, adresseIp: '10.0.0.1' });
  const notifications = notificationsMock.mock.calls[0].arguments[1];
  assert.deepEqual(notifications.map((n) => n.utilisateurId), [DEMANDEUR_ID]);
  assert.equal(notifications[0].type, 'demande_dpae_traitee');
  assert.equal(notifications[0].lien, '/rh/dpae/7');
  assert.match(notifications[0].message, /traitée/);
  assert.deepEqual(etat.ecritures.map(([type]) => type), ['traitee', 'note', 'audit', 'audit', 'notifications']);
});

test('traiter : jamais d’effet sur le dossier candidat ni sur Pégase (aucune autre écriture)', async (t) => {
  const embauche = require('./embaucheSuiteDpaeService');
  const pegase = require('../../integrations/pegase/pegaseSalarieService');
  const embaucheMock = t.mock.method(embauche, 'marquerEmbaucheSuiteDpae', async () => {});
  const pegaseMock = t.mock.method(pegase, 'creerSalarieDepuisDemande', async () => {});
  mockerBase(t, demande('validee'));
  await traiter();
  assert.equal(embaucheMock.mock.calls.length, 0);
  assert.equal(pegaseMock.mock.calls.length, 0);
});

test('hors « Validée » : refus 409, rien d’écrit ni notifié', async (t) => {
  for (const statut of ['a_valider_planning', 'renvoyee_inspecteur', 'envoyee', 'en_attente', 'traitee', 'rejetee', 'classee_sans_suite']) {
    const { etat, traiteeMock, notificationsMock } = mockerBase(t, demande(statut));
    // Admin : la RH ne voit pas les statuts d'avant son envoi (403 avant tout contrôle de statut).
    await assert.rejects(() => traiter('admin', 1), demandeDpaeService.ErreurDemandeDejaTraitee, statut);
    assert.equal(traiteeMock.mock.calls.length, 0);
    assert.equal(notificationsMock.mock.calls.length, 0);
    assert.deepEqual(etat.ecritures, []);
  }
});

test('version obsolète : refus « modifiée entre-temps »', async (t) => {
  mockerBase(t, demande('validee'));
  await assert.rejects(() => demandeDpaeService.traiter(ENTITE, 7, RH_ID, { version: VERSION - 1, roleCode: 'rh' }), demandeDpaeService.ErreurDemandeModifiee);
});

test('retour en « Validée » : Admin, note automatique et audit, aucune notification', async (t) => {
  const { etat, retourMock, noteMock, auditMock, notificationsMock } = mockerBase(t, demande('traitee'));
  await repasser();
  assert.deepEqual(retourMock.mock.calls[0].arguments.slice(1), [7, { statutDepart: 'traitee', version: VERSION, statut: 'validee' }]);
  assert.match(noteMock.mock.calls[0].arguments[1].contenu, /DPAE repassée en « Validée » par Alice DURAND1/);
  assert.deepEqual(auditMock.mock.calls.map((appel) => appel.arguments[1].action), ['note_demande_dpae_creation', 'demande_dpae_retour_validee']);
  assert.deepEqual(notificationsMock.mock.calls[0].arguments[1], []);
  assert.deepEqual(etat.ecritures.map(([type]) => type), ['retour', 'note', 'audit', 'audit', 'notifications']);
});

test('retour en « Validée » : refus pour tous les rôles sauf Admin, et hors « Traitée »', async (t) => {
  for (const roleCode of ['rh', 'planning', 'inspecteur_hotellerie', 'accueil_coordination', 'formateur', 'inspecteur']) {
    const { etat, retourMock } = mockerBase(t, demande('traitee'));
    await assert.rejects(() => repasser(roleCode, RH_ID), demandeDpaeService.ErreurModificationInterdite, roleCode);
    assert.equal(retourMock.mock.calls.length, 0);
    assert.deepEqual(etat.ecritures, []);
  }
  for (const statut of ['envoyee', 'validee', 'rejetee']) {
    const { etat } = mockerBase(t, demande(statut));
    await assert.rejects(() => repasser(), demandeDpaeService.ErreurDemandeDejaTraitee, statut);
    assert.deepEqual(etat.ecritures, []);
  }
});
