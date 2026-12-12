import { describe, expect, it } from 'vitest';
import { MANIFESTS } from '@app/lib/connectors/manifest';

const ICLOUD = 'https://caldav.icloud.com/';

describe('calendar manifest', () => {
  it('sends iCloud to the iCloud server', () => {
    const o = MANIFESTS.calendar.form!.submit!.override!;
    expect(o).toEqual([{ when: { field: 'service', in: ['icloud'] }, body: { server: ICLOUD } }]);
  });
});
