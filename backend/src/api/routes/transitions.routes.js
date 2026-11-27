const { Router } = require('express');
const { rolesDe } = require('../../core/auth/permissions');
const { z } = require('zod');
const workflowEngine = require('../../core/workflow/workflowEngine');
const { cloturerRendezvousAvecTransition } = require('../../core/rendezvous/clotureRendezvousAvecTransitionService');
const { ErreurRendezvousDossierClos } = require('../../core/rendezvous/rendezvousService');
const dossierRepository = require('../../core/dossier/dossierRepository');
const { envoyerEmailFormationValidee } = require('../../core/dossier/notificationFormationValideeService');
const { envoyerEmailSiTransitionNonRetenu } = require('../../core/dossier/notificationCandidatNonRetenuService');
const embaucheService = require('../../core/dossier/embaucheService');
const blacklistService = require('../../core/dossier/blacklistService');
const { ErreurInformationsPiecesNonConfirmees } = require('../../core/dossier/informationsPiecesService');
const utilisateurRepository = require('../../core/auth/utilisateurRepository');
const graphCalendarService = require('../../integrations/calendrier/graphCalendarService');
const journalAudit = require('../../core/audit/journalAudit');
const { obtenirKnex } = require('../../db/knex');
const { requireAuth } = require('../middlewares/auth.middleware');
const { requirePermission } = require('../middlewares/rbac.middleware');

// Email candidat "Formation validée" (audit 2026-08-31, décision utilisateur, texte définitif) —
// déclenché quand codeAction === CODE_ACTION_FORMATION_VALIDEE. Ce codeAction est dédié
// (marquer_formation_validee, corrigé le 2026-09-01 — audit tableau de bord 2026-08-31, point #5) :
// avant ce correctif, la transition valide_envoi_formation -> valide_pret_embauche réutilisait à
// tort 'valider_pret_embauche', le codeAction déjà porté par le verdict positif Inspecteur (poste
// bureau, statut d'origine test_realise, voir evaluationEngine.CODE_ACTION_VALIDE_BUREAU) — même
// symptôme, même solution que marquer_embauche (embaucheService.js) : un codeAction neuf, à statut
// d'origine unique (valide_envoi_formation), ne peut plus reproduire cette confusion, faussée
// ensuite dans "Délai moyen test → verdict" (statistiquesRepository.delaiTestVersVerdict). Le
// garde-fou sur le statut d'origine (STATUT_ORIGINE_FORMATION_VALIDEE) reste posé en défense en
// profondeur — ne pas s'appuyer uniquement sur "seul SuiviFormation.jsx envoie ce codeAction
// aujourd'hui" : un appelant futur (ex. GestionTransitions.jsx, générique et actuellement démonté
// nulle part, voir Validation.jsx) ne doit pas déclencher cet email hors de son contexte prévu.
// "Formation non validée" (invalider_formation) volontairement absente d'ici — aucun email associé
// pour l'instant, chantier séparé.
const CODE_ACTION_FORMATION_VALIDEE = 'marquer_formation_validee';
const STATUT_ORIGINE_FORMATION_VALIDEE = 'valide_envoi_formation';

// Garde-fou : statutRendezvous/rendezvousId
// (transitionBodySchema ci-dessous) restent volontairement génériques côté
// cloturerRendezvousAvecTransitionService.js (aucun codeAction/statut en dur, voir Modularité,
// CLAUDE.md) — sans ce garde-fou ICI, cette route générique permettrait de faire passer un
// rendez-vous à 'absent' en l'accolant à N'IMPORTE QUEL codeAction que l'agent a par ailleurs le
// droit de déclencher (transition_roles), pas seulement 'test_non_realise' (NSPP,
// ListeEvaluationsAFaire.jsx, seul appelant légitime aujourd'hui) — un contournement direct du
// retrait de "Marquer absent" (PATCH /rendezvous/:id, voir rendezvous.routes.js) tout aussi
// silencieux que celui qu'on vient de fermer. 'absent' reste un statut de rendez-vous valide
// (STATUTS_AUTORISES, rendezvousService.js) : ce n'est pas la valeur elle-même qui est
// interdite, seulement son association à un codeAction autre que celui de NSPP sur cette route.
const CODE_ACTION_TEST_NON_REALISE = 'test_non_realise';

