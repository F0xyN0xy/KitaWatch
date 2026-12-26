/**
 * Convert provider-supplied HTML fragments and encoded formatting markup to
 * readable plain text. This deliberately never inserts untrusted input into
 * the DOM, so descriptions remain text and cannot execute provider markup.
 */
function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, token: string) => {
    const key = token.toLowerCase();
    if (key === 'amp') return '&';
    if (key === 'lt') return '<';
    if (key === 'gt') return '>';
    if (key === 'quot') return '"';
    if (key === 'apos') return "'";
    if (key === 'nbsp') return ' ';
    const codePoint = key.startsWith('#x')
      ? Number.parseInt(key.slice(2), 16)
      : Number.parseInt(key.slice(1), 10);
    if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff ||
        (codePoint >= 0xd800 && codePoint <= 0xdfff)) return entity;
    return String.fromCodePoint(codePoint);
  });
}

/** Strip markup while preserving explicit line breaks and paragraph boundaries. */
export function stripHtmlText(input: string): string {
  let text = input;
  let before: string;
  let pass = 0;
  do {
    before = text;
    text = text
      .replace(/<br\s*\/?\s*>/gi, '\n')
      .replace(/<\/(?:p|div|li|section|article|h[1-6]|blockquote|pre)\s*>/gi, '\n')
      .replace(/<\/?[a-z][a-z\d:-]*(?:\s+[^<>]*)?\s*\/?>/gi, '');
    text = decodeHtmlEntities(text);
    pass += 1;
  } while (text !== before && pass < 32);

  let normalized = text;
  while (true) {
    const before = normalized;
    normalized = normalized
      .replace(/<\/?[a-z][a-z\d:-]*(?:\s+[^<>]*)?\s*\/?>/gi, '')
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t\f\v]+/g, ' ')
      .replace(/ *\n */g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (normalized === before) break;
  }
  return normalized;
}
