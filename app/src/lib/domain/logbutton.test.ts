import { describe, expect, it } from 'vitest';
import { acceptsManual, showsLogButton } from './logbutton';

describe('log button', () => {
  it('needs the Manual source, and can be hidden on its own', () => {
    expect(showsLogButton({ manual: null, hide_log: null })).toBe(true);
    expect(showsLogButton({ manual: 1, hide_log: 0 })).toBe(true);
    expect(showsLogButton({ manual: 0, hide_log: null })).toBe(false);
    expect(showsLogButton({ manual: null, hide_log: 1 })).toBe(false);
    expect(showsLogButton({ manual: 0, hide_log: 1 })).toBe(false);
  });

  it('keeps accepting manual entries when only the home button is hidden', () => {
    expect(acceptsManual({ manual: null })).toBe(true);
    expect(acceptsManual({ manual: 0 })).toBe(false);
  });
});
