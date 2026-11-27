const { Router } = require('express');
const { rolesDe } = require('../../core/auth/permissions');
const { z } = require('zod');
const evaluationEngine = require('../../core/evaluation/evaluationEngine');
const { ErreurInformationsPiecesNonConfirmees } = require('../../core/dossier/informationsPiecesService');
const journalAudit = require('../../core/audit/journalAudit');
const { obtenirKnex } = require('../../db/knex');
const { requireAuth } = require('../middlewares/auth.middleware');
const { ROLES } = require('../../core/auth/rbac');
const { requirePermission } = require('../middlewares/rbac.middleware');

// Monté sur '/api/evaluations' (voir app.js) — top-level, pas nichée sous '/api/dossiers/:id'
// comme pieces/relances/rendezvous : le point d'entrée du formateur est sa propre liste de
// rendez-vous de test à évaluer (potentiellement répartis sur plusieurs dossiers), pas un
// dossier particulier.
const router = Router();

// Évaluation du test (CLAUDE.md, section Rôles : "Formateur ... évalue les candidats, valide/
// invalide le test") — admin inclus par cohérence avec son rôle de gestion globale, comme
// partout ailleurs dans le projet. INSPECTEUR : même accès que FORMATEUR, mais pour les postes
// bureau (voir evaluationEngine.js, scope procédural — rbac.js pour le détail de cette décision).

router.use(requireAuth);
router.use(requirePermission('evaluation'));

const idPositifSchema = z.coerce.number().int().positive();

// posteCode volontairement libre ici (pas un enum figé) : les postes viennent de la config du
// formulaire d'inscription (BlocDisponibilites.jsx), propre à chaque entité — un code qui ne
// correspond à aucun poste déclaré pour ce dossier est rejeté par evaluationEngine (résolution
// serveur), pas ici (voir Modularité, CLAUDE.md).
const posteCodeSchema = z.string().trim().min(1).optional();

// Un bloc = un questionnaire empilé pour un poste sélectionné (voir GrilleEvaluation.jsx) — les
// codes de question/item ne sont volontairement pas figés ici : ils viennent du questionnaire
// résolu pour CE poste (voir questionnaires_evaluation/questions_evaluation, migration 037),
// configurable par entité — un code inconnu ou une grille incomplète est rejetée par
// evaluationEngine, pas ici (voir Modularité, CLAUDE.md), poste par poste.
const blocReponsesSchema = z.object({
  posteCode: posteCodeSchema,
  reponses: z
    .array(
      z.object({
        questionCode: z.string().trim().min(1),
        questionItemCode: z.string().trim().min(1).optional(),
        valeur: z.string().trim().min(0),
      }),
    )
    .min(1),
});

const evaluationBodySchema = z.object({
  rendezvousId: idPositifSchema,
  resultatGlobal: z.enum(['valide', 'invalide']),
  // Sans objet si resultatGlobal vaut 'invalide' — la présence/validité pour un verdict positif
  // est revérifiée par evaluationEngine, pas ici (voir Modularité, CLAUDE.md : ce schéma ne fait
  // que la forme, jamais la règle métier).
  orientation: z.enum(['envoi_formation', 'pret_embauche']).optional(),
  commentaire: z.string().trim().min(1),
  // Un seul verdict global (ci-dessus) pour l'ensemble des blocs — la résolution/dédup des postes
  // et la validation de chaque bloc contre son propre questionnaire sont revérifiées par
  // evaluationEngine.enregistrerEvaluation, pas ici.
  blocs: z.array(blocReponsesSchema).min(1),
});

// Filtres des vues Admin "Vue Formateur"/"Vue Inspecteur" — `secteur`
// (hotellerie | tertiaire) et `formateurId`, lus et validés UNIQUEMENT pour l'Admin : pour tout
// autre rôle ils ne sont même pas parsés (ignorés, jamais de 400 sur une valeur qu'on n'utiliserait
// de toute façon pas), et evaluationEngine.filtresEvaluationsParRole les ignore une seconde fois.
const filtresAdminSchema = z.object({
  secteur: z.enum(Object.keys(evaluationEngine.TYPE_POSTE_PAR_SECTEUR)).optional(),
  formateurId: idPositifSchema.optional(),
});

