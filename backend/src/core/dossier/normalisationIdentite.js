// Normalisation des noms, prénoms, adresse (numéro et rue) et ville avant écriture en base. Appelée par
// tous les chemins d'écriture de ces champs (candidats, bloc « coordonnees », demandes DPAE) ; les
// formulaires restent libres, seul le serveur fait foi. Les accents, tirets et apostrophes sont conservés.
//
// Seuls les espaces superflus sont retirés ici : la base ne garantit que « valeur = UPPER(valeur) »
// (contraintes de la migration 101).
function normaliserTexteIdentite(valeur) {
  if (typeof valeur !== 'string') return valeur;
  return valeur.trim().replace(/\s+/g, ' ').toLocaleUpperCase('fr-FR');
}

// Clés du JSONB du bloc « coordonnees » concernées.
const CLES_COORDONNEES_EN_MAJUSCULES = Object.freeze(['adresse', 'ville']);

// Copie du bloc avec adresse et ville normalisées ; un autre bloc est renvoyé tel quel. L'e-mail et
// les autres clés ne changent pas.
function normaliserDonneesBloc(blocCode, donnees) {
  if (blocCode !== 'coordonnees' || !donnees) return donnees;
  const copie = { ...donnees };
  for (const cle of CLES_COORDONNEES_EN_MAJUSCULES) {
    if (cle in copie) copie[cle] = normaliserTexteIdentite(copie[cle]);
  }
  return copie;
}

module.exports = { normaliserTexteIdentite, normaliserDonneesBloc, CLES_COORDONNEES_EN_MAJUSCULES };
