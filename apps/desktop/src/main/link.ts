// Stand der Verbindung zum aktiven Server, wie ihn die App versteht: „verbunden“ erst, wenn der Spielserver geantwortet hat.
// `ServerLink.connected()` des Kerns ist schon wahr, sobald der WebSocket zum Relay steht; `onConnected` kommt erst
// nach der Antwort auf `getInfo`. Ist der Spielserver aus, steht der WebSocket kurz und fällt wieder.
import type { ServerLink } from '@rust-companion/core/servers.js';

export interface LinkState {
  /** Verbindung steht und der Spielserver hat geantwortet */
  connected(): boolean;
  /** `verbunden`, `verbindet` oder der Grund, warum keine Verbindung besteht */
  text(): string;
}

/** `confirmed`: Nummer der Verbindung (`connectionId`), für die `onConnected` kam */
export function linkState(servers: ServerLink, confirmed: () => number | undefined): LinkState {
  const connected = () => servers.connected() && servers.connectionId() === confirmed();
  return {
    connected,
    text: () => (connected() ? 'verbunden' : servers.connected() ? 'verbindet' : servers.reason()),
  };
}

/** Ohne Bestätigung (Tests einzelner Module): der Stand des Kerns */
export const plainLink = (servers: ServerLink): LinkState => linkState(servers, () => servers.connectionId());
