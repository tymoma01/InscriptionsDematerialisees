// Événements Outlook (rendez-vous de test dans l'agenda des formateurs) d'un candidat supprimé par la purge RGPD.
// Ils sont retirés de l'agenda un an après le rendez-vous, alors que le candidat peut être supprimé dès un mois :
// la purge les met ici en attente. Aucune donnée personnelle : la boîte, l'identifiant Outlook et la date.
exports.up = (knex) =>
  knex.schema.createTable('evenements_outlook_a_supprimer', (table) => {
    table.increments('id').primary();
    table.string('calendrier').notNullable();
    table.string('outlook_event_id').notNullable();
    table.timestamp('date_rendezvous', { useTz: true }).notNullable();
    table.index(['date_rendezvous']);
  });

exports.down = (knex) => knex.schema.dropTableIfExists('evenements_outlook_a_supprimer');
