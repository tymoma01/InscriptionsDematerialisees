const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const dossierRepository = require('./dossierRepository');
const homonymes = require('./homonymes');
const workflowRepository = require('../workflow/workflowRepository');
const rendezvousRepository = require('../rendezvous/rendezvousRepository');
const dossierService = require('./dossierService');
const vivierRepository = require('../vivier/vivierRepository');
const { NOTICE_RGPD_VERSION } = require('../vivier/noticeRgpd');

// Onglet "Formation" de la fiche dossier — construireHistoriqueFormation n'est
// pas exportée (détail d'implémentation de listerHistoriqueFormation) : ces tests passent par la
// fonction publique, avec dossierRepository mockée, même patron que le reste des tests de service
// de ce projet (ex. utilisateurService.test.js).

const ENTITE = { id: 1, code: 'accecit' };

function mockerBase(t) {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(dossierRepository, 'trouverDossierParId', async () => ({ id: 42 }));
}

test("listerHistoriqueFormation renvoie une entrée 'en attente' (aucun résultat) quand valide_envoi_formation n'a encore aucune issue", async (t) => {
  mockerBase(t);
  t.mock.method(dossierRepository, 'listerHistoriqueFormation', async () => [
    {
      commentaire: 'Envoyé en formation cuisine.',
      date_changement: '2026-08-10T09:00:00.000Z',
      statut_code: 'valide_envoi_formation',
      statut_libelle: 'Validé - envoyé en formation',
      utilisateur_nom: 'Dupont',
      utilisateur_prenom: 'Marc',
      role_libelle: 'Formateur',
    },
  ]);

  const historique = await dossierService.listerHistoriqueFormation(ENTITE, 42);

  assert.equal(historique.length, 1);
  assert.deepEqual(historique[0], {
    dateEnvoi: '2026-08-10T09:00:00.000Z',
    commentaireEnvoi: 'Envoyé en formation cuisine.',
    envoyeParNom: 'Dupont',
    envoyeParPrenom: 'Marc',
    envoyeParRole: 'Formateur',
    dateResultat: null,
    resultatCode: null,
    resultatLibelle: null,
    commentaireResultat: null,
    decideParNom: null,
    decideParPrenom: null,
    decideParRole: null,
  });
});

test('listerHistoriqueFormation associe le résultat (Formation non validée) à son envoi, avec son propre commentaire/auteur', async (t) => {
  mockerBase(t);
  t.mock.method(dossierRepository, 'listerHistoriqueFormation', async () => [
    {
      commentaire: 'Envoyé en formation cuisine.',
      date_changement: '2026-08-10T09:00:00.000Z',
      statut_code: 'valide_envoi_formation',
      statut_libelle: 'Validé - envoyé en formation',
      utilisateur_nom: 'Dupont',
      utilisateur_prenom: 'Marc',
      role_libelle: 'Formateur',
    },
    {
      commentaire: 'Absences répétées, non validé par le centre de formation.',
      date_changement: '2026-08-20T14:00:00.000Z',
      statut_code: 'formation_non_validee',
      statut_libelle: 'Formation non validée',
      utilisateur_nom: 'Martin',
      utilisateur_prenom: 'Julie',
      role_libelle: 'Formateur',
    },
  ]);

  const historique = await dossierService.listerHistoriqueFormation(ENTITE, 42);

  assert.equal(historique.length, 1);
  assert.equal(historique[0].resultatCode, 'formation_non_validee');
  assert.equal(historique[0].resultatLibelle, 'Formation non validée');
  assert.equal(historique[0].dateResultat, '2026-08-20T14:00:00.000Z');
  assert.equal(historique[0].commentaireResultat, 'Absences répétées, non validé par le centre de formation.');
  assert.equal(historique[0].decideParNom, 'Martin');
  assert.equal(historique[0].decideParPrenom, 'Julie');
});

