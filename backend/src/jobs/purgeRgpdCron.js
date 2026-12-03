const cron = require('node-cron');
const { executerPourToutesLesEntitesActives } = require('./purgeRgpdJob');

// Une fois par jour à 8h30 (heure de Paris) : dans la plage où l'application tourne (voir config/env.js,
// ACTIVER_CRONS_INTERNES).
function demarrerCronPurgeRgpd() {
  cron.schedule(
    '30 8 * * *',
    () => {
      executerPourToutesLesEntitesActives().catch((erreur) => {
        console.error('Purge RGPD (cron) : échec inattendu ✘', erreur);
      });
    },
    { timezone: 'Europe/Paris' },
  );
  console.log('Cron "Purge RGPD" démarré (tous les jours à 8h30 heure de Paris).');
}

module.exports = { demarrerCronPurgeRgpd };
