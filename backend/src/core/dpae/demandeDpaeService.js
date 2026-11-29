// Orchestration des demandes DPAE — module spécifique à ACCECIT (voir Modularité, CLAUDE.md :
// pas de moteur générique configurable par entité ici, décision actée avec l'utilisateur), même
// découpage repository/service que le reste du projet (voir relanceService.js).

const db = require('../../db/knex');
const demandeDpaeRepository = require('./demandeDpaeRepository');
const notesDemandeDpaeRepository = require('./notesDemandeDpaeRepository');
const notificationService = require('../notifications/notificationService');
const notificationsDpae = require('./notificationsDpae');
const siteAffectationRepository = require('./siteAffectationRepository');
const journalAudit = require('../audit/journalAudit');
const statutsDpae = require('./statutsDpae');
const entiteDpae = require('./entiteDpae');
const formulaireTertiaire = require('./formulaireTertiaire');
const { champsModifies } = require('./champsDemandeDpae');
const { aPermission, rolesAvecPermission, creationDpaeSoumiseAuPlanning } = require('../auth/permissions');
const { ENTITES } = require('../auth/rbac');
const embaucheSuiteDpaeService = require('./embaucheSuiteDpaeService');
const pegaseSalarieService = require('../../integrations/pegase/pegaseSalarieService');

class ErreurDemandeIntrouvable extends Error {}
// Transition refusée : la demande n'est pas (ou plus) dans un statut qui l'autorise.
class ErreurDemandeDejaTraitee extends Error {}
// Verrouillage optimiste : la demande a changé entre la lecture du client et son écriture.
class ErreurDemandeModifiee extends Error {
  constructor() {
    super('Cette demande a été modifiée entre-temps. Rechargez-la.');
  }
}
// Modification refusée : ni l'auteur de la demande ni un rôle autorisé à modifier celles des autres
// (traduit en 403 par dpae.routes.js).
class ErreurModificationInterdite extends Error {
  constructor() {
    super('Rôle insuffisant pour cette action.');
  }
}
// Modification sans la note exigée au retour d'un renvoi ou d'une mise en attente (traduit en 400).
class ErreurNoteModificationObligatoire extends Error {
  constructor() {
    super('Une note sur la modification est obligatoire pour cette demande.');
  }
}
// Envoi au Planning refusé : demande d'un autre auteur pour un Inspecteur Hôtellerie (403, message affiché tel quel).
class ErreurEnvoiPlanningInterdit extends ErreurModificationInterdite {
  constructor() {
    super();
    this.message = 'Vous ne pouvez envoyer au Planning que vos propres demandes.';
  }
}
// Retransmission à la RH refusée : demande d'un autre auteur pour un Inspecteur Hôtellerie (403, message affiché tel quel).
class ErreurRetransmissionInterdite extends ErreurModificationInterdite {
  constructor() {
    super();
    this.message = 'Vous ne pouvez transmettre à la RH que vos propres demandes.';
  }
}
// Classement sans suite refusé : demande d'un autre auteur pour un Inspecteur Hôtellerie (403, message
// affiché tel quel).
class ErreurClassementInterdit extends ErreurModificationInterdite {
  constructor() {
    super();
    this.message = 'Vous ne pouvez classer sans suite que vos propres demandes.';
  }
}
// Accès à une demande d'une autre entité (Hôtellerie / Tertiaire) : 403 avec un message précisant qui la
// traite (voir entiteDpae.messageRefusEntite).
class ErreurEntiteHorsPerimetre extends ErreurModificationInterdite {
  constructor(message) {
    super();
    this.message = message;
  }
}
// Renvoi au formateur sans motif (traduit en 400, message affiché tel quel).
class ErreurMotifRenvoiObligatoire extends Error {
  constructor() {
    super('Le motif du renvoi est obligatoire.');
  }
}
// Site(s) d'affectation inexistant(s), inactif(s) ou d'une autre entité (voir creerEtEnvoyer) —
// traduit en 400 avec son message par dpae.routes.js.
class ErreurSitesAffectationInvalides extends Error {}
// Export PDF groupé : au moins une demande de la sélection hors périmètre — toute la
// requête est refusée (403 dans dpae.routes.js), jamais de ZIP partiel.
class ErreurExportDemandesRefuse extends Error {}

// Refuse (403) une demande hors du périmètre d'entité du rôle, avant tout autre contrôle.
function verifierEntiteAccessible(roleCode, demande) {
  const message = entiteDpae.messageRefusEntite(roleCode, demande);
  if (message) throw new ErreurEntiteHorsPerimetre(message);
}

async function verifierDemandeExiste(bd, entite, demandeId) {
  const demande = await demandeDpaeRepository.trouverDemandeParId(bd, entite.id, demandeId);
  if (!demande) {
    throw new ErreurDemandeIntrouvable(`Demande DPAE "${demandeId}" introuvable pour l'entité « ${entite.code} ».`);
  }
  return demande;
}

// Chaque id doit exister, être actif et appartenir à l'entité : un seul id invalide refuse toute
// la demande (création comme modification) AVANT la moindre écriture.
// Demande du Tertiaire : sites du Tertiaire uniquement (`secteur`), sinon liste historique de l'Hôtellerie.
async function verifierSitesValides(trx, entite, sitesAffectationIds, secteur = 'hotellerie') {
  const idsValides = await siteAffectationRepository.listerIdsSitesValides(trx, entite.id, sitesAffectationIds, secteur);
  const idsInvalides = sitesAffectationIds.filter((id) => !idsValides.includes(id));
  if (idsInvalides.length > 0) {
    throw new ErreurSitesAffectationInvalides(
      secteur === 'tertiaire'
        ? `Site(s) d'affectation introuvable(s), inactif(s) ou hors des sites du Tertiaire : ${idsInvalides.join(', ')}. La demande n'a pas été enregistrée.`
        : `Site(s) d'affectation introuvable(s), inactif(s) ou d'une autre entité : ${idsInvalides.join(', ')}. La demande n'a pas été enregistrée.`,
    );
  }
}

