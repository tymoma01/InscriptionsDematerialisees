import { afterEach, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import BlocNoticeRgpd from './BlocNoticeRgpd';
import { NOTICE_RGPD_VERSION } from '../../referentiels/noticeRgpd';

afterEach(cleanup);

const LIBELLE =
  "J'accepte que mon profil soit conservé et réutilisé afin d'être recontacté pour de futures opportunités d'emploi pendant une durée de six mois.";

function afficher() {
  const onChange = vi.fn();
  const onValiditeChange = vi.fn();
  render(<BlocNoticeRgpd valeurs={undefined} onChange={onChange} onValiditeChange={onValiditeChange} />);
  return { onChange, onValiditeChange };
}

test('une seule case, décochée par défaut, au libellé exact ; ni bouton radio ni signature', () => {
  afficher();
  const cases = screen.getAllByRole('checkbox');
  expect(cases).toHaveLength(1);
  expect(screen.getByRole('checkbox', { name: LIBELLE }).checked).toBe(false);
  expect(screen.queryAllByRole('radio')).toHaveLength(0);
  expect(document.querySelector('canvas')).toBeNull();
});

test('bloc valide case décochée : le formulaire peut être soumis sans cocher (choix false et version de la notice)', async () => {
  const { onChange, onValiditeChange } = afficher();
  await vi.waitFor(() => expect(onValiditeChange).toHaveBeenCalledWith(true));
  expect(onValiditeChange).not.toHaveBeenCalledWith(false);
  expect(onChange).toHaveBeenLastCalledWith({ vivierAccepte: false, versionNotice: NOTICE_RGPD_VERSION });
});

test('bloc valide case cochée : le choix passe à true, la validité ne change pas', async () => {
  const { onChange, onValiditeChange } = afficher();
  fireEvent.click(screen.getByRole('checkbox'));
  await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ vivierAccepte: true, versionNotice: NOTICE_RGPD_VERSION }));
  expect(onValiditeChange).not.toHaveBeenCalledWith(false);
});

test('« Lire la notice complète » déplie la notice sur place (sans quitter le formulaire)', () => {
  afficher();
  expect(screen.queryByText(/Responsable du traitement/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Lire la notice complète' }));
  expect(screen.getByText(/Responsable du traitement/)).toBeTruthy();
  expect(screen.getByText(new RegExp(`Version ${NOTICE_RGPD_VERSION}`))).toBeTruthy();
});

test('aucun « diffuser » ni « diffusion » dans la notice courte et la notice complète', () => {
  afficher();
  fireEvent.click(screen.getByRole('button', { name: 'Lire la notice complète' }));
  expect(document.body.textContent).not.toMatch(/diffus/i);
});
