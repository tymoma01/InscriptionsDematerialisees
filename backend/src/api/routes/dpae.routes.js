const { Router } = require('express');
const { z } = require('zod');
// archiver@8 : ESM pur, constructeur ZipArchive — même import que l'export ZIP des pièces
// (pieces.routes.js, voir son commentaire).
const { ZipArchive } = require('archiver');
const demandeDpaeService = require('../../core/dpae/demandeDpaeService');
const pegaseSalarieService = require('../../integrations/pegase/pegaseSalarieService');
const pegaseVerificationService = require('../../integrations/pegase/pegaseVerificationService');
const notesDemandeDpaeService = require('../../core/dpae/notesDemandeDpaeService');
const tableauDeBordDpaeService = require('../../core/dpae/tableauDeBordDpaeService');
const pdfDemandeDpae = require('../../core/dpae/pdfDemandeDpae');
const statutsDpae = require('../../core/dpae/statutsDpae');
const echelonsDpae = require('../../core/dpae/echelonsDpae');
const entiteDpae = require('../../core/dpae/entiteDpae');
const formulaireTertiaire = require('../../core/dpae/formulaireTertiaire');
const { ENTITES } = require('../../core/auth/rbac');
const journalAudit = require('../../core/audit/journalAudit');
const { obtenirKnex } = require('../../db/knex');
const { requireAuth } = require('../middlewares/auth.middleware');
const { requirePermission } = require('../middlewares/rbac.middleware');

// Monté sur '/api/dpae' (voir app.js) — module spécifique à ACCECIT (voir Modularité, CLAUDE.md :
// pas de moteur générique configurable par entité ici, décision actée avec l'utilisateur).
const router = Router();

router.use(requireAuth);

const idPositifSchema = z.coerce.number().int().positive();

// Un <select> non renseigné (DemandeDpae.jsx) envoie '' plutôt que d'omettre le champ — z.enum
// seul rejetterait cette chaîne vide comme valeur invalide (elle n'appartient pas à l'énumération)
// au lieu de la traiter comme "non renseigné" : ce préprocesseur convertit '' en undefined avant
// validation, pour que .optional() s'applique réellement.
function enumOptionnel(valeurs) {
  return z.preprocess((valeur) => (valeur === '' ? undefined : valeur), z.enum(valeurs).optional());
}

// Semaine type : jours connus, sans doublon, horaires « HH:MM » (ou vides), et — pour un jour travaillé
// — la LISTE des identifiants de ses sites d'affectation (siteIds, sans doublon). Que chaque site
// appartienne bien aux sites de la demande, et qu'il y en ait au moins un quand la demande en compte
// plusieurs, est vérifié par verifierReglesDemande. L'ancienne forme à un seul `siteId` est acceptée et
// convertie en liste d'un élément.
// Ancienne forme d'un jour : un seul `siteId` -> `siteIds: [siteId]` (le jour reste lisible et
// modifiable).
function convertirSiteIdUnique(jour) {
  if (!jour || typeof jour !== 'object' || !('siteId' in jour)) return jour;
  const { siteId, ...reste } = jour;
  if (reste.siteIds !== undefined || siteId === '' || siteId === null || siteId === undefined) return reste;
  return { ...reste, siteIds: [siteId] };
}
const JOURS_SEMAINE = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const heureSchema = z.union([z.literal(''), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Heure invalide : format HH:MM attendu.')]).optional();
const siteIdsSchema = z
  .array(idPositifSchema)
  .refine((ids) => new Set(ids).size === ids.length, { message: 'Un même site ne peut pas être sélectionné deux fois pour un jour.' })
  .optional();
// Pause d'un jour travaillé, en minutes entières : de 0 à 4 h par pas de 15 min (les listes du
// formulaire). Absente = 0 (demandes antérieures aux pauses).
const PAUSE_MAX_MINUTES = 240;
const pauseMinutesSchema = z
  .number({ error: 'La pause est invalide.' })
  .int('La pause est invalide.')
  .min(0, 'La pause est invalide.')
  .max(PAUSE_MAX_MINUTES, 'La pause ne peut pas dépasser 4 h.')
  .refine((minutes) => minutes % 15 === 0, { message: 'La pause doit être un multiple de 15 minutes.' })
  .optional();
const jourSemaineSchema = z.preprocess(convertirSiteIdUnique, z.object({
  jour: z.enum(JOURS_SEMAINE),
  statut: z.enum(['travail', 'repos']),
  heureDebut: heureSchema,
  heureFin: heureSchema,
  pauseMinutes: pauseMinutesSchema,
  siteIds: siteIdsSchema,
}));
const semaineTypeSchema = z
  .array(jourSemaineSchema)
  .max(7)
  .refine((jours) => new Set(jours.map((jour) => jour.jour)).size === jours.length, { message: 'Un même jour ne peut figurer qu’une fois dans la semaine type.' });

// Champs d'une demande, SANS les règles croisées : source unique de la création (POST /) et de la
// modification (PUT /:id), qui y ajoutent chacune leurs propres champs (version) et les mêmes
// règles croisées (verifierReglesDemande).
// Heures/mois : entier ou décimal à 2 chiffres au plus, strictement positif, virgule ou point
// acceptés quand la valeur arrive en texte. La colonne est numeric(5,2) : au-delà de 999,99, la base
// refuserait l'écriture, d'où le plafond.
const HEURES_PAR_MOIS_MAX = 999.99;
const FORMAT_HEURES_PAR_MOIS = /^\d+([.,]\d{1,2})?$/;
const MESSAGE_HEURES_PAR_MOIS = 'Les heures/mois doivent être un nombre positif, avec 2 décimales au plus.';
const nombreHeuresParMois = z
  .number({ error: MESSAGE_HEURES_PAR_MOIS })
  .positive(MESSAGE_HEURES_PAR_MOIS)
  .max(HEURES_PAR_MOIS_MAX, MESSAGE_HEURES_PAR_MOIS)
  .refine((nombre) => Math.abs(nombre * 100 - Math.round(nombre * 100)) < 1e-6, { message: MESSAGE_HEURES_PAR_MOIS });
const heuresParMoisSchema = z.preprocess((valeur) => {
  if (valeur === '' || valeur === null) return undefined;
  if (typeof valeur !== 'string') return valeur;
  const texte = valeur.trim();
  return FORMAT_HEURES_PAR_MOIS.test(texte) ? Number(texte.replace(',', '.')) : Number.NaN;
}, nombreHeuresParMois.optional());

const TYPES_CONTRAT = ['cdd', 'cdi', 'avenant'];
const demandeBaseSchema = z.object({
  typeDemande: z.enum([
    'nouvelle_embauche',
    'prolongation',
    'ajout_retrait_jours',
    'passage_cdi',
    'changement_horaires_affectation',
  ]),
  salarieNom: z.string().trim().min(1),
  salariePrenom: z.string().trim().min(1),
  salarieTelephone: z.string().trim().optional(),
  // Obligatoire : aucune valeur par défaut, le demandeur doit répondre Oui ou Non.
  salarieDejaEmploye: z.boolean({ error: 'Indiquez si le salarié a déjà travaillé chez nous.' }),
  candidatId: idPositifSchema.optional(),
  // Ancien champ texte libre "Site d'affectation" (colonne `hotel`, migration 068) — REMPLACÉ le
  // 2026-09-29 par sitesAffectationIds ci-dessous (référentiel, migration 069). Plus envoyé par le
  // formulaire ; toléré s'il est fourni (facultatif), la colonne restant en base pour les demandes
  // antérieures, dont l'affichage retombe dessus (voir DetailDemandeDpae.jsx).
  hotel: z.string().trim().optional(),
  // Site(s) d'affectation : liste OBLIGATOIRE d'ids du référentiel
  // `sites_affectation`, au moins un, sans doublon. Absente -> même refus qu'une liste vide
  // (preprocess). L'existence, l'état actif et l'appartenance à l'entité de chaque id sont vérifiés
  // par demandeDpaeService.creerEtEnvoyer, dans la transaction qui enregistre la demande.
  sitesAffectationIds: z.preprocess(
    (valeur) => valeur ?? [],
    z
      .array(idPositifSchema)
      .min(1, "Au moins un site d'affectation est obligatoire.")
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Un même site d'affectation ne peut pas être sélectionné deux fois.",
      }),
  ),
  // Obligatoire. Les champs propres au CDD (motif, dernier jour…) sont exigés pour un CDD par
  // verifierReglesDemande, et retirés pour un CDI par normaliserDemande. Un avenant n'a ni motif ni
  // remplacement ; son dernier jour est facultatif.
  typeContrat: z.preprocess(
    (valeur) => (valeur === '' ? undefined : valeur),
    z.enum(TYPES_CONTRAT, { error: 'Le type de contrat est obligatoire.' }),
  ),
  motifCdd: enumOptionnel(['remplacement_absent', 'surcroit_activite']),
  salarieRemplaceNom: z.string().trim().optional(),
  // Motif d'absence d'un remplacement (demandes du Tertiaire) ; la longueur maximale vient de la configuration.
  motifAbsence: z.string().trim().optional(),
  dateFinAbsence: z.string().trim().optional(),
  raisonSurcroit: z.string().trim().optional(),
  division: enumOptionnel(['hotellerie', 'tertiaire', 'autre']),
  divisionAutre: z.string().trim().optional(),
  poste: z.preprocess((valeur) => valeur ?? '', z.string().trim().min(1, 'Le poste est obligatoire.')),
  posteAutre: z.string().trim().optional(),
  // Obligatoire selon le poste (configuration de l'entité) : voir appliquerEchelon.
  echelon: z.string().trim().optional(),
  // Premier jour : obligatoire pour tous les types de demande (le formulaire l'affiche sans
  // distinction de typeDemande, voir DemandeDpae.jsx) — absent ou vide refusé avec le même
  // message que côté front.
  dateDebut: z.preprocess((valeur) => valeur ?? '', z.string().trim().min(1, 'Le premier jour est obligatoire.')),
  dateFin: z.string().trim().optional(),
  heureArriveeJ1: z.string().trim().optional(),
  heuresParMois: heuresParMoisSchema,
  modificationsDemandees: z.boolean().optional(),
  modificationHoraires: z.boolean().optional(),
  modificationJoursRepos: z.boolean().optional(),
  modificationAffectation: z.boolean().optional(),
  nouvelleAffectation: z.string().trim().optional(),
  typeChangementJours: enumOptionnel(['ajouter', 'retirer']),
  // Forme libre côté back (validée en détail côté front, formulaire) : un tableau de {date,
  // action} — même choix que dossier_donnees_formulaire.donnees, jamais un schéma zod strict par
  // champ imbriqué (voir migration 013 et son commentaire).
  joursConcernes: z.array(z.record(z.string(), z.unknown())).optional(),
  raisonChangementJours: z.string().trim().optional(),
  raisonIdentiqueContrat: enumOptionnel(['oui', 'non', 'ne_sais_pas']),
  semaineType: semaineTypeSchema.optional(),
  horairesDifferentsParJour: z.boolean().optional(),
  autreChoseSignaler: z.string().trim().optional(),
  verifBesoinHotel: z.boolean(),
  verifTousJoursInclus: z.boolean(),
  verifNonPlanification: z.boolean(),
});

