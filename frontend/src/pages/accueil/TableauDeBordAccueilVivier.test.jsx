// Filtre « Vivier », compteurs et export Excel de « Dossiers candidats » : Admin et RH seulement.
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const etat = { utilisateur: null, dossiers: [], statuts: [] };

vi.mock('../../core/auth/useSession', () => ({ useSession: () => ({ utilisateur: etat.utilisateur, chargement: false }) }));
vi.mock('../../core/backOffice/PageBackOffice', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../../core/auth/EnTeteBackOffice', () => ({ default: () => null }));
vi.mock('../../core/dossier/useRafraichissementAuto', () => ({ useRafraichissementAuto: vi.fn() }));
vi.mock('../../services/dossierService', () => ({
  listerDossiers: vi.fn(async () => etat.dossiers),
  listerStatuts: vi.fn(async () => etat.statuts),
  corrigerDisponibiliteEmbauche: vi.fn(),
  exporterVivier: vi.fn(async () => ({ blob: new Blob(['x']), nom: 'Vivier_2026-11-30.xlsx' })),
}));

import TableauDeBordAccueil from './TableauDeBordAccueil';
import { exporterVivier } from '../../services/dossierService';

const STATUTS = [
  ['nouveau', 'Inscrit'],
  ['test_planifie', 'Test planifié'],
  ['embauche', 'Embauché'],
  ['blackliste', 'Refus définitif'],
].map(([code, libelle], index) => ({ code, libelle, ordre: (index + 1) * 10 }));

const dossier = (id, statut, vivier, postesHotel = ['serveur'], postesBureau = []) => ({
  id,
  statut_code: statut,
  statut_libelle: statut,
  candidat_nom: `Nom${id}`,
  candidat_prenom: `Prenom${id}`,
  postesHotel,
  postesBureau,
  date_maj: '2026-11-01T10:00:00Z',
  ...(vivier === undefined ? {} : { vivier_accepte: vivier }),
});

const ADMIN = { roleCode: 'admin', permissions: ['listeDossiers', 'vivierDossiers'] };
const RH = { roleCode: 'rh', permissions: ['listeDossiers', 'vivierDossiers'] };
const RH_SUPPLEMENTAIRE = { roleCode: 'planning', rolesCodes: ['planning', 'rh'], permissions: ['listeDossiers', 'vivierDossiers'] };
const ACCUEIL = { roleCode: 'accueil_coordination', permissions: ['listeDossiers'] };

function afficher(adresse = '/') {
  return render(
    <MemoryRouter initialEntries={[adresse]}>
      <TableauDeBordAccueil />
    </MemoryRouter>,
  );
}

const groupeVivier = () => screen.getByRole('group', { name: 'Filtrer par vivier' });
const compteur = (libelle) => Number(/\((\d+)\)/.exec(within(groupeVivier()).getByRole('button', { name: new RegExp(`^${libelle}`) }).textContent)[1]);

afterEach(cleanup);
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
  exporterVivier.mockClear();
  etat.statuts = STATUTS;
  etat.dossiers = [
    dossier(1, 'test_planifie', true),
    dossier(2, 'test_planifie', false),
    dossier(3, 'nouveau', true, [], ['accueil']),
    dossier(4, 'embauche', true),
    dossier(5, 'blackliste', false),
    dossier(6, 'test_planifie', null),
  ];
});

test('Admin, RH et RH en rôle supplémentaire : filtre à deux pastilles avec compteurs et bouton d’export', async () => {
  for (const utilisateur of [ADMIN, RH, RH_SUPPLEMENTAIRE]) {
    etat.utilisateur = utilisateur;
    afficher();
    await screen.findByText('Nom1', { exact: false });
    expect(within(groupeVivier()).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Exporter le vivier (Excel)' })).toBeTruthy();
    cleanup();
  }
});

test('compteurs : Oui = 2 (1 et 3 ; l’Embauché est masqué par « Tous »), Non = 2 (2 et le dossier sans choix, hors vivier ; le Refus définitif est exclu)', async () => {
  etat.utilisateur = ADMIN;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  expect(compteur('Oui')).toBe(2);
  expect(compteur('Non')).toBe(2);
});

test('autres rôles : ni filtre, ni pastilles, ni bouton, même avec ?vivier= dans l’adresse ; la liste n’est pas filtrée', async () => {
  etat.utilisateur = ACCUEIL;
  afficher('/?vivier=oui');
  await screen.findByText('Nom1', { exact: false });
  expect(screen.queryByRole('group', { name: 'Filtrer par vivier' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Exporter le vivier/ })).toBeNull();
  expect(screen.getByText('Nom2', { exact: false })).toBeTruthy();
});

test('filtre « Oui » combiné avec l’entité Tertiaire : un seul dossier, compteurs des autres filtres mis à jour', async () => {
  etat.utilisateur = ADMIN;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  fireEvent.click(within(groupeVivier()).getByRole('button', { name: /^Oui/ }));
  await waitFor(() => expect(screen.queryByText('Nom2', { exact: false })).toBeNull());
  expect(screen.getByText('Nom1', { exact: false })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Tertiaire/ }));
  await waitFor(() => expect(screen.queryByText('Nom1', { exact: false })).toBeNull());
  expect(screen.getByText('Nom3', { exact: false })).toBeTruthy();
  // Chaque compteur ignore son propre filtre mais respecte les autres : Tertiaire seul -> Oui 1, Non 0.
  expect(compteur('Oui')).toBe(1);
  expect(compteur('Non')).toBe(0);
});

test('export : envoie EXACTEMENT les dossiers affichés (« Tous » exclut Embauché et Refus définitif), nombre égal à la liste', async () => {
  etat.utilisateur = RH;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  const lignesAffichees = ['Nom1', 'Nom2', 'Nom3', 'Nom6'];
  lignesAffichees.forEach((nom) => expect(screen.getByText(nom, { exact: false })).toBeTruthy());
  expect(screen.queryByText('Nom4', { exact: false })).toBeNull();
  expect(screen.queryByText('Nom5', { exact: false })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Exporter le vivier (Excel)' }));
  await waitFor(() => expect(exporterVivier).toHaveBeenCalledTimes(1));
  const { dossierIds, filtres } = exporterVivier.mock.calls[0][0];
  expect([...dossierIds].sort((a, b) => a - b)).toEqual([1, 2, 3, 6]);
  expect(filtres).toEqual({});
});

test('export avec filtres : seuls les dossiers affichés, et les filtres décrits pour l’audit ; Embauché inclus si son filtre est choisi', async () => {
  etat.utilisateur = ADMIN;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  fireEvent.click(within(groupeVivier()).getByRole('button', { name: /^Oui/ }));
  await waitFor(() => expect(screen.queryByText('Nom2', { exact: false })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Exporter le vivier (Excel)' }));
  await waitFor(() => expect(exporterVivier).toHaveBeenCalledTimes(1));
  expect([...exporterVivier.mock.calls[0][0].dossierIds].sort((a, b) => a - b)).toEqual([1, 3]);
  expect(exporterVivier.mock.calls[0][0].filtres).toEqual({ vivier: 'oui' });

  cleanup();
  exporterVivier.mockClear();
  afficher('/?statut=embauche');
  await screen.findByText('Nom4', { exact: false });
  fireEvent.click(screen.getByRole('button', { name: 'Exporter le vivier (Excel)' }));
  await waitFor(() => expect(exporterVivier).toHaveBeenCalledTimes(1));
  expect(exporterVivier.mock.calls[0][0].dossierIds).toEqual([4]);
});
