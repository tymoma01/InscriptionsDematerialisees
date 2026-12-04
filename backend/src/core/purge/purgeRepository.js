// Requêtes de la purge RGPD (voir purgeService.js pour les durées).
//
// Seuls deux cas sont supprimés : le refus définitif (un mois après le dernier contact, vivier ou non) et le
// recruté (dix ans après la validation de sa dernière DPAE). Un candidat non retenu passe d'abord en « Refus
// définitif » au terme de son délai (un mois, six avec l'accord vivier), puis suit la règle du refus définitif.
//
// Règle appliquée à chaque candidat, dans cet ordre :
// - recruté : au moins une DPAE validée (statut « Validée » ou « Traitée ») ; délai compté depuis la validation
//   (date_traitement) de la plus récente ;
// - en cours d'embauche : une autre DPAE, une date d'embauche ou un dossier « Embauché » sans DPAE validée ;
//   jamais purgé, faute de date de référence ;
// - refus définitif : un dossier « Refus définitif » ;
// - candidature en cours : au moins un dossier hors des statuts écartés (STATUTS_ECARTES) ; jamais purgé ;
// - sinon, candidat non retenu, avec ou sans accord vivier (dernier choix enregistré).
//
// Dernier contact : la plus récente activité du candidat (création, changement de statut fait par un utilisateur,
// relance, rendez-vous, note, choix vivier). Les changements de statut automatiques (utilisateur système) n'en
// sont pas : le passage automatique en « Refus définitif » ne doit pas repousser la suppression d'un mois.
// GREATEST ignore les valeurs NULL.
const STATUTS_ECARTES = Object.freeze(['invalide', 'formation_non_validee', 'blackliste']);

const SQL_REGLES = `
  WITH activite AS (
    SELECT
      c.id AS candidat_id,
      GREATEST(
        c.date_creation,
        (SELECT max(h.date_changement) FROM historique_statuts h
           JOIN dossiers d ON d.id = h.dossier_id
           WHERE d.candidat_id = c.id
             AND NOT EXISTS (
               SELECT 1 FROM utilisateurs u JOIN roles ro ON ro.id = u.role_id
               WHERE u.id = h.utilisateur_id AND ro.code = 'systeme'
             )),
        (SELECT max(r.date_envoi) FROM relances r
           JOIN dossiers d ON d.id = r.dossier_id WHERE d.candidat_id = c.id),
        (SELECT max(GREATEST(rv.date_heure, rv.date_presence_confirmee)) FROM rendezvous rv
           JOIN dossiers d ON d.id = rv.dossier_id WHERE d.candidat_id = c.id),
        (SELECT max(n.date_creation) FROM notes_dossier n
           JOIN dossiers d ON d.id = n.dossier_id WHERE d.candidat_id = c.id),
        (SELECT max(cv.horodatage) FROM consentements_vivier cv WHERE cv.candidat_id = c.id)
      ) AS dernier_contact,
      (SELECT max(p.date_traitement) FROM demandes_dpae p
         WHERE p.candidat_id = c.id AND p.statut IN ('validee', 'traitee')) AS validation_dpae,
      (
        EXISTS (SELECT 1 FROM demandes_dpae p WHERE p.candidat_id = c.id)
        OR EXISTS (
          SELECT 1 FROM dossiers d JOIN statuts s ON s.id = d.statut_id
          WHERE d.candidat_id = c.id AND (d.date_embauche IS NOT NULL OR s.code = 'embauche')
        )
      ) AS embauche,
      EXISTS (
        SELECT 1 FROM dossiers d JOIN statuts s ON s.id = d.statut_id
        WHERE d.candidat_id = c.id AND s.code = 'blackliste'
      ) AS refus_definitif,
      EXISTS (
        SELECT 1 FROM dossiers d JOIN statuts s ON s.id = d.statut_id
        WHERE d.candidat_id = c.id AND NOT (s.code = ANY(:statutsEcartes))
      ) AS en_cours,
      (SELECT cv.accepte FROM consentements_vivier cv WHERE cv.candidat_id = c.id
         ORDER BY cv.horodatage DESC, cv.id DESC LIMIT 1) AS vivier,
      -- Numéros de dossier, pour le rapport envoyé par email (le back-office les affiche, pas l'id candidat).
      (SELECT array_agg(d.id ORDER BY d.id) FROM dossiers d WHERE d.candidat_id = c.id) AS dossier_ids
    FROM candidats c
    WHERE c.entite_id = :entiteId
  ),
  regles AS (
    SELECT
      candidat_id,
      dernier_contact,
      validation_dpae,
      dossier_ids,
      CASE
        WHEN validation_dpae IS NOT NULL THEN 'recrute'
        WHEN embauche THEN 'embauche_sans_dpae_validee'
        WHEN refus_definitif THEN 'refus_definitif'
        WHEN en_cours THEN 'en_cours'
        WHEN vivier IS TRUE THEN 'vivier'
        ELSE 'sans_vivier'
      END AS regle
    FROM activite
  )`;

