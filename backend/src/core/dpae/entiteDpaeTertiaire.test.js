const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const journalAudit = require('../audit/journalAudit');
const notificationService = require('../notifications/notificationService');
const pegaseSalarieService = require('../../integrations/pegase/pegaseSalarieService');
const demandeDpaeRepository = require('./demandeDpaeRepository');
const siteAffectationRepository = require('./siteAffectationRepository');
const notesDemandeDpaeRepository = require('./notesDemandeDpaeRepository');
const demandeDpaeService = require('./demandeDpaeService');
const entiteDpae = require('./entiteDpae');
const statutsDpae = require('./statutsDpae');
const { aPermission } = require('../auth/permissions');
const { ROLES } = require('../auth/rbac');

// Circuit DPAE du Tertiaire : le Formateur Tertiaire soumet ses demandes au Planning Tertiaire, qui les
// transmet à la RH ou les lui renvoie ; seule la RH (ou l'Admin) valide, ce qui crée le salarié dans Pégase.
// Base factice en mémoire, écritures compare-and-set.
const ENTITE = { id: 1, code: 'accecit' };
const COMPTES = {
  1: { role_code: 'inspecteur', role_libelle: 'Formateur Tertiaire', prenom: 'Fanny', nom: 'Martin' },
  2: { role_code: 'planning_tertiaire', role_libelle: 'Planning Tertiaire', prenom: 'Paul', nom: 'Durand' },
  3: { role_code: 'planning_tertiaire', role_libelle: 'Planning Tertiaire', prenom: 'Pia', nom: 'Dupuis' },
  4: { role_code: 'rh', role_libelle: 'RH', prenom: 'Rita', nom: 'Henry' },
  5: { role_code: 'planning', role_libelle: 'Planning Hôtellerie', prenom: 'Hugo', nom: 'Lenoir' },
  6: { role_code: 'inspecteur_hotellerie', role_libelle: 'Inspecteur Hôtellerie', prenom: 'Ines', nom: 'Roux' },
  9: { role_code: 'admin', role_libelle: 'Admin', prenom: 'Ada', nom: 'Vidal' },
};
const IDS_PAR_ROLE = { planning_tertiaire: [2, 3], rh: [4], planning: [5] };

function monter(t, demande) {
  const etat = { demande: { id: 7, version: 1, salarie_prenom: 'Léa', salarie_nom: 'Martin', date_envoi_rh: null, ...demande }, audits: [], notifications: [], notes: [], pegase: [] };
  t.mock.method(db, 'obtenirKnex', async () => ({ transaction: async (callback) => callback({ fn: { now: () => 'now' } }) }));
  t.mock.method(demandeDpaeRepository, 'trouverDemandeParId', async () => ({ ...etat.demande }));
  t.mock.method(demandeDpaeRepository, 'trouverUtilisateurAvecRole', async (_trx, _entiteId, id) => ({ id, actif: true, ...COMPTES[id] }));
  t.mock.method(demandeDpaeRepository, 'listerIdsUtilisateursActifsParRole', async (_trx, _entiteId, role) => IDS_PAR_ROLE[role] ?? []);
  const ecrire = (nouveauStatut) => async (_trx, _id, { statutDepart, version, statut }) => {
    if (etat.demande.statut !== statutDepart || etat.demande.version !== version) return 0;
    etat.demande = { ...etat.demande, statut: nouveauStatut ?? statut, version: version + 1 };
    return 1;
  };
  for (const nom of ['marquerTraitee', 'renvoyerAInspecteur', 'envoyerAuPlanning', 'classerSansSuite', 'transmettreALaRh']) t.mock.method(demandeDpaeRepository, nom, ecrire());
  t.mock.method(demandeDpaeRepository, 'marquerEnAttente', ecrire('en_attente'));
  t.mock.method(demandeDpaeRepository, 'creerDemande', async (_trx, donnees) => {
    etat.cree = donnees;
    return 7;
  });
  t.mock.method(siteAffectationRepository, 'listerIdsSitesValides', async (_trx, _e, ids) => ids);
  t.mock.method(siteAffectationRepository, 'lierSitesDemande', async () => {});
  t.mock.method(notesDemandeDpaeRepository, 'ajouterNote', async (_trx, note) => {
    etat.notes.push(note);
    return 55;
  });
  t.mock.method(journalAudit, 'enregistrerAction', async (_trx, entree) => etat.audits.push(entree));
  t.mock.method(notificationService, 'creerNotifications', async (_trx, liste) => etat.notifications.push(...liste));
  t.mock.method(pegaseSalarieService, 'creerSalarieDepuisDemande', async (_e, id) => etat.pegase.push(id));
  return etat;
}

