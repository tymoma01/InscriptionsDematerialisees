const { Router } = require('express');
const { rolesDe } = require('../../core/auth/permissions');
const { z } = require('zod');
const rendezvousService = require('../../core/rendezvous/rendezvousService');
const {
  ErreurFormateurInvalide,
  ErreurCreneauPris,
  ErreurDatePassee,
  ErreurReplanificationTropTardive,
  ErreurLieuInvalide,
  ErreurRendezvousDossierClos,
  ErreurPlanificationOutlook,
} = rendezvousService;
const planificationRendezvousService = require('../../core/rendezvous/planificationRendezvousService');
const { cloturerRendezvousAvecTransition } = require('../../core/rendezvous/clotureRendezvousAvecTransitionService');
const { ErreurTransitionInvalide } = require('../../core/workflow/workflowEngine');
const { ErreurInformationsPiecesNonConfirmees } = require('../../core/dossier/informationsPiecesService');
const invitationTestService = require('../../core/rendezvous/invitationTestService');
const journalAudit = require('../../core/audit/journalAudit');
const { obtenirKnex } = require('../../db/knex');
const { requireAuth } = require('../middlewares/auth.middleware');
const { requirePermission } = require('../middlewares/rbac.middleware');

// Monté sur '/api/dossiers/:dossierId/rendezvous' (voir app.js) — `mergeParams: true`
// indispensable pour que req.params.dossierId reste visible ici, même patron que
// pieces.routes.js / relances.routes.js.
const router = Router({ mergeParams: true });

// Reprogrammations et désistements (CLAUDE.md, besoins Accueil/Coordination : "relances et
// reprogrammations" ; "motif de désistement enregistré systématiquement") — mêmes rôles que la
// gestion des pièces justificatives et des relances. Rôle Recruteur retiré —
// voir suppression du rôle en base.

// Formateur/Inspecteur ajoutés ici UNIQUEMENT pour GET / ci-dessous (audit 2026-08-20, bouton
// "Voir le dossier" sur Suivi des tests, vue Formateur/Inspecteur) — jamais aux routes
// POST/PATCH, qui restent réservées à gestionRendezvous : ces deux rôles consultent la
// fiche dossier en lecture seule, sans les actions de reprogrammation/désistement (Confirmer la
// présence/Marquer annulé restent masquées côté front pour eux, voir GestionRendezvous.jsx, et de
// toute façon refusées ici côté serveur si contournées). "Marquer absent" n'existe plus du tout
// sur cette route, pour aucun rôle — voir statutBodySchema plus bas.
// Inspecteur Hôtellerie ajouté le 2026-10-01 : lecture seule (onglet Tests de la fiche), dans son
// périmètre de dossiers (verifierPerimetreDossier, app.js) — aucune écriture (gestionRendezvous).

router.use(requireAuth);

const idPositifSchema = z.coerce.number().int().positive();

// 'absent' retiré : ce statut ne doit plus être
// atteignable manuellement par Accueil/Coordination/Admin via cette route — seuls NSPP
// (ListeEvaluationsAFaire.jsx, POST /transitions avec codeAction 'test_non_realise') et la
// bascule automatique (basculeTestNonRealiseService.js, utilisateur système) peuvent encore
// produire ce statut, tous deux via rendezvousService.changerStatutRendezvous appelé
// DIRECTEMENT (jamais par cette route) — STATUTS_AUTORISES (rendezvousService.js) continue lui
// d'inclure 'absent', inchangé pour ces deux appelants légitimes ; seule la surface HTTP
// manuelle (ce schéma) se réduit. Le bouton "Marquer absent" correspondant a été retiré de
// GestionRendezvous.jsx.
const statutBodySchema = z.object({
  statut: z.enum(['prevu', 'confirme', 'annule']),
  // Obligatoire uniquement pour 'annule' — vérifié par rendezvousService, pas ici (c'est lui qui
  // connaît la règle "systématique", pas la couche de validation de forme).
  motifCode: z.string().trim().min(1).optional(),
  // Précision libre, exigée par le service pour « Autre motif » seulement.
  motifPrecision: z.string().optional(),
});

