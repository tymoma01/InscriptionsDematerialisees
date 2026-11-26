const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../../db/knex');
const journalAudit = require('../../core/audit/journalAudit');
const demandeDpaeService = require('../../core/dpae/demandeDpaeService');
const notesDemandeDpaeService = require('../../core/dpae/notesDemandeDpaeService');
const tableauDeBordDpaeService = require('../../core/dpae/tableauDeBordDpaeService');
const dpaeRouter = require('./dpae.routes');

const { demandeBodySchema, modificationBodySchema } = dpaeRouter;

// Testé sur le VRAI schéma monté sur POST /api/dpae (exporté par dpae.routes.js, même convention
// que dossiers.routes.test.js).
const DEMANDE_VALIDE = {
  typeDemande: 'nouvelle_embauche',
  salarieNom: 'Martin',
  salariePrenom: 'Léa',
  salarieDejaEmploye: false,
  sitesAffectationIds: [10],
  poste: 'equipier',
  typeContrat: 'cdi',
  dateDebut: '2026-10-12',
  verifBesoinHotel: true,
  verifTousJoursInclus: true,
  verifNonPlanification: true,
};

const MESSAGE_SITES_OBLIGATOIRES = "Au moins un site d'affectation est obligatoire.";

// Site(s) d'affectation (référentiel, migration 069, 2026-09-29) — remplace l'ancien champ texte
// `hotel` obligatoire. L'existence/l'état actif/l'entité de chaque id sont vérifiés par le service
// (voir demandeDpaeService.test.js), ce schéma ne garantit que la forme de la liste.
test("POST /api/dpae : un site d'affectation -> accepté ; plusieurs sites -> acceptés, tous conservés", () => {
  assert.deepEqual(demandeBodySchema.parse(DEMANDE_VALIDE).sitesAffectationIds, [10]);
  assert.deepEqual(demandeBodySchema.parse({ ...DEMANDE_VALIDE, sitesAffectationIds: [10, 11, 12] }).sitesAffectationIds, [10, 11, 12]);
});

test("POST /api/dpae : liste de sites vide ou absente -> refus « Au moins un site d'affectation est obligatoire. »", () => {
  const { sitesAffectationIds: _ids, ...sansSites } = DEMANDE_VALIDE;
  for (const [cas, donnees] of [
    ['vide', { ...DEMANDE_VALIDE, sitesAffectationIds: [] }],
    ['absente', sansSites],
  ]) {
    const resultat = demandeBodySchema.safeParse(donnees);
    assert.equal(resultat.success, false, cas);
    assert.deepEqual(resultat.error.flatten().fieldErrors.sitesAffectationIds, [MESSAGE_SITES_OBLIGATOIRES], cas);
  }
});

test('POST /api/dpae : un même site deux fois dans la liste -> refus', () => {
  const resultat = demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, sitesAffectationIds: [10, 11, 10] });
  assert.equal(resultat.success, false);
  assert.deepEqual(resultat.error.flatten().fieldErrors.sitesAffectationIds, [
    "Un même site d'affectation ne peut pas être sélectionné deux fois.",
  ]);
});

// Premier jour : obligatoire pour TOUS les types de demande (le formulaire l'affiche sans
// distinction de typeDemande).
const MESSAGE_DATE_DEBUT_OBLIGATOIRE = 'Le premier jour est obligatoire.';

test('POST /api/dpae : premier jour absent ou vide -> refus « Le premier jour est obligatoire. », quel que soit le type de demande', () => {
  const { dateDebut: _date, ...sansDateDebut } = DEMANDE_VALIDE;
  for (const typeDemande of [
    'nouvelle_embauche',
    'prolongation',
    'ajout_retrait_jours',
    'passage_cdi',
    'changement_horaires_affectation',
  ]) {
    for (const [cas, donnees] of [
      ['absent', { ...sansDateDebut, typeDemande }],
      ['vide', { ...DEMANDE_VALIDE, typeDemande, dateDebut: '' }],
    ]) {
      const resultat = demandeBodySchema.safeParse(donnees);
      assert.equal(resultat.success, false, `${typeDemande} / ${cas}`);
      assert.deepEqual(resultat.error.flatten().fieldErrors.dateDebut, [MESSAGE_DATE_DEBUT_OBLIGATOIRE], `${typeDemande} / ${cas}`);
    }
  }
});

test('POST /api/dpae : premier jour renseigné -> accepté', () => {
  const resultat = demandeBodySchema.safeParse(DEMANDE_VALIDE);
  assert.equal(resultat.success, true);
  assert.equal(resultat.data.dateDebut, '2026-10-12');
});

test("POST /api/dpae : l'ancien champ texte hotel n'est plus exigé (toléré s'il est fourni)", () => {
  assert.equal(demandeBodySchema.safeParse(DEMANDE_VALIDE).success, true);
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, hotel: 'Hôtel du Cadran' }).success, true);
});

test("POST /api/dpae : le champ Entité (division) reste facultatif (inchangé)", () => {
  assert.equal(demandeBodySchema.safeParse(DEMANDE_VALIDE).success, true);
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, division: '' }).success, true);
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, division: 'hotellerie' }).success, true);
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, division: 'tertiaire' }).success, true);
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, division: 'autre' }).success, true);
  // Anciens codes : plus acceptés (convertis par la migration 080).
  for (const ancien of ['acchot', 'rm']) assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, division: ancien }).success, false, ancien);
});

// "Nom du salarié remplacé" obligatoire uniquement pour un CDD de remplacement.
const MESSAGE_SALARIE_REMPLACE = 'Le nom du salarié remplacé est obligatoire pour un CDD de remplacement.';
const CDD_REMPLACEMENT = { ...DEMANDE_VALIDE, typeContrat: 'cdd', motifCdd: 'remplacement_absent', dateFin: '2026-10-20' };

test('POST /api/dpae : CDD de remplacement sans nom du salarié remplacé (absent, vide ou espaces) -> refusé avec le message dédié', () => {
  for (const [cas, donnees] of [
    ['absent', CDD_REMPLACEMENT],
    ['vide', { ...CDD_REMPLACEMENT, salarieRemplaceNom: '' }],
    ['espaces', { ...CDD_REMPLACEMENT, salarieRemplaceNom: '   ' }],
  ]) {
    const resultat = demandeBodySchema.safeParse(donnees);
    assert.equal(resultat.success, false, cas);
    assert.deepEqual(resultat.error.flatten().fieldErrors.salarieRemplaceNom, [MESSAGE_SALARIE_REMPLACE], cas);
  }
});

test("POST /api/dpae : CDD de remplacement avec nom du salarié remplacé -> accepté (date de fin d'absence toujours facultative)", () => {
  const resultat = demandeBodySchema.safeParse({ ...CDD_REMPLACEMENT, salarieRemplaceNom: ' Dupont ' });
  assert.equal(resultat.success, true);
  assert.equal(resultat.data.salarieRemplaceNom, 'Dupont');
  assert.equal(resultat.data.dateFinAbsence, undefined);
});

test("POST /api/dpae : CDD de surcroît d'activité sans nom du salarié remplacé -> accepté", () => {
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, typeContrat: 'cdd', motifCdd: 'surcroit_activite', dateFin: '2026-10-20' }).success, true);
});

test('POST /api/dpae : CDI sans nom du salarié remplacé -> accepté (même si une raison de CDD traîne dans la demande)', () => {
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, typeContrat: 'cdi' }).success, true);
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, typeContrat: 'cdi', motifCdd: 'remplacement_absent' }).success, true);
});

// ---------------------------------------------------------------------------------------------
// Périmètre des rôles DPAE — testé sur les VRAIES gardes montées sur chaque route :
// on lit la pile du routeur Express et on exécute le premier middleware de la route (requireRole),
// jamais une copie des listes de rôles. Aucune infrastructure de test HTTP dans ce projet.
// ---------------------------------------------------------------------------------------------
function gardeRoute(methode, chemin) {
  const couche = dpaeRouter.stack.find((c) => c.route && c.route.path === chemin && c.route.methods[methode]);
  assert.ok(couche, `route ${methode.toUpperCase()} ${chemin} introuvable`);
  return couche.route.stack[0].handle;
}

function executerGarde(garde, roleCode) {
  const res = { statut: null };
  res.status = (code) => {
    res.statut = code;
    return res;
  };
  res.json = () => res;
  let autorise = false;
  garde({ utilisateur: { id: 1, roleCode } }, res, () => {
    autorise = true;
  });
  return { autorise, statut: res.statut };
}

const ACTIONS_DPAE = {
  'création (POST /)': ['post', '/'],
  'modification (PUT /:id)': ['put', '/:id'],
  'liste de suivi (GET /suivi)': ['get', '/suivi'],
  'fiche (GET /:id)': ['get', '/:id'],
  'file RH (GET /)': ['get', '/'],
  'validation RH (PATCH /:id/valider)': ['patch', '/:id/valider'],
  'rejet RH (PATCH /:id/rejeter)': ['patch', '/:id/rejeter'],
  'mise en attente RH (PATCH /:id/mettre-en-attente)': ['patch', '/:id/mettre-en-attente'],
  'notes, lecture (GET /:id/notes)': ['get', '/:id/notes'],
  'notes, ajout (POST /:id/notes)': ['post', '/:id/notes'],
};

test("DPAE : l'Admin passe la garde de CHAQUE route (création, modification, liste, fiche, file RH, validation, rejet, mise en attente, notes)", () => {
  for (const [action, [methode, chemin]] of Object.entries(ACTIONS_DPAE)) {
    assert.equal(executerGarde(gardeRoute(methode, chemin), 'admin').autorise, true, action);
  }
});

test('DPAE : Accueil/Coordination reçoit 403 sur la création, la liste, la fiche et le traitement', () => {
  for (const [action, [methode, chemin]] of Object.entries(ACTIONS_DPAE)) {
    const { autorise, statut } = executerGarde(gardeRoute(methode, chemin), 'accueil_coordination');
    assert.equal(autorise, false, action);
    assert.equal(statut, 403, action);
  }
});

test('DPAE : création réservée aux Planning, à l’Admin et au Formateur Tertiaire (RH, Formateur Hôtellerie, Accueil refusés)', () => {
  const garde = gardeRoute('post', '/');
  for (const roleCode of ['planning', 'planning_tertiaire', 'admin', 'inspecteur']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['rh', 'formateur', 'accueil_coordination']) {
    assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
  }
});