// Couvre le cas confirmé sur le workflow réel : replanifier_test repart de valide_envoi_formation
// vers test_planifie (voir workflow.config.json ACCECIT), donc un dossier peut être renvoyé en
// formation PLUSIEURS fois avant une décision définitive — chaque envoi doit rester une entrée
// distincte, avec son propre résultat s'il en a un, jamais mélangé avec les autres.
test('listerHistoriqueFormation distingue plusieurs envois en formation du même dossier, la plus récente entrée en premier', async (t) => {
  mockerBase(t);
  t.mock.method(dossierRepository, 'listerHistoriqueFormation', async () => [
    // 1er envoi, non validé, puis (implicitement) replanifié — pas représenté ici, seules les 3
    // lignes formation comptent pour ce module.
    {
      commentaire: 'Premier envoi.',
      date_changement: '2026-07-01T09:00:00.000Z',
      statut_code: 'valide_envoi_formation',
      statut_libelle: 'Validé - envoyé en formation',
      utilisateur_nom: 'Dupont',
      utilisateur_prenom: 'Marc',
      role_libelle: 'Formateur',
    },
    {
      commentaire: 'Non validé la première fois.',
      date_changement: '2026-07-10T09:00:00.000Z',
      statut_code: 'formation_non_validee',
      statut_libelle: 'Formation non validée',
      utilisateur_nom: 'Dupont',
      utilisateur_prenom: 'Marc',
      role_libelle: 'Formateur',
    },
    // 2e envoi, après replanification/nouveau test, validé cette fois.
    {
      commentaire: 'Second envoi après nouveau test.',
      date_changement: '2026-08-10T09:00:00.000Z',
      statut_code: 'valide_envoi_formation',
      statut_libelle: 'Validé - envoyé en formation',
      utilisateur_nom: 'Martin',
      utilisateur_prenom: 'Julie',
      role_libelle: 'Inspecteur',
    },
    {
      commentaire: 'Validé la seconde fois, très bon comportement.',
      date_changement: '2026-08-20T09:00:00.000Z',
      statut_code: 'valide_pret_embauche',
      statut_libelle: "Validé - prêt à l'embauche",
      utilisateur_nom: 'Martin',
      utilisateur_prenom: 'Julie',
      role_libelle: 'Inspecteur',
    },
  ]);

  const historique = await dossierService.listerHistoriqueFormation(ENTITE, 42);

  assert.equal(historique.length, 2);
  // Plus récent en premier.
  assert.equal(historique[0].commentaireEnvoi, 'Second envoi après nouveau test.');
  assert.equal(historique[0].resultatCode, 'valide_pret_embauche');
  assert.equal(historique[0].commentaireResultat, 'Validé la seconde fois, très bon comportement.');
  assert.equal(historique[1].commentaireEnvoi, 'Premier envoi.');
  assert.equal(historique[1].resultatCode, 'formation_non_validee');
  assert.equal(historique[1].commentaireResultat, 'Non validé la première fois.');
});

test("listerHistoriqueFormation renvoie un tableau vide (pas d'erreur) pour un dossier jamais envoyé en formation", async (t) => {
  mockerBase(t);
  t.mock.method(dossierRepository, 'listerHistoriqueFormation', async () => []);

  const historique = await dossierService.listerHistoriqueFormation(ENTITE, 42);

  assert.deepEqual(historique, []);
});

test("listerHistoriqueFormation rejette un dossier introuvable pour l'entité (garde IDOR)", async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(dossierRepository, 'trouverDossierParId', async () => undefined);
  const listerMock = t.mock.method(dossierRepository, 'listerHistoriqueFormation', async () => []);

  await assert.rejects(() => dossierService.listerHistoriqueFormation(ENTITE, 999), /introuvable/);
  assert.equal(listerMock.mock.calls.length, 0);
});

// inscrireCandidat — NIR facultatif, email TOUJOURS obligatoire (décision utilisateur,
// 2026-09-04, revenue sur une extension à tort appliquée à l'email dans un chantier précédent —
// voir donneesInscriptionSchema.email plus haut). Payload minimal valide pour
// donneesInscriptionSchema (typePoste 'bureau', pas d'expérience, case vivier décochée, pour n'avoir à
// satisfaire aucun .refine() annexe qui ne concerne pas ce qui est testé ici) — `nir` absent par
// défaut (facultatif), `email` toujours valide par défaut (obligatoire), chaque test ne
// surchargeant que ce qui le concerne.
const TRX_MARQUEUR = { estUneTransaction: true };

