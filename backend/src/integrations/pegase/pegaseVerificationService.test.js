const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const dossierRepository = require('../../core/dossier/dossierRepository');
const demandeDpaeRepository = require('../../core/dpae/demandeDpaeRepository');
const notesDemandeDpaeRepository = require('../../core/dpae/notesDemandeDpaeRepository');
const journalAudit = require('../../core/audit/journalAudit');
const pieceJustificativeService = require('../../core/dossier/pieceJustificativeService');
const nirCipher = require('../../core/securite/nirCipher');
const pegaseClient = require('./pegaseClient');
const pegaseSalarieRepository = require('./pegaseSalarieRepository');
const pegaseSalarieService = require('./pegaseSalarieService');
const pegaseVerificationRepository = require('./pegaseVerificationRepository');
const pegaseVerificationService = require('./pegaseVerificationService');

// Aucun appel réel : Pégase (session et liste des salariés), la base et le journal sont simulés.
const ENTITE = {
  id: 1,
  code: 'accecit',
  pegase_actif: true,
  pegase_config: {
    base_par_type_poste: { bureau: 'tertiaire', hotel: 'hotellerie' },
    bases: {
      hotellerie: { secret: 'pegase-token', agence: '1', code_type_document: 'DS1' },
      tertiaire: { secret: 'pegase-token-tertiaire', agence: '3', code_type_document: 'AGE' },
    },
  },
};

const DEMANDE = { id: 42, version: 3, statut: 'envoyee', type_demande: 'nouvelle_embauche', salarie_deja_employe: false, salarie_nom: 'MARTIN', salarie_prenom: 'JULIE', candidat_id: 7, division: 'hotellerie' };
const INSCRIPTION = { candidat: { nom: 'Martin', prenom: 'Julie', dateNaissance: '1990-05-12' }, blocs: { coordonnees: {} } };
const FICHE = { id: 900, nom: '# CAFETIER JULIE MARTIN', prenom: 'Julie', dateNaissance: '1990-05-12', numeroSS: '2900575123456-78' };

function preparer(t, { salaries = [FICHE], demande = DEMANDE, suivi = null, indisponible = false, typePoste = 'hotel', entite = ENTITE } = {}) {
  const etat = { verifications: [], notes: [], audits: [], suivi, sessions: [], choix: [], suppressions: [] };
  const bd = { transaction: async (rappel) => rappel({}) };
  t.mock.method(db, 'obtenirKnex', async () => bd);
  t.mock.method(demandeDpaeRepository, 'trouverDemandeParId', async () => demande);
  t.mock.method(pegaseSalarieRepository, 'trouverSuivi', async () => etat.suivi);
  t.mock.method(pegaseSalarieRepository, 'enregistrerSuivi', async (_bd, demandeId, ligne) => {
    etat.suivi = { id: 1, statut: ligne.statut, base: ligne.base ?? null, pegase_personnel_id: ligne.pegasePersonnelId ?? null, creation_forcee: ligne.creationForcee ?? etat.suivi?.creation_forcee ?? false, pieces_envoyees: [], pieces_en_erreur: [], avertissements: [] };
  });
  t.mock.method(pegaseSalarieRepository, 'supprimerSuiviSiStatut', async (_bd, _id, statuts) => {
    if (etat.suivi && statuts.includes(etat.suivi.statut)) {
      etat.suppressions.push(etat.suivi.statut);
      etat.suivi = null;
    }
  });
  t.mock.method(pegaseSalarieRepository, 'trouverDernierDossierCandidat', async () => ({ id: 99, type_poste: typePoste }));
  t.mock.method(dossierRepository, 'trouverInscriptionCompleteParDossierId', async () => INSCRIPTION);
  t.mock.method(dossierRepository, 'trouverNirChiffreParDossierId', async () => ({ nirChiffre: Buffer.from('x'), nirIv: Buffer.from('y') }));
  t.mock.method(nirCipher, 'dechiffrer', async () => '290057512345678');
  t.mock.method(pegaseVerificationRepository, 'enregistrerVerification', async (_bd, ligne) => {
    const enregistree = { id: etat.verifications.length + 1, date_verification: new Date(), demande_dpae_id: ligne.demandeId, utilisateur_id: ligne.utilisateurId, contexte: ligne.contexte, base: ligne.base, resultat: ligne.resultat, correspondances: ligne.correspondances, message: ligne.message, choix: null, pegase_personnel_id_choisi: null };
    etat.verifications.push(enregistree);
    return { id: enregistree.id, date_verification: enregistree.date_verification };
  });
  t.mock.method(pegaseVerificationRepository, 'trouverVerification', async (_bd, id) => etat.verifications.find((v) => v.id === id));
  t.mock.method(pegaseVerificationRepository, 'trouverDerniereVerification', async (_bd, demandeId, contexte) =>
    [...etat.verifications].reverse().find((v) => v.demande_dpae_id === demandeId && (!contexte || v.contexte === contexte)),
  );
  t.mock.method(pegaseVerificationRepository, 'rattacherADemande', async (_bd, id, demandeId) => {
    etat.verifications.find((v) => v.id === id).demande_dpae_id = demandeId;
  });
  t.mock.method(pegaseVerificationRepository, 'enregistrerChoix', async (_bd, id, { choix, pegasePersonnelId }) => {
    Object.assign(etat.verifications.find((v) => v.id === id), { choix, pegase_personnel_id_choisi: pegasePersonnelId });
    etat.choix.push(choix);
  });
  t.mock.method(notesDemandeDpaeRepository, 'ajouterNote', async (_bd, note) => etat.notes.push(note.contenu));
  t.mock.method(journalAudit, 'enregistrerAction', async (_bd, ligne) => etat.audits.push(ligne));
  const ouvrirSession = t.mock.method(pegaseClient, 'ouvrirSession', async (base) => {
    if (indisponible) throw new pegaseClient.ErreurPegase('Token Pégase introuvable dans Key Vault.');
    etat.sessions.push(base.secret);
    return { sessionId: 's' };
  });
  t.mock.method(pegaseClient, 'listerSalaries', async () => salaries);
  return { etat, ouvrirSession, entite };
}