test('DPAE : liste de suivi et fiche ouvertes à Admin, RH, Planning et Formateur Tertiaire ; fermées aux autres rôles', () => {
  for (const chemin of ['/suivi', '/:id']) {
    const garde = gardeRoute('get', chemin);
    for (const roleCode of ['admin', 'rh', 'planning', 'planning_tertiaire', 'inspecteur']) assert.equal(executerGarde(garde, roleCode).autorise, true, `${chemin} ${roleCode}`);
    for (const roleCode of ['accueil_coordination', 'formateur']) {
      assert.equal(executerGarde(garde, roleCode).statut, 403, `${chemin} ${roleCode}`);
    }
  }
});

test('DPAE : traitement (file, validation, rejet, relance Pégase) réservé à la RH et à l’Admin, jamais au Planning', () => {
  for (const [methode, chemin] of [['get', '/'], ['patch', '/:id/valider'], ['patch', '/:id/rejeter'], ['patch', '/:id/mettre-en-attente'], ['post', '/:id/pegase/relancer']]) {
    const garde = gardeRoute(methode, chemin);
    for (const roleCode of ['rh', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, `${chemin} ${roleCode}`);
    for (const roleCode of ['planning', 'planning_tertiaire', 'accueil_coordination', 'formateur', 'inspecteur', 'inspecteur_hotellerie']) {
      assert.equal(executerGarde(garde, roleCode).statut, 403, `${chemin} ${roleCode}`);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Modification (PUT /:id) — garde de rôle, validation identique à la création, réponses d'erreur.
// Le droit par demande (auteur) et le statut sont vérifiés par le service (modificationDemandeDpae.test.js).
// ---------------------------------------------------------------------------------------------
test('PUT /:id : Planning, Admin, Inspecteur Hôtellerie et Formateur Tertiaire passent la garde ; RH, Accueil/Coordination et Formateur Hôtellerie -> 403', () => {
  const garde = gardeRoute('put', '/:id');
  for (const roleCode of ['planning', 'planning_tertiaire', 'admin', 'inspecteur_hotellerie', 'inspecteur']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['rh', 'accueil_coordination', 'formateur']) {
    assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
  }
});

const MODIFICATION_VALIDE = { ...DEMANDE_VALIDE, version: 3 };

test('PUT /:id : mêmes champs et mêmes règles que la création (même schéma de base), plus la version', () => {
  const champsBase = Object.keys(dpaeRouter.demandeBaseSchema.shape);
  assert.deepEqual(Object.keys(demandeBodySchema.shape).sort(), [...champsBase].sort());
  assert.deepEqual(Object.keys(modificationBodySchema.shape).sort(), [...champsBase, 'version', 'noteModification'].sort());
  assert.equal(modificationBodySchema.parse(MODIFICATION_VALIDE).version, 3);
  assert.equal(demandeBodySchema.safeParse(DEMANDE_VALIDE).success, true);
});

test('PUT /:id : premier jour obligatoire comme à la création (absent ou vide -> refus, même message)', () => {
  for (const dateDebut of [undefined, '', '   ']) {
    const creation = demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, dateDebut });
    const modification = modificationBodySchema.safeParse({ ...MODIFICATION_VALIDE, dateDebut });
    assert.equal(modification.success, false, JSON.stringify(dateDebut));
    assert.equal(
      modification.error.issues.find((i) => i.path[0] === 'dateDebut').message,
      creation.error.issues.find((i) => i.path[0] === 'dateDebut').message,
    );
    assert.equal(modification.error.issues.find((i) => i.path[0] === 'dateDebut').message, 'Le premier jour est obligatoire.');
  }
});

test('PUT /:id : sites obligatoires, sans doublon, et règle du CDD de remplacement — comme à la création', () => {
  assert.equal(modificationBodySchema.safeParse({ ...MODIFICATION_VALIDE, sitesAffectationIds: [] }).success, false);
  assert.equal(modificationBodySchema.safeParse({ ...MODIFICATION_VALIDE, sitesAffectationIds: [4, 4] }).success, false);
  const cddRemplacement = { ...MODIFICATION_VALIDE, typeContrat: 'cdd', motifCdd: 'remplacement_absent', dateFin: '2026-10-20', salarieRemplaceNom: '  ' };
  assert.equal(modificationBodySchema.safeParse(cddRemplacement).success, false);
  assert.equal(modificationBodySchema.safeParse({ ...cddRemplacement, salarieRemplaceNom: 'Durand' }).success, true);
});

test('PUT /:id : version absente ou invalide -> refus ; demandeur, entité, date de création et statut envoyés par le client sont ignorés', () => {
  for (const version of [undefined, 0, -1, 'abc']) {
    assert.equal(modificationBodySchema.safeParse({ ...MODIFICATION_VALIDE, version }).success, false, String(version));
  }
  const resultat = modificationBodySchema.parse({ ...MODIFICATION_VALIDE, demandeurId: 99, demandeur_id: 99, entiteId: 2, dateCreation: 'x', statut: 'validee' });
  for (const interdit of ['demandeurId', 'demandeur_id', 'entiteId', 'dateCreation', 'statut']) assert.equal(interdit in resultat, false, interdit);
});

test('PUT /:id : corps invalide -> 400, le service n’est pas appelé', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'modifierDemande', async () => ({}));
  for (const body of [{}, { ...MODIFICATION_VALIDE, dateDebut: '' }, { ...MODIFICATION_VALIDE, version: undefined }]) {
    const { res } = await appelerGestionnaire('put', '/:id', { params: { id: '7' }, body, roleCode: 'planning' });
    assert.equal(res.statut, 400);
  }
  assert.equal(serviceMock.mock.calls.length, 0);
});

test('PUT /:id valide : service appelé avec l’auteur, le rôle et l’IP de la SESSION et la demande sans version ; réponse { statut, version }', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'modifierDemande', async () => ({ statut: 'envoyee', version: 4 }));
  const { res } = await appelerGestionnaire('put', '/:id', {
    params: { id: '7' },
    body: { ...MODIFICATION_VALIDE, demandeurId: 99 },
    roleCode: 'planning',
    utilisateurId: 9,
  });
  assert.equal(res.statut, 200);
  assert.deepEqual(res.corps, { statut: 'envoyee', version: 4, noteEnregistree: false });
  const [entite, id, parametres] = serviceMock.mock.calls[0].arguments;
  assert.equal(entite.id, 1);
  assert.equal(id, 7);
  assert.deepEqual(
    { version: parametres.version, utilisateurId: parametres.utilisateurId, roleCode: parametres.roleCode, adresseIp: parametres.adresseIp },
    { version: 3, utilisateurId: 9, roleCode: 'planning', adresseIp: '127.0.0.1' },
  );
  assert.equal('version' in parametres.donnees, false);
  assert.equal('demandeurId' in parametres.donnees, false);
});

test('PUT /:id : droit refusé -> 403 ; introuvable -> 404 ; statut verrouillé ou version obsolète -> 409 ; site invalide -> 400', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'modifierDemande', async () => {});
  const cas = [
    [new demandeDpaeService.ErreurModificationInterdite(), 403],
    [new demandeDpaeService.ErreurDemandeIntrouvable('introuvable'), 404],
    [new demandeDpaeService.ErreurDemandeDejaTraitee('déjà traitée'), 409],
    [new demandeDpaeService.ErreurDemandeModifiee(), 409],
    [new demandeDpaeService.ErreurSitesAffectationInvalides('site 99'), 400],
    [new demandeDpaeService.ErreurNoteModificationObligatoire(), 400],
  ];
  for (const [erreur, statutAttendu] of cas) {
    serviceMock.mock.mockImplementation(async () => {
      throw erreur;
    });
    const { res, erreurTransmise } = await appelerGestionnaire('put', '/:id', { params: { id: '7' }, body: MODIFICATION_VALIDE, roleCode: 'planning' });
    assert.equal(res.statut, statutAttendu, erreur.constructor.name);
    assert.equal(erreurTransmise, null);
  }
});

test('PUT /:id : la note de modification (1 000 caractères au plus, espaces retirés) est transmise au service, hors des champs de la demande', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'modifierDemande', async () => ({ statut: 'a_valider_planning', version: 5, noteEnregistree: true }));
  const { res } = await appelerGestionnaire('put', '/:id', {
    params: { id: '7' },
    body: { ...MODIFICATION_VALIDE, noteModification: '  Horaires précisés  ' },
    roleCode: 'inspecteur_hotellerie',
    utilisateurId: 9,
  });
  assert.deepEqual(res.corps, { statut: 'a_valider_planning', version: 5, noteEnregistree: true });
  const parametres = serviceMock.mock.calls[0].arguments[2];
  assert.equal(parametres.noteModification, 'Horaires précisés');
  assert.equal('noteModification' in parametres.donnees, false);

  assert.equal(modificationBodySchema.safeParse({ ...MODIFICATION_VALIDE, noteModification: 'x'.repeat(1000) }).success, true);
  assert.equal(modificationBodySchema.safeParse({ ...MODIFICATION_VALIDE, noteModification: 'x'.repeat(1001) }).success, false);
});

// ---------------------------------------------------------------------------------------------
// Tableau de bord DPAE — garde réellement montée et filtres. Les indicateurs eux-mêmes
// (SQL) sont vérifiés sur la base DEV par scripts/testTableauDeBordDpae.js (transaction annulée).
// ---------------------------------------------------------------------------------------------
test('GET /api/dpae/tableau-de-bord : Admin, RH et Planning autorisés ; Accueil/Coordination, Formateur et Inspecteur -> 403', () => {
  const garde = gardeRoute('get', '/tableau-de-bord');
  for (const roleCode of ['admin', 'rh', 'planning']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['accueil_coordination', 'formateur', 'inspecteur']) {
    assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
  }
});

test('GET /api/dpae/tableau-de-bord est déclarée AVANT GET /:id (sinon « tableau-de-bord » serait pris pour un identifiant)', () => {
  const chemins = dpaeRouter.stack.filter((couche) => couche.route?.methods.get).map((couche) => couche.route.path);
  assert.ok(chemins.indexOf('/tableau-de-bord') < chemins.indexOf('/:id'));
});

