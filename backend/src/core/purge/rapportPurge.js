// Rapport de la purge RGPD envoyé par email (PURGE_RGPD_EMAIL_RAPPORT) dès qu'un total n'est pas nul, en simulation
// comme en suppression réelle : il permet de relire la liste avant d'activer la purge, puis de suivre ce qu'elle fait.
//
// Aucun nom de candidat dans le message : l'email reste dans la boîte du destinataire après la purge, il ne doit pas
// conserver ce que la purge supprime. Les numéros de dossier suffisent pour retrouver le candidat dans le back-office
// tant qu'il n'est pas purgé.
const notificationFactory = require('../../integrations/notifications/notificationFactory');
const env = require('../../config/env');

const LIBELLES_REGLE = {
  sans_vivier: 'non retenu, sans accord vivier',
  vivier: 'non retenu, avec accord vivier',
  refus_definitif: 'refus définitif',
  recrute: 'recruté',
};

const FORMAT_DATE = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Paris' });

function formaterDate(valeur) {
  return valeur ? FORMAT_DATE.format(new Date(valeur)) : '—';
}

function formaterDossiers(dossierIds) {
  if (!dossierIds?.length) return 'aucun dossier';
  return `${dossierIds.length > 1 ? 'dossiers' : 'dossier'} n° ${dossierIds.join(', ')}`;
}

function ligneCandidat(candidat) {
  const regle = LIBELLES_REGLE[candidat.regle] ?? candidat.regle;
  const date =
    candidat.regle === 'recrute'
      ? `DPAE validée le ${formaterDate(candidat.validationDpae)}`
      : `dernier contact le ${formaterDate(candidat.dernierContact)}`;
  return `  - ${formaterDossiers(candidat.dossierIds)} : ${regle}, ${date}`;
}

// entites : [{ code, purge, abandonnees }] (résultats de purgerEntite et invaliderCandidaturesAbandonnees, l'un ou
// l'autre absent si son étape a échoué) ; evenements : résultat de purgerEvenementsOutlook ; preuves : nombre de
// preuves vivier supprimées. Renvoie null si tous les totaux sont nuls (rien à envoyer).
function construireRapport({ reel, date = new Date(), entites, evenements, preuves = 0 }) {
  const totalCandidats = entites.reduce((total, { purge }) => total + (purge?.eligibles ?? 0), 0);
  const totalAbandonnees = entites.reduce((total, { abandonnees }) => total + (abandonnees?.eligibles ?? 0), 0);
  const totalEvenements = evenements?.eligibles ?? 0;
  if (totalCandidats + totalAbandonnees + totalEvenements + preuves === 0) return null;

  const lignes = [
    reel
      ? `Purge RGPD du ${formaterDate(date)} : suppression réelle.`
      : `Purge RGPD du ${formaterDate(date)} : simulation, rien n'a été supprimé ni modifié.`,
  ];
  for (const { code, purge, abandonnees } of entites) {
    if (!purge?.eligibles && !abandonnees?.eligibles) continue;
    lignes.push('', `=== ${code.toUpperCase()} ===`);
    if (purge?.eligibles) {
      lignes.push(
        '',
        reel
          ? `Candidats purgés : ${purge.purges} sur ${purge.eligibles} éligible(s), ${purge.echecs} échec(s) (repris demain).`
          : `Candidats qui seraient purgés : ${purge.eligibles}`,
        ...purge.candidats.map(ligneCandidat),
      );
    }
    if (abandonnees?.eligibles) {
      lignes.push(
        '',
        reel
          ? `Candidatures sans activité depuis six mois passées en « Invalidé » : ${abandonnees.invalides} sur ${abandonnees.eligibles}, ${abandonnees.echecs} échec(s).`
          : `Candidatures sans activité depuis six mois qui passeraient en « Invalidé » : ${abandonnees.eligibles}`,
        `  - ${formaterDossiers(abandonnees.dossierIds)}`,
        '  (purgeables ensuite un mois après, six mois avec accord vivier)',
      );
    }
  }
  if (totalEvenements) {
    lignes.push(
      '',
      reel
        ? `Événements Outlook de plus d'un an retirés des agendas : ${evenements.supprimes} sur ${totalEvenements}, ${evenements.echecs} échec(s).`
        : `Événements Outlook de plus d'un an qui seraient retirés des agendas : ${totalEvenements}`,
    );
  }
  if (preuves) {
    lignes.push('', `Preuves vivier archivées de plus de deux ans supprimées : ${preuves}`);
  }
  if (!reel) {
    lignes.push('', 'La suppression réelle ne démarre que si PURGE_RGPD_REELLE=true est posé sur le Container App.');
  }

  const resume = [
    totalCandidats && `${totalCandidats} candidat(s)`,
    totalAbandonnees && `${totalAbandonnees} candidature(s) à invalider`,
    totalEvenements && `${totalEvenements} événement(s) Outlook`,
  ]
    .filter(Boolean)
    .join(', ');
  return {
    sujet: `[ACCECIT] Purge RGPD${reel ? '' : ' (simulation)'} : ${resume || `${preuves} preuve(s) vivier`}`,
    message: lignes.join('\n'),
  };
}

// Ne lève jamais : un échec d'envoi est seulement journalisé, la purge elle-même n'en dépend pas.
async function envoyerRapportPurge(donnees) {
  const rapport = construireRapport(donnees);
  if (!rapport) return false;
  if (!env.PURGE_RGPD_EMAIL_RAPPORT) {
    console.log('Purge RGPD : aucune adresse configurée (PURGE_RGPD_EMAIL_RAPPORT), rapport non envoyé.');
    return false;
  }
  try {
    await notificationFactory().envoyer(env.PURGE_RGPD_EMAIL_RAPPORT, 'email', rapport.message, { sujet: rapport.sujet });
    return true;
  } catch (erreur) {
    console.error('Purge RGPD : envoi du rapport par email échoué ✘', erreur.message);
    return false;
  }
}

module.exports = { construireRapport, envoyerRapportPurge };
