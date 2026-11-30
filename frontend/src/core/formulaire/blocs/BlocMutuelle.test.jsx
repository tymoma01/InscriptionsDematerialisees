import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import BlocMutuelle from './BlocMutuelle';
import { blocMutuelleSchema } from './BlocMutuelle.schema';

afterEach(cleanup);

test('première question : « CSS (Complémentaire Santé Solidaire) », plus de « CMU-C » ; choix Oui / Non inchangés', () => {
  render(<BlocMutuelle valeurs={{}} onChange={vi.fn()} onValiditeChange={vi.fn()} />);
  expect(screen.getByText('Bénéficiez-vous de la CSS (Complémentaire Santé Solidaire) ?', { exact: false })).toBeTruthy();
  expect(screen.queryByText(/CMU/)).toBeNull();
  expect(screen.getAllByRole('radio', { name: 'Oui' }).length).toBeGreaterThanOrEqual(4);
  expect(screen.getAllByRole('radio', { name: 'Non' }).length).toBeGreaterThanOrEqual(4);
});

test('question AME (plus d’ACS), obligatoire : formulaire invalide sans réponse, valide une fois les 4 renseignées', async () => {
  const onValiditeChange = vi.fn();
  render(<BlocMutuelle valeurs={{}} onChange={vi.fn()} onValiditeChange={onValiditeChange} />);
  expect(screen.getByText("Bénéficiez-vous de l'AME (Aide Médicale de l'État) ?", { exact: false })).toBeTruthy();
  expect(screen.queryByText(/ACS/)).toBeNull();
  expect(onValiditeChange).not.toHaveBeenCalledWith(true);
  cleanup();
  render(
    <BlocMutuelle
      valeurs={{ cas1CmuC: 'non', cas2Ame: 'non', cas3MutuelleIndividuelle: 'non', cas4MutuelleCollective: 'non' }}
      onChange={vi.fn()}
      onValiditeChange={onValiditeChange}
    />,
  );
  await vi.waitFor(() => expect(onValiditeChange).toHaveBeenCalledWith(true));
});

test('certification : refusée dès que l’AME est « Oui »', () => {
  const resultat = blocMutuelleSchema.safeParse({
    cas1CmuC: 'non',
    cas2Ame: 'oui',
    cas3MutuelleIndividuelle: 'non',
    cas4MutuelleCollective: 'non',
    certificationAucuneDispense: true,
  });
  expect(resultat.success).toBe(false);
});