// typeRdv volontairement pas une enum figée ici (voir migration 018 : colonne string sans
// contrainte CHECK) — un rendez-vous n'est pas forcément un test (CLAUDE.md prévoit aussi un
// rendez-vous de signature de contrat en fin de formation), et le moteur générique ne fige pas
// le vocabulaire métier d'une entité (voir Modularité, CLAUDE.md).
// postesSelectionnes (Phase 1, informatif — voir rendezvousService.creerRendezvous) : optionnel,
// défaut tableau vide (même défaut que la colonne `rendezvous.postes_selectionnes`, migration
// 039). Codes libres ici, pas un enum figé : ce sont des codes de postes propres à ACCECIT (voir
// Modularité, CLAUDE.md), cette couche générique ne les connaît pas.
const creationRendezvousSchema = z.object({
  typeRdv: z.string().trim().min(1),
  dateHeure: z.string().trim().datetime({ offset: true }),
  formateurId: idPositifSchema.optional(),
  // Obligatoire (audit 2026-08-19, décision produit — corrige le choix initial "optionnel" :
  // repli silencieux sur LIEU_TEST_ACCECIT, voir invitationTestService.js, jugé trop permissif).
  // Validation posée ICI, pas seulement côté formulaire (ModalePlanificationTest.jsx) : un appel
  // API direct doit être refusé indépendamment de ce que l'UI empêche déjà — même principe que
  // modificationInscription dans dossiers.routes.js. rendezvousService.creerRendezvous
  // garde son repli sur lieuIdValide = null pour les rendez-vous créés AVANT cette contrainte
  // (lieu_id déjà NULL en base), pas pour en créer de nouveaux.
  lieuId: idPositifSchema,
  postesSelectionnes: z.array(z.string().trim().min(1)).default([]),
  // Note libre optionnelle pour le formateur/inspecteur assigné (ModalePlanificationTest.jsx,
  // migration 049) — distincte du journal de notes générales du dossier (notes.routes.js).
  // undefined -> stockée NULL (voir rendezvousRepository.creerRendezvous), jamais une chaîne
  // vide en base : simplifie l'affichage conditionnel de la ligne "Note de l'agent :" côté email
  // (voir invitationTestService.js) et du bloc "Rendez-vous" de la fiche dossier.
  notePlanification: z.string().trim().max(2000).optional(),
});

// Une transition à appliquer juste après la création du rendez-vous, dans la même transaction
// (voir planificationRendezvousService.js) — codeAction pas figé en enum ici, même principe que
// transitions.routes.js : le moteur générique valide la légitimité de l'action, pas cette couche.
const transitionAAppliquerSchema = z.object({
  codeAction: z.string().trim().min(1),
  motifCode: z.string().trim().min(1).optional(),
  commentaire: z.string().trim().min(1),
});

const creationAvecTransitionsSchema = creationRendezvousSchema.extend({
  // Ordonnée : appliquée dans l'ordre reçu (ex. ACCECIT : "pieces_completes" puis
  // "planifier_test" — voir CaptureTablette.jsx). Au moins une transition, sinon autant utiliser
  // POST / ci-dessus (création seule, sans transition).
  transitions: z.array(transitionAAppliquerSchema).min(1),
});

function repondreErreurValidation(res, erreurZod) {
  res.status(400).json({ erreur: 'Données invalides.', details: erreurZod.flatten() });
}

