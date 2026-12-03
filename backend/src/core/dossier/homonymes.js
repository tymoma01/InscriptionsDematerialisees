// Homonymes : deux candidats de même nom et prénom inscrits le même mois (heure de Paris). Le second reçoit le
// rang 1, le troisième 2, etc. (dossiers.rang_homonyme, migration 108) : autant de « - » ajoutés au nom dans le
// dossier OneDrive des pièces et dans le back-office, pour les distinguer. Le rang est figé à la création du dossier.

// Comparaison volontairement large (accents, espaces, tirets et ponctuation ignorés) : un faux positif ne fait
// qu'ajouter un tiret, un faux négatif ferait partager un dossier OneDrive à deux candidats.
function cleHomonyme(nom, prenom) {
  return `${nom ?? ''} ${prenom ?? ''}`
    .toUpperCase()
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .replace(/[^A-Z0-9]/g, '');
}

function nomAvecRangHomonyme(nom, rang) {
  return `${nom ?? ''}${'-'.repeat(rang ?? 0)}`;
}

// Rang du dossier qu'on s'apprête à créer : 0 sans homonyme dans le mois en cours, sinon le plus grand rang
// existant + 1 (et non le nombre d'homonymes, pour ne jamais réattribuer le rang d'un dossier supprimé depuis).
async function calculerRangHomonyme(trx, { entiteId, candidatId, nom, prenom }) {
  const dossiersDuMois = await trx('dossiers')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .where('dossiers.entite_id', entiteId)
    .whereNot('dossiers.candidat_id', candidatId)
    .whereRaw(
      "to_char(dossiers.date_creation AT TIME ZONE 'Europe/Paris', 'YYYY-MM') = to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYY-MM')",
    )
    .select('candidats.nom', 'candidats.prenom', 'dossiers.rang_homonyme');
  const cle = cleHomonyme(nom, prenom);
  const homonymes = dossiersDuMois.filter((dossier) => cleHomonyme(dossier.nom, dossier.prenom) === cle);
  return homonymes.length === 0 ? 0 : Math.max(...homonymes.map((dossier) => dossier.rang_homonyme)) + 1;
}

module.exports = { cleHomonyme, nomAvecRangHomonyme, calculerRangHomonyme };
