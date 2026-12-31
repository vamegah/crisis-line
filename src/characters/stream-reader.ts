/**
 * Incremental reader for a streamed character turn (decision 0016). With streaming on, the
 * model writes one JSON object whose last key is `speech` (strict structured outputs emit keys
 * in schema order). The reader reports the fields before `speech` as soon as `speech` starts,
 * then the speech text one complete sentence at a time. Pure: no I/O, no clock.
 */

export type StreamEvent =
  /** The fields before `speech`, parsed. `undefined` if that part did not parse as JSON. */
  | { kind: 'fields'; fields: unknown }
  | { kind: 'sentence'; text: string };

/** Words that end in a period without ending the sentence ("Mr. Pruitt"). Lower case. */
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'etc', 'e.g', 'i.e', 'no', 'mt', 'u.s', 'approx']);
const TERMINATORS = '.!?';
const CLOSERS = `"')]\u2019\u201d`;
const ESCAPES: Record<string, string> = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

const isSpace = (c: string) => c === ' ' || c === '\n' || c === '\r' || c === '\t';

function isAbbreviation(text: string, dot: number): boolean {
  let start = dot;
  while (start > 0 && !isSpace(text.charAt(start - 1))) start -= 1;
  const word = text.slice(start, dot).replace(/^["'(\u2018\u201c]+/, '').toLowerCase();
  // A single letter is an initial ("J. Smith"), except "I", which often ends a sentence.
  return ABBREVIATIONS.has(word) || /^[a-hj-z]$/.test(word);
}

/**
 * Index just past the first sentence end in `text`, or -1 when no sentence is known to be
 * complete yet. A sentence ends at `.`, `!` or `?` (and any closing quotes) followed by
 * whitespace. With `atEnd`, the end of the text also ends a sentence.
 */
export function sentenceEnd(text: string, atEnd = false): number {
  for (let i = 0; i < text.length; i += 1) {
    if (!TERMINATORS.includes(text.charAt(i))) continue;
    let j = i + 1;
    while (j < text.length && TERMINATORS.includes(text.charAt(j))) j += 1;
    while (j < text.length && CLOSERS.includes(text.charAt(j))) j += 1;
    if (j >= text.length) return atEnd ? text.length : -1;
    if (!isSpace(text.charAt(j)) || (text.charAt(i) === '.' && j === i + 1 && isAbbreviation(text, i))) {
      i = j - 1;
      continue;
    }
    // A lower-case word after the break means the sentence goes on ("agrees... maybe").
    let k = j;
    while (k < text.length && isSpace(text.charAt(k))) k += 1;
    if (k >= text.length) return atEnd ? j : -1;
    if (/[a-z]/.test(text.charAt(k))) {
      i = k - 1;
      continue;
    }
    return j;
  }
  return atEnd && text.trim() !== '' ? text.length : -1;
}

/** Splits finished text into trimmed sentences. */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  for (;;) {
    const end = sentenceEnd(rest, true);
    if (end < 0) break;
    const s = rest.slice(0, end).trim();
    if (s !== '') out.push(s);
    rest = rest.slice(end);
  }
  return out;
}

export class TurnStreamReader {
  private buf = '';
  private pos = 0;
  private depth = 0;
  private inString = false;
  private escape = false;
  private stringStart = -1;
  private stringIsKey = false;
  /** Last significant character outside strings ('k' after a key string). */
  private prev = '';
  private lastKey: { name: string; start: number } | undefined;
  private awaitingSpeechValue = false;
  private mode: 'scan' | 'speech' | 'after' = 'scan';
  private pending = '';
  private started = false;
  private ended = false;

  /** All text received so far. */
  get raw(): string {
    return this.buf;
  }

  /** True once the `speech` string has started. */
  get speechStarted(): boolean {
    return this.started;
  }

  /** True once the `speech` string has closed. */
  get speechEnded(): boolean {
    return this.ended;
  }

  push(delta: string): StreamEvent[] {
    this.buf += delta;
    const events: StreamEvent[] = [];
    while (this.pos < this.buf.length) {
      if (this.mode === 'after') {
        this.pos = this.buf.length;
        break;
      }
      if (this.mode === 'speech') {
        if (!this.readSpeechChar(events)) break;
        continue;
      }
      this.scanChar(events);
    }
    return events;
  }

  private scanChar(events: StreamEvent[]): void {
    const c = this.buf.charAt(this.pos);
    this.pos += 1;
    if (this.inString) {
      if (this.escape) this.escape = false;
      else if (c === '\\') this.escape = true;
      else if (c === '"') {
        this.inString = false;
        this.prev = '"';
        if (this.stringIsKey) {
          this.lastKey = { name: decodeJsonString(this.buf.slice(this.stringStart, this.pos)), start: this.stringStart };
          this.prev = 'k';
        }
      }
      return;
    }
    if (isSpace(c)) return;
    if (this.awaitingSpeechValue) {
      this.awaitingSpeechValue = false;
      if (c === '"' && this.lastKey) {
        this.mode = 'speech';
        this.started = true;
        events.push({ kind: 'fields', fields: parsePrefix(this.buf.slice(0, this.lastKey.start)) });
        return;
      }
    }
    if (c === '"') {
      this.inString = true;
      this.stringStart = this.pos - 1;
      this.stringIsKey = this.depth === 1 && (this.prev === '{' || this.prev === ',');
      return;
    }
    if (c === ':' && this.prev === 'k' && this.depth === 1 && this.lastKey?.name === 'speech') this.awaitingSpeechValue = true;
    if (c === '{' || c === '[') this.depth += 1;
    if (c === '}' || c === ']') this.depth -= 1;
    this.prev = c;
  }

  /** Decodes one character (or escape) of the speech string. False: wait for more input. */
  private readSpeechChar(events: StreamEvent[]): boolean {
    const c = this.buf.charAt(this.pos);
    if (c === '"') {
      this.pos += 1;
      this.mode = 'after';
      this.ended = true;
      const last = this.pending.trim();
      this.pending = '';
      if (last !== '') events.push({ kind: 'sentence', text: last });
      return true;
    }
    let decoded = c;
    if (c === '\\') {
      if (this.pos + 1 >= this.buf.length) return false;
      const n = this.buf.charAt(this.pos + 1);
      if (n === 'u') {
        if (this.pos + 6 > this.buf.length) return false;
        const hex = this.buf.slice(this.pos + 2, this.pos + 6);
        decoded = /^[0-9a-fA-F]{4}$/.test(hex) ? String.fromCharCode(parseInt(hex, 16)) : '';
        this.pos += 6;
      } else {
        decoded = ESCAPES[n] ?? '';
        this.pos += 2;
      }
    } else {
      this.pos += 1;
    }
    this.pending += decoded;
    // A break is known once the first character after the space arrives.
    if (decoded !== '' && !isSpace(decoded)) {
      const end = sentenceEnd(this.pending);
      if (end >= 0) {
        const s = this.pending.slice(0, end).trim();
        this.pending = this.pending.slice(end);
        if (s !== '') events.push({ kind: 'sentence', text: s });
      }
    }
    return true;
  }
}

function decodeJsonString(literal: string): string {
  try {
    const v: unknown = JSON.parse(literal);
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

/** The object text before the `speech` key, closed and parsed. */
function parsePrefix(prefix: string): unknown {
  let p = prefix.trimEnd();
  if (p.endsWith(',')) p = p.slice(0, -1);
  try {
    return JSON.parse(`${p}}`) as unknown;
  } catch {
    return undefined;
  }
}
