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
  // Refus définitif : depuis le dernier contact, puis suppression.
  refusDefinitif: '1 month',
  // Candidat non retenu : depuis le dernier contact, puis passage en « Refus définitif ».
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
// pendant six mois, le dossier passe en « Invalidé » : il suit alors la règle des candidatures non retenues, au
// lieu d'être conservé sans limite.
const STATUTS_ABANDONNABLES = Object.freeze(['nouveau', 'en_attente_pieces', 'test_non_planifie', 'test_non_realise']);
const STATUT_INVALIDE = 'invalide';
const STATUT_REFUS_DEFINITIF = 'blackliste';

// Changement de statut direct, hors transitions du workflow, au nom de l'utilisateur système : aucune
// notification au candidat ni action liée à une transition. dossiers : [{ id, statutId }].
async function basculerDossiers(entite, dossiers, { codeStatut, commentaire, action, donnees = {}, memoriserStatutAvant = false }) {
  const bd = await db.obtenirKnex();
  const statut = await dossierRepository.trouverStatutParCode(bd, entite.id, codeStatut);
  const utilisateurSysteme = await dossierRepository.trouverUtilisateurSysteme(bd, entite.id);
  if (!statut || !utilisateurSysteme) {
    throw new Error(`Statut « ${codeStatut} » ou utilisateur système introuvable pour l'entité ${entite.code}.`);
  }
  let reussis = 0;
  let echecs = 0;
  for (const dossier of dossiers) {
    try {
      await bd.transaction(async (trx) => {
        await dossierRepository.enregistrerChangementStatut(trx, {
          dossierId: dossier.id,
          statutId: statut.id,
          utilisateurId: utilisateurSysteme.id,
          commentaire,
        });
        if (memoriserStatutAvant) {
          await dossierRepository.memoriserStatutAvantBlacklist(trx, { dossierId: dossier.id, statutId: dossier.statutId });
        }
        await journalAudit.enregistrerAction(trx, {
          utilisateurId: utilisateurSysteme.id,
          entiteId: entite.id,
          action,
          tableCible: 'dossiers',
          cibleId: dossier.id,
          donnees,
        });
      });
      reussis += 1;
    } catch (erreur) {
      echecs += 1;
      console.error(`Purge RGPD (${entite.code}) : dossier #${dossier.id} non passé en « ${codeStatut} » ✘`, erreur.message);
    }
  }
  return { reussis, echecs };
}

// Aucun rendez-vous à refermer : un rendez-vous à venir compte comme une activité.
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
  const { reussis, echecs } = await basculerDossiers(
    entite,
    dossierIds.map((id) => ({ id })),
    {
      codeStatut: STATUT_INVALIDE,
      commentaire: 'Invalidé automatiquement : aucune activité sur le dossier depuis six mois.',
      action: 'dossier_invalide_sans_activite',
      donnees: { duree: DUREES_CONSERVATION.candidatureAbandonnee },
    },
  );
  return { ...resultat, invalides: reussis, echecs };
}

// Candidats non retenus (« Invalidé », « Formation non validée ») sans contact depuis un mois, six avec l'accord
// vivier : leurs dossiers passent en « Refus définitif », seule règle (avec le recrutement) qui donne lieu à
// suppression. Le statut d'avant est mémorisé pour qu'un Admin puisse lever le refus.
async function refuserCandidaturesNonRetenues(entite, { reel = false } = {}) {
  const bd = await db.obtenirKnex();
  const dossiers = await purgeRepository.listerDossiersNonRetenusExpires(bd, {
    entiteId: entite.id,
    durees: DUREES_CONSERVATION,
  });
  const dossierIds = dossiers.map((dossier) => dossier.id);
  const resultat = { eligibles: dossiers.length, refuses: 0, echecs: 0, dossierIds };
  if (!reel || dossiers.length === 0) {
    return resultat;
  }
  const { reussis, echecs } = await basculerDossiers(entite, dossiers, {
    codeStatut: STATUT_REFUS_DEFINITIF,
    commentaire: 'Refus définitif automatique : candidature non retenue, sans contact depuis le délai de conservation.',
    action: 'dossier_refus_definitif_sans_activite',
    memoriserStatutAvant: true,
  });
  return { ...resultat, refuses: reussis, echecs };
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
  refuserCandidaturesNonRetenues,
  purgerEntite,
  purgerPreuvesVivierExpirees,
  purgerEvenementsOutlook,
};
