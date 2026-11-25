const db = require('../../db/knex');
const dossierRepository = require('./dossierRepository');
const notesDossierRepository = require('./notesDossierRepository');
const journalAudit = require('../audit/journalAudit');
const notificationFactory = require('../../integrations/notifications/notificationFactory');
const { construireMessageCandidatNonRetenu } = require('./messagesCandidatNonRetenu');

// E-mail d'information au candidat dont le dossier passe en « Invalidé » ou « Formation non validée ».
// Appelé par transitions.routes.js (POST /transitions) et evaluationEngine.enregistrerEvaluation,
// toujours APRÈS le commit de la transaction. « Forcer le statut » n'appelle jamais ce service.
const STATUT_PAR_CODE_ACTION = Object.freeze({
  invalider_test: 'invalide',
  invalider_formation: 'formation_non_validee',
});

const NOTE_ENVOYE = "E-mail d'information envoyé au candidat";
const NOTE_ECHEC = "Échec de l'envoi de l'e-mail d'information";
const NOTE_SANS_ADRESSE = "E-mail d'information non envoyé : aucune adresse e-mail";
const PREFIXES_NOTES = [NOTE_ENVOYE, NOTE_ECHEC, NOTE_SANS_ADRESSE];

const FORMAT_DATE_HEURE = new Intl.DateTimeFormat('fr-FR', {
  timeZone: 'Europe/Paris',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formaterDateHeure(date) {
  const parties = Object.fromEntries(FORMAT_DATE_HEURE.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parties.day}/${parties.month}/${parties.year} à ${parties.hour}h${parties.minute}`;
}

// Le motif d'échec ne doit contenir aucune donnée sensible : adresses e-mail et longues suites de
// chiffres (jetons, identifiants) sont retirées, la longueur est bornée.
function nettoyerMotifEchec(erreur) {
  const brut = String(erreur?.message ?? 'erreur inconnue');
  return brut
    .replace(/[^\s@]+@[^\s@]+/g, '[adresse masquée]')
    .replace(/\d{6,}/g, '[…]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

async function noteDejaPosee(bd, dossierId, statutCode) {
  const passage = await dossierRepository.trouverDernierPassageAuStatut(bd, dossierId, statutCode);
  return notesDossierRepository.existeNoteAutomatiqueDepuis(bd, {
    dossierId,
    prefixes: PREFIXES_NOTES,
    depuis: passage?.date_changement ?? null,
  });
}

async function poserNote(bd, entite, { dossierId, auteurId, contenu, statutCode, issue }) {
  await notesDossierRepository.ajouterNote(bd, { dossierId, auteurId, contenu });
  await journalAudit.enregistrerAction(bd, {
    utilisateurId: auteurId,
    entiteId: entite.id,
    action: `email_candidat_non_retenu_${issue}`,
    tableCible: 'dossiers',
    cibleId: dossierId,
    donnees: { dossierId, statutCode },
  });
}

// Ne lève jamais : la transition est déjà enregistrée, l'envoi n'a aucun droit de la remettre en cause.
async function envoyerEmailCandidatNonRetenu(entite, { dossierId, statutCode, utilisateurId }) {
  if (!entite?.sms_actif) return { emailEnvoye: false, desactive: true };

  let bd;
  try {
    bd = await db.obtenirKnex();
    const [dossier, coordonnees] = await Promise.all([
      dossierRepository.trouverDossierAvecStatutParId(bd, entite.id, dossierId),
      dossierRepository.trouverCoordonneesCandidat(bd, dossierId),
    ]);

    // Le statut courant doit être celui de la transition : exclut notamment « Refus définitif ».
    if (!dossier || dossier.statut_code !== statutCode) return { emailEnvoye: false, ignore: true };
    if (await noteDejaPosee(bd, dossierId, statutCode)) return { emailEnvoye: false, doublon: true };

    const note = (contenu, issue) => poserNote(bd, entite, { dossierId, auteurId: utilisateurId, contenu, statutCode, issue });

    if (!coordonnees?.email) {
      await note(NOTE_SANS_ADRESSE, 'sans_adresse');
      return { emailEnvoye: false };
    }

    try {
      const { sujet, corps } = construireMessageCandidatNonRetenu({
        statutCode,
        prenom: dossier.candidat_prenom,
        nom: dossier.candidat_nom,
      });
      await notificationFactory().envoyer(coordonnees.email, 'email', corps, { sujet, html: true });
    } catch (erreur) {
      console.error(`Échec de l'envoi de l'e-mail d'information (statut "${statutCode}") pour le dossier "${dossierId}" :`, erreur.message);
      await note(`${NOTE_ECHEC} : ${nettoyerMotifEchec(erreur)}`, 'echec');
      return { emailEnvoye: false };
    }

    await note(`${NOTE_ENVOYE} le ${formaterDateHeure(new Date())}`, 'envoye');
    return { emailEnvoye: true };
  } catch (erreur) {
    console.error(`E-mail d'information candidat : erreur inattendue pour le dossier "${dossierId}" :`, erreur.message);
    return { emailEnvoye: false };
  }
}

// Point d'entrée pour les appelants qui ne connaissent que le codeAction de la transition.
async function envoyerEmailSiTransitionNonRetenu(entite, { codeAction, dossierId, utilisateurId }) {
  const statutCode = STATUT_PAR_CODE_ACTION[codeAction];
  if (!statutCode) return { emailEnvoye: false, ignore: true };
  return envoyerEmailCandidatNonRetenu(entite, { dossierId, statutCode, utilisateurId });
}

module.exports = { envoyerEmailCandidatNonRetenu, envoyerEmailSiTransitionNonRetenu, STATUT_PAR_CODE_ACTION, formaterDateHeure };
