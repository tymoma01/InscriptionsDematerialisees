import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import BlocMutuelle from './BlocMutuelle';

afterEach(cleanup);

test('première question : « CSS (Complémentaire Santé Solidaire) », plus de « CMU-C » ; choix Oui / Non inchangés', () => {
  render(<BlocMutuelle valeurs={{}} onChange={vi.fn()} onValiditeChange={vi.fn()} />);
  expect(screen.getByText('Bénéficiez-vous de la CSS (Complémentaire Santé Solidaire) ?', { exact: false })).toBeTruthy();
  expect(screen.queryByText(/CMU/)).toBeNull();
  expect(screen.getAllByRole('radio', { name: 'Oui' }).length).toBeGreaterThanOrEqual(4);
  expect(screen.getAllByRole('radio', { name: 'Non' }).length).toBeGreaterThanOrEqual(4);
});