// Crée directement la demande (pas de brouillon intermédiaire, voir migration 066). Une demande
// d'un rôle « soumis au Planning » (Inspecteur Hôtellerie, Formateur Tertiaire) démarre « À valider par le Planning », sans
// date d'envoi à la RH, et le Planning en est notifié ; toute autre démarre « À traiter », envoyée à la RH
// à l'instant, et la RH en est notifiée.
//
// Sites d'affectation (référentiel `sites_affectation`, migration 069) : la demande et ses liens sont
// enregistrés dans UNE SEULE transaction — aucun enregistrement partiel en cas d'erreur. Chaque id
// est d'abord vérifié (existant, actif, de cette entité) ; un seul id invalide refuse toute la
// demande AVANT la moindre écriture. La présence d'au moins un site et l'absence de doublon sont déjà
// garanties par la route (dpae.routes.js, demandeBodySchema).
async function creerEtEnvoyer(entite, demandeurId, donnees, { roleCode } = {}) {
  const bd = await db.obtenirKnex();
  const { sitesAffectationIds = [], ...champsDemande } = donnees;
  const soumiseAuPlanning = creationDpaeSoumiseAuPlanning(roleCode);
  const tertiaire = entiteDpae.entiteDeLaDivision(champsDemande.division) === ENTITES.TERTIAIRE;
  const statut = soumiseAuPlanning ? statutsDpae.STATUT_A_VALIDER_PLANNING : statutsDpae.STATUT_INITIAL;
  return bd.transaction(async (trx) => {
    await verifierSitesValides(trx, entite, sitesAffectationIds, tertiaire ? 'tertiaire' : 'hotellerie');
    const demandeId = await demandeDpaeRepository.creerDemande(trx, {
      ...champsDemande,
      entiteId: entite.id,
      demandeurId,
      statut,
    });
    await siteAffectationRepository.lierSitesDemande(trx, demandeId, sitesAffectationIds);
    const demandeCreee = {
      id: demandeId,
      statut,
      demandeur_id: demandeurId,
      salarie_prenom: champsDemande.salariePrenom,
      salarie_nom: champsDemande.salarieNom,
      division: champsDemande.division,
      date_envoi_rh: null,
    };
    await notificationsDpae.notifierAction(trx, entite, demandeCreee, {
      auteurId: demandeurId,
      type: soumiseAuPlanning ? 'demande_dpae_a_valider' : 'demande_dpae_transmise',
      action: 'demande créée',
      parties: [soumiseAuPlanning ? notificationsDpae.PARTIE_PLANNING : notificationsDpae.PARTIE_RH],
      rhConcernee: !soumiseAuPlanning,
    });
    return demandeId;
  });
}

// ---------------------------------------------------------------------------------------------
// Consultation (périmètre révisé le 2026-09-30, demande utilisateur — voir rbac.js)
// ---------------------------------------------------------------------------------------------

// Périmètre effectif de la liste de suivi : 'toutes' (toutes les demandes de l'entité) ou 'mes'
// (celles dont l'utilisateur est l'auteur). Seuls les rôles de dpaeConsultationToutes
// peuvent obtenir 'toutes' (défaut pour eux) ; pour les autres rôles autorisés à consulter, c'est
// TOUJOURS 'mes', quoi que demande le client. Fonction pure, testable sans base.
function perimetreSuivi({ roleCode, perimetreDemande }) {
  if (!aPermission(roleCode, 'dpaeConsultationToutes')) return 'mes';
  return perimetreDemande === 'mes' ? 'mes' : 'toutes';
}

// Statuts d'avant l'envoi à la RH : invisibles pour un rôle sans dpaeVoitFilePlanning (la RH).
function statutsMasquesPour(roleCode) {
  return aPermission(roleCode, 'dpaeVoitFilePlanning') ? [] : statutsDpae.STATUTS_AVANT_RH;
}

function peutVoirStatut(roleCode, statut) {
  return !statutsMasquesPour(roleCode).includes(statut);
}

// La RH ne voit pas une demande classée sans suite avant tout envoi à la RH (date_envoi_rh nulle) : elle
// ne l'a jamais eue. Elle voit celles classées après l'envoi. Les rôles qui voient la file du Planning
// (Planning, Admin, Inspecteur Hôtellerie) voient toutes celles qui les concernent.
function masqueClasseesNonTransmises(roleCode) {
  return !aPermission(roleCode, 'dpaeVoitFilePlanning');
}

// Visibilité d'une demande donnée pour un rôle : son statut, puis le cas des classées non transmises.
function peutVoirDemande(roleCode, demande) {
  if (!entiteDpae.demandeDansLePerimetre(roleCode, demande)) return false;
  if (!peutVoirStatut(roleCode, demande.statut)) return false;
  return !(demande.statut === statutsDpae.STATUT_CLASSEE_SANS_SUITE && !demande.date_envoi_rh && masqueClasseesNonTransmises(roleCode));
}

// Une fiche est consultable par un rôle qui voit toutes les demandes, ou par son auteur s'il a un
// rôle de consultation. Accueil/Coordination et tout autre rôle : jamais (même auteur d'une demande
// ancienne). L'entité est déjà garantie par la recherche de la demande elle-même (entite_id).
function peutConsulterDemande({ roleCode, utilisateurId, demande }) {
  if (!peutVoirDemande(roleCode, demande)) return false;
  if (aPermission(roleCode, 'dpaeConsultationToutes')) return true;
  return aPermission(roleCode, 'dpaeConsultation') && demande.demandeur_id === utilisateurId;
}

