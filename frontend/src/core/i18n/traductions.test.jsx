import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TRADUCTIONS } from './traductions';
import { LANGUES } from './langues';
import { LangueProvider, traduire } from './LangueContext';
import { CODES_PAYS, optionsNationalites } from './nationalitesTraduites';
import { NATIONALITES } from '../formulaire/blocs/nationalites';
import BlocMutuelle from '../formulaire/blocs/BlocMutuelle';

afterEach(cleanup);

const CLES_FR = Object.keys(TRADUCTIONS.fr);

describe('traductions du formulaire d’inscription', () => {
  test('chaque langue proposée a un dictionnaire', () => {
    expect(LANGUES.map((langue) => langue.code).sort()).toEqual(Object.keys(TRADUCTIONS).sort());
  });

  test.each(LANGUES.filter((langue) => langue.code !== 'fr'))('$nom : toutes les clés françaises, aucune en trop', ({ code }) => {
    const cles = Object.keys(TRADUCTIONS[code]);
    expect(CLES_FR.filter((cle) => !cles.includes(cle))).toEqual([]);
    expect(cles.filter((cle) => !CLES_FR.includes(cle))).toEqual([]);
  });

  test.each(LANGUES)('$nom : la charte a les mêmes sections et listes que la version française', ({ code }) => {
    const forme = (sections) => sections.map((s) => [Boolean(s.titre), s.liste?.length ?? 0]);
    expect(forme(TRADUCTIONS[code]['charte.sections'])).toEqual(forme(TRADUCTIONS.fr['charte.sections']));
  });

  test.each(LANGUES)('$nom : la mention à recopier reste « Lu et Approuvé » (vérifiée par le serveur)', ({ code }) => {
    expect(TRADUCTIONS[code]['charte.consigneMention']).toContain('« Lu et Approuvé »');
  });

  test('paramètres et repli sur le français', () => {
    expect(traduire('de', 'formulaire.etape', { courante: 2, total: 4 })).toBe('Schritt 2 / 4');
    expect(traduire('xx', 'formulaire.suivant')).toBe('Suivant');
    expect(traduire('en', 'cle.inconnue')).toBe('cle.inconnue');
  });
});

describe('nationalités', () => {
  test('chaque nationalité a un code pays', () => {
    expect(NATIONALITES.filter((nationalite) => !CODES_PAYS[nationalite])).toEqual([]);
  });

  test('valeurs enregistrées inchangées, libellé dans la langue du candidat, France en tête', () => {
    const options = optionsNationalites('en');
    expect(options.map((o) => o.valeur).sort()).toEqual([...NATIONALITES].sort());
    expect(options[0]).toEqual({ valeur: 'Française', libelle: 'France' });
    expect(options.find((o) => o.valeur === 'Ukrainienne').libelle).toBe('Ukraine');
  });
});

test('un bloc rendu dans une autre langue affiche ses libellés traduits', () => {
  render(
    <LangueProvider langue="ro">
      <BlocMutuelle valeurs={{}} onChange={vi.fn()} onValiditeChange={vi.fn()} />
    </LangueProvider>,
  );
  expect(screen.getByText('Asigurare de sănătate a companiei')).toBeTruthy();
  expect(screen.getAllByRole('radio', { name: 'Da' }).length).toBe(4);
});
