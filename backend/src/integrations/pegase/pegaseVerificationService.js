const db = require('../../db/knex');
const { NODE_ENV } = require('../../config/env');
const dossierRepository = require('../../core/dossier/dossierRepository');
const demandeDpaeRepository = require('../../core/dpae/demandeDpaeRepository');
const notesDemandeDpaeRepository = require('../../core/dpae/notesDemandeDpaeRepository');
const statutsDpae = require('../../core/dpae/statutsDpae');
const journalAudit = require('../../core/audit/journalAudit');
const { libelleDivision } = require('../../core/dpae/formatsDpae');
const entiteDpae = require('../../core/dpae/entiteDpae');
const pegaseClient = require('./pegaseClient');
const pegaseMapper = require('./pegaseMapper');
const pegaseSalarieRepository = require('./pegaseSalarieRepository');
const pegaseVerificationRepository = require('./pegaseVerificationRepository');
const pegaseSalarieService = require('./pegaseSalarieService');

// Vérification dans Pégase AVANT la création d'un salarié : lecture seule (aucune écriture dans Pégase),
// depuis le formulaire DPAE (facultative) puis automatiquement à la validation par la RH. Le résultat
// de chaque vérification est conservé (pegase_verifications), tracé dans les notes de la demande et dans
// journal_audit (insertion seulement, jamais de donnée personnelle ni de NIR : identifiants Pégase,
// base, nombre de correspondances). Ce module ne modifie pas la création elle-même
// (pegaseSalarieService) : il ne fait que l'orienter, via le suivi `pegase_salaries` (statut
// « retrouve » pour « Utiliser cette fiche », statut « a_creer » et indicateur `creation_forcee` pour
// « Créer quand même »).
//
// Pégase indisponible : jamais bloquant, la vérification renvoie le résultat « indisponible ».
const DELAI_VERIFICATION_MS = 20_000;
// Un résultat de validation plus récent que cela est réutilisé quand la RH renvoie son choix : pas de
// second chargement de la liste des salariés entre la question et la réponse.
const VALIDITE_VERIFICATION_VALIDATION_MS = 15 * 60 * 1000;

const RESULTAT_AUCUN = 'aucun';
const RESULTAT_TROUVE = 'trouve';
const RESULTAT_INDISPONIBLE = 'indisponible';

const CHOIX_C_EST_CETTE_PERSONNE = 'c_est_cette_personne';
const CHOIX_UTILISER = 'utiliser';
const CHOIX_CREER = 'creer';
const CHOIX_SANS_VERIFICATION = 'valider_sans_verification';

// Hors production, Pégase non configuré (module inactif, aucune base configurée, jeton absent) n'est pas une
// panne : message dédié plutôt que « Entité absente » ou « Pégase ne répond pas ».
const MESSAGE_NON_CONFIGURE = 'Pégase n’est pas configuré dans cet environnement.';
const horsProduction = () => NODE_ENV !== 'production';
const baseNonConfiguree = (entite) => Object.keys(entite.pegase_config?.bases ?? {}).length === 0;

const CODE_CORRESPONDANCE = 'pegase_correspondance';
const CODE_INDISPONIBLE = 'pegase_indisponible';

// La RH doit choisir (409) : correspondance(s) trouvée(s), ou Pégase injoignable.
class ErreurChoixPegaseRequis extends Error {
  constructor({ code, message, base, libelleBase, correspondances = [], nonConfigure = false }) {
    super(message);
    this.nonConfigure = nonConfigure;
    this.code = code;
    this.base = base;
    this.libelleBase = libelleBase;
    this.correspondances = correspondances;
  }
}

function avecDelai(promesse) {
  let minuterie;
  const delai = new Promise((_, rejeter) => {
    minuterie = setTimeout(() => rejeter(new pegaseClient.ErreurPegase('Pégase ne répond pas.')), DELAI_VERIFICATION_MS);
  });
  return Promise.race([promesse, delai]).finally(() => clearTimeout(minuterie));
}