// Ajoute à chaque demande ses sites liés ([{ id, nom, initiales }], triés par nom) — tableau vide
// pour une demande antérieure au référentiel, dont l'affichage retombe alors sur l'ancien texte
// `hotel`. Une seule requête pour toute la liste (pas une par demande).
async function ajouterSites(bd, demandes) {
  const liens = await siteAffectationRepository.listerSitesParDemandes(
    bd,
    demandes.map((demande) => demande.id),
  );
  return demandes.map((demande) => ({
    ...demande,
    sites_affectation: liens
      .filter((lien) => lien.demande_dpae_id === demande.id)
      .map(({ id, nom, initiales }) => ({ id, nom, initiales })),
  }));
}

// Liste de suivi (« Suivi des demandes DPAE ») — toujours limitée à l'entité courante, plus récentes
// d'abord, tous statuts. `perimetre` résolu par perimetreSuivi ci-dessus.
async function listerSuivi(entite, { utilisateurId, roleCode, perimetreDemande }) {
  const bd = await db.obtenirKnex();
  const perimetre = perimetreSuivi({ roleCode, perimetreDemande });
  const demandes =
    perimetre === 'toutes'
      ? await demandeDpaeRepository.listerDemandesPourRh(bd, entite.id, null, statutsMasquesPour(roleCode), masqueClasseesNonTransmises(roleCode), entiteDpae.entiteDuRole(roleCode))
      : await demandeDpaeRepository.listerDemandesParDemandeur(bd, entite.id, utilisateurId, statutsMasquesPour(roleCode), masqueClasseesNonTransmises(roleCode), entiteDpae.entiteDuRole(roleCode));
  return ajouterSites(bd, demandes);
}

// File des demandes que le Planning doit valider (« À valider par le Planning », puis « Renvoyée à
// l'inspecteur »), sites d'affectation inclus. L'accès (dpaeValidationPlanning) est vérifié par la route.
async function listerAValider(entite, { roleCode } = {}) {
  const bd = await db.obtenirKnex();
  return ajouterSites(bd, await demandeDpaeRepository.listerDemandesAValider(bd, entite.id, entiteDpae.entiteDuRole(roleCode, 'dpaeValidationPlanning')));
}

// statut par défaut : statut initial (file à traiter) — un appelant qui veut l'historique complet
// (traitées incluses) passe explicitement statut=null (voir dpae.routes.js, ?statut=tous).
// Sites d'affectation inclus (2026-10-02 : colonne « Site(s) d'affectation » de la liste RH), même
// forme que listerSuivi.
// La file RH ne contient jamais les demandes encore chez le Planning, même pour l'Admin : elles ont
// leur propre file (listerAValider).
async function listerPourRh(entite, statut = statutsDpae.STATUT_INITIAL, { roleCode } = {}) {
  const bd = await db.obtenirKnex();
  const demandes = await demandeDpaeRepository.listerDemandesPourRh(bd, entite.id, statut, statutsDpae.STATUTS_AVANT_RH, true, entiteDpae.entiteDuRole(roleCode, 'dpaeTraitementRh'));
  return ajouterSites(bd, demandes);
}

// sites_affectation : sites liés à la demande, [{ id, nom, initiales }] — vide pour
// une demande antérieure au référentiel, dont l'affichage retombe alors sur l'ancien texte `hotel`
// (voir DetailDemandeDpae.jsx).
async function obtenirDemande(entite, demandeId) {
  const bd = await db.obtenirKnex();
  const demande = await verifierDemandeExiste(bd, entite, demandeId);
  const sitesAffectation = await siteAffectationRepository.listerSitesDemande(bd, demandeId);
  // Demande classée sans suite : où repartirait sa réactivation (affiché dans la fenêtre de confirmation).
  const statutRetour = demande.statut === statutsDpae.STATUT_CLASSEE_SANS_SUITE ? statutsDpae.statutRetourReactivation(demande) : null;
  // Demande du Tertiaire : libellés issus de la configuration de l'entité (qualification « Catégorie - Échelon »,
  // motif du CDD, libellé de la date d'embauche) ; null pour une ancienne demande qui n'a pas ces champs.
  const tertiaire = entiteDpae.entiteDeLaDemande(demande) === ENTITES.TERTIAIRE;
  const complementTertiaire = tertiaire
    ? {
        qualification_libelle: formulaireTertiaire.libelleQualification(entite, demande),
        motif_cdd_libelle: formulaireTertiaire.libelleMotifCdd(entite, demande.motif_cdd),
        libelle_date_debut: formulaireTertiaire.configurationTertiaire(entite).libelleDateDebut,
      }
    : {};
  return { ...demande, sites_affectation: sitesAffectation, statut_retour_reactivation: statutRetour, ...complementTertiaire };
}

// Demandes d'un export PDF groupé (ZIP, 2026-10-02) — MÊMES règles que la fiche (GET /:id) :
// demande de l'entité courante (obtenirDemande) ET consultable par l'utilisateur
// (peutConsulterDemande). Une seule demande hors périmètre (autre entité, inexistante ou non
// consultable) fait échouer TOUTE la sélection : ErreurExportDemandesRefuse, rien n'est renvoyé.
// Lectures séquentielles (50 demandes au plus, voir dpae.routes.js) plutôt qu'un Promise.all.
// Appels via module.exports : remplaçables par les tests.
async function obtenirDemandesPourExport(entite, demandeIds, { roleCode, utilisateurId }) {
  const demandes = [];
  for (const demandeId of demandeIds) {
    let demande;
    try {
       
      demande = await module.exports.obtenirDemande(entite, demandeId);
    } catch (erreur) {
      if (erreur instanceof ErreurDemandeIntrouvable) {
        throw new ErreurExportDemandesRefuse(`Demande DPAE n° ${demandeId} hors de votre périmètre : aucun fichier n'a été généré.`);
      }
      throw erreur;
    }
    const refusEntite = entiteDpae.messageRefusEntite(roleCode, demande);
    if (refusEntite) throw new ErreurExportDemandesRefuse(`Demande DPAE n° ${demandeId} : ${refusEntite} Aucun fichier n'a été généré.`);
    if (!module.exports.peutConsulterDemande({ roleCode, utilisateurId, demande })) {
      throw new ErreurExportDemandesRefuse(`Demande DPAE n° ${demandeId} hors de votre périmètre : aucun fichier n'a été généré.`);
    }
    demandes.push(demande);
  }
  return demandes;
}

