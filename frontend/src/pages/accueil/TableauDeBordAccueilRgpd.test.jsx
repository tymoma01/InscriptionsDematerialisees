// Filtre « Consentement RGPD », compteurs et export Excel de « Dossiers candidats » : Admin et RH seulement.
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
  exporterConsentementsRgpd: vi.fn(async () => ({ blob: new Blob(['x']), nom: 'Consentements_RGPD_2026-11-30.xlsx' })),
}));

import TableauDeBordAccueil from './TableauDeBordAccueil';
import { exporterConsentementsRgpd } from '../../services/dossierService';

const STATUTS = [
  ['nouveau', 'Inscrit'],
  ['test_planifie', 'Test planifié'],
  ['embauche', 'Embauché'],
  ['blackliste', 'Refus définitif'],
].map(([code, libelle], index) => ({ code, libelle, ordre: (index + 1) * 10 }));

const dossier = (id, statut, consentement, postesHotel = ['serveur'], postesBureau = []) => ({
  id,
  statut_code: statut,
  statut_libelle: statut,
  candidat_nom: `Nom${id}`,
  candidat_prenom: `Prenom${id}`,
  postesHotel,
  postesBureau,
  date_maj: '2026-11-01T10:00:00Z',
  ...(consentement === undefined ? {} : { consentement_rgpd: consentement }),
});

const ADMIN = { roleCode: 'admin', permissions: ['listeDossiers', 'consentementsRgpd'] };
const RH = { roleCode: 'rh', permissions: ['listeDossiers', 'consentementsRgpd'] };
const RH_SUPPLEMENTAIRE = { roleCode: 'planning', rolesCodes: ['planning', 'rh'], permissions: ['listeDossiers', 'consentementsRgpd'] };
const ACCUEIL = { roleCode: 'accueil_coordination', permissions: ['listeDossiers'] };

function afficher(adresse = '/') {
  return render(
    <MemoryRouter initialEntries={[adresse]}>
      <TableauDeBordAccueil />
    </MemoryRouter>,
  );
}

const groupeRgpd = () => screen.getByRole('group', { name: 'Filtrer par consentement RGPD' });
const compteur = (libelle) => Number(/\((\d+)\)/.exec(within(groupeRgpd()).getByRole('button', { name: new RegExp(`^${libelle}`) }).textContent)[1]);

afterEach(cleanup);
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:x'), revokeObjectURL: vi.fn() }));
  exporterConsentementsRgpd.mockClear();
  etat.statuts = STATUTS;
  etat.dossiers = [
    dossier(1, 'test_planifie', 'autorise'),
    dossier(2, 'test_planifie', 'refuse'),
    dossier(3, 'nouveau', 'autorise', [], ['accueil']),
    dossier(4, 'embauche', 'autorise'),
    dossier(5, 'blackliste', 'refuse'),
    dossier(6, 'test_planifie', null),
  ];
});

test('Admin, RH et RH en rôle supplémentaire : filtre à deux pastilles avec compteurs et bouton d’export', async () => {
  for (const utilisateur of [ADMIN, RH, RH_SUPPLEMENTAIRE]) {
    etat.utilisateur = utilisateur;
    afficher();
    await screen.findByText('Nom1', { exact: false });
    expect(within(groupeRgpd()).getAllByRole('button')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Exporter la liste RGPD (Excel)' })).toBeTruthy();
    cleanup();
  }
});

test('compteurs : Autorise = 2 (1 et 3 ; l’Embauché est masqué par « Tous »), N’autorise pas = 1 (le Refus définitif est exclu) ; le dossier sans choix n’est dans aucune', async () => {
  etat.utilisateur = ADMIN;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  expect(compteur('Autorise')).toBe(2);
  expect(compteur("N’autorise pas")).toBe(1);
});

test('autres rôles : ni filtre, ni pastilles, ni bouton, même avec ?rgpd= dans l’adresse ; la liste n’est pas filtrée', async () => {
  etat.utilisateur = ACCUEIL;
  afficher('/?rgpd=refuse');
  await screen.findByText('Nom1', { exact: false });
  expect(screen.queryByRole('group', { name: 'Filtrer par consentement RGPD' })).toBeNull();
  expect(screen.queryByRole('button', { name: /Exporter la liste RGPD/ })).toBeNull();
  expect(screen.getByText('Nom2', { exact: false })).toBeTruthy();
});

test('filtre « Autorise » combiné avec l’entité Tertiaire : un seul dossier, compteurs des autres filtres mis à jour', async () => {
  etat.utilisateur = ADMIN;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  fireEvent.click(within(groupeRgpd()).getByRole('button', { name: /^Autorise/ }));
  await waitFor(() => expect(screen.queryByText('Nom2', { exact: false })).toBeNull());
  expect(screen.getByText('Nom1', { exact: false })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /^Tertiaire/ }));
  await waitFor(() => expect(screen.queryByText('Nom1', { exact: false })).toBeNull());
  expect(screen.getByText('Nom3', { exact: false })).toBeTruthy();
  // Chaque compteur ignore son propre filtre mais respecte les autres : Tertiaire seul -> Autorise 1, N'autorise pas 0.
  expect(compteur('Autorise')).toBe(1);
  expect(compteur("N’autorise pas")).toBe(0);
});

test('export : envoie EXACTEMENT les dossiers affichés (« Tous » exclut Embauché et Refus définitif), nombre égal à la liste', async () => {
  etat.utilisateur = RH;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  const lignesAffichees = ['Nom1', 'Nom2', 'Nom3', 'Nom6'];
  lignesAffichees.forEach((nom) => expect(screen.getByText(nom, { exact: false })).toBeTruthy());
  expect(screen.queryByText('Nom4', { exact: false })).toBeNull();
  expect(screen.queryByText('Nom5', { exact: false })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: 'Exporter la liste RGPD (Excel)' }));
  await waitFor(() => expect(exporterConsentementsRgpd).toHaveBeenCalledTimes(1));
  const { dossierIds, filtres } = exporterConsentementsRgpd.mock.calls[0][0];
  expect([...dossierIds].sort((a, b) => a - b)).toEqual([1, 2, 3, 6]);
  expect(filtres).toEqual({});
});

test('export avec filtres : seuls les dossiers affichés, et les filtres décrits pour l’audit ; Embauché inclus si son filtre est choisi', async () => {
  etat.utilisateur = ADMIN;
  afficher();
  await screen.findByText('Nom1', { exact: false });
  fireEvent.click(within(groupeRgpd()).getByRole('button', { name: /^Autorise/ }));
  await waitFor(() => expect(screen.queryByText('Nom2', { exact: false })).toBeNull());
  fireEvent.click(screen.getByRole('button', { name: 'Exporter la liste RGPD (Excel)' }));
  await waitFor(() => expect(exporterConsentementsRgpd).toHaveBeenCalledTimes(1));
  expect([...exporterConsentementsRgpd.mock.calls[0][0].dossierIds].sort((a, b) => a - b)).toEqual([1, 3]);
  expect(exporterConsentementsRgpd.mock.calls[0][0].filtres).toEqual({ rgpd: 'autorise' });

  cleanup();
  exporterConsentementsRgpd.mockClear();
  afficher('/?statut=embauche');
  await screen.findByText('Nom4', { exact: false });
  fireEvent.click(screen.getByRole('button', { name: 'Exporter la liste RGPD (Excel)' }));
  await waitFor(() => expect(exporterConsentementsRgpd).toHaveBeenCalledTimes(1));
  expect(exporterConsentementsRgpd.mock.calls[0][0].dossierIds).toEqual([4]);
});
