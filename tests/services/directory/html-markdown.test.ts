/**
 * @fileoverview Tests for the HTML to Markdown converter: what is kept, what is
 * dropped, broken markup, and cost that grows with the input's length only.
 * @module tests/services/directory/html-markdown.test
 */

import { describe, expect, it } from 'vitest';
import { readTable } from '@/services/directory/export-tables.js';
import { decodeEntities } from '@/services/directory/html-entities.js';
import { htmlToMarkdown, mergeDescriptions } from '@/services/directory/html-markdown.js';
import { type FixtureTable, fixtureMembers, memberReader } from '../../fixtures/export-fixture.js';

const HTML_LIMIT = 256 * 1024;

describe('htmlToMarkdown keeps', () => {
  it.each([
    ['headings', '<h2>Overview</h2><h3>Fees</h3>', '## Overview\n\n### Fees'],
    ['paragraphs', '<p>One</p>\n<p>Two</p>', 'One\n\nTwo'],
    ['text after a heading', '<h2>Overview</h2>\nPinegrove sits', '## Overview\n\nPinegrove sits'],
    [
      'bold and italic',
      '<strong>No</strong> <em>pets</em> <b><i>ever</i></b>',
      '**No** *pets* ***ever***',
    ],
    ['spaces outside the emphasis', '<b>Note: </b>bring water', '**Note:** bring water'],
    ['a line break', 'First<br/>second', 'First  \nsecond'],
    ['two line breaks as a paragraph', 'First<br><br>second', 'First\n\nsecond'],
    [
      'line breaks of a field without markup',
      'By Plane\nFly in.\r\n\r\nBy Car',
      'By Plane  \nFly in.\n\nBy Car',
    ],
    ['a bulleted list', '<ul>\n<li>Water</li>\n<li>Toilets</li>\n</ul>', '- Water\n- Toilets'],
    ['a numbered list', '<ol><li>Park</li><li>Pay</li></ol>', '1. Park\n2. Pay'],
    [
      'a list in a list',
      '<ol><li>Park<ul><li>back in</li></ul></li><li>Pay</li></ol>',
      '1. Park\n   - back in\n2. Pay',
    ],
    [
      'paragraphs in an item',
      '<ul><li><p>One</p><p>Two</p></li><li>Three</li></ul>',
      '- One\n\n  Two\n- Three',
    ],
    ['a quote', '<blockquote>Quiet hours</blockquote>After', '> Quiet hours\n\nAfter'],
  ])('%s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it('a table with a header row', () => {
    const html =
      '<table><tbody><tr><th>Site</th><th>Fee</th></tr><tr><td>A</td><td>$10</td></tr></tbody></table>';
    expect(htmlToMarkdown(html)).toBe('| Site | Fee |\n| --- | --- |\n| A | $10 |');
  });

  it('a table without one, padding short rows', () => {
    const html = '<table><tr><td>A</td><td>$10</td></tr><tr><td>B</td></tr></table>';
    expect(htmlToMarkdown(html)).toBe('|  |  |\n| --- | --- |\n| A | $10 |\n| B |  |');
  });

  it('a pipe inside a table cell', () => {
    const html = '<table><tr><td>May | June</td><td>open</td></tr></table>';
    expect(htmlToMarkdown(html)).toContain('| May \\| June | open |');
  });

  it.each([
    ['a list', '<ul><li>tents</li></ul>', '- tents'],
    ['two paragraphs', '<p>tents</p><p>vans</p>', 'vans'],
    ['a heading', '<h3>tents</h3>', '### tents'],
    ['another table', '<table><tr><td>tents</td><td>vans</td></tr></table>', 'vans'],
  ])('a table holding %s as paragraphs', (_what, inner, kept) => {
    const markdown = htmlToMarkdown(`<table><tr><td>Loop A</td><td>${inner}</td></tr></table>`);
    expect(markdown).not.toContain('---');
    expect(markdown?.split('\n\n')[0]).toBe('Loop A');
    expect(markdown).toContain(kept.replace('- ', ''));
  });
});

