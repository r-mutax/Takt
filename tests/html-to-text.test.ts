import { describe, expect, it } from 'vitest';
import { htmlToText } from '../src/tools/html-to-text.js';

describe('htmlToText', () => {
  it('returns empty string for empty or markup-only input', () => {
    expect(htmlToText('')).toBe('');
    expect(htmlToText('<div>   </div><!-- comment -->')).toBe('');
  });

  it('extracts readable text with block newlines and table cell spacing', () => {
    const html = [
      '<!DOCTYPE html>',
      '<html><head><title>Takt Docs</title></head>',
      '<body>',
      '  <h1>Overview</h1>',
      '  <p>First line<br>Second line</p>',
      '  <ul><li>Alpha</li><li>Beta</li></ul>',
      '  <table><tr><th>Key</th><th>Val</th></tr><tr><td>A</td><td>1</td></tr></table>',
      '</body></html>',
    ].join('\n');

    expect(htmlToText(html)).toBe(
      [
        'Takt Docs',
        '',
        'Overview',
        '',
        'First line',
        'Second line',
        '',
        'Alpha',
        '',
        'Beta',
        '',
        'Key Val',
        '',
        'A 1',
      ].join('\n'),
    );
  });

  it('strips comments and script/style/noscript/svg blocks including self-closing and unclosed EOF forms', () => {
    expect(
      htmlToText(
        '<!-- hidden --><p>Keep</p><script type="module">alert(1)</script><STYLE>body{}</STYLE><noscript>NoJS</noscript><svg viewBox="0 0 10 10"><text>Icon</text></svg><p>End</p>',
      ),
    ).toBe('Keep\n\nEnd');

    // Self-closing <svg /> must not swallow following content
    expect(htmlToText('<svg class="icon" /><p>After icon</p>')).toBe(
      'After icon',
    );

    // Unclosed <script>, <style>, <noscript>, <svg>, and <!-- at EOF (e.g. 512 KiB truncation)
    expect(htmlToText('<p>Before</p><script>const x = 1; // cut')).toBe(
      'Before',
    );
    expect(htmlToText('<p>Before</p><style>.a { color: red')).toBe('Before');
    expect(htmlToText('<p>Before</p><noscript>fallback cut')).toBe('Before');
    expect(htmlToText('<p>Before</p><svg><path d="M0 0')).toBe('Before');
    expect(htmlToText('<p>Before</p><!-- unclosed comment at EOF')).toBe(
      'Before',
    );
    expect(htmlToText('<p>Before</p><script src="app.js" async')).toBe(
      'Before',
    );
  });

  it('handles comments inside scripts and scripts inside comments without eating page content', () => {
    expect(
      htmlToText('<script>const s = "<!--";</script><p>Visible</p>'),
    ).toBe('Visible');
    expect(htmlToText('<!-- <script> --><p>Visible</p>')).toBe('Visible');
    // Tag names that merely start with "script" must not be stripped as <script>
    expect(htmlToText('<scripting>Keep text</scripting>')).toBe('Keep text');
  });

  it('strips trailing unclosed tags at EOF while preserving normal "<" comparisons', () => {
    expect(htmlToText('<p>Hello world</p><div class="truncated-footer')).toBe(
      'Hello world',
    );
    expect(htmlToText('<p>Hello world</p></span')).toBe('Hello world');
    expect(htmlToText('<p>Check 1 < 5 and 9 > 2</p>')).toBe(
      'Check 1 < 5 and 9 > 2',
    );
  });

  it('decodes named, decimal, and hex entities in a single pass without double-unescaping', () => {
    expect(
      htmlToText(
        '<p>&lt;div&gt; &amp; &quot;quoted&quot; &apos;single&apos; &mdash; &copy; &lbrack;ok&rbrack;</p>',
      ),
    ).toBe('<div> & "quoted" \'single\' \u2014 \u00A9 [ok]');

    expect(htmlToText('<p>&#91;END&#93; &#x5B;HEX&#X5d; &#x1F600;</p>')).toBe(
      '[END] [HEX] 😀',
    );

    // Single-pass guarantee: must NOT double-unescape
    expect(htmlToText('<p>&amp;lt;script&amp;gt; &amp;#91; &amp;amp;</p>')).toBe(
      '&lt;script&gt; &#91; &amp;',
    );

    // Case-distinct named entities & unknown / prototype-key entities
    expect(
      htmlToText(
        '<p>&prime; &Prime; &unknownentity; &toString; &constructor; &__proto__;</p>',
      ),
    ).toBe(
      '\u2032 \u2033 &unknownentity; &toString; &constructor; &__proto__;',
    );
  });

  it('bounds-checks numeric entities against NUL, UTF-16 surrogates, and > 0x10FFFF', () => {
    expect(
      htmlToText(
        '<p>&#0; &#x0; &#55296; &#xD800; &#xDFFF; &#1114112; &#x110000; &#99999999999999999999;</p>',
      ),
    ).toBe('\uFFFD \uFFFD \uFFFD \uFFFD \uFFFD \uFFFD \uFFFD \uFFFD');

    // Valid code points right outside surrogate & max boundaries decode cleanly
    expect(htmlToText('<p>&#xD7FF; &#xE000; &#x10FFFF;</p>')).toBe(
      `${String.fromCodePoint(0xd7ff)} ${String.fromCodePoint(0xe000)} ${String.fromCodePoint(0x10ffff)}`,
    );
  });

  it('normalizes CRLF, tabs, NBSP, and excessive blank lines', () => {
    const html =
      '  <p>Hello&nbsp;&nbsp;\t  world</p>\r\n\r\n\r\n<p>  Second   line  </p>  ';
    expect(htmlToText(html)).toBe('Hello world\n\nSecond line');
  });
});
