const { Router } = require('express');
const { rolesDe, aPermission } = require('../../core/auth/permissions');
const { z } = require('zod');
// Même interop CJS/ESM que pieces.routes.js (archiver@8, voir son commentaire d'en-tête) —
// utilisée ici pour l'export ZIP groupé (GET /pieces/export-zip-groupe ci-dessous).
const { ZipArchive } = require('archiver');
const dossierService = require('../../core/dossier/dossierService');
const exportVivier = require('../../core/vivier/exportVivier');
const vivierService = require('../../core/vivier/vivierService');
const disponibiliteEmbaucheService = require('../../core/dossier/disponibiliteEmbaucheService');
const relanceService = require('../../core/dossier/relanceService');
const rendezvousService = require('../../core/rendezvous/rendezvousService');
const workflowEngine = require('../../core/workflow/workflowEngine');
const pieceJustificativeService = require('../../core/dossier/pieceJustificativeService');
const evaluationEngine = require('../../core/evaluation/evaluationEngine');
const journalAudit = require('../../core/audit/journalAudit');
const db = require('../../db/knex');
const { obtenirKnex } = db;
const { requireAuth } = require('../middlewares/auth.middleware');
const { requirePermission } = require('../middlewares/rbac.middleware');
const { perimetreDossiersPourRequete, perimetreDossiersPourRole, messageRefusListeDossiers } = require('../../core/auth/perimetreDossiers');

// Monté sur '/api/dossiers' (voir app.js) — distinct du routeur pièces justificatives, monté
// lui sur '/api/dossiers/:dossierId/pieces' (pieces.routes.js) : les deux coexistent sans
// collision, aucune route ici ne définit de segment dynamique qui capturerait '/pieces'.
const router = Router();

router.use(requireAuth);

// Vue centralisée des dossiers (CLAUDE.md, besoins Accueil/Coordination : "vue centralisée des
// dossiers en attente") — mêmes rôles que la gestion des pièces justificatives (pieces.routes.js),
// c'est la suite du même parcours interne. Rôle Recruteur retiré : plus aucune
// fonction dans le workflow v4, voir suppression du rôle en base.
//
// RH ajouté (module Demandes DPAE, 2026-09-28, demande utilisateur explicite) — en LECTURE
// seulement : RH n'a jamais accès à modificationInscription/exportPiecesGroupe
// plus bas, tous deux distincts de cette constante. Contrairement à Formateur/Inspecteur (ajoutés
// uniquement à lectureInscription, un seul dossier à la fois via leurs rendez-vous
// assignés), RH est ajouté ICI, à la racine : besoin explicite de parcourir la liste complète des
// dossiers (écran "Dossiers candidats"), pas seulement un dossier déjà identifié par ailleurs.

// Liste des dossiers, statuts et évaluation d'un dossier : consultation + Inspecteur
// Hôtellerie, TOUJOURS restreint à son périmètre (core/auth/perimetreDossiers.js : liste filtrée en
// base ici, fiche protégée par verifierPerimetreDossier dans app.js). Groupe distinct pour ne PAS
// ouvrir à ce rôle les autres routes de consultationDossiers (motifs, rendez-vous…).

// Formateur/Inspecteur ajoutés ici UNIQUEMENT pour GET /rendezvous ci-dessous (audit 2026-08-20,
// accès à "Suivi des tests") — pas à consultationDossiers lui-même : ces deux rôles n'ont
// pas à voir la liste complète des dossiers, ni les motifs/statuts/transitions des autres routes de
// ce fichier, seulement leurs propres rendez-vous de test (voir la restriction posée dans le
// handler de la route, jamais un simple filtrage d'affichage côté front).

// Formateur/Inspecteur, lecture seule sur UN dossier précis (audit 2026-08-19, écrans
// d'évaluation — étendu le 2026-08-20 au résumé GET /:dossierId, bouton "Voir le dossier" sur
// Suivi des tests) — même patron que consultationPieces (pieces.routes.js), la vraie garde
// de modification restant modificationInscription plus bas, inchangée. Distinct de
// consultationDossiers (pas réutilisé tel quel) : ne pas donner à Formateur/Inspecteur un
// accès aux AUTRES routes de ce fichier (liste des dossiers, statuts, transitions...) — seulement
// au résumé et aux infos d'inscription d'UN dossier précis, consulté depuis Relances.jsx
// ("Voir le dossier") ou GrilleEvaluation.jsx (InformationsInscription). GET /rendezvous reste à
// part (consultationRendezvousTest ci-dessus), déjà scopé différemment (tous dossiers,
// pas un seul).
// Inspecteur Hôtellerie ajouté le 2026-10-01 (fiche en lecture, dans son périmètre seulement).

