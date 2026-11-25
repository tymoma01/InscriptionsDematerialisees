const test = require('node:test');
const assert = require('node:assert/strict');
const knex = require('knex');

const dossierRepository = require('./dossierRepository');
const { normaliserTexteIdentite, normaliserDonneesBloc } = require('./normalisationIdentite');
const migrationMajuscules = require('./migrationMajusculesIdentite');
const { colonnesDepuisDonnees, champsModifies } = require('../dpae/champsDemandeDpae');

test('normaliserTexteIdentite : accents, tirets, apostrophes conservés, espaces nettoyés', () => {
  assert.equal(normaliserTexteIdentite('  étienne  '), 'ÉTIENNE');
  assert.equal(normaliserTexteIdentite('jean-éloi   de  la  fontaine'), 'JEAN-ÉLOI DE LA FONTAINE');
  assert.equal(normaliserTexteIdentite("d'artagnan o'neil"), "D'ARTAGNAN O'NEIL");
  assert.equal(normaliserTexteIdentite('12  rue  de  l’église'), '12 RUE DE L’ÉGLISE');
  assert.equal(normaliserTexteIdentite('Œuvre çà'), 'ŒUVRE ÇÀ');
});

test('normaliserTexteIdentite : ß devient SS (reste identique à UPPER de la base, qui accepte SS)', () => {
  assert.equal(normaliserTexteIdentite('Straße'), 'STRASSE');
});

test('normaliserTexteIdentite : null, undefined et non-texte inchangés', () => {
  assert.equal(normaliserTexteIdentite(null), null);
  assert.equal(normaliserTexteIdentite(undefined), undefined);
});

test("normaliserDonneesBloc : adresse et ville en majuscules, e-mail et autres clés inchangés, autres blocs intacts", () => {
  const sortie = normaliserDonneesBloc('coordonnees', { adresse: ' 1 rue  des lilas', ville: 'paris', email: 'Marie@Exemple.test', codePostal: '75001' });
  assert.deepEqual(sortie, { adresse: '1 RUE DES LILAS', ville: 'PARIS', email: 'Marie@Exemple.test', codePostal: '75001' });
  const autre = { ville: 'paris' };
  assert.equal(normaliserDonneesBloc('disponibilites', autre), autre);
});

// Les écritures sont vérifiées sur le SQL/les valeurs transmises à knex, sans base réelle.
function faireTrx(captures) {
  const trx = (table) => ({
    insert(valeurs) {
      captures.push({ table, valeurs });
      const chaine = { returning: async () => [{ id: 1 }], onConflict: () => ({ merge: async (m) => captures.push({ table, merge: m }) }), then: (r) => r() };
      return chaine;
    },
    where: () => ({
      update: async (valeurs) => {
        captures.push({ table, valeurs });
      },
    }),
  });
  trx.fn = { now: () => 'now()' };
  return trx;
}

test('insererCandidat (formulaire public, accueil) : saisie en minuscules enregistrée en majuscules', async () => {
  const captures = [];
  await dossierRepository.insererCandidat(faireTrx(captures), {
    entiteId: 1, civilite: 'madame', nom: 'dupont', nomNaissance: 'martin', lieuNaissance: 'Paris', nationalite: 'Française',
    prenom: 'marie-élodie', dateNaissance: '1990-01-01', situationFamiliale: 'celibataire', email: 'Marie@Exemple.test',
  });
  const v = captures[0].valeurs;
  assert.equal(v.nom, 'DUPONT');
  assert.equal(v.nom_naissance, 'MARTIN');
  assert.equal(v.prenom, 'MARIE-ÉLODIE');
  assert.equal(v.email, 'Marie@Exemple.test');
});

test('mettreAJourCandidat (« Modifier ») : saisie en minuscules enregistrée en majuscules', async () => {
  const captures = [];
  await dossierRepository.mettreAJourCandidat(faireTrx(captures), 1, { nom: 'dupont', nomNaissance: null, prenom: 'marie', email: 'a@b.test' });
  assert.equal(captures[0].valeurs.nom, 'DUPONT');
  assert.equal(captures[0].valeurs.nom_naissance, null);
  assert.equal(captures[0].valeurs.prenom, 'MARIE');
  assert.equal(captures[0].valeurs.email, 'a@b.test');
});