const DEMANDE_TERTIAIRE = { statut: 'envoyee', division: 'tertiaire', demandeur_id: 1, date_envoi_rh: new Date() };
const DEMANDE_TERTIAIRE_A_VALIDER = { statut: 'a_valider_planning', division: 'tertiaire', demandeur_id: 1 };
const DEMANDE_HOTELLERIE = { statut: 'a_valider_planning', division: 'hotellerie', demandeur_id: 6 };
const options = (roleCode, plus = {}) => ({ version: 1, adresseIp: '10.0.0.1', roleCode, ...plus });
const destinataires = (etat) => etat.notifications.map((n) => n.utilisateurId).sort();

// --- Périmètres ------------------------------------------------------------------------------------
test('Entité d’une demande : Tertiaire seulement pour la division tertiaire, Hôtellerie pour toute autre (y compris vide)', () => {
  assert.equal(entiteDpae.entiteDeLaDemande({ division: 'tertiaire' }), 'tertiaire');
  for (const division of ['hotellerie', 'autre', null, undefined]) assert.equal(entiteDpae.entiteDeLaDemande({ division }), 'hotellerie', String(division));
});

test('Périmètre par rôle : Planning et Inspecteur Hôtellerie -> Hôtellerie ; Planning Tertiaire et Formateur Tertiaire -> Tertiaire ; RH et Admin -> aucune limite', () => {
  assert.deepEqual(
    ['planning', 'rh', 'inspecteur_hotellerie', 'planning_tertiaire', 'inspecteur', 'admin'].map((role) => entiteDpae.entiteDuRole(role)),
    ['hotellerie', null, 'hotellerie', 'tertiaire', 'tertiaire', null],
  );
});

test('Refus d’entité : messages clairs en français, aucun refus dans son périmètre ni pour l’Admin', () => {
  assert.equal(entiteDpae.messageRefusEntite('planning_tertiaire', { division: 'hotellerie' }), "Cette demande concerne l'entité Hôtellerie : elle est traitée par le Planning Hôtellerie et la RH.");
  assert.equal(entiteDpae.messageRefusEntite('planning', { division: 'tertiaire' }), "Cette demande concerne l'entité Tertiaire : elle est traitée par le Planning Tertiaire et la RH.");
  assert.equal(entiteDpae.messageRefusEntite('rh', { division: 'tertiaire' }), null);
  assert.equal(entiteDpae.messageRefusEntite('admin', { division: 'tertiaire' }), null);
  assert.equal(entiteDpae.messageRefusEntite('planning_tertiaire', { division: 'tertiaire' }), null);
});

test('Droits du Planning : une seule définition, le Planning Tertiaire a les mêmes droits que le Planning Hôtellerie', () => {
  for (const cle of ['forcerStatut', 'blacklisterEmbauche', 'blacklister', 'gestionTransitions', 'gestionRendezvous', 'gestionPieces', 'dpaeCreation', 'dpaeConsultationToutes', 'dpaeClassementSansSuiteToutes', 'cloche']) {
    assert.equal(aPermission(ROLES.PLANNING_TERTIAIRE, cle), aPermission(ROLES.PLANNING, cle), cle);
  }
  // Aucun Planning ne valide, rejette ni met en attente : décision de la RH (et de l'Admin) seulement.
  for (const cle of ['dpaeTraitementRh', 'dpaeRelancePegase', 'dpaeValidationPlanning']) {
    assert.equal(aPermission(ROLES.PLANNING_TERTIAIRE, cle), aPermission(ROLES.PLANNING, cle), cle);
  }
  assert.equal(aPermission(ROLES.PLANNING_TERTIAIRE, 'dpaeTraitementRh'), false);
  assert.equal(aPermission(ROLES.RH, 'dpaeTraitementRh'), true);
});

