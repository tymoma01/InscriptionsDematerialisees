import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
  listerNotesDemande: vi.fn().mockResolvedValue([]),
  ajouterNoteDemande: vi.fn(),
  relancerEnvoiPegase: vi.fn(),
}));
vi.mock('../../core/backOffice/PageBackOffice', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../../core/auth/EnTeteBackOffice', () => ({ default: () => null }));
vi.mock('../../core/dossier/NotesDossier', () => ({ default: () => null }));
vi.mock('../../core/dpae/TelechargementPdfDpae', () => ({ BoutonTelechargerPdfDemande: () => null }));

const RH = { roleCode: 'rh', permissions: ['dpaeConsultation', 'dpaeTraitementRh'] };
const FICHE = { id: '900', matricule: '08502', nom: '# CAFETIER JULIE MARTIN', prenom: 'Julie', dateNaissance: '1990-05-12', agence: 'HOTEL', niveau: 'identite', motif: 'mêmes nom, prénom et date de naissance' };

const erreur409 = (donnees) => Object.assign(new Error('409'), { response: { status: 409, data: donnees } });
const CORRESPONDANCE = { erreur: 'Un salarié identique existe déjà dans Pégase.', code: 'pegase_correspondance', libelleBase: 'Hôtellerie', correspondances: [FICHE] };
const INDISPONIBLE = { erreur: 'Vérification impossible.', code: 'pegase_indisponible' };

async function ouvrirValidation() {
  useSession.mockReturnValue({ utilisateur: RH, chargement: false });
  dpaeService.obtenirDemande.mockResolvedValue({
    id: 7, version: 3, statut: 'envoyee', type_demande: 'nouvelle_embauche', date_creation: '2026-10-01T08:00:00Z', demandeur_id: 5, demandeur_prenom: 'Léa', demandeur_nom: 'Roux',
    salarie_nom: 'Martin', salarie_prenom: 'Julie', type_contrat: 'cdi', poste: 'equipier', date_debut: '2026-10-12', sites_affectation: [], semaine_type: [],
  });
  render(
    <MemoryRouter initialEntries={['/rh/dpae/7']}>
      <Routes>
        <Route path="/rh/dpae/:demandeId" element={<DetailDemandeDpae />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByRole('button', { name: 'Valider' }));
  fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Confirmer' }));
}

describe('Validation d’une DPAE : choix face à une fiche Pégase identique', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('aucune fiche identique : validation comme avant, sans fenêtre Pégase', async () => {
    dpaeService.validerDemande.mockResolvedValue();
    await ouvrirValidation();
    await waitFor(() => expect(dpaeService.validerDemande).toHaveBeenCalledWith('7', 3));
    expect(screen.queryByText('Un salarié identique existe déjà dans Pégase')).toBeNull();
  });

  it('« Utiliser cette fiche » : revalide avec l’identifiant choisi', async () => {
    dpaeService.validerDemande.mockRejectedValueOnce(erreur409(CORRESPONDANCE)).mockResolvedValueOnce();
    await ouvrirValidation();
    const fenetre = await screen.findByRole('dialog', { name: 'Un salarié identique existe déjà dans Pégase' });
    expect(within(fenetre).getByText(/Matricule Pégase : 08502/)).toBeTruthy();
    fireEvent.click(within(fenetre).getByRole('button', { name: 'Utiliser cette fiche' }));
    await waitFor(() => expect(dpaeService.validerDemande).toHaveBeenLastCalledWith('7', 3, { action: 'utiliser', pegasePersonnelId: '900' }));
    await waitFor(() => expect(screen.queryByText('Un salarié identique existe déjà dans Pégase')).toBeNull());
  });

  it('« Créer quand même » : demande une confirmation avant d’envoyer le choix', async () => {
    dpaeService.validerDemande.mockRejectedValueOnce(erreur409(CORRESPONDANCE)).mockResolvedValueOnce();
    await ouvrirValidation();
    const fenetre = await screen.findByRole('dialog', { name: 'Un salarié identique existe déjà dans Pégase' });
    fireEvent.click(within(fenetre).getByRole('button', { name: 'Créer quand même' }));
    expect(dpaeService.validerDemande).toHaveBeenCalledTimes(1);
    expect(within(fenetre).getByText(/Confirmez-vous la création/)).toBeTruthy();
    fireEvent.click(within(fenetre).getByRole('button', { name: 'Confirmer la création' }));
    await waitFor(() => expect(dpaeService.validerDemande).toHaveBeenLastCalledWith('7', 3, { action: 'creer' }));
  });

  it('« Annuler » : la demande n’est pas validée', async () => {
    dpaeService.validerDemande.mockRejectedValueOnce(erreur409(CORRESPONDANCE));
    await ouvrirValidation();
    const fenetre = await screen.findByRole('dialog', { name: 'Un salarié identique existe déjà dans Pégase' });
    fireEvent.click(within(fenetre).getByRole('button', { name: 'Annuler' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(dpaeService.validerDemande).toHaveBeenCalledTimes(1);
  });

  it('Pégase indisponible : la RH est prévenue et peut valider quand même', async () => {
    dpaeService.validerDemande.mockRejectedValueOnce(erreur409(INDISPONIBLE)).mockResolvedValueOnce();
    await ouvrirValidation();
    const fenetre = await screen.findByRole('dialog', { name: 'Vérification Pégase impossible' });
    fireEvent.click(within(fenetre).getByRole('button', { name: 'Valider quand même' }));
    await waitFor(() => expect(dpaeService.validerDemande).toHaveBeenLastCalledWith('7', 3, { action: 'valider_sans_verification' }));
  });
});
