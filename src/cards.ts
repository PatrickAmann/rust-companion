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

/** Sendet der Bot Karten, Alarm-Nachrichten bzw. Buttons? Ohne `capabilities` am Port: nein. */
export function cardModes(chat: ChatPort): {
  cards: boolean;
  alarms: boolean;
  buttons: boolean;
  buttonInputs: boolean;
} {
  const caps = chat.capabilities?.();
  return {
    cards: caps?.has('cards') ?? false,
    alarms: caps?.has('alarms') ?? false,
    buttons: caps?.has('buttons') ?? false,
    buttonInputs: caps?.has('buttonInputs') ?? false,
  };
}

/** Kürzt auf höchstens `max` Zeichen, ein gekürzter Wert endet mit `…` */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  if (max <= 0) return '';
  // nur ganze Graphem-Cluster (keine halben Surrogatpaare, Emoji-Folgen oder Akzente)
  let head = '';
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (head.length + segment.length > max - 1) break;
    head += segment;
  }
  return `${head}…`;
}

/** Kürzt Karten auf die Grenzen von Piscord (Anzahl, Felder, Längen, Gesamtlänge); Überzähliges und Leeres entfällt. */
export function fitCards(cards: Card[]): Card[] {
  let left = MAX_TOTAL;
  /** gekürzter Wert oder `undefined`, wenn er leer wäre (Piscord verlangt Inhalt); verbraucht kein Budget */
  const fit = (text: string, max: number, budget = left): string | undefined => {
    const out = cut(text, Math.min(max, budget));
    return out.trim() ? out : undefined;
  };
  const result: Card[] = [];
  for (const card of cards.slice(0, MAX_CARDS)) {
    const title = fit(card.title, MAX_TITLE);
    if (title === undefined) continue;
    left -= title.length;
    const { text, fields, footer, ...rest } = card;
    const fitted: Card = { ...rest, title };
    const fittedText = text === undefined ? undefined : fit(text, MAX_TEXT);
    if (fittedText !== undefined) {
      fitted.text = fittedText;
      left -= fittedText.length;
    }
    if (fields) {
      fitted.fields = [];
      for (const f of fields.slice(0, MAX_FIELDS)) {
        const name = fit(f.name, MAX_NAME);
        const value = name === undefined ? undefined : fit(f.value, MAX_VALUE, left - name.length);
        if (name === undefined || value === undefined) continue;
        fitted.fields.push({ ...f, name, value });
        left -= name.length + value.length;
      }
    }
    const fittedFooter = footer === undefined ? undefined : fit(footer, MAX_FOOTER);
    if (fittedFooter !== undefined) {
      fitted.footer = fittedFooter;
      left -= fittedFooter.length;
    }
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
