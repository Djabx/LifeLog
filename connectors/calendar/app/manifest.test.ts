import { describe, expect, it } from 'vitest';
import { MANIFESTS } from '@app/lib/connectors/manifest';

describe('calendar manifest', () => {
  it('leaves the iCloud server to the server (the field is hidden, so it would be dropped)', () => {
    const submit = MANIFESTS.calendar.form!.submit!;
    expect(submit.override).toBeUndefined();
  });
});
