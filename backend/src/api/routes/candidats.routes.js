const { Router } = require('express');
const { rolesDe } = require('../../core/auth/permissions');
const { z } = require('zod');
const {
  inscrireCandidat,
  verifierDisponibilite,
  ErreurInscriptionConflit,
} = require('../../core/dossier/dossierService');
const dossierService = require('../../core/dossier/dossierService');
const formulaireService = require('../../core/formulaire/formulaireService');
const { limiteurVerificationDisponibilite } = require('../middlewares/rateLimiter');
const journalAudit = require('../../core/audit/journalAudit');
const { obtenirKnex } = require('../../db/knex');
const { requireAuth } = require('../middlewares/auth.middleware');
const { requirePermission } = require('../middlewares/rbac.middleware');
const entiteDpae = require('../../core/dpae/entiteDpae');
const { ENTITES } = require('../../core/auth/rbac');

const router = Router();


// GET /api/candidats/formulaire-config — blocs actifs/ordre du formulaire d'inscription pour
// l'entité résolue par sous-domaine (req.entite, voir entiteContext). Aucune authentification
// requise, même frontière que POST /api/candidats ci-dessous : c'est cet appel qui permet à
// InscriptionTablette.jsx de ne plus dépendre d'une config figée pour ACCECIT (voir Modularité,
// CLAUDE.md) — une autre entité obtient ici sa propre liste sans changement de code.
router.get('/formulaire-config', async (req, res, next) => {
  try {
    const blocs = await formulaireService.obtenirConfigurationFormulaire(req.entite);
    res.json(blocs);
  } catch (erreur) {
    next(erreur);
  }
});

// GET /api/candidats/recherche — autocomplétion "nom du salarié" du module Demandes DPAE
// (RechercheCandidatSalarie.jsx). Authentifiée (contrairement aux deux routes ci-dessus) : liste
// nom/prénom de candidats existants, une donnée personnelle qu'un visiteur non connecté (le
// candidat sur la tablette d'inscription) n'a aucune raison de pouvoir interroger.
router.get('/recherche', requireAuth, requirePermission('rechercheCandidats'), async (req, res, next) => {
  try {
    const texte = typeof req.query.q === 'string' ? req.query.q : '';
    // Planning Tertiaire et Formateur Tertiaire ne retrouvent que les candidats du Tertiaire.
    const typePoste = entiteDpae.entiteDuRole(rolesDe(req.utilisateur), 'rechercheCandidats') === ENTITES.TERTIAIRE ? 'bureau' : null;
    const candidats = await dossierService.rechercherCandidats(req.entite, texte, { typePoste });
    res.json(candidats);
  } catch (erreur) {
    next(erreur);
  }
});

// POST /api/candidats — inscription d'un candidat à l'accueil (tablette). Aucune
// authentification requise : c'est le candidat lui-même qui saisit ses données, avant la
// vérification des pièces justificatives par l'accueil (étape suivante du parcours).
router.post('/', async (req, res, next) => {
  try {
    const { candidatId, dossierId } = await inscrireCandidat(req.entite, req.body);
    console.log(`Inscription réussie : candidat ${candidatId}, dossier ${dossierId} (entité ${req.entite.code}).`);

    // Seul point d'écriture du parcours dossier qui n'appelait jamais journalAudit jusqu'ici
    // (audit 2026-08-24, rafraîchissement automatique du back-office) — utilisateurId=null car
    // c'est le candidat lui-même qui s'inscrit, sans session (voir commentaire de route
    // ci-dessus), même convention que journalAudit.js pour une action sans utilisateur identifié.
    // Même patron que notes.routes.js/pieces.routes.js/rendezvous.routes.js : l'appel vit dans la
    // route, jamais dans dossierService.js (qui reste agnostique de la traçabilité RGPD).
    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: null,
      entiteId: req.entite.id,
      action: 'dossier_inscription_creation',
      tableCible: 'dossiers',
      cibleId: dossierId,
      donnees: { candidatId },
      adresseIp: req.ip,
    });

    res.status(201).json({ candidatId, dossierId });
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      console.warn('Inscription rejetée (données invalides) :', JSON.stringify(erreur.flatten()));
      return res.status(400).json({ erreur: 'Données invalides.', details: erreur.flatten() });
    }
    // NIR ou email déjà utilisé par un autre dossier de cette entité — donnée valide mais en
    // conflit, distinct d'une erreur de validation (400) ou d'une erreur serveur générique (500).
    if (erreur instanceof ErreurInscriptionConflit) {
      console.warn(`Inscription rejetée (conflit ${erreur.champ}), entité ${req.entite.code}.`);
      return res.status(409).json({ erreur: erreur.message, champ: erreur.champ });
    }
    next(erreur);
  }
});

const disponibiliteSchema = z.object({
  champ: z.enum(['nir', 'email']),
  valeur: z.string().trim().min(1),
});

// POST /api/candidats/disponibilite — vérification ponctuelle d'unicité (NIR ou email), appelée
// au blur du champ concerné avant la soumission finale (voir BlocInfosPerso.jsx/
// BlocCoordonnees.jsx côté front). Ne renvoie qu'un booléen, jamais l'identité du dossier en
// conflit. En POST plutôt qu'en GET : une valeur (potentiellement un NIR) en query string finirait
// en clair dans les logs d'accès (voir le middleware de log dans app.js, qui journalise
// req.originalUrl).
router.post('/disponibilite', limiteurVerificationDisponibilite, async (req, res, next) => {
  try {
    const { champ, valeur } = disponibiliteSchema.parse(req.body);
    const disponible = await verifierDisponibilite(req.entite, champ, valeur);
    res.json({ disponible });
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: 'Requête invalide.' });
    }
    next(erreur);
  }
});

module.exports = router;
