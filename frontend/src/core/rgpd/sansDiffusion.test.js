import { expect, test } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Les mots « diffuser » et « diffusion » ne doivent plus apparaître dans ce qui est montré aux candidats ou au
// back-office. Les identifiants techniques (consentementDiffusion, clé des anciens dossiers) ne comptent pas. Seule
// exception : la charte (règlement intérieur, « diffusion de tracts »), versionnée et signée.
const RACINE = join(__dirname, '..', '..');
const EXCEPTIONS = ['core/i18n/traductions/charte.fr.js'];

function fichiers(repertoire) {
  return readdirSync(repertoire).flatMap((nom) => {
    const chemin = join(repertoire, nom);
    if (statSync(chemin).isDirectory()) return fichiers(chemin);
    return /\.(jsx?|json)$/.test(nom) && !/\.test\.jsx?$/.test(nom) ? [chemin] : [];
  });
}

test('aucun « diffuser » / « diffusion » dans le code du front (hors charte)', () => {
  const fautifs = fichiers(RACINE)
    .map((chemin) => relative(RACINE, chemin))
    .filter((chemin) => !EXCEPTIONS.includes(chemin))
    .filter((chemin) => /\bdiffus(er|ion)\b/i.test(readFileSync(join(RACINE, chemin), 'utf8')));
  expect(fautifs).toEqual([]);
});
