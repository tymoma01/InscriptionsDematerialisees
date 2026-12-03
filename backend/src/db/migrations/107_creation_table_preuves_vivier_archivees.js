// Preuve des choix vivier d'un candidat supprimé par la purge RGPD. La notice promet de conserver cette preuve deux
// ans après le choix, plus longtemps que le dossier lui-même (un mois ou six mois) : elle ne peut donc pas partir avec le candidat
// (consentements_vivier est en ON DELETE CASCADE). Seule l'identité minimale nécessaire à la preuve est recopiée
// (nom, prénom, date de naissance), sans lien vers des tables purgées. La purge supprime ces lignes deux ans après
// l'horodatage du choix.
exports.up = async (knex) => {
  await knex.schema.createTable('preuves_vivier_archivees', (table) => {
    table.increments('id').primary();
    table.integer('entite_id').notNullable().references('id').inTable('entites');
    table.string('nom').notNullable();
    table.string('prenom').notNullable();
    table.date('date_naissance').nullable();
    table.boolean('accepte').notNullable();
    table.string('version_notice').notNullable();
    table.timestamp('horodatage', { useTz: true }).notNullable();
    table.string('source').notNullable();
    table.timestamp('date_purge_candidat', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.index(['horodatage']);
  });
};

exports.down = (knex) => knex.schema.dropTableIfExists('preuves_vivier_archivees');