// GET /derniere-modification ci-dessous (rafraîchissement automatique du back-office, audit
// 2026-08-24) — les 4 rôles humains restants (ROLES.SYSTEME exclu, jamais connecté, voir rbac.js ;
// ROLES.RECRUTEUR retiré, audit 2026-08-27) : ce signal est consulté par TOUTES les pages
// back-office existantes (TableauDeBordAccueil, Tests/Planification/GestionRendezvous accessibles
// à Formateur/Inspecteur, Validation/Indicateurs à Admin...), il n'a donc pas à restreindre par
// rôle au-delà de "utilisateur back-office authentifié" — la donnée renvoyée (un simple
// horodatage) ne révèle rien de sensible par elle-même.
// RH ajoutée le 2026-09-30 (demande utilisateur) : ses pages (Dossiers candidats, fiche dossier,
// Tableau de bord, écrans DPAE) utilisent aussi l'actualisation automatique, qui échouait en 403
// pour ce rôle. Constante utilisée par cette seule route.

// dispoDebut (audit 2026-09-28, filtre "Disponibilité des candidats prêts à l'embauche" ;
// dispoFin RETIRÉ le même jour, demande utilisateur explicite — un seul paramètre d'entrée
// désormais, mais utilisé comme date PONCTUELLE des deux côtés côté requête (voir
// dossierRepository.listerDossiers) : "qui est RÉELLEMENT disponible à cette date", pas "qui a une
// disponibilité qui commence un jour et n'a jamais de fin connue" — un candidat dont la
// disponibilité commence APRÈS cette date n'apparaît pas. La date de fin déclarée/corrigée d'un
// candidat reste affichée par ailleurs, voir formaterDisponibiliteEffective/
// sousBadgeStatutDisponibilite, TableauDeBordAccueil.jsx — ce n'est que le FILTRE qui n'en tient
// plus compte comme borne haute distincte (elle sert désormais de comparaison à la même date que
// la borne basse).
const dispoQuerySchema = z.object({
  dispoDebut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

// GET /api/dossiers?statut=code&dispoDebut=AAAA-MM-JJ — liste des dossiers de l'entité courante,
// filtrable par statut. Le code de statut n'est jamais figé ici : il vient de la table `statuts`,
// configurable par entité (voir Modularité, CLAUDE.md) — un code inconnu pour l'entité renvoie
// simplement une liste vide, pas une erreur.
router.get('/', requirePermission('listeDossiers'), async (req, res, next) => {
  try {
    const { dispoDebut } = dispoQuerySchema.parse(req.query);
    const dossiers = await dossierService.listerDossiers(req.entite, {
      statutCode: req.query.statut,
      dispoDebut,
      // null pour tous les rôles sauf ceux à périmètre restreint (Inspecteur Hôtellerie) ; `?vue=` n'est
      // pris en compte que pour l'Admin (onglet « Vue Inspecteur Hôtellerie »).
      perimetre: perimetreDossiersPourRequete(rolesDe(req.utilisateur), req.query.vue),
      // Accord vivier : Admin et RH seulement, rien de plus lu ni calculé pour les autres rôles.
      avecVivier: aPermission(rolesDe(req.utilisateur), 'vivierDossiers'),
    });
    res.json(dossiers);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: 'Paramètres de filtre invalides.', details: erreur.flatten() });
    }
    next(erreur);
  }
});

// GET /api/dossiers/suivi-formation — tous les dossiers ayant atteint "Validé - envoyé en
// formation", quel que soit leur statut courant PARMI LES 3 ISSUES possibles (audit 2026-08-28,
// point 1 : un dossier déjà traité reste consultable, ne disparaît plus une fois la décision
// prise — voir dossierRepository.STATUTS_SUIVI_FORMATION) — le filtre "En attente"/"Formation
// validée"/"Formation non validée"/"Tous" (FiltresStatut.jsx) s'applique CLIENT-side sur cette
// liste, pas un paramètre de requête ici. Rôles : Accueil/Coordination (lecture seule, pas
// d'action, voir SuiviFormation.jsx) ET Formateur (accès complet, boutons "Formation
// validée"/"Formation non validée") — même patron restreint que GET /rendezvous ci-dessous
// (consultationRendezvousTest), plutôt qu'élargir consultationDossiers à ce rôle
// (ce qui lui donnerait accès à la liste COMPLÈTE des dossiers, tous statuts confondus — jamais
// voulu, voir le commentaire de consultationRendezvousTest plus bas). Le choix des 3
// statuts eux-mêmes reste propre à ACCECIT (voir Modularité, CLAUDE.md), porté par
// dossierRepository.listerSuiviFormation plutôt qu'un paramètre client.
//
// Inspecteur RETIRÉ (audit 2026-09-26, règle métier confirmée : aucun dossier Tertiaire — le
// secteur de l'Inspecteur — ne passe en formation) : il garde lectureFormation
// (formation.routes.js, historique de la fiche dossier, lecture seule) et gestionTransitions
// (transitions.routes.js, garde générique nécessaire à ses transitions d'évaluation) — seul CE
// rôle-ci (accès à la LISTE "Suivi des formations" elle-même) lui est retiré. Les lignes
// transition_roles des transitions marquer_formation_validee/invalider_formation sont, elles,
// retirées séparément en base (voir backend/scripts/retirerInspecteurTransitionsFormation.js) :
// cette constante ne couvre que la liste, jamais les transitions elles-mêmes (déjà re-vérifiées
// indépendamment par workflowEngine.appliquerTransition via transition_roles, voir
// gestionTransitions dans transitions.routes.js).
router.get('/suivi-formation', requirePermission('suiviFormation'), async (req, res, next) => {
  try {
    const dossiers = await dossierService.listerSuiviFormation(req.entite);
    res.json(dossiers);
  } catch (erreur) {
    next(erreur);
  }
});