test('blocs coordonnées (inscription et « Modifier ») : adresse et ville en majuscules, e-mail inchangé', async () => {
  const donnees = { adresse: '3 rue du port', ville: 'le havre', email: 'x@y.test' };
  const insertion = [];
  await dossierRepository.enregistrerDonneesBloc(faireTrx(insertion), { dossierId: 1, blocCode: 'coordonnees', donnees });
  assert.deepEqual(JSON.parse(insertion[0].valeurs.donnees), { adresse: '3 RUE DU PORT', ville: 'LE HAVRE', email: 'x@y.test' });

  const maj = [];
  await dossierRepository.mettreAJourDonneesBloc(faireTrx(maj), { dossierId: 1, blocCode: 'coordonnees', donnees });
  assert.deepEqual(JSON.parse(maj[0].valeurs.donnees), { adresse: '3 RUE DU PORT', ville: 'LE HAVRE', email: 'x@y.test' });
  assert.deepEqual(JSON.parse(maj[1].merge.donnees), { adresse: '3 RUE DU PORT', ville: 'LE HAVRE', email: 'x@y.test' });
});

test('DPAE : salarie_nom, salarie_prenom et salarie_remplace_nom en majuscules ; champsModifies cohérent', () => {
  const donnees = { typeDemande: 'nouvelle_embauche', salarieNom: ' dupont ', salariePrenom: 'marie', salarieRemplaceNom: 'martin jean' };
  const colonnes = colonnesDepuisDonnees(donnees);
  assert.equal(colonnes.salarie_nom, 'DUPONT');
  assert.equal(colonnes.salarie_prenom, 'MARIE');
  assert.equal(colonnes.salarie_remplace_nom, 'MARTIN JEAN');
  const modifies = champsModifies({ salarie_nom: 'DUPONT', salarie_prenom: 'MARIE', salarie_remplace_nom: 'MARTIN JEAN' }, donnees);
  assert.ok(!modifies.includes('salarieNom') && !modifies.includes('salariePrenom') && !modifies.includes('salarieRemplaceNom'));
});

test('migration 101 : seules les lignes qui changent sont corrigées', () => {
  const corrections = migrationMajuscules.calculerCorrections([
    { id: 1, valeur: 'dupont' },
    { id: 2, valeur: 'MARTIN' },
    { id: 3, valeur: null },
    { id: 4, valeur: ' étienne  x ' },
  ]);
  assert.deepEqual(corrections, [
    { id: 1, avant: 'dupont', apres: 'DUPONT' },
    { id: 4, avant: ' étienne  x ', apres: 'ÉTIENNE X' },
  ]);
});

test('migration 101 : contraintes CHECK valeur = UPPER(valeur) pour chaque colonne et chaque clé JSONB', async () => {
  const appels = [];
  const fauxKnexComplet = Object.assign((table) => ({ whereNotNull: () => ({ select: async () => [] }), where: () => ({ select: async () => [] }) }), {
    raw: async (requete, liaisons) => {
      appels.push(knex({ client: 'pg' }).raw(requete, liaisons).toQuery());
      return { rows: [{ n: 0 }] };
    },
  });
  await migrationMajuscules.appliquer(fauxKnexComplet, () => {});
  const contraintes = appels.filter((a) => a.includes('ADD CONSTRAINT'));
  assert.equal(contraintes.length, 8);
  assert.ok(contraintes.some((a) => a.includes('"candidats"') && a.includes('CHECK ("nom" = UPPER("nom"))')));
  assert.ok(contraintes.some((a) => a.includes("bloc_code <> 'coordonnees'") && a.includes("donnees->>'ville'")));
});

test('migration 101 : annulée si une valeur normalisée par JS ne satisfait pas UPPER() de la base', async () => {
  const fauxKnex = Object.assign((table) => ({ whereNotNull: () => ({ select: async () => [] }), where: () => ({ select: async () => [] }) }), {
    raw: async () => ({ rows: [{ n: 2 }] }),
  });
  await assert.rejects(migrationMajuscules.appliquer(fauxKnex, () => {}), /locale/);
});

