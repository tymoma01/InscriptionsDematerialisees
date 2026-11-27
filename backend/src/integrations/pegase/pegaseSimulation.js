// Mode simulé du client Pégase, pour développer et montrer la vérification sans Pégase réel.
//
// Activé UNIQUEMENT par la variable d'environnement PEGASE_SIMULATION=true, et refusé en production
// (NODE_ENV=production) : le serveur ne démarre pas (config/env.js) et chaque appel échoue (ci-dessous).
// Aucun jeton Key Vault n'est lu, aucune requête réseau n'est faite, rien n'est écrit dans un vrai Pégase :
// la création d'un salarié ne fait que renvoyer un identifiant fictif.
//
// Scénarios, selon le nom ou le prénom saisi (insensible à la casse et aux accents) :
// - « Panne » (nom ou prénom) : Pégase indisponible ;
// - Camille DUPONT, Sophie MARTIN (deux fiches dont « # F/VDC SOPHIE MARTIN »), Karim LEFEBVRE (base
//   Tertiaire seulement) : salarié(s) trouvé(s) ;
// - tout autre nom : aucun salarié.
// Toutes les personnes ci-dessous sont fictives.

const MOT_CLE_PANNE = 'PANNE';

const SALARIES_HOTELLERIE = [
  { id: 910001, nom: 'DUPONT', prenom: 'Camille', dateNaissance: '1990-03-14', agence: '1', libelleAgence: 'HOTEL (simulation)' },
  { id: 910002, nom: '# F/VDC SOPHIE MARTIN', prenom: 'Sophie', dateNaissance: '1988-07-21', agence: '1', libelleAgence: 'HOTEL (simulation)' },
  { id: 910003, nom: 'MARTIN', prenom: 'Sophie', dateNaissance: '1995-11-02', agence: '1', libelleAgence: 'HOTEL (simulation)' },
];

const SALARIES_TERTIAIRE = [
  { id: 920001, nom: 'LEFEBVRE', prenom: 'Karim', dateNaissance: '1985-01-30', agence: '1', libelleAgence: 'ACCECIT TERTIAIRE (simulation)' },
];

const PREFIXE_ID_CREATION = 990000;

// Lue à chaque appel (jamais figée au chargement) pour que les tests puissent l'activer.
function simulationActive() {
  if (process.env.PEGASE_SIMULATION !== 'true') return false;
  if ((process.env.NODE_ENV ?? 'development') === 'production') {
    throw new Error('PEGASE_SIMULATION est interdit en production.');
  }
  return true;
}

const normaliser = (valeur) =>
  String(valeur ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .trim();

function estScenarioPanne(identite) {
  return normaliser(identite?.nom) === MOT_CLE_PANNE || normaliser(identite?.prenom) === MOT_CLE_PANNE;
}

// La base Tertiaire se reconnaît à son jeton configuré (« pegase-token-tertiaire »).
const salariesDeLaBase = (secret) =>
  (String(secret).includes('tertiaire') ? SALARIES_TERTIAIRE : SALARIES_HOTELLERIE).map((salarie) => ({ ...salarie, code: matriculeSimule(salarie.id) }));

let compteurCreations = 0;
const idCreationSimulee = () => String(PREFIXE_ID_CREATION + ++compteurCreations);
// Pégase numérote ses matricules à part de ses id : un matricule fictif distinct de l'id le rappelle.
const matriculeSimule = (personnelId) => `M${personnelId}`;

module.exports = { simulationActive, estScenarioPanne, salariesDeLaBase, idCreationSimulee, matriculeSimule };
