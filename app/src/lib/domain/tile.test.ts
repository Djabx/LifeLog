import { describe, expect, it } from 'vitest';
import { tileSize } from './tile';

const base = { size: null, goal_count: null, span: null };

describe('tileSize', () => {
  it('choisit automatiquement selon ce que la tuile affiche', () => {
    expect(tileSize(base, { kind: 'since' })).toBe('wide');
    expect(tileSize({ ...base, span: 1 }, { kind: 'span' })).toBe('wide');
    expect(tileSize(base, { kind: 'measure' })).toBe('wide');
    expect(tileSize(base, { kind: 'measure', field: 'f', agg: 'sum', period: 'week' })).toBe('normal');
    expect(tileSize({ ...base, goal_count: 8 }, { kind: 'goal' })).toBe('tall');
    expect(tileSize({ ...base, goal_count: 100 }, { kind: 'goal' })).toBe('normal');
    expect(tileSize({ ...base, goal_count: 8 }, { kind: 'count' })).toBe('normal');
    expect(tileSize(base, { kind: 'next' })).toBe('normal');
  });
  it('respecte le choix de l’utilisateur', () => {
    expect(tileSize({ ...base, size: 'small' }, { kind: 'measure' })).toBe('small');
    expect(tileSize({ ...base, size: 'normal' }, { kind: 'since' })).toBe('normal');
  });
});
