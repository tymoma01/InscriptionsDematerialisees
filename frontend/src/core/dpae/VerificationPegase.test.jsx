import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import VerificationPegase from './VerificationPegase';
import { verifierSalarieDansPegase } from '../../services/dpaeService';

vi.mock('../../services/dpaeService', () => ({ verifierSalarieDansPegase: vi.fn() }));

const FICHE = { id: '900', nom: '# CAFETIER JULIE MARTIN', prenom: 'Julie', dateNaissance: '1990-05-12', agence: 'HOTEL', niveau: 'identite', motif: 'mêmes nom, prénom et date de naissance' };

function afficher(proprietes = {}) {
  const onVerifie = vi.fn();
  const onChoisir = vi.fn();
  render(<VerificationPegase nom="Martin" prenom="Julie" candidatId={null} division="hotellerie" verification={null} onVerifie={onVerifie} onChoisir={onChoisir} pegasePersonnelIdChoisi={null} {...proprietes} />);
  return { onVerifie, onChoisir };
}

describe('VerificationPegase', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('le bouton interroge Pégase avec l’identité saisie et remonte le résultat', async () => {
    verifierSalarieDansPegase.mockResolvedValue({ verificationId: 3, resultat: 'aucun', correspondances: [] });
    const { onVerifie } = afficher({ demandeId: 12 });
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier dans Pégase' }));
    await waitFor(() => expect(onVerifie).toHaveBeenCalledWith({ verificationId: 3, resultat: 'aucun', correspondances: [] }));
    expect(verifierSalarieDansPegase).toHaveBeenCalledWith({ salarieNom: 'Martin', salariePrenom: 'Julie', candidatId: null, division: 'hotellerie', demandeId: 12 });
  });

  it('bouton désactivé tant que le nom ou le prénom manque', () => {
    afficher({ prenom: ' ' });
    expect(screen.getByRole('button', { name: 'Vérifier dans Pégase' }).disabled).toBe(true);
  });

  it('aucun salarié identique : message vert et date de la dernière vérification', () => {
    afficher({ verification: { resultat: 'aucun', correspondances: [], dateVerification: '2026-11-26T10:30:00Z' } });
    expect(screen.getByText('Aucun salarié identique trouvé dans Pégase.')).toBeTruthy();
    expect(screen.getByText(/Dernière vérification :/)).toBeTruthy();
  });

  it('correspondances : nom, prénom, naissance, agence, identifiant ; « C’est cette personne » retient la fiche', () => {
    const { onChoisir } = afficher({ verification: { resultat: 'trouve', libelleBase: 'Hôtellerie', correspondances: [FICHE] } });
    expect(screen.getByText('1 salarié(s) correspondant(s) trouvé(s) dans Pégase (base Hôtellerie).')).toBeTruthy();
    expect(screen.getByText(/Identifiant Pégase : 900/)).toBeTruthy();
    expect(screen.getByText(/Agence : HOTEL/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'C’est cette personne' }));
    expect(onChoisir).toHaveBeenCalledWith(FICHE);
  });

  it('Tertiaire (aucune action « C’est cette personne ») : liste affichée sans bouton de rattachement', () => {
    afficher({ onChoisir: null, verification: { resultat: 'trouve', correspondances: [FICHE] } });
    expect(screen.getByText(/Identifiant Pégase : 900/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'C’est cette personne' })).toBeNull();
  });

  it('fiche retenue : bouton remplacé par « Fiche retenue »', () => {
    afficher({ pegasePersonnelIdChoisi: '900', verification: { resultat: 'trouve', correspondances: [FICHE] } });
    expect(screen.getByRole('button', { name: 'Fiche retenue' }).disabled).toBe(true);
  });

  it('Pégase injoignable (réponse ou erreur réseau) : message non bloquant', async () => {
    verifierSalarieDansPegase.mockRejectedValue(new Error('réseau'));
    const { onVerifie } = afficher();
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier dans Pégase' }));
    await waitFor(() => expect(onVerifie).toHaveBeenCalled());
    expect(onVerifie.mock.calls[0][0].resultat).toBe('indisponible');
    cleanup();
    afficher({ verification: { resultat: 'indisponible', correspondances: [] } });
    expect(screen.getByText(/Vérification impossible : Pégase ne répond pas/)).toBeTruthy();
  });
});

describe('VerificationPegase : Pégase non configuré', () => {
  afterEach(cleanup);

  it('affiche « Pégase n’est pas configuré dans cet environnement » au lieu de « Pégase ne répond pas »', () => {
    render(<VerificationPegase nom="Martin" prenom="Julie" division="hotellerie" verification={{ resultat: 'indisponible', nonConfigure: true, message: 'Pégase n’est pas configuré dans cet environnement.', correspondances: [] }} onVerifie={() => {}} onChoisir={() => {}} pegasePersonnelIdChoisi={null} />);
    expect(screen.getByText('Pégase n’est pas configuré dans cet environnement.')).toBeTruthy();
    expect(screen.queryByText(/ne répond pas/)).toBeNull();
  });
});

describe('VerificationPegase : entité de la demande', () => {
  afterEach(cleanup);

  it.each([
    ['hotellerie', 'hotellerie'],
    ['tertiaire', 'tertiaire'],
    ['', 'hotellerie'],
    ['autre', 'hotellerie'],
  ])('entité « %s », sans candidat : la vérification part avec l’entité « %s », même avant le premier enregistrement', async (division, attendue) => {
    verifierSalarieDansPegase.mockResolvedValue({ verificationId: 1, resultat: 'aucun', correspondances: [] });
    render(<VerificationPegase nom="Martin" prenom="Julie" candidatId={null} division={division} verification={null} onVerifie={() => {}} onChoisir={() => {}} pegasePersonnelIdChoisi={null} />);
    expect(screen.getByRole('button', { name: 'Vérifier dans Pégase' }).disabled).toBe(false);
    expect(screen.queryByText(/entité de la demande/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Vérifier dans Pégase' }));
    await waitFor(() => expect(verifierSalarieDansPegase).toHaveBeenCalledWith(expect.objectContaining({ candidatId: null, demandeId: undefined, division: attendue })));
  });
});
