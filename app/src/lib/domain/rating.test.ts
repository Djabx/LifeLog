import { describe, expect, it } from 'vitest';
import { RATING_UNIT, isRating, requiredFields, starsText, toRating } from './rating';

describe('star ratings', () => {
  it('knows a rating by its unit', () => {
    expect(isRating({ unit: RATING_UNIT })).toBe(true);
    expect(isRating({ unit: 'km' })).toBe(false);
    expect(isRating({ unit: null })).toBe(false);
  });
  it('keeps the measures that must be typed', () => {
    const fields = [{ unit: 'km' }, { unit: RATING_UNIT }, { unit: null }];
    expect(requiredFields(fields)).toEqual([{ unit: 'km' }, { unit: null }]);
  });
  it('rounds and clamps to 0..5', () => {
    expect(toRating(3)).toBe(3);
    expect(toRating(3.6)).toBe(4);
    expect(toRating(9)).toBe(5);
    expect(toRating(-2)).toBe(0);
    expect(toRating('3')).toBeNull();
    expect(toRating(NaN)).toBeNull();
  });
  it('draws the stars', () => {
    expect(starsText(0)).toBe('☆☆☆☆☆');
    expect(starsText(3)).toBe('★★★☆☆');
    expect(starsText(4.4)).toBe('★★★★☆');
    expect(starsText(5)).toBe('★★★★★');
  });
});
