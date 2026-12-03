const test = require('node:test');
const assert = require('node:assert/strict');

const { cleHomonyme, nomAvecRangHomonyme, calculerRangHomonyme } = require('./homonymes');

test('homonymes : accents, casse, tirets et espaces ignorés', () => {
  assert.equal(cleHomonyme('Lefèvre', 'Jean-Pierre'), cleHomonyme('LEFEVRE', 'JEAN PIERRE'));
  assert.notEqual(cleHomonyme('DUPONT', 'JEAN'), cleHomonyme('DUPONT', 'JEANNE'));
});

test('nom affiché : un tiret par rang, rien au rang 0', () => {
  assert.equal(nomAvecRangHomonyme('DUPONT', 0), 'DUPONT');
  assert.equal(nomAvecRangHomonyme('DUPONT', 2), 'DUPONT--');
});

function trxAvec(dossiersDuMois) {
  const requete = {
    join: () => requete,
    where: () => requete,
    whereNot: () => requete,
    whereRaw: () => requete,
    select: async () => dossiersDuMois,
  };
  return () => requete;
}

test('rang : 0 sans homonyme ce mois-ci, sinon le plus grand rang existant + 1', async () => {
  const parametres = { entiteId: 1, candidatId: 5, nom: 'Dupont', prenom: 'Jean' };
  assert.equal(await calculerRangHomonyme(trxAvec([{ nom: 'MARTIN', prenom: 'JEAN', rang_homonyme: 0 }]), parametres), 0);
  assert.equal(await calculerRangHomonyme(trxAvec([{ nom: 'DUPONT', prenom: 'JEAN', rang_homonyme: 0 }]), parametres), 1);
  // Le rang 1 a été purgé : le suivant prend 3, jamais un rang déjà donné.
  assert.equal(
    await calculerRangHomonyme(
      trxAvec([
        { nom: 'DUPONT', prenom: 'JEAN', rang_homonyme: 0 },
        { nom: 'DUPONT', prenom: 'JEAN', rang_homonyme: 2 },
      ]),
      parametres,
    ),
    3,
  );
});
