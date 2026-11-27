// Matricule du salarié dans Pégase (champ « code » des web services) : c'est le numéro que la RH voit
// et recherche dans Pégase, contrairement à l'id technique (pegase_personnel_id) qui sert aux appels.
exports.up = (knex) =>
  knex.schema.alterTable('pegase_salaries', (table) => {
    table.string('pegase_matricule');
  });

exports.down = (knex) =>
  knex.schema.alterTable('pegase_salaries', (table) => {
    table.dropColumn('pegase_matricule');
  });
