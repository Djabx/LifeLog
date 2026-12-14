import { t } from '../i18n/index.svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { create, get, supported } from './webauthn';

const enc = (s: string) => new TextEncoder().encode(s).buffer;
const b64url = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const text = (b: ArrayBuffer) => new TextDecoder().decode(b);

function stubCredentials(credentials: Partial<CredentialsContainer>) {
  vi.stubGlobal('navigator', { ...navigator, credentials });
}

afterEach(() => vi.unstubAllGlobals());

describe('supported', () => {
  it('needs both PublicKeyCredential and navigator.credentials', () => {
    expect(supported()).toBe(false);
    vi.stubGlobal('PublicKeyCredential', class {});
    stubCredentials({});
    expect(supported()).toBe(true);
  });
});

describe('create', () => {
  it('decodes the options, asks for a discoverable passkey and encodes the answer', async () => {
    let asked: PublicKeyCredentialCreationOptions | undefined;
    stubCredentials({
      create: vi.fn(async (o?: CredentialCreationOptions) => {
        asked = o!.publicKey;
        return {
          id: 'cred',
          rawId: enc('raw?'),
          type: 'public-key',
          getClientExtensionResults: () => ({ credProps: { rk: true } }),
          response: { attestationObject: enc('att'), clientDataJSON: enc('{}'), getTransports: () => ['internal'] },
        } as unknown as Credential;
      }),
    });
    const options = {
      publicKey: {
        challenge: b64url('challenge>'),
        user: { id: b64url('user'), name: 'alex', displayName: 'Alex' },
        excludeCredentials: [{ type: 'public-key', id: b64url('old') }],
        authenticatorSelection: { authenticatorAttachment: 'platform' },
      },
    };
    const out = await create(options);

    expect(text(asked!.challenge as ArrayBuffer)).toBe('challenge>');
    expect(text(asked!.user.id as ArrayBuffer)).toBe('user');
    expect(text(asked!.excludeCredentials![0].id as ArrayBuffer)).toBe('old');
    expect(asked!.authenticatorSelection).toEqual({
      authenticatorAttachment: 'platform',
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'required',
    });
    // The server's options are left alone.
    expect(options.publicKey.challenge).toBe(b64url('challenge>'));

    expect(out).toEqual({
      id: 'cred',
      rawId: b64url('raw?'),
      type: 'public-key',
      extensions: { credProps: { rk: true } },
      response: { attestationObject: b64url('att'), clientDataJSON: b64url('{}'), transports: ['internal'] },
    });
  });

  it('works without optional parts', async () => {
    stubCredentials({
      create: vi.fn(
        async () =>
          ({
            id: 'c',
            rawId: enc('r'),
            type: 'public-key',
            response: { attestationObject: enc('a'), clientDataJSON: enc('d') },
          }) as unknown as Credential,
      ),
    });
    const out = await create({ publicKey: { challenge: b64url('c'), user: { id: b64url('u') } } });
    expect(out.extensions).toEqual({});
    expect(out.response.transports).toBeUndefined();
  });

  it('fails when the user cancels', async () => {
    stubCredentials({ create: vi.fn(async () => null) });
    await expect(create({ publicKey: { challenge: '', user: { id: '' } } })).rejects.toThrow(t('err.cancelled'));
  });
});

describe('get', () => {
  it('decodes the options and encodes the assertion', async () => {
    let asked: PublicKeyCredentialRequestOptions | undefined;
    stubCredentials({
      get: vi.fn(async (o?: CredentialRequestOptions) => {
        asked = o!.publicKey;
        return {
          id: 'cred',
          rawId: enc('raw'),
          type: 'public-key',
          getClientExtensionResults: () => ({}),
          response: {
            authenticatorData: enc('auth'),
            clientDataJSON: enc('{}'),
            signature: enc('sig'),
            userHandle: enc('user'),
          },
        } as unknown as Credential;
      }),
    });
    const out = await get({
      publicKey: { challenge: b64url('hi'), allowCredentials: [{ type: 'public-key', id: b64url('k') }] },
    });
    expect(text(asked!.challenge as ArrayBuffer)).toBe('hi');
    expect(text(asked!.allowCredentials![0].id as ArrayBuffer)).toBe('k');
    expect(out).toEqual({
      id: 'cred',
      rawId: b64url('raw'),
      type: 'public-key',
      extensions: {},
      response: {
        authenticatorData: b64url('auth'),
        clientDataJSON: b64url('{}'),
        signature: b64url('sig'),
        userHandle: b64url('user'),
      },
    });
  });

  it('accepts a passkey without user handle, and no allowed list', async () => {
    let asked: PublicKeyCredentialRequestOptions | undefined;
    stubCredentials({
      get: vi.fn(async (o?: CredentialRequestOptions) => {
        asked = o!.publicKey;
        return {
          id: 'c',
          rawId: enc('r'),
          type: 'public-key',
          response: { authenticatorData: enc('a'), clientDataJSON: enc('d'), signature: enc('s'), userHandle: null },
        } as unknown as Credential;
      }),
    });
    const out = await get({ publicKey: { challenge: b64url('x') } });
    expect(asked!.allowCredentials).toEqual([]);
    expect(out.response.userHandle).toBeNull();
    expect(out.extensions).toEqual({});
  });

  it('fails when the user cancels', async () => {
    stubCredentials({ get: vi.fn(async () => null) });
    await expect(get({ publicKey: { challenge: '' } })).rejects.toThrow(t('err.cancelled'));
  });
});
