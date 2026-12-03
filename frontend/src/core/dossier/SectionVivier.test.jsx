import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('../../services/dossierService', () => ({
  retirerAccordVivier: vi.fn(async () => ({ vivier: { accepte: false, horodatage: '2026-12-02T10:00:00Z', versionNotice: '2026-12-v1', source: 'retrait_candidat' } })),
}));

import SectionVivier from './SectionVivier';
import { retirerAccordVivier } from '../../services/dossierService';

afterEach(cleanup);

const ACCORD = { accepte: true, horodatage: '2026-12-01T09:00:00Z', versionNotice: '2026-12-v1', source: 'formulaire_inscription' };

test('accord : badge Oui et bouton de retrait (avec le droit) ; le retrait demande une confirmation puis remonte le nouveau choix', async () => {
  const onRetire = vi.fn();
  render(<SectionVivier dossierId={12} vivier={ACCORD} ancienChoix={{}} peutRetirer onRetire={onRetire} />);
  expect(screen.getByText('Oui')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: "Enregistrer le retrait de l'accord" }));
  expect(retirerAccordVivier).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirmer le retrait' }));
  await waitFor(() => expect(onRetire).toHaveBeenCalledWith({ vivier: expect.objectContaining({ accepte: false }) }));
  expect(retirerAccordVivier).toHaveBeenCalledWith(12);
});

test('pas de bouton sans le droit, ni pour un candidat hors vivier', () => {
  render(<SectionVivier dossierId={12} vivier={ACCORD} ancienChoix={{}} peutRetirer={false} onRetire={vi.fn()} />);
  expect(screen.queryByRole('button')).toBeNull();
  cleanup();
  render(<SectionVivier dossierId={12} vivier={null} ancienChoix={{}} peutRetirer onRetire={vi.fn()} />);
  expect(screen.getByText('Non')).toBeTruthy();
  expect(screen.getByText('Aucun choix enregistré')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

test('ancien formulaire : choix en lecture seule, sans le mot « diffusion » ; il ne vaut pas accord vivier', () => {
  render(
    <SectionVivier
      dossierId={12}
      vivier={null}
      ancienChoix={{ consentementDiffusion: 'autorise', dateSignature: '2026-10-01T08:00:00Z' }}
      peutRetirer
      onRetire={vi.fn()}
    />,
  );
  expect(screen.getByText(/Ancien formulaire \(avant la notice du/)).toBeTruthy();
  expect(screen.getByText("J'autorise")).toBeTruthy();
  expect(screen.getByText('Non')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/diffus/i);
});
