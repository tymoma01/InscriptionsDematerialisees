// Version de la notice d'information RGPD : même valeur que le serveur (backend/src/core/vivier/noticeRgpd.js), qui
// refuse une inscription envoyée avec une autre version. À changer à chaque modification du texte de la notice.
export const NOTICE_RGPD_VERSION = '2026-12-v1';

// Date d'entrée en vigueur de la notice, reprise par la fiche dossier pour situer l'ancien formulaire.
export const DATE_EN_VIGUEUR_NOTICE_RGPD = '3 décembre 2026';

// Libellé exact de la case facultative du formulaire (relu par l'avocat) : ne pas reformuler.
export const LIBELLE_CASE_VIVIER =
  "J'accepte que mon profil soit conservé et réutilisé afin d'être recontacté pour de futures opportunités d'emploi pendant une durée de six mois.";

export const LIBELLES_SOURCE_VIVIER = {
  formulaire_inscription: "Formulaire d'inscription",
  back_office: 'Back-office',
  retrait_candidat: 'Retrait du candidat',
};