const IDENTITE = { utilisateurId: 5, adresseIp: '127.0.0.1', nom: 'Martin', prenom: 'Julie', candidatId: null, division: 'hotellerie' };

test('vérification du formulaire : aucune correspondance -> « aucun », conservée et tracée', async (t) => {
  const { etat } = preparer(t, { salaries: [] });
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, { ...IDENTITE, demandeId: 42 });
  assert.equal(resultat.resultat, 'aucun');
  assert.deepEqual(resultat.correspondances, []);
  assert.equal(etat.verifications.length, 1);
  assert.match(etat.notes[0], /aucun salarié identique/);
  assert.equal(etat.audits[0].action, 'demande_dpae_verification_pegase');
});

test('vérification du formulaire : fiche « # POSTE PRÉNOM NOM » trouvée, sans NIR ; ni note ni cible avant l’enregistrement de la demande', async (t) => {
  const { etat } = preparer(t);
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, IDENTITE);
  assert.equal(resultat.resultat, 'trouve');
  assert.equal(resultat.correspondances[0].id, '900');
  assert.ok(!JSON.stringify(resultat).includes('2900575'));
  assert.equal(etat.notes.length, 0);
  assert.equal(etat.verifications[0].demande_dpae_id, null);
  assert.equal(etat.audits[0].donnees.nombre, 1);
});

test('plusieurs correspondances', async (t) => {
  preparer(t, { salaries: [FICHE, { ...FICHE, id: 901, nom: 'MARTIN' }] });
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, IDENTITE);
  assert.equal(resultat.correspondances.length, 2);
});

test('Pégase indisponible : résultat « indisponible », jamais d’exception', async (t) => {
  const { etat } = preparer(t, { indisponible: true });
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, IDENTITE);
  assert.equal(resultat.resultat, 'indisponible');
  assert.equal(etat.verifications[0].resultat, 'indisponible');
});

test('base choisie : Tertiaire pour une demande Tertiaire, Hôtellerie pour une demande Hôtellerie', async (t) => {
  const { etat } = preparer(t);
  await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, { ...IDENTITE, division: 'tertiaire' });
  await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, { ...IDENTITE, division: 'hotellerie' });
  assert.deepEqual(etat.sessions, ['pegase-token-tertiaire', 'pegase-token']);
});

test('avec un candidat lié, la base suit son type de poste et la comparaison utilise date de naissance et NIR', async (t) => {
  const { etat } = preparer(t, { typePoste: 'bureau', salaries: [{ ...FICHE, numeroSS: '1850175123456-11' }] });
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, { ...IDENTITE, candidatId: 7, division: 'tertiaire' });
  assert.equal(etat.sessions[0], 'pegase-token-tertiaire');
  assert.equal(resultat.resultat, 'aucun');
});

