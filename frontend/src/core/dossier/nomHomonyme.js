// Nom affiché d'un candidat homonyme d'un autre inscrit le même mois : un « - » par rang (dossiers.rang_homonyme,
// voir backend/src/core/dossier/homonymes.js), comme dans le nom de son dossier OneDrive.
export function nomAvecRangHomonyme(nom, rang) {
  return `${nom ?? ''}${'-'.repeat(rang ?? 0)}`;
}