// Identité à comparer : celle du dossier candidat lié (nom, prénom, date de naissance et NIR déchiffré
// côté serveur uniquement), sinon le nom et le prénom saisis.
async function lireIdentite(bd, entite, { nom, prenom, candidatId }) {
  if (!candidatId) return { identite: { nom, prenom }, typePoste: null };
  const dossier = await pegaseSalarieRepository.trouverDernierDossierCandidat(bd, entite.id, candidatId);
  if (!dossier) return { identite: { nom, prenom }, typePoste: null };
  const inscription = await dossierRepository.trouverInscriptionCompleteParDossierId(bd, entite.id, dossier.id);
  const nir = await pegaseSalarieService.dechiffrerNir(bd, entite, dossier.id);
  const { candidat } = inscription;
  return { identite: { nir, nom: candidat.nom, prenom: candidat.prenom, dateNaissance: candidat.dateNaissance }, typePoste: dossier.type_poste };
}

// Base visée. `strict` (validation avec un candidat lié) : comme la création, base du type de poste du
// candidat avec le contrôle de cohérence avec la division de la demande. Sinon : base du type de poste du
// candidat si connu, sinon base de l'ENTITÉ de la demande (Tertiaire, ou Hôtellerie pour toute autre
// valeur, comme partout dans les demandes DPAE : entiteDpae.entiteDeLaDivision).
function choisirBase(entite, { division }, typePoste, strict) {
  if (strict && typePoste !== undefined) return pegaseSalarieService.choisirBase(entite, { division }, null, typePoste);
  return pegaseSalarieService.choisirBaseSalarieExistant(entite, { division: entiteDpae.entiteDeLaDivision(division) }, typePoste);
}

// Interroge Pégase et classe les correspondances. Ne lève jamais : un incident donne « indisponible ».
async function rechercher(entite, { nom, prenom, candidatId, division, strict = false }) {
  if (horsProduction() && (!entite.pegase_actif || baseNonConfiguree(entite))) {
    return { resultat: RESULTAT_INDISPONIBLE, base: null, correspondances: [], message: MESSAGE_NON_CONFIGURE };
  }
  if (!entite.pegase_actif) {
    return { resultat: RESULTAT_INDISPONIBLE, base: null, correspondances: [], message: 'Pégase n’est pas activé pour cette entité.' };
  }
  let base = null;
  try {
    const bd = await db.obtenirKnex();
    const { identite, typePoste } = await lireIdentite(bd, entite, { nom, prenom, candidatId });
    base = choisirBase(entite, { division }, candidatId ? typePoste : null, strict && Boolean(candidatId));
    const salaries = await avecDelai(
      (async () => {
        const session = await pegaseClient.ouvrirSession(base, { identite });
        return pegaseClient.listerSalaries(session);
      })(),
    );
    const correspondances = pegaseMapper.trouverCorrespondances(salaries, identite);
    return { resultat: correspondances.length > 0 ? RESULTAT_TROUVE : RESULTAT_AUCUN, base: base.code, correspondances, message: null };
  } catch (erreur) {
    console.error('Pégase : vérification impossible.', erreur);
    if (horsProduction() && erreur instanceof pegaseClient.ErreurPegaseNonConfigure) {
      return { resultat: RESULTAT_INDISPONIBLE, base: base?.code ?? null, correspondances: [], message: MESSAGE_NON_CONFIGURE };
    }
    const message = erreur instanceof pegaseClient.ErreurPegase ? erreur.message : 'Pégase ne répond pas.';
    return { resultat: RESULTAT_INDISPONIBLE, base: base?.code ?? null, correspondances: [], message };
  }
}

const libelleBase = (code) => (code ? libelleDivision(code) : null);

function libelleResultat({ resultat, base, correspondances }) {
  const portee = base ? ` (base ${libelleBase(base)})` : '';
  if (resultat === RESULTAT_AUCUN) return `Vérification Pégase${portee} : aucun salarié identique trouvé.`;
  if (resultat === RESULTAT_TROUVE) return `Vérification Pégase${portee} : ${correspondances.length} salarié(s) correspondant(s), fiche(s) n° ${correspondances.map((c) => c.id).join(', ')}.`;
  return `Vérification Pégase${portee} : impossible, Pégase ne répond pas.`;
}

// Note de la demande + trace d'audit, dans la même transaction. Aucun nom ni NIR.
async function tracer(trx, entite, { demandeId, utilisateurId, adresseIp, action, contenuNote, verificationId, donnees = {} }) {
  if (demandeId && contenuNote) await notesDemandeDpaeRepository.ajouterNote(trx, { demandeId, auteurId: utilisateurId, contenu: contenuNote });
  await journalAudit.enregistrerAction(trx, {
    utilisateurId,
    entiteId: entite.id,
    action,
    tableCible: 'pegase_verifications',
    cibleId: verificationId,
    donnees: { demandeId: demandeId ?? null, ...donnees },
    adresseIp,
  });
}