test('Filtres du tableau de bord : valeurs valides acceptées, valeurs vides = « tous »', () => {
  const { filtresTableauDeBordSchema } = dpaeRouter;
  assert.deepEqual(
    filtresTableauDeBordSchema.parse({ debut: '2026-09-01', fin: '2026-09-30', siteId: '12', typeContrat: 'cdd', statut: 'validee' }),
    { debut: '2026-09-01', fin: '2026-09-30', siteId: 12, typeContrat: 'cdd', statut: 'validee' },
  );
  assert.equal(filtresTableauDeBordSchema.parse({ siteId: 'non_reference' }).siteId, 'non_reference');
  // Valeurs vides -> aucune restriction (undefined) ; clé absente -> absente.
  const vides = filtresTableauDeBordSchema.parse({ debut: '', siteId: '', typeContrat: '', statut: '' });
  for (const cle of ['debut', 'fin', 'siteId', 'typeContrat', 'statut']) assert.equal(vides[cle], undefined, cle);
});

test('Filtres du tableau de bord : valeurs invalides refusées (date, site, contrat, statut)', () => {
  const { filtresTableauDeBordSchema } = dpaeRouter;
  for (const invalide of [{ debut: '30/09/2026' }, { siteId: 'abc' }, { siteId: '-3' }, { typeContrat: 'interim' }, { statut: 'brouillon' }]) {
    assert.equal(filtresTableauDeBordSchema.safeParse(invalide).success, false, JSON.stringify(invalide));
  }
});

// ---------------------------------------------------------------------------------------------
// Statut « En attente » — garde, motif obligatoire, traçabilité.
// ---------------------------------------------------------------------------------------------
function gestionnaireRoute(methode, chemin) {
  const couche = dpaeRouter.stack.find((c) => c.route && c.route.path === chemin && c.route.methods[methode]);
  return couche.route.stack[1].handle;
}

// Exécute le gestionnaire (après la garde) avec une requête factice ; renvoie la réponse et
// l'erreur éventuellement transmise à next.
async function appelerGestionnaire(methode, chemin, { params, body, query, roleCode = 'rh', utilisateurId = 9 }) {
  const res = { statut: 200, corps: null };
  res.status = (code) => {
    res.statut = code;
    return res;
  };
  res.json = (corps) => {
    res.corps = corps;
    return res;
  };
  res.end = () => res;
  let erreurTransmise = null;
  await gestionnaireRoute(methode, chemin)(
    { params, body, query, entite: { id: 1, code: 'accecit' }, utilisateur: { id: utilisateurId, roleCode }, ip: '127.0.0.1' },
    res,
    (erreur) => {
      erreurTransmise = erreur;
    },
  );
  return { res, erreurTransmise };
}

function mockerAudit(t) {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  return t.mock.method(journalAudit, 'enregistrerAction', async () => {});
}

test('PATCH /:id/mettre-en-attente : RH et Admin autorisés ; Planning, Accueil/Coordination, Formateur, Inspecteur -> 403', () => {
  const garde = gardeRoute('patch', '/:id/mettre-en-attente');
  for (const roleCode of ['rh', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['planning', 'accueil_coordination', 'formateur', 'inspecteur']) {
    assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
  }
});

test('PATCH /:id/mettre-en-attente : version absente ou invalide -> 400, rien n’est fait', async (t) => {
  const auditMock = mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'mettreEnAttente', async () => {});
  for (const body of [{}, { motif: 'x' }, { version: 0 }, { version: 'abc' }]) {
    const { res } = await appelerGestionnaire('patch', '/:id/mettre-en-attente', { params: { id: '7' }, body });
    assert.equal(res.statut, 400, JSON.stringify(body));
  }
  assert.equal(serviceMock.mock.calls.length, 0);
  assert.equal(auditMock.mock.calls.length, 0);
});

// La trace journal_audit et la notification sont écrites par le service, dans la même transaction
// que la décision (voir demandeDpaeService.test.js et demandeDpaeTransitions.test.js) : la route
// ne les écrit plus elle-même, elle transmet l'auteur (session), la version lue et l'adresse IP.
test('PATCH /:id/mettre-en-attente avec la version : 204, service appelé avec l’auteur de la session, la version et l’IP', async (t) => {
  const auditMock = mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'mettreEnAttente', async () => {});
  const { res } = await appelerGestionnaire('patch', '/:id/mettre-en-attente', {
    params: { id: '7' },
    body: { version: 4 },
    utilisateurId: 9,
  });
  assert.equal(res.statut, 204);
  assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 9, { version: 4, adresseIp: '127.0.0.1', roleCode: 'rh' }]);
  assert.equal(auditMock.mock.calls.length, 0);
});

test('Décisions (valider, rejeter, mettre en attente) : transition refusée -> 409 ; demande modifiée entre-temps -> 409 avec son message ; introuvable -> 404', async (t) => {
  mockerAudit(t);
  const appels = [
    ['patch', '/:id/valider', 'valider', { version: 2 }],
    ['patch', '/:id/rejeter', 'rejeter', { version: 2 }],
    ['patch', '/:id/mettre-en-attente', 'mettreEnAttente', { version: 2 }],
  ];
  for (const [methode, chemin, methodeService, body] of appels) {
    const serviceMock = t.mock.method(demandeDpaeService, methodeService, async () => {
      throw new demandeDpaeService.ErreurDemandeDejaTraitee('déjà traitée');
    });
    let { res } = await appelerGestionnaire(methode, chemin, { params: { id: '7' }, body });
    assert.equal(res.statut, 409, `${chemin} transition refusée`);

    serviceMock.mock.mockImplementation(async () => {
      throw new demandeDpaeService.ErreurDemandeModifiee();
    });
    ({ res } = await appelerGestionnaire(methode, chemin, { params: { id: '7' }, body }));
    assert.equal(res.statut, 409, `${chemin} version obsolète`);
    assert.deepEqual(res.corps, { erreur: 'Cette demande a été modifiée entre-temps. Rechargez-la.' });

    serviceMock.mock.mockImplementation(async () => {
      throw new demandeDpaeService.ErreurDemandeIntrouvable('introuvable');
    });
    ({ res } = await appelerGestionnaire(methode, chemin, { params: { id: '7' }, body }));
    assert.equal(res.statut, 404, `${chemin} introuvable`);
  }
});

test('PATCH /:id/valider et /:id/rejeter : version obligatoire (400 sinon), transmise au service avec l’auteur et l’IP', async (t) => {
  mockerAudit(t);
  const validerMock = t.mock.method(demandeDpaeService, 'valider', async () => {});
  const rejeterMock = t.mock.method(demandeDpaeService, 'rejeter', async () => {});

  for (const body of [{}, { version: 0 }, { version: 'x' }]) {
    const { res } = await appelerGestionnaire('patch', '/:id/valider', { params: { id: '7' }, body });
    assert.equal(res.statut, 400, JSON.stringify(body));
  }
  for (const body of [{}, { motifRejet: 'x' }, { version: 0 }]) {
    const { res } = await appelerGestionnaire('patch', '/:id/rejeter', { params: { id: '7' }, body });
    assert.equal(res.statut, 400, JSON.stringify(body));
  }
  assert.equal(validerMock.mock.calls.length + rejeterMock.mock.calls.length, 0);

  let { res } = await appelerGestionnaire('patch', '/:id/valider', { params: { id: '7' }, body: { version: '3' }, utilisateurId: 9 });
  assert.equal(res.statut, 204);
  assert.deepEqual(validerMock.mock.calls[0].arguments.slice(1), [7, 9, { version: 3, adresseIp: '127.0.0.1', roleCode: 'rh' }]);

  ({ res } = await appelerGestionnaire('patch', '/:id/rejeter', { params: { id: '7' }, body: { version: 3 }, utilisateurId: 9 }));
  assert.equal(res.statut, 204);
  assert.deepEqual(rejeterMock.mock.calls[0].arguments.slice(1), [7, 9, { version: 3, adresseIp: '127.0.0.1', roleCode: 'rh' }]);
});

test('Décisions : un motif envoyé par un ancien client est ignoré, jamais transmis au service', async (t) => {
  mockerAudit(t);
  for (const [chemin, methodeService, roleCode] of [
    ['/:id/rejeter', 'rejeter', 'rh'],
    ['/:id/mettre-en-attente', 'mettreEnAttente', 'rh'],
  ]) {
    const serviceMock = t.mock.method(demandeDpaeService, methodeService, async () => {});
    const { res } = await appelerGestionnaire('patch', chemin, { params: { id: '7' }, body: { motif: 'Ancien motif', motifRejet: 'Ancien motif', version: 2 }, roleCode, utilisateurId: 9 });
    assert.equal(res.statut, 204, chemin);
    assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 9, { version: 2, adresseIp: '127.0.0.1', roleCode }], chemin);
  }
});

test('Filtre Statut du tableau de bord : « en_attente » accepté', () => {
  assert.equal(dpaeRouter.filtresTableauDeBordSchema.parse({ statut: 'en_attente' }).statut, 'en_attente');
});

// ---------------------------------------------------------------------------------------------
// Notes d'une demande DPAE.
// ---------------------------------------------------------------------------------------------
test('Notes (GET et POST /:id/notes) : Admin, RH, Planning et Formateur Tertiaire autorisés ; Accueil/Coordination, Formateur Hôtellerie -> 403', () => {
  for (const methode of ['get', 'post']) {
    const garde = gardeRoute(methode, '/:id/notes');
    for (const roleCode of ['admin', 'rh', 'planning', 'planning_tertiaire', 'inspecteur']) assert.equal(executerGarde(garde, roleCode).autorise, true, `${methode} ${roleCode}`);
    for (const roleCode of ['accueil_coordination', 'formateur']) {
      assert.equal(executerGarde(garde, roleCode).statut, 403, `${methode} ${roleCode}`);
    }
  }
});

test('Notes : aucune route de modification ni de suppression', () => {
  const routesNotes = dpaeRouter.stack.filter((c) => c.route && c.route.path.includes('notes'));
  const methodes = routesNotes.flatMap((c) => Object.keys(c.route.methods));
  assert.deepEqual(methodes.sort(), ['get', 'post']);
});

