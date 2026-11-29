const test = require('node:test');
const assert = require('node:assert/strict');
const knex = require('knex');
const ExcelJS = require('exceljs');

const db = require('../../db/knex');
const journalAudit = require('../../core/audit/journalAudit');
const dossierService = require('../../core/dossier/dossierService');
const dossierRepository = require('../../core/dossier/dossierRepository');
const { PERMISSIONS } = require('../../core/auth/permissions');
const exportConsentementsRgpd = require('../../core/dossier/exportConsentementsRgpd');
const dossiersRouter = require('./dossiers.routes');

// Consentement RGPD de « Dossiers candidats » : liste enrichie, export Excel, droits Admin/RH. Pas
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
  consentement_rgpd: 'autorise',
  date_signature: '2026-09-01T08:41:00.000Z',
  signature_presente: true,
  postes_hotel: ['equipier'],
  postes_bureau: [],
  ...surcharges,
});

const ENREGISTREMENTS = [
  enregistrement({ id: 1, date_creation: new Date('2026-09-01T08:30:00Z') }),
  enregistrement({ id: 2, date_creation: new Date('2026-10-05T10:00:00Z'), candidat_nom: 'DURAND', candidat_prenom: 'Paul', consentement_rgpd: 'refuse', date_signature: null, signature_presente: false, postes_hotel: [], postes_bureau: ['accueil'], statut_libelle: 'Embauché' }),
  enregistrement({ id: 3, date_creation: new Date('2026-08-01T10:00:00Z'), candidat_nom: 'LEROY', candidat_prenom: 'Anne', consentement_rgpd: null, date_signature: null, signature_presente: false, postes_hotel: ['equipier'], postes_bureau: ['accueil'], statut_libelle: 'Refus définitif' }),
];

function mockerExport(t, enregistrements = ENREGISTREMENTS) {
  t.mock.method(db, 'obtenirKnex', async () => ({}));
  const requeteMock = t.mock.method(dossierRepository, 'listerConsentementsRgpdParIds', async (_bd, _entiteId, ids) => enregistrements.filter(({ id }) => ids.includes(id)));
  const auditMock = t.mock.method(journalAudit, 'enregistrerAction', async () => {});
  return { requeteMock, auditMock };
}

async function appelerExport(user, corps) {
  const res = resFactice();
  const requete = { utilisateur: user, entite: ENTITE, body: corps, ip: '10.0.0.1' };
  const etapes = pile('post', '/export-consentements-rgpd');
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
  assert.deepEqual([...PERMISSIONS.consentementsRgpd].sort(), ['admin', 'rh']);
  for (const user of [utilisateur('admin'), utilisateur('rh'), utilisateur('planning', ['planning', 'rh'])]) {
    assert.equal(garde('post', '/export-consentements-rgpd', user).autorise, true, user.rolesCodes.join('+'));
  }
  for (const roleCode of ['accueil_coordination', 'planning', 'planning_tertiaire', 'formateur', 'inspecteur', 'inspecteur_hotellerie']) {
    const { autorise, statut } = garde('post', '/export-consentements-rgpd', utilisateur(roleCode));
    assert.equal(autorise, false, roleCode);
    assert.equal(statut, 403, roleCode);
  }
});

test('liste GET / : le choix de consentement n’est demandé que pour l’Admin et la RH (rôles supplémentaires compris)', async (t) => {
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
    assert.equal(listerMock.mock.calls[0].arguments[1].avecConsentementRgpd, attendu, user.rolesCodes.join('+'));
  }
});

test('SQL de la liste : jointure et colonne du consentement seulement sur demande ; jamais l’image de signature', () => {
  const bd = knex({ client: 'pg' });
  const sans = dossierRepository.listerDossiers(bd, 1, {}).toSQL().sql;
  assert.doesNotMatch(sans, /bloc_consentement|consentement_rgpd/);
  const avec = dossierRepository.listerDossiers(bd, 1, { avecConsentementRgpd: true }).toSQL().sql;
  assert.match(avec, /bloc_consentement\.donnees->>'consentementDiffusion' as consentement_rgpd/);
  assert.doesNotMatch(avec, /signatureImage/);
});

