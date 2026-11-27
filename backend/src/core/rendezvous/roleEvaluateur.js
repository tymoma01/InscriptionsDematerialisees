const { ROLES } = require('../auth/rbac');

const ROLES_EVALUATEURS = Object.freeze([ROLES.FORMATEUR, ROLES.INSPECTEUR]);

// Formateur d'un test vu sous son rôle évaluateur : `role_code` devient Formateur Hôtellerie
// (`formateur`) ou Formateur Tertiaire (`inspecteur`), qu'il soit son rôle principal ou supplémentaire.
// Les règles qui suivent (secteur assignable, calendrier, sujet de l'événement, lien d'évaluation)
// lisent ce seul `role_code`. Qui porte les deux rôles est vu sous celui du secteur du dossier
// (`secteurDossier` : 'hotel' | 'bureau' | null). null si l'utilisateur n'est pas évaluateur.
function avecRoleEvaluateur(utilisateur, secteurDossier = null) {
  if (!utilisateur) return null;
  const roles = (utilisateur.roles_codes ?? [utilisateur.role_code]).filter((code) => ROLES_EVALUATEURS.includes(code));
  if (roles.length === 0) return null;
  const roleDuSecteur = { hotel: ROLES.FORMATEUR, bureau: ROLES.INSPECTEUR }[secteurDossier];
  return { ...utilisateur, role_code: roles.includes(roleDuSecteur) ? roleDuSecteur : roles[0] };
}

// Secteur d'un dossier d'après les postes déclarés (bloc 'disponibilites'), null si aucun.
function secteurDuDossier(dossier) {
  if ((dossier?.donnees_disponibilites?.posteBureau ?? []).length > 0) return 'bureau';
  if ((dossier?.donnees_disponibilites?.posteHotel ?? []).length > 0) return 'hotel';
  return null;
}

module.exports = { ROLES_EVALUATEURS, avecRoleEvaluateur, secteurDuDossier };
