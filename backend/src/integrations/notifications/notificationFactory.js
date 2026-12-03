const graphMailProvider = require('./graphMailProvider');

/**
 * Renvoie l'implémentation NotificationProvider des notifications candidats : Microsoft Graph,
 * seul canal d'envoi ('email', voir docs/architecture-technique.md §3.3). Même principe que
 * storageFactory.js pour le stockage documentaire : aucun module de `core/` n'importe
 * `graphMailProvider` directement, toujours cette factory (voir docs/architecture-technique.md
 * §3.4 : "un grep de graphMailProvider dans core/ doit renvoyer zéro résultat").
 */
function notificationFactory() {
  return graphMailProvider;
}

module.exports = notificationFactory;