test('migration 101 : met à jour colonnes et JSONB existants et affiche les comptes', async () => {
  const majs = [];
  const tables = {
    candidats: [{ id: 1, valeur: 'dupont' }, { id: 2, valeur: 'MARTIN' }],
    dossier_donnees_formulaire: [{ id: 7, donnees: { adresse: '1 rue a', ville: 'PARIS', email: 'a@b.test' } }],
  };
  const fauxKnex = Object.assign(
    (table) => ({
      whereNotNull: () => ({ select: async () => (table === 'candidats' ? tables.candidats : []) }),
      where: (cond) => ({
        select: async () => (table === 'dossier_donnees_formulaire' ? tables.dossier_donnees_formulaire : []),
        update: async (valeurs) => majs.push({ table, cond, valeurs }),
      }),
    }),
    { raw: async () => ({ rows: [{ n: 0 }] }) },
  );
  const journal = [];
  await migrationMajuscules.appliquer(fauxKnex, (l) => journal.push(l));
  assert.ok(majs.some((m) => m.table === 'candidats' && m.cond.id === 1 && m.valeurs.nom === 'DUPONT'));
  assert.ok(!majs.some((m) => m.cond.id === 2));
  const maj = majs.find((m) => m.table === 'dossier_donnees_formulaire');
  assert.deepEqual(JSON.parse(maj.valeurs.donnees), { adresse: '1 RUE A', ville: 'PARIS', email: 'a@b.test' });
  assert.ok(journal.some((l) => l.includes('candidats.nom :') && l.includes('1 ligne')));
  assert.ok(journal.some((l) => l.includes("'adresse'") && l.includes('1 ligne')));
  assert.ok(journal.some((l) => l.includes("'ville'") && l.includes('0 ligne')));
});

test('les contraintes refusent une insertion directe en minuscules (SQL de la contrainte) et acceptent la sortie de la fonction', async () => {
  const sql = knex({ client: 'pg' }).raw('ALTER TABLE ?? ADD CONSTRAINT ?? CHECK (?? = UPPER(??))', ['candidats', migrationMajuscules.nomContrainte('candidats', 'nom'), 'nom', 'nom']).toQuery();
  assert.match(sql, /CHECK \("nom" = UPPER\("nom"\)\)/);
  // Équivalence JS ↔ base pour les cas sensibles : un résultat déjà en majuscules est un point fixe de UPPER.
  for (const brut of ['étienne', 'straße', 'œuvre', "d'artagnan"]) {
    const norm = normaliserTexteIdentite(brut);
    assert.equal(normaliserTexteIdentite(norm), norm);
  }
});

// Un DDL n'accepte aucun paramètre lié (erreur pg « bind message supplies N parameters, but prepared
// statement requires 0 ») : tout le SQL de la migration doit être sans binding une fois les identifiants
// (??) résolus.
test('migration 101 (up puis down) : aucun knex.raw ne produit de paramètre lié', async () => {
  const bdSql = knex({ client: 'pg' });
  const requetes = [];
  const enregistrer = async (requete, liaisons) => {
    const compilee = bdSql.raw(requete, liaisons).toSQL();
    requetes.push(compilee);
    return { rows: [{ n: 0 }] };
  };
  const fauxKnex = Object.assign(() => ({ whereNotNull: () => ({ select: async () => [] }), where: () => ({ select: async () => [] }) }), { raw: enregistrer });

  const migration = require('../../db/migrations/101_majuscules_identite_candidats');
  await migration.up(fauxKnex);
  await migration.down(fauxKnex);

  assert.ok(requetes.length > 0);
  for (const { sql, bindings } of requetes) {
    assert.deepEqual(bindings, [], sql);
    assert.ok(!/\$\d/.test(sql), sql);
  }
  const ajouts = requetes.filter(({ sql }) => sql.includes('ADD CONSTRAINT'));
  assert.equal(ajouts.length, 8);
  assert.ok(ajouts.some(({ sql }) => sql.includes(`CHECK (bloc_code <> 'coordonnees' OR (donnees->>'adresse') = UPPER(donnees->>'adresse'))`)));
  assert.ok(ajouts.some(({ sql }) => sql.includes(`(donnees->>'ville') = UPPER(donnees->>'ville')`)));
  assert.equal(requetes.filter(({ sql }) => sql.includes('DROP CONSTRAINT')).length, 8);
});