// GET /api/dossiers/statuts — statuts configurés pour l'entité courante, dans l'ordre du
// workflow ; sert à construire les filtres du tableau de bord sans coder de code de statut en
// dur côté front (voir core/workflow/StatutBadge.jsx, pages/accueil/TableauDeBordAccueil.jsx).
router.get('/statuts', requirePermission('listeDossiers'), async (req, res, next) => {
  try {
    // Même liste de statuts pour tous les rôles : le périmètre restreint les dossiers (et donc les
    // compteurs), pas les filtres proposés.
    res.json(await dossierService.listerStatuts(req.entite));
  } catch (erreur) {
    next(erreur);
  }
});

// GET /api/dossiers/derniere-modification — rafraîchissement automatique du back-office par
// polling (audit 2026-08-24, préféré à WebSocket/SSE : zéro nouvelle dépendance, zéro connexion
// persistante à gérer, cohérent avec node-cron déjà en place — voir l'audit pour le détail des
// options écartées). Renvoie un seul horodatage (MAX(date_action) de journal_audit, scopé à
// l'entité) : chaque page back-office compare cette valeur à la dernière connue côté client
// (useRafraichissementAuto.js) et ne redéclenche son fetch existant que si elle a changé — cette
// route ne renvoie donc jamais les données elles-mêmes, seulement le signal "quelque chose a
// changé, va re-vérifier".
router.get('/derniere-modification', requirePermission('toutBackOffice'), async (req, res, next) => {
  try {
    const derniereModification = await dossierService.obtenirDerniereModification(req.entite);
    res.json({ derniereModification });
  } catch (erreur) {
    next(erreur);
  }
});

// Export ZIP groupé (barre d'actions groupées, "Dossiers candidats", audit 2026-08-24) — mêmes
// rôles que l'export ZIP par dossier (exportPieces, pieces.routes.js) : ce module ne
// réexporte pas cette constante (déclarée localement là-bas), redéclarée ici à l'identique, même
// convention que le reste du projet (voir CLAUDE.md, dupliqué plutôt que partagé pour quelques
// lignes de données).
// Rôle Recruteur retiré — voir suppression du rôle en base.

// Même schéma CSV que historiqueRendezvousQuerySchema plus bas (dossierIds="12,45,67") — pas
// partagé entre les deux : ce fichier duplique déjà ce patron pour /rendezvous/historique, une
// même page. z.coerce.number().int().positive() réécrit ici plutôt que de référencer
// idPositifSchema (déclaré plus bas dans ce fichier, hors d'atteinte à ce point du chargement du
// module — `const` n'est pas hissé comme une déclaration de fonction).
const exportZipGroupeQuerySchema = z.object({
  dossierIds: z
    .string()
    .trim()
    .min(1)
    .transform((valeur) => valeur.split(','))
    .pipe(z.array(z.coerce.number().int().positive()).min(1)),
});

// Remplace les caractères qui casseraient l'arborescence de l'archive (un "/" dans un nom/prénom
// créerait un sous-dossier imprévu) — improbable en pratique (voir NOM_REGEX, dossierService.js,
// qui n'autorise déjà que lettres/espaces/tirets/apostrophes à la saisie) mais ce module ne
// dépend pas de cette validation amont pour rester correct par lui-même.
function nettoyerSegmentChemin(valeur) {
  return valeur.replace(/[\\/]/g, '-');
}

const exportVivierBodySchema = z.object({
  dossierIds: z.array(z.number().int().positive()).min(1, 'Aucun dossier à exporter.').max(10000),
  // Filtres affichés au moment de l'export, tels que la page les décrit : conservés dans le journal d'audit.
  filtres: z.record(z.string().max(100), z.string().max(500)).default({}),
});

