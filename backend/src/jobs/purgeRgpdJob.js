const { obtenirKnex } = require('../db/knex');
const { PURGE_RGPD_REELLE } = require('../config/env');
const purgeService = require('../core/purge/purgeService');
const { envoyerRapportPurge } = require('../core/purge/rapportPurge');

// Logique du job de purge RGPD (règles dans core/purge/purgeService.js), séparée de son déclenchement
// (purgeRgpdCron.js). Sans PURGE_RGPD_REELLE=true, il ne fait que compter les candidats éligibles. Dans les deux cas,
// un rapport est envoyé par email si un total n'est pas nul (core/purge/rapportPurge.js).
let executionEnCours = false;

async function executerPourToutesLesEntitesActives({ reel = PURGE_RGPD_REELLE } = {}) {
  if (executionEnCours) {
    console.log('Purge RGPD : exécution précédente encore en cours, ce déclenchement est ignoré.');
    return [];
  }
  executionEnCours = true;
  const resultats = [];
  const rapportEntites = [];
  let preuves = 0;
  let evenements = null;
  try {
    const bd = await obtenirKnex();
    const entites = await bd('entites').where({ actif: true });
    for (const entite of entites) {
      const rapportEntite = { code: entite.code };
      rapportEntites.push(rapportEntite);
      try {
        const abandonnees = await purgeService.invaliderCandidaturesAbandonnees(entite, { reel });
        rapportEntite.abandonnees = abandonnees;
        console.log(
          reel
            ? `Purge RGPD (${entite.code}) : ${abandonnees.invalides} candidature(s) sans activité depuis six mois passée(s) en Invalidé, ${abandonnees.echecs} échec(s).`
            : `Purge RGPD (${entite.code}, simulation) : ${abandonnees.eligibles} candidature(s) sans activité depuis six mois seraient passée(s) en Invalidé.`,
        );
      } catch (erreur) {
        console.error(`Purge RGPD (${entite.code}) : candidatures abandonnées, échec ✘`, erreur.message);
      }
      try {
        const refusees = await purgeService.refuserCandidaturesNonRetenues(entite, { reel });
        rapportEntite.refusees = refusees;
        console.log(
          reel
            ? `Purge RGPD (${entite.code}) : ${refusees.refuses} dossier(s) non retenu(s) passé(s) en Refus définitif, ${refusees.echecs} échec(s).`
            : `Purge RGPD (${entite.code}, simulation) : ${refusees.eligibles} dossier(s) non retenu(s) passeraient en Refus définitif.`,
        );
      } catch (erreur) {
        console.error(`Purge RGPD (${entite.code}) : passage en refus définitif, échec ✘`, erreur.message);
      }
      try {
        const resultat = await purgeService.purgerEntite(entite, { reel });
        rapportEntite.purge = resultat;
        resultats.push({ entite: entite.code, ...resultat });
        console.log(
          reel
            ? `Purge RGPD (${entite.code}) : ${resultat.purges} candidat(s) purgé(s), ${resultat.echecs} échec(s), sur ${resultat.eligibles} éligible(s).`
            : `Purge RGPD (${entite.code}, simulation) : ${resultat.eligibles} candidat(s) seraient purgé(s).`,
        );
      } catch (erreur) {
        console.error(`Purge RGPD (${entite.code}) : échec ✘`, erreur.message);
      }
    }
    try {
      preuves = await purgeService.purgerPreuvesVivierExpirees({ reel });
      if (reel) {
        console.log(`Purge RGPD : ${preuves} preuve(s) vivier archivée(s) de plus de deux ans supprimée(s).`);
      }
    } catch (erreur) {
      console.error('Purge RGPD : preuves vivier, échec ✘', erreur.message);
    }
    try {
      evenements = await purgeService.purgerEvenementsOutlook({ reel });
      console.log(
        reel
          ? `Purge RGPD : ${evenements.supprimes} événement(s) Outlook de plus d'un an retiré(s), ${evenements.echecs} échec(s).`
          : `Purge RGPD (simulation) : ${evenements.eligibles} événement(s) Outlook de plus d'un an seraient retiré(s).`,
      );
    } catch (erreur) {
      console.error('Purge RGPD : événements Outlook, échec ✘', erreur.message);
    }
    await envoyerRapportPurge({ reel, entites: rapportEntites, evenements, preuves });
  } finally {
    executionEnCours = false;
  }
  return resultats;
}

module.exports = { executerPourToutesLesEntitesActives };