// Monté sur '/api/dossiers/:dossierId/transitions' (voir app.js) — `mergeParams: true`
// indispensable pour que req.params.dossierId reste visible ici, même patron que
// pieces.routes.js / relances.routes.js / rendezvous.routes.js.
const router = Router({ mergeParams: true });

// Décision sur le dossier (valider/rejeter, workflow hérité conservé le temps de clore les 2
// derniers dossiers via l'ancien circuit, voir migrerWorkflowAccecitV3.js) comme les étapes
// intermédiaires du parcours (accueil confirmant que les pièces sont complètes). FORMATEUR/
// INSPECTEUR ajoutés pour valider_envoi_formation/valider_pret_embauche/invalider_test (voir
// GrilleEvaluation.jsx : la soumission d'une évaluation fait avancer le dossier directement
// jusqu'à son issue finale, workflow v3/v4). Ce gate de route reste volontairement large (tous les
// rôles internes susceptibles d'agir sur un dossier) : c'est un filtre grossier et bon marché avant
// même de toucher la base — le contrôle fin "quel rôle peut déclencher quelle transition précise"
// est fait par workflowEngine via `transition_roles` (migration 006), pas ici : un formateur/
// inspecteur reste incapable de déclencher valider_dossier/pieces_completes/etc., faute de ligne
// transition_roles pour ces couples-là. Défense en profondeur : les deux niveaux sont
// complémentaires, ni redondants ni contradictoires. Rôle Recruteur retiré —
// voir suppression du rôle en base.

// Changement de statut manuel/forcé (audit RBAC 2026-08-31, décision utilisateur ; étendu au rôle
// Planning le 2026-09-25, voir forcerStatut dans rbac.js) — contrairement à
// gestionTransitions ci-dessus, cette action contourne délibérément
// `transitions_statut`/`transition_roles` (voir workflowEngine.forcerStatut), donc aucune des deux
// couches de contrôle habituelles ne s'applique ici — ce gate de route est le SEUL verrou avant
// l'écriture (avec la revérification défensive dans workflowEngine.forcerStatut). Plus de constante
// locale : `forcerStatut` est désormais LE groupe centralisé (rbac.js), utilisé tel quel.

// Marquer un dossier comme embauché (audit 2026-08-31, nouveau statut terminal "Embauché", après
// "Validé - prêt à l'embauche") — Accueil/Coordination (acteur qui accueille le candidat le jour
// de la signature de contrat, CLAUDE.md étape 10) ou Admin, jamais Formateur/Inspecteur. Même
// gate que scripts/seedTransitionRoles.js (marquer_embauche), posé ici en plus pour ne jamais
// dépendre uniquement de `transition_roles`.

router.use(requireAuth);

const idPositifSchema = z.coerce.number().int().positive();

const forcerStatutBodySchema = z.object({
  statutCode: z.string().trim().min(1),
  // Obligatoire (contrairement à transitionBodySchema.motifCode, optionnel) : un changement de
  // statut forcé contourne le parcours normal, la raison doit systématiquement être tracée (voir
  // journal_audit ci-dessous et son action dédiée 'changement_statut_force').
  commentaire: z.string().trim().min(1),
  // dateEmbauche (audit 2026-09-25, forçage vers "embauche") : optionnelle ICI — le caractère
  // obligatoire dépend du statut CIBLE choisi (statutCode), une donnée métier que Zod ne doit pas
  // trancher seul (même principe que motifCode dans transitionBodySchema, dont l'obligation dépend
  // de transitions_statut.motif_requis en base) — revérifiée dans workflowEngine.forcerStatut,
  // seul endroit qui connaît réellement le statut résolu. Même format/regex que
  // marquerEmbaucheBodySchema ci-dessus (chaîne 'AAAA-MM-JJ' brute d'un <input type="date">,
  // jamais z.coerce.date() — même raison, voir son commentaire).
  dateEmbauche: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date d’embauche invalide (attendu AAAA-MM-JJ).').optional(),
});