// POST /api/dossiers/export-vivier { dossierIds, filtres } — fichier Excel (.xlsx) du vivier (dernier choix de
// chaque candidat, horodatage, version de la notice) pour les dossiers EXACTEMENT tels qu'affichés à l'écran (la page envoie leurs identifiants : même liste, mêmes
// filtres). Admin et RH seulement (contrôle serveur, rôles supplémentaires compris). POST et non GET : la liste peut
// être longue. Aucun NIR ni image dans le fichier ; chaque export est tracé dans journal_audit.
router.post('/export-vivier', requirePermission('vivierDossiers'), async (req, res, next) => {
  try {
    const { dossierIds, filtres } = exportVivierBodySchema.parse(req.body);
    const bd = await obtenirKnex();
    const { lignes, contenu } = await exportVivier.exporter(bd, req.entite, [...new Set(dossierIds)]);
    const nom = exportVivier.nomFichier(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date()));
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'vivier_export',
      tableCible: 'dossiers',
      cibleId: 0,
      donnees: { nombreDossiers: lignes.length, filtres, dossierIds: lignes.map(({ numero }) => numero), fichier: nom },
      adresseIp: req.ip,
    });
    res.set('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.set('Content-Disposition', `attachment; filename="${nom}"`);
    res.send(contenu);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: erreur.issues[0]?.message ?? 'Paramètres invalides.', details: erreur.flatten() });
    }
    if (erreur instanceof exportVivier.ErreurDossiersIntrouvables) {
      return res.status(404).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// GET /api/dossiers/pieces/export-zip-groupe?dossierIds=12,45,67 — une seule archive ZIP pour
// plusieurs dossiers sélectionnés (barre d'actions groupées, "Dossiers candidats"), un
// sous-dossier "Dossier N°dossier - NOM Prénom" par candidat contenant ses pièces déjà chargées.
// Distinct de GET /api/dossiers/:dossierId/pieces/export-zip (pieces.routes.js, un seul dossier, archive
// plate) : cette route-ci vit dans ce fichier (pas pieces.routes.js, monté sur
// '/api/dossiers/:dossierId/pieces') car elle porte sur une LISTE de dossiers, pas un dossierId
// de l'URL. Déclarée avant '/pieces/:pieceId' n'existe pas ici (routeur distinct) — aucune
// collision possible.
//
// Réutilise pieceJustificativeService.listerPiecesJustificativesAvecContenu tel quel, un appel
// par dossier (déjà garde l'appartenance à l'entité, voir son commentaire d'en-tête) : un
// dossierId invalide (autre entité, supprimé) ou un échec de récupération auprès du connecteur de
// stockage n'interrompt jamais l'export des AUTRES dossiers de la sélection — même philosophie de
// résilience que l'export individuel (pièces manquantes -> manifeste texte, jamais un 404/500
// global), étendue ici au niveau du dossier entier plutôt que de la pièce.
router.get('/pieces/export-zip-groupe', requirePermission('exportPiecesGroupe'), async (req, res, next) => {
  try {
    const { dossierIds } = exportZipGroupeQuerySchema.parse(req.query);
    // Rôle limité à une entité : un dossier hors périmètre dans la sélection refuse tout l'export.
    const refus = await messageRefusListeDossiers(await db.obtenirKnex(), req.entite.id, dossierIds, perimetreDossiersPourRole(rolesDe(req.utilisateur)));
    if (refus) return res.status(403).json({ erreur: refus });
    const resumes = await dossierService.listerResumesParIds(req.entite, dossierIds);
    const resumeParId = new Map(resumes.map((resume) => [resume.id, resume]));

    res.set('Content-Type', 'application/zip');
    res.set('Content-Disposition', 'attachment; filename="pieces-justificatives-groupe.zip"');

    const archive = new ZipArchive({ zlib: { level: 9 } });
    // Même limite qu'en export individuel (pieces.routes.js) : une erreur de streaming survient
    // après l'envoi des en-têtes ci-dessus, impossible de renvoyer un JSON d'erreur propre à ce
    // stade.
    archive.on('error', (erreur) => {
      console.error('Échec de génération du ZIP groupé de pièces justificatives :', erreur.message);
      res.destroy();
    });
    archive.pipe(res);

    const dossiersEnEchec = [];
    let nombrePiecesTotal = 0;

    // Séquentiel plutôt que Promise.all sur toute la sélection : chaque dossier ouvre déjà ses
    // propres téléchargements en parallèle (voir listerPiecesJustificativesAvecContenu), borner la
    // concurrence dossier par dossier évite d'ouvrir des dizaines de connexions simultanées vers
    // le connecteur de stockage sur une grosse sélection.
    for (const dossierId of dossierIds) {
      const resume = resumeParId.get(dossierId);
      if (!resume) {
        dossiersEnEchec.push(`Dossier ${dossierId} : introuvable pour l'entité « ${req.entite.code} ».`);
        continue;
      }
      const nomDossier = `Dossier ${dossierId} - ${nettoyerSegmentChemin(resume.candidat_nom)} ${nettoyerSegmentChemin(resume.candidat_prenom)}`;

      try {
        const { fichiers, manquantes } = await pieceJustificativeService.listerPiecesJustificativesAvecContenu(
          req.entite,
          dossierId,
        );
        for (const fichier of fichiers) {
          archive.append(fichier.contenu, { name: `${nomDossier}/${fichier.typePieceCode}_${fichier.nomFichier}` });
        }
        nombrePiecesTotal += fichiers.length;
        if (manquantes.length > 0) {
          const lignes = manquantes.map((piece) => `- ${piece.typePieceCode} (${piece.nomFichier}) : ${piece.erreur}`);
          archive.append(
            `${manquantes.length} pièce(s) n'ont pas pu être récupérées depuis le stockage documentaire et sont absentes de ce sous-dossier :\n\n${lignes.join('\n')}\n`,
            { name: `${nomDossier}/_pieces_manquantes.txt` },
          );
        }
        if (fichiers.length === 0 && manquantes.length === 0) {
          archive.append('Aucune pièce justificative pour ce dossier.\n', { name: `${nomDossier}/_aucune_piece.txt` });
        }
      } catch (erreurDossier) {
        dossiersEnEchec.push(`${nomDossier} : ${erreurDossier.message}`);
      }
    }

    // Manifeste GLOBAL à la racine de l'archive (pas un seul sous-dossier) : distinct des
    // manifestes par dossier ci-dessus, celui-ci couvre les dossiers ENTIERS qui n'ont pas pu être
    // traités du tout (pas de piste "manquantes" propre à leur intérieur, puisqu'ils n'ont jamais
    // été ouverts).
    if (dossiersEnEchec.length > 0) {
      archive.append(
        `${dossiersEnEchec.length} dossier(s) n'ont pas pu être exportés :\n\n${dossiersEnEchec.join('\n')}\n`,
        { name: '_dossiers_en_echec.txt' },
      );
    }

    await archive.finalize();

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'pieces_justificatives_export_zip_groupe',
      tableCible: 'pieces_justificatives',
      cibleId: 0,
      donnees: {
        dossierIds,
        nombreDossiers: dossierIds.length,
        nombrePieces: nombrePiecesTotal,
        nombreDossiersEnEchec: dossiersEnEchec.length,
      },
      adresseIp: req.ip,
    });
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: 'Données invalides.', details: erreur.flatten() });
    }
    next(erreur);
  }
});

