import api from './api';

// Service dédié au module Demandes DPAE — encapsule les appels réseau pour que les pages
// (DemandeDpae.jsx, SuiviDemandesDpae.jsx, TraitementDpae.jsx, DetailDemandeDpae.jsx) n'aient pas
// à connaître la forme exacte de l'API back-end, même principe que relanceService.js.

// demandeurId n'est jamais envoyé ici : le back le dérive de la session serveur de l'agent
// connecté (voir backend/src/api/routes/dpae.routes.js), jamais un champ manuel.
export async function creerDemande(demande) {
  const { data } = await api.post('/dpae', demande);
  return data;
}

// Configuration de l'entité pour le formulaire : { echelonsParPoste } (poste -> liste d'échelons).
export async function obtenirConfigurationDpae() {
  const { data } = await api.get('/dpae/configuration');
  return data;
}

// Modification d'une demande non décidée : la demande COMPLÈTE (mêmes champs que la création) plus
// `version`, la version lue. Le serveur répond 409 si la demande a changé entre-temps ou n'est plus
// modifiable, 403 sans le droit ; { statut, version } sinon, avec `aucuneModification: true` quand rien
// n'a changé (rien n'est alors enregistré).
export async function modifierDemande(demandeId, demande) {
  const { data } = await api.put(`/dpae/${demandeId}`, demande);
  return data;
}

// Liste de la page « Suivi des demandes DPAE » (2026-09-30, remplace GET /dpae/mes-demandes) —
// perimetre 'toutes' | 'mes' ; le serveur décide du périmètre effectif selon le rôle (seuls Admin
// et RH obtiennent 'toutes'), voir dpae.routes.js GET /suivi. Chaque demande porte
// sites_affectation ([] pour une demande antérieure au référentiel, qui garde son texte `hotel`).
export async function listerSuiviDemandes(perimetre) {
  const { data } = await api.get('/dpae/suivi', { params: perimetre ? { perimetre } : undefined });
  return data;
}

// statut par défaut côté back : le statut initial (file à traiter, voir STATUT_INITIAL dans
// core/dpae/statutsDpae.js) — passer 'tous' pour l'historique complet (traitées incluses), voir
// dpae.routes.js.
export async function listerDemandesRh(statut) {
  const { data } = await api.get('/dpae', { params: statut ? { statut } : undefined });
  return data;
}

// File « Demandes à valider » du Planning (Planning et Admin) : « À valider par le Planning » puis
// « Renvoyée à l'inspecteur », premier jour le plus proche d'abord.
export async function listerDemandesAValider() {
  const { data } = await api.get('/dpae/a-valider');
  return data;
}

export async function obtenirDemande(demandeId) {
  const { data } = await api.get(`/dpae/${demandeId}`);
  return data;
}

// Téléchargement PDF — PDF généré côté serveur. Réponse axios complète (pas seulement
// data) : le nom du fichier vient de l'en-tête Content-Disposition. Enregistrement et messages
// d'erreur : core/dpae/TelechargementPdfDpae.jsx.
export function telechargerPdfDemande(demandeId) {
  return api.get(`/dpae/${demandeId}/pdf`, { responseType: 'blob' });
}

// ZIP d'un PDF par demande — 50 demandes au plus (refusé au-delà par le serveur, 400).
export function telechargerPdfDemandes(demandeIds) {
  return api.post('/dpae/export-pdf', { demandeIds }, { responseType: 'blob' });
}

// Décisions : `version` est la version de la demande LUE par l'utilisateur (champ `version` de la
// fiche). Si la demande a changé depuis, le serveur répond 409 « Cette demande a été modifiée
// entre-temps. Rechargez-la. » et n'enregistre rien.
//
// `choixPegase` (facultatif) : choix de la RH quand le serveur a trouvé une fiche identique dans Pégase
// (réponse 409 de code `pegase_correspondance`) ou n'a pas pu la vérifier (`pegase_indisponible`) :
// { action: 'utiliser', pegasePersonnelId } | { action: 'creer' } | { action: 'valider_sans_verification' }.
export async function validerDemande(demandeId, version, choixPegase) {
  await api.patch(`/dpae/${demandeId}/valider`, choixPegase ? { version, choixPegase } : { version });
}

