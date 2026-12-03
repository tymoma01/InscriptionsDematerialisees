// Choix du candidat sur la case facultative « conservation du profil pendant six mois » (vivier). Historique en
// ajout seul : le dernier enregistrement d'un candidat fait foi, aucun n'est jamais modifié (trigger ci-dessous).
// La suppression reste possible : la purge des dossiers et le droit à l'effacement doivent pouvoir retirer les
// lignes d'un candidat, d'où aussi le ON DELETE CASCADE.
//
// Aucune reprise de l'ancien bloc « consentement_rgpd » (« J'autorise / Je n'autorise pas ») : son texte ne visait
// pas la conservation du profil, il ne vaut donc pas accord pour le vivier. Ses données restent en place dans
// dossier_donnees_formulaire, en lecture seule, et ne sont plus écrites.
//
// Les sources sont recopiées volontairement : une migration reste figée, elle ne dépend pas du code courant.
const SOURCES = ['formulaire_inscription', 'back_office', 'retrait_candidat'];
const liste = (valeurs) => valeurs.map((valeur) => `'${valeur}'`).join(', ');

exports.up = async (knex) => {
  await knex.schema.createTable('consentements_vivier', (table) => {
    table.increments('id').primary();
    table.integer('candidat_id').notNullable().references('id').inTable('candidats').onDelete('CASCADE');
    table.boolean('accepte').notNullable();
    // Version de la notice affichée au moment du choix (ex. 2026-12-v1) : prouve quel texte le candidat a vu.
    table.string('version_notice').notNullable();
    // Horodatage de preuve : celui du serveur à l'insertion, jamais une valeur envoyée par le client.
    table.timestamp('horodatage', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    table.string('source').notNullable();
    // Collaborateur qui a saisi le choix (retrait demandé par téléphone, par exemple) ; vide pour le candidat lui-même.
    table.integer('utilisateur_id').nullable().references('id').inTable('utilisateurs');
    table.index(['candidat_id', 'horodatage']);
  });
  await knex.raw(`ALTER TABLE consentements_vivier ADD CONSTRAINT consentements_vivier_source_check CHECK (source IN (${liste(SOURCES)}))`);

  await knex.raw(`
    CREATE OR REPLACE FUNCTION refuser_modification_consentements_vivier()
    RETURNS TRIGGER AS $$
    BEGIN
      RAISE EXCEPTION 'consentements_vivier est un historique : ajouter une ligne plutôt que modifier la précédente';
    END;
    $$ LANGUAGE plpgsql;
  `);
  await knex.raw(`
    CREATE TRIGGER trg_consentements_vivier_sans_update
    BEFORE UPDATE ON consentements_vivier
    FOR EACH ROW EXECUTE FUNCTION refuser_modification_consentements_vivier();
  `);

  // Le bloc n'est plus un consentement : il affiche la notice d'information et la case vivier.
  await knex('blocs_disponibles').where({ code: 'consentement_rgpd' }).update({ libelle: 'Protection des données' });
};

exports.down = async (knex) => {
  await knex('blocs_disponibles').where({ code: 'consentement_rgpd' }).update({ libelle: 'Consentement RGPD' });
  await knex.raw('DROP TRIGGER IF EXISTS trg_consentements_vivier_sans_update ON consentements_vivier');
  await knex.raw('DROP FUNCTION IF EXISTS refuser_modification_consentements_vivier()');
  await knex.schema.dropTableIfExists('consentements_vivier');
};
