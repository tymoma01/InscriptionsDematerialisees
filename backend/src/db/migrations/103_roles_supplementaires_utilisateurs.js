// Rôles supplémentaires d'un compte : en plus de son rôle principal (utilisateurs.role_id, qui reste
// son écran d'accueil), un utilisateur peut porter d'autres rôles dont il cumule les droits (voir
// core/auth/permissions.js). Ex. un Planning Hôtellerie qui a aussi le rôle RH. Jamais pour l'Admin, qui a
// déjà tous les droits (voir utilisateurService.resoudreRolesSupplementaires).
exports.up = (knex) =>
  knex.schema.createTable('utilisateur_roles_supplementaires', (table) => {
    table.integer('utilisateur_id').notNullable().references('id').inTable('utilisateurs').onDelete('CASCADE');
    table.integer('role_id').notNullable().references('id').inTable('roles');
    table.timestamp('date_creation', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.primary(['utilisateur_id', 'role_id']);
  });

exports.down = (knex) => knex.schema.dropTable('utilisateur_roles_supplementaires');