test('POST /:id/notes par chaque rôle autorisé : 201, auteur pris de la session (jamais du corps), ajout tracé', async (t) => {
  const auditMock = mockerAudit(t);
  const serviceMock = t.mock.method(notesDemandeDpaeService, 'ajouterNote', async () => ({ noteId: 55 }));
  for (const [roleCode, utilisateurId] of [['admin', 1], ['rh', 9], ['planning', 16]]) {
    const { res } = await appelerGestionnaire('post', '/:id/notes', {
      params: { id: '7' },
      body: { contenu: ' Client relancé ', auteurId: 999 },
      roleCode,
      utilisateurId,
    });
    assert.equal(res.statut, 201, roleCode);
    assert.deepEqual(res.corps, { noteId: 55 });
  }
  assert.deepEqual(serviceMock.mock.calls.map((appel) => appel.arguments[1].auteurId), [1, 9, 16]);
  assert.equal(serviceMock.mock.calls[0].arguments[1].contenu, 'Client relancé');
  const entree = auditMock.mock.calls[2].arguments[1];
  assert.equal(entree.utilisateurId, 16);
  assert.equal(entree.action, 'note_demande_dpae_creation');
  assert.equal(entree.tableCible, 'notes_demande_dpae');
  assert.equal(entree.cibleId, 55);
  assert.deepEqual(entree.donnees, { demandeId: 7, contenu: 'Client relancé' });
});

test('POST /:id/notes : contenu vide ou trop long (> 1000) -> 400, rien d’enregistré', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(notesDemandeDpaeService, 'ajouterNote', async () => ({ noteId: 55 }));
  for (const contenu of ['', '   ', 'x'.repeat(1001)]) {
    const { res } = await appelerGestionnaire('post', '/:id/notes', { params: { id: '7' }, body: { contenu } });
    assert.equal(res.statut, 400);
  }
  assert.equal(serviceMock.mock.calls.length, 0);
});

test('GET /:id/notes par chaque rôle autorisé : notes renvoyées', async (t) => {
  t.mock.method(notesDemandeDpaeService, 'listerNotes', async () => [{ id: 55, contenu: 'Client relancé' }]);
  for (const roleCode of ['admin', 'rh', 'planning']) {
    const { res } = await appelerGestionnaire('get', '/:id/notes', { params: { id: '7' }, roleCode });
    assert.deepEqual(res.corps, [{ id: 55, contenu: 'Client relancé' }], roleCode);
  }
});

test('Notes d’une demande d’une autre entité : 404 en lecture comme en ajout, aucune note renvoyée ni tracée', async (t) => {
  const auditMock = mockerAudit(t);
  const introuvable = async () => {
    throw new demandeDpaeService.ErreurDemandeIntrouvable('introuvable');
  };
  t.mock.method(notesDemandeDpaeService, 'listerNotes', introuvable);
  t.mock.method(notesDemandeDpaeService, 'ajouterNote', introuvable);
  const lecture = await appelerGestionnaire('get', '/:id/notes', { params: { id: '8' } });
  assert.equal(lecture.res.statut, 404);
  assert.equal(Array.isArray(lecture.res.corps), false);
  const ajout = await appelerGestionnaire('post', '/:id/notes', { params: { id: '8' }, body: { contenu: 'x' } });
  assert.equal(ajout.res.statut, 404);
  assert.equal(auditMock.mock.calls.length, 0);
});

// ---------------------------------------------------------------------------------------------
// Téléchargement PDF — GET /:id/pdf (une demande) et POST /export-pdf (ZIP). Mêmes
// règles d'accès que la fiche GET /:id ; journal_audit comme l'export ZIP des pièces.
// ---------------------------------------------------------------------------------------------
const { PassThrough } = require('node:stream');
const pdfDemandeDpae = require('../../core/dpae/pdfDemandeDpae');

const ROLES_CONSULTATION_DPAE = ['admin', 'rh', 'planning', 'planning_tertiaire', 'inspecteur_hotellerie', 'inspecteur'];
const ROLES_SANS_DPAE = ['accueil_coordination', 'formateur'];

function demandeFiche(id, surcharges = {}) {
  return {
    id,
    statut: 'envoyee',
    type_demande: 'nouvelle_embauche',
    salarie_nom: `NOM${id}`,
    salarie_prenom: 'Léa',
    salarie_deja_employe: false,
    date_creation: new Date('2026-09-30T12:34:07Z'),
    demandeur_id: 9,
    demandeur_nom: 'Durand',
    demandeur_prenom: 'Paul',
    sites_affectation: [{ id: 51, nom: 'MONGE', initiales: 'MG' }],
    ...surcharges,
  };
}

// Réponse factice qui est aussi un flux (le ZIP y est « pipé ») : en-têtes et corps enregistrés.
function reponseTelechargement() {
  const res = new PassThrough();
  const morceaux = [];
  res.on('data', (morceau) => morceaux.push(morceau));
  res.termine = new Promise((resoudre) => res.on('end', resoudre));
  Object.assign(res, { statut: 200, corps: null, nomFichier: null, typeContenu: null });
  res.status = (code) => {
    res.statut = code;
    return res;
  };
  res.json = (corps) => {
    res.corps = corps;
    return res;
  };
  res.attachment = (nom) => {
    res.nomFichier = nom;
    return res;
  };
  res.type = (type) => {
    res.typeContenu = type;
    return res;
  };
  res.send = (contenu) => {
    res.end(contenu);
    return res;
  };
  res.contenu = () => Buffer.concat(morceaux);
  return res;
}

async function telecharger(methode, chemin, { params = {}, body, roleCode = 'rh', utilisateurId = 9 }) {
  const res = reponseTelechargement();
  let erreurTransmise = null;
  await gestionnaireRoute(methode, chemin)(
    { params, body, entite: { id: 1, code: 'accecit' }, utilisateur: { id: utilisateurId, roleCode }, ip: '127.0.0.1' },
    res,
    (erreur) => {
      erreurTransmise = erreur;
    },
  );
  return { res, erreurTransmise };
}

// Noms des fichiers d'une archive ZIP, lus dans son répertoire central (aucune dépendance de
// décompression dans ce projet).
function nomsEntreesZip(zip) {
  const finRepertoire = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const nombre = zip.readUInt16LE(finRepertoire + 10);
  let position = zip.readUInt32LE(finRepertoire + 16);
  const noms = [];
  for (let i = 0; i < nombre; i += 1) {
    const longueurNom = zip.readUInt16LE(position + 28);
    noms.push(zip.subarray(position + 46, position + 46 + longueurNom).toString('utf8'));
    position += 46 + longueurNom + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
  }
  return noms;
}

test('Téléchargement PDF (fiche et ZIP) : Admin, RH, Planning, Inspecteur Hôtellerie autorisés ; tout autre rôle -> 403', () => {
  for (const [methode, chemin] of [['get', '/:id/pdf'], ['post', '/export-pdf']]) {
    for (const roleCode of ROLES_CONSULTATION_DPAE) {
      assert.equal(executerGarde(gardeRoute(methode, chemin), roleCode).autorise, true, `${roleCode} ${chemin}`);
    }
    for (const roleCode of ROLES_SANS_DPAE) {
      assert.deepEqual(executerGarde(gardeRoute(methode, chemin), roleCode), { autorise: false, statut: 403 }, `${roleCode} ${chemin}`);
    }
  }
});

test('Téléchargement PDF : mêmes rôles que la fiche GET /:id (garde identique)', () => {
  for (const roleCode of [...ROLES_CONSULTATION_DPAE, ...ROLES_SANS_DPAE]) {
    const fiche = executerGarde(gardeRoute('get', '/:id'), roleCode).autorise;
    assert.equal(executerGarde(gardeRoute('get', '/:id/pdf'), roleCode).autorise, fiche, roleCode);
    assert.equal(executerGarde(gardeRoute('post', '/export-pdf'), roleCode).autorise, fiche, roleCode);
  }
});

test('GET /:id/pdf autorisé : PDF « DPAE <n°> - <NOM> <Prénom>.pdf », téléchargement tracé dans journal_audit', async (t) => {
  const audit = mockerAudit(t);
  t.mock.method(demandeDpaeService, 'obtenirDemande', async (_entite, id) => demandeFiche(id));
  // Demande de l'Hôtellerie : les rôles limités au Tertiaire sont refusés (voir entiteDpaeTertiaire.test.js).
  for (const roleCode of ROLES_CONSULTATION_DPAE.filter((role) => !['planning_tertiaire', 'inspecteur'].includes(role))) {
    audit.mock.resetCalls();
    const { res, erreurTransmise } = await telecharger('get', '/:id/pdf', { params: { id: '36' }, roleCode, utilisateurId: 4 });
    assert.equal(erreurTransmise, null);
    assert.equal(res.statut, 200, roleCode);
    assert.equal(res.typeContenu, 'application/pdf');
    assert.equal(res.nomFichier, 'DPAE 36 - NOM36 Léa.pdf');
    await res.termine;
    assert.equal(res.contenu().subarray(0, 5).toString(), '%PDF-');
    assert.equal(audit.mock.callCount(), 1);
    assert.deepEqual(audit.mock.calls[0].arguments[1], {
      utilisateurId: 4,
      entiteId: 1,
      action: 'demande_dpae_export_pdf',
      tableCible: 'demandes_dpae',
      cibleId: 36,
      donnees: {},
      adresseIp: '127.0.0.1',
    });
  }
});

test('GET /:id/pdf hors périmètre : demande non consultable -> 403, demande d’une autre entité -> 404 (comme la fiche) ; aucun PDF, rien de tracé', async (t) => {
  const audit = mockerAudit(t);
  const generation = t.mock.method(pdfDemandeDpae, 'genererPdfDemande');
  t.mock.method(demandeDpaeService, 'obtenirDemande', async (_entite, id) => demandeFiche(id));
  t.mock.method(demandeDpaeService, 'peutConsulterDemande', () => false);
  const refuse = await telecharger('get', '/:id/pdf', { params: { id: '36' } });
  assert.equal(refuse.res.statut, 403);
  assert.equal(refuse.res.nomFichier, null);

  demandeDpaeService.obtenirDemande.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurDemandeIntrouvable('Demande DPAE "36" introuvable.');
  });
  const autreEntite = await telecharger('get', '/:id/pdf', { params: { id: '36' } });
  assert.equal(autreEntite.res.statut, 404);
  assert.equal(autreEntite.res.nomFichier, null);

  assert.equal(generation.mock.callCount(), 0);
  assert.equal(audit.mock.callCount(), 0);
});

