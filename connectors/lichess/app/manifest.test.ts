import { describe, expect, it } from 'vitest';
import { MANIFESTS } from '@app/lib/connectors/manifest';
import { PUZZLE_TOKEN_PAGE } from './io';

describe('lichess manifest', () => {
  it('gives the same token page as the browser reading', () => {
    expect(MANIFESTS.lichess.form!.fields.find((f) => f.key === 'token')?.link?.url).toBe(PUZZLE_TOKEN_PAGE);
  });
});