// dateEmbauche : chaîne 'AAAA-MM-JJ' (valeur brute d'un <input type="date">, voir
// ModaleMarquerEmbauche.jsx) — revalidée ici (regex) plutôt que d'utiliser z.coerce.date() : évite
// tout décalage de fuseau horaire à la conversion (même piège documenté sur
// Indicateurs.jsx/formatDateLocaleISO), la chaîne est transmise telle quelle jusqu'à la colonne
// `date` de Postgres (embaucheService.marquerEmbauche), qui n'a de toute façon aucune notion
// d'heure/fuseau.
const marquerEmbaucheBodySchema = z.object({
  commentaire: z.string().trim().min(1),
  dateEmbauche: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date d’embauche invalide (attendu AAAA-MM-JJ).'),
});

const transitionBodySchema = z.object({
  codeAction: z.string().trim().min(1),
  // Obligatoire uniquement si la transition le requiert (transitions_statut.motif_requis) —
  // vérifié par workflowEngine, pas ici : c'est lui qui connaît la config de l'entité.
  motifCode: z.string().trim().min(1).optional(),
  commentaire: z.string().trim().min(1),
  // Trois champs optionnels ajoutés (audit 2026-08-20, dossier #84) pour fermer ATOMIQUEMENT le
  // rendez-vous associé en même temps que cette transition — voir marquerNonRealise
  // (ListeEvaluationsAFaire.jsx, bouton manuel "Test non réalisé"), seul appelant actuel. Absents
  // par défaut : la route reste utilisable telle quelle par tout autre appelant qui ne concerne
  // aucun rendez-vous (ex. valider_dossier, pieces_completes...). rendezvousId reste soumis au
  // même garde-fou IDOR que PATCH /rendezvous/:id (voir rendezvousService.changerStatutRendezvous,
  // qui revérifie que ce rendez-vous appartient bien à ce dossier).
  rendezvousId: z.coerce.number().int().positive().optional(),
  statutRendezvous: z.enum(['prevu', 'confirme', 'absent', 'annule']).optional(),
  motifCodeRendezvous: z.string().trim().min(1).optional(),
});

function repondreErreurValidation(res, erreurZod) {
  res.status(400).json({ erreur: 'Données invalides.', details: erreurZod.flatten() });
}

