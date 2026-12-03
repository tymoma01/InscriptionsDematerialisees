const test = require('node:test');
const assert = require('node:assert/strict');
const knex = require('knex');
const ExcelJS = require('exceljs');

const db = require('../../db/knex');
const journalAudit = require('../../core/audit/journalAudit');
const dossierService = require('../../core/dossier/dossierService');
const dossierRepository = require('../../core/dossier/dossierRepository');
const { PERMISSIONS } = require('../../core/auth/permissions');
const exportVivier = require('../../core/vivier/exportVivier');
const vivierService = require('../../core/vivier/vivierService');
const dossiersRouter = require('./dossiers.routes');

// Vivier de « Dossiers candidats » : liste enrichie, export Excel, droits Admin/RH ; retrait de l'accord. Pas
// d'infrastructure HTTP : on exécute les gardes et les gestionnaires réellement montés sur le routeur.
const ENTITE = { id: 1, code: 'accecit' };

function pile(methode, chemin) {
  const couche = dossiersRouter.stack.find((c) => c.route && c.route.path === chemin && c.route.methods[methode]);
  assert.ok(couche, `route ${methode.toUpperCase()} ${chemin} introuvable`);
  return couche.route.stack;
}

function resFactice() {
  const res = { statut: null, entetes: {}, corps: null };
  res.status = (code) => {
    res.statut = code;
    return res;
  };
  res.json = (corps) => {
    res.corps = corps;
    return res;
  };
  res.set = (cle, valeur) => {
    res.entetes[cle] = valeur;
    return res;
  };
  res.send = (corps) => {
    res.corps = corps;
    return res;
  };
  return res;
}

const utilisateur = (roleCode, rolesCodes = [roleCode]) => ({ id: 9, roleCode, rolesCodes });

function garde(methode, chemin, user) {
  const res = resFactice();
  let autorise = false;
  pile(methode, chemin)[0].handle({ utilisateur: user }, res, () => {
    autorise = true;
  });
  return { autorise, statut: res.statut };
}

const enregistrement = (surcharges) => ({
  id: 1,
  date_creation: new Date('2026-09-01T08:30:00Z'),
  candidat_nom: 'MARTIN',
  candidat_prenom: 'Sophie',
  statut_libelle: 'Inscrit',
  vivier_accepte: true,
  vivier_horodatage: new Date('2026-09-01T08:41:00Z'),
  vivier_version_notice: '2026-12-v1',
  vivier_source: 'formulaire_inscription',
  postes_hotel: ['equipier'],
  postes_bureau: [],
  ...surcharges,
});

const ENREGISTREMENTS = [
  enregistrement({ id: 1, date_creation: new Date('2026-09-01T08:30:00Z') }),
  enregistrement({ id: 2, date_creation: new Date('2026-10-05T10:00:00Z'), candidat_nom: 'DURAND', candidat_prenom: 'Paul', vivier_accepte: false, vivier_horodatage: new Date('2026-10-06T09:00:00Z'), vivier_source: 'retrait_candidat', postes_hotel: [], postes_bureau: ['accueil'], statut_libelle: 'Embauché' }),
  enregistrement({ id: 3, date_creation: new Date('2026-08-01T10:00:00Z'), candidat_nom: 'LEROY', candidat_prenom: 'Anne', vivier_accepte: null, vivier_horodatage: null, vivier_version_notice: null, vivier_source: null, postes_hotel: ['equipier'], postes_bureau: ['accueil'], statut_libelle: 'Refus définitif' }),
];

function mockerExport(t, enregistrements = ENREGISTREMENTS) {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  const requeteMock = t.mock.method(dossierRepository, 'listerVivierParIds', async (_bd, _entiteId, ids) => enregistrements.filter(({ id }) => ids.includes(id)));
  const auditMock = t.mock.method(journalAudit, 'enregistrerAction', async () => {});
  return { requeteMock, auditMock };
}

async function appelerExport(user, corps) {
  const res = resFactice();
  const requete = { utilisateur: user, entite: ENTITE, body: corps, ip: '10.0.0.1' };
  const etapes = pile('post', '/export-vivier');
  let autorise = false;
  etapes[0].handle(requete, res, () => {
    autorise = true;
  });
  if (!autorise) return { res, autorise };
  await etapes[etapes.length - 1].handle(requete, res, (erreur) => {
    throw erreur;
  });
  return { res, autorise };
}