const FORMAT_JOUR = /^\d{4}-\d{2}-\d{2}$/;

const enMinutes = (heure) => Number(heure.slice(0, 2)) * 60 + Number(heure.slice(3, 5));

// Règles croisées entre champs, communes à la création et à la modification.
//  - « Nom du salarié remplacé » obligatoire UNIQUEMENT pour un CDD de remplacement (règle croisée,
//    d'où ce contrôle ici plutôt qu'un min(1) sur le champ). La date de fin d'absence reste facultative.
//  - CDD : raison du CDD et dernier jour obligatoires ; le dernier jour ne peut pas précéder le premier.
//  - Semaine type : les sites d'un jour sont des sites de la demande ; avec plusieurs sites, au moins un
//    est obligatoire pour chaque jour travaillé (avec un seul, normaliserDemande l'attribue).
function verifierReglesDemande(demande, ctx) {
  const refuser = (path, message) => ctx.addIssue({ code: 'custom', path, message });

  // Demande du Tertiaire : règles du contrat (CDD, remplacement, dates) propres à son formulaire, contrôlées
  // par formulaireTertiaire.verifierDemandeTertiaire (messages dédiés, pilotés par la configuration).
  const tertiaire = demande.division === 'tertiaire';
  if (!tertiaire && demande.typeContrat === 'cdd') {
    if (!demande.motifCdd) refuser(['motifCdd'], 'La raison du CDD est obligatoire.');
    if (!demande.dateFin) refuser(['dateFin'], 'Le dernier jour est obligatoire pour un CDD.');
    if (demande.motifCdd === 'remplacement_absent' && !demande.salarieRemplaceNom) {
      refuser(['salarieRemplaceNom'], 'Le nom du salarié remplacé est obligatoire pour un CDD de remplacement.');
    }
  }
  // Dates « AAAA-MM-JJ » : la comparaison de chaînes suit l'ordre chronologique. Pour un avenant, le
  // dernier jour est facultatif mais, renseigné, reste soumis à la même règle.
  if (
    !tertiaire &&
    (demande.typeContrat === 'cdd' || demande.typeContrat === 'avenant') &&
    FORMAT_JOUR.test(demande.dateFin ?? '') &&
    FORMAT_JOUR.test(demande.dateDebut) &&
    demande.dateFin < demande.dateDebut
  ) {
    refuser(['dateFin'], 'Le dernier jour ne peut pas précéder le premier jour.');
  }

  const sitesIds = demande.sitesAffectationIds ?? [];
  (demande.semaineType ?? []).forEach((jour, index) => {
    if (jour.statut !== 'travail') return;
    if (jour.pauseMinutes > 0 && jour.heureDebut && jour.heureFin) {
      const debut = enMinutes(jour.heureDebut);
      const fin = enMinutes(jour.heureFin);
      // Une fin avant le début désigne une journée qui passe minuit.
      const duree = fin > debut ? fin - debut : fin - debut + 24 * 60;
      if (jour.pauseMinutes >= duree) refuser(['semaineType', index, 'pauseMinutes'], 'La pause doit être inférieure à la durée de la journée.');
    }
    const sitesDuJour = jour.siteIds ?? [];
    if (sitesDuJour.some((id) => !sitesIds.includes(id))) {
      refuser(['semaineType', index, 'siteIds'], 'Les sites d’un jour doivent faire partie des sites d’affectation de la demande.');
    } else if (sitesDuJour.length === 0 && sitesIds.length > 1) {
      refuser(['semaineType', index, 'siteIds'], 'Au moins un site est obligatoire pour chaque jour travaillé.');
    }
  });
}