// GET /api/dossiers/relances/motifs-resultat — résultats de relance configurés pour l'entité
// courante (table `motifs`, categorie 'resultat_relance'), pas propre à un dossier en
// particulier : sert à construire le formulaire d'ajout d'une relance sans coder de code en dur
// côté front (voir core/dossier/HistoriqueRelances.jsx). Vit ici plutôt que dans
// relances.routes.js (monté sur '/api/dossiers/:dossierId/relances') car cette liste ne dépend
// d'aucun dossierId — même logique que GET /api/dossiers/statuts ci-dessus.
router.get('/relances/motifs-resultat', requirePermission('consultationDossiers'), async (req, res, next) => {
  try {
    const motifs = await relanceService.listerMotifsResultatRelance(req.entite);
    res.json(motifs);
  } catch (erreur) {
    next(erreur);
  }
});

const idPositifSchema = z.coerce.number().int().positive();

const rendezvousTestQuerySchema = z.object({
  aVenir: z.enum(['true', 'false']).optional(),
  formateurId: z.coerce.number().int().positive().optional(),
  // 'AAAA-MM-JJ', bornes du calendrier de disponibilité formateur (dateFin exclusive) — voir
  // CalendrierDisponibiliteFormateur.jsx.
  dateDebut: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dateFin: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

// GET /api/dossiers/rendezvous — vue d'ensemble des rendez-vous de test, tous dossiers
// confondus pour Accueil/Coordination/Recruteur/Admin (page Planification, CLAUDE.md : "planifie
// les tests") — filtrable par aVenir (statut prevu/confirme + date future), par formateurId, et
// par plage de dates (dateDebut/dateFin, pour le calendrier mensuel de disponibilité). Distinct de
// GET /api/dossiers/:dossierId/rendezvous (rendezvous.routes.js), qui liste les rendez-vous d'UN
// dossier précis — même logique "pas propre à un dossier en particulier" que les routes de
// motifs ci-dessous.
//
// Formateur/Inspecteur : ne voient QUE leurs propres rendez-vous assignés,
// jamais ceux d'un autre formateur/inspecteur — `formateurId` reçu en query est donc IGNORÉ pour
// ces deux rôles et remplacé par req.utilisateur.id, quoi qu'envoie le client. Restriction posée
// ici, côté serveur, pas seulement par le masquage du sélecteur "Formateur" côté front
// (Planification.jsx) : un appel direct à cette route avec un autre formateurId doit rester sans
// effet pour ces rôles, même principe que modificationInscription plus bas dans ce fichier.
router.get('/rendezvous', requirePermission('consultationRendezvousTest'), async (req, res, next) => {
  try {
    const { aVenir, formateurId, dateDebut, dateFin } = rendezvousTestQuerySchema.parse(req.query);
    // Formateur/Inspecteur limités à leurs propres rendez-vous, Inspecteur limité en plus au
    // secteur Tertiaire — voir rendezvousService.filtresListeRendezvousTestParRole.
    const filtresRole = rendezvousService.filtresListeRendezvousTestParRole({
      roleCode: rolesDe(req.utilisateur),
      utilisateurId: req.utilisateur.id,
      formateurIdDemande: formateurId,
    });
    const rendezvous = await rendezvousService.listerRendezvousTest(req.entite, {
      aVenirSeulement: aVenir === 'true',
      formateurId: filtresRole.formateurId,
      typePoste: filtresRole.typePoste,
      dateDebut,
      dateFin,
    });
    res.json(rendezvous);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: 'Données invalides.', details: erreur.flatten() });
    }
    next(erreur);
  }
});

