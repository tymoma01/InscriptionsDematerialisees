import { createContext, useContext, useMemo } from 'react';
import { TRADUCTIONS } from './traductions';
import { LANGUE_PAR_DEFAUT } from './langues';

// Langue d'affichage du formulaire d'inscription candidat. Par défaut le français : un composant
// rendu hors de LangueProvider (ou une clé absente d'une traduction) retombe sur le texte français.
const LangueContext = createContext(LANGUE_PAR_DEFAUT);

export function LangueProvider({ langue, children }) {
  return <LangueContext.Provider value={langue}>{children}</LangueContext.Provider>;
}

// Résout une clé dans la langue courante, sinon en français, sinon renvoie la clé telle quelle
// (ce qui laisse passer un message déjà rédigé, ex. une erreur zod sans clé de traduction).
// Les paramètres `{nom}` d'une chaîne sont remplacés par params.nom.
export function traduire(langue, cle, params) {
  const valeur = TRADUCTIONS[langue]?.[cle] ?? TRADUCTIONS[LANGUE_PAR_DEFAUT][cle] ?? cle;
  if (typeof valeur !== 'string' || !params) return valeur;
  return valeur.replace(/\{(\w+)\}/g, (motif, nom) => (nom in params ? String(params[nom]) : motif));
}

export function useTraduction() {
  const langue = useContext(LangueContext);
  return useMemo(() => ({ langue, t: (cle, params) => traduire(langue, cle, params) }), [langue]);
}