test('SQL de l’export : ni NIR ni image de signature (présence seulement, en booléen)', () => {
  const bd = knex({ client: 'pg' });
  const sql = dossierRepository.listerConsentementsRgpdParIds(bd, 1, [1, 2]).toSQL().sql;
  assert.doesNotMatch(sql, /nir/i);
  assert.match(sql, /length\(bloc_consentement\.donnees->>'signatureImage'\), 0\) > 0 as signature_presente/);
  assert.doesNotMatch(sql, /bloc_consentement\.donnees->>'signatureImage' as/);
  assert.match(sql, /"dossiers"\."entite_id" = \?/);
});

test('export : fichier .xlsx, nom Consentements_RGPD_AAAA-MM-JJ.xlsx, une ligne par dossier demandé, tri par inscription décroissante', async (t) => {
  mockerExport(t);
  const { res } = await appelerExport(utilisateur('rh'), { dossierIds: [1, 2, 3], filtres: {} });
  assert.equal(res.entetes['Content-Type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.match(res.entetes['Content-Disposition'], /^attachment; filename="Consentements_RGPD_\d{4}-\d{2}-\d{2}\.xlsx"$/);
  const feuille = await lireClasseur(res.corps);
  assert.equal(feuille.rowCount - 1, 3);
  assert.deepEqual(feuille.getRow(1).values.slice(1), exportConsentementsRgpd.COLONNES.map(({ entete }) => entete));
  assert.equal(feuille.getRow(1).font.bold, true);
  assert.equal(feuille.autoFilter, 'A1:I1');
  assert.deepEqual([2, 3, 4].map((ligne) => feuille.getRow(ligne).getCell(1).value), [2, 1, 3]);
  // Colonnes ajustées au contenu (la largeur par défaut d'Excel, 9, n'est pas réécrite) : « Date du choix » plus large que « Nom ».
  assert.ok((feuille.columns[8].width ?? 9) > (feuille.columns[1].width ?? 9));
});

test('export : consentement et signature — Autorise = oui, N’autorise pas = non, aucun choix = Non renseigné (non, sans date)', async (t) => {
  mockerExport(t);
  const { res } = await appelerExport(utilisateur('admin'), { dossierIds: [1, 2, 3] });
  const feuille = await lireClasseur(res.corps);
  const parDossier = Object.fromEntries([2, 3, 4].map((n) => [feuille.getRow(n).getCell(1).value, feuille.getRow(n).values.slice(1)]));
  assert.deepEqual([parDossier[1][4], parDossier[1][6], parDossier[1][7]], ['Hôtellerie', 'Autorise', 'oui']);
  assert.deepEqual([parDossier[2][4], parDossier[2][5], parDossier[2][6], parDossier[2][7]], ['Tertiaire', 'Embauché', "N'autorise pas", 'non']);
  assert.deepEqual([parDossier[3][4], parDossier[3][5], parDossier[3][6], parDossier[3][7]], ['Hôtellerie et Tertiaire', 'Refus définitif', 'Non renseigné', 'non']);
  // Date : signature pour « Autorise », création du dossier pour un refus, vide sans choix (heure de Paris).
  assert.equal(parDossier[1][8].toISOString(), '2026-09-01T10:41:00.000Z');
  assert.equal(parDossier[2][8].toISOString(), '2026-10-05T12:00:00.000Z');
  assert.equal(parDossier[3][8], undefined);
});

test('export : le nombre de lignes égale le nombre de dossiers demandés (avec ou sans filtre) ; Embauché et Refus définitif présents seulement s’ils sont demandés', async (t) => {
  mockerExport(t);
  for (const [ids, filtres, attendus] of [
    [[1, 2, 3], {}, 3],
    [[1], { entites: 'hotel', rgpd: 'autorise' }, 1],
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

test('export : aucun NIR ni image de signature dans le fichier', async (t) => {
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
  assert.equal(entree.action, 'consentements_rgpd_export');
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