function lireFiltresAdmin(req) {
  if (req.utilisateur.roleCode !== ROLES.ADMIN) return {};
  const { secteur, formateurId } = filtresAdminSchema.parse(req.query);
  return { secteur, formateurIdDemande: formateurId };
}

function repondreErreurValidation(res, erreurZod) {
  res.status(400).json({ erreur: 'Données invalides.', details: erreurZod.flatten() });
}

// GET /api/evaluations/questionnaire — questions+items du questionnaire résolu pour le poste
// donné (repli générique si absent, voir evaluationEngine.listerQuestionnaire). rendezvousId
// obligatoire : sert à vérifier que ce formateur a bien accès à ce rendez-vous et que le
// posteCode demandé correspond réellement au dossier concerné, pas un paramètre libre.
router.get('/questionnaire', async (req, res, next) => {
  try {
    const { rendezvousId, posteCode } = z
      .object({ rendezvousId: idPositifSchema, posteCode: posteCodeSchema })
      .parse(req.query);

    const questions = await evaluationEngine.listerQuestionnaire(req.entite, {
      rendezvousId,
      formateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
      posteCode,
    });
    res.json(questions);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// GET /api/evaluations/a-faire — rendez-vous de test à évaluer. formateurId vient toujours de la
// session (req.utilisateur.id), jamais d'un paramètre de requête. Formateur : ne voit que ses
// propres évaluations à faire. Admin (audit RBAC 2026-08-31, corrige le comportement précédent où
// cet écran restait vide pour ce rôle) et Inspecteur : voient TOUTES les
// évaluations à faire, tous formateurs/inspecteurs confondus — voir
// evaluationEngine.listerRendezvousAEvaluer, qui ignore formateurId quand roleCode === 'admin' ou
// 'inspecteur'.
router.get('/a-faire', async (req, res, next) => {
  try {
    const rendezvous = await evaluationEngine.listerRendezvousAEvaluer(
      req.entite,
      req.utilisateur.id,
      rolesDe(req.utilisateur),
      lireFiltresAdmin(req),
    );
    res.json(rendezvous);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// POST /api/evaluations/:rendezvousId/presence — marque la présence constatée du candidat, LE
// JOUR MÊME (bouton "Présent(e)", ListeEvaluationsAFaire.jsx, audit 2026-09-09) — voir
// evaluationEngine.marquerPresenceConfirmee : n'écrit que rendezvous.date_presence_confirmee,
// jamais rendezvous.statut ni dossiers.statut_id, le badge affiché ne change pas suite à cet
// appel. Seul effet réel : exclut ce rendez-vous de la bascule automatique "Test non réalisé"
// même une fois le délai de grâce de 24h dépassé.
router.post('/:rendezvousId/presence', async (req, res, next) => {
  try {
    const { rendezvousId } = z.object({ rendezvousId: idPositifSchema }).parse(req.params);
    const rendezvous = await evaluationEngine.marquerPresenceConfirmee(req.entite, {
      rendezvousId,
      formateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
    });

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'rendezvous_presence_confirmee',
      tableCible: 'rendezvous',
      cibleId: rendezvousId,
      donnees: { rendezvousId },
      adresseIp: req.ip,
    });

    res.json(rendezvous);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// creneau (audit 2026-09-17, filtre "Créneaux souhaités" de HistoriqueEvaluations.jsx) :
// volontairement pas un z.enum figé ici — les codes viennent du bloc "disponibilites" du
// formulaire d'inscription (BlocDisponibilites.jsx), un code qui ne correspond à rien de réel ne
// filtre simplement aucune ligne côté evaluationRepository (whereRaw paramétré, aucun risque
// d'injection), pas rejeté ici (voir Modularité, CLAUDE.md).
// `creneau` et `jours` : listes séparées par des virgules (un seul choix = une valeur) ; à
// l'intérieur d'une liste, au moins un choix doit correspondre. Jours : liste fermée.
const JOURS_SEMAINE = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const listeSeparee = (schemaElement) =>
  z
    .string()
    .optional()
    .transform((valeur) => (valeur ?? '').split(',').map((element) => element.trim()).filter(Boolean))
    .pipe(z.array(schemaElement));
const historiqueQuerySchema = z.object({
  creneau: listeSeparee(z.string().min(1)),
  jours: listeSeparee(z.enum(JOURS_SEMAINE)),
});

// GET /api/evaluations/historique — évaluations déjà soumises. formateurId vient toujours de la
// session, même principe que /a-faire ci-dessus. Formateur : ne voit que ses propres évaluations.
// Inspecteur (audit 2026-09-17, même repli que /a-faire) : voit TOUTES les évaluations du secteur
// bureau, tous Inspecteurs confondus — voir evaluationEngine.listerHistorique, qui ignore
// formateurId quand roleCode === 'inspecteur'.
router.get('/historique', async (req, res, next) => {
  try {
    const { creneau, jours } = historiqueQuerySchema.parse(req.query);
    const historique = await evaluationEngine.listerHistorique(
      req.entite,
      req.utilisateur.id,
      rolesDe(req.utilisateur),
      creneau.length > 0 ? creneau : null,
      { ...lireFiltresAdmin(req), jours: jours.length > 0 ? jours : null },
    );
    res.json(historique);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// GET /api/evaluations/historique/creneaux — valeurs de "Créneaux souhaités" réellement présentes
// dans l'historique visible par l'utilisateur connecté (même périmètre rôle/secteur que
// /historique ci-dessus, filtre creneau lui-même exclu) — alimente le select "Créneaux souhaités"
// (voir HistoriqueEvaluations.jsx), jamais une liste figée. Déclarée AVANT /historique/:id
// ci-dessous : Express matche les routes dans l'ordre d'enregistrement, "creneaux" serait sinon
// intercepté par le paramètre positionnel :id (et rejeté en 400 par idPositifSchema, un nombre
// attendu).
router.get('/historique/creneaux', async (req, res, next) => {
  try {
    const creneaux = await evaluationEngine.listerCreneauxDisponibles(
      req.entite,
      req.utilisateur.id,
      rolesDe(req.utilisateur),
      lireFiltresAdmin(req),
    );
    res.json(creneaux);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// GET /api/evaluations/historique/:id — détail en lecture seule d'une évaluation déjà soumise
// (voir DetailEvaluation.jsx) ; l'appartenance au formateur connecté est revérifiée côté serveur
// (evaluationEngine.obtenirDetailEvaluation), jamais de confiance dans le fait que l'id apparaît
// dans SA propre liste côté front.
router.get('/historique/:id', async (req, res, next) => {
  try {
    const { id: evaluationId } = z.object({ id: idPositifSchema }).parse(req.params);
    const detail = await evaluationEngine.obtenirDetailEvaluation(req.entite, {
      evaluationId,
      formateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
    });
    res.json(detail);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// POST /api/evaluations — enregistre une évaluation complète (un ou plusieurs blocs de
// questionnaire empilés, un par poste) pour un rendez-vous de test.
router.post('/', async (req, res, next) => {
  try {
    const { rendezvousId, resultatGlobal, orientation, commentaire, blocs } = evaluationBodySchema.parse(req.body);

    const resultat = await evaluationEngine.enregistrerEvaluation(req.entite, {
      rendezvousId,
      formateurId: req.utilisateur.id,
      roleCode: rolesDe(req.utilisateur),
      resultatGlobal,
      orientation,
      commentaire,
      blocs,
    });

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: `evaluation_${resultatGlobal}`,
      tableCible: 'evaluations',
      cibleId: resultat.evaluationId,
      // Postes bruts tels que soumis par le client (pas la résolution serveur) — même principe
      // qu'avant l'empilement multi-poste, où posteCode brut était déjà loggé tel quel.
      donnees: { rendezvousId, resultatGlobal, orientation, postesCodes: blocs.map((bloc) => bloc.posteCode ?? null) },
      adresseIp: req.ip,
    });

    res.status(201).json(resultat);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    // Évaluation incompatible avec le secteur du dossier (ex. dossier Tertiaire orienté en
    // formation, audit 2026-09-29) : message métier explicite, jamais le 500 générique.
    if (erreur instanceof evaluationEngine.ErreurParcoursEvaluation) {
      return res.status(400).json({ erreur: erreur.message });
    }
    // Verdict positif refusé : pièce d'identité ou RIB seulement reportés (rien n'est écrit).
    if (erreur instanceof ErreurInformationsPiecesNonConfirmees) {
      return res.status(409).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

module.exports = router;