const SQL_CANDIDATS_A_PURGER = `${SQL_REGLES}
  SELECT candidat_id AS "candidatId", regle, dernier_contact AS "dernierContact", validation_dpae AS "validationDpae",
    coalesce(dossier_ids, '{}') AS "dossierIds"
  FROM regles
  WHERE (regle = 'recrute' AND validation_dpae < now() - CAST(:dureeRecrute AS interval))
     OR (regle = 'refus_definitif' AND dernier_contact < now() - CAST(:dureeRefusDefinitif AS interval))
  ORDER BY candidat_id`;

// Dossiers des candidats non retenus dont le délai est écoulé : tous sont « Invalidé » ou « Formation non
// validée » (un dossier en cours ou « Refus définitif » donnerait une autre règle au candidat).
const SQL_DOSSIERS_NON_RETENUS_EXPIRES = `${SQL_REGLES}
  SELECT d.id, d.statut_id AS "statutId"
  FROM regles r JOIN dossiers d ON d.candidat_id = r.candidat_id
  WHERE (r.regle = 'vivier' AND r.dernier_contact < now() - CAST(:dureeVivier AS interval))
     OR (r.regle = 'sans_vivier' AND r.dernier_contact < now() - CAST(:dureeSansVivier AS interval))
  ORDER BY d.id`;

async function listerCandidatsAPurger(bd, { entiteId, durees }) {
  const resultat = await bd.raw(SQL_CANDIDATS_A_PURGER, {
    entiteId,
    dureeRecrute: durees.recrute,
    dureeRefusDefinitif: durees.refusDefinitif,
    statutsEcartes: STATUTS_ECARTES,
  });
  return resultat.rows;
}

async function listerDossiersNonRetenusExpires(bd, { entiteId, durees }) {
  const resultat = await bd.raw(SQL_DOSSIERS_NON_RETENUS_EXPIRES, {
    entiteId,
    dureeVivier: durees.vivier,
    dureeSansVivier: durees.sansVivier,
    statutsEcartes: STATUTS_ECARTES,
  });
  return resultat.rows;
}

// Candidatures abandonnées : dossier resté dans l'un des statuts donnés sans aucune activité (changement de
// statut, relance, rendez-vous, note, mise à jour) depuis la durée donnée.
async function listerDossiersAbandonnes(bd, { entiteId, statuts, duree }) {
  const resultat = await bd.raw(
    `SELECT d.id
     FROM dossiers d JOIN statuts s ON s.id = d.statut_id
     WHERE d.entite_id = :entiteId
       AND s.code = ANY(:statuts)
       AND GREATEST(
         d.date_creation,
         d.date_maj,
         (SELECT max(h.date_changement) FROM historique_statuts h WHERE h.dossier_id = d.id),
         (SELECT max(r.date_envoi) FROM relances r WHERE r.dossier_id = d.id),
         (SELECT max(GREATEST(rv.date_heure, rv.date_presence_confirmee)) FROM rendezvous rv WHERE rv.dossier_id = d.id),
         (SELECT max(n.date_creation) FROM notes_dossier n WHERE n.dossier_id = d.id)
       ) < now() - CAST(:duree AS interval)
     ORDER BY d.id`,
    { entiteId, statuts, duree },
  );
  return resultat.rows.map((ligne) => ligne.id);
}

async function listerReferencesPieces(bd, candidatId) {
  const lignes = await bd('pieces_justificatives')
    .join('dossiers', 'dossiers.id', 'pieces_justificatives.dossier_id')
    .where('dossiers.candidat_id', candidatId)
    .select('pieces_justificatives.reference_stockage');
  return lignes.map((ligne) => ligne.reference_stockage);
}

// Ce qu'il faut au connecteur de stockage pour retrouver le dossier de rangement des pièces de chaque dossier.
function listerDossiersStockage(bd, candidatId) {
  return bd('dossiers')
    .join('candidats', 'candidats.id', 'dossiers.candidat_id')
    .where('dossiers.candidat_id', candidatId)
    .select(
      'dossiers.id',
      'dossiers.date_creation as dateCreation',
      'candidats.nom as nomCandidat',
      'candidats.prenom as prenomCandidat',
      'dossiers.rang_homonyme as rangHomonyme',
    );
}

// Recopie les choix vivier du candidat avant sa suppression (voir migration 107).
function archiverPreuvesVivier(trx, candidatId) {
  return trx.raw(
    `INSERT INTO preuves_vivier_archivees
       (entite_id, nom, prenom, date_naissance, accepte, version_notice, horodatage, source)
     SELECT c.entite_id, c.nom, c.prenom, c.date_naissance, cv.accepte, cv.version_notice, cv.horodatage, cv.source
     FROM consentements_vivier cv JOIN candidats c ON c.id = cv.candidat_id
     WHERE cv.candidat_id = ?`,
    [candidatId],
  );
}

