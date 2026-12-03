import { Fragment, type ReactNode } from 'react';

// Exam text is plain text that may contain <sub>…</sub> / <sup>…</sup> for
// chemical formulas (CaCl<sub>2</sub>, Zn<sup>2+</sup>). Only those two tags
// are turned into elements; everything else — including any other "<" — is
// shown as literal text, so nothing from a file can inject HTML.
const TAG = /<(sub|sup)>([\s\S]*?)<\/\1>/gi;

export function renderRichText(text: string | null | undefined): ReactNode {
  if (!text) return text ?? '';
  if (!text.includes('<')) return text;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(TAG)) {
    const start = match.index ?? 0;
    if (start > last) parts.push(text.slice(last, start));
    const inner = match[2];
    parts.push(match[1].toLowerCase() === 'sub' ? <sub key={start}>{inner}</sub> : <sup key={start}>{inner}</sup>);
    last = start + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <Fragment>{parts}</Fragment>;
}

/** Plain-text version (for titles, search, toasts). */
export function richTextToPlain(text: string | null | undefined): string {
  return (text || '').replace(TAG, '$2');
}

/**
 * Exam text. dir="auto" lets an English question keep its own direction inside
 * the Arabic page, so "…is:" or "−0.12 °C" never get their punctuation flipped.
 */
export function RichText({ text, className }: { text: string | null | undefined; className?: string }) {
  return <span dir="auto" className={className}>{renderRichText(text)}</span>;
}