function payloadInscriptionValide(surcharges = {}) {
  return {
    civilite: 'monsieur',
    nom: 'Dupont',
    lieuNaissance: 'Paris',
    nationalite: 'Française',
    prenom: 'Jean',
    dateNaissance: '1990-01-01',
    situationFamiliale: 'celibataire',
    adresse: '1 rue de la Paix',
    codePostal: '75001',
    ville: 'Paris',
    telephone: '0601020304',
    email: 'candidat@exemple.fr',
    contactUrgenceNom: 'Martin',
    contactUrgenceTelephone: '0601020305',
    estEtudiant: false,
    disponibiliteImmediate: true,
    creneaux: ['6h-9h'],
    joursDisponibles: ['lundi'],
    typePoste: 'bureau',
    posteBureau: ['nettoyage'],
    experience: 'aucune',
    commentConnu: 'bouche_a_oreille',
    cas1CmuC: 'non',
    cas2Ame: 'non',
    cas3MutuelleIndividuelle: 'non',
    cas4MutuelleCollective: 'non',
    vivierAccepte: false,
    versionNotice: NOTICE_RGPD_VERSION,
    charteMention: 'Lu et Approuvé',
    charteSignatureImage: 'data:image/png;base64,AAAA',
    ...surcharges,
  };
}

// Mocks communs à inscrireCandidat, au-delà de trouverCandidatParNirHash/trouverCandidatParEmail/
// insererCandidat (vérifiés explicitement par chaque test ci-dessous) : le reste de la transaction
// (création du dossier, écriture des blocs, signature de charte) n'est pas ce qui est sous test
// ici, donc réduit au minimum qui fait passer inscrireCandidat sans lever.
function mockerRestantInscription(t) {
  t.mock.method(db, 'obtenirKnex', async () => ({ transaction: async (fn) => fn(TRX_MARQUEUR) }));
  t.mock.method(dossierRepository, 'trouverStatutInitial', async () => ({ id: 1 }));
  t.mock.method(dossierRepository, 'creerDossier', async () => 42);
  t.mock.method(homonymes, 'calculerRangHomonyme', async () => 0);
  t.mock.method(dossierRepository, 'enregistrerDonneesBloc', async () => {});
  t.mock.method(dossierRepository, 'trouverCharteActive', async () => ({ id: 7 }));
  t.mock.method(dossierRepository, 'enregistrerSignatureCharte', async () => {});
  t.mock.method(vivierRepository, 'enregistrerChoix', async () => {});
  t.mock.method(workflowRepository, 'trouverTransition', async () => null);
}

test('inscrireCandidat accepte un dossier sans NIR (facultatif), et enregistre nirChiffre/nirIv/nirHash à null', async (t) => {
  mockerRestantInscription(t);
  const nirHashMock = t.mock.method(dossierRepository, 'trouverCandidatParNirHash', async () => {
    throw new Error('ne doit pas être appelée : aucun NIR renseigné');
  });
  const emailMock = t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  const insererMock = t.mock.method(dossierRepository, 'insererCandidat', async () => 99);

  const resultat = await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '' }));

  assert.deepEqual(resultat, { candidatId: 99, dossierId: 42 });
  assert.equal(nirHashMock.mock.calls.length, 0);
  // L'email, lui, reste TOUJOURS vérifié (obligatoire) — contrairement au NIR.
  assert.equal(emailMock.mock.calls.length, 1);
  const donneesInserees = insererMock.mock.calls[0].arguments[1];
  assert.equal(donneesInserees.nirChiffre, null);
  assert.equal(donneesInserees.nirIv, null);
  assert.equal(donneesInserees.nirHash, null);
  assert.equal(donneesInserees.email, 'candidat@exemple.fr');
});

// « Êtes-vous étudiant ? » (2026-10-01, migration 074) : réponse obligatoire à l'inscription.
test('inscrireCandidat : réponse « étudiant » absente (ou non booléenne) -> refus explicite, rien n’est écrit', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  const insererMock = t.mock.method(dossierRepository, 'insererCandidat', async () => 99);
  const { estEtudiant: _ignore, ...sansReponse } = payloadInscriptionValide();
  for (const donnees of [sansReponse, payloadInscriptionValide({ estEtudiant: null }), payloadInscriptionValide({ estEtudiant: 'oui' })]) {
    await assert.rejects(
      () => dossierService.inscrireCandidat(ENTITE, { ...donnees, nir: '' }),
      (erreur) => erreur.issues?.some((i) => i.path[0] === 'estEtudiant' && i.message === 'Veuillez indiquer si vous êtes étudiant.'),
    );
  }
  assert.equal(insererMock.mock.callCount(), 0);
});

test('inscrireCandidat : « Oui » et « Non » enregistrés tels quels sur le dossier (est_etudiant)', async (t) => {
  for (const reponse of [true, false]) {
    await t.test(String(reponse), async (st) => {
      mockerRestantInscription(st);
      st.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
      st.mock.method(dossierRepository, 'insererCandidat', async () => 99);
      await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', estEtudiant: reponse }));
      assert.equal(dossierRepository.creerDossier.mock.calls[0].arguments[1].estEtudiant, reponse);
    });
  }
});