// Met de côté les événements Outlook des rendez-vous du candidat, retirés des agendas plus tard (migration 109).
function mettreEnAttenteEvenementsOutlook(trx, candidatId) {
  return trx.raw(
    `INSERT INTO evenements_outlook_a_supprimer (calendrier, outlook_event_id, date_rendezvous)
     SELECT rv.outlook_calendrier, rv.outlook_event_id, rv.date_heure
     FROM rendezvous rv JOIN dossiers d ON d.id = rv.dossier_id
     WHERE d.candidat_id = ? AND rv.outlook_event_id IS NOT NULL AND rv.outlook_calendrier IS NOT NULL`,
    [candidatId],
  );
}

// Supprime le candidat et tout ce qui dépend de lui, des feuilles vers la racine (les clés étrangères sont en
// NO ACTION, sauf signatures_charte et consentements_vivier, en CASCADE sur candidats, et les sites et notes des
// demandes DPAE, en CASCADE sur demandes_dpae). Renvoie le nombre de lignes supprimées par table.
async function supprimerCandidat(trx, candidatId) {
  const dossierIds = (await trx('dossiers').where({ candidat_id: candidatId }).select('id')).map((d) => d.id);
  const evaluationIds = (await trx('evaluations').whereIn('dossier_id', dossierIds).select('id')).map((e) => e.id);
  const dpaeIds = (await trx('demandes_dpae').where({ candidat_id: candidatId }).select('id')).map((p) => p.id);
  const compteurs = {};
  compteurs.pegase_verifications = await trx('pegase_verifications').whereIn('demande_dpae_id', dpaeIds).del();
  compteurs.pegase_salaries = await trx('pegase_salaries').whereIn('demande_dpae_id', dpaeIds).del();
  compteurs.notifications = await trx('notifications')
    .where({ table_cible: 'demandes_dpae' })
    .whereIn('cible_id', dpaeIds)
    .del();
  compteurs.demandes_dpae = await trx('demandes_dpae').whereIn('id', dpaeIds).del();
  compteurs.evaluation_resultats = await trx('evaluation_resultats').whereIn('evaluation_id', evaluationIds).del();
  compteurs.evaluations = await trx('evaluations').whereIn('id', evaluationIds).del();
  for (const table of [
    'relances',
    'rendezvous',
    'historique_statuts',
    'dossier_donnees_formulaire',
    'pieces_justificatives',
    'consentements',
    'smartof_sync',
    'notes_dossier',
    'disponibilites_embauche_corrigees',
  ]) {
    compteurs[table] = await trx(table).whereIn('dossier_id', dossierIds).del();
  }
  compteurs.dossiers = await trx('dossiers').whereIn('id', dossierIds).del();
  compteurs.candidats = await trx('candidats').where({ id: candidatId }).del();
  return compteurs;
}

function supprimerPreuvesVivierExpirees(bd, duree) {
  return bd('preuves_vivier_archivees').whereRaw('horodatage < now() - CAST(? AS interval)', [duree]).del();
}

// Événements Outlook à retirer : ceux mis de côté par la purge et ceux des rendez-vous encore en base, dont la
// date est dépassée de la durée donnée.
async function listerEvenementsOutlookExpires(bd, duree) {
  const enAttente = await bd('evenements_outlook_a_supprimer')
    .whereRaw('date_rendezvous < now() - CAST(? AS interval)', [duree])
    .select('id', 'calendrier', 'outlook_event_id as outlookEventId');
  const rendezvous = await bd('rendezvous')
    .whereNotNull('outlook_event_id')
    .whereNotNull('outlook_calendrier')
    .whereRaw('date_heure < now() - CAST(? AS interval)', [duree])
    .select('id', 'outlook_calendrier as calendrier', 'outlook_event_id as outlookEventId');
  return { enAttente, rendezvous };
}

function retirerEvenementEnAttente(bd, id) {
  return bd('evenements_outlook_a_supprimer').where({ id }).del();
}

// L'événement n'existe plus dans Outlook : le rendez-vous n'y fait plus référence.
function detacherEvenementOutlook(bd, rendezvousId, outlookEventId) {
  return bd('rendezvous').where({ id: rendezvousId, outlook_event_id: outlookEventId }).update({ outlook_event_id: null });
}

module.exports = {
  STATUTS_ECARTES,
  listerCandidatsAPurger,
  listerDossiersNonRetenusExpires,
  listerDossiersAbandonnes,
  listerReferencesPieces,
  listerDossiersStockage,
  archiverPreuvesVivier,
  mettreEnAttenteEvenementsOutlook,
  supprimerCandidat,
  supprimerPreuvesVivierExpirees,
  listerEvenementsOutlookExpires,
  retirerEvenementEnAttente,
  detacherEvenementOutlook,
};
