// Single left-to-right pass strips HTML comments and <script>/<style>/<noscript>/<svg> blocks
// (closed, self-closing, or unclosed at EOF) so comments inside scripts and scripts inside
// comments never interfere with each other.
const COMMENT_OR_NON_CONTENT_REGEX =
  /<!--(?:>|->|[\s\S]*?(?:--!?>|$))|<(script|style|noscript|svg)(?=[\s/>]|$)[^>]*?(?:\/>|>[\s\S]*?(?:<\/\1\s*>|$)|$)/gi;

const LINE_BREAK_TAG_REGEX = /<br(?=[\s/>]|$)[^>]*>/gi;

const BLOCK_TAG_REGEX =
  /<\/?(?:address|article|aside|blockquote|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|tfoot|thead|title|tr|ul)(?=[\s/>]|$)[^>]*>/gi;

const TABLE_CELL_TAG_REGEX = /<\/?(?:td|th)(?=[\s/>]|$)[^>]*>/gi;

// Strips remaining HTML/XML tags as well as a trailing unclosed "<tag..." fragment at EOF.
const REMAINING_TAG_REGEX = /<(?:\/?[a-zA-Z]|[!?])[^>]*(?:>|$)/g;

// Single-pass HTML entity matcher (hex numeric, decimal numeric, or named).
const HTML_ENTITY_REGEX =
  /&(?:#[xX]([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z][a-zA-Z0-9]+));/g;

const NAMED_ENTITIES = new Map<string, string>([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '],
  ['ensp', ' '],
  ['emsp', ' '],
  ['thinsp', ' '],
  ['shy', ''],
  ['zwj', ''],
  ['zwnj', ''],
  ['ndash', '\u2013'],
  ['mdash', '\u2014'],
  ['hellip', '\u2026'],
  ['lsquo', '\u2018'],
  ['rsquo', '\u2019'],
  ['ldquo', '\u201C'],
  ['rdquo', '\u201D'],
  ['sbquo', '\u201A'],
  ['bdquo', '\u201E'],
  ['laquo', '\u00AB'],
  ['raquo', '\u00BB'],
  ['lsaquo', '\u2039'],
  ['rsaquo', '\u203A'],
  ['bull', '\u2022'],
  ['middot', '\u00B7'],
  ['prime', '\u2032'],
  ['Prime', '\u2033'],
  ['dagger', '\u2020'],
  ['Dagger', '\u2021'],
  ['sect', '\u00A7'],
  ['para', '\u00B6'],
  ['copy', '\u00A9'],
  ['reg', '\u00AE'],
  ['trade', '\u2122'],
  ['euro', '\u20AC'],
  ['pound', '\u00A3'],
  ['yen', '\u00A5'],
  ['cent', '\u00A2'],
  ['curren', '\u00A4'],
  ['deg', '\u00B0'],
  ['plusmn', '\u00B1'],
  ['times', '\u00D7'],
  ['divide', '\u00F7'],
  ['frac12', '\u00BD'],
  ['frac14', '\u00BC'],
  ['frac34', '\u00BE'],
  ['micro', '\u00B5'],
  ['minus', '\u2212'],
  ['ne', '\u2260'],
  ['le', '\u2264'],
  ['ge', '\u2265'],
  ['infin', '\u221E'],
  ['larr', '\u2190'],
  ['rarr', '\u2192'],
  ['uarr', '\u2191'],
  ['darr', '\u2193'],
  ['harr', '\u2194'],
  ['lbrack', '['],
  ['rbrack', ']'],
  ['lsqb', '['],
  ['rsqb', ']'],
  ['lbrace', '{'],
  ['rbrace', '}'],
  ['lpar', '('],
  ['rpar', ')'],
  ['colon', ':'],
  ['semi', ';'],
  ['sol', '/'],
  ['bsol', '\\'],
  ['num', '#'],
  ['percnt', '%'],
  ['commat', '@'],
  ['excl', '!'],
  ['quest', '?'],
  ['equals', '='],
  ['plus', '+'],
  ['ast', '*'],
  ['lowbar', '_'],
  ['verbar', '|'],
  ['tilde', '~'],
  ['hat', '^'],
  ['grave', '`'],
  ['comma', ','],
  ['period', '.'],
  ['newline', '\n'],
  ['tab', '\t'],
]);

function decodeNumericCodePoint(codePoint: number): string {
  if (
    !Number.isSafeInteger(codePoint) ||
    codePoint <= 0x00 ||
    codePoint > 0x10ffff ||
    (codePoint >= 0xd800 && codePoint <= 0xdfff)
  ) {
    return '\uFFFD';
  }
  return String.fromCodePoint(codePoint);
}

function decodeHtmlEntities(input: string): string {
  return input.replace(
    HTML_ENTITY_REGEX,
    (
      match: string,
      hex: string | undefined,
      dec: string | undefined,
      named: string | undefined,
    ): string => {
      if (hex !== undefined) {
        return decodeNumericCodePoint(Number.parseInt(hex, 16));
      }
      if (dec !== undefined) {
        return decodeNumericCodePoint(Number.parseInt(dec, 10));
      }
      if (named !== undefined) {
        const exact = NAMED_ENTITIES.get(named);
        if (exact !== undefined) {
          return exact;
        }
        const lower = NAMED_ENTITIES.get(named.toLowerCase());
        if (lower !== undefined) {
          return lower;
        }
      }
      return match;
    },
  );
}

/**
 * Deterministically extracts readable plain text from HTML without external dependencies.
 * Strips comments and script/style/noscript/svg blocks (including unclosed EOF blocks),
 * preserves block-level line breaks, decodes entities in a single pass, and normalizes whitespace.
 */
export function htmlToText(html: string): string {
  if (html.length === 0) {
    return '';
  }

  let text = html;

  // 1. Remove HTML comments and non-content blocks (<script>, <style>, <noscript>, <svg>),
  // including self-closing forms and unclosed blocks/comments running to EOF.
  text = text.replace(COMMENT_OR_NON_CONTENT_REGEX, '');

  // 3. Insert structural line breaks and table cell spacing before stripping tags.
  text = text.replace(LINE_BREAK_TAG_REGEX, '\n');
  text = text.replace(BLOCK_TAG_REGEX, '\n');
  text = text.replace(TABLE_CELL_TAG_REGEX, ' ');

  // 4. Strip remaining tags and any trailing unclosed "<tag..." fragment at EOF.
  text = text.replace(REMAINING_TAG_REGEX, '');

  // 5. Decode HTML entities in a single pass (no double-unescaping).
  text = decodeHtmlEntities(text);

  // 6. Normalize line endings and whitespace.
  text = text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v\u00A0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return text;
}