const presentation = (ligne, correspondances = ligne.correspondances) => ({
  verificationId: ligne.id,
  resultat: ligne.resultat,
  base: ligne.base,
  libelleBase: libelleBase(ligne.base),
  correspondances,
  message: ligne.message,
  nonConfigure: ligne.message === MESSAGE_NON_CONFIGURE,
  dateVerification: ligne.date_verification,
  choix: ligne.choix ?? null,
  pegasePersonnelIdChoisi: ligne.pegase_personnel_id_choisi ?? null,
});

// Vérification demandée depuis le formulaire (bouton « Vérifier dans Pégase »). `demandeId` : modification
// d'une demande existante ; absent à la création (la vérification est rattachée à l'enregistrement).
async function verifierDepuisFormulaire(entite, { utilisateurId, adresseIp, nom, prenom, candidatId, division, demandeId = null }) {
  const resultat = await rechercher(entite, { nom, prenom, candidatId, division });
  const bd = await db.obtenirKnex();
  return bd.transaction(async (trx) => {
    const ligne = await pegaseVerificationRepository.enregistrerVerification(trx, {
      demandeId,
      utilisateurId,
      contexte: 'formulaire',
      base: resultat.base,
      resultat: resultat.resultat,
      correspondances: resultat.correspondances,
      message: resultat.message,
    });
    await tracer(trx, entite, {
      demandeId,
      utilisateurId,
      adresseIp,
      action: 'demande_dpae_verification_pegase',
      contenuNote: libelleResultat(resultat),
      verificationId: ligne.id,
      donnees: { contexte: 'formulaire', resultat: resultat.resultat, base: resultat.base, nombre: resultat.correspondances.length },
    });
    return presentation({ ...ligne, ...resultat, resultat: resultat.resultat, correspondances: resultat.correspondances });
  });
}

// Dernière vérification enregistrée pour la fiche d'une demande (affichée dans le formulaire de modification).
async function derniereVerificationPourDemande(entite, demandeId) {
  if (!entite.pegase_actif) return null;
  const bd = await db.obtenirKnex();
  const ligne = await pegaseVerificationRepository.trouverDerniereVerification(bd, demandeId);
  return ligne ? presentation(ligne) : null;
}

// Après l'enregistrement d'une demande (création ou modification) : rattache la vérification du formulaire
// à la demande et applique « C'est cette personne » (id Pégase retenu : `pegasePersonnelId` ; `null` =
// rattachement retiré). Ne fait rien si la vérification n'appartient pas à l'utilisateur : jamais confiance
// au client. Le rattachement n'est retenu que si la demande déclare un salarié déjà employé.
async function appliquerApresEnregistrement(entite, demandeId, { utilisateurId, adresseIp, verificationId, pegasePersonnelId }) {
  if (!entite.pegase_actif) return;
  const bd = await db.obtenirKnex();
  await bd.transaction(async (trx) => {
    const demande = await demandeDpaeRepository.trouverDemandeParId(trx, entite.id, demandeId);
    if (!demande || demande.statut === statutsDpae.STATUT_VALIDEE) return;

    let verification = null;
    if (verificationId) {
      verification = await pegaseVerificationRepository.trouverVerification(trx, verificationId);
      const valide = verification && verification.utilisateur_id === utilisateurId && (verification.demande_dpae_id === null || verification.demande_dpae_id === demandeId);
      if (!valide) return;
      if (verification.demande_dpae_id === null) {
        await pegaseVerificationRepository.rattacherADemande(trx, verificationId, demandeId);
        await tracer(trx, entite, {
          demandeId,
          utilisateurId,
          adresseIp,
          action: 'demande_dpae_verification_pegase_rattachee',
          contenuNote: libelleResultat({ resultat: verification.resultat, base: verification.base, correspondances: verification.correspondances }),
          verificationId,
          donnees: { contexte: 'formulaire', resultat: verification.resultat, base: verification.base, nombre: verification.correspondances.length },
        });
      }
    }

    const suivi = await pegaseSalarieRepository.trouverSuivi(trx, demandeId);
    if (pegasePersonnelId === null || (pegasePersonnelId !== undefined && !demande.salarie_deja_employe)) {
      if (suivi?.statut === 'retrouve') {
        await pegaseSalarieRepository.supprimerSuiviSiStatut(trx, demandeId, ['retrouve']);
        await tracer(trx, entite, {
          demandeId,
          utilisateurId,
          adresseIp,
          action: 'demande_dpae_pegase_rattachement_retire',
          contenuNote: 'Rattachement à une fiche Pégase retiré.',
          verificationId: verification?.id ?? suivi.id ?? 0,
          donnees: { pegasePersonnelId: suivi.pegase_personnel_id },
        });
      }
      return;
    }
    if (!pegasePersonnelId || !verification || !demande.salarie_deja_employe) return;

    const choisie = verification.correspondances.find((correspondance) => correspondance.id === String(pegasePersonnelId));
    if (!choisie) return;
    await pegaseSalarieRepository.enregistrerSuivi(trx, demandeId, {
      statut: 'retrouve',
      base: verification.base,
      pegasePersonnelId: choisie.id,
      message: `Salarié rattaché depuis la vérification Pégase du formulaire (base ${libelleBase(verification.base)}).`,
    });
    await pegaseVerificationRepository.enregistrerChoix(trx, verification.id, { choix: CHOIX_C_EST_CETTE_PERSONNE, pegasePersonnelId: choisie.id });
    await tracer(trx, entite, {
      demandeId,
      utilisateurId,
      adresseIp,
      action: 'demande_dpae_pegase_c_est_cette_personne',
      contenuNote: `Rattachement à la fiche Pégase n° ${choisie.id} (« C'est cette personne »).`,
      verificationId: verification.id,
      donnees: { pegasePersonnelId: choisie.id, base: verification.base },
    });
  });
}