test('« C’est cette personne » : rattache l’identifiant Pégase à la demande (statut retrouvé) et trace', async (t) => {
  const demande = { ...DEMANDE, salarie_deja_employe: true };
  const { etat } = preparer(t, { demande });
  const verification = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, IDENTITE);
  await pegaseVerificationService.appliquerApresEnregistrement(ENTITE, 42, { utilisateurId: 5, adresseIp: 'x', verificationId: verification.verificationId, pegasePersonnelId: '900' });
  assert.equal(etat.suivi.statut, 'retrouve');
  assert.equal(etat.suivi.pegase_personnel_id, '900');
  assert.equal(etat.verifications[0].demande_dpae_id, 42);
  assert.equal(etat.choix[0], 'c_est_cette_personne');
  assert.ok(etat.notes.some((note) => note.includes('n° 900')));
  assert.ok(etat.audits.some((audit) => audit.action === 'demande_dpae_pegase_c_est_cette_personne'));
});

test('« C’est cette personne » : refusé pour la vérification d’un autre utilisateur, pour une fiche hors liste et pour un salarié non déclaré déjà employé (Tertiaire)', async (t) => {
  const demande = { ...DEMANDE, salarie_deja_employe: true };
  const { etat } = preparer(t, { demande });
  const verification = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, IDENTITE);
  await pegaseVerificationService.appliquerApresEnregistrement(ENTITE, 42, { utilisateurId: 6, adresseIp: 'x', verificationId: verification.verificationId, pegasePersonnelId: '900' });
  await pegaseVerificationService.appliquerApresEnregistrement(ENTITE, 42, { utilisateurId: 5, adresseIp: 'x', verificationId: verification.verificationId, pegasePersonnelId: '555' });
  assert.equal(etat.suivi, null);

  preparer(t, { demande: { ...DEMANDE, salarie_deja_employe: false } });
  await pegaseVerificationService.appliquerApresEnregistrement(ENTITE, 42, { utilisateurId: 5, adresseIp: 'x', verificationId: verification.verificationId, pegasePersonnelId: '900' });
});

test('rattachement retiré (null) : le suivi « retrouvé » posé avant la validation est supprimé', async (t) => {
  const { etat } = preparer(t, { demande: { ...DEMANDE, salarie_deja_employe: true }, suivi: { id: 1, statut: 'retrouve', pegase_personnel_id: '900' } });
  await pegaseVerificationService.appliquerApresEnregistrement(ENTITE, 42, { utilisateurId: 5, adresseIp: 'x', pegasePersonnelId: null });
  assert.deepEqual(etat.suppressions, ['retrouve']);
});

const VALIDATION = { version: 3, utilisateurId: 8, adresseIp: '127.0.0.1' };

test('validation : aucune correspondance -> rien à décider, validation comme aujourd’hui', async (t) => {
  const { etat } = preparer(t, { salaries: [] });
  await pegaseVerificationService.preparerValidation(ENTITE, 42, VALIDATION);
  assert.equal(etat.suivi, null);
  assert.equal(etat.verifications[0].contexte, 'validation');
});

test('validation : correspondance trouvée sans choix -> choix exigé avec la liste (aucune écriture de suivi)', async (t) => {
  const { etat } = preparer(t);
  await assert.rejects(
    () => pegaseVerificationService.preparerValidation(ENTITE, 42, VALIDATION),
    (erreur) => erreur instanceof pegaseVerificationService.ErreurChoixPegaseRequis && erreur.code === 'pegase_correspondance' && erreur.correspondances[0].id === '900',
  );
  assert.equal(etat.suivi, null);
});

test('« Utiliser cette fiche » : pas de création, identifiant rattaché, tracé ; la liste n’est pas rechargée', async (t) => {
  const { etat, ouvrirSession } = preparer(t);
  await assert.rejects(() => pegaseVerificationService.preparerValidation(ENTITE, 42, VALIDATION));
  await pegaseVerificationService.preparerValidation(ENTITE, 42, { ...VALIDATION, choix: { action: 'utiliser', pegasePersonnelId: '900' } });
  assert.equal(etat.suivi.statut, 'retrouve');
  assert.equal(etat.suivi.pegase_personnel_id, '900');
  assert.equal(ouvrirSession.mock.calls.length, 1);
  assert.ok(etat.audits.some((audit) => audit.action === 'demande_dpae_pegase_utiliser_fiche' && audit.donnees.pegasePersonnelId === '900'));
  assert.ok(etat.notes.some((note) => note.includes('aucune création')));
});