test('« Disponible immédiatement » inchangé : valeur envoyée enregistrée telle quelle dans le bloc disponibilites', async (t) => {
  for (const valeur of [true, false]) {
    await t.test(String(valeur), async (st) => {
      mockerRestantInscription(st);
      st.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
      st.mock.method(dossierRepository, 'insererCandidat', async () => 99);
      const surcharges = valeur ? {} : { disponibiliteImmediate: false, dateDebut: '2026-10-15' };
      await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', ...surcharges }));
      const bloc = dossierRepository.enregistrerDonneesBloc.mock.calls.find((appel) => appel.arguments[1].blocCode === 'disponibilites');
      assert.equal(bloc.arguments[1].donnees.disponibiliteImmediate, valeur);
    });
  }
});

// Régression audit 2026-09-09 : NOM_REGEX (nom/ville/contactUrgenceNom) rejetait à tort les deux
// seules nationalités de nationalites.js à comporter des parenthèses — désambiguïsation légitime
// entre les deux "Congolaise" (Congo-Brazzaville vs RDC, même gentilé, pays distincts), pas une
// valeur mal formée. NATIONALITE_REGEX (dédié à ce seul champ) doit désormais les accepter.
test('inscrireCandidat accepte une nationalité avec parenthèses ("Congolaise (RDC)", "Congolaise (Congo-Brazzaville)")', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParNirHash', async () => undefined);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  const insererMock = t.mock.method(dossierRepository, 'insererCandidat', async () => 99);

  for (const nationalite of ['Congolaise (RDC)', 'Congolaise (Congo-Brazzaville)']) {
    await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', nationalite }));
  }

  assert.equal(insererMock.mock.calls.length, 2);
  assert.equal(insererMock.mock.calls[0].arguments[1].nationalite, 'Congolaise (RDC)');
  assert.equal(insererMock.mock.calls[1].arguments[1].nationalite, 'Congolaise (Congo-Brazzaville)');
});

// NATIONALITE_REGEX reste borné : parenthèses tolérées, mais toujours aucun chiffre ni caractère
// de contrôle — élargissement volontairement étroit, pas un simple retrait de toute restriction.
test('inscrireCandidat rejette toujours une nationalité contenant un chiffre', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'insererCandidat', async () => {
    throw new Error('ne doit pas être appelée : nationalité invalide, la validation doit échouer avant');
  });

  await assert.rejects(
    () => dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', nationalite: 'Congolaise2' })),
    (erreur) => erreur.name === 'ZodError',
  );
});

test('inscrireCandidat rejette une inscription sans email (obligatoire, non concerné par la facultativité du NIR)', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'insererCandidat', async () => {
    throw new Error('ne doit pas être appelée : email manquant, la validation doit échouer avant');
  });

  await assert.rejects(
    () => dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', email: '' })),
    (erreur) => erreur.name === 'ZodError',
  );
});

test("inscrireCandidat accepte la mention de charte recopiée sans accent ('lu et approuve')", async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  t.mock.method(dossierRepository, 'insererCandidat', async () => 100);

  const resultat = await dossierService.inscrireCandidat(
    ENTITE,
    payloadInscriptionValide({ nir: '', email: 'candidat@exemple.fr', charteMention: 'lu et approuve' }),
  );

  assert.deepEqual(resultat, { candidatId: 100, dossierId: 42 });
});

test('inscrireCandidat rejette une mention de charte qui ne correspond à aucune variante attendue', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  t.mock.method(dossierRepository, 'insererCandidat', async () => {
    throw new Error('ne doit pas être appelée : validation de la mention attendue en échec');
  });

  await assert.rejects(
    () =>
      dossierService.inscrireCandidat(
        ENTITE,
        payloadInscriptionValide({ nir: '', email: 'candidat@exemple.fr', charteMention: 'pas d\'accord' }),
      ),
    (erreur) => erreur.name === 'ZodError',
  );
});

