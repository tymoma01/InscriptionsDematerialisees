/**
 * Contrat commun à tout prestataire de notification (voir docs/architecture-technique.md §3.3).
 * Aucun module métier n'importe une implémentation concrète directement, même principe que
 * StorageConnector pour le stockage documentaire.
 */
class NotificationProvider {
  /**
   * @param {string} destinataire — adresse email
   * @param {'email'} canal
   * @param {string} message
   * @param {{ sujet?: string, piecesJointes?: Array<{ nom: string, contenu: Buffer, typeMime: string }>, html?: boolean }} [options]
   *   — ex. invitation au test avec un fichier .ics joint, voir invitationTestService.js.
   *   `html: true` indique que `message` est déjà
   *   du HTML (balises <p>/<br>, voir formatageEmail.js) plutôt que du texte brut avec des \n
   *   littéraux — par défaut (`html` absent/false), `message` reste interprété comme texte brut,
   *   comportement historique de rappelService.js/relanceService.js. Paramètre optionnel : les
   *   appelants existants restent valides sans le fournir.
   * @returns {Promise<void>}
   */
  async envoyer(destinataire, canal, message, options = {}) {
    throw new Error('NotificationProvider.envoyer doit être implémenté par la classe dérivée');
  }
}

module.exports = NotificationProvider;
