// Statuts des demandes DPAE (module spécifique à ACCECIT, voir backend/src/core/dpae/
// demandeDpaeService.js) — SOURCE UNIQUE côté front du libellé et de la couleur de chaque statut
// (2026-09-30, demande utilisateur : « une couleur par statut, définie une seule fois »), réutilisée
// par la file RH (pastilles de filtre + badges), la fiche, la liste de suivi et le tableau de bord.
// `variante` : variante de StatutBadge / des tuiles / des pastilles de filtre, couleurs
// --statut-<variante>-* de styles/variables.css. `couleurGraphique` : même famille de teinte, pour
// les graphiques (recharts attend une couleur, pas une classe). Ordre = ordre d'affichage.
// La valeur technique 'envoyee' est affichée « À traiter » partout.
export const STATUTS_DPAE = [
  { code: 'a_valider_planning', libelle: 'À valider par le Planning', libellePluriel: 'À valider par le Planning', variante: 'violet', couleurGraphique: '#7c3aad' },
  { code: 'renvoyee_inspecteur', libelle: 'Renvoyée à l\'inspecteur', libellePluriel: 'Renvoyées à l\'inspecteur', variante: 'alerte', couleurGraphique: '#c4561a' },
  { code: 'envoyee', libelle: 'À traiter', libellePluriel: 'À traiter', variante: 'attente', couleurGraphique: '#c98a0b' },
  { code: 'en_attente', libelle: 'En attente', libellePluriel: 'En attente', variante: 'bleu-gris', couleurGraphique: '#5f7a96' },
  { code: 'validee', libelle: 'Validée', libellePluriel: 'Validées', variante: 'succes', couleurGraphique: '#0ca30c' },
  // Teinte propre (--statut-traitee-*, comme le bouton « DPAE traitée ») ; couleur de graphique inchangée.
  { code: 'traitee', libelle: 'Traitée', libellePluriel: 'Traitées', variante: 'traitee', couleurGraphique: '#1a4d8f' },
  { code: 'rejetee', libelle: 'Rejetée', libellePluriel: 'Rejetées', variante: 'echec', couleurGraphique: '#d03b3b' },
  // Statut final, gris : distinct des autres pastilles.
  { code: 'classee_sans_suite', libelle: 'Classée sans suite', libellePluriel: 'Classées sans suite', variante: 'neutre', couleurGraphique: '#8a919c' },
];

// Statut d'une demande à sa création quand elle part directement à la RH (file « À traiter » par
// défaut), miroir de STATUT_INITIAL côté serveur (backend/src/core/dpae/statutsDpae.js).
export const STATUT_INITIAL = 'envoyee';

// Statuts d'avant l'envoi à la RH (chez le Planning) : la RH ne les voit nulle part. Miroir de
// STATUTS_AVANT_RH côté serveur.
export const STATUTS_AVANT_RH = ['a_valider_planning', 'renvoyee_inspecteur'];

// Statuts proposés à un rôle : tous, sauf ceux d'avant la RH quand il n'a pas dpaeVoitFilePlanning
// (la RH). Le serveur reste seul juge.
export const statutsVisibles = (voitFilePlanning) =>
  voitFilePlanning ? STATUTS_DPAE : STATUTS_DPAE.filter((statut) => !STATUTS_AVANT_RH.includes(statut.code));

export const ACTION_METTRE_EN_ATTENTE = 'mettre_en_attente';
export const ACTION_VALIDER = 'valider';
export const ACTION_REJETER = 'rejeter';
export const ACTION_MODIFIER = 'modifier';
export const ACTION_TRANSMETTRE_RH = 'transmettre_rh';
export const ACTION_RENVOYER_INSPECTEUR = 'renvoyer_inspecteur';
export const ACTION_CLASSER_SANS_SUITE = 'classer_sans_suite';
export const ACTION_ENVOYER_AU_PLANNING = 'envoyer_au_planning';
export const ACTION_RETRANSMETTRE_RH = 'retransmettre_rh';
export const ACTION_REACTIVER = 'reactiver';
export const ACTION_TRAITER = 'traiter';
export const ACTION_REPASSER_VALIDEE = 'repasser_validee';

