// Steam-OpenID 2.0 (RCP-0052): Port für die Rückfrage `check_authentication` bei Steam und die echte Umsetzung mit
// `fetch`. Nur diese eine Adresse, POST, 10 s, keine Weiterleitung, Antwort höchstens 64 KiB. Kein Log hier.

/** OpenID-Endpunkt von Steam: Ziel der Anmeldung und der Rückfrage */
export const STEAM_OPENID_ENDPOINT = 'https://steamcommunity.com/openid/login';
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 64 * 1024;

export interface SteamOpenId {
  /**
   * Fragt Steam, ob die Antwort (alle `openid.*`-Felder des Rücksprungs) echt ist (`check_authentication`).
   * `valid` nur, wenn Steam `is_valid:true` meldet; `unreachable` bei Netzfehler, Frist, Weiterleitung, Status ≠ 200.
   */
  check(fields: [string, string][]): Promise<'valid' | 'invalid' | 'unreachable'>;
}

/** Liest die Schlüssel-Wert-Antwort (`key:value` je Zeile) und prüft auf genau `is_valid:true` */
export function isValidResponse(text: string): boolean {
  return text.split('\n').some((line) => line.replace(/\r$/, '') === 'is_valid:true');
}

/** Echte Rückfrage bei Steam */
export function steamOpenId(fetchFn: typeof fetch = fetch): SteamOpenId {
  return {
    async check(fields) {
      const body = new URLSearchParams();
      for (const [k, v] of fields) body.append(k, k === 'openid.mode' ? 'check_authentication' : v);
      let res: Response;
      try {
        res = await fetchFn(STEAM_OPENID_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          redirect: 'error',
          credentials: 'omit',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        return 'unreachable';
      }
      if (res.status !== 200 || !res.body) {
        await res.body?.cancel().catch(() => {});
        return 'unreachable';
      }
      try {
        const reader = res.body.getReader();
        const parts: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_BYTES) {
            await reader.cancel().catch(() => {});
            return 'invalid';
          }
          parts.push(value);
        }
        return isValidResponse(Buffer.concat(parts).toString('utf8')) ? 'valid' : 'invalid';
      } catch {
        return 'unreachable';
      }
    },
  };
}
