/**
 * Pattern-based redaction applied to every transcript line before it is persisted (R7.8).
 * It is a best-effort filter, not a guarantee. Known limits are in docs/privacy/redaction.md:
 * spelled-out numbers ("five five five..."), names said without an introduction phrase,
 * addresses, and anything a speech recognizer mangles are not caught.
 */

export interface RedactionResult {
  text: string;
  /** Count per category, for logs and tests. Never contains the redacted values. */
  counts: Record<RedactionCategory, number>;
}

export type RedactionCategory = 'email' | 'phone' | 'number' | 'name';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Phone-like: optional +, then 7 or more digits that may be split by spaces, dots, dashes or brackets.
const PHONE = /\+?\(?\d(?:[\s.()-]*\d){6,}/g;
// Any remaining run of 4 or more digits (card fragments, employee ids, PINs).
const LONG_NUMBER = /\d{4,}/g;
// Strong introductions: the next word is taken as a name in any case ("my name is jordan").
const NAME_STRONG = /\b([Mm]y name is|[Mm]y name's|[Cc]all me)\s+([A-Za-z][A-Za-z'-]*)(\s+[A-Z][a-z'-]+)?/g;
// Weak introductions: only a capitalized next word counts ("I'm Jordan", not "I'm worried").
const NAME_WEAK = /\b(I am|I'm|[Tt]his is)\s+([A-Z][a-z'-]+)(\s+[A-Z][a-z'-]+)?/g;

/** Capitalized words after a weak intro that are not names ("This is Harbor..." is still caught). */
const NOT_NAMES = new Set(['a', 'an', 'the', 'not', 'sorry', 'here', 'just', 'so', 'very', 'really', 'it', 'what', 'okay', 'ok']);

export function redact(input: string): RedactionResult {
  const counts: Record<RedactionCategory, number> = { email: 0, phone: 0, number: 0, name: 0 };
  let text = input.replace(EMAIL, () => {
    counts.email += 1;
    return '[email]';
  });
  text = text.replace(PHONE, () => {
    counts.phone += 1;
    return '[phone]';
  });
  text = text.replace(LONG_NUMBER, () => {
    counts.number += 1;
    return '[number]';
  });
  const name = (match: string, intro: string, first: string): string => {
    if (NOT_NAMES.has(first.toLowerCase())) return match;
    counts.name += 1;
    return `${intro} [name]`;
  };
  text = text.replace(NAME_STRONG, name).replace(NAME_WEAK, name);
  return { text, counts };
}