// dossierIds="12,45,67" (CSV, pas de tableau répété en query string — plus simple à construire
// côté front, voir services/rendezvousService.js) — transformé puis validé comme un tableau
// d'entiers positifs non vide via .pipe().
const historiqueRendezvousQuerySchema = z.object({
  dossierIds: z
    .string()
    .trim()
    .min(1)
    .transform((valeur) => valeur.split(','))
    .pipe(z.array(idPositifSchema).min(1)),
});

// GET /api/dossiers/rendezvous/historique?dossierIds=12,45,67 — historique COMPLET (passé et
// futur, tous statuts, catégorisés) des rendez-vous de test d'un ou plusieurs dossiers (bouton
// "Voir l'historique des rendez-vous sélectionnés", page Planification côté Coordination) — voir
// rendezvousService.listerHistoriqueRendezvousDossiers pour la logique de catégorisation
// (À venir/Honoré/NSPP/Annulé/Replanifié/À traiter/Dossier clos — libellés décidés côté front,
// PanneauHistoriqueRendezvous.jsx, cette route ne renvoie que les codes catégorie). Distinct de
// GET /api/dossiers/rendezvous
// ci-dessus (rendez-vous À VENIR uniquement, tous dossiers confondus) : ici c'est l'inverse,
// TOUT l'historique mais seulement des dossiers demandés. Déclarée avant '/rendezvous/
// motifs-desistement' ci-dessous : simple ordre de lecture, aucune collision possible entre
// segments littéraux distincts.
router.get('/rendezvous/historique', requirePermission('consultationDossiers'), async (req, res, next) => {
  try {
    const { dossierIds } = historiqueRendezvousQuerySchema.parse(req.query);
    const refus = await messageRefusListeDossiers(await db.obtenirKnex(), req.entite.id, dossierIds, perimetreDossiersPourRole(rolesDe(req.utilisateur)));
    if (refus) return res.status(403).json({ erreur: refus });
    const historique = await rendezvousService.listerHistoriqueRendezvousDossiers(req.entite, dossierIds);
    res.json(historique);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: 'Données invalides.', details: erreur.flatten() });
    }
    next(erreur);
  }
});

// GET /api/dossiers/rendezvous/motifs-desistement — motifs de désistement configurés pour
// l'entité courante (table `motifs`, categorie 'desistement'), pas propre à un dossier en
// particulier — même logique que GET /api/dossiers/relances/motifs-resultat ci-dessus.
router.get('/rendezvous/motifs-desistement', requirePermission('consultationDossiers'), async (req, res, next) => {
  try {
    const motifs = await rendezvousService.listerMotifsDesistement(req.entite);
    res.json(motifs);
  } catch (erreur) {
    next(erreur);
  }
});

// GET /api/dossiers/transitions/motifs?codeAction=X — motifs configurés pour une action de la
// machine à états (categorie === codeAction, voir core/workflow/workflowEngine.js), pas propre à
// un dossier en particulier — même logique que les deux routes de motifs ci-dessus. Sert au
// back-office recruteur à construire le sélecteur de motif d'une décision (ex. rejeter_dossier)
// sans connaître les codes possibles à l'avance.
router.get('/transitions/motifs', requirePermission('consultationDossiers'), async (req, res, next) => {
  try {
    const { codeAction } = z.object({ codeAction: z.string().trim().min(1) }).parse(req.query);
    const motifs = await workflowEngine.listerMotifsPourAction(req.entite, codeAction);
    res.json(motifs);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: 'Données invalides.', details: erreur.flatten() });
    }
    next(erreur);
  }
});

