// Nom, prénom(s), nom de naissance, adresse (numéro et rue) et ville toujours en majuscules en base.
// Les données existantes sont converties par la fonction JavaScript de l'application, puis des
// contraintes CHECK servent de filet de sécurité (le serveur normalise toujours avant d'écrire).
// Détail : core/dossier/migrationMajusculesIdentite.js.
const migrationMajuscules = require('../../core/dossier/migrationMajusculesIdentite');

exports.up = (knex) => migrationMajuscules.appliquer(knex);

// Retire les contraintes ; les anciennes valeurs ne sont pas restituées.
exports.down = (knex) => migrationMajuscules.retirerContraintes(knex);