// Forme enregistrée (appliquée par les routes après validation) : pour un CDI, les champs propres au CDD ne sont pas conservés ; dans la semaine
// type, un jour de repos n'a pas de site et, avec un seul site, chaque jour travaillé reçoit ce site (liste).
function normaliserDemande(demande) {
  const donnees = { ...demande };
  if (donnees.typeContrat === 'cdi') {
    for (const champ of ['motifCdd', 'salarieRemplaceNom', 'dateFinAbsence', 'raisonSurcroit', 'dateFin']) delete donnees[champ];
  }
  if (donnees.typeContrat === 'avenant') {
    for (const champ of ['motifCdd', 'salarieRemplaceNom', 'dateFinAbsence', 'raisonSurcroit']) delete donnees[champ];
  }
  if (donnees.semaineType) {
    const sitesIds = donnees.sitesAffectationIds ?? [];
    donnees.semaineType = donnees.semaineType.map(({ siteIds, pauseMinutes, ...jour }) => {
      if (jour.statut !== 'travail') return jour;
      // Pause à 0 : non conservée (absente = 0, comme sur les demandes antérieures aux pauses).
      const avecPause = pauseMinutes > 0 ? { ...jour, pauseMinutes } : jour;
      const sites = sitesIds.length === 1 ? sitesIds : siteIds;
      return sites === undefined || sites.length === 0 ? avecPause : { ...avecPause, siteIds: sites };
    });
  }
  return donnees;
}

// L'échelon dépend du poste ET de la configuration de l'entité, d'où un contrôle hors du schéma :
// refus 400 (même forme que les autres erreurs de validation) ; échelon null si le poste n'en a pas.
// Refus des règles propres au Tertiaire (400, message affiché tel quel).
class ErreurRegleTertiaire extends Error {}

function appliquerEchelon(entite, donnees) {
  const problemes = [];
  if (donnees.division === entiteDpae.DIVISION_TERTIAIRE) {
    // Règles du formulaire du Tertiaire, pilotées par la configuration de l'entité (qualification, motif du
    // CDD, remplacement, dates).
    const refus = formulaireTertiaire.verifierDemandeTertiaire(entite, donnees);
    if (refus) throw new ErreurRegleTertiaire(refus);
    return formulaireTertiaire.normaliserDemandeTertiaire(donnees);
  }
  const resultat = echelonsDpae.normaliserEchelon(entite, donnees, (path, message) => problemes.push({ code: 'custom', path, message }));
  if (problemes.length > 0) throw new z.ZodError(problemes);
  return resultat;
}

// Entité d'une demande à la création : fixée par le rôle (Formateur Tertiaire et Planning Tertiaire : Tertiaire,
// non modifiable), jamais celle d'une autre entité pour un rôle limité à l'Hôtellerie ; libre pour l'Admin.
// Le client ne peut donc ni choisir ni contourner l'entité de son rôle.
function appliquerEntiteDuRole(roleCode, donnees) {
  const entiteRole = entiteDpae.entiteDuRole(roleCode);
  if (entiteRole === ENTITES.TERTIAIRE) return { ...donnees, division: entiteDpae.DIVISION_TERTIAIRE, divisionAutre: undefined };
  if (entiteRole === ENTITES.HOTELLERIE && donnees.division === entiteDpae.DIVISION_TERTIAIRE) {
    throw new z.ZodError([{ code: 'custom', path: ['division'], message: 'Votre rôle ne permet pas de créer une demande pour l’entité Tertiaire.' }]);
  }
  return donnees;
}

// Création : la demande complète.
const demandeBodySchema = demandeBaseSchema.superRefine(verifierReglesDemande);

// Version de la demande lue par le client (verrouillage optimiste, voir
// demandeDpaeService.appliquerTransition et modifierDemande) : absente ou invalide -> 400.
const versionSchema = z.coerce.number().int().positive();

// Modification (PUT /:id) : la demande COMPLÈTE (mêmes champs et mêmes règles que la création) plus
// la version lue. Le demandeur, l'entité, la date de création et le statut ne figurent pas dans le
// schéma : un client qui les enverrait serait ignoré.
// `noteModification` : note facultative (obligatoire selon le statut, vérifié par le service), 1 000 caractères au plus.
const modificationBodySchema = demandeBaseSchema
  .extend({ version: versionSchema, noteModification: z.string().trim().max(1000, 'La note ne peut pas dépasser 1 000 caractères.').optional() })
  .superRefine(verifierReglesDemande);

// Chaque décision (valider, rejeter, mettre en attente, transmettre, renvoyer) porte la version de la
// demande lue par le client : absente ou invalide -> 400. Aucun motif n'est attendu : un champ `motif`
// envoyé par un ancien client est ignoré (la raison se consigne dans les notes de la demande).
const validationBodySchema = z.object({ version: versionSchema });

// Vérification Pégase : le formulaire envoie l'identité à contrôler ; `demandeId` seulement en modification.
const verificationPegaseBodySchema = z.object({
  salarieNom: z.string().trim().min(1).max(100),
  salariePrenom: z.string().trim().min(1).max(100),
  candidatId: z.coerce.number().int().positive().nullish(),
  // Entité de la demande (Hôtellerie ou Tertiaire), toujours choisie dans le formulaire, même avant le premier
  // enregistrement : elle désigne la base Pégase quand aucun candidat n'est lié. Absente : refus (ne doit pas se produire).
  division: z.enum(['hotellerie', 'tertiaire'], { error: 'Entité de la demande manquante : la vérification Pégase est refusée.' }),
  demandeId: z.coerce.number().int().positive().nullish(),
});

// Champs facultatifs joints à l'enregistrement d'une demande (création et modification) : vérification faite
// depuis le formulaire, et fiche Pégase retenue (« C'est cette personne » ; null = rattachement retiré).
// Lus à part de la demande : ils ne font pas partie de ses champs.
const rattachementPegaseSchema = z.object({
  verificationPegaseId: z.coerce.number().int().positive().optional(),
  pegasePersonnelIdChoisi: z.string().trim().min(1).max(50).nullable().optional(),
});