// GET /api/dossiers/:dossierId — un seul dossier (statut + nom/prénom du candidat déjà joints,
// voir dossierService.obtenirDossier), pour un écran qui a besoin d'identifier le candidat sans
// recharger la liste complète de l'entité (ex. en-tête de CaptureTablette.jsx). Déclarée en
// dernier, après toutes les routes à segment littéral ci-dessus ('/statuts', '/rendezvous', ...) :
// un ':dossierId' générique enregistré plus tôt les intercepterait (ex. '/statuts' matchant
// dossierId='statuts'). Aucune collision avec les routeurs montés séparément sur
// '/api/dossiers/:dossierId/pieces' etc. (voir app.js) : ce pattern à un seul segment ne matche
// pas un chemin qui a un segment de plus.
//
// Formateur/Inspecteur ajoutés ici (audit 2026-08-20, bouton "Voir le dossier" sur Suivi des
// tests) — même résumé de dossier (jamais le NIR, jamais les pièces) que lectureInscription
// leur accorde déjà pour la section "Informations d'inscription complètes" ; sert ici uniquement
// à afficher le titre "Dossier #X - NOM Prénom" de la fiche (Relances.jsx) — pas d'accès à
// GET /api/dossiers (liste complète), resté fermé à ces deux rôles.
router.get('/:dossierId', requirePermission('lectureInscription'), async (req, res, next) => {
  try {
    const dossier = await dossierService.obtenirDossier(req.entite, req.params.dossierId);
    if (!dossier) {
      return res.status(404).json({ erreur: `Dossier "${req.params.dossierId}" introuvable.` });
    }
    res.json(dossier);
  } catch (erreur) {
    next(erreur);
  }
});

// GET /api/dossiers/:dossierId/inscription — candidat (hors NIR, jamais déchiffré pour un
// affichage back-office générique, voir dossierRepository.trouverInscriptionCompleteParDossierId)
// + tous les blocs de dossier_donnees_formulaire déjà enregistrés pour ce dossier, pour la
// section repliable "Informations d'inscription complètes" (Validation.jsx/Relances.jsx, et
// désormais GrilleEvaluation.jsx pour Formateur/Inspecteur, voir lectureInscription
// déclaré plus haut avec les autres rôles).
router.get('/:dossierId/inscription', requirePermission('lectureInscription'), async (req, res, next) => {
  try {
    const inscription = await dossierService.obtenirInscriptionComplete(req.entite, req.params.dossierId);
    if (!inscription) {
      return res.status(404).json({ erreur: `Dossier "${req.params.dossierId}" introuvable.` });
    }
    res.json(inscription);
  } catch (erreur) {
    next(erreur);
  }
});

// POST /api/dossiers/:dossierId/vivier/retrait — le candidat retire son accord pour le vivier (demande reçue par
// l'accueil) : nouvelle ligne « accepte = false », l'accord initial reste dans l'historique. Tracé dans journal_audit.
router.post('/:dossierId/vivier/retrait', requirePermission('vivierRetrait'), async (req, res, next) => {
  try {
    const vivier = await vivierService.retirerAccord(req.entite, req.params.dossierId, {
      utilisateurId: req.utilisateur.id,
      adresseIp: req.ip,
    });
    res.json({ vivier });
  } catch (erreur) {
    if (erreur instanceof vivierService.ErreurDossierIntrouvable) {
      return res.status(404).json({ erreur: erreur.message });
    }
    if (erreur instanceof vivierService.ErreurPasDansLeVivier) {
      return res.status(409).json({ erreur: erreur.message });
    }
    next(erreur);
  }
});

// GET /api/dossiers/:dossierId/evaluation — critères/réponses de la dernière évaluation de test
// soumise pour ce dossier (demande utilisateur 2026-09-10 : rendre les critères de validation de
// test visibles depuis la fiche dossier "Étudier le dossier", Validation.jsx — seulement une fois
// un test effectué). Réservée à consultationDossiers (Accueil/Coordination, Admin) : les
// routes /api/evaluations/* elles-mêmes leur sont fermées (voir evaluations.routes.js,
// evaluation, qui n'inclut ni ACCUEIL_COORDINATION), ce module leur reste donc autrement
// inaccessible — cette route dédiée, scopée par dossierId plutôt que par evaluationId, comble ce
// trou sans élargir l'accès de Formateur/Inspecteur aux évaluations d'un autre.
// `null` (200, pas 404) si aucun test n'a encore été évalué pour ce dossier — c'est l'état normal
// tant qu'aucun test n'a eu lieu, pas une erreur (voir evaluationEngine.obtenirDetailEvaluationDossier) :
// au front de ne simplement rien afficher dans ce cas plutôt que de traiter ça comme un échec de
// chargement.
router.get('/:dossierId/evaluation', requirePermission('listeDossiers'), async (req, res, next) => {
  try {
    const detail = await evaluationEngine.obtenirDetailEvaluationDossier(req.entite, req.params.dossierId);
    res.json(detail);
  } catch (erreur) {
    next(erreur);
  }
});