// Infobulle "Test planifié" (audit 2026-09-14, colonne "Statut", TableauDeBordAccueil.jsx) —
// dossierRepository.listerDossiers renvoie les 3 champs plats du LEFT JOIN LATERAL
// (rendezvous_test_date_heure/rendezvous_test_formateur_prenom/rendezvous_test_formateur_nom),
// regroupés ici en un seul objet `rendezvousTestActif` (ou null) pour que le front n'ait qu'une
// seule vérification à faire.
test('listerDossiers regroupe les 3 champs rendez-vous_test_* en un objet rendezvousTestActif', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(dossierRepository, 'listerDossiers', async () => [
    {
      id: 12,
      candidat_nom: 'Girard',
      donnees_disponibilites: null,
      donnees_coordonnees: null,
      rendezvous_test_date_heure: new Date('2026-09-20T14:00:00.000Z'),
      rendezvous_test_formateur_prenom: 'Jeanne',
      rendezvous_test_formateur_nom: 'Dupont',
    },
  ]);

  const [dossier] = await dossierService.listerDossiers(ENTITE, {});

  assert.deepEqual(dossier.rendezvousTestActif, {
    dateHeure: new Date('2026-09-20T14:00:00.000Z'),
    formateurPrenom: 'Jeanne',
    formateurNom: 'Dupont',
  });
  // Les 3 champs plats d'origine ne doivent pas fuiter tels quels dans l'objet renvoyé au front.
  assert.equal('rendezvous_test_date_heure' in dossier, false);
});

test('listerDossiers renvoie rendezvousTestActif à null pour un dossier sans rendez-vous de test actif', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(dossierRepository, 'listerDossiers', async () => [
    {
      id: 13,
      candidat_nom: 'Curie',
      donnees_disponibilites: null,
      donnees_coordonnees: null,
      rendezvous_test_date_heure: null,
      rendezvous_test_formateur_prenom: null,
      rendezvous_test_formateur_nom: null,
    },
  ]);

  const [dossier] = await dossierService.listerDossiers(ENTITE, {});

  assert.equal(dossier.rendezvousTestActif, null);
});

// obtenirDossier complète le dossier par les rendez-vous actifs et les dossiers blacklistés correspondants.
function mockerComplementsObtenirDossier(t, { rendezvousActifs = [], correspondants = [], statutAvant = null } = {}) {
  t.mock.method(rendezvousRepository, 'listerRendezvousActifsDossier', async () => rendezvousActifs);
  t.mock.method(dossierRepository, 'trouverDossiersBlacklistesCorrespondants', async () => correspondants);
  t.mock.method(dossierRepository, 'trouverStatutParId', async () => statutAvant);
}

// Badge "Statut forcé manuellement" (audit 2026-09-22, dossiers #16/#54, étendu à Validation.jsx
// section "Changement de statut manuel/forcé") — même coercition que
// rendezvousService.listerRendezvousTest : `statut_force` brut (dossierRepository.
// trouverDossierAvecStatutParId) vaut `null` tant qu'aucun changement de statut n'est encore
// tracé pour ce dossier, jamais mis en front sans normalisation.
test('obtenirDossier expose statutForce=true quand le dernier changement de statut du dossier est un forçage', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  mockerComplementsObtenirDossier(t);
  t.mock.method(dossierRepository, 'trouverDossierAvecStatutParId', async () => ({
    id: 16,
    statut_force: true,
    statut_force_le: '2026-09-17T09:45:28.754Z',
    statut_force_par_prenom: 'Cheick',
    statut_force_par_nom: 'Ibrahima',
    statut_force_commentaire: 'embauchée le 4 Septembre',
    donnees_disponibilites: null,
  }));

  const dossier = await dossierService.obtenirDossier(ENTITE, 16);

  assert.equal(dossier.statutForce, true);
  assert.equal(dossier.statut_force_par_prenom, 'Cheick');
  assert.equal(dossier.statut_force_commentaire, 'embauchée le 4 Septembre');
});

test("obtenirDossier expose statutForce=false (jamais null) quand le dossier n'a aucun changement de statut forcé tracé", async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  mockerComplementsObtenirDossier(t);
  t.mock.method(dossierRepository, 'trouverDossierAvecStatutParId', async () => ({
    id: 108,
    statut_force: null,
    statut_force_le: null,
    statut_force_par_prenom: null,
    statut_force_par_nom: null,
    statut_force_commentaire: null,
    donnees_disponibilites: null,
  }));

  const dossier = await dossierService.obtenirDossier(ENTITE, 108);

  assert.equal(dossier.statutForce, false);
});

