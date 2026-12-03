// Rang d'homonymie d'un dossier : 0 pour le premier candidat d'un nom et prénom donnés dans un mois (heure de Paris),
// 1, 2… pour les suivants. Il ajoute autant de « - » au nom dans le dossier OneDrive des pièces et dans le
// back-office : deux homonymes inscrits le même mois ne partagent plus le même dossier OneDrive, ce qui permet à la
// purge RGPD de supprimer le dossier d'un candidat sans toucher à celui de l'autre. Le rang est figé à la création,
// pour que le chemin des pièces ne change pas si un homonyme plus ancien est supprimé.
//
// Remplissage des dossiers existants : même comparaison que le code (core/dossier/homonymes.js), recopiée ici
// pour que la migration ne dépende pas du code courant.
function cleHomonyme(nom, prenom) {
  return `${nom ?? ''} ${prenom ?? ''}`
    .toUpperCase()
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replace(/[^A-Z0-9]/g, '');
}

exports.up = async (knex) => {
  await knex.schema.alterTable('dossiers', (table) => {
    table.integer('rang_homonyme').notNullable().defaultTo(0);
  });

  const { rows } = await knex.raw(`
    SELECT d.id, d.entite_id, d.candidat_id, c.nom, c.prenom,
           to_char(d.date_creation AT TIME ZONE 'Europe/Paris', 'YYYY-MM') AS mois
    FROM dossiers d JOIN candidats c ON c.id = d.candidat_id
    ORDER BY d.date_creation, d.id`);
  // Par groupe (entité, mois, nom et prénom) : rang de chaque candidat dans l'ordre d'inscription.
  const rangsParGroupe = new Map();
  for (const dossier of rows) {
    const groupe = `${dossier.entite_id}|${dossier.mois}|${cleHomonyme(dossier.nom, dossier.prenom)}`;
    const rangs = rangsParGroupe.get(groupe) ?? new Map();
    rangsParGroupe.set(groupe, rangs);
    if (!rangs.has(dossier.candidat_id)) rangs.set(dossier.candidat_id, rangs.size);
    const rang = rangs.get(dossier.candidat_id);
    if (rang > 0) await knex('dossiers').where({ id: dossier.id }).update({ rang_homonyme: rang });
  }
};

exports.down = (knex) =>
  knex.schema.alterTable('dossiers', (table) => {
    table.dropColumn('rang_homonyme');
  });