// Transitions autorisées (action, statut de départ, statut d'arrivée) — MIROIR de la table du serveur
// (backend/src/core/dpae/statutsDpae.js), qui reste seule juge : ici elles ne servent qu'à décider
// quels boutons afficher. Les deux tables doivent rester alignées.
export const TRANSITIONS_DPAE = [
  { action: ACTION_METTRE_EN_ATTENTE, de: 'envoyee', vers: 'en_attente' },
  { action: ACTION_VALIDER, de: 'envoyee', vers: 'validee' },
  { action: ACTION_VALIDER, de: 'en_attente', vers: 'validee' },
  { action: ACTION_REJETER, de: 'envoyee', vers: 'rejetee' },
  { action: ACTION_REJETER, de: 'en_attente', vers: 'rejetee' },
  // Passage par le Planning.
  { action: ACTION_TRANSMETTRE_RH, de: 'a_valider_planning', vers: 'envoyee' },
  { action: ACTION_RENVOYER_INSPECTEUR, de: 'a_valider_planning', vers: 'renvoyee_inspecteur' },
  // Classement sans suite : depuis tout statut non décidé par la RH, jamais depuis un statut final.
  { action: ACTION_CLASSER_SANS_SUITE, de: 'a_valider_planning', vers: 'classee_sans_suite' },
  { action: ACTION_CLASSER_SANS_SUITE, de: 'renvoyee_inspecteur', vers: 'classee_sans_suite' },
  { action: ACTION_CLASSER_SANS_SUITE, de: 'envoyee', vers: 'classee_sans_suite' },
  { action: ACTION_CLASSER_SANS_SUITE, de: 'en_attente', vers: 'classee_sans_suite' },
  // Réactivation d'une demande classée sans suite (Admin) : SEULE transition sortante ; la destination dépend
  // du rôle qui l'avait classée (une ligne par destination possible).
  { action: ACTION_REACTIVER, de: 'classee_sans_suite', vers: 'renvoyee_inspecteur' },
  { action: ACTION_REACTIVER, de: 'classee_sans_suite', vers: 'a_valider_planning' },
  { action: ACTION_REACTIVER, de: 'classee_sans_suite', vers: 'envoyee' },
  { action: ACTION_REACTIVER, de: 'classee_sans_suite', vers: 'en_attente' },
  // Traitement effectif d'une demande validée, et retour en arrière (Admin).
  { action: ACTION_TRAITER, de: 'validee', vers: 'traitee' },
  { action: ACTION_REPASSER_VALIDEE, de: 'traitee', vers: 'validee' },
  // Demande « En attente » renvoyée à la RH une fois complétée.
  { action: ACTION_RETRANSMETTRE_RH, de: 'en_attente', vers: 'envoyee' },
  // Renvoi de l'inspecteur au Planning, après correction : action explicite.
  { action: ACTION_ENVOYER_AU_PLANNING, de: 'renvoyee_inspecteur', vers: 'a_valider_planning' },
  // Modification par le demandeur : le statut ne change JAMAIS.
  { action: ACTION_MODIFIER, de: 'a_valider_planning', vers: 'a_valider_planning' },
  { action: ACTION_MODIFIER, de: 'renvoyee_inspecteur', vers: 'renvoyee_inspecteur' },
  { action: ACTION_MODIFIER, de: 'envoyee', vers: 'envoyee' },
  { action: ACTION_MODIFIER, de: 'en_attente', vers: 'en_attente' },
];

// Statuts depuis lesquels une transition est encore possible (demande sans décision finale), déduits
// de la table ci-dessus.
// La réactivation, le traitement effectif et son retour en arrière n'en font pas des statuts « à décider ».
const ACTIONS_HORS_DECISION = [ACTION_REACTIVER, ACTION_TRAITER, ACTION_REPASSER_VALIDEE];
export const STATUTS_A_DECIDER = STATUTS_DPAE.map((statut) => statut.code).filter((code) =>
  TRANSITIONS_DPAE.some((transition) => transition.de === code && !ACTIONS_HORS_DECISION.includes(transition.action)),
);

export const transitionPossible = (action, statut) => TRANSITIONS_DPAE.some((transition) => transition.action === action && transition.de === statut);

const PAR_CODE = Object.fromEntries(STATUTS_DPAE.map((statut) => [statut.code, statut]));

// Code inconnu (statut ajouté côté serveur sans mise à jour ici) : code brut, badge neutre.
// Entité Tertiaire : « Renvoyée à l'inspecteur » s'affiche « Renvoyée au formateur » (même statut en base).
const LIBELLES_TERTIAIRE = { renvoyee_inspecteur: 'Renvoyée au formateur' };
const LIBELLES_PLURIEL_TERTIAIRE = { renvoyee_inspecteur: 'Renvoyées au formateur' };
export const estDemandeTertiaire = (demande) => demande?.division === 'tertiaire';
export const libelleStatutDpae = (code, division) => (division === 'tertiaire' ? LIBELLES_TERTIAIRE[code] : undefined) ?? PAR_CODE[code]?.libelle ?? code;
export const libellePlurielStatutDpae = (code, division) =>
  (division === 'tertiaire' ? LIBELLES_PLURIEL_TERTIAIRE[code] : undefined) ?? PAR_CODE[code]?.libellePluriel ?? code;

export const varianteStatutDpae = (code) => PAR_CODE[code]?.variante ?? 'neutre';
