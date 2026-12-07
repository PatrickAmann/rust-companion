import type { ChatChannel } from './chat.js';

export const CHANNEL_ROLES = ['info', 'alarme', 'events', 'geraete', 'team'] as const;
export type ChannelRole = (typeof CHANNEL_ROLES)[number];

export const isChannelRole = (s: string): s is ChannelRole => (CHANNEL_ROLES as readonly string[]).includes(s);

/** Kanal mit dem Ersatznamen `rust-<rolle>` unter den sichtbaren Kanälen */
export const channelByName = (role: ChannelRole, channels: ChatChannel[]): ChatChannel | undefined =>
  channels.find((c) => c.name === `rust-${role}` && c.kind === 'text') ??
  channels.find((c) => c.name === `rust-${role}`);
