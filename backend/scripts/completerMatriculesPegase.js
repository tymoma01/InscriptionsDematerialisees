// Renseigne le matricule Pégase (champ « code ») des salariés déjà rattachés à une demande DPAE
// (pegase_salaries.pegase_personnel_id) avant que l'application ne le mémorise. Valeurs lues dans
// Pégase (GET personnel/{id}), jamais devinées. Aucune écriture dans Pégase.
//
// Fiche disparue de Pégase (404 : fiche créée par l'application puis supprimée dans Pégase, la RH
// en ayant gardé une autre) : la fiche actuelle de la personne est cherchée avec le rapprochement de
// la vérification (NIR, sinon nom + prénom + date de naissance). Elle n'est rattachée (id et
// matricule) que si elle est la seule à correspondre ; sinon la ligne est laissée à traiter à la main.
//
// Par défaut, lecture seule : affiche les matricules trouvés sans rien écrire en base (utilisable
// avant la migration 104). `--appliquer` les enregistre (migration 104 requise). Idempotent : seules
// les lignes encore sans matricule sont traitées.
//
// Base et token Pégase suivent NODE_ENV comme le serveur : NODE_ENV=production pour la vraie base
// (vérifier d'abord la base Neon visée, docs/architecture-technique.md §6).
//
// Usage : NODE_ENV=production node scripts/completerMatriculesPegase.js [--appliquer]

const { obtenirKnex } = require('../src/db/knex');
const pegaseClient = require('../src/integrations/pegase/pegaseClient');
const pegaseMapper = require('../src/integrations/pegase/pegaseMapper');
const pegaseSalarieService = require('../src/integrations/pegase/pegaseSalarieService');
const pegaseSalarieRepository = require('../src/integrations/pegase/pegaseSalarieRepository');
const dossierRepository = require('../src/core/dossier/dossierRepository');

const appliquer = process.argv.includes('--appliquer');

async function completerMatricules() {
  const bd = await obtenirKnex();
  try {
    const colonnePresente = await bd.schema.hasColumn('pegase_salaries', 'pegase_matricule');
    if (appliquer && !colonnePresente) throw new Error('Colonne pegase_salaries.pegase_matricule absente : déployer la migration 104 avant --appliquer.');

    const lignes = await bd('pegase_salaries')
      .join('demandes_dpae', 'demandes_dpae.id', 'pegase_salaries.demande_dpae_id')
      .join('entites', 'entites.id', 'demandes_dpae.entite_id')
      .whereNotNull('pegase_salaries.pegase_personnel_id')
      .modify((requete) => {
        if (colonnePresente) requete.whereNull('pegase_salaries.pegase_matricule');
      })
      .select(
        'pegase_salaries.demande_dpae_id',
        'pegase_salaries.pegase_personnel_id',
        'pegase_salaries.base',
        'demandes_dpae.candidat_id',
        'entites.id as entite_id',
        'entites.pegase_config',
      )
      .orderBy('pegase_salaries.demande_dpae_id');
    console.log(`${lignes.length} suivi(s) Pégase sans matricule${appliquer ? '' : ' (lecture seule, ajouter --appliquer pour enregistrer)'}.`);

    const sessions = new Map();
    const listes = new Map();
    // Fiche actuelle de la personne quand celle rattachée n'existe plus : seulement si elle est unique.
    async function ficheDeRemplacement(ligne) {
      if (!ligne.candidat_id) return { refus: 'demande sans dossier candidat' };
      if (!listes.has(ligne.base)) listes.set(ligne.base, await pegaseClient.listerSalaries(sessions.get(ligne.base)));
      const entite = { id: ligne.entite_id };
      const dossier = await pegaseSalarieRepository.trouverDernierDossierCandidat(bd, entite.id, ligne.candidat_id);
      if (!dossier) return { refus: 'aucun dossier candidat' };
      const inscription = await dossierRepository.trouverInscriptionCompleteParDossierId(bd, entite.id, dossier.id);
      const nir = await pegaseSalarieService.dechiffrerNir(bd, entite, dossier.id);
      const correspondances = pegaseMapper.trouverCorrespondances(listes.get(ligne.base), { nir, ...inscription.candidat });
      if (correspondances.length !== 1) return { refus: `${correspondances.length} fiche(s) correspondante(s)` };
      return { fiche: correspondances[0] };
    }
    let remplaces = 0;
    let trouves = 0;
    let ignores = 0;
    for (const ligne of lignes) {
      const libelle = `Demande DPAE ${ligne.demande_dpae_id} (salarié ${ligne.pegase_personnel_id}, base ${ligne.base ?? '?'})`;
      const base = ligne.pegase_config?.bases?.[ligne.base];
      if (!base?.secret) {
        console.warn(`${libelle} : base Pégase inconnue, ignorée.`);
        ignores += 1;
        continue;
      }
      try {
        if (!sessions.has(ligne.base)) sessions.set(ligne.base, await pegaseClient.ouvrirSession(base));
        const matricule = await pegaseClient.lireMatricule(sessions.get(ligne.base), ligne.pegase_personnel_id);
        if (!matricule) {
          const { fiche, refus } = await ficheDeRemplacement(ligne);
          if (!fiche?.matricule) {
            console.warn(`${libelle} : fiche absente de Pégase, aucune fiche de remplacement (${refus ?? 'sans matricule'}), à traiter à la main.`);
            ignores += 1;
            continue;
          }
          if (appliquer) {
            await bd('pegase_salaries')
              .where({ demande_dpae_id: ligne.demande_dpae_id, pegase_personnel_id: ligne.pegase_personnel_id })
              .update({ pegase_personnel_id: fiche.id, pegase_matricule: fiche.matricule });
          }
          console.log(`${libelle} : fiche absente de Pégase, remplacée par l'id ${fiche.id}, matricule ${fiche.matricule} (${fiche.motif})${appliquer ? ' ✔' : ''}`);
          remplaces += 1;
          continue;
        }
        if (appliquer) {
          await bd('pegase_salaries').where({ demande_dpae_id: ligne.demande_dpae_id }).whereNull('pegase_matricule').update({ pegase_matricule: matricule });
        }
        console.log(`${libelle} : matricule ${matricule}${appliquer ? ' enregistré ✔' : ''}`);
        trouves += 1;
      } catch (erreur) {
        console.error(`${libelle} : échec (${erreur.message}), ignorée.`);
        ignores += 1;
      }
    }
    console.log(`Terminé : ${trouves} matricule(s) ${appliquer ? 'enregistré(s)' : 'trouvé(s)'}, ${remplaces} fiche(s) remplacée(s), ${ignores} ignoré(s).`);
  } finally {
    await bd.destroy();
  }
}

completerMatricules().catch((erreur) => {
  console.error('Échec du script ✘');
  console.error(erreur.message);
  process.exit(1);
});