test('obtenirDossier signale les rendez-vous actifs et les dossiers blacklistés correspondants (réinscription)', async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(dossierRepository, 'trouverDossierAvecStatutParId', async () => ({
    id: 200,
    statut_code: 'test_planifie',
    statut_force: null,
    donnees_disponibilites: null,
  }));
  mockerComplementsObtenirDossier(t, {
    rendezvousActifs: [{ id: 7, type_rdv: 'test', date_heure: '2026-11-20T09:00:00Z', statut: 'prevu' }],
    correspondants: [{ dossierId: 12, critere: 'nir' }],
  });

  const dossier = await dossierService.obtenirDossier(ENTITE, 200);

  assert.deepEqual(dossier.rendezvousActifs, [{ id: 7, type: 'test', dateHeure: '2026-11-20T09:00:00Z', statut: 'prevu' }]);
  assert.deepEqual(dossier.blacklistsCorrespondants, [{ dossierId: 12, critere: 'nir' }]);
  assert.equal(dossier.statutAvantBlacklist, null);
});

test("obtenirDossier expose le statut d'avant le blacklistage d'un dossier blacklisté", async (t) => {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  t.mock.method(dossierRepository, 'trouverDossierAvecStatutParId', async () => ({
    id: 201,
    statut_code: 'blackliste',
    statut_avant_blacklist_id: 11,
    statut_force: null,
    donnees_disponibilites: null,
  }));
  mockerComplementsObtenirDossier(t, { statutAvant: { code: 'test_planifie', libelle: 'Test planifié' } });

  const dossier = await dossierService.obtenirDossier(ENTITE, 201);

  assert.deepEqual(dossier.statutAvantBlacklist, { code: 'test_planifie', libelle: 'Test planifié' });
});

// calculerDisponibiliteEffective (audit 2026-09-28, filtre "Disponibilité des candidats prêts à
// l'embauche") — fonction pure, aucun mock nécessaire.
test('calculerDisponibiliteEffective : sans correction, disponibilite immédiate déclarée -> dateDebut null (jamais de date, même vide)', () => {
  const effective = dossierService.calculerDisponibiliteEffective(
    { disponibiliteImmediate: true, dateDebut: '', dateFin: '' },
    null,
  );
  assert.deepEqual(effective, { dateDebut: null, dateFin: null, corrigee: false, nonRenseignee: false, correction: null });
});

test('calculerDisponibiliteEffective : sans correction, date de début déclarée, pas de date de fin', () => {
  const effective = dossierService.calculerDisponibiliteEffective(
    { disponibiliteImmediate: false, dateDebut: '2026-10-15', dateFin: '' },
    null,
  );
  assert.deepEqual(effective, { dateDebut: '2026-10-15', dateFin: null, corrigee: false, nonRenseignee: false, correction: null });
});

test('calculerDisponibiliteEffective : sans correction, date de début ET de fin déclarées', () => {
  const effective = dossierService.calculerDisponibiliteEffective(
    { disponibiliteImmediate: false, dateDebut: '2026-10-15', dateFin: '2026-11-30' },
    null,
  );
  assert.deepEqual(effective, { dateDebut: '2026-10-15', dateFin: '2026-11-30', corrigee: false, nonRenseignee: false, correction: null });
});

// nonRenseignee (audit 2026-09-28, ajustement affichage colonne "Statut") — un dossier SANS bloc
// 'disponibilites' du tout (donneesDeclarees null : dossier jamais rempli) doit être distingué
// d'une disponibilité réellement déclarée "immédiate" — sans ce champ, les deux retombaient sur
// EXACTEMENT le même { dateDebut: null, dateFin: null }, impossible à distinguer côté front (voir
// TableauDeBordAccueil.jsx, "Dispo : non renseignée").
test("calculerDisponibiliteEffective : AUCUN bloc 'disponibilites' déclaré ET aucune correction -> nonRenseignee: true (distinct d'une disponibilité immédiate)", () => {
  const effective = dossierService.calculerDisponibiliteEffective(null, null);
  assert.deepEqual(effective, { dateDebut: null, dateFin: null, corrigee: false, nonRenseignee: true, correction: null });
});

test("calculerDisponibiliteEffective : une correction sur un dossier sans déclaration d'origine -> nonRenseignee reste false (une correction renseigne TOUJOURS une date concrète)", () => {
  const effective = dossierService.calculerDisponibiliteEffective(null, {
    dateDebut: '2026-10-15',
    dateFin: null,
    commentaire: 'Confirmé par téléphone',
    auteurPrenom: 'Awa',
    auteurNom: 'Diallo',
    date: '2026-09-28T10:00:00.000Z',
  });
  assert.equal(effective.nonRenseignee, false);
  assert.equal(effective.corrigee, true);
});