// Applique une transition de statut (valider, rejeter, mettre en attente) dans UNE SEULE
// transaction : lecture, vérifications, écriture gardée, journal d'audit et notifications — si
// l'une échoue, rien n'est enregistré.
//   0. visibilité : `roleCode` doit pouvoir voir le statut de la demande, sinon ErreurModificationInterdite
//      (403) ;
//   1. version : celle que le client a lue doit être la version courante, sinon ErreurDemandeModifiee ;
//   2. transition : (action, statut courant) doit figurer dans la table de statutsDpae.js, sinon
//      ErreurDemandeDejaTraitee ;
//   3. écriture gardée par statut ET version : si une décision concurrente est passée entre la lecture
//      et l'écriture, aucune ligne n'est modifiée -> ErreurDemandeModifiee.
// `statutArrivee(demande)` : destination d'une action à plusieurs destinations (la réactivation).
// `ecrire(trx, demande, transition)` renvoie le nombre de lignes modifiées ; `tracer` décrit l'audit (objet, ou
// fonction (demande, transition) -> objet)
// et `notifier(demande, trx)` renvoie les notifications de l'action, [{ utilisateurId, type, message,
// lien }].
async function appliquerTransition(entite, demandeId, { action, version, utilisateurId, roleCode, adresseIp, ecrire, tracer, notifier, verifierDroit, statutArrivee }) {
  if (!Number.isInteger(version)) {
    throw new Error('La version de la demande est obligatoire.');
  }

  const bd = await db.obtenirKnex();
  return bd.transaction(async (trx) => {
    const demande = await verifierDemandeExiste(trx, entite, demandeId);
    // Demande d'une autre entité (Hôtellerie / Tertiaire) : refus 403 avec le message de l'entité.
    verifierEntiteAccessible(roleCode, demande);
    // Une demande que le rôle n'a pas le droit de voir (la RH, avant l'envoi à la RH) : refus 403
    // identique à la consultation, avant toute autre vérification — aucune information sur le statut.
    if (!peutVoirDemande(roleCode, demande)) throw new ErreurModificationInterdite();
    // Droit propre à la demande (ex. auteur seulement), avant tout contrôle de version ou de statut.
    verifierDroit?.(demande);
    if (demande.version !== version) throw new ErreurDemandeModifiee();

    const transition = statutsDpae.trouverTransition(action, demande.statut, statutArrivee?.(demande));
    if (!transition) {
      throw new ErreurDemandeDejaTraitee(
        `Demande DPAE "${demandeId}" : action « ${action} » impossible depuis le statut « ${demande.statut} ».`,
      );
    }

    const lignesModifiees = await ecrire(trx, demande, transition);
    if (lignesModifiees !== 1) throw new ErreurDemandeModifiee();

    await journalAudit.enregistrerAction(trx, {
      utilisateurId,
      entiteId: entite.id,
      tableCible: 'demandes_dpae',
      cibleId: demandeId,
      adresseIp,
      ...(typeof tracer === 'function' ? tracer(demande, transition) : tracer),
    });
    const notifications = await notifier(demande, trx, transition);
    await notificationService.creerNotifications(
      trx,
      notifications.map((notification) => ({ entiteId: entite.id, tableCible: 'demandes_dpae', cibleId: demandeId, ...notification })),
    );
  });
}

// Notifier d'une transition : `parties` visées, auteur = utilisateur qui agit (jamais notifié lui-même).
// La raison d'une décision est dans les notes de la demande, pas dans la notification.
const notifierParties = (entite, auteurId, { type, action, parties, ...options }) => (demande, trx) =>
  notificationsDpae.construireNotifications(trx, entite, demande, { auteurId, type, action, parties, ...options });

const { PARTIE_DEMANDEUR, PARTIE_PLANNING, PARTIE_RH, TOUTES_LES_PARTIES } = notificationsDpae;

// `version` : version de la demande lue par l'appelant (verrouillage optimiste, voir
// appliquerTransition). `adresseIp` : tracée dans journal_audit.
// Le dossier candidat lié passe en « Embauché » (embaucheSuiteDpaeService). Une fois la validation enregistrée, le salarié est créé dans Pégase sans attendre la fin de
// l'envoi (voir pegaseSalarieService : n'échoue jamais, résultat affiché sur la fiche).
async function valider(entite, demandeId, traitantId, { version, adresseIp, roleCode } = {}) {
  await appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_VALIDER,
    version,
    roleCode,
    utilisateurId: traitantId,
    adresseIp,
    ecrire: async (trx, demande, transition) => {
      const lignes = await demandeDpaeRepository.marquerTraitee(trx, demandeId, {
        statutDepart: demande.statut,
        version: demande.version,
        statut: transition.vers,
        traitantId,
      });
      // La validation termine le parcours : le dossier lié passe en « Embauché » dans la même transaction.
      if (lignes === 1) await embaucheSuiteDpaeService.marquerEmbaucheSuiteDpae(trx, entite, { demande, utilisateurId: traitantId, roleCode, adresseIp });
      return lignes;
    },
    tracer: { action: 'demande_dpae_validation', donnees: {} },
    notifier: notifierParties(entite, traitantId, { type: 'demande_dpae_validee', action: 'validée', parties: [PARTIE_DEMANDEUR, PARTIE_PLANNING] }),
  });
  void pegaseSalarieService.creerSalarieDepuisDemande(entite, demandeId);
}

