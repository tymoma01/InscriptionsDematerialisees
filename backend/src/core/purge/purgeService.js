// Purge RGPD, selon les durées promises par la notice d'information (frontend/src/core/rgpd/NoticeRgpdComplete.jsx,
// §7). Règles de sélection des candidats : purgeRepository.js.
//
// En simulation (par défaut), rien n'est supprimé : la liste des candidats éligibles est seulement renvoyée.
//
// Par candidat, les fichiers sont supprimés du stockage AVANT la base : si un fichier résiste, le candidat est
// laissé intact et repris au passage suivant. Dans l'ordre inverse, un échec laisserait sur OneDrive une pièce
// d'identité que plus rien ne référence.
const db = require('../../db/knex');
const storageFactory = require('../../integrations/stockage/storageFactory');
const graphCalendarService = require('../../integrations/calendrier/graphCalendarService');
const dossierRepository = require('../dossier/dossierRepository');
const journalAudit = require('../audit/journalAudit');
const purgeRepository = require('./purgeRepository');

const DUREES_CONSERVATION = Object.freeze({
  // Candidat recruté : depuis la validation de sa dernière DPAE.
  recrute: '10 years',
  // Depuis le dernier contact.
  refusDefinitif: '1 month',
  sansVivier: '1 month',
  vivier: '6 months',
  // Preuve d'un choix vivier : depuis ce choix.
  preuveVivier: '2 years',
  // Événement Outlook d'un rendez-vous : depuis la date du rendez-vous.
  evenementOutlook: '1 year',
  // Candidature abandonnée, passée en « Invalidé » : depuis la dernière activité du dossier.
  candidatureAbandonnee: '6 months',
});

// Statuts d'une candidature qui peut rester en suspens indéfiniment si le candidat ne revient pas. Sans activité
// pendant six mois, le dossier passe en « Invalidé » : il devient alors purgeable comme les autres candidatures
// non retenues (un mois après, six avec l'accord vivier), au lieu d'être conservé sans limite.
const STATUTS_ABANDONNABLES = Object.freeze(['nouveau', 'en_attente_pieces', 'test_non_planifie', 'test_non_realise']);
const STATUT_INVALIDE = 'invalide';
const COMMENTAIRE_INVALIDATION = 'Invalidé automatiquement : aucune activité sur le dossier depuis six mois.';

// Changement de statut direct, hors transitions du workflow : aucune notification au candidat ni action liée à
// la transition, et aucun rendez-vous à refermer (un rendez-vous à venir compte comme une activité).
async function invaliderCandidaturesAbandonnees(entite, { reel = false } = {}) {
  const bd = await db.obtenirKnex();
  const dossierIds = await purgeRepository.listerDossiersAbandonnes(bd, {
    entiteId: entite.id,
    statuts: STATUTS_ABANDONNABLES,
    duree: DUREES_CONSERVATION.candidatureAbandonnee,
  });
  const resultat = { eligibles: dossierIds.length, invalides: 0, echecs: 0, dossierIds };
  if (!reel || dossierIds.length === 0) {
    return resultat;
  }
  const statutInvalide = await dossierRepository.trouverStatutParCode(bd, entite.id, STATUT_INVALIDE);
  const utilisateurSysteme = await dossierRepository.trouverUtilisateurSysteme(bd, entite.id);
  if (!statutInvalide || !utilisateurSysteme) {
    throw new Error(`Statut « ${STATUT_INVALIDE} » ou utilisateur système introuvable pour l'entité ${entite.code}.`);
  }
  for (const dossierId of dossierIds) {
    try {
      await bd.transaction(async (trx) => {
        await dossierRepository.enregistrerChangementStatut(trx, {
          dossierId,
          statutId: statutInvalide.id,
          utilisateurId: utilisateurSysteme.id,
          commentaire: COMMENTAIRE_INVALIDATION,
        });
        await journalAudit.enregistrerAction(trx, {
          utilisateurId: utilisateurSysteme.id,
          entiteId: entite.id,
          action: 'dossier_invalide_sans_activite',
          tableCible: 'dossiers',
          cibleId: dossierId,
          donnees: { duree: DUREES_CONSERVATION.candidatureAbandonnee },
        });
      });
      resultat.invalides += 1;
    } catch (erreur) {
      resultat.echecs += 1;
      console.error(`Purge RGPD (${entite.code}) : dossier #${dossierId} non invalidé ✘`, erreur.message);
    }
  }
  return resultat;
}