// GET /api/dossiers/:dossierId/transitions — actions possibles depuis le statut courant du
// dossier, pour que le front sache quels boutons proposer.
router.get('/', requirePermission('gestionTransitions'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const transitions = await workflowEngine.listerTransitionsDisponibles(req.entite, dossierId, rolesDe(req.utilisateur));
    res.json(transitions);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// POST /api/dossiers/:dossierId/transitions — applique une transition (codeAction) sur le
// dossier ; refusée si l'action n'est pas permise depuis le statut courant, ou si un motif est
// requis et absent/invalide (voir workflowEngine.appliquerTransition).
router.post('/', requirePermission('gestionTransitions'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const { codeAction, motifCode, commentaire, rendezvousId, statutRendezvous, motifCodeRendezvous } =
      transitionBodySchema.parse(req.body);

    // Voir CODE_ACTION_TEST_NON_REALISE ci-dessus : seul ce codeAction précis peut faire passer un
    // rendez-vous à 'absent' via cette route générique.
    if (statutRendezvous === 'absent' && codeAction !== CODE_ACTION_TEST_NON_REALISE) {
      return res.status(403).json({
        erreur: "Ce statut de rendez-vous ne peut être appliqué que via l'action « Test non réalisé » (NSPP).",
      });
    }

    // Statut AVANT la transition — lu seulement pour ce codeAction précis (pas de requête
    // supplémentaire pour toutes les autres transitions) : sert de garde-fou pour l'email
    // "Formation validée" ci-dessous, voir le commentaire d'en-tête de ce fichier.
    let dossierAvant = null;
    if (codeAction === CODE_ACTION_FORMATION_VALIDEE) {
      const bdAvant = await obtenirKnex();
      dossierAvant = await dossierRepository.trouverDossierAvecStatutParId(bdAvant, req.entite.id, dossierId);
    }

    // rendezvousId présent : ferme ce rendez-vous ET applique la transition en une seule
    // transaction (voir clotureRendezvousAvecTransitionService.js) — sinon, comportement inchangé
    // (transition seule, comme avant cet ajout).
    const resultat = rendezvousId
      ? await cloturerRendezvousAvecTransition(req.entite, {
          dossierId,
          rendezvousId,
          statutRendezvous,
          motifCodeRendezvous,
          transitions: [{ codeAction, motifCode, commentaire }],
          utilisateurId: req.utilisateur.id,
          roleCode: rolesDe(req.utilisateur),
        })
      : await workflowEngine.appliquerTransition(req.entite, {
          dossierId,
          codeAction,
          motifCode,
          commentaire,
          utilisateurId: req.utilisateur.id,
          roleCode: rolesDe(req.utilisateur),
        });

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: `dossier_transition_${codeAction}`,
      tableCible: 'historique_statuts',
      cibleId: dossierId,
      donnees: { dossierId, codeAction, motifCode, commentaire },
      adresseIp: req.ip,
    });

    // Email candidat "Formation validée" — voir le commentaire d'en-tête de ce fichier pour le
    // détail du garde-fou (codeAction + statut d'origine). Attendu (comme envoyerInvitationTest
    // pour la convocation de test) mais jamais capable de faire échouer cette route : la fonction
    // elle-même ne lève jamais (voir notificationFormationValideeService.js), le .catch()
    // ci-dessous n'est qu'un filet supplémentaire — la transition ci-dessus a de toute façon déjà
    // été appliquée et actée à ce stade, quoi qu'il arrive à cet envoi.
    if (codeAction === CODE_ACTION_FORMATION_VALIDEE && dossierAvant?.statut_code === STATUT_ORIGINE_FORMATION_VALIDEE) {
      await envoyerEmailFormationValidee(req.entite, dossierId).catch((erreur) => {
        console.error(`Échec de l'envoi de l'email "Formation validée" pour le dossier "${dossierId}" :`, erreur.message);
      });
    }

    // E-mail « candidature non retenue » (invalider_test / invalider_formation) : après
    // l'enregistrement de la transition, jamais bloquant (le service ne lève pas).
    await envoyerEmailSiTransitionNonRetenu(req.entite, { codeAction, dossierId, utilisateurId: req.utilisateur.id });

    if (rendezvousId) {
      // Journalisé séparément (même patron que PATCH /rendezvous/:id, rendezvous.routes.js) :
      // action distincte sur une table distincte, traçable indépendamment de la transition dossier
      // ci-dessus même si les deux ont été appliquées atomiquement.
      await journalAudit.enregistrerAction(bd, {
        utilisateurId: req.utilisateur.id,
        entiteId: req.entite.id,
        action: `rendezvous_statut_${statutRendezvous}`,
        tableCible: 'rendezvous',
        cibleId: rendezvousId,
        donnees: { dossierId, statut: statutRendezvous, motifCode: motifCodeRendezvous },
        adresseIp: req.ip,
      });
    }

    res.status(201).json(resultat);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof ErreurRendezvousDossierClos) {
      return res.status(409).json({ erreur: erreur.message });
    }
    if (erreur instanceof workflowEngine.ErreurTransitionInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurInformationsPiecesNonConfirmees) {
      return res.status(409).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// Bloc 2 : supprime l'événement Outlook de chaque rendez-vous neutralisé par
// forcerStatut qui en possédait un — APRÈS la validation de la transaction forcerStatut (jamais dans
// la même transaction Neon qu'un appel réseau externe, même principe que rendezvousService.
// creerRendezvous plus haut dans ce projet). Exportée en plus de `router` (voir en bas de fichier) :
// ce projet n'a aucune convention de test au niveau route/HTTP (supertest ou équivalent), cette
// fonction reste donc directement testable en l'appelant telle quelle, sans monter Express.
//
// Try/catch PAR rendez-vous, jamais un seul englobant : un échec Graph sur l'un ne doit jamais
// empêcher la suppression des suivants, ni faire échouer la réponse HTTP (le forçage est déjà acté
// en base à ce stade). `rendezvous.outlookEventId`/`rendezvous.formateurId` viennent de
// workflowEngine.forcerStatut (lui-même depuis rendezvousRepository.
// neutraliserRendezvousActifsDossier) — un rendez-vous sans formateur assigné ou sans événement
// connu (ex. type_rdv jamais synchronisé à Outlook) est silencieusement ignoré, rien à supprimer.
async function supprimerEvenementsOutlookRendezvousNeutralises(entite, { rendezvousNeutralises, utilisateurId, adresseIp }) {
  const bd = await obtenirKnex();
  for (const rendezvous of rendezvousNeutralises) {
    if (!rendezvous.outlookEventId || !rendezvous.formateurId) continue;
    try {
      // Boîte où l'événement a été CRÉÉ (outlook_calendrier, migration 072, correctif 2026-10-01) ;
      // repli sur l'ancienne résolution seulement pour une ligne que la migration n'aurait pas remplie.
      let emailCalendrier = rendezvous.outlookCalendrier ?? null;
      if (!emailCalendrier) {
        const formateur = await utilisateurRepository.trouverUtilisateurParId(bd, entite.id, rendezvous.formateurId);
        if (!formateur) continue;
        emailCalendrier = graphCalendarService.resoudreCalendrierPourUtilisateur(formateur);
      }
      await graphCalendarService.supprimerEvenement(emailCalendrier, rendezvous.outlookEventId);
    } catch (erreur) {
      console.error(
        `Échec de la suppression de l'événement Outlook ${rendezvous.outlookEventId} du rendez-vous ` +
          `${rendezvous.id} (forçage de statut) :`,
        erreur.message,
      );
      // Action dédiée (demande explicite) : distincte de 'rendezvous_neutralise_force' — celle-ci
      // trace spécifiquement l'ÉCHEC de nettoyage Outlook, jamais mélangée à la neutralisation
      // elle-même (déjà actée en base, réussie, indépendamment de ce nettoyage best-effort).
      await journalAudit.enregistrerAction(bd, {
        utilisateurId,
        entiteId: entite.id,
        action: 'rendezvous_suppression_outlook_echec',
        tableCible: 'rendezvous',
        cibleId: rendezvous.id,
        donnees: { outlookEventId: rendezvous.outlookEventId, erreur: erreur.message },
        adresseIp,
      });
    }
  }
}

// POST /api/dossiers/:dossierId/transitions/forcer-statut — place le dossier sur N'IMPORTE QUEL
// statut existant de l'entité, indépendamment du statut courant et sans passer par
// `transitions_statut` (voir workflowEngine.forcerStatut) — réservé à Admin, Planning et RH
// (forcerStatut, permissions.js). Distinct de POST / ci-dessus : jamais de codeAction ici, seulement le
// code du statut cible choisi librement (onglet "Dossier" de la fiche, voir Validation.jsx).
router.post('/forcer-statut', requirePermission('forcerStatut'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const { statutCode, commentaire, dateEmbauche } = forcerStatutBodySchema.parse(req.body);

    const resultat = await workflowEngine.forcerStatut(req.entite, {
      dossierId,
      statutCode,
      commentaire,
      dateEmbauche,
      utilisateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
    });

    const bd = await obtenirKnex();
    // Action dédiée 'changement_statut_force', distincte de 'dossier_transition_<codeAction>'
    // ci-dessus (demande explicite, pour repérer ces changements sans repasser par le parcours
    // normal dans le journal d'audit) — ancien/nouveau statut + commentaire + admin auteur
    // (utilisateurId ci-dessous) systématiquement tracés. `dateEmbauche` ajoutée
    // — toujours `undefined` pour un forçage vers un autre statut qu'"embauche" (Zod l'accepte
    // absente), jamais une valeur devinée.
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'changement_statut_force',
      tableCible: 'historique_statuts',
      cibleId: dossierId,
      donnees: {
        dossierId,
        statutAvant: resultat.statutAvantCode,
        statutApres: resultat.statutApresCode,
        commentaire,
        dateEmbauche,
        roleCode: rolesDe(req.utilisateur),
      },
      adresseIp: req.ip,
    });

    // Un rendez-vous par entrée (audit 2026-09-09, dossier #127) — workflowEngine.forcerStatut
    // neutralise désormais TOUJOURS tout rendez-vous encore actif du dossier (voir son commentaire),
    // jamais journalisé jusqu'ici : même patron que 'rendezvous_statut_<statut>' ci-dessus (POST /,
    // rendezvousId fourni), une action distincte par rendez-vous plutôt qu'une seule entrée agrégée,
    // pour rester cohérent avec le reste du journal d'audit (une ligne = un changement d'état d'UNE
    // ressource). Vide (aucune écriture) si le dossier n'avait aucun rendez-vous actif — comportement
    // silencieux déjà en place côté neutraliserRendezvousActifsDossier.
    //
    // `donnees` enrichi : statutRendezvousAvant/statutRendezvousApres +
    // motifCode s'ajoutent à statutAvant/statutApres du DOSSIER déjà présents — le rendez-vous passe
    // désormais à 'annule' (plus 'remplace', voir workflowEngine.forcerStatut) avec un motif
    // exploitable. Entrées EXISTANTES jamais réécrites : uniquement les nouvelles, à partir de ce
    // correctif.
    for (const rendezvous of resultat.rendezvousNeutralises) {
      await journalAudit.enregistrerAction(bd, {
        utilisateurId: req.utilisateur.id,
        entiteId: req.entite.id,
        action: 'rendezvous_neutralise_force',
        tableCible: 'rendezvous',
        cibleId: rendezvous.id,
        donnees: {
          dossierId,
          statutAvant: resultat.statutAvantCode,
          statutApres: resultat.statutApresCode,
          statutRendezvousAvant: rendezvous.statutAvant,
          statutRendezvousApres: 'annule',
          motifCode: resultat.motifNeutralisationCode,
        },
        adresseIp: req.ip,
      });
    }

    // Suppression Outlook (bloc 2, B4) — APRÈS la validation de la transaction forcerStatut,
    // best-effort, jamais bloquant pour la réponse (voir supprimerEvenementsOutlookRendezvousNeutralises
    // ci-dessus pour le détail try/catch par rendez-vous).
    await supprimerEvenementsOutlookRendezvousNeutralises(req.entite, {
      rendezvousNeutralises: resultat.rendezvousNeutralises,
      utilisateurId: req.utilisateur.id,
      adresseIp: req.ip,
    });

    res.status(201).json(resultat);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof workflowEngine.ErreurTransitionInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurInformationsPiecesNonConfirmees) {
      return res.status(409).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// POST /api/dossiers/:dossierId/transitions/marquer-embauche — transition dédiée
// valide_pret_embauche -> embauche (voir embaucheService.marquerEmbauche), avec écriture atomique
// de dossiers.date_embauche. Distincte de POST / ci-dessus : dateEmbauche n'a de sens que pour
// cette action précise, pas pour toute transition générique (onglet "Dossier" de la fiche,
// Validation.jsx).
router.post('/marquer-embauche', requirePermission('marquerEmbauche'), async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const { commentaire, dateEmbauche } = marquerEmbaucheBodySchema.parse(req.body);

    const resultat = await embaucheService.marquerEmbauche(req.entite, {
      dossierId,
      commentaire,
      dateEmbauche,
      utilisateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
    });

    const bd = await obtenirKnex();
    // Action dédiée 'dossier_marque_embauche' (même principe que 'changement_statut_force'
    // ci-dessus) : repérable dans le journal d'audit sans avoir à filtrer sur
    // 'dossier_transition_marquer_embauche' générique — commentaire ET date d'embauche tracés.
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'dossier_marque_embauche',
      tableCible: 'historique_statuts',
      cibleId: dossierId,
      donnees: { dossierId, commentaire, dateEmbauche },
      adresseIp: req.ip,
    });

    res.status(201).json(resultat);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof workflowEngine.ErreurTransitionInvalide) {
      return res.status(400).json({ erreur: erreur.message });
    }
    if (erreur instanceof ErreurInformationsPiecesNonConfirmees) {
      return res.status(409).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// POST /api/dossiers/:dossierId/transitions/blacklister — blacklistage depuis n'importe quel statut,
// tout le back-office (permission blacklister). Catégorie de motif + commentaire factuel obligatoires ;
// note du dossier, historique et journal d'audit écrits atomiquement (blacklistService). Aucun
// rendez-vous n'est refermé : l'agent en est prévenu côté fiche et décide lui-même.
// Corps volontairement permissif : le service valide catégorie et commentaire et renvoie un message
// explicite (400) que l'interface affiche tel quel.
const blacklisterBodySchema = z.object({
  motifCode: z.string().optional(),
  commentaire: z.string().optional(),
});
const retirerBlacklistBodySchema = z.object({ commentaire: z.string().optional() });

function repondreErreurBlacklist(erreur, res, next) {
  if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
  if (erreur instanceof blacklistService.ErreurBlacklist) return res.status(erreur.statutHttp).json({ erreur: erreur.message });
  return next(erreur);
}

// GET /api/dossiers/:dossierId/transitions/blacklister/motifs — catégories de la fenêtre « Refus définitif »
// (permission blacklister : la route générique de motifs est fermée au Formateur et à l'Inspecteur).
router.get('/blacklister/motifs', requirePermission('blacklister'), async (req, res, next) => {
  try {
    res.json(await workflowEngine.listerMotifsPourAction(req.entite, blacklistService.CATEGORIE_MOTIF_BLACKLIST));
  } catch (erreur) {
    next(erreur);
  }
});

// Rôle vérifié par le service (message explicite), comme pour le retrait.
router.post('/blacklister', async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const { motifCode, commentaire } = blacklisterBodySchema.parse(req.body);
    const resultat = await blacklistService.blacklister(req.entite, {
      dossierId,
      motifCode,
      commentaire,
      utilisateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
      adresseIp: req.ip,
    });
    res.status(201).json(resultat);
  } catch (erreur) {
    repondreErreurBlacklist(erreur, res, next);
  }
});