test('Formateur Tertiaire (code « inspecteur ») : DPAE pour créer et suivre SES demandes seulement, jamais celles des autres ni le traitement', () => {
  for (const cle of ['dpaeCreation', 'dpaeConsultation', 'dpaeModification', 'dpaeClassementSansSuite', 'dpaeEnvoiPlanning', 'dpaeNotes', 'cloche']) {
    assert.equal(aPermission(ROLES.INSPECTEUR, cle), true, cle);
  }
  for (const cle of ['dpaeConsultationToutes', 'dpaeModificationToutes', 'dpaeTraitementRh', 'dpaeValidationPlanning', 'dpaeTableauDeBord', 'dpaeNotesToutes', 'dpaeReactivation']) {
    assert.equal(aPermission(ROLES.INSPECTEUR, cle), false, cle);
  }
  assert.equal(aPermission(ROLES.INSPECTEUR_HOTELLERIE, 'dpaeCreation'), true);
  assert.notEqual(ROLES.INSPECTEUR, ROLES.INSPECTEUR_HOTELLERIE);
});

// --- Création -------------------------------------------------------------------------------------
test('Demande créée par le Formateur Tertiaire : « À valider par le Planning » chez le Planning Tertiaire, ni RH ni Planning Hôtellerie notifiés', async (t) => {
  const etat = monter(t, {});
  await demandeDpaeService.creerEtEnvoyer(ENTITE, 1, { salarieNom: 'Martin', salariePrenom: 'Léa', division: 'tertiaire', sitesAffectationIds: [10] }, { roleCode: 'inspecteur' });
  assert.equal(etat.cree.statut, 'a_valider_planning');
  assert.deepEqual(destinataires(etat), [2, 3]);
  assert.equal(etat.notifications[0].type, 'demande_dpae_a_valider');
});

test('Demande créée par le Planning Tertiaire : « À traiter », envoyée à la RH qui est notifiée', async (t) => {
  const etat = monter(t, {});
  await demandeDpaeService.creerEtEnvoyer(ENTITE, 2, { salarieNom: 'Martin', salariePrenom: 'Léa', division: 'tertiaire', sitesAffectationIds: [10] }, { roleCode: 'planning_tertiaire' });
  assert.equal(etat.cree.statut, 'envoyee');
  assert.deepEqual(destinataires(etat), [4]);
  assert.equal(etat.notifications[0].type, 'demande_dpae_transmise');
});

test('Circuit Hôtellerie inchangé à la création : Inspecteur Hôtellerie -> « À valider par le Planning », Planning Hôtellerie notifié ; Planning -> RH', async (t) => {
  let etat = monter(t, {});
  await demandeDpaeService.creerEtEnvoyer(ENTITE, 6, { salarieNom: 'M', salariePrenom: 'L', division: 'hotellerie', sitesAffectationIds: [10] }, { roleCode: 'inspecteur_hotellerie' });
  assert.equal(etat.cree.statut, 'a_valider_planning');
  assert.deepEqual(destinataires(etat), [5]);
  t.mock.restoreAll();
  etat = monter(t, {});
  await demandeDpaeService.creerEtEnvoyer(ENTITE, 5, { salarieNom: 'M', salariePrenom: 'L', division: 'hotellerie', sitesAffectationIds: [10] }, { roleCode: 'planning' });
  assert.equal(etat.cree.statut, 'envoyee');
  assert.deepEqual(destinataires(etat), [4]);
});