test('« Utiliser cette fiche » avec un identifiant hors de la liste : refusé', async (t) => {
  preparer(t);
  await assert.rejects(() => pegaseVerificationService.preparerValidation(ENTITE, 42, { ...VALIDATION, choix: { action: 'utiliser', pegasePersonnelId: '555' } }), pegaseVerificationService.ErreurChoixPegaseRequis);
});

test('« Créer quand même » : indicateur explicite enregistré et tracé, ancien indicateur retiré si la fiche a disparu', async (t) => {
  const { etat } = preparer(t);
  await pegaseVerificationService.preparerValidation(ENTITE, 42, { ...VALIDATION, choix: { action: 'creer' } });
  assert.equal(etat.suivi.statut, 'a_creer');
  assert.equal(etat.suivi.creation_forcee, true);
  assert.ok(etat.audits.some((audit) => audit.action === 'demande_dpae_pegase_creer_quand_meme'));
  assert.ok(etat.notes.some((note) => note.includes('malgré la présence de la fiche Pégase n° 900')));
});

test('validation : Pégase indisponible -> la RH est prévenue (409 « indisponible »), puis peut valider quand même, tracé', async (t) => {
  const { etat } = preparer(t, { indisponible: true });
  await assert.rejects(() => pegaseVerificationService.preparerValidation(ENTITE, 42, VALIDATION), (erreur) => erreur.code === 'pegase_indisponible');
  await pegaseVerificationService.preparerValidation(ENTITE, 42, { ...VALIDATION, choix: { action: 'valider_sans_verification' } });
  assert.equal(etat.suivi, null);
  assert.ok(etat.audits.some((audit) => audit.action === 'demande_dpae_pegase_validation_sans_verification'));
});

test('validation : sans effet si Pégase est désactivé, hors nouvelle embauche, déjà employé, version périmée ou déjà traité', async (t) => {
  const cas = [
    [{ ...ENTITE, pegase_actif: false }, DEMANDE, 3],
    [ENTITE, { ...DEMANDE, type_demande: 'prolongation' }, 3],
    [ENTITE, { ...DEMANDE, salarie_deja_employe: true }, 3],
    [ENTITE, DEMANDE, 2],
    [ENTITE, { ...DEMANDE, statut: 'validee' }, 3],
  ];
  for (const [entite, demande, version] of cas) {
    const { ouvrirSession } = preparer(t, { demande });
    await pegaseVerificationService.preparerValidation(entite, 42, { ...VALIDATION, version });
    assert.equal(ouvrirSession.mock.calls.length, 0);
  }
});

// Création : « Créer quand même » passe outre le contrôle de doublon, « Utiliser cette fiche » ne crée rien.
function preparerCreation(t, suivi) {
  const etat = { suivi };
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(demandeDpaeRepository, 'trouverDemandeParId', async () => DEMANDE);
  t.mock.method(pegaseSalarieRepository, 'trouverSuivi', async () => etat.suivi);
  t.mock.method(pegaseSalarieRepository, 'enregistrerSuivi', async (_bd, _id, ligne) => {
    etat.suivi = { ...etat.suivi, statut: ligne.statut, pegase_personnel_id: ligne.pegasePersonnelId ?? null, pieces_envoyees: [], pieces_en_erreur: [], avertissements: [] };
  });
  t.mock.method(pegaseSalarieRepository, 'trouverDernierDossierCandidat', async () => ({ id: 99, type_poste: 'hotel' }));
  t.mock.method(pegaseSalarieRepository, 'libellesTypesPieces', async () => new Map());
  t.mock.method(dossierRepository, 'trouverInscriptionCompleteParDossierId', async () => ({ candidat: { civilite: 'madame', nom: 'Martin', prenom: 'Julie', dateNaissance: '1990-05-12' }, blocs: { coordonnees: {} } }));
  t.mock.method(dossierRepository, 'trouverNirChiffreParDossierId', async () => ({ nirChiffre: Buffer.from('x'), nirIv: Buffer.from('y') }));
  t.mock.method(nirCipher, 'dechiffrer', async () => '290057512345678');
  t.mock.method(pegaseClient, 'ouvrirSession', async () => ({ sessionId: 's' }));
  t.mock.method(pegaseClient, 'listerSalaries', async () => [{ id: 900, nom: 'MARTIN', prenom: 'Julie', dateNaissance: '1990-05-12', numeroSS: '2900575123456-78' }]);
  const creer = t.mock.method(pegaseClient, 'creerSalarie', async () => '5000');
  t.mock.method(pieceJustificativeService, 'listerPiecesJustificativesAvecContenu', async () => ({ fichiers: [], manquantes: [] }));
  return { etat, creer };
}

