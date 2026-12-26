/**
 * Convert provider-supplied HTML fragments and encoded formatting markup to
 * readable plain text. This deliberately never inserts untrusted input into
 * the DOM, so descriptions remain text and cannot execute provider markup.
 */
function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[\\da-f]+|#\\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, token: string) => {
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

const BLOCK_END_TAGS = new Set([
  'p', 'div', 'li', 'section', 'article', 'h1', 'h2', 'h3',
  'h4', 'h5', 'h6', 'blockquote', 'pre',
]);

interface ParsedTag {
  end: number;
  name: string;
  closing: boolean;
}

/**
 * Read one syntactically complete tag without using a multi-character
 * sanitizing replacement. A '<' that does not begin a complete tag remains
 * ordinary text (for example, the comparison "1 < 3").
 */
function parseTagAt(value: string, start: number): ParsedTag | null {
  if (value[start] !== '<') return null;

  let cursor = start + 1;
  let closing = false;
  if (value[cursor] === '/') {
    closing = true;
    cursor += 1;
  }

  const nameStart = cursor;
  if (!/[a-z]/i.test(value[cursor] ?? '')) return null;
  cursor += 1;
  while (/[a-z\\d:-]/i.test(value[cursor] ?? '')) cursor += 1;
  const name = value.slice(nameStart, cursor).toLowerCase();

  if (closing) {
    while (/\\s/.test(value[cursor] ?? '') && cursor < value.length) cursor += 1;
    return value[cursor] === '>' ? { end: cursor + 1, name, closing } : null;
  }

  // An opening tag must have a valid attribute boundary after its name.
  if (value[cursor] !== '>' && value[cursor] !== '/' && !/\\s/.test(value[cursor] ?? '')) {
    return null;
  }

  let quote: "'" | '"' | null = null;
  for (; cursor < value.length; cursor += 1) {
    const char = value[cursor];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
    } else if (char === '<') {
      return null;
    } else if (char === '>') {
      return { end: cursor + 1, name, closing };
    }
  }
  return null;
}

/** Strip markup while preserving explicit line breaks and paragraph boundaries. */
function stripOneMarkupPass(value: string): string {
  let result = '';
  for (let cursor = 0; cursor < value.length;) {
    if (value[cursor] !== '<') {
      result += value[cursor];
      cursor += 1;
      continue;
    }

    const tag = parseTagAt(value, cursor);
    if (!tag) {
      result += '<';
      cursor += 1;
      continue;
    }

    if (tag.name === 'br' || (tag.closing && BLOCK_END_TAGS.has(tag.name))) {
      result += '\\n';
    }
    cursor = tag.end;
  }
  return result;
}

export function stripHtmlText(input: string): string {
  let text = input;
  let before: string;
  let pass = 0;
  do {
    before = text;
    text = decodeHtmlEntities(stripOneMarkupPass(text));
    pass += 1;
  } while (text !== before && pass < 32);

  let normalized = text;
  while (true) {
    const previous = normalized;
    normalized = normalized
      .replace(/\\r\\n?/g, '\\n')
      .replace(/[ \\t\\f\\v]+/g, ' ')
      .replace(/ *\\n */g, '\\n')
      .replace(/\\n{3,}/g, '\\n\\n')
      .trim();
    if (normalized === previous) break;
  }
  return normalized;
}