// --- Transmission par le Planning Tertiaire, décision de la RH ---------------------------------------
test('Le Planning Tertiaire transmet à la RH : « À traiter », RH et formateur notifiés', async (t) => {
  const etat = monter(t, DEMANDE_TERTIAIRE_A_VALIDER);
  await demandeDpaeService.transmettreALaRh(ENTITE, 7, 2, options('planning_tertiaire'));
  assert.equal(etat.demande.statut, 'envoyee');
  assert.equal(etat.audits[0].action, 'demande_dpae_transmission_rh');
  assert.deepEqual(destinataires(etat), [1, 4]);
});

test('La RH valide une demande Tertiaire : « Validée », salarié créé dans Pégase, formateur et Planning Tertiaire notifiés', async (t) => {
  const etat = monter(t, DEMANDE_TERTIAIRE);
  await demandeDpaeService.valider(ENTITE, 7, 4, options('rh'));
  assert.equal(etat.demande.statut, 'validee');
  assert.equal(etat.audits[0].action, 'demande_dpae_validation');
  assert.equal(etat.audits[0].utilisateurId, 4);
  assert.deepEqual(destinataires(etat), [1, 2, 3]);
  assert.deepEqual(etat.pegase, [7]);
});

test('La RH rejette ou met en attente une demande Tertiaire, chaque action tracée avec son auteur', async (t) => {
  let etat = monter(t, DEMANDE_TERTIAIRE);
  await demandeDpaeService.rejeter(ENTITE, 7, 4, options('rh'));
  assert.equal(etat.demande.statut, 'rejetee');
  assert.equal(etat.audits[0].action, 'demande_dpae_rejet');
  assert.deepEqual(etat.pegase, []);

  t.mock.restoreAll();
  etat = monter(t, DEMANDE_TERTIAIRE);
  await demandeDpaeService.mettreEnAttente(ENTITE, 7, 4, options('rh'));
  assert.equal(etat.demande.statut, 'en_attente');
  assert.equal(etat.audits[0].action, 'demande_dpae_mise_en_attente');
});

test('Le Planning Tertiaire classe sans suite une demande Tertiaire, tracé avec son auteur', async (t) => {
  const etat = monter(t, DEMANDE_TERTIAIRE);
  await demandeDpaeService.classerSansSuite(ENTITE, 7, 2, options('planning_tertiaire'));
  assert.equal(etat.demande.statut, 'classee_sans_suite');
  assert.equal(etat.audits[0].utilisateurId, 2);
});

// --- Refus par entité ------------------------------------------------------------------------------
test('Périmètres : le Planning Tertiaire ne traite aucune demande Hôtellerie (403 et message clair)', async (t) => {
  monter(t, { ...DEMANDE_HOTELLERIE, statut: 'envoyee' });
  for (const action of [demandeDpaeService.valider, demandeDpaeService.rejeter, demandeDpaeService.mettreEnAttente, demandeDpaeService.classerSansSuite]) {
    await assert.rejects(
      () => action(ENTITE, 7, 2, options('planning_tertiaire')),
      (e) => e instanceof demandeDpaeService.ErreurEntiteHorsPerimetre && e instanceof demandeDpaeService.ErreurModificationInterdite && e.message === "Cette demande concerne l'entité Hôtellerie : elle est traitée par le Planning Hôtellerie et la RH.",
    );
  }
});

test('Périmètres : le Planning Hôtellerie ne traite aucune demande Tertiaire (403 et message clair)', async (t) => {
  monter(t, DEMANDE_TERTIAIRE_A_VALIDER);
  for (const [action, utilisateurId, roleCode] of [
    [demandeDpaeService.transmettreALaRh, 5, 'planning'],
    [demandeDpaeService.classerSansSuite, 5, 'planning'],
    [demandeDpaeService.renvoyerAInspecteur, 5, 'planning'],
  ]) {
    await assert.rejects(
      () => action(ENTITE, 7, utilisateurId, options(roleCode, { motif: 'x' })),
      (e) => e instanceof demandeDpaeService.ErreurEntiteHorsPerimetre && e.message === "Cette demande concerne l'entité Tertiaire : elle est traitée par le Planning Tertiaire et la RH.",
      roleCode,
    );
  }
});

