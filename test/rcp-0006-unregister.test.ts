import { afterEach, describe, expect, it, vi } from 'vitest';
import { FacepunchPush } from '../packages/core/src/rustplus/facepunch.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';

// RCP-0006 Abmeldung: DELETE mit JSON-Body { AuthToken, DeviceId }
const creds = { androidId: '1', securityToken: '2', expoPushToken: 'ExponentPushToken[x]', deviceId: 'geraet-123' };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('FacepunchPush.unregister (RCP-0006)', () => {
  it('schickt genau einen DELETE mit AuthToken und DeviceId', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await new FacepunchPush().unregister('tok-abc', creds);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string | URL, RequestInit];
    expect(String(url)).toBe('https://companion-rust.facepunch.com/api/push/unregister');
    expect(init.method).toBe('DELETE');
    expect(JSON.parse(String(init.body))).toEqual({ AuthToken: 'tok-abc', DeviceId: 'geraet-123' });
  });

  it('HTTP 405 ergibt RustPlusError UNAVAILABLE', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 405 })),
    );
    const err = await new FacepunchPush().unregister('tok-abc', creds).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RustPlusError);
    expect((err as RustPlusError).code).toBe('UNAVAILABLE');
  });
});
