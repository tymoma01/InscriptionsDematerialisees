// Lance la purge RGPD à la main (même logique que le job quotidien, voir src/core/purge/purgeService.js).
// Simulation par défaut : affiche les candidats éligibles (identifiant, règle, dernier contact) sans rien supprimer.
//
// Usage : node scripts/executerPurgeRgpd.js            (simulation)
//         node scripts/executerPurgeRgpd.js --reel     (suppression définitive)

const { obtenirKnex } = require('../src/db/knex');
const { executerPourToutesLesEntitesActives } = require('../src/jobs/purgeRgpdJob');

async function main() {
  const reel = process.argv.includes('--reel');
  try {
    const resultats = await executerPourToutesLesEntitesActives({ reel });
    for (const resultat of resultats) {
      console.log(`--- ${resultat.entite} : ${resultat.eligibles} candidat(s) éligible(s) ---`);
      for (const candidat of resultat.candidats) {
        const dernierContact = new Date(candidat.dernierContact).toISOString().slice(0, 10);
        const dossiers = candidat.dossierIds.join(', ') || 'aucun';
        console.log(`  candidat #${candidat.candidatId}  dossier(s) ${dossiers}  ${candidat.regle}  dernier contact ${dernierContact}`);
      }
    }
    if (!reel) {
      console.log('Simulation : rien n’a été supprimé. Relancer avec --reel pour purger.');
    }
  } finally {
    await (await obtenirKnex()).destroy();
  }
}

main().catch((erreur) => {
  console.error('Échec de la purge ✘');
  console.error(erreur.message);
  process.exitCode = 1;
});