// Choix de la RH à la validation (« Utiliser cette fiche », « Créer quand même », validation sans vérification).
const choixPegaseSchema = z
  .object({
    action: z.enum(['utiliser', 'creer', 'valider_sans_verification']),
    pegasePersonnelId: z.string().trim().min(1).max(50).optional(),
  })
  .optional();

// Application (sans jamais faire échouer l'enregistrement déjà réussi) des champs Pégase joints à une demande.
async function appliquerRattachementPegase(req, demandeId) {
  const rattachement = rattachementPegaseSchema.safeParse(req.body ?? {});
  if (!rattachement.success) return;
  const { verificationPegaseId, pegasePersonnelIdChoisi } = rattachement.data;
  if (verificationPegaseId === undefined && pegasePersonnelIdChoisi === undefined) return;
  try {
    await pegaseVerificationService.appliquerApresEnregistrement(req.entite, demandeId, {
      utilisateurId: req.utilisateur.id,
      adresseIp: req.ip,
      verificationId: verificationPegaseId,
      pegasePersonnelId: pegasePersonnelIdChoisi,
    });
  } catch (erreur) {
    console.error(`Pégase : rattachement de la vérification impossible pour la demande DPAE n° ${demandeId}.`, erreur);
  }
}
// Renvoi : le motif n'est exigé que pour une demande du Tertiaire (vérifié par le service, qui connaît
// l'entité de la demande) ; mis en forme ici, 1 000 caractères au plus.
const renvoiBodySchema = validationBodySchema.extend({ motif: z.string().max(1000, 'Le motif du renvoi ne peut pas dépasser 1 000 caractères.').optional() });

// Réponses d'erreur communes aux décisions et à la modification : demande d'une autre entité ou
// inexistante 404, droit insuffisant 403, transition non autorisée depuis le statut courant ou
// demande modifiée entre-temps 409, corps ou sites invalides 400. Renvoie true si l'erreur a été traitée.
function repondreErreurDecision(res, erreur) {
  if (erreur instanceof demandeDpaeService.ErreurDemandeIntrouvable) {
    res.status(404).json({ erreur: erreur.message });
    return true;
  }
  if (erreur instanceof demandeDpaeService.ErreurDemandeDejaTraitee || erreur instanceof demandeDpaeService.ErreurDemandeModifiee) {
    res.status(409).json({ erreur: erreur.message });
    return true;
  }
  if (erreur instanceof demandeDpaeService.ErreurModificationInterdite) {
    res.status(403).json({ erreur: erreur.message });
    return true;
  }
  if (
    erreur instanceof demandeDpaeService.ErreurSitesAffectationInvalides ||
    erreur instanceof demandeDpaeService.ErreurNoteModificationObligatoire ||
    erreur instanceof demandeDpaeService.ErreurMotifRenvoiObligatoire
  ) {
    res.status(400).json({ erreur: erreur.message });
    return true;
  }
  if (erreur instanceof ErreurRegleTertiaire) {
    res.status(400).json({ erreur: erreur.message });
    return true;
  }
  if (erreur instanceof z.ZodError) {
    repondreErreurValidation(res, erreur);
    return true;
  }
  return false;
}

// Notes d'une demande DPAE : mêmes règles que les notes d'un dossier (notes.routes.js).
const noteBodySchema = z.object({
  contenu: z.string().trim().min(1).max(1000),
});

// `messageClair` (demandes du Tertiaire) : le premier message de validation est renvoyé comme erreur, affiché tel quel.
function repondreErreurValidation(res, erreurZod, messageClair = false) {
  res.status(400).json({ erreur: messageClair ? (erreurZod.issues[0]?.message ?? 'Données invalides.') : 'Données invalides.', details: erreurZod.flatten() });
}

// Demande du Tertiaire (rôle limité au Tertiaire, ou Admin qui l'indique) : messages de validation clairs.
const demandeDuTertiaire = (req) => entiteDpae.entiteDuRole(req.utilisateur.roleCode) === ENTITES.TERTIAIRE || req.body?.division === entiteDpae.DIVISION_TERTIAIRE;

