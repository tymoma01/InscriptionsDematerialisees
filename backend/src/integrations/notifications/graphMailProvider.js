const NotificationProvider = require('./NotificationProvider');
// Réutilise l'authentification Graph déjà en place pour SharePoint/OneDrive (même app
// registration, mêmes secrets Key Vault graph-client-id/graph-client-secret/graph-tenant-id) —
// dupliquer la récupération des secrets/le ClientSecretCredential ici referait exactement ce que
// graphClient.js fait déjà. Nécessite d'ajouter la permission d'application "Mail.Send" (consentement
// admin) à cette app registration, en plus de "Files.ReadWrite.All" déjà accordée pour le stockage.
// Non déstructuré exprès, même raison que azureOneDriveConnector.js : les tests mockent
// `graphClient.obtenirClientGraph` via `t.mock.method`, qui ne fonctionne que si l'appel passe par
// la propriété du module (une déstructuration figerait la référence dès le require).
const graphClient = require('../stockage/graphClient');
const { traduireErreurGraph } = require('../stockage/erreursGraph');

// Boîte mail ACCECIT dédiée aux notifications candidats (voir docs/architecture-technique.md §3.3).
// En dur pour ACCECIT, comme NOM_BIBLIOTHEQUE dans azureOneDriveConnector.js : si une future entité
// utilise elle aussi Microsoft Graph pour ses emails avec une autre boîte d'expédition, en faire une
// valeur de configuration par entité plutôt que d'ajouter un branchement ici (voir Modularité, CLAUDE.md).
const BOITE_EXPEDITRICE = 'inscriptions@accecit.com';

// Permission Graph à vérifier en cas de 403 (voir erreursGraph.js) — distincte de
// "Files.ReadWrite.All" utilisée par le connecteur de stockage sur cette même app registration.
const PERMISSION_GRAPH_MAIL = 'Mail.Send';

function construirePieceJointeGraph(piece) {
  return {
    '@odata.type': '#microsoft.graph.fileAttachment',
    name: piece.nom,
    contentType: piece.typeMime,
    contentBytes: piece.contenu.toString('base64'),
  };
}

// Implémente NotificationProvider pour le seul canal existant, 'email' : la vérification ci-dessous
// refuse tout autre canal plutôt que d'envoyer un email à un destinataire qui n'en serait pas un.
class GraphMailProvider extends NotificationProvider {
  async envoyer(destinataire, canal, message, options = {}) {
    if (canal !== 'email') {
      throw new Error(`GraphMailProvider ne gère que le canal 'email' (reçu : "${canal}").`);
    }

    const client = await graphClient.obtenirClientGraph();

    const messageGraph = {
      subject: options.sujet ?? '',
      // 'Text' par défaut (comportement historique — relanceService.js/rappelService.js envoient
      // du texte brut avec des \n littéraux, jamais interprétés en HTML) ; 'HTML' seulement si
      // l'appelant le demande explicitement via options.html (voir invitationTestService.js/
      // notificationChangementLieuService.js : un \n littéral est ignoré par un client mail en
      // HTML, d'où le besoin de <br>/<p> explicites dans `message` dans ce cas).
      body: { contentType: options.html ? 'HTML' : 'Text', content: message },
      toRecipients: [{ emailAddress: { address: destinataire } }],
    };

    if (options.piecesJointes?.length > 0) {
      messageGraph.attachments = options.piecesJointes.map(construirePieceJointeGraph);
    }

    try {
      await client.api(`/users/${BOITE_EXPEDITRICE}/sendMail`).post({
        message: messageGraph,
        saveToSentItems: true,
      });
    } catch (erreur) {
      throw traduireErreurGraph(erreur, `envoi d'email à "${destinataire}"`, { permission: PERMISSION_GRAPH_MAIL });
    }
  }
}

module.exports = new GraphMailProvider();