// Rejet : aucun motif saisi — la raison se consigne dans les notes de la demande (voir
// notesDemandeDpaeService.js) ; le demandeur est invité à les consulter.
async function rejeter(entite, demandeId, traitantId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_REJETER,
    version,
    roleCode,
    utilisateurId: traitantId,
    adresseIp,
    ecrire: (trx, demande, transition) =>
      demandeDpaeRepository.marquerTraitee(trx, demandeId, {
        statutDepart: demande.statut,
        version: demande.version,
        statut: transition.vers,
        traitantId,
      }),
    tracer: { action: 'demande_dpae_rejet', donnees: {} },
    notifier: notifierParties(entite, traitantId, { type: 'demande_dpae_rejetee', action: 'rejetée', parties: [PARTIE_DEMANDEUR, PARTIE_PLANNING] }),
  });
}

// Mise en attente : aucun motif saisi (voir rejeter) ; le demandeur est notifié. N'est pas une
// décision : date de traitement inchangée (voir demandeDpaeRepository.marquerEnAttente). Les statuts
// de départ autorisés sont ceux de la table de transitions (statutsDpae.js).
async function mettreEnAttente(entite, demandeId, traitantId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_METTRE_EN_ATTENTE,
    version,
    roleCode,
    utilisateurId: traitantId,
    adresseIp,
    ecrire: (trx, demande) =>
      demandeDpaeRepository.marquerEnAttente(trx, demandeId, {
        statutDepart: demande.statut,
        version: demande.version,
        traitantId,
      }),
    tracer: { action: 'demande_dpae_mise_en_attente', donnees: {} },
    notifier: notifierParties(entite, traitantId, { type: 'demande_dpae_en_attente', action: 'mise en attente', parties: [PARTIE_DEMANDEUR, PARTIE_PLANNING] }),
  });
}

// Transmission à la RH par le Planning (ou l'Admin) : date_envoi_rh posée à la première transmission seulement,
// la RH et l'inspecteur auteur sont notifiés. Chaque transmission a sa propre entrée journal_audit datée.
async function transmettreALaRh(entite, demandeId, utilisateurId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_TRANSMETTRE_RH,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    ecrire: (trx, demande, transition) =>
      demandeDpaeRepository.transmettreALaRh(trx, demandeId, { statutDepart: demande.statut, version: demande.version, statut: transition.vers }),
    tracer: { action: 'demande_dpae_transmission_rh', donnees: {} },
    notifier: notifierParties(entite, utilisateurId, { type: 'demande_dpae_transmise', action: 'transmise à la RH', parties: [PARTIE_RH, PARTIE_DEMANDEUR], rhConcernee: true }),
  });
}

// Renvoi à l'auteur : « À valider par le Planning » -> « Renvoyée à l'inspecteur ». Hôtellerie : aucun motif
// saisi (la raison se consigne dans les notes). Tertiaire : le Planning Tertiaire (ou l'Admin) renvoie au
// Formateur Tertiaire avec un motif OBLIGATOIRE, enregistré comme note de la demande et tracé dans l'audit ;
// réservé aux demandes créées par le Formateur Tertiaire. L'auteur est notifié.
async function renvoyerAInspecteur(entite, demandeId, utilisateurId, { version, adresseIp, roleCode, motif } = {}) {
  const motifNettoye = typeof motif === 'string' ? motif.trim() : '';
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_RENVOYER_INSPECTEUR,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    verifierDroit: (demande) => {
      if (entiteDpae.entiteDeLaDemande(demande) === ENTITES.TERTIAIRE && !motifNettoye) throw new ErreurMotifRenvoiObligatoire();
    },
    ecrire: async (trx, demande, transition) => {
      if (entiteDpae.entiteDeLaDemande(demande) === ENTITES.TERTIAIRE) {
        const demandeur = await demandeDpaeRepository.trouverUtilisateurAvecRole(trx, entite.id, demande.demandeur_id);
        // Seule une demande passée par le Planning (créée par le Formateur Tertiaire) se renvoie à son auteur.
        if (!demandeur || !creationDpaeSoumiseAuPlanning(demandeur.roles_codes ?? demandeur.role_code)) {
          throw new ErreurDemandeDejaTraitee('Cette demande a été créée par le Planning Tertiaire : elle ne peut pas être renvoyée au formateur.');
        }
        await notesDemandeDpaeRepository.ajouterNote(trx, { demandeId, auteurId: utilisateurId, contenu: `Motif du renvoi : ${motifNettoye}` });
      }
      return demandeDpaeRepository.renvoyerAInspecteur(trx, demandeId, {
        statutDepart: demande.statut,
        version: demande.version,
        statut: transition.vers,
      });
    },
    tracer: (demande) => ({ action: 'demande_dpae_renvoi_inspecteur', donnees: entiteDpae.entiteDeLaDemande(demande) === ENTITES.TERTIAIRE ? { motif: motifNettoye } : {} }),
    notifier: (demande, trx) =>
      notifierParties(entite, utilisateurId, {
        type: 'demande_dpae_renvoyee',
        action: entiteDpae.entiteDeLaDemande(demande) === ENTITES.TERTIAIRE ? 'renvoyée au formateur' : 'renvoyée à l’inspecteur',
        parties: [PARTIE_DEMANDEUR],
      })(demande, trx),
  });
}

