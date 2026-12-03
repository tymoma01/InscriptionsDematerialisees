// Accès à consentements_vivier : historique en ajout seul (un trigger refuse tout UPDATE), le dernier
// enregistrement d'un candidat fait foi. horodatage n'est jamais fourni ici : la base le fixe à l'insertion.

// Sous-requête LATERAL du dernier choix d'un candidat, réutilisée par les listes (une ligne au plus par dossier).
const JOINTURE_DERNIER_CHOIX = `LEFT JOIN LATERAL (
     SELECT cv.accepte, cv.horodatage, cv.version_notice, cv.source
     FROM consentements_vivier cv
     WHERE cv.candidat_id = dossiers.candidat_id
     ORDER BY cv.horodatage DESC, cv.id DESC
     LIMIT 1
   ) AS vivier ON true`;

function enregistrerChoix(bd, { candidatId, accepte, versionNotice, source, utilisateurId = null }) {
  return bd('consentements_vivier').insert({
    candidat_id: candidatId,
    accepte,
    version_notice: versionNotice,
    source,
    utilisateur_id: utilisateurId,
  });
}

function trouverDernierChoix(bd, candidatId) {
  return bd('consentements_vivier')
    .leftJoin('utilisateurs', 'utilisateurs.id', 'consentements_vivier.utilisateur_id')
    .where('consentements_vivier.candidat_id', candidatId)
    .select(
      'consentements_vivier.accepte',
      'consentements_vivier.horodatage',
      'consentements_vivier.version_notice as versionNotice',
      'consentements_vivier.source',
      'utilisateurs.prenom as auteurPrenom',
      'utilisateurs.nom as auteurNom',
    )
    .orderBy([
      { column: 'consentements_vivier.horodatage', order: 'desc' },
      { column: 'consentements_vivier.id', order: 'desc' },
    ])
    .first();
}

module.exports = { JOINTURE_DERNIER_CHOIX, enregistrerChoix, trouverDernierChoix };