async function lireClasseur(buffer) {
  const classeur = new ExcelJS.Workbook();
  await classeur.xlsx.load(buffer);
  return classeur.worksheets[0];
}

test('droits : la permission est réservée à l’Admin et à la RH, y compris RH en rôle supplémentaire ; les autres rôles reçoivent 403', () => {
  assert.deepEqual([...PERMISSIONS.vivierDossiers].sort(), ['admin', 'rh']);
  for (const user of [utilisateur('admin'), utilisateur('rh'), utilisateur('planning', ['planning', 'rh'])]) {
    assert.equal(garde('post', '/export-vivier', user).autorise, true, user.rolesCodes.join('+'));
  }
  for (const roleCode of ['accueil_coordination', 'planning', 'planning_tertiaire', 'formateur', 'inspecteur', 'inspecteur_hotellerie']) {
    const { autorise, statut } = garde('post', '/export-vivier', utilisateur(roleCode));
    assert.equal(autorise, false, roleCode);
    assert.equal(statut, 403, roleCode);
  }
});

test('liste GET / : l’accord vivier n’est demandé que pour l’Admin et la RH (rôles supplémentaires compris)', async (t) => {
  const listerMock = t.mock.method(dossierService, 'listerDossiers', async () => []);
  const etapes = pile('get', '/');
  for (const [user, attendu] of [
    [utilisateur('admin'), true],
    [utilisateur('rh'), true],
    [utilisateur('planning', ['planning', 'rh']), true],
    [utilisateur('accueil_coordination'), false],
    [utilisateur('planning'), false],
    [utilisateur('inspecteur_hotellerie'), false],
  ]) {
    listerMock.mock.resetCalls();
    const res = resFactice();
    const requete = { utilisateur: user, entite: ENTITE, query: {} };
    await etapes[etapes.length - 1].handle(requete, res, (erreur) => {
      throw erreur;
    });
    assert.equal(listerMock.mock.calls[0].arguments[1].avecVivier, attendu, user.rolesCodes.join('+'));
  }
});