// GET /api/dossiers/:dossierId/rendezvous — rendez-vous du dossier, du plus récent au plus ancien.
router.get('/', requirePermission('lectureRendezvous'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const rendezvous = await rendezvousService.listerRendezvous(req.entite, dossierId);
    res.json(rendezvous);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// POST /api/dossiers/:dossierId/rendezvous — planifie un nouveau rendez-vous pour le dossier
// (ex. rendez-vous de test, CLAUDE.md étape "Envoi en test"). formateurId optionnel, mais s'il
// est fourni doit référencer un utilisateur de cette entité ayant le rôle formateur (voir
// rendezvousService.creerRendezvous) — c'est lui qui verra ensuite ce rendez-vous dans
// GET /api/evaluations/a-faire. Ne déclenche aucune transition de statut du dossier ici — pour un
// rendez-vous qui doit s'accompagner d'un changement de statut atomique (ex. planification de
// test), voir POST /avec-transitions ci-dessous plutôt que d'enchaîner cet endpoint avec
// POST /api/dossiers/:dossierId/transitions séparément (non atomique, voir son historique).
router.post('/', requirePermission('gestionRendezvous'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const { typeRdv, dateHeure, formateurId, lieuId, postesSelectionnes, notePlanification } =
      creationRendezvousSchema.parse(req.body);

    const rendezvous = await rendezvousService.creerRendezvous(req.entite, {
      dossierId,
      typeRdv,
      dateHeure,
      formateurId,
      lieuId,
      postesSelectionnes,
      notePlanification,
    });

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'rendezvous_cree',
      tableCible: 'rendezvous',
      cibleId: rendezvous.id,
      donnees: {
        dossierId,
        typeRdv,
        dateHeure,
        formateurId: formateurId ?? null,
        lieuId: lieuId ?? null,
        postesSelectionnes,
        notePlanification: notePlanification ?? null,
      },
      adresseIp: req.ip,
    });

    res.status(201).json(rendezvous);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof ErreurFormateurInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurCreneauPris) {
      return res.status(409).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurDatePassee) {
      return res.status(400).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurLieuInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    // 502 (échec en amont, pas une donnée invalide envoyée par l'agent) : Outlook est désormais la
    // seule source de vérité pour la création d'un rendez-vous de test (décision utilisateur,
    // 2026-08-26) — rien n'a été écrit en Neon quand cette erreur survient (voir
    // rendezvousService.creerRendezvous), l'agent peut retenter sans risque de doublon.
    if (erreur instanceof ErreurPlanificationOutlook) {
      return res.status(502).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// POST /api/dossiers/:dossierId/rendezvous/avec-transitions — même création de rendez-vous que
// POST / ci-dessus, mais applique en plus une ou plusieurs transitions de statut dans la MÊME
// transaction DB (voir planificationRendezvousService.js) : soit tout réussit, soit rien n'est
// écrit — corrige l'incident du dossier 62 (rendez-vous créés sans le changement de statut
// attendu, après plusieurs tentatives ayant chacune échoué sur la transition uniquement).
router.post('/avec-transitions', requirePermission('gestionRendezvous'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const { typeRdv, dateHeure, formateurId, lieuId, postesSelectionnes, notePlanification, transitions } =
      creationAvecTransitionsSchema.parse(req.body);

    const resultat = await planificationRendezvousService.planifierRendezvousAvecTransitions(req.entite, {
      dossierId,
      typeRdv,
      dateHeure,
      formateurId,
      lieuId,
      postesSelectionnes,
      notePlanification,
      transitions,
      utilisateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
    });

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'rendezvous_cree_avec_transitions',
      tableCible: 'rendezvous',
      cibleId: resultat.rendezvous.id,
      donnees: {
        dossierId,
        typeRdv,
        dateHeure,
        formateurId: formateurId ?? null,
        lieuId: lieuId ?? null,
        postesSelectionnes,
        notePlanification: notePlanification ?? null,
        codesActions: transitions.map((transition) => transition.codeAction),
      },
      adresseIp: req.ip,
    });

    res.status(201).json(resultat);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof ErreurFormateurInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurCreneauPris) {
      return res.status(409).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurDatePassee) {
      return res.status(400).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurReplanificationTropTardive) {
      return res.status(409).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurLieuInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    // 502 (échec en amont, pas une donnée invalide envoyée par l'agent) : Outlook est désormais la
    // seule source de vérité pour la création d'un rendez-vous de test (décision utilisateur,
    // 2026-08-26) — rien n'a été écrit en Neon quand cette erreur survient (voir
    // rendezvousService.creerRendezvous), l'agent peut retenter sans risque de doublon.
    if (erreur instanceof ErreurPlanificationOutlook) {
      return res.status(502).json({ erreur: erreur.message });
    }
    // workflowEngine.appliquerTransition (voir planificationRendezvousService.js, appelé dans la
    // même transaction que la création du rendez-vous ci-dessus) peut rejeter la transition elle-
    // même (action non autorisée depuis le statut courant, rôle non autorisé, motif manquant...) —
    // ex. "Valider et planifier un test" cliqué sur un dossier dont le statut a changé entre-temps.
    if (erreur instanceof ErreurTransitionInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    // Invariant a posteriori (audit 2026-09-19, dossier #127) : les `transitions` demandées ont
    // neutralisé le rendez-vous qui venait d'être créé, dans la MÊME transaction — voir
    // planificationRendezvousService.js. 409 (conflit entre l'action demandée et son propre
    // résultat), pas 400 : chaque transition individuelle était valide en soi (contrairement à
    // ErreurTransitionInvalide ci-dessus), c'est leur combinaison avec CETTE création précise qui
    // ne l'est pas.
    if (erreur instanceof planificationRendezvousService.ErreurRendezvousNeutraliseParSesPropresTransitions) {
      return res.status(409).json({ erreur: erreur.message });
    }
    // Pièce d'identité ou RIB pas encore confirmés par l'accueil (rien n'a été écrit : rollback).
    if (erreur instanceof ErreurInformationsPiecesNonConfirmees) {
      return res.status(409).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// PATCH /api/dossiers/:dossierId/rendezvous/:rendezvousId — change le statut d'un rendez-vous ;
// passer à 'annule' sans motif valide est rejeté (voir rendezvousService.js). 'absent' n'est plus
// un statut atteignable via cette route (voir statutBodySchema ci-dessus) — une tentative directe
// (contournement de l'UI) échoue en 400, ZodError sur `statut`.
router.patch('/:rendezvousId', requirePermission('gestionRendezvous'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const rendezvousId = idPositifSchema.parse(req.params.rendezvousId);
    const { statut, motifCode, motifPrecision } = statutBodySchema.parse(req.body);
    // Motifs réservés aux traitements automatiques : refusés ici même si l'appel contourne l'interface.
    if (motifCode && rendezvousService.CODES_MOTIFS_DESISTEMENT_SYSTEME.includes(motifCode)) {
      return res.status(400).json({ erreur: 'Ce motif est réservé au système et ne peut pas être choisi manuellement.' });
    }

    // 'annule' compose désormais, dans la MÊME transaction que le changement de statut du
    // rendez-vous, la transition dossier test_planifie -> test_non_realise quand ce rendez-vous
    // est un rendez-vous de test représentatif encore actif (audit 2026-09-21, correction demande
    // utilisateur — voir rendezvousService.resoudreTransitionAnnulationTest, qui renvoie [] si la
    // transition ne s'applique pas, jamais une erreur : l'annulation elle-même ne doit jamais
    // échouer pour cette seule raison). 'prevu'/'confirme' inchangés : transitions toujours vide,
    // même comportement qu'avant ce correctif (cloturerRendezvousAvecTransition avec un tableau
    // vide de transitions équivaut à changerStatutRendezvous seul).
    const bdPourDecision = await obtenirKnex();
    const transitions =
      statut === 'annule'
        ? await rendezvousService.resoudreTransitionAnnulationTest(req.entite, { dossierId, rendezvousId }, bdPourDecision)
        : [];

    const resultat = await cloturerRendezvousAvecTransition(req.entite, {
      dossierId,
      rendezvousId,
      statutRendezvous: statut,
      motifCodeRendezvous: motifCode,
      motifPrecisionRendezvous: motifPrecision,
      transitions,
      utilisateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
    });
    const rendezvous = resultat.rendezvous;

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: `rendezvous_statut_${statut}`,
      tableCible: 'rendezvous',
      cibleId: rendezvousId,
      donnees: { dossierId, statut, motifCode, ...(motifCode === rendezvousService.CODE_MOTIF_AUTRE && { motifPrecision: rendezvous.motif_precision }) },
      adresseIp: req.ip,
    });

    // Trace la transition dossier composée ci-dessus séparément (même patron que POST
    // /transitions, transitions.routes.js) — action distincte de la bascule automatique
    // ('..._automatique') et du bouton NSPP formateur (dossier_transition_test_non_realise tout
    // court) : ce cas précis part d'une annulation Accueil/Coordination, pas d'un constat
    // d'absence.
    if (transitions.length > 0) {
      await journalAudit.enregistrerAction(bd, {
        utilisateurId: req.utilisateur.id,
        entiteId: req.entite.id,
        action: 'dossier_transition_test_non_realise_annulation',
        tableCible: 'historique_statuts',
        cibleId: dossierId,
        donnees: { dossierId, rendezvousId, codeAction: transitions[0].codeAction },
        adresseIp: req.ip,
      });
    }

    // Annulation SIMPLE d'un test déjà planifié (audit 2026-08-28, notification étendue au candidat
    // le 2026-09-02) — PAS une replanification, qui a son propre texte consolidé via
    // invitationTestService.envoyerInvitationTest (planificationRendezvousService.js). Uniquement
    // 'annule' sur un rendez-vous 'test' : jamais pour 'absent'/'confirme'/'prevu' (aucune
    // notification adaptée à ces statuts). Ne filtre plus sur rendezvous.formateur_id (décision
    // utilisateur 2026-09-02, "toutes les parties prenantes sont notifiées") : le candidat doit être
    // notifié même sans formateur/inspecteur assigné — envoyerNotificationAnnulationTest gère les
    // deux destinataires indépendamment, chacun best-effort. Best-effort, après coup, jamais dans la
    // transaction de changerStatutRendezvous ci-dessus — un échec d'envoi ne doit jamais transformer
    // une annulation déjà actée en erreur pour l'agent.
    if (statut === 'annule' && rendezvous.type_rdv === 'test') {
      try {
        await invitationTestService.envoyerNotificationAnnulationTest(req.entite, rendezvous);
      } catch (erreur) {
        console.error(`Échec de la notification d'annulation pour le rendez-vous ${rendezvousId} :`, erreur.message);
      }
    }

    res.json(rendezvous);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof ErreurRendezvousDossierClos) {
      return res.status(409).json({ erreur: erreur.message });
    }
    if (erreur instanceof rendezvousService.ErreurMotifPrecision) {
      return res.status(400).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

module.exports = router;