test('Périmètres : l’Admin traite les demandes des deux entités', async (t) => {
  const etat = monter(t, DEMANDE_TERTIAIRE);
  await demandeDpaeService.valider(ENTITE, 7, 9, options('admin'));
  assert.equal(etat.demande.statut, 'validee');
  t.mock.restoreAll();
  const etatHotel = monter(t, { ...DEMANDE_HOTELLERIE, statut: 'envoyee' });
  await demandeDpaeService.valider(ENTITE, 7, 9, options('admin'));
  assert.equal(etatHotel.demande.statut, 'validee');
});

test('Visibilité par entité : un rôle voit les demandes de son entité, la RH et l’Admin toutes', () => {
  const hotel = { statut: 'envoyee', division: 'hotellerie', date_envoi_rh: new Date() };
  const tertiaire = { statut: 'envoyee', division: 'tertiaire', date_envoi_rh: new Date() };
  assert.equal(demandeDpaeService.peutVoirDemande('rh', hotel), true);
  assert.equal(demandeDpaeService.peutVoirDemande('rh', tertiaire), true);
  assert.equal(demandeDpaeService.peutVoirDemande('planning_tertiaire', hotel), false);
  assert.equal(demandeDpaeService.peutVoirDemande('planning_tertiaire', tertiaire), true);
  assert.equal(demandeDpaeService.peutVoirDemande('admin', tertiaire) && demandeDpaeService.peutVoirDemande('admin', hotel), true);
});

// --- Renvoi au formateur ------------------------------------------------------------------------
test('Renvoi sans motif : refusé avec « Le motif du renvoi est obligatoire. », rien n’est modifié', async (t) => {
  const etat = monter(t, DEMANDE_TERTIAIRE_A_VALIDER);
  for (const motif of [undefined, '', '   ']) {
    await assert.rejects(
      () => demandeDpaeService.renvoyerAInspecteur(ENTITE, 7, 2, options('planning_tertiaire', { motif })),
      (e) => e instanceof demandeDpaeService.ErreurMotifRenvoiObligatoire && e.message === 'Le motif du renvoi est obligatoire.',
    );
  }
  assert.equal(etat.demande.statut, 'a_valider_planning');
  assert.deepEqual(etat.audits, []);
});

test('Renvoi au Formateur Tertiaire avec motif : « Renvoyée au formateur », motif en note et dans l’audit, formateur notifié', async (t) => {
  const etat = monter(t, DEMANDE_TERTIAIRE_A_VALIDER);
  await demandeDpaeService.renvoyerAInspecteur(ENTITE, 7, 2, options('planning_tertiaire', { motif: '  Site manquant.  ' }));
  assert.equal(etat.demande.statut, 'renvoyee_inspecteur');
  assert.deepEqual(etat.notes, [{ demandeId: 7, auteurId: 2, contenu: 'Motif du renvoi : Site manquant.' }]);
  assert.equal(etat.audits[0].action, 'demande_dpae_renvoi_inspecteur');
  assert.deepEqual(etat.audits[0].donnees, { motif: 'Site manquant.' });
  assert.equal(etat.audits[0].utilisateurId, 2);
  assert.deepEqual(destinataires(etat), [1]);
  assert.match(etat.notifications[0].message, /renvoyée au formateur par Paul DURAND \(Planning Tertiaire\)/);
});

test('Correction puis renvoi au Planning Tertiaire : la demande repasse « À valider par le Planning » (pas de RH)', async (t) => {
  const etat = monter(t, { ...DEMANDE_TERTIAIRE_A_VALIDER, statut: 'renvoyee_inspecteur' });
  await demandeDpaeService.envoyerAuPlanning(ENTITE, 7, 1, options('inspecteur'));
  assert.equal(etat.demande.statut, 'a_valider_planning');
  assert.equal(etat.audits[0].action, 'demande_dpae_envoi_planning');
  assert.deepEqual(destinataires(etat), [2, 3]);
});