test('POST /export-pdf : ZIP « Demandes DPAE - <date du jour>.zip », un PDF par demande, téléchargement tracé', async (t) => {
  const audit = mockerAudit(t);
  t.mock.method(demandeDpaeService, 'obtenirDemande', async (_entite, id) =>
    demandeFiche(id, id === 40 ? { salarie_nom: 'AB/CD', salarie_prenom: 'Éva' } : {}),
  );
  const { res, erreurTransmise } = await telecharger('post', '/export-pdf', { body: { demandeIds: [36, 40, 36, 41] }, roleCode: 'planning' });
  await res.termine;
  assert.equal(erreurTransmise, null);
  assert.equal(res.statut, 200);
  assert.equal(res.typeContenu, 'application/zip');
  assert.equal(res.nomFichier, `Demandes DPAE - ${dpaeRouter.dateDuJourPourNomFichier(new Date())}.zip`);
  assert.match(res.nomFichier, /^Demandes DPAE - \d{2}-\d{2}-\d{4}\.zip$/);
  // Doublon (36) ignoré ; « / » d'un nom remplacé comme dans l'export ZIP des pièces.
  assert.deepEqual(nomsEntreesZip(res.contenu()), ['DPAE 36 - NOM36 Léa.pdf', 'DPAE 40 - AB-CD Éva.pdf', 'DPAE 41 - NOM41 Léa.pdf']);
  assert.equal(audit.mock.callCount(), 1);
  assert.deepEqual(audit.mock.calls[0].arguments[1], {
    utilisateurId: 9,
    entiteId: 1,
    action: 'demandes_dpae_export_pdf_zip',
    tableCible: 'demandes_dpae',
    cibleId: 0,
    donnees: { demandeIds: [36, 40, 41], nombreDemandes: 3 },
    adresseIp: '127.0.0.1',
  });
});

test('POST /export-pdf : une seule demande hors périmètre (autre entité, ou non consultable) -> 403 pour toute la requête, aucun ZIP, rien de tracé', async (t) => {
  const audit = mockerAudit(t);
  const generation = t.mock.method(pdfDemandeDpae, 'genererPdfDemande');
  t.mock.method(demandeDpaeService, 'obtenirDemande', async (_entite, id) => {
    if (id === 99) throw new demandeDpaeService.ErreurDemandeIntrouvable(`Demande DPAE "${id}" introuvable.`);
    return demandeFiche(id);
  });
  const autreEntite = await telecharger('post', '/export-pdf', { body: { demandeIds: [36, 99, 41] } });
  assert.equal(autreEntite.res.statut, 403);
  assert.match(autreEntite.res.corps.erreur, /n° 99 hors de votre périmètre/);
  assert.equal(autreEntite.res.nomFichier, null);
  assert.equal(autreEntite.res.contenu().length, 0);

  t.mock.method(demandeDpaeService, 'peutConsulterDemande', ({ demande }) => demande.id !== 41);
  const nonConsultable = await telecharger('post', '/export-pdf', { body: { demandeIds: [36, 41] } });
  assert.equal(nonConsultable.res.statut, 403);
  assert.equal(nonConsultable.res.nomFichier, null);

  assert.equal(generation.mock.callCount(), 0);
  assert.equal(audit.mock.callCount(), 0);
});

test('POST /export-pdf : au-delà de 50 demandes -> 400 avec un message clair ; 50 acceptées ; liste vide refusée', async (t) => {
  const audit = mockerAudit(t);
  const service = t.mock.method(demandeDpaeService, 'obtenirDemandesPourExport', async (_entite, ids) => ids.map((id) => demandeFiche(id)));
  t.mock.method(pdfDemandeDpae, 'genererPdfDemande', async () => Buffer.from('%PDF-1.3'));
  assert.equal(dpaeRouter.LIMITE_DEMANDES_PAR_ZIP, 50);
  const ids = (n) => Array.from({ length: n }, (_, i) => i + 1);

  const tropNombreuses = await telecharger('post', '/export-pdf', { body: { demandeIds: ids(51) } });
  assert.equal(tropNombreuses.res.statut, 400);
  assert.equal(
    tropNombreuses.res.corps.erreur,
    '51 demandes sélectionnées : le téléchargement est limité à 50 demandes par fichier ZIP. Réduisez la sélection.',
  );
  assert.equal(service.mock.callCount(), 0);
  assert.equal(tropNombreuses.res.nomFichier, null);

  const cinquante = await telecharger('post', '/export-pdf', { body: { demandeIds: ids(50) } });
  await cinquante.res.termine;
  assert.equal(nomsEntreesZip(cinquante.res.contenu()).length, 50);

  const vide = await telecharger('post', '/export-pdf', { body: { demandeIds: [] } });
  assert.equal(vide.res.statut, 400);
  assert.equal(audit.mock.callCount(), 1);
});

// ---------------------------------------------------------------------------------------------
// Passage par le Planning : file « Demandes à valider », transmission, renvoi, visibilité de la RH.
// ---------------------------------------------------------------------------------------------
test('GET /a-valider : Planning et Admin autorisés ; RH, Inspecteur Hôtellerie et les autres rôles -> 403 ; déclarée AVANT GET /:id', () => {
  const garde = gardeRoute('get', '/a-valider');
  for (const roleCode of ['planning', 'planning_tertiaire', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['rh', 'inspecteur_hotellerie', 'accueil_coordination', 'formateur', 'inspecteur']) {
    assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
  }
  const chemins = dpaeRouter.stack.filter((couche) => couche.route?.methods.get).map((couche) => couche.route.path);
  assert.ok(chemins.indexOf('/a-valider') < chemins.indexOf('/:id'));
});

test('PATCH /:id/transmettre-rh et /:id/renvoyer-inspecteur : Planning et Admin autorisés ; RH, Inspecteur Hôtellerie et les autres -> 403', () => {
  for (const chemin of ['/:id/transmettre-rh', '/:id/renvoyer-inspecteur']) {
    const garde = gardeRoute('patch', chemin);
    for (const roleCode of ['planning', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, `${chemin} ${roleCode}`);
    for (const roleCode of ['rh', 'inspecteur_hotellerie', 'accueil_coordination', 'formateur', 'inspecteur']) {
      assert.equal(executerGarde(garde, roleCode).statut, 403, `${chemin} ${roleCode}`);
    }
  }
});

test('Le Planning n’a aucun accès au rejet, à la validation ni à la mise en attente (réservés à la RH et à l’Admin)', () => {
  for (const chemin of ['/:id/rejeter', '/:id/valider', '/:id/mettre-en-attente']) {
    assert.equal(executerGarde(gardeRoute('patch', chemin), 'planning').statut, 403, chemin);
  }
});

test('PATCH /:id/transmettre-rh : version obligatoire (400), sinon 204 avec l’auteur de la session, la version et l’IP', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'transmettreALaRh', async () => {});
  for (const body of [{}, { version: 0 }]) {
    const { res } = await appelerGestionnaire('patch', '/:id/transmettre-rh', { params: { id: '7' }, body, roleCode: 'planning' });
    assert.equal(res.statut, 400, JSON.stringify(body));
  }
  assert.equal(serviceMock.mock.calls.length, 0);
  const { res } = await appelerGestionnaire('patch', '/:id/transmettre-rh', { params: { id: '7' }, body: { version: '3' }, roleCode: 'planning', utilisateurId: 8 });
  assert.equal(res.statut, 204);
  assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 8, { version: 3, adresseIp: '127.0.0.1', roleCode: 'planning' }]);
});

test('PATCH /:id/renvoyer-inspecteur : version obligatoire (400 sinon, rien n’est fait), sinon 204 sans motif', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'renvoyerAInspecteur', async () => {});
  for (const body of [{}, { motif: 'x' }, { version: 0 }]) {
    const { res } = await appelerGestionnaire('patch', '/:id/renvoyer-inspecteur', { params: { id: '7' }, body, roleCode: 'planning' });
    assert.equal(res.statut, 400, JSON.stringify(body));
  }
  assert.equal(serviceMock.mock.calls.length, 0);
  const { res } = await appelerGestionnaire('patch', '/:id/renvoyer-inspecteur', { params: { id: '7' }, body: { version: 2 }, roleCode: 'planning', utilisateurId: 8 });
  assert.equal(res.statut, 204);
  assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 8, { version: 2, adresseIp: '127.0.0.1', roleCode: 'planning' }]);
});

test('Transmission et renvoi : transition refusée ou version obsolète -> 409 ; introuvable -> 404', async (t) => {
  mockerAudit(t);
  for (const [chemin, methodeService, body] of [
    ['/:id/transmettre-rh', 'transmettreALaRh', { version: 2 }],
    ['/:id/renvoyer-inspecteur', 'renvoyerAInspecteur', { version: 2 }],
  ]) {
    const serviceMock = t.mock.method(demandeDpaeService, methodeService, async () => {
      throw new demandeDpaeService.ErreurDemandeDejaTraitee('déjà transmise');
    });
    let { res } = await appelerGestionnaire('patch', chemin, { params: { id: '7' }, body, roleCode: 'planning' });
    assert.equal(res.statut, 409, chemin);
    serviceMock.mock.mockImplementation(async () => {
      throw new demandeDpaeService.ErreurDemandeModifiee();
    });
    ({ res } = await appelerGestionnaire('patch', chemin, { params: { id: '7' }, body, roleCode: 'planning' }));
    assert.equal(res.statut, 409, chemin);
    serviceMock.mock.mockImplementation(async () => {
      throw new demandeDpaeService.ErreurDemandeIntrouvable('introuvable');
    });
    ({ res } = await appelerGestionnaire('patch', chemin, { params: { id: '7' }, body, roleCode: 'planning' }));
    assert.equal(res.statut, 404, chemin);
  }
});

