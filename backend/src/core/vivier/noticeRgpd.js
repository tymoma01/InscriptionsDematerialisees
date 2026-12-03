// Version de la notice d'information RGPD affichée au candidat (formulaire et page /confidentialite). Elle est
// enregistrée avec chaque choix sur la case vivier pour prouver quel texte le candidat a vu : à changer à chaque
// modification du texte, en même temps que NOTICE_RGPD_VERSION côté front (core/referentiels/noticeRgpd.js).
const NOTICE_RGPD_VERSION = '2026-12-v1';

const SOURCES_VIVIER = Object.freeze({
  FORMULAIRE_INSCRIPTION: 'formulaire_inscription',
  BACK_OFFICE: 'back_office',
  RETRAIT_CANDIDAT: 'retrait_candidat',
});

module.exports = { NOTICE_RGPD_VERSION, SOURCES_VIVIER };