// POST /api/dpae — crée une demande (pas de brouillon, voir demandeDpaeService.creerEtEnvoyer) : un
// Inspecteur Hôtellerie la soumet au Planning, les autres rôles l'envoient directement à la RH. utilisateurId toujours pris de la session, jamais du corps
// de la requête — même principe que relances.routes.js.
router.post('/', requirePermission('dpaeCreation'), async (req, res, next) => {
  try {
    const donnees = appliquerEchelon(req.entite, normaliserDemande(demandeBodySchema.parse(appliquerEntiteDuRole(req.utilisateur.roleCode, req.body ?? {}))));
    const demandeId = await demandeDpaeService.creerEtEnvoyer(req.entite, req.utilisateur.id, donnees, { roleCode: req.utilisateur.roleCode });

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'demande_dpae_creation',
      tableCible: 'demandes_dpae',
      cibleId: demandeId,
      donnees: { typeDemande: donnees.typeDemande, sitesAffectationIds: donnees.sitesAffectationIds },
      adresseIp: req.ip,
    });

    await appliquerRattachementPegase(req, demandeId);

    res.status(201).json({ demandeId });
  } catch (erreur) {
    if (erreur instanceof ErreurRegleTertiaire) return res.status(400).json({ erreur: erreur.message });
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur, demandeDuTertiaire(req));
    // Site inexistant, inactif ou d'une autre entité : refus de toute la demande (rien n'a été
    // enregistré, voir demandeDpaeService.creerEtEnvoyer), message explicite plutôt qu'un 500.
    if (erreur instanceof demandeDpaeService.ErreurSitesAffectationInvalides) {
      return res.status(400).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// GET /api/dpae/configuration — correspondance poste -> échelons de l'entité, pour le formulaire
// (création et modification).
router.get('/configuration', requirePermission('dpaeConsultation'), (req, res) => {
  res.json({
    echelonsParPoste: echelonsDpae.echelonsParPoste(req.entite),
    // Formulaire du Tertiaire : libellé de la date d'embauche, types de contrat, motifs de CDD, longueur des
    // textes et qualifications (catégories et échelons), tels que configurés pour l'entité.
    tertiaire: formulaireTertiaire.configurationTertiaire(req.entite),
    // Entité imposée au rôle (division non modifiable dans le formulaire) ; null = libre (Admin).
    entiteImposee: entiteDpae.entiteDuRole(req.utilisateur.roleCode),
  });
});

// GET /api/dpae/suivi?perimetre=toutes|mes — page « Suivi des demandes DPAE » (remplace
// GET /mes-demandes le 2026-09-30, qui ne renvoyait que les demandes de l'utilisateur connecté :
// d'où la liste vide constatée pour un Admin qui n'en avait créé aucune). Tous statuts, plus
// récentes d'abord, sites d'affectation inclus, entité courante uniquement. Périmètre résolu côté
// serveur (demandeDpaeService.perimetreSuivi) : 'toutes' par défaut pour Admin, RH et Planning
// (dpaeConsultationToutes), 'mes' sur demande. Accueil/Coordination : 403.
router.get('/suivi', requirePermission('dpaeConsultation'), async (req, res, next) => {
  try {
    const demandes = await demandeDpaeService.listerSuivi(req.entite, {
      utilisateurId: req.utilisateur.id,
      roleCode: req.utilisateur.roleCode,
      perimetreDemande: req.query.perimetre,
    });
    res.json(demandes);
  } catch (erreur) {
    next(erreur);
  }
});

// GET /api/dpae/tableau-de-bord — « Tableau de bord DPAE ». Indicateurs calculés en
// base, entité courante uniquement (tableauDeBordDpaeService / tableauDeBordDpaeRepository). Accès
// Admin, RH, Planning (dpaeConsultation) ; 403 pour tout autre rôle. Déclarée AVANT
// GET /:id : sinon « tableau-de-bord » serait pris pour un identifiant de demande.
// Filtres (tous optionnels) : debut/fin (AAAA-MM-JJ, jours parisiens de création ; défaut : les 30
// derniers jours), siteId (id d'un site, ou 'non_reference' pour les anciennes demandes sans site
// lié), typeContrat (cdd|cdi), statut (un des statuts de statutsDpae.js). Une valeur vide vaut
// « tous ».
const videVersIndefini = (valeur) => (valeur === '' ? undefined : valeur);
const filtresTableauDeBordSchema = z.object({
  debut: z.preprocess(videVersIndefini, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()),
  fin: z.preprocess(videVersIndefini, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()),
  siteId: z.preprocess(videVersIndefini, z.union([z.literal('non_reference'), idPositifSchema]).optional()),
  typeContrat: enumOptionnel(TYPES_CONTRAT),
  statut: enumOptionnel(statutsDpae.CODES_STATUTS_DPAE),
  // Entité (Hôtellerie / Tertiaire) : filtre facultatif, sans effet pour un rôle déjà limité à une entité.
  entite: enumOptionnel([ENTITES.HOTELLERIE, ENTITES.TERTIAIRE]),
});

// dpaeTableauDeBord : Admin, RH, Planning — l'Inspecteur Hôtellerie, bien que
// dans dpaeConsultation, n'a pas le tableau de bord DPAE.
router.get('/tableau-de-bord', requirePermission('dpaeTableauDeBord'), async (req, res, next) => {
  try {
    const filtres = filtresTableauDeBordSchema.parse(req.query);
    // La RH ne voit pas les demandes encore chez le Planning ni celles classées sans suite avant tout
    // envoi à la RH : exclues de tous les indicateurs.
    const statutsExclus = demandeDpaeService.statutsMasquesPour(req.utilisateur.roleCode);
    const masquerClasseesNonTransmises = demandeDpaeService.masqueClasseesNonTransmises(req.utilisateur.roleCode);
    res.json(await tableauDeBordDpaeService.calculerTableauDeBord(req.entite, filtres, new Date(), null, { statutsExclus, masquerClasseesNonTransmises, entiteDpae: entiteDpae.entiteDuRole(req.utilisateur.roleCode) ?? filtres.entite ?? null }));
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof tableauDeBordDpaeService.ErreurFiltresTableauDeBord) {
      return res.status(400).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// Téléchargement PDF groupé : 50 demandes au plus par ZIP. Miroir côté front :
// frontend/src/core/dpae/telechargementPdfDpae.js (même limite, pour prévenir avant l'envoi).
const LIMITE_DEMANDES_PAR_ZIP = 50;
const exportPdfBodySchema = z.object({
  demandeIds: z.array(idPositifSchema).min(1, 'Sélectionnez au moins une demande.'),
});

// Date du jour (Paris) pour le nom du ZIP, sans "/" (interdit dans un nom de fichier) : JJ-MM-AAAA.
function dateDuJourPourNomFichier(maintenant = new Date()) {
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Paris' })
    .format(maintenant)
    .replace(/\//g, '-');
}

// POST /api/dpae/export-pdf { demandeIds: [..] } — ZIP contenant un PDF par demande
// (« DPAE <n°> - <NOM> <Prénom>.pdf »), nommé « Demandes DPAE - <date du jour>.zip ». MÊMES règles
// d'accès que la fiche (GET /:id) : même garde de rôle (dpaeConsultation) puis, pour CHAQUE
// demande, entité courante et peutConsulterDemande (demandeDpaeService.obtenirDemandesPourExport).
// Une seule demande hors périmètre -> 403 pour toute la requête, aucun ZIP (même partiel). Au-delà
// de 50 demandes -> 400 avec un message explicite. Toutes les vérifications et tous les PDF sont
// faits AVANT l'envoi des en-têtes : une erreur à ce stade donne une réponse d'erreur propre.
// Tracé dans journal_audit comme l'export ZIP des pièces (pieces_justificatives_export_zip).
router.post('/export-pdf', requirePermission('dpaeConsultation'), async (req, res, next) => {
  try {
    const { demandeIds: demandeIdsRecus } = exportPdfBodySchema.parse(req.body);
    // Un même identifiant envoyé deux fois ne produit qu'un fichier.
    const demandeIds = [...new Set(demandeIdsRecus)];
    if (demandeIds.length > LIMITE_DEMANDES_PAR_ZIP) {
      return res.status(400).json({
        erreur: `${demandeIds.length} demandes sélectionnées : le téléchargement est limité à ${LIMITE_DEMANDES_PAR_ZIP} demandes par fichier ZIP. Réduisez la sélection.`,
      });
    }

    const demandes = await demandeDpaeService.obtenirDemandesPourExport(req.entite, demandeIds, {
      roleCode: req.utilisateur.roleCode,
      utilisateurId: req.utilisateur.id,
    });

    const dateGeneration = new Date();
    const fichiers = [];
    for (const demande of demandes) {
       
      const contenu = await pdfDemandeDpae.genererPdfDemande(demande, { dateGeneration });
      fichiers.push({ nom: pdfDemandeDpae.nomFichierPdf(demande), contenu });
    }

    res.attachment(`Demandes DPAE - ${dateDuJourPourNomFichier(dateGeneration)}.zip`);
    res.type('application/zip');

    const archive = new ZipArchive({ zlib: { level: 9 } });
    // Même limite que l'export ZIP des pièces : une erreur de flux survient après l'envoi des
    // en-têtes, on ne peut plus que couper la réponse.
    archive.on('error', (erreur) => {
      console.error('Échec de génération du ZIP des demandes DPAE :', erreur.message);
      res.destroy();
    });
    archive.pipe(res);
    for (const fichier of fichiers) archive.append(fichier.contenu, { name: fichier.nom });
    await archive.finalize();

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'demandes_dpae_export_pdf_zip',
      tableCible: 'demandes_dpae',
      // 0 = sentinel « aucune cible unique » (plusieurs demandes), comme l'export ZIP des pièces.
      cibleId: 0,
      donnees: { demandeIds, nombreDemandes: demandeIds.length },
      adresseIp: req.ip,
    });
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    if (erreur instanceof demandeDpaeService.ErreurExportDemandesRefuse) {
      return res.status(403).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// GET /api/dpae/a-valider — file « Demandes à valider » du Planning : « À valider par le Planning »
// puis « Renvoyée à l'inspecteur », premier jour le plus proche d'abord. Planning et Admin
// (dpaeValidationPlanning). Déclarée AVANT GET /:id.
router.get('/a-valider', requirePermission('dpaeValidationPlanning'), async (req, res, next) => {
  try {
    res.json(await demandeDpaeService.listerAValider(req.entite, { roleCode: req.utilisateur.roleCode }));
  } catch (erreur) {
    next(erreur);
  }
});

// GET /api/dpae — file RH. ?statut=<statut initial> (défaut, file à traiter) ou ?statut=tous
// (historique complet, traitées incluses).
router.get('/', requirePermission('dpaeTraitementRh'), async (req, res, next) => {
  try {
    const statut = req.query.statut === 'tous' ? null : req.query.statut || statutsDpae.STATUT_INITIAL;
    const demandes = await demandeDpaeService.listerPourRh(req.entite, statut, { roleCode: req.utilisateur.roleCode });
    res.json(demandes);
  } catch (erreur) {
    next(erreur);
  }
});

// POST /api/dpae/pegase/verifier { salarieNom, salariePrenom, candidatId?, division?, demandeId? } — recherche dans
// Pégase (lecture seule) des fiches qui pourraient être celle du salarié, depuis le formulaire. Jamais
// bloquant : Pégase injoignable donne `resultat: 'indisponible'` (200). Aucun NIR dans la réponse. En
// modification (`demandeId`), seul celui qui peut modifier la demande peut la vérifier.
router.post('/pegase/verifier', requirePermission('dpaePegaseVerification'), async (req, res, next) => {
  try {
    const corps = verificationPegaseBodySchema.parse(req.body ?? {});
    const { division } = appliquerEntiteDuRole(req.utilisateur.roleCode, { division: corps.division });
    if (corps.demandeId) {
      const demande = await demandeDpaeService.obtenirDemande(req.entite, corps.demandeId);
      demandeDpaeService.verifierEntiteAccessible(req.utilisateur.roleCode, demande);
      if (!demandeDpaeService.peutModifierDemande({ roleCode: req.utilisateur.roleCode, utilisateurId: req.utilisateur.id, demande })) {
        return res.status(403).json({ erreur: 'Rôle insuffisant pour cette action.' });
      }
    }
    const resultat = await pegaseVerificationService.verifierDepuisFormulaire(req.entite, {
      utilisateurId: req.utilisateur.id,
      adresseIp: req.ip,
      nom: corps.salarieNom,
      prenom: corps.salariePrenom,
      candidatId: corps.candidatId ?? null,
      division,
      demandeId: corps.demandeId ?? null,
    });
    res.json(resultat);
  } catch (erreur) {
    if (erreur instanceof demandeDpaeService.ErreurEntiteHorsPerimetre) return res.status(403).json({ erreur: erreur.message });
    if (erreur instanceof demandeDpaeService.ErreurDemandeIntrouvable) return res.status(404).json({ erreur: erreur.message });
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur, true);
    next(erreur);
  }
});

// GET /api/dpae/:id — fiche d'une demande. Garde de rôle explicite (2026-09-30 : auparavant aucune,
// le seul fait d'être l'auteur suffisait, quel que soit le rôle) : rôles de consultation seulement,
// puis règle par demande (demandeDpaeService.peutConsulterDemande) — toutes pour Admin, RH et
// Planning. Demande d'une autre entité : introuvable (404), jamais renvoyée.
router.get('/:id', requirePermission('dpaeConsultation'), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const demande = await demandeDpaeService.obtenirDemande(req.entite, id);

    demandeDpaeService.verifierEntiteAccessible(req.utilisateur.roleCode, demande);
    if (!demandeDpaeService.peutConsulterDemande({ roleCode: req.utilisateur.roleCode, utilisateurId: req.utilisateur.id, demande })) {
      return res.status(403).json({ erreur: 'Rôle insuffisant pour cette action.' });
    }

    res.json({
      ...demande,
      pegase: await pegaseSalarieService.suiviPourDemande(req.entite, demande),
      verificationPegase: await pegaseVerificationService.derniereVerificationPourDemande(req.entite, demande.id),
    });
  } catch (erreur) {
    if (erreur instanceof demandeDpaeService.ErreurEntiteHorsPerimetre) {
      return res.status(403).json({ erreur: erreur.message });
    }
    if (erreur instanceof demandeDpaeService.ErreurDemandeIntrouvable) {
      return res.status(404).json({ erreur: erreur.message });
    }
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// POST /api/dpae/:id/pegase/relancer — relance la création du salarié dans Pégase (ou l'envoi des
// pièces restantes) d'une demande validée dont l'envoi n'a pas abouti. Réponse immédiate (202) :
// le résultat apparaît sur la fiche (GET /:id, champ `pegase`).
router.post('/:id/pegase/relancer', requirePermission('dpaeRelancePegase'), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const demande = await demandeDpaeService.obtenirDemande(req.entite, id);
    demandeDpaeService.verifierEntiteAccessible(req.utilisateur.roleCode, demande);
    if (!demandeDpaeService.peutConsulterDemande({ roleCode: req.utilisateur.roleCode, utilisateurId: req.utilisateur.id, demande })) {
      return res.status(403).json({ erreur: 'Rôle insuffisant pour cette action.' });
    }
    const suivi = await pegaseSalarieService.suiviPourDemande(req.entite, demande);
    if (!suivi?.relancePossible) {
      return res.status(409).json({ erreur: 'Aucun envoi vers Pégase à relancer pour cette demande.' });
    }
    void pegaseSalarieService.creerSalarieDepuisDemande(req.entite, id);
    res.status(202).end();
  } catch (erreur) {
    if (erreur instanceof demandeDpaeService.ErreurEntiteHorsPerimetre) {
      return res.status(403).json({ erreur: erreur.message });
    }
    if (erreur instanceof demandeDpaeService.ErreurDemandeIntrouvable) {
      return res.status(404).json({ erreur: erreur.message });
    }
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// GET /api/dpae/:id/pdf — PDF de la fiche, « DPAE <n°> - <NOM> <Prénom>.pdf ».
// EXACTEMENT les règles de GET /:id ci-dessus : même garde de rôle, demande d'une autre entité ->
// 404, demande non consultable -> 403. Chaque téléchargement est tracé dans journal_audit (avant
// l'envoi du fichier).
router.get('/:id/pdf', requirePermission('dpaeConsultation'), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const demande = await demandeDpaeService.obtenirDemande(req.entite, id);

    demandeDpaeService.verifierEntiteAccessible(req.utilisateur.roleCode, demande);
    if (!demandeDpaeService.peutConsulterDemande({ roleCode: req.utilisateur.roleCode, utilisateurId: req.utilisateur.id, demande })) {
      return res.status(403).json({ erreur: 'Rôle insuffisant pour cette action.' });
    }

    const contenu = await pdfDemandeDpae.genererPdfDemande(demande);

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'demande_dpae_export_pdf',
      tableCible: 'demandes_dpae',
      cibleId: id,
      donnees: {},
      adresseIp: req.ip,
    });

    res.attachment(pdfDemandeDpae.nomFichierPdf(demande));
    res.type('application/pdf');
    res.send(contenu);
  } catch (erreur) {
    if (erreur instanceof demandeDpaeService.ErreurEntiteHorsPerimetre) {
      return res.status(403).json({ erreur: erreur.message });
    }
    if (erreur instanceof demandeDpaeService.ErreurDemandeIntrouvable) {
      return res.status(404).json({ erreur: erreur.message });
    }
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// PUT /api/dpae/:id { …demande complète, version } — modification d'une demande non décidée
// ; la note de modification est obligatoire (400 sinon) et le statut ne change JAMAIS (une demande
// renvoyée à l'inspecteur repart au Planning par PATCH /:id/envoyer-au-planning). Sans changement de la
// demande, seule la note est enregistrée. Garde de rôle : dpaeModification
// (Planning, Admin, Inspecteur Hôtellerie) ; droit par demande (auteur, ou Planning/Admin pour toute
// demande) et statut verrouillé vérifiés dans la transaction (demandeDpaeService.modifierDemande).
// Réponse : { statut, version } après modification. utilisateurId, entité et rôle viennent de la
// session, jamais du corps.
router.put('/:id', requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_MODIFIER)), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const { version, noteModification, ...donnees } = appliquerEchelon(
      req.entite,
      normaliserDemande(modificationBodySchema.parse(appliquerEntiteDuRole(req.utilisateur.roleCode, req.body ?? {}))),
    );
    const { statut, version: nouvelleVersion, noteEnregistree } = await demandeDpaeService.modifierDemande(req.entite, id, {
      donnees,
      version,
      noteModification,
      utilisateurId: req.utilisateur.id,
      roleCode: req.utilisateur.roleCode,
      adresseIp: req.ip,
    });
    await appliquerRattachementPegase(req, id);
    res.json({ statut, version: nouvelleVersion, noteEnregistree: Boolean(noteEnregistree) });
  } catch (erreur) {
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur, demandeDuTertiaire(req));
    if (!repondreErreurDecision(res, erreur)) next(erreur);
  }
});

// PATCH /api/dpae/:id/valider { version } — « À traiter » ou « En attente » -> « Validée ». La garde
// de rôle, les statuts de départ et la traçabilité (journal_audit, notification du demandeur, dans
// la même transaction que la décision) viennent de statutsDpae.js / demandeDpaeService.js.
router.patch('/:id/valider', requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_VALIDER)), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const { version } = validationBodySchema.parse(req.body);
    // Vérification Pégase juste avant la validation (nouvelle embauche seulement) : si une fiche identique
    // existe, la RH doit choisir (409 avec la liste) ; sans effet sinon.
    await pegaseVerificationService.preparerValidation(req.entite, id, {
      version,
      choix: choixPegaseSchema.parse(req.body?.choixPegase),
      utilisateurId: req.utilisateur.id,
      adresseIp: req.ip,
    });
    await demandeDpaeService.valider(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
    res.status(204).end();
  } catch (erreur) {
    if (erreur instanceof pegaseVerificationService.ErreurChoixPegaseRequis) {
      return res.status(409).json({
        erreur: erreur.message,
        code: erreur.code,
        base: erreur.base,
        libelleBase: erreur.libelleBase,
        correspondances: erreur.correspondances,
        nonConfigure: erreur.nonConfigure,
      });
    }
    if (!repondreErreurDecision(res, erreur)) next(erreur);
  }
});