// Correction d'une erreur de saisie du candidat après coup (bouton "Modifier",
// InformationsInscription.jsx) — réservée à Accueil/Coordination et Admin (voir CLAUDE.md,
// demande explicite : ni Recruteur, ni Formateur/Inspecteur). Restriction posée ICI, au niveau de
// la route, pas seulement en affichage front (le bouton "Modifier" y est masqué pour les autres
// rôles, mais un appel API direct doit être refusé indépendamment de ce masquage) — même principe
// que le reste de ce fichier (chaque route pose sa propre restriction, jamais héritée d'un autre
// contrôle supposé déjà fait ailleurs).

router.patch('/:dossierId/inscription', requirePermission('modificationInscription'), async (req, res, next) => {
  try {
    const inscription = await dossierService.modifierInscription(req.entite, req.params.dossierId, req.body);
    if (!inscription) {
      return res.status(404).json({ erreur: `Dossier "${req.params.dossierId}" introuvable.` });
    }

    const bd = await obtenirKnex();
    await journalAudit.enregistrerAction(bd, {
      utilisateurId: req.utilisateur.id,
      entiteId: req.entite.id,
      action: 'dossier_inscription_modifiee',
      tableCible: 'dossiers',
      cibleId: Number(req.params.dossierId),
      adresseIp: req.ip,
    });

    res.json(inscription);
  } catch (erreur) {
    if (erreur instanceof z.ZodError) {
      return res.status(400).json({ erreur: 'Données invalides.', details: erreur.flatten() });
    }
    if (erreur instanceof dossierService.ErreurInscriptionConflit) {
      return res.status(409).json({ erreur: erreur.message, champ: erreur.champ });
    }
    next(erreur);
  }
});

// POST /api/dossiers/:dossierId/disponibilite-embauche — corrige la disponibilité d'un candidat
// "Validé - prêt à l'embauche" (audit 2026-09-28, filtre "Disponibilité des candidats prêts à
// l'embauche") — RÉUTILISE modificationInscription (demande utilisateur explicite point 4) :
// mêmes rôles que le bouton "Modifier" de la fiche dossier, cohérent (même nature d'action :
// corriger une donnée déclarative du candidat, jamais Formateur/Inspecteur). Toute la validation
// métier (dates, commentaire obligatoire, dossier au bon statut) vit dans
// disponibiliteEmbaucheService, cette route ne fait que traduire ses erreurs en codes HTTP.
router.post(
  '/:dossierId/disponibilite-embauche',
  requirePermission('modificationInscription'),
  async (req, res, next) => {
    try {
      const correction = await disponibiliteEmbaucheService.corrigerDisponibiliteEmbauche(
        req.entite,
        req.params.dossierId,
        req.body,
        { utilisateurId: req.utilisateur.id, adresseIp: req.ip },
      );
      if (!correction) {
        return res.status(404).json({ erreur: `Dossier "${req.params.dossierId}" introuvable.` });
      }
      res.status(201).json(correction);
    } catch (erreur) {
      if (erreur instanceof z.ZodError) {
        // Message précis lié au champ en cause plutôt que le générique "Données invalides."
        // (bug 2026-09-28) : schemaCorrection porte déjà un message explicite sur chaque règle
        // (date de début obligatoire, date de fin invalide/antérieure, commentaire obligatoire),
        // ne pas les jeter au profit d'un message plat — `erreur.errors[0]` est le premier échec
        // rencontré par Zod, suffisant ici vu qu'un seul champ est en cause à la fois dans ce
        // formulaire.
        return res.status(400).json({ erreur: erreur.errors[0]?.message ?? 'Données invalides.', details: erreur.flatten() });
      }
      if (erreur instanceof disponibiliteEmbaucheService.ErreurDisponibiliteEmbaucheInvalide) {
        return res.status(400).json({ erreur: erreur.message });
      }
      next(erreur);
    }
  },
);

module.exports = router;
// Attachée sur l'objet router (même patron que transitions.routes.js/
// supprimerEvenementsOutlookRendezvousNeutralises, aucune convention de test HTTP dans ce projet) —
// permet au test (dossiers.routes.test.js) de vérifier directement la VRAIE liste de rôles plutôt
// que de la deviner/dupliquer, pour ne jamais dériver silencieusement de ce qui est réellement
// monté sur GET /suivi-formation ci-dessus.
// Même raison, pour le test de la nouvelle route POST /:dossierId/disponibilite-embauche
//.