// Vérification dans Pégase depuis le formulaire (lecture seule, jamais bloquante) : renvoie
// { verificationId, resultat: 'aucun' | 'trouve' | 'indisponible', correspondances, libelleBase, dateVerification }.
// `demandeId` seulement en modification ; aucun NIR n'est renvoyé.
export async function verifierSalarieDansPegase({ salarieNom, salariePrenom, candidatId, division, demandeId }) {
  const { data } = await api.post('/dpae/pegase/verifier', {
    salarieNom,
    salariePrenom,
    candidatId: candidatId || undefined,
    division: division || undefined,
    demandeId: demandeId || undefined,
  });
  return data;
}

// Relance de la création du salarié dans Pégase après un échec : le serveur répond tout de suite
// (202), le résultat apparaît ensuite sur la fiche (champ `pegase`).
export async function relancerEnvoiPegase(demandeId) {
  await api.post(`/dpae/${demandeId}/pegase/relancer`);
}

// Aucune de ces actions ne porte de motif : la raison se consigne dans les notes de la demande.
export async function rejeterDemande(demandeId, version) {
  await api.patch(`/dpae/${demandeId}/rejeter`, { version });
}

// Passage par le Planning : transmission à la RH, ou renvoi à l'inspecteur.
export async function transmettreDemandeALaRh(demandeId, version) {
  await api.patch(`/dpae/${demandeId}/transmettre-rh`, { version });
}

// `motif` : exigé par le serveur pour une demande du Tertiaire (renvoi au formateur) ; ignoré sinon.
export async function renvoyerDemandeAInspecteur(demandeId, version, motif) {
  await api.patch(`/dpae/${demandeId}/renvoyer-inspecteur`, motif === undefined ? { version } : { version, motif });
}

// « Renvoyée à l'inspecteur » -> « À valider par le Planning », une fois la demande corrigée.
export async function envoyerAuPlanningDemande(demandeId, version) {
  await api.patch(`/dpae/${demandeId}/envoyer-au-planning`, { version });
}

// « Classée sans suite » -> statut de retour selon le rôle qui l'avait classée (Admin seulement).
export async function reactiverDemande(demandeId, version) {
  await api.patch(`/dpae/${demandeId}/reactiver`, { version });
}

// « En attente » -> « À traiter » (renvoi à la RH une fois la demande complétée).
export async function retransmettreDemandeALaRh(demandeId, version) {
  await api.patch(`/dpae/${demandeId}/retransmettre-rh`, { version });
}

// Statut final « Classée sans suite » (sans motif : la raison se consigne dans les notes).
export async function classerSansSuiteDemande(demandeId, version) {
  await api.patch(`/dpae/${demandeId}/classer-sans-suite`, { version });
}

// « À traiter » -> « En attente ».
export async function mettreEnAttenteDemande(demandeId, version) {
  await api.patch(`/dpae/${demandeId}/mettre-en-attente`, { version });
}

// Notes propres à une demande — même forme de réponse que les notes d'un dossier
// (noteDossierService.js), affichées par le même composant NotesDossier.jsx. auteurId jamais
// envoyé : le back le prend de la session.
export async function listerNotesDemande(demandeId) {
  const { data } = await api.get(`/dpae/${demandeId}/notes`);
  return data;
}

export async function ajouterNoteDemande(demandeId, { contenu }) {
  const { data } = await api.post(`/dpae/${demandeId}/notes`, { contenu });
  return data;
}

// Autocomplétion "nom du salarié" (RechercheCandidatSalarie.jsx) — texte trop court ignoré côté
// back (voir dossierService.rechercherCandidats), pas la peine de dupliquer ce seuil ici.
export async function rechercherCandidats(texte) {
  const { data } = await api.get('/candidats/recherche', { params: { q: texte } });
  return data;
}

// « Tableau de bord DPAE » — indicateurs calculés côté serveur (dpae.routes.js,
// GET /tableau-de-bord), entité courante. filtres : { debut, fin, siteId, typeContrat, statut },
// tous optionnels (valeur vide = tous ; période par défaut : les 30 derniers jours).
export async function obtenirTableauDeBordDpae(filtres = {}) {
  const params = Object.fromEntries(Object.entries(filtres).filter(([, valeur]) => valeur !== '' && valeur !== undefined && valeur !== null));
  const { data } = await api.get('/dpae/tableau-de-bord', { params });
  return data;
}