// Pas de requirePermission ici : le service refuse tout rôle autre qu'Admin avec un message explicite.
router.post('/retirer-blacklist', async (req, res, next) => {
  try {
    const dossierId = idPositifSchema.parse(req.params.dossierId);
    const { commentaire } = retirerBlacklistBodySchema.parse(req.body);
    const resultat = await blacklistService.retirerDeLaBlacklist(req.entite, {
      dossierId,
      commentaire,
      utilisateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
      adresseIp: req.ip,
    });
    res.status(201).json(resultat);
  } catch (erreur) {
    repondreErreurBlacklist(erreur, res, next);
  }
});

module.exports = router;
// Attachée sur l'objet router (une fonction Express est un objet, une propriété en plus ne gêne
// jamais son usage comme middleware) — voir le commentaire de la fonction elle-même, aucune
// convention de test HTTP dans ce projet, elle reste testée directement ainsi.
module.exports.supprimerEvenementsOutlookRendezvousNeutralises = supprimerEvenementsOutlookRendezvousNeutralises;
// Permet au test (dossiers.routes.test.js) de vérifier que l'Inspecteur GARDE bien cet accès
// générique (audit 2026-09-26, retrait de son accès à "Suivi des formations" — cette garde-ci,
// commune à TOUTES les transitions, n'est PAS concernée : la restriction fine se joue en base,
// table transition_roles, voir backend/scripts/retirerInspecteurTransitionsFormation.js).