// La correction fait foi ENTIÈREMENT (jamais un mélange champ à champ avec la déclaration) — même
// si la déclaration d'origine portait une date de fin, une correction SANS date de fin doit
// rendre une disponibilité effective SANS date de fin (pas celle, différente, de la déclaration).
test('calculerDisponibiliteEffective : une correction sans date de fin ne retombe JAMAIS sur la date de fin déclarée', () => {
  const effective = dossierService.calculerDisponibiliteEffective(
    { disponibiliteImmediate: false, dateDebut: '2026-01-01', dateFin: '2026-02-01' },
    { dateDebut: '2026-10-15', dateFin: null, commentaire: 'Confirmé par téléphone', auteurPrenom: 'Awa', auteurNom: 'Diallo', date: '2026-09-28T10:00:00.000Z' },
  );
  assert.deepEqual(effective, {
    dateDebut: '2026-10-15',
    dateFin: null,
    corrigee: true,
    nonRenseignee: false,
    correction: { commentaire: 'Confirmé par téléphone', auteurPrenom: 'Awa', auteurNom: 'Diallo', date: '2026-09-28T10:00:00.000Z' },
  });
});

test('calculerDisponibiliteEffective : une correction a TOUJOURS une date de début concrète, jamais "immédiate" (dateDebut jamais null si corrigée)', () => {
  const effective = dossierService.calculerDisponibiliteEffective(
    { disponibiliteImmediate: true, dateDebut: '', dateFin: '' },
    { dateDebut: '2026-09-28', dateFin: '2026-12-31', commentaire: 'RAS', auteurPrenom: 'Awa', auteurNom: 'Diallo', date: '2026-09-28T10:00:00.000Z' },
  );
  assert.equal(effective.dateDebut, '2026-09-28');
  assert.notEqual(effective.dateDebut, null);
});

// --- Question AME (remplace l'ACS) ---

test('inscrireCandidat enregistre cas2Ame dans le bloc mutuelle, sans aucune clé cas2Acs', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  t.mock.method(dossierRepository, 'insererCandidat', async () => 99);
  await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', cas2Ame: 'oui' }));
  const bloc = dossierRepository.enregistrerDonneesBloc.mock.calls.find((appel) => appel.arguments[1].blocCode === 'mutuelle');
  assert.equal(bloc.arguments[1].donnees.cas2Ame, 'oui');
  assert.equal('cas2Acs' in bloc.arguments[1].donnees, false);
});

test('inscrireCandidat : cas2Ame obligatoire, rien n’est écrit sans réponse', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  const insererMock = t.mock.method(dossierRepository, 'insererCandidat', async () => 99);
  await assert.rejects(() => dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', cas2Ame: undefined })));
  assert.equal(insererMock.mock.callCount(), 0);
});

test('inscrireCandidat : certification refusée si l’AME est « oui »', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  const insererMock = t.mock.method(dossierRepository, 'insererCandidat', async () => 99);
  await assert.rejects(() =>
    dossierService.inscrireCandidat(
      ENTITE,
      payloadInscriptionValide({ nir: '', cas2Ame: 'oui', certificationAucuneDispense: true }),
    ),
  );
  assert.equal(insererMock.mock.callCount(), 0);
});

// Notice RGPD : l'inscription ne dépend d'aucun consentement. La case vivier, cochée ou non, est enregistrée dans
// consentements_vivier (version de la notice, source), sans horodatage fourni par l'application.
test('inscrireCandidat : soumis case vivier cochée ET décochée, choix enregistré avec la version de la notice', async (t) => {
  for (const vivierAccepte of [true, false]) {
    await t.test(String(vivierAccepte), async (st) => {
      mockerRestantInscription(st);
      st.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
      st.mock.method(dossierRepository, 'insererCandidat', async () => 99);
      const resultat = await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', vivierAccepte }));
      assert.deepEqual(resultat, { candidatId: 99, dossierId: 42 });
      const appels = vivierRepository.enregistrerChoix.mock.calls;
      assert.equal(appels.length, 1);
      assert.equal(appels[0].arguments[0], TRX_MARQUEUR, 'dans la transaction de l’inscription');
      assert.deepEqual(appels[0].arguments[1], {
        candidatId: 99,
        accepte: vivierAccepte,
        versionNotice: NOTICE_RGPD_VERSION,
        source: 'formulaire_inscription',
      });
    });
  }
});

test('inscrireCandidat : un horodatage envoyé par le client est ignoré (fixé par la base)', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  t.mock.method(dossierRepository, 'insererCandidat', async () => 99);
  await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', vivierAccepte: true, horodatage: '2000-01-01T00:00:00Z' }));
  const choix = vivierRepository.enregistrerChoix.mock.calls[0].arguments[1];
  assert.equal('horodatage' in choix, false);
});

