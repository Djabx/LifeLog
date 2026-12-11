import { describe, expect, it } from 'vitest';
import { calName, caldavName, ICLOUD } from './caldav';

describe('caldav', () => {
  it('names an account in the current language', () => {
    expect(calName({ id: 'a', server: ICLOUD, username: 'me@icloud.com', hint: '', created_at: '' })).toMatch(
      /me@icloud.com$/,
    );
  });

  it('names accounts', () => {
    expect(
      caldavName({ server: ICLOUD, username: 'me@icloud.com', hint: 'me@icloud.com · caldav.icloud.com' }, 'iCloud'),
    ).toBe('iCloud · me@icloud.com');
    expect(
      caldavName(
        { server: 'https://cloud.example.org/dav', username: 'alex', hint: 'alex · cloud.example.org' },
        'iCloud',
      ),
    ).toBe('alex · cloud.example.org');
  });
});