// Classement sans suite : le Planning et l'Admin classent toute demande, l'Inspecteur Hôtellerie
// seulement les siennes. Fonction pure, testable sans base.
// Rôle mémorisé avec le classement (il décide du statut de retour à la réactivation, voir
// statutsDpae.statutRetourReactivation) : celui qui classe toute demande en priorité, sinon le rôle
// auteur qui classe la sienne.
function roleDuClassement(roles) {
  return rolesAvecPermission(roles, 'dpaeClassementSansSuiteToutes')[0] ?? rolesAvecPermission(roles, 'dpaeClassementSansSuite')[0] ?? [].concat(roles)[0];
}

function peutClasserSansSuite({ roleCode, utilisateurId, demande }) {
  if (aPermission(roleCode, 'dpaeClassementSansSuiteToutes')) return true;
  return aPermission(roleCode, 'dpaeClassementSansSuite') && demande.demandeur_id === utilisateurId;
}

// Classement sans suite : statut final, sans motif (la raison se consigne dans les notes), tracé dans
// journal_audit. Les statuts de départ autorisés sont ceux de la table de transitions (statutsDpae.js) :
// jamais depuis un statut final.
async function classerSansSuite(entite, demandeId, utilisateurId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_CLASSER_SANS_SUITE,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    verifierDroit: (demande) => {
      if (!module.exports.peutClasserSansSuite({ roleCode, utilisateurId, demande })) throw new ErreurClassementInterdit();
    },
    ecrire: (trx, demande, transition) =>
      demandeDpaeRepository.classerSansSuite(trx, demandeId, { statutDepart: demande.statut, version: demande.version, statut: transition.vers, classeeParRole: roleDuClassement(roleCode) }),
    tracer: { action: 'demande_dpae_classement_sans_suite', donnees: {} },
    notifier: notifierParties(entite, utilisateurId, { type: 'demande_dpae_classee', action: 'classée sans suite', parties: TOUTES_LES_PARTIES }),
  });
}

// Retransmission à la RH : Planning et Admin pour toute demande, l'Inspecteur Hôtellerie pour les siennes.
function peutRetransmettreALaRh({ roleCode, utilisateurId, demande }) {
  if (aPermission(roleCode, 'dpaeRetransmissionRhToutes')) return true;
  return aPermission(roleCode, 'dpaeRetransmissionRh') && demande.demandeur_id === utilisateurId;
}

// Retransmission d'une demande « En attente » à la RH, une fois complétée : retour dans la file « À traiter »,
// sans motif, date_envoi_rh conservée. La RH est notifiée (« Demande complétée »). Tracé dans journal_audit.
async function retransmettreALaRh(entite, demandeId, utilisateurId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_RETRANSMETTRE_RH,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    verifierDroit: (demande) => {
      if (!module.exports.peutRetransmettreALaRh({ roleCode, utilisateurId, demande })) throw new ErreurRetransmissionInterdite();
    },
    ecrire: (trx, demande, transition) =>
      demandeDpaeRepository.retransmettreALaRh(trx, demandeId, { statutDepart: demande.statut, version: demande.version, statut: transition.vers }),
    tracer: { action: 'demande_dpae_retransmission_rh', donnees: {} },
    notifier: notifierParties(entite, utilisateurId, { type: 'demande_dpae_transmise', action: 'transmise à la RH', parties: [PARTIE_RH, PARTIE_DEMANDEUR] }),
  });
}

// Envoi au Planning : l'Admin pour toute demande, l'Inspecteur Hôtellerie pour les siennes. Fonction pure.
function peutEnvoyerAuPlanning({ roleCode, utilisateurId, demande }) {
  if (aPermission(roleCode, 'dpaeEnvoiPlanningToutes')) return true;
  return aPermission(roleCode, 'dpaeEnvoiPlanning') && demande.demandeur_id === utilisateurId;
}

// Envoi au Planning d'une demande renvoyée, une fois corrigée : « Renvoyée à l'inspecteur » -> « À valider
// par le Planning », sans motif ; le Planning est notifié. Tracé dans journal_audit.
async function envoyerAuPlanning(entite, demandeId, utilisateurId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_ENVOYER_AU_PLANNING,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    verifierDroit: (demande) => {
      if (!module.exports.peutEnvoyerAuPlanning({ roleCode, utilisateurId, demande })) throw new ErreurEnvoiPlanningInterdit();
    },
    ecrire: (trx, demande, transition) =>
      demandeDpaeRepository.envoyerAuPlanning(trx, demandeId, { statutDepart: demande.statut, version: demande.version, statut: transition.vers }),
    tracer: { action: 'demande_dpae_envoi_planning', donnees: {} },
    notifier: notifierParties(entite, utilisateurId, { type: 'demande_dpae_a_valider', action: 'envoyée au Planning', parties: [PARTIE_PLANNING] }),
  });
}

// Réactivation d'une demande classée sans suite : l'Admin SEUL. La demande repart chez le rôle qui l'avait
// classée (statutsDpae.statutRetourReactivation), les colonnes de classement repassent à NULL, date_envoi_rh
// n'est jamais modifiée ; la personne qui reprend la main est notifiée. Tracée dans journal_audit.
async function reactiver(entite, demandeId, utilisateurId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_REACTIVER,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    verifierDroit: () => {
      if (!aPermission(roleCode, 'dpaeReactivation')) throw new ErreurModificationInterdite();
    },
    statutArrivee: statutsDpae.statutRetourReactivation,
    ecrire: (trx, demande, transition) =>
      demandeDpaeRepository.reactiver(trx, demandeId, { statutDepart: demande.statut, version: demande.version, statut: transition.vers }),
    tracer: (demande, transition) => ({ action: 'demande_dpae_reactivation', donnees: { statutRetour: transition.vers } }),
    notifier: (demande, trx, transition) => {
      const reprise = {
        [statutsDpae.STATUT_RENVOYEE_INSPECTEUR]: [],
        [statutsDpae.STATUT_A_VALIDER_PLANNING]: [PARTIE_PLANNING],
        [statutsDpae.STATUT_ENVOYEE]: [PARTIE_RH],
        [statutsDpae.STATUT_EN_ATTENTE]: [PARTIE_RH],
      }[transition.vers];
      return notifierParties(entite, utilisateurId, {
        type: 'demande_dpae_reactivee',
        action: 'réactivée',
        parties: [PARTIE_DEMANDEUR, ...reprise],
        // Le Planning reprend la main : il est destinataire même si le demandeur n'est pas un inspecteur.
        circuitPlanning: transition.vers === statutsDpae.STATUT_A_VALIDER_PLANNING ? true : undefined,
      })(demande, trx);
    },
  });
}

