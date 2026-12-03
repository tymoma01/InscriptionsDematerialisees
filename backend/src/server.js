const http = require('http');
const path = require('path');
const { creerApp } = require('./app');
const { signalerConfigurationsManquantes } = require('./core/configuration/verificationConfiguration');
const { obtenirKnex } = require('./db/knex');
const { PORT, ACTIVER_CRONS_INTERNES } = require('./config/env');
const { demarrerCronBasculeTestNonRealise } = require('./jobs/basculeTestNonRealiseCron');
const { demarrerCronSyncCalendrierManuel } = require('./jobs/syncCalendrierManuelCron');
const { demarrerCronRappel } = require('./jobs/rappelCron');
const { demarrerCronRattrapageAnnulationTest } = require('./jobs/rattrapageAnnulationTestCron');
const { demarrerCronPurgeRgpd } = require('./jobs/purgeRgpdCron');

// Filet de sécurité contre les rejets de promesse jamais rattrapés — sans lui, Node (depuis la
// v15, comportement par défaut) tue TOUT le process au premier rejet non observé. Constaté en
// audit (2026-08-27, calendrier hebdomadaire Outlook, dossier #88) : le SDK Azure
// (@azure/identity / @azure/keyvault-secrets, client HTTP @typespec/ts-http-runtime) peut, lors
// d'un ECONNREFUSED en tentant de joindre Key Vault ou l'endpoint de token Microsoft, rejeter une
// promesse INTERNE au SDK que notre code n'awaite jamais directement (donc qu'aucun try/catch
// applicatif ne peut intercepter) — reproduit en pointant artificiellement la résolution DNS de
// secretsforinscriptions.vault.azure.net vers une adresse sans service à l'écoute. Le symptôme
// observé était un crash silencieux du serveur (le calendrier de la modale de planification/
// replanification se retrouve bloqué, la trace Node brute de l'erreur apparaissant côté client
// via la requête restée sans réponse). Chaque appel réseau applicatif reste par ailleurs déjà
// couvert par son propre try/catch (voir graphCalendarService.js, keyVaultClient.js) : ce
// handler global est un dernier filet pour ce qui échappe à ces couches, jamais un remplacement.
process.on('unhandledRejection', (raison) => {
  console.error('Rejet de promesse non intercepté (voir commentaire process.on(\'unhandledRejection\') dans server.js) :');
  console.error(raison);
});

// creerApp() est asynchrone (attend la connection string Neon depuis Azure Key Vault pour
// monter le middleware de session, voir core/auth/session.js) — le serveur n'écoute qu'une fois
// l'app entièrement construite.
async function demarrer() {
  // Migrations Neon jouées AVANT de monter l'app (voir knexfile.js pour la config équivalente en
  // CLI) — incident du 2026-09-08 : une image déployée en prod dépendait d'une colonne
  // (utilisateurs.par_defaut, migration 059) jamais appliquée sur la base, faute de lien entre
  // déploiement de l'image et exécution des migrations (aucun pipeline CI/CD dans ce dépôt, tout
  // manuel). Le conteneur ne peut désormais plus servir de trafic avec un schéma en retard sur le
  // code : si migrate.latest() échoue, demarrer() rejette et le process quitte (voir le .catch en
  // bas de fichier) plutôt que de démarrer silencieusement contre un schéma obsolète.
  // Verrou (table knex_migrations_lock, géré par knex) : si un déploiement chevauche brièvement
  // l'ancienne révision encore active (les deux tentent la migration en même temps), le perdant
  // échoue sur le verrou déjà tenu — accepté, Container Apps relance le replica, qui retrouve alors
  // le schéma déjà à jour et redémarre normalement.
  const bd = await obtenirKnex();
  const [, migrationsExecutees] = await bd.migrate.latest({
    directory: path.join(__dirname, 'db/migrations'),
    tableName: 'knex_migrations',
  });
  if (migrationsExecutees.length > 0) {
    console.log(`Migrations DB appliquées au démarrage : ${migrationsExecutees.map((m) => path.basename(m)).join(', ')}`);
  } else {
    console.log('Migrations DB : schéma déjà à jour.');
  }

  try {
    await signalerConfigurationsManquantes(bd);
  } catch (erreur) {
    console.error('Vérification de la configuration des entités impossible :', erreur.message);
  }

  const app = await creerApp();
  const serveur = http.createServer(app);

  serveur.listen(PORT, () => {
    console.log(`Serveur démarré sur le port ${PORT}`);
  });

  // Crons in-process, activés en dev ET en prod (voir config/env.js#ACTIVER_CRONS_INTERNES pour le
  // détail du revirement du 2026-09-07 sur la décision du 2026-08-31 — motif coût, l'app tournant
  // déjà 8h-20h Paris via une règle de scale Azure qui couvre les 3 horaires métier ci-dessous).
  if (ACTIVER_CRONS_INTERNES) {
    // voir jobs/basculeTestNonRealiseCron.js pour la fréquence et le verrou anti-chevauchement.
    demarrerCronBasculeTestNonRealise();

    // voir jobs/syncCalendrierManuelCron.js pour la fréquence et le verrou anti-chevauchement.
    demarrerCronSyncCalendrierManuel();

    // voir jobs/rappelCron.js pour la fréquence (9h/13h30/17h) et le verrou anti-chevauchement.
    demarrerCronRappel();

    // voir jobs/rattrapageAnnulationTestCron.js pour la fréquence et le verrou anti-chevauchement.
    demarrerCronRattrapageAnnulationTest();

    // voir jobs/purgeRgpdCron.js (une fois par jour) et config/env.js#PURGE_RGPD_REELLE (simulation par défaut).
    demarrerCronPurgeRgpd();
  } else {
    console.log('Crons in-process désactivés (ACTIVER_CRONS_INTERNES=false).');
  }

  // Arrêt propre : on attend la fin des requêtes en cours, mais serveur.close() seul ne coupe
  // pas les connexions keep-alive déjà établies (ex: onglet front resté ouvert) - sans ça son
  // callback n'est jamais appelé et le process reste vivant indéfiniment après un SIGINT/SIGTERM,
  // silencieusement (observé en pratique : process orphelin de plusieurs jours après un Ctrl+C).
  // closeAllConnections() force leur fermeture immédiate ; le délai de secours force la sortie
  // si l'arrêt traîne quand même au-delà d'un temps raisonnable.
  function arreter(signal) {
    console.log(`Signal ${signal} reçu, arrêt du serveur...`);

    const delaiSecours = setTimeout(() => {
      console.warn('Arrêt propre trop long, sortie forcée.');
      process.exit(1);
    }, 5000);
    delaiSecours.unref();

    serveur.close(() => {
      clearTimeout(delaiSecours);
      console.log('Serveur arrêté proprement.');
      process.exit(0);
    });
    serveur.closeAllConnections();
  }

  process.on('SIGTERM', () => arreter('SIGTERM'));
  process.on('SIGINT', () => arreter('SIGINT'));
}

demarrer().catch((erreur) => {
  console.error('Échec du démarrage du serveur ✘');
  console.error(erreur);
  process.exit(1);
});
