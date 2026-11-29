import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import DetailDemandeDpae from './DetailDemandeDpae';
import { useSession } from '../../core/auth/useSession';
import * as dpaeService from '../../services/dpaeService';

vi.mock('../../core/auth/useSession', () => ({ useSession: vi.fn() }));
vi.mock('../../services/dpaeService', () => ({
  obtenirDemande: vi.fn(),
  validerDemande: vi.fn(),
  rejeterDemande: vi.fn(),
  mettreEnAttenteDemande: vi.fn(),
  transmettreDemandeALaRh: vi.fn(),
  renvoyerDemandeAInspecteur: vi.fn(),
  classerSansSuiteDemande: vi.fn(),
  envoyerAuPlanningDemande: vi.fn(),
  retransmettreDemandeALaRh: vi.fn(),
  reactiverDemande: vi.fn(),
  traiterDemande: vi.fn(),
  repasserDemandeEnValidee: vi.fn(),
  listerNotesDemande: vi.fn().mockResolvedValue([]),
  ajouterNoteDemande: vi.fn(),
}));
vi.mock('../../core/backOffice/PageBackOffice', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../../core/auth/EnTeteBackOffice', () => ({ default: () => null }));
vi.mock('../../core/dossier/NotesDossier', () => ({ default: () => <p>notes de la demande</p> }));
vi.mock('../../core/dpae/TelechargementPdfDpae', () => ({ BoutonTelechargerPdfDemande: () => null }));

const demande = (statut, surcharges = {}) => ({
  id: 7,
  version: 3,
  statut,
  type_demande: 'nouvelle_embauche',
  date_creation: '2026-10-01T08:00:00Z',
  demandeur_id: 5,
  demandeur_prenom: 'Léa',
  demandeur_nom: 'Roux',
  salarie_nom: 'Martin',
  salarie_prenom: 'Sophie',
  type_contrat: 'cdi',
  poste: 'equipier',
  date_debut: '2026-10-12',
  sites_affectation: [],
  semaine_type: [],
  ...surcharges,
});

function afficher(statut, utilisateur, surcharges) {
  useSession.mockReturnValue({ utilisateur, chargement: false });
  dpaeService.obtenirDemande.mockResolvedValue(demande(statut, surcharges));
  render(
    <MemoryRouter initialEntries={['/rh/dpae/7']}>
      <Routes>
        <Route path="/rh/dpae/:demandeId" element={<DetailDemandeDpae />} />
      </Routes>
    </MemoryRouter>,
  );
}

const RH = { id: 3, roleCode: 'rh', rolesCodes: ['rh'], permissions: ['dpaeConsultation', 'dpaeTraitementRh'] };
const ADMIN = { id: 1, roleCode: 'admin', rolesCodes: ['admin'], permissions: ['dpaeConsultation', 'dpaeTraitementRh', 'dpaeRetourValidee'] };
const PLANNING = { id: 8, roleCode: 'planning', rolesCodes: ['planning'], permissions: ['dpaeConsultation', 'dpaeValidationPlanning'] };

beforeEach(() => {
  dpaeService.listerNotesDemande.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Bouton « DPAE traitée »', () => {
  it('visible sur une DPAE « Validée » pour la RH et l’Admin', async () => {
    for (const utilisateur of [RH, ADMIN]) {
      afficher('validee', utilisateur);
      expect(await screen.findByRole('button', { name: 'DPAE traitée' })).toBeTruthy();
      cleanup();
    }
  });

  it('placé dans la ligne du statut et du PDF (en-tête), pas dans la rangée d’actions du bas', async () => {
    afficher('validee', RH);
    const bouton = await screen.findByRole('button', { name: 'DPAE traitée' });
    expect(bouton.closest('.page-detail-dpae__badges')).not.toBeNull();
    expect(bouton.closest('.page-detail-dpae__actions')).toBeNull();
  });

  it('absent sur tous les autres statuts', async () => {
    for (const statut of ['a_valider_planning', 'renvoyee_inspecteur', 'envoyee', 'en_attente', 'traitee', 'rejetee', 'classee_sans_suite']) {
      afficher(statut, ADMIN);
      await screen.findByText('Semaine type');
      expect(screen.queryByRole('button', { name: 'DPAE traitée' }), statut).toBeNull();
      cleanup();
    }
  });

  it('absent pour un rôle sans droit de traitement RH', async () => {
    afficher('validee', PLANNING);
    await screen.findByText('Semaine type');
    expect(screen.queryByRole('button', { name: 'DPAE traitée' })).toBeNull();
  });

  it('confirmation « Marquer la DPAE n° 7 comme traitée ? » puis appel avec la version', async () => {
    dpaeService.traiterDemande.mockResolvedValue();
    afficher('validee', RH);
    fireEvent.click(await screen.findByRole('button', { name: 'DPAE traitée' }));
    expect(await screen.findByText('Marquer la DPAE n° 7 comme traitée ?')).toBeTruthy();
    expect(dpaeService.traiterDemande).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /confirmer/i }));
    await waitFor(() => expect(dpaeService.traiterDemande).toHaveBeenCalledWith('7', 3));
  });
});

describe('« Traitée le … par … » et retour Admin', () => {
  it('affiche la date et l’auteur du traitement, distincts de la décision', async () => {
    afficher('traitee', RH, {
      date_traitement: '2026-10-02T09:00:00Z',
      traitant_prenom: 'Anne',
      traitant_nom: 'Leroy',
      date_traitee: '2026-10-03T10:30:00Z',
      traitee_par_prenom: 'Paul',
      traitee_par_nom: 'Durand',
    });
    expect(await screen.findByText(/par Paul Durand/)).toBeTruthy();
    expect(screen.getByText('Traitée le')).toBeTruthy();
    expect(screen.getByText('Décidée le')).toBeTruthy();
  });

  it('« Repasser en Validée » : Admin seulement, sur « Traitée »', async () => {
    afficher('traitee', ADMIN);
    expect(await screen.findByRole('button', { name: 'Repasser en Validée' })).toBeTruthy();
    cleanup();
    afficher('traitee', RH);
    await screen.findByText('Semaine type');
    expect(screen.queryByRole('button', { name: 'Repasser en Validée' })).toBeNull();
    cleanup();
    afficher('validee', ADMIN);
    await screen.findByText('Semaine type');
    expect(screen.queryByRole('button', { name: 'Repasser en Validée' })).toBeNull();
  });
});
