const test = require('node:test');
const assert = require('node:assert/strict');
const { trouverCorrespondances } = require('./pegaseMapper');

const salarie = (champs) => ({ id: 1, nom: 'MARTIN', prenom: 'Julie', dateNaissance: '1990-05-12', numeroSS: undefined, ...champs });

test('aucune correspondance : liste vide', () => {
  const salaries = [salarie({ id: 1, nom: 'DURAND', prenom: 'Paul' }), salarie({ id: 2, nom: 'MARTIN', prenom: 'Luc' })];
  assert.deepEqual(trouverCorrespondances(salaries, { nom: 'Martin', prenom: 'Julie', dateNaissance: '1990-05-12' }), []);
});

test('fiche au format « # POSTE PRÉNOM NOM » : le nom de famille et le prénom sont cherchés dans le nom Pégase', () => {
  const salaries = [salarie({ id: 10, nom: '# CAFETIER JULIE MARTIN', prenom: 'Julie', dateNaissance: null }), salarie({ id: 11, nom: '# F/VDC PAUL DURAND', prenom: 'Paul' })];
  const resultat = trouverCorrespondances(salaries, { nom: 'MARTIN', prenom: 'Julie' });
  assert.equal(resultat.length, 1);
  assert.equal(resultat[0].id, '10');
  assert.equal(resultat[0].niveau, 'homonyme');
});

test('fiche « # POSTE PRÉNOM NOM » dont le champ prénom Pégase est vide : retrouvée par le nom seul', () => {
  const salaries = [salarie({ id: 12, nom: '# ÉQUIPIER JEAN-PIERRE LE GALL', prenom: '', dateNaissance: undefined })];
  assert.equal(trouverCorrespondances(salaries, { nom: 'Le Gall', prenom: 'Jean Pierre' }).length, 1);
});

test('insensible à la casse, aux accents, aux tirets et aux espaces', () => {
  const salaries = [salarie({ id: 3, nom: 'ÉLOÏSE-MARTIN', prenom: 'anne  marie', dateNaissance: '1990-05-12' })];
  const resultat = trouverCorrespondances(salaries, { nom: 'eloise martin', prenom: 'Anne-Marie', dateNaissance: '1990-05-12' });
  assert.equal(resultat.length, 1);
  assert.equal(resultat[0].niveau, 'identite');
});

test('dates de naissance connues et différentes : personnes différentes ; une seule connue : homonyme', () => {
  const salaries = [salarie({ id: 4, dateNaissance: '1985-01-01' }), salarie({ id: 5, dateNaissance: null })];
  const resultat = trouverCorrespondances(salaries, { nom: 'Martin', prenom: 'Julie', dateNaissance: '1990-05-12' });
  assert.deepEqual(resultat.map((c) => [c.id, c.niveau]), [['5', 'homonyme']]);
});

test('même NIR (13 premiers chiffres) : niveau certain, même si le nom diffère ; NIR différents : exclu', () => {
  const salaries = [
    salarie({ id: 6, nom: 'AUTRE', prenom: 'Nom', numeroSS: '2900575123456-78' }),
    salarie({ id: 7, numeroSS: '1850175123456-11' }),
  ];
  const resultat = trouverCorrespondances(salaries, { nir: '290057512345678', nom: 'Martin', prenom: 'Julie', dateNaissance: '1990-05-12' });
  assert.deepEqual(resultat.map((c) => [c.id, c.niveau]), [['6', 'certain']]);
});

test('plusieurs correspondances triées du plus sûr au moins sûr ; jamais de NIR dans le résultat', () => {
  const salaries = [
    salarie({ id: 20, dateNaissance: null }),
    salarie({ id: 21, numeroSS: '2900575123456-78' }),
    salarie({ id: 22, dateNaissance: '1990-05-12', libelleAgence: 'ACCECIT TERTIAIRE' }),
  ];
  const resultat = trouverCorrespondances(salaries, { nir: '290057512345678', nom: 'Martin', prenom: 'Julie', dateNaissance: '1990-05-12' });
  assert.deepEqual(resultat.map((c) => c.niveau), ['certain', 'identite', 'homonyme']);
  assert.equal(resultat[1].agence, 'ACCECIT TERTIAIRE');
  assert.ok(!JSON.stringify(resultat).includes('2900575'));
});