test('GET /a-valider : la file du service est renvoyée telle quelle', async (t) => {
  const serviceMock = t.mock.method(demandeDpaeService, 'listerAValider', async () => [{ id: 7 }]);
  const { res } = await appelerGestionnaire('get', '/a-valider', { roleCode: 'planning' });
  assert.deepEqual(res.corps, [{ id: 7 }]);
  assert.equal(serviceMock.mock.calls[0].arguments[0].id, 1);
});

test('RH aveugle : GET /:id (consultation directe) d’une demande « À valider » ou « Renvoyée » -> 403, aucune donnée renvoyée ; autres statuts -> fiche', async (t) => {
  for (const statut of ['a_valider_planning', 'renvoyee_inspecteur']) {
    await t.test(statut, async (st) => {
      st.mock.method(demandeDpaeService, 'obtenirDemande', async (_entite, id) => ({ id, statut, demandeur_id: 16 }));
      const refus = await appelerGestionnaire('get', '/:id', { params: { id: '7' }, roleCode: 'rh' });
      assert.equal(refus.res.statut, 403);
      assert.equal(refus.res.corps.id, undefined);
      for (const roleCode of ['admin', 'planning', 'inspecteur_hotellerie']) {
        const { res } = await appelerGestionnaire('get', '/:id', { params: { id: '7' }, roleCode, utilisateurId: 16 });
        assert.equal(res.statut, 200, roleCode);
        assert.equal(res.corps.id, 7, roleCode);
      }
    });
  }
  t.mock.method(demandeDpaeService, 'obtenirDemande', async (_entite, id) => ({ id, statut: 'envoyee', demandeur_id: 16 }));
  const { res } = await appelerGestionnaire('get', '/:id', { params: { id: '7' }, roleCode: 'rh' });
  assert.equal(res.corps.id, 7);
});

test('RH aveugle : notes d’une demande encore chez le Planning -> 403 en lecture comme en ajout, rien n’est tracé', async (t) => {
  const auditMock = mockerAudit(t);
  const interdit = async () => {
    throw new demandeDpaeService.ErreurModificationInterdite();
  };
  t.mock.method(notesDemandeDpaeService, 'listerNotes', interdit);
  t.mock.method(notesDemandeDpaeService, 'ajouterNote', interdit);
  const lecture = await appelerGestionnaire('get', '/:id/notes', { params: { id: '7' }, roleCode: 'rh' });
  assert.equal(lecture.res.statut, 403);
  const ajout = await appelerGestionnaire('post', '/:id/notes', { params: { id: '7' }, body: { contenu: 'x' }, roleCode: 'rh' });
  assert.equal(ajout.res.statut, 403);
  assert.equal(auditMock.mock.calls.length, 0);
});

test('GET /tableau-de-bord : la RH n’obtient aucun indicateur sur les deux statuts du Planning (exclus du calcul) ; Admin et Planning les voient', async (t) => {
  const serviceMock = t.mock.method(tableauDeBordDpaeService, 'calculerTableauDeBord', async () => ({}));
  for (const roleCode of ['rh', 'admin', 'planning']) {
    await appelerGestionnaire('get', '/tableau-de-bord', { params: {}, body: undefined, roleCode, query: {} });
  }
  assert.deepEqual(
    serviceMock.mock.calls.map((appel) => appel.arguments[4].statutsExclus),
    [['a_valider_planning', 'renvoyee_inspecteur'], [], []],
  );
});

test('POST / : le rôle de la session est transmis au service (l’Inspecteur Hôtellerie passe par le Planning)', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'creerEtEnvoyer', async () => 7);
  const { res } = await appelerGestionnaire('post', '/', { params: {}, body: DEMANDE_VALIDE, roleCode: 'inspecteur_hotellerie', utilisateurId: 16 });
  assert.equal(res.statut, 201);
  assert.deepEqual(serviceMock.mock.calls[0].arguments[3], { roleCode: 'inspecteur_hotellerie' });
  assert.equal(serviceMock.mock.calls[0].arguments[1], 16);
});

test('PUT /:id sans changement de la demande : la note seule est enregistrée, réponse sans « aucuneModification »', async (t) => {
  mockerAudit(t);
  t.mock.method(demandeDpaeService, 'modifierDemande', async () => ({ statut: 'envoyee', version: 3, champsModifies: [], noteEnregistree: true }));
  const { res } = await appelerGestionnaire('put', '/:id', { params: { id: '7' }, body: { ...MODIFICATION_VALIDE, noteModification: 'Précision' }, roleCode: 'planning' });
  assert.equal(res.statut, 200);
  assert.deepEqual(res.corps, { statut: 'envoyee', version: 3, noteEnregistree: true });
});

test('PUT /:id sans note de modification : 400 (note toujours obligatoire)', async (t) => {
  mockerAudit(t);
  t.mock.method(demandeDpaeService, 'modifierDemande', async () => {
    throw new demandeDpaeService.ErreurNoteModificationObligatoire();
  });
  const { res } = await appelerGestionnaire('put', '/:id', { params: { id: '7' }, body: MODIFICATION_VALIDE, roleCode: 'planning' });
  assert.equal(res.statut, 400);
});

test('PATCH /:id/envoyer-au-planning : Inspecteur Hôtellerie, Formateur Tertiaire et Admin passent la garde ; Planning, RH et les autres -> 403', () => {
  const garde = gardeRoute('patch', '/:id/envoyer-au-planning');
  for (const roleCode of ['inspecteur_hotellerie', 'inspecteur', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['planning', 'planning_tertiaire', 'rh', 'accueil_coordination', 'formateur']) {
    assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
  }
});

test('PATCH /:id/envoyer-au-planning : version obligatoire (400), sinon 204 ; autre auteur -> 403 avec message clair ; autre statut -> 409', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'envoyerAuPlanning', async () => {});
  let { res } = await appelerGestionnaire('patch', '/:id/envoyer-au-planning', { params: { id: '7' }, body: {}, roleCode: 'inspecteur_hotellerie' });
  assert.equal(res.statut, 400);
  ({ res } = await appelerGestionnaire('patch', '/:id/envoyer-au-planning', { params: { id: '7' }, body: { version: 2 }, roleCode: 'inspecteur_hotellerie', utilisateurId: 5 }));
  assert.equal(res.statut, 204);
  assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 5, { version: 2, adresseIp: '127.0.0.1', roleCode: 'inspecteur_hotellerie' }]);

  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurEnvoiPlanningInterdit();
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/envoyer-au-planning', { params: { id: '7' }, body: { version: 2 }, roleCode: 'inspecteur_hotellerie' }));
  assert.equal(res.statut, 403);
  assert.deepEqual(res.corps, { erreur: 'Vous ne pouvez envoyer au Planning que vos propres demandes.' });

  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurDemandeDejaTraitee('mauvais statut');
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/envoyer-au-planning', { params: { id: '7' }, body: { version: 2 }, roleCode: 'admin' }));
  assert.equal(res.statut, 409);
});

test('Filtre Statut du tableau de bord : « a_valider_planning » et « renvoyee_inspecteur » acceptés', () => {
  const { filtresTableauDeBordSchema } = dpaeRouter;
  for (const statut of ['a_valider_planning', 'renvoyee_inspecteur']) {
    assert.equal(filtresTableauDeBordSchema.safeParse({ statut }).success, true, statut);
  }
});

test('RH : action sur une demande « À valider » ou « Renvoyée » (refus du service) -> 403 sans aucune information sur le statut', async (t) => {
  mockerAudit(t);
  for (const [chemin, methodeService, body] of [
    ['/:id/valider', 'valider', { version: 2 }],
    ['/:id/rejeter', 'rejeter', { version: 2 }],
    ['/:id/mettre-en-attente', 'mettreEnAttente', { version: 2 }],
  ]) {
    t.mock.method(demandeDpaeService, methodeService, async () => {
      throw new demandeDpaeService.ErreurModificationInterdite();
    });
    const { res } = await appelerGestionnaire('patch', chemin, { params: { id: '7' }, body, roleCode: 'rh' });
    assert.equal(res.statut, 403, chemin);
    assert.deepEqual(res.corps, { erreur: 'Rôle insuffisant pour cette action.' }, chemin);
  }
});

// ---------------------------------------------------------------------------------------------
// Champs obligatoires (poste, type de contrat, « a déjà travaillé chez nous ») et champs du CDD —
// création ET modification, même schéma partagé.
// ---------------------------------------------------------------------------------------------
const messagesDe = (resultat, champ) => resultat.error.issues.filter((issue) => issue.path[0] === champ).map((issue) => issue.message);
const SCHEMAS = { création: [demandeBodySchema, DEMANDE_VALIDE], modification: [modificationBodySchema, MODIFICATION_VALIDE] };

test('Poste obligatoire (absent, vide ou espaces -> « Le poste est obligatoire. »), création et modification', () => {
  for (const [nom, [schema, valide]] of Object.entries(SCHEMAS)) {
    for (const poste of [undefined, '', '   ']) {
      const resultat = schema.safeParse({ ...valide, poste });
      assert.equal(resultat.success, false, `${nom} ${JSON.stringify(poste)}`);
      assert.deepEqual(messagesDe(resultat, 'poste'), ['Le poste est obligatoire.']);
    }
    assert.equal(schema.safeParse(valide).success, true, nom);
  }
});

test('Type de contrat obligatoire, CDD ou CDI seulement (absent, vide ou inconnu -> « Le type de contrat est obligatoire. »)', () => {
  for (const [nom, [schema, valide]] of Object.entries(SCHEMAS)) {
    for (const typeContrat of [undefined, '', 'interim']) {
      const resultat = schema.safeParse({ ...valide, typeContrat });
      assert.equal(resultat.success, false, `${nom} ${typeContrat}`);
      assert.deepEqual(messagesDe(resultat, 'typeContrat'), ['Le type de contrat est obligatoire.']);
    }
  }
});

test('« A déjà travaillé chez nous » obligatoire : absent ou null refusés, Oui et Non acceptés', () => {
  for (const [nom, [schema, valide]] of Object.entries(SCHEMAS)) {
    for (const salarieDejaEmploye of [undefined, null]) {
      const resultat = schema.safeParse({ ...valide, salarieDejaEmploye });
      assert.equal(resultat.success, false, nom);
      assert.deepEqual(messagesDe(resultat, 'salarieDejaEmploye'), ['Indiquez si le salarié a déjà travaillé chez nous.']);
    }
    for (const salarieDejaEmploye of [true, false]) assert.equal(schema.safeParse({ ...valide, salarieDejaEmploye }).success, true, nom);
  }
});