test('SQL de la liste : dernier choix vivier du candidat seulement sur demande', () => {
  const bd = knex({ client: 'pg' });
  const sans = dossierRepository.listerDossiers(bd, 1, {}).toSQL().sql;
  assert.doesNotMatch(sans, /consentements_vivier|vivier_accepte/);
  const avec = dossierRepository.listerDossiers(bd, 1, { avecVivier: true }).toSQL().sql;
  assert.match(avec, /LEFT JOIN LATERAL \([\s\S]*FROM consentements_vivier cv[\s\S]*ORDER BY cv\.horodatage DESC, cv\.id DESC[\s\S]*LIMIT 1/);
  assert.match(avec, /"vivier"\."accepte" as "vivier_accepte"/);
  assert.doesNotMatch(avec, /consentementDiffusion|signatureImage/);
});

test('SQL de l’export : dernier choix vivier, ni NIR ni image, scopé à l’entité', () => {
  const bd = knex({ client: 'pg' });
  const sql = dossierRepository.listerVivierParIds(bd, 1, [1, 2]).toSQL().sql;
  assert.doesNotMatch(sql, /nir|signature/i);
  assert.match(sql, /FROM consentements_vivier cv/);
  assert.match(sql, /"vivier"\."version_notice" as "vivier_version_notice"/);
  assert.match(sql, /"dossiers"\."entite_id" = \?/);
});

test('export : fichier .xlsx, nom Vivier_AAAA-MM-JJ.xlsx, une ligne par dossier demandé, tri par inscription décroissante', async (t) => {
  mockerExport(t);
  const { res } = await appelerExport(utilisateur('rh'), { dossierIds: [1, 2, 3], filtres: {} });
  assert.equal(res.entetes['Content-Type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.match(res.entetes['Content-Disposition'], /^attachment; filename="Vivier_\d{4}-\d{2}-\d{2}\.xlsx"$/);
  const feuille = await lireClasseur(res.corps);
  assert.equal(feuille.rowCount - 1, 3);
  assert.deepEqual(feuille.getRow(1).values.slice(1), exportVivier.COLONNES.map(({ entete }) => entete));
  assert.equal(feuille.getRow(1).font.bold, true);
  assert.equal(feuille.autoFilter, 'A1:J1');
  assert.deepEqual([2, 3, 4].map((ligne) => feuille.getRow(ligne).getCell(1).value), [2, 1, 3]);
  // Colonnes ajustées au contenu (la largeur par défaut d'Excel, 9, n'est pas réécrite) : « Version de la notice » plus large que « Nom ».
  assert.ok((feuille.columns[8].width ?? 9) > (feuille.columns[1].width ?? 9));
});

test('export : vivier, date du choix, version de la notice et origine ; sans choix enregistré = Non, sans date', async (t) => {
  mockerExport(t);
  const { res } = await appelerExport(utilisateur('admin'), { dossierIds: [1, 2, 3] });
  const feuille = await lireClasseur(res.corps);
  assert.deepEqual(feuille.getRow(1).values.slice(7), ['Vivier', 'Date du choix', 'Version de la notice', 'Origine du choix']);
  const parDossier = Object.fromEntries([2, 3, 4].map((n) => [feuille.getRow(n).getCell(1).value, feuille.getRow(n).values.slice(1)]));
  assert.deepEqual([parDossier[1][4], parDossier[1][6], parDossier[1][8], parDossier[1][9]], ['Hôtellerie', 'Oui', '2026-12-v1', "Formulaire d'inscription"]);
  assert.deepEqual([parDossier[2][4], parDossier[2][5], parDossier[2][6], parDossier[2][9]], ['Tertiaire', 'Embauché', 'Non', 'Retrait du candidat']);
  assert.deepEqual([parDossier[3][4], parDossier[3][5], parDossier[3][6]], ['Hôtellerie et Tertiaire', 'Refus définitif', 'Non']);
  // Date du choix en heure de Paris ; vide sans choix.
  assert.equal(parDossier[1][7].toISOString(), '2026-09-01T10:41:00.000Z');
  assert.equal(parDossier[3][7], undefined);
});

test('export : le nombre de lignes égale le nombre de dossiers demandés (avec ou sans filtre) ; Embauché et Refus définitif présents seulement s’ils sont demandés', async (t) => {
  mockerExport(t);
  for (const [ids, filtres, attendus] of [
    [[1, 2, 3], {}, 3],
    [[1], { entites: 'hotel', vivier: 'oui' }, 1],
    [[1, 3], { statut: '' }, 2],
  ]) {
    const { res } = await appelerExport(utilisateur('rh'), { dossierIds: ids, filtres });
    assert.equal((await lireClasseur(res.corps)).rowCount - 1, attendus, JSON.stringify(ids));
  }
  // « Tous » masque Embauché (n° 2) et Refus définitif : la page n'envoie pas ces identifiants, ils ne sont pas dans le fichier.
  const { res } = await appelerExport(utilisateur('rh'), { dossierIds: [1], filtres: {} });
  const statuts = [];
  (await lireClasseur(res.corps)).eachRow((ligne, numero) => numero > 1 && statuts.push(ligne.getCell(6).value));
  assert.deepEqual(statuts, ['Inscrit']);
});

test('export : aucun NIR ni image dans le fichier', async (t) => {
  mockerExport(t, ENREGISTREMENTS.map((e) => ({ ...e, nir: '1850575123456', signatureImage: 'data:image/png;base64,AAAA', nir_iv: 'x' })));
  const { res } = await appelerExport(utilisateur('admin'), { dossierIds: [1, 2, 3] });
  const feuille = await lireClasseur(res.corps);
  const texte = [];
  feuille.eachRow((ligne) => ligne.eachCell((cellule) => texte.push(String(cellule.value))));
  const tout = texte.join('|');
  assert.doesNotMatch(tout, /1850575123456|data:image|base64|AAAA/);
  assert.ok(!feuille.getRow(1).values.some((valeur) => /nir|sécurité|image/i.test(String(valeur ?? ''))));
});

test('export : tracé dans journal_audit (qui, nombre de dossiers, filtres, adresse IP), insertion seulement', async (t) => {
  const { auditMock } = mockerExport(t);
  await appelerExport(utilisateur('rh'), { dossierIds: [1, 2], filtres: { entites: 'hotel', q: 'mar' } });
  assert.equal(auditMock.mock.calls.length, 1);
  const entree = auditMock.mock.calls[0].arguments[1];
  assert.equal(entree.action, 'vivier_export');
  assert.equal(entree.tableCible, 'dossiers');
  assert.equal(entree.utilisateurId, 9);
  assert.equal(entree.adresseIp, '10.0.0.1');
  assert.equal(entree.donnees.nombreDossiers, 2);
  assert.deepEqual(entree.donnees.filtres, { entites: 'hotel', q: 'mar' });
  assert.deepEqual(entree.donnees.dossierIds, [2, 1]);
});

test('export refusé aux autres rôles : rien de généré ni tracé', async (t) => {
  const { requeteMock, auditMock } = mockerExport(t);
  const { res, autorise } = await appelerExport(utilisateur('accueil_coordination'), { dossierIds: [1] });
  assert.equal(autorise, false);
  assert.equal(res.statut, 403);
  assert.equal(requeteMock.mock.calls.length, 0);
  assert.equal(auditMock.mock.calls.length, 0);
});

test('export : liste vide -> 400 ; dossier inconnu ou d’une autre entité -> 404 sans fichier ni audit', async (t) => {
  const { auditMock } = mockerExport(t);
  const vide = await appelerExport(utilisateur('rh'), { dossierIds: [] });
  assert.equal(vide.res.statut, 400);
  const inconnu = await appelerExport(utilisateur('rh'), { dossierIds: [1, 999] });
  assert.equal(inconnu.res.statut, 404);
  assert.match(inconnu.res.corps.erreur, /999/);
  assert.equal(auditMock.mock.calls.length, 0);
});

async function appelerRetrait(user, dossierId = '42') {
  const res = resFactice();
  const requete = { utilisateur: user, entite: ENTITE, params: { dossierId }, ip: '10.0.0.1' };
  const etapes = pile('post', '/:dossierId/vivier/retrait');
  let autorise = false;
  etapes[0].handle(requete, res, () => {
    autorise = true;
  });
  if (autorise) {
    await etapes[etapes.length - 1].handle(requete, res, (erreur) => {
      throw erreur;
    });
  }
  return { res, autorise };
}

test('retrait vivier : Accueil/Coordination, Plannings, Admin et RH ; refusé à Formateur et Inspecteurs', () => {
  for (const roleCode of ['accueil_coordination', 'planning', 'planning_tertiaire', 'admin', 'rh']) {
    assert.equal(garde('post', '/:dossierId/vivier/retrait', utilisateur(roleCode)).autorise, true, roleCode);
  }
  for (const roleCode of ['formateur', 'inspecteur', 'inspecteur_hotellerie']) {
    const { autorise, statut } = garde('post', '/:dossierId/vivier/retrait', utilisateur(roleCode));
    assert.equal(autorise, false, roleCode);
    assert.equal(statut, 403, roleCode);
  }
});

test('retrait vivier : 200 avec le nouveau choix ; 409 hors vivier ; 404 dossier introuvable', async (t) => {
  const retrait = t.mock.method(vivierService, 'retirerAccord', async () => ({ accepte: false, source: 'retrait_candidat' }));
  const ok = await appelerRetrait(utilisateur('accueil_coordination'));
  assert.deepEqual(ok.res.corps, { vivier: { accepte: false, source: 'retrait_candidat' } });
  assert.deepEqual(retrait.mock.calls[0].arguments.slice(1), ['42', { utilisateurId: 9, adresseIp: '10.0.0.1' }]);

  retrait.mock.mockImplementation(async () => {
    throw new vivierService.ErreurPasDansLeVivier('hors vivier');
  });
  assert.equal((await appelerRetrait(utilisateur('rh'))).res.statut, 409);
  retrait.mock.mockImplementation(async () => {
    throw new vivierService.ErreurDossierIntrouvable('introuvable');
  });
  assert.equal((await appelerRetrait(utilisateur('rh'))).res.statut, 404);
});