test('inscrireCandidat : plus de bloc « consentement_rgpd » écrit ni de signature exigée ; les anciens champs sont ignorés', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  t.mock.method(dossierRepository, 'insererCandidat', async () => 99);
  // L'ancien « Je n'autorise pas » ne bloque plus rien, l'ancien « J'autorise » sans signature non plus.
  for (const consentementDiffusion of ['refuse', 'autorise']) {
    await dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', consentementDiffusion, signatureImage: '' }));
  }
  const blocs = dossierRepository.enregistrerDonneesBloc.mock.calls.map((appel) => appel.arguments[1].blocCode);
  assert.equal(blocs.includes('consentement_rgpd'), false);
  assert.equal(vivierRepository.enregistrerChoix.mock.calls.length, 2);
});

test('inscrireCandidat : choix vivier absent ou version de notice périmée -> refus, rien n’est écrit', async (t) => {
  mockerRestantInscription(t);
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  const insererMock = t.mock.method(dossierRepository, 'insererCandidat', async () => 99);
  const { vivierAccepte: _ignore, ...sansChoix } = payloadInscriptionValide({ nir: '' });
  await assert.rejects(() => dossierService.inscrireCandidat(ENTITE, sansChoix));
  await assert.rejects(
    () => dossierService.inscrireCandidat(ENTITE, payloadInscriptionValide({ nir: '', versionNotice: '2020-01-v0' })),
    (erreur) => erreur.issues?.some((i) => i.path[0] === 'versionNotice' && /recharger la page/.test(i.message)),
  );
  assert.equal(insererMock.mock.callCount(), 0);
  assert.equal(vivierRepository.enregistrerChoix.mock.callCount(), 0);
});

function payloadModification(surcharges = {}) {
  const { nir, estEtudiant, vivierAccepte, versionNotice, charteMention, charteSignatureImage, ...reste } = payloadInscriptionValide();
  return { ...reste, ...surcharges };
}

function mockerModification(t, mutuelleExistante) {
  t.mock.method(db, 'obtenirKnex', async () => ({ transaction: async (fn) => fn(TRX_MARQUEUR) }));
  t.mock.method(dossierRepository, 'trouverDossierParId', async () => ({ id: 42, candidat_id: 5 }));
  t.mock.method(dossierRepository, 'trouverCandidatParEmail', async () => undefined);
  t.mock.method(dossierRepository, 'mettreAJourCandidat', async () => {});
  t.mock.method(dossierRepository, 'trouverDonneesBloc', async () => mutuelleExistante);
  t.mock.method(dossierRepository, 'mettreAJourDonneesBloc', async () => {});
  t.mock.method(dossierRepository, 'trouverInscriptionCompleteParDossierId', async () => ({}));
}

function blocMutuelleEcrit() {
  return dossierRepository.mettreAJourDonneesBloc.mock.calls.find((a) => a.arguments[1].blocCode === 'mutuelle').arguments[1].donnees;
}

test('modifierInscription d’un ancien dossier sans AME : AME facultative, ACS conservée telle quelle', async (t) => {
  mockerModification(t, { cas1CmuC: 'non', cas2Acs: 'oui', certificationAucuneDispense: false });
  for (const vide of [undefined, '']) {
    await dossierService.modifierInscription(ENTITE, 42, payloadModification({ cas2Ame: vide }));
    const donnees = blocMutuelleEcrit();
    assert.equal(donnees.cas2Acs, 'oui');
    assert.equal(donnees.cas2Ame, undefined);
  }
});

test('modifierInscription : l’AME renseignée est enregistrée et n’invente pas d’ACS si absente', async (t) => {
  mockerModification(t, { cas1CmuC: 'non', cas2Ame: 'non' });
  await dossierService.modifierInscription(ENTITE, 42, payloadModification({ cas2Ame: 'oui' }));
  const donnees = blocMutuelleEcrit();
  assert.equal(donnees.cas2Ame, 'oui');
  assert.equal('cas2Acs' in donnees, false);
});

test('modifierInscription : certification refusée si l’AME est « oui »', async (t) => {
  mockerModification(t, {});
  await assert.rejects(() =>
    dossierService.modifierInscription(ENTITE, 42, payloadModification({ cas2Ame: 'oui', certificationAucuneDispense: true })),
  );
});
