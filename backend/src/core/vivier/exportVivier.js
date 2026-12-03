// Export Excel du vivier de « Dossiers candidats » (Admin et RH) : dernier choix de chaque candidat sur la case
// « conservation du profil pendant six mois », avec son horodatage et la version de la notice affichée. Le fichier
// ne contient ni NIR ni image : la requête (dossierRepository.listerVivierParIds) ne lit que ces colonnes.

const ExcelJS = require('exceljs');
const dossierRepository = require('../dossier/dossierRepository');

const OUI = 'Oui';
const NON = 'Non';

const LIBELLES_SOURCE = Object.freeze({
  formulaire_inscription: "Formulaire d'inscription",
  back_office: 'Back-office',
  retrait_candidat: 'Retrait du candidat',
});

const COLONNES = Object.freeze([
  { cle: 'numero', entete: 'N° dossier', format: '0' },
  { cle: 'nom', entete: 'Nom' },
  { cle: 'prenom', entete: 'Prénom' },
  { cle: 'dateInscription', entete: "Date d'inscription", format: 'dd/mm/yyyy' },
  { cle: 'entite', entete: 'Entité' },
  { cle: 'statut', entete: 'Statut du dossier' },
  { cle: 'vivier', entete: 'Vivier' },
  { cle: 'dateChoix', entete: 'Date du choix', format: 'dd/mm/yyyy hh:mm' },
  { cle: 'versionNotice', entete: 'Version de la notice' },
  { cle: 'origine', entete: 'Origine du choix' },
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

// Une ligne par dossier. Sans aucun choix enregistré (dossier antérieur à la notice), le candidat est hors vivier :
// « Non », sans date, version ni origine.
function construireLigne(enregistrement) {
  return {
    numero: enregistrement.id,
    nom: enregistrement.candidat_nom,
    prenom: enregistrement.candidat_prenom,
    dateInscription: enHeureParis(enregistrement.date_creation),
    entite: libelleEntite(enregistrement.postes_hotel, enregistrement.postes_bureau),
    statut: enregistrement.statut_libelle,
    vivier: enregistrement.vivier_accepte === true ? OUI : NON,
    dateChoix: enHeureParis(enregistrement.vivier_horodatage),
    versionNotice: enregistrement.vivier_version_notice ?? '',
    origine: LIBELLES_SOURCE[enregistrement.vivier_source] ?? '',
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
  const feuille = classeur.addWorksheet('Vivier', { views: [{ state: 'frozen', ySplit: 1 }] });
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
  const enregistrements = await dossierRepository.listerVivierParIds(bd, entite.id, dossierIds);
  if (enregistrements.length !== new Set(dossierIds).size) {
    const trouves = new Set(enregistrements.map(({ id }) => id));
    const manquants = dossierIds.filter((id) => !trouves.has(id));
    throw new ErreurDossiersIntrouvables(`Dossier(s) introuvable(s) pour l'entité « ${entite.code} » : ${manquants.join(', ')}. Aucun fichier n'a été généré.`);
  }
  const lignes = construireLignes(enregistrements);
  return { lignes, contenu: await genererClasseur(lignes) };
}

function nomFichier(dateJourParis) {
  return `Vivier_${dateJourParis}.xlsx`;
}

module.exports = { COLONNES, OUI, NON, enHeureParis, libelleEntite, construireLigne, construireLignes, genererClasseur, exporter, nomFichier, ErreurDossiersIntrouvables };
