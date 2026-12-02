import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import InscriptionTablette from './InscriptionTablette';

vi.mock('../../services/candidatService', () => ({
  obtenirConfigurationFormulaire: vi.fn().mockResolvedValue([
    { code: 'infos_perso', actif: true, etape: 1, ordre: 1, config: {} },
    { code: 'charte', actif: true, etape: 2, ordre: 1, config: {} },
  ]),
  verifierDisponibilite: vi.fn().mockResolvedValue(true),
  creerCandidat: vi.fn(),
}));

afterEach(cleanup);

function afficher() {
  return render(
    <MemoryRouter>
      <InscriptionTablette />
    </MemoryRouter>,
  );
}

test('le candidat choisit sa langue avant le formulaire', async () => {
  afficher();
  expect(screen.getByRole('heading', { name: /Choisissez votre langue/ })).toBeTruthy();
  expect(screen.queryByLabelText(/Prénom/)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Українська' }));

  expect(await screen.findByRole('heading', { name: 'Реєстрація кандидата' })).toBeTruthy();
  expect(screen.getByText('Особисті дані')).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Україна' })).toBeTruthy();
  expect(document.querySelector('main').getAttribute('lang')).toBe('uk');
});

test('changer de langue en cours de saisie conserve les valeurs', async () => {
  afficher();
  fireEvent.click(screen.getByRole('button', { name: 'Español' }));
  const nom = await screen.findByLabelText(/Apellido/, { selector: '#nom' });
  fireEvent.change(nom, { target: { value: 'Popescu' } });

  fireEvent.change(screen.getByRole('combobox', { name: 'Idioma' }), { target: { value: 'ro' } });

  expect(await screen.findByRole('heading', { name: 'Înscrierea candidatului' })).toBeTruthy();
  expect(screen.getByLabelText(/Nume/, { selector: '#nom' }).value).toBe('Popescu');
});

test('en français, le formulaire reste identique', async () => {
  afficher();
  fireEvent.click(screen.getByRole('button', { name: 'Français' }));
  expect(await screen.findByRole('heading', { name: 'Inscription candidat' })).toBeTruthy();
  expect(screen.getByLabelText(/Nationalité/)).toBeTruthy();
  expect(screen.getByRole('option', { name: 'Française' })).toBeTruthy();
});