// PATCH /api/dpae/:id/transmettre-rh { version } — « À valider par le Planning » -> « À traiter »
// (date d'envoi à la RH posée ; la RH et l'inspecteur auteur sont notifiés). Planning et Admin.
router.patch(
  '/:id/transmettre-rh',
  requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_TRANSMETTRE_RH)),
  async (req, res, next) => {
    try {
      const id = idPositifSchema.parse(req.params.id);
      const { version } = validationBodySchema.parse(req.body);
      await demandeDpaeService.transmettreALaRh(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
      res.status(204).end();
    } catch (erreur) {
      if (!repondreErreurDecision(res, erreur)) next(erreur);
    }
  },
);

// PATCH /api/dpae/:id/renvoyer-inspecteur { version } — « À valider par le Planning » ->
// « Renvoyée à l'inspecteur » ; l'inspecteur auteur est notifié. Planning et Admin.
router.patch(
  '/:id/renvoyer-inspecteur',
  requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_RENVOYER_INSPECTEUR)),
  async (req, res, next) => {
    try {
      const id = idPositifSchema.parse(req.params.id);
      const { version, motif } = renvoiBodySchema.parse(req.body);
      await demandeDpaeService.renvoyerAInspecteur(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode, ...(motif === undefined ? {} : { motif }) });
      res.status(204).end();
    } catch (erreur) {
      if (!repondreErreurDecision(res, erreur)) next(erreur);
    }
  },
);

