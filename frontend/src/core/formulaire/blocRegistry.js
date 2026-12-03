import BlocInfosPerso from './blocs/BlocInfosPerso';
import BlocCoordonnees from './blocs/BlocCoordonnees';
import BlocDisponibilites from './blocs/BlocDisponibilites';
import BlocMutuelle from './blocs/BlocMutuelle';
import BlocNoticeRgpd from './blocs/BlocNoticeRgpd';
import BlocCharte from './blocs/BlocCharte';

// Catalogue générique code -> composant, équivalent front de la table `blocs_disponibles`.
// Le moteur (FormulaireInscription / BlocRenderer) ne connaît que ce registre : ajouter un
// bloc réellement nouveau demande une entrée ici, mais activer/désactiver/réordonner un bloc
// existant ne touche jamais ce fichier (table entite_blocs_formulaire).
export const blocRegistry = {
  infos_perso: BlocInfosPerso,
  coordonnees: BlocCoordonnees,
  disponibilites: BlocDisponibilites,
  mutuelle: BlocMutuelle,
  // Code historique conservé (configuration en base) : le bloc affiche la notice RGPD et la case vivier.
  consentement_rgpd: BlocNoticeRgpd,
  charte: BlocCharte,
};
