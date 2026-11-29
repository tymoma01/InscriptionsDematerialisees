// Nouveau statut « Traitée » des demandes DPAE (après « Validée ») : la contrainte CHECK est reprise avec
// tous les statuts, et deux colonnes portent la date et l'auteur du traitement effectif. Elles sont
// distinctes de date_traitement / traite_par_utilisateur_id, qui datent la décision (validation ou rejet) et
// alimentent les délais RH du tableau de bord. Les codes sont recopiés volontairement : une migration reste
// figée, elle ne dépend pas du code courant.
const NOM_CONTRAINTE = 'demandes_dpae_statut_check';
const STATUTS_ANCIENS = ['a_valider_planning', 'renvoyee_inspecteur', 'envoyee', 'en_attente', 'validee', 'rejetee', 'classee_sans_suite'];
const STATUTS = [...STATUTS_ANCIENS, 'traitee'];

const liste = (statuts) => statuts.map((statut) => `'${statut}'`).join(', ');

// Littéraux inlinés : PostgreSQL n'accepte pas de paramètres liés dans un ALTER TABLE.
exports.up = async (knex) => {
  await knex.schema.alterTable('demandes_dpae', (table) => {
    table.timestamp('date_traitee', { useTz: true }).nullable();
    table.integer('traitee_par_utilisateur_id').nullable().references('id').inTable('utilisateurs');
  });
  await knex.raw(`ALTER TABLE demandes_dpae DROP CONSTRAINT IF EXISTS ${NOM_CONTRAINTE}`);
  await knex.raw(`ALTER TABLE demandes_dpae ADD CONSTRAINT ${NOM_CONTRAINTE} CHECK (statut IN (${liste(STATUTS)}))`);
};

// Les demandes « Traitée » redeviennent « Validée » pour que l'ancienne contrainte reste satisfaite.
exports.down = async (knex) => {
  await knex.raw(`ALTER TABLE demandes_dpae DROP CONSTRAINT IF EXISTS ${NOM_CONTRAINTE}`);
  await knex('demandes_dpae').where({ statut: 'traitee' }).update({ statut: 'validee' });
  await knex.raw(`ALTER TABLE demandes_dpae ADD CONSTRAINT ${NOM_CONTRAINTE} CHECK (statut IN (${liste(STATUTS_ANCIENS)}))`);
  await knex.schema.alterTable('demandes_dpae', (table) => {
    table.dropColumn('traitee_par_utilisateur_id');
    table.dropColumn('date_traitee');
  });
};
