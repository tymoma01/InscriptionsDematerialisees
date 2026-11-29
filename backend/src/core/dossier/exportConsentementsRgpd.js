// Export Excel des consentements RGPD de « Dossiers candidats » (Admin et RH). Le fichier ne contient ni NIR ni
// image de signature : seules les colonnes ci-dessous y figurent, la requête (dossierRepository.
// listerConsentementsRgpdParIds) ne lit d'ailleurs que le choix, sa date et la présence de l'image.

const ExcelJS = require('exceljs');
const dossierRepository = require('./dossierRepository');

const AUTORISE = 'Autorise';
const N_AUTORISE_PAS = "N'autorise pas";
const NON_RENSEIGNE = 'Non renseigné';

const COLONNES = Object.freeze([
  { cle: 'numero', entete: 'N° dossier', format: '0' },
  { cle: 'nom', entete: 'Nom' },
  { cle: 'prenom', entete: 'Prénom' },
  { cle: 'dateInscription', entete: "Date d'inscription", format: 'dd/mm/yyyy' },
  { cle: 'entite', entete: 'Entité' },
  { cle: 'statut', entete: 'Statut du dossier' },
  { cle: 'consentement', entete: 'Consentement RGPD' },
  { cle: 'signature', entete: 'Signature présente' },
  { cle: 'dateChoix', entete: 'Date du choix ou de la signature', format: 'dd/mm/yyyy hh:mm' },
]);

// Excel n'a pas de fuseau : une date est écrite avec ses composantes « heure de Paris » en UTC pour s'afficher telle
// qu'on la lit à l'accueil.
function enHeureParis(valeur) {
  if (!valeur) return null;
  const date = valeur instanceof Date ? valeur : new Date(valeur);
  if (Number.isNaN(date.getTime())) return null;
  const parties = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(date)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return new Date(Date.UTC(parties.year, parties.month - 1, parties.day, parties.hour, parties.minute));
}

function libelleEntite(postesHotel, postesBureau) {
  const hotel = Array.isArray(postesHotel) && postesHotel.length > 0;
  const bureau = Array.isArray(postesBureau) && postesBureau.length > 0;
  if (hotel && bureau) return 'Hôtellerie et Tertiaire';
  if (hotel) return 'Hôtellerie';
  if (bureau) return 'Tertiaire';
  return 'Non renseignée';
}

// Une ligne par dossier. Choix « autorise » : date de la signature ; « refuse » : date de création du dossier (le
// choix est enregistré avec lui, aucune signature n'est demandée) ; aucun choix : « Non renseigné », sans date.
function construireLigne(enregistrement) {
  const choix = enregistrement.consentement_rgpd;
  const consentement = choix === 'autorise' ? AUTORISE : choix === 'refuse' ? N_AUTORISE_PAS : NON_RENSEIGNE;
  const dateChoix = choix === 'autorise' ? (enregistrement.date_signature ?? enregistrement.date_creation) : choix === 'refuse' ? enregistrement.date_creation : null;
  return {
    numero: enregistrement.id,
    nom: enregistrement.candidat_nom,
    prenom: enregistrement.candidat_prenom,
    dateInscription: enHeureParis(enregistrement.date_creation),
    entite: libelleEntite(enregistrement.postes_hotel, enregistrement.postes_bureau),
    statut: enregistrement.statut_libelle,
    consentement,
    signature: enregistrement.signature_presente === true ? 'oui' : 'non',
    dateChoix: enHeureParis(dateChoix),
  };
}

// Tri par date d'inscription décroissante (puis n° de dossier décroissant, ordre stable).
function construireLignes(enregistrements) {
  return enregistrements
    .map((enregistrement) => ({ ligne: construireLigne(enregistrement), creation: new Date(enregistrement.date_creation).getTime() }))
    .sort((a, b) => b.creation - a.creation || b.ligne.numero - a.ligne.numero)
    .map(({ ligne }) => ligne);
}

function largeurColonne(colonne, lignes) {
  const longueurs = lignes.map((ligne) => {
    const valeur = ligne[colonne.cle];
    return valeur instanceof Date ? 16 : String(valeur ?? '').length;
  });
  return Math.min(60, Math.max(colonne.entete.length, ...longueurs) + 3);
}

async function genererClasseur(lignes) {
  const classeur = new ExcelJS.Workbook();
  const feuille = classeur.addWorksheet('Consentements RGPD', { views: [{ state: 'frozen', ySplit: 1 }] });
  feuille.columns = COLONNES.map((colonne) => ({ header: colonne.entete, key: colonne.cle, width: largeurColonne(colonne, lignes), style: colonne.format ? { numFmt: colonne.format } : {} }));
  feuille.addRows(lignes);
  feuille.getRow(1).font = { bold: true };
  feuille.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLONNES.length } };
  return Buffer.from(await classeur.xlsx.writeBuffer());
}

class ErreurDossiersIntrouvables extends Error {}

// Dossiers de l'entité uniquement : un identifiant inconnu ou d'une autre entité refuse tout l'export (le fichier
// contient exactement les dossiers demandés, jamais moins).
async function exporter(bd, entite, dossierIds) {
  const enregistrements = await dossierRepository.listerConsentementsRgpdParIds(bd, entite.id, dossierIds);
  if (enregistrements.length !== new Set(dossierIds).size) {
    const trouves = new Set(enregistrements.map(({ id }) => id));
    const manquants = dossierIds.filter((id) => !trouves.has(id));
    throw new ErreurDossiersIntrouvables(`Dossier(s) introuvable(s) pour l'entité « ${entite.code} » : ${manquants.join(', ')}. Aucun fichier n'a été généré.`);
  }
  const lignes = construireLignes(enregistrements);
  return { lignes, contenu: await genererClasseur(lignes) };
}

function nomFichier(dateJourParis) {
  return `Consentements_RGPD_${dateJourParis}.xlsx`;
}

module.exports = { COLONNES, AUTORISE, N_AUTORISE_PAS, NON_RENSEIGNE, enHeureParis, libelleEntite, construireLigne, construireLignes, genererClasseur, exporter, nomFichier, ErreurDossiersIntrouvables };