// Note générée par une action sur la demande (traitement, retour en validée) : consignée dans la
// transaction de l'action, auteur = l'utilisateur qui agit, tracée comme toute note.
async function enregistrerNoteAutomatique(trx, entite, demandeId, { contenu, utilisateurId, adresseIp }) {
  const noteId = await notesDemandeDpaeRepository.ajouterNote(trx, { demandeId, auteurId: utilisateurId, contenu });
  await journalAudit.enregistrerAction(trx, {
    utilisateurId,
    entiteId: entite.id,
    action: 'note_demande_dpae_creation',
    tableCible: 'notes_demande_dpae',
    cibleId: noteId,
    donnees: { demandeId, contenu, noteAutomatique: true },
    adresseIp,
  });
}

async function contenuNoteAction(trx, entite, utilisateurId, phrase) {
  const auteur = await demandeDpaeRepository.trouverUtilisateurAvecRole(trx, entite.id, utilisateurId);
  const nom = auteur ? `${auteur.prenom} ${String(auteur.nom).toLocaleUpperCase('fr-FR')}` : `utilisateur n° ${utilisateurId}`;
  return `${phrase} par ${nom}.`;
}

// « DPAE traitée » : « Validée » -> « Traitée », RH et Admin (garde de la route : dpaeTraitementRh, rôles
// supplémentaires compris). Date et auteur du traitement enregistrés, note automatique, journal_audit, et
// information du demandeur. Sans effet sur le dossier candidat ni sur Pégase.
async function traiter(entite, demandeId, utilisateurId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_TRAITER,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    ecrire: async (trx, demande, transition) => {
      const lignes = await demandeDpaeRepository.marquerDpaeTraitee(trx, demandeId, {
        statutDepart: demande.statut,
        version: demande.version,
        statut: transition.vers,
        utilisateurId,
      });
      if (lignes === 1) {
        const contenu = await contenuNoteAction(trx, entite, utilisateurId, 'DPAE marquée comme traitée');
        await enregistrerNoteAutomatique(trx, entite, demandeId, { contenu, utilisateurId, adresseIp });
      }
      return lignes;
    },
    tracer: { action: 'demande_dpae_traitee', donnees: {} },
    notifier: notifierParties(entite, utilisateurId, { type: 'demande_dpae_traitee', action: 'traitée', parties: [PARTIE_DEMANDEUR] }),
  });
}

// Retour « Traitée » -> « Validée » : l'Admin SEUL (garde dpaeRetourValidee, revérifiée ici). Le traitement
// effectif est effacé de la demande ; la trace reste dans la note et dans journal_audit.
async function repasserEnValidee(entite, demandeId, utilisateurId, { version, adresseIp, roleCode } = {}) {
  return appliquerTransition(entite, demandeId, {
    action: statutsDpae.ACTION_REPASSER_VALIDEE,
    version,
    roleCode,
    utilisateurId,
    adresseIp,
    verifierDroit: () => {
      if (!aPermission(roleCode, 'dpaeRetourValidee')) throw new ErreurModificationInterdite();
    },
    ecrire: async (trx, demande, transition) => {
      const lignes = await demandeDpaeRepository.repasserEnValidee(trx, demandeId, {
        statutDepart: demande.statut,
        version: demande.version,
        statut: transition.vers,
      });
      if (lignes === 1) {
        const contenu = await contenuNoteAction(trx, entite, utilisateurId, 'DPAE repassée en « Validée »');
        await enregistrerNoteAutomatique(trx, entite, demandeId, { contenu, utilisateurId, adresseIp });
      }
      return lignes;
    },
    tracer: { action: 'demande_dpae_retour_validee', donnees: {} },
    notifier: async () => [],
  });
}

// Modification : l'auteur de la demande (s'il a un rôle autorisé à modifier) ou un rôle qui peut
// modifier celles de tous les auteurs (Planning, Admin). L'entité est déjà garantie par la
// recherche de la demande elle-même (entite_id). Fonction pure, testable sans base.
function peutModifierDemande({ roleCode, utilisateurId, demande }) {
  if (aPermission(roleCode, 'dpaeModificationToutes')) return true;
  return aPermission(roleCode, 'dpaeModification') && demande.demandeur_id === utilisateurId;
}

// Note de modification, dans la transaction de l'appelant : le droit d'écrire est celui de modifier la
// demande (déjà vérifié), pas dpaeNotes. Tracée comme toute note.
async function enregistrerNoteModification(trx, entite, demandeId, { contenu, utilisateurId, adresseIp }) {
  const noteId = await notesDemandeDpaeRepository.ajouterNote(trx, { demandeId, auteurId: utilisateurId, contenu, estNoteModification: true });
  await journalAudit.enregistrerAction(trx, {
    utilisateurId,
    entiteId: entite.id,
    action: 'note_demande_dpae_creation',
    tableCible: 'notes_demande_dpae',
    cibleId: noteId,
    donnees: { demandeId, contenu, noteModification: true },
    adresseIp,
  });
}

