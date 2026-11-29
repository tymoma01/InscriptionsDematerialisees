import './StatutBadge.css';

// Badge de statut générique : ne connaît aucun code de statut propre à une entité (voir
// Modularité, CLAUDE.md) — reçoit son libellé et sa variante déjà décidés par l'appelant.
// `variante` reste volontairement une chaîne libre plutôt qu'un champ dérivé automatiquement
// d'un code : la table `statuts` ne porte aujourd'hui que `est_final` (pas de polarité), donc
// c'est à la page appelante, qui elle connaît le sens métier des codes de son entité (voir
// pages/accueil/TableauDeBordAccueil.jsx), de fournir la variante. Valeurs supportées (chacune
// une couleur définie dans styles/variables.css, `--statut-<variante>-*`, jamais codée en dur
// ici) : 'neutre' | 'neutre-fort' | 'attente' | 'succes' | 'echec' | 'bleu' | 'traitee' | 'violet' |
// 'vert-clair' | 'alerte' | 'dore' | 'echec-fort' | 'rose' | 'vert-fonce' | 'turquoise' |
// 'blackliste' (jaune doux, pulsation lente désactivée si mouvement réduit) | 'bleu-gris' | 'jaune-pale' | 'vert-eau' | 'lavande' | 'experience-aucune' | 'experience-6mois' | 'experience-2ans' |
// 'experience-5ans' (ces 4 dernières lisent `--experience-*`, palette dédiée à la colonne
// "Expérience", voir TableauDeBordAccueil.css). Une variante inconnue de variables.css
// retomberait simplement sur les couleurs par défaut de .statut-badge (voir ci-dessous) faute de
// règle --statut-badge--X correspondante, jamais une erreur.
// `title` optionnel (audit 2026-09-23, badge "Dossier clos" de PanneauHistoriqueRendezvous.jsx) :
// simple passe-plat vers l'attribut HTML natif, jamais interprété ici — reste cohérent avec le
// principe du composant (aucune connaissance d'un code métier), un tooltip natif n'en est pas un.
export default function StatutBadge({ libelle, variante = 'neutre', title }) {
  return (
    <span className={`statut-badge statut-badge--${variante}`} title={title}>
      {libelle}
    </span>
  );
}
