import { expect, it } from 'vitest';
import { UdpA2s } from '../src/a2s.js';

// Ein fehlgeschlagenes `connect` darf den Prozess nicht abstürzen lassen, sondern muss ablehnen
it('lehnt bei sofortigem connect-Fehler ab (Broadcast ohne SO_BROADCAST: EACCES)', async () => {
  await expect(new UdpA2s().rules('255.255.255.255', 27015)).rejects.toThrow(/EACCES|connect/);
});

it('lehnt bei unerreichbarem IPv6-Ziel ab, ohne den Prozess zu beenden', async () => {
  const start = Date.now();
  await expect(new UdpA2s().rules('2001:db8::1', 27015)).rejects.toThrow(
    /A2S: Zeitüberschreitung|ENETUNREACH|EADDRNOTAVAIL|EHOSTUNREACH/,
  );
  expect(Date.now() - start).toBeLessThan(5_000);
});