test('CDD : raison du CDD et dernier jour obligatoires, avec leurs messages', () => {
  for (const [nom, [schema, valide]] of Object.entries(SCHEMAS)) {
    const resultat = schema.safeParse({ ...valide, typeContrat: 'cdd' });
    assert.equal(resultat.success, false, nom);
    assert.deepEqual(messagesDe(resultat, 'motifCdd'), ['La raison du CDD est obligatoire.']);
    assert.deepEqual(messagesDe(resultat, 'dateFin'), ['Le dernier jour est obligatoire pour un CDD.']);
    for (const dateFin of ['', '   ']) {
      assert.deepEqual(messagesDe(schema.safeParse({ ...valide, typeContrat: 'cdd', motifCdd: 'surcroit_activite', dateFin }), 'dateFin'), [
        'Le dernier jour est obligatoire pour un CDD.',
      ]);
    }
    assert.equal(schema.safeParse({ ...valide, typeContrat: 'cdd', motifCdd: 'surcroit_activite', dateFin: '2026-10-20' }).success, true, nom);
  }
});

test('CDD : dernier jour antérieur au premier jour refusé ; même jour ou postérieur accepté', () => {
  for (const [nom, [schema, valide]] of Object.entries(SCHEMAS)) {
    const cdd = { ...valide, typeContrat: 'cdd', motifCdd: 'surcroit_activite', dateDebut: '2026-10-12' };
    const refuse = schema.safeParse({ ...cdd, dateFin: '2026-10-11' });
    assert.equal(refuse.success, false, nom);
    assert.deepEqual(messagesDe(refuse, 'dateFin'), ['Le dernier jour ne peut pas précéder le premier jour.']);
    assert.equal(schema.safeParse({ ...cdd, dateFin: '2026-10-12' }).success, true, nom);
    assert.equal(schema.safeParse({ ...cdd, dateFin: '2026-10-13' }).success, true, nom);
  }
});

test('CDI : motif, dernier jour et champs du CDD non requis, et retirés de la demande enregistrée', () => {
  const { normaliserDemande } = dpaeRouter;
  for (const [, [schema, valide]] of Object.entries(SCHEMAS)) {
    const resultat = schema.safeParse({
      ...valide,
      typeContrat: 'cdi',
      motifCdd: 'remplacement_absent',
      salarieRemplaceNom: 'Dupont',
      dateFinAbsence: '2026-11-01',
      raisonSurcroit: 'x',
      dateFin: '2026-01-01',
    });
    assert.equal(resultat.success, true);
    const donnees = normaliserDemande(resultat.data);
    for (const champ of ['motifCdd', 'salarieRemplaceNom', 'dateFinAbsence', 'raisonSurcroit', 'dateFin']) assert.equal(champ in donnees, false, champ);
    assert.equal(donnees.typeContrat, 'cdi');
  }
});

// ---------------------------------------------------------------------------------------------
// Semaine type : schéma précis (jours connus, HH:MM, site appartenant aux sites de la demande).
// ---------------------------------------------------------------------------------------------
const jour = (nom, surcharges = {}) => ({ jour: nom, statut: 'travail', heureDebut: '08:00', heureFin: '15:00', ...surcharges });
const demandeAvecSemaine = (semaineType, sitesAffectationIds = [10]) => ({ ...DEMANDE_VALIDE, sitesAffectationIds, semaineType });

test('Semaine type : jour inconnu, doublon, statut inconnu et heure invalide refusés', () => {
  for (const [cas, semaine] of [
    ['jour inconnu', [jour('funday')]],
    ['doublon', [jour('lundi'), jour('lundi')]],
    ['statut inconnu', [jour('lundi', { statut: 'conge' })]],
    ['heure 25:00', [jour('lundi', { heureDebut: '25:00' })]],
    ['heure 8h00', [jour('lundi', { heureFin: '8h00' })]],
    ['heure avec secondes', [jour('lundi', { heureDebut: '08:00:00' })]],
    ['plus de 7 jours', Array.from({ length: 8 }, () => jour('lundi'))],
  ]) {
    assert.equal(demandeBodySchema.safeParse(demandeAvecSemaine(semaine)).success, false, cas);
  }
  const valide = demandeBodySchema.safeParse(
    demandeAvecSemaine([jour('lundi'), { jour: 'mardi', statut: 'repos', heureDebut: '', heureFin: '' }, jour('samedi', { heureDebut: '', heureFin: '' })]),
  );
  assert.equal(valide.success, true);
});

test('Semaine type, un seul site : la liste du jour est le site unique pour chaque jour travaillé ; les jours de repos n’en ont pas', () => {
  const { normaliserDemande } = dpaeRouter;
  const resultat = demandeBodySchema.parse(demandeAvecSemaine([jour('lundi'), jour('mardi', { statut: 'repos', siteIds: [10] }), jour('mercredi', { siteIds: [10] })], [10]));
  const [lundi, mardi, mercredi] = normaliserDemande(resultat).semaineType;
  assert.deepEqual(lundi.siteIds, [10]);
  assert.equal('siteIds' in mardi, false);
  assert.deepEqual(mercredi.siteIds, [10]);
});

test('Semaine type, plusieurs sites : un jour peut avoir plusieurs sites (liste conservée dans l’ordre)', () => {
  const { normaliserDemande } = dpaeRouter;
  const resultat = demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { siteIds: [11, 10] }), jour('mardi', { siteIds: [10] })], [10, 11, 12]));
  assert.equal(resultat.success, true);
  assert.deepEqual(normaliserDemande(resultat.data).semaineType.map((j) => j.siteIds), [[11, 10], [10]]);
  assert.equal(modificationBodySchema.safeParse({ ...demandeAvecSemaine([jour('lundi', { siteIds: [10, 11] })], [10, 11]), version: 1 }).success, true);
});

test('Semaine type : un même site deux fois pour un jour -> refus', () => {
  for (const schema of [demandeBodySchema, modificationBodySchema]) {
    const resultat = schema.safeParse({ ...demandeAvecSemaine([jour('lundi', { siteIds: [10, 10] })], [10, 11]), version: 1 });
    assert.equal(resultat.success, false);
    assert.equal(
      resultat.error.issues.find((i) => i.path[0] === 'semaineType').message,
      'Un même site ne peut pas être sélectionné deux fois pour un jour.',
    );
  }
});

test('Semaine type, plusieurs sites : au moins un site pour chaque jour travaillé (absent ou liste vide -> refus), pas pour un jour de repos', () => {
  const sites = [10, 11];
  for (const sansSite of [jour('mardi'), jour('mardi', { siteIds: [] })]) {
    const manquant = demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { siteIds: [10] }), sansSite], sites));
    assert.equal(manquant.success, false);
    const issue = manquant.error.issues.find((i) => i.path[0] === 'semaineType');
    assert.deepEqual(issue.path, ['semaineType', 1, 'siteIds']);
    assert.equal(issue.message, 'Au moins un site est obligatoire pour chaque jour travaillé.');
  }
  assert.equal(demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { siteIds: [11] }), jour('mardi', { statut: 'repos' })], sites)).success, true);
  assert.equal(modificationBodySchema.safeParse({ ...demandeAvecSemaine([jour('lundi')], sites), version: 1 }).success, false);
});

test('Semaine type : un site hors des sites de la demande refusé par le serveur, même mêlé à des sites valides (création et modification)', () => {
  for (const sites of [[10], [10, 11]]) {
    for (const siteIds of [[99], [10, 99]]) {
      const resultat = demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { siteIds })], sites));
      assert.equal(resultat.success, false, JSON.stringify(siteIds));
      assert.equal(
        resultat.error.issues.find((i) => i.path[0] === 'semaineType').message,
        'Les sites d’un jour doivent faire partie des sites d’affectation de la demande.',
      );
      assert.equal(modificationBodySchema.safeParse({ ...demandeAvecSemaine([jour('lundi', { siteIds })], sites), version: 1 }).success, false);
    }
  }
});

test('Semaine type : ancienne forme à un seul siteId toujours acceptée et convertie en liste d’un élément', () => {
  const { normaliserDemande } = dpaeRouter;
  const resultat = modificationBodySchema.safeParse({ ...demandeAvecSemaine([jour('lundi', { siteId: 11 })], [10, 11]), version: 1 });
  assert.equal(resultat.success, true);
  const [lundi] = normaliserDemande(resultat.data).semaineType;
  assert.deepEqual(lundi.siteIds, [11]);
  assert.equal('siteId' in lundi, false);
  // Un ancien siteId hors sélection reste refusé.
  assert.equal(modificationBodySchema.safeParse({ ...demandeAvecSemaine([jour('lundi', { siteId: 99 })], [10, 11]), version: 1 }).success, false);
});

test('Semaine type : demande existante sans site par jour acceptée avec un seul site (attribué), refusée avec plusieurs à la prochaine modification', () => {
  assert.equal(modificationBodySchema.safeParse({ ...demandeAvecSemaine([jour('lundi')], [10]), version: 1 }).success, true);
  assert.equal(modificationBodySchema.safeParse({ ...demandeAvecSemaine([jour('lundi')], [10, 11]), version: 1 }).success, false);
});

