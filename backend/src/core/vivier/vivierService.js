// Vivier : conservation du profil pendant six mois, sur accord facultatif du candidat (case de la notice RGPD).
// Le candidat peut retirer son accord à tout moment ; un collaborateur l'enregistre depuis la fiche dossier.
// Appel par `db.obtenirKnex()` (pas déstructuré) : les tests peuvent le remplacer sans ouvrir de connexion.
const db = require('../../db/knex');
const journalAudit = require('../audit/journalAudit');
const vivierRepository = require('./vivierRepository');
const { NOTICE_RGPD_VERSION, SOURCES_VIVIER } = require('./noticeRgpd');

class ErreurDossierIntrouvable extends Error {}
class ErreurPasDansLeVivier extends Error {}

async function trouverCandidatDuDossier(bd, entiteId, dossierId) {
  if (!/^\d+$/.test(String(dossierId))) return undefined;
  const dossier = await bd('dossiers').where({ id: dossierId, entite_id: entiteId }).first('candidat_id');
  return dossier?.candidat_id;
}

// Dernier choix du candidat du dossier, ou null s'il n'en a jamais exprimé (= hors vivier).
async function obtenirChoixVivier(entite, dossierId) {
  const bd = await db.obtenirKnex();
  const candidatId = await trouverCandidatDuDossier(bd, entite.id, dossierId);
  if (!candidatId) throw new ErreurDossierIntrouvable(`Dossier "${dossierId}" introuvable.`);
  return (await vivierRepository.trouverDernierChoix(bd, candidatId)) ?? null;
}

// Ajoute une ligne « accepte = false » : l'historique garde l'accord initial et la date du retrait.
async function retirerAccord(entite, dossierId, { utilisateurId, adresseIp }) {
  const bd = await db.obtenirKnex();
  return bd.transaction(async (trx) => {
    const candidatId = await trouverCandidatDuDossier(trx, entite.id, dossierId);
    if (!candidatId) throw new ErreurDossierIntrouvable(`Dossier "${dossierId}" introuvable.`);
    // Verrou sur le candidat : deux retraits simultanés n'ajoutent pas deux lignes.
    await trx('candidats').where({ id: candidatId }).forUpdate().first('id');
    const dernier = await vivierRepository.trouverDernierChoix(trx, candidatId);
    if (!dernier?.accepte) throw new ErreurPasDansLeVivier("Ce candidat n'a pas donné son accord pour le vivier.");
    await vivierRepository.enregistrerChoix(trx, {
      candidatId,
      accepte: false,
      versionNotice: NOTICE_RGPD_VERSION,
      source: SOURCES_VIVIER.RETRAIT_CANDIDAT,
      utilisateurId,
    });
    await journalAudit.enregistrerAction(trx, {
      utilisateurId,
      entiteId: entite.id,
      action: 'vivier_retrait',
      tableCible: 'consentements_vivier',
      cibleId: candidatId,
      donnees: { dossierId: Number(dossierId) },
      adresseIp,
    });
    return vivierRepository.trouverDernierChoix(trx, candidatId);
  });
}

module.exports = { obtenirChoixVivier, retirerAccord, ErreurDossierIntrouvable, ErreurPasDansLeVivier };