// PATCH /api/dpae/:id/classer-sans-suite { version } — statut final « Classée sans suite », depuis tout
// statut où la RH n'a pas encore décidé. Garde de rôle : dpaeClassementSansSuite (Inspecteur Hôtellerie,
// Planning, Admin) ; droit par demande (l'Inspecteur : ses demandes seulement, 403 sinon) vérifié dans
// la transaction (demandeDpaeService.classerSansSuite).
router.patch(
  '/:id/classer-sans-suite',
  requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_CLASSER_SANS_SUITE)),
  async (req, res, next) => {
    try {
      const id = idPositifSchema.parse(req.params.id);
      const { version } = validationBodySchema.parse(req.body);
      await demandeDpaeService.classerSansSuite(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
      res.status(204).end();
    } catch (erreur) {
      if (!repondreErreurDecision(res, erreur)) next(erreur);
    }
  },
);

// PATCH /api/dpae/:id/envoyer-au-planning { version } — « Renvoyée à l'inspecteur » -> « À valider par le
// Planning » (le Planning est notifié). Garde de rôle : dpaeEnvoiPlanning (Inspecteur Hôtellerie, Admin) ;
// droit par demande (l'Inspecteur : ses demandes seulement, 403 sinon) vérifié dans la transaction.
router.patch(
  '/:id/envoyer-au-planning',
  requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_ENVOYER_AU_PLANNING)),
  async (req, res, next) => {
    try {
      const id = idPositifSchema.parse(req.params.id);
      const { version } = validationBodySchema.parse(req.body);
      await demandeDpaeService.envoyerAuPlanning(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
      res.status(204).end();
    } catch (erreur) {
      if (!repondreErreurDecision(res, erreur)) next(erreur);
    }
  },
);