// À la validation d'une nouvelle embauche (case « déjà employé » non cochée) : refait la vérification
// juste avant la création et, si une ou plusieurs fiches identiques existent, exige le choix de la RH
// (`choix` : { action, pegasePersonnelId? }). Sans effet pour tout autre cas (Pégase désactivé, autre type
// de demande, demande déjà traitée ou modifiée entre-temps : la validation elle-même refusera) ; la
// création reste celle de pegaseSalarieService.
async function preparerValidation(entite, demandeId, { version, choix, utilisateurId, adresseIp } = {}) {
  if (!entite.pegase_actif) return;
  const bd = await db.obtenirKnex();
  const demande = await demandeDpaeRepository.trouverDemandeParId(bd, entite.id, demandeId);
  const statutsDepart = [statutsDpae.STATUT_ENVOYEE, statutsDpae.STATUT_EN_ATTENTE];
  if (!demande || demande.version !== version || !statutsDepart.includes(demande.statut) || !pegaseSalarieService.estCreation(demande)) return;

  const suivi = await pegaseSalarieRepository.trouverSuivi(bd, demandeId);
  if (['cree', 'doublon', 'retrouve'].includes(suivi?.statut)) return;

  let verification = await pegaseVerificationRepository.trouverDerniereVerification(bd, demandeId, 'validation');
  const recente = verification && !verification.choix && Date.now() - new Date(verification.date_verification).getTime() < VALIDITE_VERIFICATION_VALIDATION_MS;
  if (!choix || !recente) {
    const resultat = await rechercher(entite, { nom: demande.salarie_nom, prenom: demande.salarie_prenom, candidatId: demande.candidat_id, division: demande.division, strict: true });
    const ligne = await bd.transaction(async (trx) => {
      const enregistree = await pegaseVerificationRepository.enregistrerVerification(trx, {
        demandeId,
        utilisateurId,
        contexte: 'validation',
        base: resultat.base,
        resultat: resultat.resultat,
        correspondances: resultat.correspondances,
        message: resultat.message,
      });
      await tracer(trx, entite, {
        demandeId,
        utilisateurId,
        adresseIp,
        action: 'demande_dpae_verification_pegase',
        contenuNote: libelleResultat(resultat),
        verificationId: enregistree.id,
        donnees: { contexte: 'validation', resultat: resultat.resultat, base: resultat.base, nombre: resultat.correspondances.length },
      });
      return enregistree;
    });
    verification = { ...ligne, ...resultat, correspondances: resultat.correspondances };
  }

  const dejaEnvoye = (code) => suivi?.statut === code;
  if (verification.resultat === RESULTAT_AUCUN) {
    // Plus de fiche identique : un ancien choix « Créer quand même » n'a plus de raison d'être.
    if (dejaEnvoye('a_creer')) await pegaseSalarieRepository.supprimerSuiviSiStatut(bd, demandeId, ['a_creer']);
    return;
  }

  const portee = { base: verification.base, libelleBase: libelleBase(verification.base) };
  if (verification.resultat === RESULTAT_INDISPONIBLE) {
    if (choix?.action === CHOIX_SANS_VERIFICATION) {
      await bd.transaction(async (trx) => {
        await pegaseVerificationRepository.enregistrerChoix(trx, verification.id, { choix: CHOIX_SANS_VERIFICATION });
        await tracer(trx, entite, {
          demandeId,
          utilisateurId,
          adresseIp,
          action: 'demande_dpae_pegase_validation_sans_verification',
          contenuNote: 'Validation sans vérification Pégase (Pégase ne répond pas) : la création suivra le circuit habituel.',
          verificationId: verification.id,
          donnees: { base: verification.base },
        });
      });
      return;
    }
    throw new ErreurChoixPegaseRequis({
      code: CODE_INDISPONIBLE,
      message:
        verification.message === MESSAGE_NON_CONFIGURE
          ? `${MESSAGE_NON_CONFIGURE} Vous pouvez valider quand même.`
          : 'Vérification impossible : Pégase ne répond pas. Vous pouvez valider quand même, la création suivra le circuit habituel (suivi et relance).',
      nonConfigure: verification.message === MESSAGE_NON_CONFIGURE,
      ...portee,
    });
  }

  const exigerChoix = () =>
    new ErreurChoixPegaseRequis({
      code: CODE_CORRESPONDANCE,
      message: 'Un salarié identique existe déjà dans Pégase.',
      correspondances: verification.correspondances,
      ...portee,
    });

  if (choix?.action === CHOIX_UTILISER) {
    const choisie = verification.correspondances.find((correspondance) => correspondance.id === String(choix.pegasePersonnelId ?? ''));
    if (!choisie) throw exigerChoix();
    await bd.transaction(async (trx) => {
      await pegaseSalarieRepository.enregistrerSuivi(trx, demandeId, {
        statut: 'retrouve',
        base: verification.base,
        pegasePersonnelId: choisie.id,
        message: `Fiche Pégase existante utilisée (base ${libelleBase(verification.base)}) : aucune création.`,
      });
      await pegaseVerificationRepository.enregistrerChoix(trx, verification.id, { choix: CHOIX_UTILISER, pegasePersonnelId: choisie.id });
      await tracer(trx, entite, {
        demandeId,
        utilisateurId,
        adresseIp,
        action: 'demande_dpae_pegase_utiliser_fiche',
        contenuNote: `Choix à la validation : utilisation de la fiche Pégase n° ${choisie.id} (aucune création).`,
        verificationId: verification.id,
        donnees: { pegasePersonnelId: choisie.id, base: verification.base },
      });
    });
    return;
  }

  if (choix?.action === CHOIX_CREER) {
    await bd.transaction(async (trx) => {
      await pegaseSalarieRepository.enregistrerSuivi(trx, demandeId, {
        statut: 'a_creer',
        base: verification.base,
        message: 'Création confirmée malgré une fiche identique dans Pégase.',
        creationForcee: true,
      });
      await pegaseVerificationRepository.enregistrerChoix(trx, verification.id, { choix: CHOIX_CREER });
      await tracer(trx, entite, {
        demandeId,
        utilisateurId,
        adresseIp,
        action: 'demande_dpae_pegase_creer_quand_meme',
        contenuNote: `Choix à la validation : création d'une nouvelle fiche malgré la présence de la fiche Pégase n° ${verification.correspondances.map((c) => c.id).join(', ')}.`,
        verificationId: verification.id,
        donnees: { pegasePersonnelIdsExistants: verification.correspondances.map((c) => c.id), base: verification.base },
      });
    });
    return;
  }

  throw exigerChoix();
}

module.exports = {
  ErreurChoixPegaseRequis,
  CODE_CORRESPONDANCE,
  CODE_INDISPONIBLE,
  verifierDepuisFormulaire,
  derniereVerificationPourDemande,
  appliquerApresEnregistrement,
  preparerValidation,
};
