// Karten für Piscord: Grenzen einhalten und Darstellungsmodus aus den Fähigkeiten des Servers.
import type { Card, CardField, ChatPort } from './chat.js';

const MAX_CARDS = 10;
const MAX_FIELDS = 25;
const MAX_TITLE = 256;
const MAX_TEXT = 4000;
const MAX_NAME = 256;
const MAX_VALUE = 1024;
const MAX_FOOTER = 256;
const MAX_TOTAL = 12_000;

/** Sendet der Bot Karten bzw. Alarm-Nachrichten? Ohne `capabilities` am Port: nein. */
export function cardModes(chat: ChatPort): { cards: boolean; alarms: boolean } {
  const caps = chat.capabilities?.();
  return { cards: caps?.has('cards') ?? false, alarms: caps?.has('alarms') ?? false };
}

/** Kürzt auf höchstens `max` Zeichen, ein gekürzter Wert endet mit `…` */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  let head = text.slice(0, max - 1);
  // kein halbes Surrogatpaar am Ende
  if (/[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1);
  return `${head}…`;
}

/** Kürzt Karten auf die Grenzen von Piscord (Anzahl, Felder, Längen, Gesamtlänge); Überzähliges entfällt. */
export function fitCards(cards: Card[]): Card[] {
  let left = MAX_TOTAL;
  const take = (text: string, max: number): string => {
    const out = cut(text, Math.min(max, left));
    left -= out.length;
    return out;
  };
  const result: Card[] = [];
  for (const card of cards.slice(0, MAX_CARDS)) {
    if (left <= 0) break;
    const fitted: Card = { ...card, title: take(card.title, MAX_TITLE) };
    if (card.text !== undefined) fitted.text = take(card.text, MAX_TEXT);
    if (card.fields) {
      const fields: CardField[] = [];
      for (const f of card.fields.slice(0, MAX_FIELDS)) {
        if (left <= 0) break;
        fields.push({ ...f, name: take(f.name, MAX_NAME), value: take(f.value, MAX_VALUE) });
      }
      fitted.fields = fields;
    }
    if (card.footer !== undefined) fitted.footer = take(card.footer, MAX_FOOTER);
    result.push(fitted);
  }
  return result;
}

/** `<Name>: <Wert>` am ersten `: ` als Feld; ohne `: ` das Feld `Hinweis` */
export function lineField(line: string, wide?: true): CardField {
  const i = line.indexOf(': ');
  const field = i < 0 ? { name: 'Hinweis', value: line } : { name: line.slice(0, i), value: line.slice(i + 2) };
  return wide ? { ...field, wide } : field;
}