describe('links', () => {
  it.each([
    [
      'double quotes',
      '<a href="https://www.nps.gov/grsm" rel="nofollow">Park</a>',
      '[Park](https://www.nps.gov/grsm)',
    ],
    ['single quotes', "<a href='http://www.nps.gov'>Park</a>", '[Park](http://www.nps.gov)'],
    ['no quotes', '<A HREF=https://www.nps.gov/grsm>Park</A>', '[Park](https://www.nps.gov/grsm)'],
    [
      'an encoded ampersand',
      '<a href="https://x.example/?a=1&amp;b=2">Park</a>',
      '[Park](https://x.example/?a=1&b=2)',
    ],
    [
      'a bracket in the target',
      '<a href="https://x.example/a_(b)">Park</a>',
      '[Park](<https://x.example/a_(b)>)',
    ],
    [
      'a > in another attribute',
      '<a title="5 > 4" href="https://x.example">Park</a>',
      '[Park](https://x.example)',
    ],
    [
      'bold text',
      '<a href="https://x.example"><b>Park</b> map</a>',
      '[**Park** map](https://x.example)',
    ],
    [
      'a space before the closing tag',
      '<a href="https://x.example">Park </a>map',
      '[Park](https://x.example) map',
    ],
  ])('survive with %s', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it.each([
    ['a script', '<a href="javascript:alert(1)">Park</a>'],
    ['an encoded script', '<a href="java&#115;cript:alert(1)">Park</a>'],
    ['a data URL', '<a href="data:text/html,x">Park</a>'],
    ['a mail address', '<a href="mailto:office@example.org">Park</a>'],
    ['a relative path', '<a href="/Internet/FSE_MEDIA">Park</a>'],
    ['a space in the target', '<a href="https://x.example/a b">Park</a>'],
    ['no host', '<a href="http://">Park</a>'],
    ['no target', '<a name="top">Park</a>'],
  ])('lose the target and keep the text for %s', (_what, html) => {
    expect(htmlToMarkdown(html)).toBe('Park');
  });

  it('vanish when they wrap only an image', () => {
    expect(htmlToMarkdown('<a href="https://x.example"><img src="a.png"></a>Text')).toBe('Text');
  });

  it('do not split a table cell with a pipe in the target', () => {
    const html =
      '<table><tr><td>Map</td><td><a href="https://x.example/?q=1|2">open</a></td></tr></table>';
    expect(htmlToMarkdown(html)?.split('\n').at(-1)).not.toMatch(/[^\\]\|2/);
  });
});

describe('htmlToMarkdown drops', () => {
  it.each([
    ['styles', '<style>p { color: red }</style>Text'],
    ['scripts', '<script type="x">alert("<p>")</script>Text'],
    ['images', '<img src="a.png" alt="A lake">Text'],
    ['frames', '<iframe src="https://x.example"></iframe>Text'],
    ['comments', '<!-- <b>draft</b> -->Text'],
    ['a doctype', '<!DOCTYPE html>Text'],
    ['fonts and spans', '<font color=red><span style="x">Text</span></font>'],
    ['word processor tags', '<o:p></o:p><st1:place w:st="on">Text</st1:place>'],
    ['soft hyphens and controls', `Te${String.fromCodePoint(0xad)}x${String.fromCodePoint(7)}t`],
    ['stray closing tags', '</script></p></ul></b></table>Text'],
  ])('%s', (_what, html) => {
    expect(htmlToMarkdown(html)).toBe('Text');
  });

  it.each([
    undefined,
    '',
    '  ',
    'N/A',
    '<p></p>',
    '<p>&nbsp;</p>',
    '.',
    '<hr>',
    '<img src="a.png">',
  ])('%j altogether', (html) => {
    expect(htmlToMarkdown(html)).toBeNull();
  });
});

describe('broken markup', () => {
  it.each([
    ['a number after <', 'Vehicles <50 ft', 'Vehicles <50 ft'],
    ['a comparison', '<p>1 < 2 and 3 > 2</p>', '1 < 2 and 3 > 2'],
    ['an unknown tag name', '<pthe>lake', '\\<pthe>lake'],
    ['a tag cut off by the end', 'lake <b', 'lake \\<b'],
    ['a lone < at the end', 'lake <', 'lake <'],
    ['items never closed', '<ul><li>Water<li>Toilets</ul>After', '- Water\n- Toilets\n\nAfter'],
    ['items outside a list', '<li>Water</li><li>Toilets</li>', '- Water\n- Toilets'],
    ['a list never closed', '<ul><li>Water', '- Water'],
    ['bold never closed', '<b>Bring water<p>Always', '**Bring water**\n\n**Always**'],
    ['a table never closed', '<table><tr><td>A<td>B', '|  |  |\n| --- | --- |\n| A | B |'],
    ['a style never closed', '<style>Text', 'Text'],
    ['a comment never closed', '<p>Lake</p><!-- draft', 'Lake\n\ndraft'],
    [
      'a quote never closed in a tag',
      '<a href="https://x.example>map</a> of <b>it</b>',
      'map of **it**',
    ],
    ['a slash after the name', '<a/href="https://x.example">map</a>', 'map'],
  ])('with %s still reads', (_what, html, markdown) => {
    expect(htmlToMarkdown(html)).toBe(markdown);
  });

  it('keeps quotes to 32 levels and still ends them', () => {
    const html = `${'<blockquote>'.repeat(40)}deep${'</blockquote>'.repeat(40)}<p>after</p>`;
    expect(htmlToMarkdown(html)).toBe(`${'> '.repeat(32)}deep\n\nafter`);
  });

  it('keeps the text of lists nested too deep and still ends them', () => {
    const html = `${'<ul><li>'.repeat(40)}deep${'</li></ul>'.repeat(40)}<p>after</p>`;
    expect(htmlToMarkdown(html)).toMatch(/^(?:- ){2,32}deep\n\nafter$/);
  });
});

describe('text', () => {
  it('renders as written, never as Markdown', () => {
    expect(htmlToMarkdown('**Sites** _1_ [map](http://x.example) `a`')).toBe(
      '\\*\\*Sites\\*\\* \\_1\\_ \\[map\\](http://x.example) \\`a\\`',
    );
    expect(htmlToMarkdown('<p># 5 sites</p><p>1. Pay</p><p>- Leave</p>')).toBe(
      '\\# 5 sites\n\n1\\. Pay\n\n\\- Leave',
    );
  });

  it('decodes entities once, so encoded markup stays text', () => {
    expect(htmlToMarkdown('<p>Sites&nbsp;A &amp; B &lt;b&gt;x&lt;/b&gt;</p>')).toBe(
      'Sites A & B \\<b>x\\</b>',
    );
    expect(htmlToMarkdown('<p>&amp;lt;b&amp;gt;</p>')).toBe('\\&lt;b\\&gt;');
  });

  it('collapses white space inside block markup', () => {
    expect(htmlToMarkdown('<p>  Two \n\t miles </p>')).toBe('Two miles');
  });
});

describe('a field over 256 KB', () => {
  const markup = '<h2>Fees</h2><ul><li><b>Bold</b> <a href="https://x.example">map</a></li></ul>';
  const filler = 'lake '.repeat(Math.ceil(HTML_LIMIT / 5));

  it('is reduced to plain paragraphs with nothing cut', () => {
    const text = htmlToMarkdown(`${markup}<p>${filler}end</p>`);
    expect(text?.startsWith('Fees\n\nBold map\n\nlake lake')).toBe(true);
    expect(text?.endsWith('lake end')).toBe(true);
    expect(text?.match(/lake/g)).toHaveLength(Math.ceil(HTML_LIMIT / 5));
  });

  it('keeps its markup one character below the limit', () => {
    const html = markup.padEnd(HTML_LIMIT, 'x');
    expect(htmlToMarkdown(html)?.startsWith('## Fees\n\n- **Bold** [map](https://x.example)')).toBe(
      true,
    );
  });
});

describe('size', () => {
  const target = `https://a.example/${'a'.repeat(5_000)}`;

  it.each([
    ['a table with one wide row', `<table><tr>${'<td>x'.repeat(8000)}${'<tr><td>x'.repeat(4000)}`],
    [
      'many tables with one wide row',
      `<table><tr>${'<td>x'.repeat(200)}${'<tr><td>x'.repeat(100)}</table>`.repeat(100),
    ],
    ['a table of rows without a cell tag', `<table>${'<tr>x'.repeat(50_000)}`],
    ['paragraphs in one link', `<a href="${target}">${'<p>x'.repeat(5_000)}`],
    ['line breaks in one link', `<a href="${target}">${'<br>x'.repeat(5_000)}`],
    ['a table in one link', `<table><a href="${target}">${'<tr><td>x<td>x'.repeat(2_000)}`],
    ['lines in nested quotes', `${'<blockquote>'.repeat(32)}${'x\n'.repeat(50_000)}`],
    ['paragraphs in nested lists', `${'<ol><li>'.repeat(16)}${'<p>x'.repeat(50_000)}`],
    ['bold lines', `<b><i>${'x\n'.repeat(50_000)}`],
    ['escaped characters', `x${'*\n'.repeat(50_000)}`],
  ])('of the Markdown stays in proportion to %s', (_what, html) => {
    const markdown = htmlToMarkdown(html) ?? '';
    expect(markdown.length).toBeLessThan(8 * html.length);
    const words = (text: string) => text.match(/\bx\b/g)?.length;
    expect(words(markdown)).toBe(words(html));
  });

  it('turns a table into lines when padding its rows would be most of it', () => {
    const row = '<tr><td>North</td></tr>';
    const wide = `<tr>${'<td>Loop</td>'.repeat(60)}</tr>`;
    const html = `<h2>Sites</h2><table>${wide}${row.repeat(60)}</table><p>Open <b>daily</b>.</p>`;
    expect(htmlToMarkdown(html)).toBe(
      [
        '## Sites',
        ...Array.from({ length: 60 }, () => 'Loop'),
        ...Array.from({ length: 60 }, () => 'North'),
        'Open **daily**.',
      ].join('\n\n'),
    );
  });

  it('ends lists that would indent most of the text, and starts the next one afresh', () => {
    const lines = Array.from({ length: 400 }, () => 'x');
    const open = '<ul><li>'.repeat(16);
    const html = `${open}${lines.join('<br>')}<p>y</p>${'</li></ul>'.repeat(16)}<ul><li>Water</li></ul>`;
    expect(htmlToMarkdown(html)).toBe(`${lines.join('  \n')}\n\ny\n\n- Water`);
  });

  it('links each of a few paragraphs in one link', () => {
    expect(
      htmlToMarkdown('<a href="https://x.example/map"><p>North loop</p><p>South loop</p></a>'),
    ).toBe('[North loop](https://x.example/map)\n\n[South loop](https://x.example/map)');
  });
});

describe('cost', () => {
  /** CPU this process spent, in microseconds, so a busy machine doesn't count. */
  function cpuMicros(run: () => void): number {
    const start = process.cpuUsage();
    run();
    const { user, system } = process.cpuUsage(start);
    return user + system;
  }

  /**
   * How much dearer one long field is than the same text as 30 short ones:
   * about 1 for a linear scan, up to 30 for a quadratic one.
   */
  function growth(unit: string): number {
    const short = unit.repeat(Math.ceil(6_000 / unit.length));
    const long = short.repeat(30);
    const convertShort = () => {
      for (let field = 0; field < 30; field++) htmlToMarkdown(`a${short}`);
    };
    convertShort(); // compiles the scanner before anything is measured
    const many = cpuMicros(convertShort);
    return cpuMicros(() => htmlToMarkdown(`a${long}`)) / many;
  }

  it.each([
    ['<'],
    ['<a '],
    ['<a href="'],
    ['<p "'],
    ['<!--'],
    ['<style>'],
    ['<b>x '],
    ['<ul><li>x'],
    ['<td>x'],
    ['&lt; '],
    ['< '], // on Node only, quadratic when the scanner tests the end of the text it is still adding to
  ])('grows with the length of a field that repeats %j', (unit) => {
    expect(growth(unit)).toBeLessThan(8);
  });
});

describe('published fields', () => {
  /** Column positions in `EXPORT_TABLES` that hold HTML. */
  const HTML_COLUMNS = {
    Facilities: [12, 13, 14],
    RecAreas: [9, 10, 11],
    PermitEntrances: [8],
    PermitEntranceAttributes: [2],
    TourAttributes: [2],
  } as const satisfies Partial<Record<FixtureTable, readonly number[]>>;

  const words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];

  it('lose no word and gain none', async () => {
    let fields = 0;
    for (const [table, columns] of Object.entries(HTML_COLUMNS)) {
      await readTable(memberReader(fixtureMembers()), table as keyof typeof HTML_COLUMNS, (row) => {
        for (const column of columns) {
          const html = row[column] as string;
          const markdown = htmlToMarkdown(html);
          if (markdown === null) continue;
          fields++;
          const published = words(decodeEntities(html.replace(/<\/?[a-z][^>]*>/gi, ' ')));
          const kept = words(markdown.replace(/\]\(<?https?:[^\s>)]*>?\)/g, '] '));
          expect(kept.join(' ')).toBe(published.join(' '));
        }
      });
    }
    expect(fields).toBeGreaterThan(150);
  });
});

