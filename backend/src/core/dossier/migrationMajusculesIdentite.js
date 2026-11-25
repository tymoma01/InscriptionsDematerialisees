const { normaliserTexteIdentite, CLES_COORDONNEES_EN_MAJUSCULES } = require('./normalisationIdentite');

// Logique de la migration 101 (placée ici : knex charge tout fichier de src/db/migrations comme une
// migration, voir migrations.integrite.test.js). Les données existantes sont converties par la MÊME
// fonction JavaScript que l'application, jamais par UPPER de PostgreSQL (dépend de la locale de la base).
const COLONNES = Object.freeze([
  { table: 'candidats', colonne: 'nom' },
  { table: 'candidats', colonne: 'prenom' },
  { table: 'candidats', colonne: 'nom_naissance' },
  { table: 'demandes_dpae', colonne: 'salarie_nom' },
  { table: 'demandes_dpae', colonne: 'salarie_prenom' },
  { table: 'demandes_dpae', colonne: 'salarie_remplace_nom' },
]);

// Un DDL n'accepte aucun paramètre lié : les clés JSONB sont écrites dans le SQL. Elles viennent d'une liste
// constante ; ce contrôle protège seulement contre une future modification imprudente de cette liste.
function cleSql(cle) {
  if (!/^[a-z_]+$/.test(cle)) throw new Error(`Clé JSONB inattendue : ${cle}`);
  return `'${cle}'`;
}

const nomContrainte = (table, colonne) => `ck_${table}_${colonne}_majuscules`;
const nomContrainteCoordonnees = (cle) => `ck_donnees_formulaire_coordonnees_${cle}_majuscules`;

// Lignes dont la valeur change : [{ id, avant, apres }]. Une valeur absente ou non textuelle est ignorée.
function calculerCorrections(lignes, lireValeur = (ligne) => ligne.valeur) {
  const corrections = [];
  for (const ligne of lignes) {
    const avant = lireValeur(ligne);
    if (typeof avant !== 'string') continue;
    const apres = normaliserTexteIdentite(avant);
    if (apres !== avant) corrections.push({ id: ligne.id, avant, apres });
  }
  return corrections;
}

async function convertirColonnes(knex, journal) {
  for (const { table, colonne } of COLONNES) {
    const lignes = await knex(table).whereNotNull(colonne).select('id', { valeur: colonne });
    const corrections = calculerCorrections(lignes);
    for (const { id, apres } of corrections) {
      await knex(table).where({ id }).update({ [colonne]: apres });
    }
    journal(`  ${table}.${colonne} : ${corrections.length} ligne(s) modifiée(s)`);
  }
}

async function convertirCoordonnees(knex, journal) {
  const lignes = await knex('dossier_donnees_formulaire').where({ bloc_code: 'coordonnees' }).select('id', 'donnees');
  for (const cle of CLES_COORDONNEES_EN_MAJUSCULES) {
    const corrections = calculerCorrections(lignes, (ligne) => ligne.donnees?.[cle]);
    for (const { id, apres } of corrections) {
      const ligne = lignes.find((l) => l.id === id);
      ligne.donnees = { ...ligne.donnees, [cle]: apres };
      await knex('dossier_donnees_formulaire').where({ id }).update({ donnees: JSON.stringify(ligne.donnees) });
    }
    journal(`  dossier_donnees_formulaire.donnees->'${cle}' (coordonnees) : ${corrections.length} ligne(s) modifiée(s)`);
  }
}

// Les valeurs produites par JS doivent satisfaire « valeur = UPPER(valeur) » dans la base, quelle que soit
// sa locale : sinon l'ajout de la contrainte échouerait, ou pire, la contrainte bloquerait une saisie
// normale. On le vérifie avant d'ajouter les contraintes ; la migration (transactionnelle) est annulée.
async function verifierCompatibiliteContraintes(knex) {
  const incompatibles = [];
  for (const { table, colonne } of COLONNES) {
    const { rows } = await knex.raw(`SELECT count(*)::int AS n FROM ?? WHERE ?? IS NOT NULL AND ?? <> UPPER(??)`, [table, colonne, colonne, colonne]);
    if (rows[0].n > 0) incompatibles.push(`${table}.${colonne} (${rows[0].n})`);
  }
  for (const cle of CLES_COORDONNEES_EN_MAJUSCULES) {
    const { rows } = await knex.raw(
      `SELECT count(*)::int AS n FROM dossier_donnees_formulaire WHERE bloc_code = 'coordonnees' AND donnees->>${cleSql(cle)} IS NOT NULL AND donnees->>${cleSql(cle)} <> UPPER(donnees->>${cleSql(cle)})`,
    );
    if (rows[0].n > 0) incompatibles.push(`coordonnees.${cle} (${rows[0].n})`);
  }
  if (incompatibles.length > 0) {
    throw new Error(`Valeurs en majuscules JavaScript différentes de UPPER() de la base (locale) : ${incompatibles.join(', ')}.`);
  }
}

async function ajouterContraintes(knex) {
  for (const { table, colonne } of COLONNES) {
    await knex.raw(`ALTER TABLE ?? ADD CONSTRAINT ?? CHECK (?? = UPPER(??))`, [table, nomContrainte(table, colonne), colonne, colonne]);
  }
  for (const cle of CLES_COORDONNEES_EN_MAJUSCULES) {
    await knex.raw(
      `ALTER TABLE dossier_donnees_formulaire ADD CONSTRAINT ?? CHECK (bloc_code <> 'coordonnees' OR (donnees->>${cleSql(cle)}) = UPPER(donnees->>${cleSql(cle)}))`,
      [nomContrainteCoordonnees(cle)],
    );
  }
}

async function retirerContraintes(knex) {
  for (const { table, colonne } of COLONNES) {
    await knex.raw('ALTER TABLE ?? DROP CONSTRAINT IF EXISTS ??', [table, nomContrainte(table, colonne)]);
  }
  for (const cle of CLES_COORDONNEES_EN_MAJUSCULES) {
    await knex.raw('ALTER TABLE dossier_donnees_formulaire DROP CONSTRAINT IF EXISTS ??', [nomContrainteCoordonnees(cle)]);
  }
}

async function appliquer(knex, journal = console.log) {
  journal('Migration 101 — mise en majuscules des données existantes :');
  await convertirColonnes(knex, journal);
  await convertirCoordonnees(knex, journal);
  await verifierCompatibiliteContraintes(knex);
  await ajouterContraintes(knex);
}

module.exports = { COLONNES, calculerCorrections, appliquer, retirerContraintes, nomContrainte, nomContrainteCoordonnees };
