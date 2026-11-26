// Accès base des vérifications Pégase (table pegase_verifications) : uniquement des requêtes, aucune
// règle métier (voir pegaseVerificationService.js). Jamais de donnée personnelle ni de NIR dans cette table.

async function enregistrerVerification(bd, { demandeId = null, utilisateurId, contexte, base = null, resultat, correspondances = [], message = null }) {
  const [ligne] = await bd('pegase_verifications')
    .insert({
      demande_dpae_id: demandeId,
      utilisateur_id: utilisateurId,
      contexte,
      base,
      resultat,
      correspondances: JSON.stringify(correspondances),
      message,
    })
    .returning(['id', 'date_verification']);
  return ligne;
}

function trouverVerification(bd, verificationId) {
  return bd('pegase_verifications').where({ id: verificationId }).first();
}

// Dernière vérification d'une demande (la plus récente fait foi), du contexte donné si précisé.
function trouverDerniereVerification(bd, demandeId, contexte) {
  return bd('pegase_verifications')
    .where({ demande_dpae_id: demandeId })
    .modify((requete) => {
      if (contexte) requete.where({ contexte });
    })
    .orderBy('id', 'desc')
    .first();
}

function rattacherADemande(bd, verificationId, demandeId) {
  return bd('pegase_verifications').where({ id: verificationId }).update({ demande_dpae_id: demandeId });
}

function enregistrerChoix(bd, verificationId, { choix, pegasePersonnelId = null }) {
  return bd('pegase_verifications').where({ id: verificationId }).update({ choix, pegase_personnel_id_choisi: pegasePersonnelId });
}

module.exports = { enregistrerVerification, trouverVerification, trouverDerniereVerification, rattacherADemande, enregistrerChoix };