// Modifie une demande non décidée (transition « modifier » de statutsDpae.js : le statut ne change JAMAIS ;
// l'inspecteur renvoie sa demande corrigée par l'action explicite envoyerAuPlanning), dans UNE SEULE
// transaction : demande, sites d'affectation, note de modification et journal d'audit. La note de
// modification est TOUJOURS obligatoire. Ordre des refus : introuvable (404) -> droit (403) -> version
// obsolète ou demande modifiée entre-temps (409) -> statut verrouillé (409) -> note absente (400) -> sites
// invalides (400). Le demandeur, l'entité et la date de création ne sont jamais modifiés. `donnees` : la
// demande complète, déjà validée par le même schéma que la création (dpae.routes.js).
// Sans aucun changement de la demande, seule la note est enregistrée (ni version) : les parties sont
// notifiées de la note. Sinon, elles le sont de la modification, avec l'extrait de sa note.
// Trace : statut et NOMS des champs modifiés, jamais leurs valeurs (données personnelles).
async function modifierDemande(entite, demandeId, { donnees, version, utilisateurId, roleCode, adresseIp, noteModification }) {
  if (!Number.isInteger(version)) {
    throw new Error('La version de la demande est obligatoire.');
  }
  const { sitesAffectationIds = [], ...champsDemande } = donnees;
  const note = noteModification?.trim() || null;

  const bd = await db.obtenirKnex();
  return bd.transaction(async (trx) => {
    const demande = await verifierDemandeExiste(trx, entite, demandeId);
    verifierEntiteAccessible(roleCode, demande);
    if (!module.exports.peutModifierDemande({ roleCode, utilisateurId, demande })) throw new ErreurModificationInterdite();
    if (demande.version !== version) throw new ErreurDemandeModifiee();

    const transition = statutsDpae.trouverTransition(statutsDpae.ACTION_MODIFIER, demande.statut);
    if (!transition) {
      throw new ErreurDemandeDejaTraitee(`Demande DPAE "${demandeId}" déjà traitée (statut « ${demande.statut} ») : elle n'est plus modifiable.`);
    }

    if (!note) throw new ErreurNoteModificationObligatoire();

    await verifierSitesValides(trx, entite, sitesAffectationIds, entiteDpae.entiteDeLaDemande(demande) === ENTITES.TERTIAIRE ? 'tertiaire' : 'hotellerie');
    const anciensSites = (await siteAffectationRepository.listerSitesDemande(trx, demandeId)).map((site) => site.id);
    const sitesModifies = anciensSites.length !== sitesAffectationIds.length || anciensSites.some((id) => !sitesAffectationIds.includes(id));
    const champs = [...champsModifies(demande, champsDemande), ...(sitesModifies ? ['sitesAffectationIds'] : [])];
    if (champs.length === 0) {
      await enregistrerNoteModification(trx, entite, demandeId, { contenu: note, utilisateurId, adresseIp });
      await notificationsDpae.notifierAction(trx, entite, demande, {
        auteurId: utilisateurId,
        type: 'demande_dpae_note',
        action: 'note ajoutée',
        parties: TOUTES_LES_PARTIES,
        note,
      });
      return { statut: demande.statut, version: demande.version, champsModifies: [], noteEnregistree: true };
    }

    const lignesModifiees = await demandeDpaeRepository.modifierDemande(trx, demandeId, {
      statutDepart: demande.statut,
      version: demande.version,
      statutArrivee: transition.vers,
      donnees: champsDemande,
    });
    if (lignesModifiees !== 1) throw new ErreurDemandeModifiee();
    await siteAffectationRepository.remplacerSitesDemande(trx, demandeId, sitesAffectationIds);

    await journalAudit.enregistrerAction(trx, {
      utilisateurId,
      entiteId: entite.id,
      action: 'demande_dpae_modification',
      tableCible: 'demandes_dpae',
      cibleId: demandeId,
      donnees: { statut: demande.statut, champsModifies: champs },
      adresseIp,
    });
    await enregistrerNoteModification(trx, entite, demandeId, { contenu: note, utilisateurId, adresseIp });
    await notificationsDpae.notifierAction(trx, entite, demande, {
      auteurId: utilisateurId,
      type: 'demande_dpae_modifiee',
      action: 'demande modifiée',
      parties: TOUTES_LES_PARTIES,
      note,
    });

    return { statut: transition.vers, version: demande.version + 1, champsModifies: champs, noteEnregistree: true };
  });
}

module.exports = {
  verifierEntiteAccessible,
  creerEtEnvoyer,
  perimetreSuivi,
  statutsMasquesPour,
  masqueClasseesNonTransmises,
  peutVoirStatut,
  peutVoirDemande,
  peutConsulterDemande,
  peutModifierDemande,
  peutClasserSansSuite,
  classerSansSuite,
  reactiver,
  traiter,
  repasserEnValidee,
  peutEnvoyerAuPlanning,
  envoyerAuPlanning,
  peutRetransmettreALaRh,
  retransmettreALaRh,
  modifierDemande,
  listerSuivi,
  listerPourRh,
  listerAValider,
  obtenirDemande,
  obtenirDemandesPourExport,
  valider,
  rejeter,
  mettreEnAttente,
  transmettreALaRh,
  renvoyerAInspecteur,
  ErreurDemandeIntrouvable,
  ErreurDemandeDejaTraitee,
  ErreurDemandeModifiee,
  ErreurModificationInterdite,
  ErreurClassementInterdit,
  ErreurEnvoiPlanningInterdit,
  ErreurRetransmissionInterdite,
  ErreurSitesAffectationInvalides,
  ErreurEntiteHorsPerimetre,
  ErreurMotifRenvoiObligatoire,
  ErreurNoteModificationObligatoire,
  ErreurExportDemandesRefuse,
};
