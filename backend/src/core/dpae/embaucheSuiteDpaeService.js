const dossierRepository = require('../dossier/dossierRepository');
const informationsPiecesRepository = require('../dossier/informationsPiecesRepository');
const notesDossierRepository = require('../dossier/notesDossierRepository');
const workflowEngine = require('../workflow/workflowEngine');
const journalAudit = require('../audit/journalAudit');
const demandeDpaeRepository = require('./demandeDpaeRepository');
const { CODE_ACTION_MARQUER_EMBAUCHE } = require('../dossier/embaucheService');

// La validation d'une DPAE, de tout type, par la RH ou l'Admin termine le parcours du candidat : si elle est
// liée à un dossier, ce dossier passe en « Embauché », dans la transaction de la validation (toute erreur l'annule).
//   - par le moteur de workflow quand la transition est permise (statut « Validé - prêt à l'embauche »,
//     pièces complètes) ;
//   - sinon par le même mécanisme que « Forcer le statut », avec une note qui le dit.
// Un dossier déjà « Embauché » ne change pas ; un dossier en refus définitif non plus (note seulement).
const STATUT_EMBAUCHE = 'embauche';
const STATUT_BLACKLISTE = 'blackliste';
const STATUT_ORIGINE_MOTEUR = 'valide_pret_embauche';
const LIBELLE_TYPE_DEMANDE = {
  nouvelle_embauche: 'Nouvelle embauche',
  prolongation: 'Prolongation',
  ajout_retrait_jours: 'Ajout/retrait de jours',
  passage_cdi: 'Passage CDI',
  changement_horaires_affectation: 'Avenant',
};

const deuxChiffres = (nombre) => String(nombre).padStart(2, '0');
const enIso = (date) => `${date.getFullYear()}-${deuxChiffres(date.getMonth() + 1)}-${deuxChiffres(date.getDate())}`;
const enFrancais = (date) => `${deuxChiffres(date.getDate())}/${deuxChiffres(date.getMonth() + 1)}/${date.getFullYear()}`;

// Date de début de la DPAE (chaîne ou date de la base) en AAAA-MM-JJ ; null si absente.
function dateDebutIso(valeur) {
  if (!valeur) return null;
  if (valeur instanceof Date) return enIso(valeur);
  return String(valeur).slice(0, 10);
}

async function marquerEmbaucheSuiteDpae(trx, entite, { demande, utilisateurId, roleCode, adresseIp, maintenant = new Date() }) {
  if (!demande.candidat_id) return null;

  const dossierLie = await dossierRepository.trouverDernierDossierIdParCandidat(trx, entite.id, demande.candidat_id);
  if (!dossierLie) return null;
  const dossierId = dossierLie.id;
  const dossier = await dossierRepository.trouverDossierAvecStatutParId(trx, entite.id, dossierId);
  if (!dossier || dossier.statut_code === STATUT_EMBAUCHE) return null;

  const traitant = await demandeDpaeRepository.trouverUtilisateurAvecRole(trx, entite.id, utilisateurId);
  const nomTraitant = traitant ? `${traitant.prenom} ${traitant.nom}` : `l'utilisateur n° ${utilisateurId}`;
  const reference = `DPAE n° ${demande.id} (${LIBELLE_TYPE_DEMANDE[demande.type_demande] ?? demande.type_demande})`;

  if (dossier.statut_code === STATUT_BLACKLISTE) {
    await notesDossierRepository.ajouterNote(trx, {
      dossierId,
      auteurId: utilisateurId,
      contenu: `Statut non passé en Embauché : dossier en refus définitif (validation de la ${reference} par ${nomTraitant} le ${enFrancais(maintenant)}).`,
    });
    return { mode: 'inchange', dossierId };
  }

  // Une date d'embauche déjà enregistrée n'est jamais écrasée.
  const dateExistante = dateDebutIso(dossier.date_embauche);
  const dateDebut = dateDebutIso(demande.date_debut);
  const dateEmbauche = dateExistante ?? dateDebut ?? enIso(maintenant);
  const piecesLigne = await informationsPiecesRepository.trouverParDossierId(trx, entite.id, dossierId);
  const piecesACompleter = [
    ...(piecesLigne?.pieceIdentiteACompleter ? ["pièce d'identité"] : []),
    ...(piecesLigne?.ribACompleter ? ['RIB'] : []),
  ];
  const parLeMoteur = dossier.statut_code === STATUT_ORIGINE_MOTEUR && piecesACompleter.length === 0;

  const base = `Embauché suite à la validation de la ${reference} par ${nomTraitant} le ${enFrancais(maintenant)}`;
  const precisions = [
    ...(parLeMoteur ? [] : [`statut précédent : ${dossier.statut_libelle}`, 'passage forcé']),
    ...(piecesACompleter.length > 0 ? [`informations à compléter : ${piecesACompleter.join(' et ')}`] : []),
    ...(dateExistante ? ["date d'embauche déjà enregistrée, conservée"] : []),
    ...(!dateExistante && !dateDebut ? ["date d'embauche : date du jour, date de début de la DPAE absente"] : []),
  ];
  const note = `${base}${precisions.length > 0 ? ` (${precisions.join(', ')})` : ''}.`;

  let rendezvousNeutralises = [];
  if (parLeMoteur) {
    await workflowEngine.appliquerTransition(
      entite,
      { dossierId, codeAction: CODE_ACTION_MARQUER_EMBAUCHE, commentaire: note, utilisateurId, roleCode, ignorerControleRole: true },
      trx,
    );
    if (!dateExistante) await dossierRepository.mettreAJourDateEmbauche(trx, { dossierId, dateEmbauche });
  } else {
    const resultat = await workflowEngine.forcerStatut(
      entite,
      { dossierId, statutCode: STATUT_EMBAUCHE, commentaire: note, dateEmbauche, utilisateurId, roleCode },
      trx,
    );
    rendezvousNeutralises = resultat.rendezvousNeutralises;
    for (const rendezvous of rendezvousNeutralises) {
      // Une ligne par rendez-vous neutralisé, comme pour « Forcer le statut ».
      await journalAudit.enregistrerAction(trx, {
        utilisateurId,
        entiteId: entite.id,
        action: 'rendezvous_neutralise_force',
        tableCible: 'rendezvous',
        cibleId: rendezvous.id,
        donnees: { dossierId, statutAvant: dossier.statut_code, statutApres: STATUT_EMBAUCHE, statutRendezvousAvant: rendezvous.statutAvant, statutRendezvousApres: 'annule', motifCode: resultat.motifNeutralisationCode },
        adresseIp,
      });
    }
  }

  await notesDossierRepository.ajouterNote(trx, { dossierId, auteurId: utilisateurId, contenu: note });
  await journalAudit.enregistrerAction(trx, {
    utilisateurId,
    entiteId: entite.id,
    action: 'dossier_embauche_suite_dpae',
    tableCible: 'historique_statuts',
    cibleId: dossierId,
    donnees: {
      demandeId: demande.id,
      dossierId,
      mode: parLeMoteur ? 'moteur' : 'force',
      statutAvant: dossier.statut_code,
      dateEmbauche,
      typeDemande: demande.type_demande,
      dateEmbaucheConservee: Boolean(dateExistante),
      dateEmbaucheParDefaut: !dateExistante && !dateDebut,
      piecesACompleter,
      rendezvousNeutralises: rendezvousNeutralises.length,
    },
    adresseIp,
  });
  return { mode: parLeMoteur ? 'moteur' : 'force', dossierId };
}

module.exports = { marquerEmbaucheSuiteDpae };