describe('placeholders', () => {
  it.each(['N/A', 'n/a', 'NA', 'na', 'n?a', 'na/', '-na', '<p>N/A</p>'])(
    'reads %j as nothing published',
    (html) => {
      expect(htmlToMarkdown(html)).toBeNull();
    },
  );

  it.each(['NA entrance', 'Not applicable', 'Nae', 'N'])('keeps %j', (html) => {
    expect(htmlToMarkdown(html)).toBe(html);
  });
});

describe('mergeDescriptions', () => {
  it('takes the long text when it repeats the short one', () => {
    expect(mergeDescriptions('A cave tour.', 'Welcome.  A CAVE\ntour. Bring a light.')).toBe(
      'Welcome.  A CAVE\ntour. Bring a light.',
    );
  });

  it('sees the repeat when the short copy lost the space between two paragraphs', () => {
    expect(
      mergeDescriptions('Cables are up.Bring gloves.', 'Cables are up.\n\nBring gloves.'),
    ).toBe('Cables are up.\n\nBring gloves.');
  });

  it('joins them otherwise, short first', () => {
    expect(mergeDescriptions('A cave tour.', 'Bring a light.')).toBe(
      'A cave tour.\n\nBring a light.',
    );
  });

  it('takes the one there is', () => {
    expect(mergeDescriptions('Short.', null)).toBe('Short.');
    expect(mergeDescriptions(null, 'Long.')).toBe('Long.');
    expect(mergeDescriptions(null, null)).toBeNull();
  });
});