// PATCH /api/dpae/:id/retransmettre-rh { version } — « En attente » -> « À traiter » (la RH est notifiée,
// date_envoi_rh conservée). Garde de rôle : dpaeRetransmissionRh (Inspecteur Hôtellerie, Planning, Admin) ;
// droit par demande (l'Inspecteur : ses demandes seulement, 403 sinon) vérifié dans la transaction.
router.patch(
  '/:id/retransmettre-rh',
  requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_RETRANSMETTRE_RH)),
  async (req, res, next) => {
    try {
      const id = idPositifSchema.parse(req.params.id);
      const { version } = validationBodySchema.parse(req.body);
      await demandeDpaeService.retransmettreALaRh(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
      res.status(204).end();
    } catch (erreur) {
      if (!repondreErreurDecision(res, erreur)) next(erreur);
    }
  },
);

// PATCH /api/dpae/:id/reactiver { version } — « Classée sans suite » -> statut selon le rôle qui l'avait classée
// (inspecteur : renvoyée ; Planning : à valider ; Admin : son statut d'avant). Admin SEULEMENT (garde
// dpaeReactivation : 403 pour tout autre rôle) ; 409 si la demande n'est pas classée sans suite. La seule
// transition sortante de ce statut ; date_envoi_rh n'est jamais modifiée.
router.patch('/:id/reactiver', requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_REACTIVER)), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const { version } = validationBodySchema.parse(req.body);
    await demandeDpaeService.reactiver(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
    res.status(204).end();
  } catch (erreur) {
    if (!repondreErreurDecision(res, erreur)) next(erreur);
  }
});

// PATCH /api/dpae/:id/rejeter { version } — « À traiter » ou « En attente » -> « Rejetée ».
router.patch('/:id/rejeter', requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_REJETER)), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const { version } = validationBodySchema.parse(req.body);
    await demandeDpaeService.rejeter(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
    res.status(204).end();
  } catch (erreur) {
    if (!repondreErreurDecision(res, erreur)) next(erreur);
  }
});

// PATCH /api/dpae/:id/mettre-en-attente { version } — « À traiter » -> « En attente ». Depuis tout
// autre statut : 409. Tracé dans journal_audit (auteur = session) ; le demandeur est notifié (demandeDpaeService.mettreEnAttente).
router.patch(
  '/:id/mettre-en-attente',
  requirePermission(statutsDpae.permissionPourAction(statutsDpae.ACTION_METTRE_EN_ATTENTE)),
  async (req, res, next) => {
    try {
      const id = idPositifSchema.parse(req.params.id);
      const { version } = validationBodySchema.parse(req.body);
      await demandeDpaeService.mettreEnAttente(req.entite, id, req.utilisateur.id, { version, adresseIp: req.ip, roleCode: req.utilisateur.roleCode });
      res.status(204).end();
    } catch (erreur) {
      if (!repondreErreurDecision(res, erreur)) next(erreur);
    }
  },
);

// GET /api/dpae/:id/notes — notes propres à la demande, plus récentes d'abord. Lecture
// ouverte aux mêmes rôles que la fiche (dpaeConsultation : Admin, RH, Planning) ; demande
// d'une autre entité : 404, aucune note renvoyée.
router.get('/:id/notes', requirePermission('dpaeConsultation'), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    res.json(await notesDemandeDpaeService.listerNotes(req.entite, id, { roleCode: req.utilisateur.roleCode, utilisateurId: req.utilisateur.id }));
  } catch (erreur) {
    if (erreur instanceof demandeDpaeService.ErreurDemandeIntrouvable) {
      return res.status(404).json({ erreur: erreur.message });
    }
    if (erreur instanceof demandeDpaeService.ErreurModificationInterdite) {
      return res.status(403).json({ erreur: erreur.message });
    }
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

// POST /api/dpae/:id/notes — ajoute une note (auteur pris de la session, jamais du
// corps), mêmes rôles que la lecture. Aucune modification ni suppression (pas de route prévue).
// Chaque ajout est tracé dans journal_audit.
// Ajout de note : dpaeNotes (Admin, RH, Planning, Inspecteur Hôtellerie), quel que soit le statut de la
// demande, statuts finaux compris ; l'Inspecteur Hôtellerie seulement sur ses propres demandes (403 sinon,
// notesDemandeDpaeService.ajouterNote).
router.post('/:id/notes', requirePermission('dpaeNotes'), async (req, res, next) => {
  try {
    const id = idPositifSchema.parse(req.params.id);
    const { contenu } = noteBodySchema.parse(req.body);
    const resultat = await notesDemandeDpaeService.ajouterNote(req.entite, {
      demandeId: id,
      contenu,
      auteurId: req.utilisateur.id,
      roleCode: req.utilisateur.roleCode,
    });

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'note_demande_dpae_creation',
      tableCible: 'notes_demande_dpae',
      cibleId: resultat.noteId,
      donnees: { demandeId: id, contenu },
      adresseIp: req.ip,
    });

    res.status(201).json(resultat);
  } catch (erreur) {
    if (erreur instanceof demandeDpaeService.ErreurDemandeIntrouvable) {
      return res.status(404).json({ erreur: erreur.message });
    }
    if (erreur instanceof demandeDpaeService.ErreurModificationInterdite) {
      return res.status(403).json({ erreur: erreur.message });
    }
    if (erreur instanceof z.ZodError) return repondreErreurValidation(res, erreur);
    next(erreur);
  }
});

module.exports = router;
// Schéma de validation exposé pour dpae.routes.test.js (même convention que dossiers.routes.js :
// aucune infrastructure de test HTTP dans ce projet, on teste le VRAI schéma monté sur POST /,
// jamais une copie).
module.exports.demandeBodySchema = demandeBodySchema;
module.exports.demandeBaseSchema = demandeBaseSchema;
module.exports.normaliserDemande = normaliserDemande;
module.exports.appliquerEchelon = appliquerEchelon;
module.exports.modificationBodySchema = modificationBodySchema;
// Filtres du tableau de bord exposés pour dpae.routes.test.js (même raison que ci-dessus).
module.exports.filtresTableauDeBordSchema = filtresTableauDeBordSchema;
// Motif de mise en attente et note exposés pour dpae.routes.test.js (même raison que ci-dessus).
module.exports.validationBodySchema = validationBodySchema;
module.exports.noteBodySchema = noteBodySchema;
// Export PDF : limite et nom du ZIP exposés pour dpae.routes.test.js.
module.exports.LIMITE_DEMANDES_PAR_ZIP = LIMITE_DEMANDES_PAR_ZIP;
module.exports.dateDuJourPourNomFichier = dateDuJourPourNomFichier;
