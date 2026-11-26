import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import DemandeDpae from './DemandeDpae';
import { useSession } from '../../core/auth/useSession';
import { listerNotesDemande, modifierDemande, obtenirDemande, verifierSalarieDansPegase } from '../../services/dpaeService';

vi.mock('../../core/auth/useSession', () => ({ useSession: vi.fn() }));
vi.mock('../../services/dpaeService', () => ({
  creerDemande: vi.fn(),
  modifierDemande: vi.fn(),
  obtenirDemande: vi.fn(),
  listerNotesDemande: vi.fn(),
  verifierSalarieDansPegase: vi.fn(),
  obtenirConfigurationDpae: vi.fn().mockResolvedValue({ echelonsParPoste: {} }),
}));
vi.mock('../../services/siteAffectationService', () => ({
  listerSitesAffectation: vi.fn().mockResolvedValue([{ id: 10, nom: 'AIGLON', initiales: 'AIG', actif: true }]),
  creerSiteAffectation: vi.fn(),
}));
vi.mock('../../core/backOffice/PageBackOffice', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../../core/auth/EnTeteBackOffice', () => ({ default: () => null }));

const FICHE = { id: '900', nom: '# CAFETIER SOPHIE MARTIN', prenom: 'Sophie', dateNaissance: '1990-05-12', agence: 'HOTEL', niveau: 'identite', motif: 'mêmes nom, prénom et date de naissance' };

function demandeEnBase(surcharges = {}) {
  return {
    id: 7, version: 4, statut: 'envoyee', type_demande: 'nouvelle_embauche', salarie_nom: 'Martin', salarie_prenom: 'Sophie', salarie_deja_employe: false,
    type_contrat: 'cdi', poste: 'equipier', date_debut: '2026-10-12', sites_affectation: [{ id: 10, nom: 'AIGLON', initiales: 'AIG' }], semaine_type: [],
    verif_besoin_hotel: true, verif_tous_jours_inclus: true, verif_non_planification: true, division: 'hotellerie', ...surcharges,
  };
}

function afficher(demande, permissions = ['dpaeModification', 'dpaePegaseVerification']) {
  useSession.mockReturnValue({ utilisateur: { roleCode: 'planning', permissions }, chargement: false });
  obtenirDemande.mockResolvedValue(demande);
  render(
    <MemoryRouter initialEntries={['/coordination/dpae/7/modifier']}>
      <Routes>
        <Route path="/coordination/dpae/:demandeId/modifier" element={<DemandeDpae />} />
        <Route path="/rh/dpae/:id" element={<p>fiche de la demande</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  modifierDemande.mockResolvedValue({ statut: 'envoyee', version: 5 });
  listerNotesDemande.mockResolvedValue([]);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Formulaire DPAE : vérification Pégase', () => {
  it('bloc absent sans le droit dpaePegaseVerification', async () => {
    afficher(demandeEnBase(), ['dpaeModification']);
    await screen.findByLabelText(/Note sur la modification/);
    expect(screen.queryByRole('button', { name: 'Vérifier dans Pégase' })).toBeNull();
  });

  it('« C’est cette personne » coche « A déjà travaillé chez nous » et envoie la vérification et l’identifiant retenu à l’enregistrement', async () => {
    verifierSalarieDansPegase.mockResolvedValue({ verificationId: 21, resultat: 'trouve', libelleBase: 'Hôtellerie', correspondances: [FICHE], dateVerification: '2026-11-26T10:00:00Z' });
    afficher(demandeEnBase());
    fireEvent.click(await screen.findByRole('button', { name: 'Vérifier dans Pégase' }));
    fireEvent.click(await screen.findByRole('button', { name: 'C’est cette personne' }));
    const oui = screen.getAllByRole('radio', { name: 'Oui' })[0];
    expect(oui.checked).toBe(true);

    fireEvent.change(await screen.findByLabelText(/Note sur la modification/), { target: { value: 'Salarié connu' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les modifications' }));
    await waitFor(() => expect(modifierDemande).toHaveBeenCalled());
    expect(modifierDemande.mock.calls[0][1]).toMatchObject({ verificationPegaseId: 21, pegasePersonnelIdChoisi: '900', salarieDejaEmploye: true });
    expect(verifierSalarieDansPegase).toHaveBeenCalledWith(expect.objectContaining({ demandeId: 7, salarieNom: 'Martin', salariePrenom: 'Sophie' }));
  });

  it('la vérification n’est pas obligatoire : enregistrement sans rien envoyer de Pégase', async () => {
    afficher(demandeEnBase());
    fireEvent.change(await screen.findByLabelText(/Note sur la modification/), { target: { value: 'Correction' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les modifications' }));
    await waitFor(() => expect(modifierDemande).toHaveBeenCalled());
    const corps = modifierDemande.mock.calls[0][1];
    expect(corps.verificationPegaseId).toBeUndefined();
    expect(corps.pegasePersonnelIdChoisi).toBeUndefined();
  });

  it('repasser à « Non » retire la fiche retenue (rattachement supprimé à l’enregistrement)', async () => {
    verifierSalarieDansPegase.mockResolvedValue({ verificationId: 21, resultat: 'trouve', correspondances: [FICHE] });
    afficher(demandeEnBase());
    fireEvent.click(await screen.findByRole('button', { name: 'Vérifier dans Pégase' }));
    fireEvent.click(await screen.findByRole('button', { name: 'C’est cette personne' }));
    fireEvent.click(screen.getAllByRole('radio', { name: 'Non' })[0]);
    fireEvent.change(await screen.findByLabelText(/Note sur la modification/), { target: { value: 'Finalement non' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer les modifications' }));
    await waitFor(() => expect(modifierDemande).toHaveBeenCalled());
    expect(modifierDemande.mock.calls[0][1].pegasePersonnelIdChoisi).toBeNull();
  });

  it('Tertiaire : vérification affichée sans « C’est cette personne » ; « déjà employé » reste à Non', async () => {
    verifierSalarieDansPegase.mockResolvedValue({ verificationId: 22, resultat: 'trouve', correspondances: [FICHE] });
    afficher(demandeEnBase({ division: 'tertiaire' }), ['dpaeModification', 'dpaePegaseVerification']);
    fireEvent.click(await screen.findByRole('button', { name: 'Vérifier dans Pégase' }));
    expect(await screen.findByText(/Identifiant Pégase : 900/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'C’est cette personne' })).toBeNull();
  });
});