test('Le Formateur Tertiaire ne renvoie que SA demande au Planning ; celle d’un autre auteur est refusée', async (t) => {
  monter(t, { ...DEMANDE_TERTIAIRE_A_VALIDER, statut: 'renvoyee_inspecteur', demandeur_id: 99 });
  await assert.rejects(() => demandeDpaeService.envoyerAuPlanning(ENTITE, 7, 1, options('inspecteur')), demandeDpaeService.ErreurEnvoiPlanningInterdit);
});

test('Renvoi au formateur d’une demande créée par le Planning Tertiaire : refusé par le serveur', async (t) => {
  const etat = monter(t, { ...DEMANDE_TERTIAIRE_A_VALIDER, demandeur_id: 3 });
  await assert.rejects(
    () => demandeDpaeService.renvoyerAInspecteur(ENTITE, 7, 2, options('planning_tertiaire', { motif: 'Corriger' })),
    (e) => e instanceof demandeDpaeService.ErreurDemandeDejaTraitee && /créée par le Planning Tertiaire/.test(e.message),
  );
  assert.equal(etat.demande.statut, 'a_valider_planning');
});

test('Le Planning Tertiaire ne renvoie plus une demande déjà envoyée à la RH', async (t) => {
  const etat = monter(t, DEMANDE_TERTIAIRE);
  await assert.rejects(() => demandeDpaeService.renvoyerAInspecteur(ENTITE, 7, 2, options('planning_tertiaire', { motif: 'x' })), demandeDpaeService.ErreurDemandeDejaTraitee);
  assert.equal(etat.demande.statut, 'envoyee');
});

test('Circuit Hôtellerie inchangé : le Planning Hôtellerie renvoie depuis « À valider » sans motif, et jamais depuis « À traiter »', async (t) => {
  let etat = monter(t, DEMANDE_HOTELLERIE);
  await demandeDpaeService.renvoyerAInspecteur(ENTITE, 7, 5, options('planning'));
  assert.equal(etat.demande.statut, 'renvoyee_inspecteur');
  assert.deepEqual(etat.notes, []);
  assert.deepEqual(etat.audits[0].donnees, {});
  assert.deepEqual(destinataires(etat), [6]);

  t.mock.restoreAll();
  etat = monter(t, { ...DEMANDE_HOTELLERIE, statut: 'envoyee' });
  await assert.rejects(() => demandeDpaeService.renvoyerAInspecteur(ENTITE, 7, 5, options('planning')), demandeDpaeService.ErreurDemandeDejaTraitee);
  assert.equal(etat.demande.statut, 'envoyee');
});

test('Circuit Hôtellerie inchangé : après correction, l’Inspecteur Hôtellerie renvoie au Planning (« À valider par le Planning »)', async (t) => {
  const etat = monter(t, { ...DEMANDE_HOTELLERIE, statut: 'renvoyee_inspecteur' });
  await demandeDpaeService.envoyerAuPlanning(ENTITE, 7, 6, options('inspecteur_hotellerie'));
  assert.equal(etat.demande.statut, 'a_valider_planning');
  assert.deepEqual(destinataires(etat), [5]);
});

test('Réactivation d’une demande Tertiaire classée : chez le Planning Tertiaire s’il l’avait classée, chez le formateur sinon', () => {
  assert.equal(statutsDpae.statutRetourReactivation({ classee_par_role: 'planning_tertiaire' }), 'a_valider_planning');
  assert.equal(statutsDpae.statutRetourReactivation({ classee_par_role: 'inspecteur' }), 'renvoyee_inspecteur');
  assert.equal(statutsDpae.statutRetourReactivation({ classee_par_role: 'planning' }), 'a_valider_planning');
});