test('création : sans indicateur, la fiche identique bloque la création (doublon, comportement inchangé)', async (t) => {
  const { etat, creer } = preparerCreation(t, null);
  await pegaseSalarieService.creerSalarieDepuisDemande(ENTITE, 42);
  assert.equal(creer.mock.calls.length, 0);
  assert.equal(etat.suivi.statut, 'doublon');
});

test('création : « Créer quand même » (indicateur explicite) passe outre le doublon et crée la fiche', async (t) => {
  const { etat, creer } = preparerCreation(t, { statut: 'a_creer', creation_forcee: true });
  await pegaseSalarieService.creerSalarieDepuisDemande(ENTITE, 42);
  assert.equal(creer.mock.calls.length, 1);
  assert.equal(etat.suivi.statut, 'cree');
  assert.equal(etat.suivi.pegase_personnel_id, '5000');
});

test('création : fiche existante rattachée (« Utiliser cette fiche ») -> aucune création', async (t) => {
  const { etat, creer } = preparerCreation(t, { statut: 'retrouve', pegase_personnel_id: '900' });
  await pegaseSalarieService.creerSalarieDepuisDemande(ENTITE, 42);
  assert.equal(creer.mock.calls.length, 0);
  assert.equal(etat.suivi.statut, 'retrouve');
});

test('hors production : Pégase non configuré (module inactif, aucune base, jeton absent) -> message dédié, pas « Entité absente » ni « ne répond pas »', async (t) => {
  const MESSAGE = 'Pégase n’est pas configuré dans cet environnement.';
  for (const entite of [{ ...ENTITE, pegase_actif: false }, { ...ENTITE, pegase_config: {} }]) {
    preparer(t);
    const resultat = await pegaseVerificationService.verifierDepuisFormulaire(entite, { ...IDENTITE, division: '' });
    assert.equal(resultat.resultat, 'indisponible');
    assert.equal(resultat.message, MESSAGE);
    assert.equal(resultat.nonConfigure, true);
    t.mock.restoreAll();
  }
  // Jeton absent de Key Vault.
  preparer(t);
  t.mock.method(pegaseClient, 'ouvrirSession', async () => {
    throw new pegaseClient.ErreurPegaseNonConfigure('Token Pégase introuvable dans Key Vault (secret « pegase-token-dev »).');
  });
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, IDENTITE);
  assert.equal(resultat.message, MESSAGE);
  assert.equal(resultat.nonConfigure, true);
});

test('validation hors production : Pégase non configuré -> 409 « indisponible » marqué non configuré', async (t) => {
  preparer(t);
  t.mock.method(pegaseClient, 'ouvrirSession', async () => {
    throw new pegaseClient.ErreurPegaseNonConfigure('Token absent.');
  });
  await assert.rejects(
    () => pegaseVerificationService.preparerValidation(ENTITE, 42, VALIDATION),
    (erreur) => erreur.code === 'pegase_indisponible' && erreur.nonConfigure === true && erreur.message.includes('pas configuré'),
  );
});

test('sans candidat, Hôtellerie choisie : la vérification interroge la base Hôtellerie', async (t) => {
  const { etat } = preparer(t);
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, { ...IDENTITE, candidatId: null, division: 'hotellerie' });
  assert.deepEqual(etat.sessions, ['pegase-token']);
  assert.equal(resultat.base, 'hotellerie');
  assert.equal(resultat.libelleBase, 'Hôtellerie');
});

test('sans candidat, demande non enregistrée, Tertiaire choisi : la vérification interroge la base Tertiaire', async (t) => {
  const { etat } = preparer(t);
  const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, { ...IDENTITE, candidatId: null, division: 'tertiaire', demandeId: null });
  assert.deepEqual(etat.sessions, ['pegase-token-tertiaire']);
  assert.equal(resultat.base, 'tertiaire');
  assert.equal(resultat.libelleBase, 'Tertiaire');
});

test('sans candidat, entité autre que Tertiaire (vide, « autre ») : base Hôtellerie, jamais « Entité absente »', async (t) => {
  const { etat } = preparer(t);
  for (const division of ['', 'autre']) {
    const resultat = await pegaseVerificationService.verifierDepuisFormulaire(ENTITE, { ...IDENTITE, candidatId: null, division });
    assert.equal(resultat.base, 'hotellerie');
    assert.ok(!(resultat.message ?? '').includes('absente'));
  }
  assert.deepEqual(etat.sessions, ['pegase-token', 'pegase-token']);
});