// ---------------------------------------------------------------------------------------------
// Classement sans suite.
// ---------------------------------------------------------------------------------------------
test('PATCH /:id/classer-sans-suite : Inspecteur Hôtellerie, Planning et Admin passent la garde ; RH et les autres -> 403', () => {
  const garde = gardeRoute('patch', '/:id/classer-sans-suite');
  for (const roleCode of ['inspecteur_hotellerie', 'inspecteur', 'planning', 'planning_tertiaire', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['rh', 'accueil_coordination', 'formateur']) {
    const resultat = executerGarde(garde, roleCode);
    assert.equal(resultat.statut, 403, roleCode);
  }
});

test('PATCH /:id/classer-sans-suite : version obligatoire (400), sinon 204 ; demande d’un autre auteur -> 403 avec message clair ; statut final -> 409', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'classerSansSuite', async () => {});
  for (const body of [{}, { version: 0 }]) {
    const { res } = await appelerGestionnaire('patch', '/:id/classer-sans-suite', { params: { id: '7' }, body, roleCode: 'planning' });
    assert.equal(res.statut, 400, JSON.stringify(body));
  }
  assert.equal(serviceMock.mock.calls.length, 0);
  let { res } = await appelerGestionnaire('patch', '/:id/classer-sans-suite', { params: { id: '7' }, body: { version: 2, motif: 'ignoré' }, roleCode: 'planning', utilisateurId: 8 });
  assert.equal(res.statut, 204);
  assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 8, { version: 2, adresseIp: '127.0.0.1', roleCode: 'planning' }]);

  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurClassementInterdit();
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/classer-sans-suite', { params: { id: '7' }, body: { version: 2 }, roleCode: 'inspecteur_hotellerie' }));
  assert.equal(res.statut, 403);
  assert.deepEqual(res.corps, { erreur: 'Vous ne pouvez classer sans suite que vos propres demandes.' });

  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurDemandeDejaTraitee('déjà traitée');
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/classer-sans-suite', { params: { id: '7' }, body: { version: 2 }, roleCode: 'planning' }));
  assert.equal(res.statut, 409);
});

test('PATCH /:id/retransmettre-rh : Inspecteur Hôtellerie, Planning et Admin passent la garde ; RH et les autres -> 403', () => {
  const garde = gardeRoute('patch', '/:id/retransmettre-rh');
  for (const roleCode of ['inspecteur_hotellerie', 'inspecteur', 'planning', 'planning_tertiaire', 'admin']) assert.equal(executerGarde(garde, roleCode).autorise, true, roleCode);
  for (const roleCode of ['rh', 'accueil_coordination', 'formateur']) assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
});

test('PATCH /:id/retransmettre-rh : version obligatoire (400), sinon 204 ; autre auteur -> 403 avec message clair ; autre statut -> 409', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'retransmettreALaRh', async () => {});
  let { res } = await appelerGestionnaire('patch', '/:id/retransmettre-rh', { params: { id: '7' }, body: {}, roleCode: 'planning' });
  assert.equal(res.statut, 400);
  ({ res } = await appelerGestionnaire('patch', '/:id/retransmettre-rh', { params: { id: '7' }, body: { version: 2, motif: 'ignoré' }, roleCode: 'planning', utilisateurId: 8 }));
  assert.equal(res.statut, 204);
  assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 8, { version: 2, adresseIp: '127.0.0.1', roleCode: 'planning' }]);

  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurRetransmissionInterdite();
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/retransmettre-rh', { params: { id: '7' }, body: { version: 2 }, roleCode: 'inspecteur_hotellerie' }));
  assert.equal(res.statut, 403);
  assert.deepEqual(res.corps, { erreur: 'Vous ne pouvez transmettre à la RH que vos propres demandes.' });

  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurDemandeDejaTraitee('mauvais statut');
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/retransmettre-rh', { params: { id: '7' }, body: { version: 2 }, roleCode: 'admin' }));
  assert.equal(res.statut, 409);
});

test('PATCH /:id/reactiver : Admin seulement ; Planning, RH, inspecteur et les autres -> 403', () => {
  const garde = gardeRoute('patch', '/:id/reactiver');
  assert.equal(executerGarde(garde, 'admin').autorise, true);
  for (const roleCode of ['planning', 'rh', 'inspecteur_hotellerie', 'accueil_coordination', 'formateur', 'inspecteur']) {
    assert.equal(executerGarde(garde, roleCode).statut, 403, roleCode);
  }
});

test('PATCH /:id/reactiver : version obligatoire (400), sinon 204 ; hors « Classée sans suite » -> 409 ; refus du service -> 403', async (t) => {
  mockerAudit(t);
  const serviceMock = t.mock.method(demandeDpaeService, 'reactiver', async () => {});
  let { res } = await appelerGestionnaire('patch', '/:id/reactiver', { params: { id: '7' }, body: {}, roleCode: 'admin' });
  assert.equal(res.statut, 400);
  ({ res } = await appelerGestionnaire('patch', '/:id/reactiver', { params: { id: '7' }, body: { version: 2 }, roleCode: 'admin', utilisateurId: 1 }));
  assert.equal(res.statut, 204);
  assert.deepEqual(serviceMock.mock.calls[0].arguments.slice(1), [7, 1, { version: 2, adresseIp: '127.0.0.1', roleCode: 'admin' }]);
  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurDemandeDejaTraitee('pas classée');
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/reactiver', { params: { id: '7' }, body: { version: 2 }, roleCode: 'admin' }));
  assert.equal(res.statut, 409);
  serviceMock.mock.mockImplementation(async () => {
    throw new demandeDpaeService.ErreurModificationInterdite();
  });
  ({ res } = await appelerGestionnaire('patch', '/:id/reactiver', { params: { id: '7' }, body: { version: 2 }, roleCode: 'admin' }));
  assert.equal(res.statut, 403);
});

// ---------------------------------------------------------------------------------------------
// Pause dans la semaine type, type de contrat « Avenant », heures/mois décimales.
// ---------------------------------------------------------------------------------------------
test('Pause : enregistrée en minutes sur les jours travaillés ; à 0, non conservée (absente = 0)', () => {
  const { normaliserDemande } = dpaeRouter;
  const resultat = demandeBodySchema.safeParse(
    demandeAvecSemaine([jour('lundi', { heureFin: '16:00', pauseMinutes: 60 }), jour('mardi', { pauseMinutes: 0 }), { jour: 'mercredi', statut: 'repos', pauseMinutes: 30 }]),
  );
  assert.equal(resultat.success, true);
  const [lundi, mardi, mercredi] = normaliserDemande(resultat.data).semaineType;
  assert.equal(lundi.pauseMinutes, 60);
  assert.equal('pauseMinutes' in mardi, false);
  assert.equal('pauseMinutes' in mercredi, false);
});

test('Pause : demande ancienne sans pause acceptée ; pause hors liste (non entière, négative, > 4 h, pas de 15 min) refusée', () => {
  assert.equal(demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi')])).success, true);
  for (const pauseMinutes of [-15, 7, 255, 15.5, '60']) {
    assert.equal(demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { pauseMinutes })])).success, false, String(pauseMinutes));
  }
});

test('Pause : égale ou supérieure à la durée de la journée refusée (message clair), inférieure acceptée', () => {
  const resultat = demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { heureDebut: '08:00', heureFin: '09:00', pauseMinutes: 60 })]));
  assert.equal(resultat.success, false);
  const issue = resultat.error.issues.find((i) => i.path[2] === 'pauseMinutes');
  assert.deepEqual(issue.path, ['semaineType', 0, 'pauseMinutes']);
  assert.equal(issue.message, 'La pause doit être inférieure à la durée de la journée.');
  assert.equal(demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { heureDebut: '08:00', heureFin: '09:00', pauseMinutes: 45 })])).success, true);
  // Journée de nuit (fin avant le début) : 22h00 -> 06h00 = 8 h.
  assert.equal(demandeBodySchema.safeParse(demandeAvecSemaine([jour('lundi', { heureDebut: '22:00', heureFin: '06:00', pauseMinutes: 60 })])).success, true);
});

test('Avenant : accepté sans motif CDD, avec ou sans dernier jour ; champs du CDD non conservés', () => {
  const { normaliserDemande } = dpaeRouter;
  for (const [nom, schema] of [['création', demandeBodySchema], ['modification', modificationBodySchema]]) {
    const valide = nom === 'création' ? DEMANDE_VALIDE : MODIFICATION_VALIDE;
    assert.equal(schema.safeParse({ ...valide, typeContrat: 'avenant' }).success, true, `${nom} sans dernier jour`);
    assert.equal(schema.safeParse({ ...valide, typeContrat: 'avenant', dateFin: '2026-10-30' }).success, true, `${nom} avec dernier jour`);
  }
  const donnees = normaliserDemande(
    demandeBodySchema.parse({ ...DEMANDE_VALIDE, typeContrat: 'avenant', motifCdd: 'surcroit_activite', salarieRemplaceNom: 'X', dateFin: '2026-10-30' }),
  );
  assert.equal(donnees.typeContrat, 'avenant');
  assert.equal(donnees.dateFin, '2026-10-30');
  for (const champ of ['motifCdd', 'salarieRemplaceNom', 'dateFinAbsence', 'raisonSurcroit']) assert.equal(champ in donnees, false, champ);
});

test('Avenant : un dernier jour renseigné ne peut pas précéder le premier jour', () => {
  const resultat = demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, typeContrat: 'avenant', dateDebut: '2026-10-12', dateFin: '2026-10-01' });
  assert.equal(resultat.success, false);
  assert.deepEqual(messagesDe(resultat, 'dateFin'), ['Le dernier jour ne peut pas précéder le premier jour.']);
});

test('Avenant : accepté comme filtre du tableau de bord', () => {
  const { filtresTableauDeBordSchema } = dpaeRouter;
  assert.equal(filtresTableauDeBordSchema.parse({ typeContrat: 'avenant' }).typeContrat, 'avenant');
});

test('Heures/mois : 135,67 et 135.67 (texte) et 135.67 (nombre) acceptés, entier accepté', () => {
  for (const heuresParMois of ['135,67', '135.67', 135.67, 135, '135']) {
    const resultat = demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, heuresParMois });
    assert.equal(resultat.success, true, String(heuresParMois));
    assert.equal(resultat.data.heuresParMois, Number(String(heuresParMois).replace(',', '.')));
  }
  assert.equal(demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, heuresParMois: '' }).data.heuresParMois, undefined);
});

test('Heures/mois : 3 décimales, valeur négative, nulle, non numérique ou hors plafond de la colonne refusées', () => {
  for (const heuresParMois of ['135,678', 135.678, -5, '-5', 0, 'abc', '1000', 1000]) {
    const resultat = demandeBodySchema.safeParse({ ...DEMANDE_VALIDE, heuresParMois });
    assert.equal(resultat.success, false, String(heuresParMois));
    assert.deepEqual(messagesDe(resultat, 'heuresParMois'), ['Les heures/mois doivent être un nombre positif, avec 2 décimales au plus.'], String(heuresParMois));
  }
});
