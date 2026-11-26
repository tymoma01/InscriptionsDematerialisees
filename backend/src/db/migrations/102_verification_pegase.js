// Vérification dans Pégase avant la création d'un salarié (voir integrations/pegase/pegaseVerificationService.js).
//
// `pegase_verifications` : une ligne par vérification (historique conservé, la dernière fait foi).
// `demande_dpae_id` est vide tant que la demande n'est pas enregistrée (vérification faite depuis le
// formulaire de création) : elle est rattachée à la demande à son enregistrement. Aucune donnée
// personnelle n'y est stockée : identifiants Pégase, base, niveau de correspondance (jamais de NIR).
// `choix` : décision prise à la suite de la vérification (« C'est cette personne » depuis le formulaire,
// « Utiliser cette fiche », « Créer quand même » ou validation sans vérification à la validation).
//
// `pegase_salaries.creation_forcee` : la RH a confirmé de créer une nouvelle fiche malgré une fiche
// identique ; le contrôle de doublon est alors ignoré, y compris à la relance. Statut « a_creer » : choix
// « Créer quand même » enregistré avant la validation (la ligne n'existe pas encore avant le premier envoi).
exports.up = async (knex) => {
  await knex.schema.createTable('pegase_verifications', (table) => {
    table.increments('id').primary();
    table.integer('demande_dpae_id').nullable().references('id').inTable('demandes_dpae');
    table.integer('utilisateur_id').notNullable().references('id').inTable('utilisateurs');
    table.string('contexte').notNullable();
    table.string('base');
    table.string('resultat').notNullable();
    table.jsonb('correspondances').notNullable().defaultTo('[]');
    table.text('message');
    table.string('choix');
    table.string('pegase_personnel_id_choisi');
    table.timestamp('date_verification', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(['demande_dpae_id', 'id'], 'idx_pegase_verifications_demande');
  });
  await knex.raw("ALTER TABLE pegase_verifications ADD CONSTRAINT pegase_verifications_contexte_check CHECK (contexte IN ('formulaire', 'validation'))");
  await knex.raw("ALTER TABLE pegase_verifications ADD CONSTRAINT pegase_verifications_resultat_check CHECK (resultat IN ('aucun', 'trouve', 'indisponible'))");

  await knex.schema.alterTable('pegase_salaries', (table) => {
    table.boolean('creation_forcee').notNullable().defaultTo(false);
  });
  await knex.raw('ALTER TABLE pegase_salaries DROP CONSTRAINT pegase_salaries_statut_check');
  await knex.raw("ALTER TABLE pegase_salaries ADD CONSTRAINT pegase_salaries_statut_check CHECK (statut IN ('cree', 'doublon', 'retrouve', 'erreur', 'a_creer'))");
};

exports.down = async (knex) => {
  await knex('pegase_salaries').where({ statut: 'a_creer' }).del();
  await knex.raw('ALTER TABLE pegase_salaries DROP CONSTRAINT pegase_salaries_statut_check');
  await knex.raw("ALTER TABLE pegase_salaries ADD CONSTRAINT pegase_salaries_statut_check CHECK (statut IN ('cree', 'doublon', 'retrouve', 'erreur'))");
  await knex.schema.alterTable('pegase_salaries', (table) => {
    table.dropColumn('creation_forcee');
  });
  await knex.schema.dropTableIfExists('pegase_verifications');
};
