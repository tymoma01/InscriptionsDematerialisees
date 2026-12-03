import { describe, expect, it } from 'vitest';
import { nomAvecRangHomonyme } from './nomHomonyme';

describe('nomAvecRangHomonyme', () => {
  it('ajoute un tiret par rang, rien sans homonyme', () => {
    expect(nomAvecRangHomonyme('DUPONT', 0)).toBe('DUPONT');
    expect(nomAvecRangHomonyme('DUPONT', undefined)).toBe('DUPONT');
    expect(nomAvecRangHomonyme('DUPONT', 2)).toBe('DUPONT--');
  });
});
