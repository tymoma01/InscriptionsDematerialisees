const { echapperHtml } = require('../../integrations/notifications/formatageEmail');

// Paragraphes : texte fixe de confiance, non échappé. Prénom et nom viennent du dossier : échappés.
// Objet et texte de l'e-mail envoyé au candidat dont le dossier passe en « Invalidé » ou en
// « Formation non validée » (texte validé par la RH). Un seul fichier à modifier ; pour avoir plus
// tard un texte différent par statut, il suffit de renseigner une entrée dans MESSAGES_PAR_STATUT.
const MESSAGE_COMMUN = {
  sujet: 'Votre candidature chez ACCECIT',
  paragraphes: [
    "Nous vous remercions pour l'intérêt que vous portez à notre entreprise ainsi que pour le temps consacré à votre candidature.",
    'Après avoir étudié votre profil avec attention, nous sommes au regret de vous informer que nous ne donnerons pas suite à votre candidature pour ce poste.',
    'Nous vous remercions sincèrement de votre démarche et vous souhaitons une pleine réussite dans la poursuite de vos recherches professionnelles.',
  ],
};

const MESSAGES_PAR_STATUT = {};

const SIGNATURE_HTML =
  "<p>Cordialement,</p><p>L'équipe ACCECIT<br>\n01 56 56 69 56<br>\n47 avenue Paul Vaillant Couturier, 94250 Gentilly</p>";

function construireMessageCandidatNonRetenu({ statutCode, prenom, nom }) {
  const message = MESSAGES_PAR_STATUT[statutCode] ?? MESSAGE_COMMUN;
  const prenomPropre = String(prenom ?? '').trim();
  const nomPropre = String(nom ?? '').trim();
  const salutation = prenomPropre && nomPropre ? `Bonjour ${echapperHtml(prenomPropre)} ${echapperHtml(nomPropre)},` : 'Bonjour,';
  return {
    sujet: message.sujet,
    corps:
      `<p>${salutation}</p>` + message.paragraphes.map((p) => `<p>${p}</p>`).join('') + SIGNATURE_HTML,
  };
}

module.exports = { construireMessageCandidatNonRetenu };
