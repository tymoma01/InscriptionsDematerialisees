// Droits de l'utilisateur connecté — la matrice des permissions vit UNIQUEMENT côté serveur
// (backend/src/core/auth/permissions.js), qui envoie avec la session la liste des clés accordées
// au rôle (`utilisateur.permissions`). Le front ne sert qu'à l'affichage : le serveur revérifie
// chaque appel.
export function peut(utilisateur, cle) {
  return Boolean(utilisateur?.permissions?.includes(cle));
}

// Tous les rôles du compte (principal + supplémentaires). Comparer un rôle n'est admis que pour désigner
// l'espace propre d'un rôle (pages Formateur/Inspecteur), jamais pour décider d'un droit (voir `peut`).
export function rolesDe(utilisateur) {
  if (utilisateur?.rolesCodes?.length) return utilisateur.rolesCodes;
  return utilisateur?.roleCode ? [utilisateur.roleCode] : [];
}

export function aLeRole(utilisateur, code) {
  return rolesDe(utilisateur).includes(code);
}

// Espace d'évaluation (« formateur » ou « inspecteur ») : celui demandé s'il en est un (vue de l'Admin),
// sinon celui du compte — Formateur Hôtellerie en priorité quand il porte les deux (le serveur lui
// renvoie de toute façon les deux secteurs).
export function espaceEvaluation(roleCode, utilisateur) {
  if (roleCode === 'formateur' || roleCode === 'inspecteur') return roleCode;
  if (aLeRole(utilisateur, 'formateur')) return 'formateur';
  return aLeRole(utilisateur, 'inspecteur') ? 'inspecteur' : 'formateur';
}

// Code du rôle Inspecteur (affiché « Inspecteur », code technique distinct de 'inspecteur') —
// utilisé pour adapter l'affichage à son périmètre, jamais pour décider d'un droit.
export const ROLE_INSPECTEUR_HOTELLERIE = 'inspecteur_hotellerie';
// Vue de l'Admin sur les dossiers du Planning Tertiaire (périmètre Tertiaire appliqué côté serveur).
export const ROLE_PLANNING_TERTIAIRE = 'planning_tertiaire';

// Statuts de son périmètre — miroir de backend/src/core/auth/perimetreDossiers.js (serveur seul
// juge) : sert uniquement à ne pas afficher de lien vers une fiche que le serveur refuserait.
export const STATUTS_PERIMETRE_INSPECTEUR_HOTELLERIE = [
  'test_planifie',
  'valide_envoi_formation',
  'valide_pret_embauche',
  'embauche',
  'invalide',
];

// Écran d'accueil de chaque rôle (après connexion, ou quand une page lui est refusée).
const DESTINATION_PAR_ROLE = {
  formateur: '/formateur/evaluations',
  inspecteur: '/inspecteur/evaluations',
  rh: '/rh/dpae',
  inspecteur_hotellerie: '/tableau-de-bord/indicateurs',
};
const DESTINATION_PAR_DEFAUT = '/accueil/tableau-de-bord';

export function destinationDuRole(roleCode) {
  return DESTINATION_PAR_ROLE[roleCode] ?? DESTINATION_PAR_DEFAUT;
}