async function purgerCandidat(bd, entite, candidat, { connecteur, utilisateurSystemeId }) {
  const references = await purgeRepository.listerReferencesPieces(bd, candidat.candidatId);
  for (const reference of references) {
    await connecteur.supprimer(reference);
  }
  for (const dossierInfo of await purgeRepository.listerDossiersStockage(bd, candidat.candidatId)) {
    await connecteur.supprimerDossierSiVide(dossierInfo);
  }

  await bd.transaction(async (trx) => {
    await purgeRepository.archiverPreuvesVivier(trx, candidat.candidatId);
    await purgeRepository.mettreEnAttenteEvenementsOutlook(trx, candidat.candidatId);
    const lignes = await purgeRepository.supprimerCandidat(trx, candidat.candidatId);
    // Aucune donnée personnelle dans la trace : l'identifiant suffit à rapprocher d'une demande ultérieure.
    await journalAudit.enregistrerAction(trx, {
      utilisateurId: utilisateurSystemeId,
      entiteId: entite.id,
      action: 'purge_rgpd_candidat',
      tableCible: 'candidats',
      cibleId: candidat.candidatId,
      donnees: {
        regle: candidat.regle,
        dernierContact: candidat.dernierContact,
        validationDpae: candidat.validationDpae,
        fichiers: references.length,
        lignes,
      },
    });
  });
}

async function purgerEntite(entite, { reel = false } = {}) {
  const bd = await db.obtenirKnex();
  const candidats = await purgeRepository.listerCandidatsAPurger(bd, {
    entiteId: entite.id,
    durees: DUREES_CONSERVATION,
  });
  const resultat = { reel, eligibles: candidats.length, purges: 0, echecs: 0, candidats };
  if (!reel || candidats.length === 0) {
    return resultat;
  }

  const utilisateurSysteme = await dossierRepository.trouverUtilisateurSysteme(bd, entite.id);
  if (!utilisateurSysteme) {
    throw new Error(`Utilisateur système introuvable pour l'entité ${entite.code} : purge non exécutée.`);
  }
  const connecteur = storageFactory(entite.connecteur_stockage);

  for (const candidat of candidats) {
    try {
      await purgerCandidat(bd, entite, candidat, { connecteur, utilisateurSystemeId: utilisateurSysteme.id });
      resultat.purges += 1;
    } catch (erreur) {
      resultat.echecs += 1;
      console.error(`Purge RGPD (${entite.code}) : candidat #${candidat.candidatId} non purgé ✘`, erreur.message);
    }
  }
  return resultat;
}

async function purgerPreuvesVivierExpirees({ reel = false } = {}) {
  if (!reel) {
    return 0;
  }
  const bd = await db.obtenirKnex();
  return purgeRepository.supprimerPreuvesVivierExpirees(bd, DUREES_CONSERVATION.preuveVivier);
}

// Retire des agendas Outlook les rendez-vous passés depuis plus d'un an. Un échec laisse l'événement en place
// pour le passage suivant.
async function purgerEvenementsOutlook({ reel = false } = {}) {
  const bd = await db.obtenirKnex();
  const { enAttente, rendezvous } = await purgeRepository.listerEvenementsOutlookExpires(
    bd,
    DUREES_CONSERVATION.evenementOutlook,
  );
  const resultat = { eligibles: enAttente.length + rendezvous.length, supprimes: 0, echecs: 0 };
  if (!reel) {
    return resultat;
  }
  const traiter = async (evenement, apresSuppression) => {
    try {
      await graphCalendarService.supprimerEvenement(evenement.calendrier, evenement.outlookEventId);
      await apresSuppression();
      resultat.supprimes += 1;
    } catch (erreur) {
      resultat.echecs += 1;
      console.error('Purge RGPD : événement Outlook non supprimé ✘', erreur.message);
    }
  };
  for (const evenement of enAttente) {
    await traiter(evenement, () => purgeRepository.retirerEvenementEnAttente(bd, evenement.id));
  }
  for (const evenement of rendezvous) {
    await traiter(evenement, () => purgeRepository.detacherEvenementOutlook(bd, evenement.id, evenement.outlookEventId));
  }
  return resultat;
}

module.exports = {
  DUREES_CONSERVATION,
  STATUTS_ABANDONNABLES,
  invaliderCandidaturesAbandonnees,
  purgerEntite,
  purgerPreuvesVivierExpirees,
  purgerEvenementsOutlook,
};
