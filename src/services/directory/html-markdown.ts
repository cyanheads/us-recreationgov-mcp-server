/**
 * @fileoverview Converts RIDB's HTML descriptions to Markdown with one
 * left-to-right scan: no DOM, no backtracking, cost linear in the input. The
 * markup is hand-made and often broken (`<50`, `<pthe>`, unclosed lists), so a
 * `<` that doesn't open a known tag is text and every open element closes at the
 * end of the field.
 *
 * Text is escaped, so it renders as written, and only `http(s)` links survive.
 * The Markdown is at most a few times as long as the HTML, whatever the markup.
 * @module services/directory/html-markdown
 */

import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { decodeEntities } from './html-entities.js';
import { cleanText } from './parse-values.js';

/** A field longer than this keeps its text and paragraphs and loses all other markup. */
const MARKDOWN_LIMIT_CHARACTERS = 256 * 1024;
/** Lists and quotes nested deeper than this continue at this depth. */
const MAX_DEPTH = 32;
/**
 * Markdown repeats what HTML states once: a wide row's cells pad every shorter
 * row, a link around several paragraphs is written on each, and each line starts
 * with the markers of its lists and quotes. Together these may take this many
 * times the field's own length; past that the text goes on without them. No
 * published field comes to 1, so only markup made to grow loses any.
 */
const MAX_REPEATED_SHARE = 2;
/** A table cell without text, as `|`, a space, and the space before the next `|`. */
const EMPTY_CELL_CHARACTERS = 3;

type TagRole =
  | 'block'
  | 'bold'
  | 'break'
  | 'cell'
  | 'heading'
  | 'hidden'
  | 'ignored'
  | 'italic'
  | 'item'
  | 'link'
  | 'list'
  | 'quote'
  | 'row'
  | 'table';

/** What each known tag does. `ignored` drops the tag and keeps its content; `hidden` drops both. */
const TAG_ROLES: ReadonlyMap<string, TagRole> = new Map(
  (
    [
      [
        'block',
        'address article aside body caption center dd details div dl dt fieldset figcaption figure footer form header hr html main nav p pre section summary',
      ],
      ['bold', 'b strong'],
      ['break', 'br'],
      ['cell', 'td th'],
      ['heading', 'h1 h2 h3 h4 h5 h6'],
      ['hidden', 'script style'],
      [
        'ignored',
        'abbr acronym area audio big button cite code col colgroup data del drupal-entity embed font iframe img input ins invalidtag kbd label link map mark meta nobr noscript object param picture q s samp small source span strike sub sup svg tbody tfoot thead time title tt u var video wbr',
      ],
      ['italic', 'em i'],
      ['item', 'li'],
      ['link', 'a'],
      ['list', 'dir menu ol ul'],
      ['quote', 'blockquote'],
      ['row', 'tr'],
      ['table', 'table'],
    ] as const
  ).flatMap(([role, names]) => names.split(' ').map((name) => [name, role] as const)),
);

/** Word-processor tags such as `o:p` and `st1:place`. */
const OFFICE_TAG = /^(?:m|o|st1|v|w):[a-z]+$/;
const TAG_NAME = /\/?([a-z][a-z0-9:-]*)(?=[\s/>])/iy;
const BLOCK_MARKUP = /<(?:br|div|h[1-6]|li|ol|p|table|ul)[\s/>]/i;
const HREF = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const HAS_WORD = /[\p{L}\p{N}]/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
/** Characters a bare link destination can hold without `<…>` around it. */
const BARE_DESTINATION = /^[\w\-.~:/?#@!$&'*+,;=%]+$/;
/** C0 controls other than whitespace, soft hyphens, and byte order marks. */
const INVISIBLE = new RegExp(
  `[${String.fromCharCode(0)}-${String.fromCharCode(8)}${String.fromCharCode(14)}-${String.fromCharCode(31)}\\u{ad}\\u{feff}]`,
  'gu',
);

const BOLD = 1;
const ITALIC = 2;

/** A stretch of inline text with one style and link, or a line break. */
interface Run {
  style: number;
  /** `null` marks a line break. */
  text: string | null;
  /** The link's destination as Markdown writes it. */
  url: string | undefined;
}

interface Block {
  /** 1 to 6 for a heading, 0 for a paragraph. */
  heading: number;
  runs: Run[];
}

type Container =
  | { kind: 'quote' }
  | { kind: 'list'; next: number | undefined }
  | { kind: 'item'; marker: string; used: boolean };

interface Cell {
  blocks: Block[];
  isHeader: boolean;
}

interface Table {
  /** Set by a list, heading, quote, or table inside a cell, which a Markdown table can't hold. */
  complex: boolean;
  /** Tables open inside this one, whose rows and cells only separate blocks. */
  inner: number;
  rows: Cell[][];
}

/**
 * Converts one HTML field.
 *
 * @returns Markdown, or null when the field is blank, a placeholder, or has no
 *   letter or digit.
 */
export function htmlToMarkdown(html: string | undefined): string | null {
  const source = cleanText(html);
  if (source === null) return null;
  // Checked again without the tags: `<p>N/A</p>` is a placeholder too.
  const markdown = cleanText(new Converter(source).convert());
  return markdown !== null && HAS_WORD.test(markdown) ? markdown : null;
}

/** Finds one character from a position that only moves forward, scanning each stretch once. */
class ForwardFinder {
  #at = -1;
  readonly #character: string;
  readonly #text: string;

  constructor(text: string, character: string) {
    this.#text = text;
    this.#character = character;
  }

  /** Index of the next occurrence at or after `from`; Infinity when there is none. */
  next(from: number): number {
    if (this.#at < from) {
      const found = this.#text.indexOf(this.#character, from);
      this.#at = found === -1 ? Infinity : found;
    }
    return this.#at;
  }
}

class Converter {
  readonly #source: string;
  readonly #plain: boolean;
  /** Without block markup, the publisher's own line breaks are the only structure. */
  readonly #keepLineBreaks: boolean;
  readonly #greater: ForwardFinder;
  readonly #less: ForwardFinder;
  readonly #doubleQuote: ForwardFinder;
  readonly #singleQuote: ForwardFinder;
  /** Names of hidden elements known to have no closing tag further on. */
  readonly #unclosed = new Set<string>();

  readonly #output: string[] = [];
  /** Characters repeated structure may still take; see {@link MAX_REPEATED_SHARE}. */
  #repeatable: number;
  readonly #containers: Container[] = [];
  /** Lists and quotes opened past {@link MAX_DEPTH}, so their closing tags pop nothing. */
  #overflow = 0;
  /** The outermost list the last block belonged to; items of one list aren't separated by a blank line. */
  #lastList: Container | undefined;

  #runs: Run[] = [];
  /**
   * Whether the last run ends in a space. Reading it off the run would make V8
   * flatten the text it has just appended to, once per piece.
   */
  #endsInSpace = false;
  #heading = 0;
  #bold = 0;
  #italic = 0;
  #url: string | undefined;
  #table: Table | undefined;

  constructor(source: string) {
    this.#source = source;
    this.#plain = source.length > MARKDOWN_LIMIT_CHARACTERS;
    this.#repeatable = source.length * MAX_REPEATED_SHARE;
    this.#keepLineBreaks = !BLOCK_MARKUP.test(source);
    this.#greater = new ForwardFinder(source, '>');
    this.#less = new ForwardFinder(source, '<');
    this.#doubleQuote = new ForwardFinder(source, '"');
    this.#singleQuote = new ForwardFinder(source, "'");
  }

  convert(): string {
    const source = this.#source;
    let index = 0;
    while (index < source.length) {
      const open = this.#less.next(index);
      if (open > index) this.#text(source.slice(index, open));
      if (open === Infinity) break;
      const end = this.#markup(open);
      if (end === undefined) {
        this.#text('<');
        index = open + 1;
      } else {
        index = end;
      }
    }
    this.#flush();
    this.#closeTable();
    return this.#output.join('');
  }

  /** Sets characters aside for repeated structure; false when that many aren't left. */
  #mayRepeat(characters: number): boolean {
    if (characters > this.#repeatable) return false;
    this.#repeatable -= characters;
    return true;
  }

  /** Handles the markup at `open`; returns where it ends, or undefined when the `<` is text. */
  #markup(open: number): number | undefined {
    const source = this.#source;
    const following = source[open + 1];
    if (following === '!' || following === '?') return this.#declaration(open);
    TAG_NAME.lastIndex = open + 1;
    const match = TAG_NAME.exec(source);
    if (!match) return;
    const name = (match[1] as string).toLowerCase();
    const role = TAG_ROLES.get(name) ?? (OFFICE_TAG.test(name) ? 'ignored' : undefined);
    if (role === undefined) return;
    const end = this.#tagEnd(TAG_NAME.lastIndex);
    if (end === undefined) return;
    const isClosing = following === '/';
    if (role === 'hidden') return isClosing ? end : this.#skipHidden(name, end);
    if (role !== 'ignored') this.#tag(name, role, isClosing, source.slice(open, end));
    return end;
  }

  /** Skips a comment, doctype, or processing instruction. */
  #declaration(open: number): number | undefined {
    const source = this.#source;
    if (source.startsWith('<!--', open)) {
      const close = this.#unclosed.has('!--') ? -1 : source.indexOf('-->', open + 4);
      if (close !== -1) return close + 3;
      this.#unclosed.add('!--');
      return open + 4;
    }
    const end = this.#greater.next(open);
    return end === Infinity ? undefined : end + 1;
  }

  /**
   * Where the tag whose name ended at `from` ends. A `>` inside a quoted value
   * doesn't count, unless the quote never closes or runs over another `<`.
   */
  #tagEnd(from: number): number | undefined {
    let index = from;
    for (;;) {
      const greater = this.#greater.next(index);
      const quote = Math.min(this.#doubleQuote.next(index), this.#singleQuote.next(index));
      if (greater < quote) return greater + 1;
      if (quote === Infinity) return;
      const finder = this.#source[quote] === '"' ? this.#doubleQuote : this.#singleQuote;
      const close = finder.next(quote + 1);
      if (close === Infinity || this.#source.slice(quote, close).includes('<')) {
        const end = this.#greater.next(quote);
        return end === Infinity ? undefined : end + 1;
      }
      index = close + 1;
    }
  }

  #skipHidden(name: string, from: number): number {
    if (this.#unclosed.has(name)) return from;
    const closing = new RegExp(`</${name}\\s*>`, 'gi');
    closing.lastIndex = from;
    if (closing.test(this.#source)) return closing.lastIndex;
    this.#unclosed.add(name);
    return from;
  }

  #tag(
    name: string,
    role: Exclude<TagRole, 'hidden' | 'ignored'>,
    isClosing: boolean,
    tag: string,
  ) {
    switch (role) {
      case 'break':
        this.#runs.push({ text: null, style: 0, url: undefined });
        return;
      case 'bold':
        this.#bold = Math.max(0, this.#bold + (isClosing ? -1 : 1));
        return;
      case 'italic':
        this.#italic = Math.max(0, this.#italic + (isClosing ? -1 : 1));
        return;
      case 'link':
        this.#url = isClosing || this.#plain ? undefined : linkDestination(tag);
        return;
      case 'block':
        this.#flush();
        return;
      case 'heading':
        this.#flush();
        this.#heading = isClosing ? 0 : Number(name[1]);
        if (this.#table) this.#table.complex = true;
        return;
      case 'list':
        this.#flush();
        if (isClosing) this.#close('list');
        else this.#open({ kind: 'list', next: name === 'ol' ? 1 : undefined });
        return;
      case 'quote':
        this.#flush();
        if (isClosing) this.#close('quote');
        else this.#open({ kind: 'quote' });
        return;
      case 'item':
        this.#flush();
        this.#endItem();
        if (!isClosing) this.#startItem();
        return;
      case 'table':
        this.#flush();
        if (isClosing) this.#endTable();
        else this.#startTable();
        return;
      case 'row':
        this.#flush();
        if (this.#table?.inner === 0 && !isClosing) this.#table.rows.push([]);
        return;
      case 'cell':
        this.#flush();
        if (this.#table?.inner === 0 && !isClosing) this.#startCell(name === 'th');
        return;
      default:
        role satisfies never;
    }
  }

  // ── Containers ──────────────────────────────────────────────────────

  #open(container: Container): void {
    if (this.#plain) return;
    if (this.#table) {
      this.#table.complex = true;
      return;
    }
    if (this.#containers.length >= MAX_DEPTH) this.#overflow++;
    else this.#containers.push(container);
  }

  #close(kind: 'list' | 'quote'): void {
    if (this.#table) return;
    if (this.#overflow > 0) {
      this.#overflow--;
      return;
    }
    const index = this.#containers.findLastIndex((container) => container.kind === kind);
    if (index !== -1) this.#containers.length = index;
  }

  #startItem(): void {
    if (this.#plain || this.#table) return;
    let list = this.#containers.at(-1);
    if (list?.kind !== 'list') {
      // An item outside any list, or past the depth limit, still reads as an item.
      if (this.#containers.length >= MAX_DEPTH) return;
      list = { kind: 'list', next: undefined };
      this.#containers.push(list);
    }
    const marker = list.next === undefined ? '- ' : `${list.next++}. `;
    this.#containers.push({ kind: 'item', marker, used: false });
  }

  /** Ends the open item of the innermost list, whether or not its closing tag was written. */
  #endItem(): void {
    if (this.#table) return;
    if (this.#containers.at(-1)?.kind === 'item') this.#containers.pop();
  }

  // ── Tables ──────────────────────────────────────────────────────────

  #startTable(): void {
    if (this.#plain) return;
    if (this.#table) {
      this.#table.complex = true;
      this.#table.inner++;
    } else {
      this.#table = { complex: false, inner: 0, rows: [] };
    }
  }

  #startCell(isHeader: boolean): Cell {
    const { rows } = this.#table as Table;
    const cell: Cell = { blocks: [], isHeader };
    if (rows.length === 0) rows.push([]);
    (rows.at(-1) as Cell[]).push(cell);
    return cell;
  }

  #endTable(): void {
    if (this.#table && this.#table.inner > 0) this.#table.inner--;
    else this.#closeTable();
  }

  #closeTable(): void {
    const table = this.#table;
    this.#table = undefined;
    if (!table) return;
    const rows = table.rows.filter((row) => row.some(({ blocks }) => blocks.length > 0));
    const columns = rows.reduce((most, row) => Math.max(most, row.length), 0);
    const missing = rows.reduce((sum, row) => sum + columns - row.length, 0);
    const isGrid =
      !table.complex &&
      columns > 1 &&
      rows.every((row) => row.every(({ blocks }) => blocks.length < 2)) &&
      this.#mayRepeat(missing * EMPTY_CELL_CHARACTERS);
    if (!isGrid) {
      for (const block of rows.flat().flatMap(({ blocks }) => blocks)) this.#block(block);
      return;
    }
    const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
    const text = (row: Cell[]) =>
      Array.from({ length: columns }, (_, column) =>
        renderInline(withoutBreaks(row[column]?.blocks[0]?.runs ?? [])),
      );
    const header = rows[0]?.some(({ isHeader }) => isHeader) ? rows.shift() : undefined;
    this.#emit(
      [
        line(text(header ?? [])),
        line(Array.from({ length: columns }, () => '---')),
        ...rows.map((row) => line(text(row))),
      ].join('\n'),
    );
  }

  // ── Text and blocks ─────────────────────────────────────────────────

  #text(raw: string): void {
    const text = decodeEntities(raw).replace(INVISIBLE, '');
    if (!this.#keepLineBreaks) {
      this.#append(text);
      return;
    }
    text.split(/\r\n?|\n/).forEach((line, index) => {
      if (index > 0) this.#runs.push({ text: null, style: 0, url: undefined });
      this.#append(line);
    });
  }

  #append(raw: string): void {
    let text = raw.replace(/\s+/g, ' ');
    const last = this.#runs.at(-1);
    // One space between runs, and none at the start of a line.
    if (text.startsWith(' ') && (!last || last.text === null || this.#endsInSpace)) {
      text = text.slice(1);
    }
    if (text === '') return;
    this.#endsInSpace = text.endsWith(' ');
    const style = this.#plain ? 0 : (this.#bold > 0 ? BOLD : 0) | (this.#italic > 0 ? ITALIC : 0);
    // Consecutive runs share one destination; a run after a break or in a new block writes it again.
    if (this.#url !== undefined && last?.url !== this.#url && !this.#mayRepeat(this.#url.length)) {
      this.#url = undefined;
    }
    const url = this.#url;
    if (last && last.text !== null && last.style === style && last.url === url) last.text += text;
    else this.#runs.push({ text, style, url });
  }

  /** Ends the current block. Two line breaks in a row separate paragraphs. */
  #flush(): void {
    if (this.#runs.length === 0) return;
    const runs = this.#runs;
    this.#runs = [];
    const heading = this.#plain ? 0 : this.#heading;
    if (heading > 0) {
      this.#route({ heading, runs: withoutBreaks(runs) });
      return;
    }
    let paragraph: Run[] = [];
    let breaks = 0;
    for (const run of runs) {
      if (run.text === null) {
        breaks++;
        continue;
      }
      if (run.text.trim() === '' && breaks > 0) continue;
      if (breaks > 1) {
        this.#route({ heading, runs: paragraph });
        paragraph = [];
      } else if (breaks === 1 && paragraph.length > 0) {
        paragraph.push({ text: null, style: 0, url: undefined });
      }
      breaks = 0;
      paragraph.push(run);
    }
    this.#route({ heading, runs: paragraph });
  }

  /** Sends a finished block to the open table cell, or to the output. */
  #route(block: Block): void {
    if (!block.runs.some(({ text }) => text !== null && text.trim() !== '')) return;
    if (!this.#table) {
      this.#block(block);
      return;
    }
    const cell = this.#table.rows.at(-1)?.at(-1) ?? this.#startCell(false);
    cell.blocks.push(block);
  }

  #block({ heading, runs }: Block): void {
    const text = renderInline(runs, heading > 0 ? BOLD : 0);
    if (text !== '') this.#emit(heading > 0 ? `${'#'.repeat(heading)} ${text}` : text);
  }

  /** Writes a block under the markers and indentation of its lists and quotes. */
  #emit(text: string): void {
    let first = '';
    let rest = '';
    let opensItem = false;
    for (const container of this.#containers) {
      if (container.kind === 'quote') {
        first += '> ';
        rest += '> ';
      } else if (container.kind === 'item') {
        const indent = ' '.repeat(container.marker.length);
        first += container.used ? indent : container.marker;
        rest += indent;
        opensItem = !container.used;
        container.used = true;
      }
    }
    const lines = text.split('\n');
    if (!this.#mayRepeat(first.length + rest.length * (lines.length - 1))) {
      // They end here: a later block would be indented under a marker nobody wrote, and read as code.
      this.#containers.length = 0;
      first = '';
      rest = '';
    }
    const list = this.#containers.find(({ kind }) => kind === 'list');
    if (this.#output.length > 0) {
      this.#output.push(opensItem && list !== undefined && list === this.#lastList ? '\n' : '\n\n');
    }
    this.#lastList = list;
    this.#output.push(first, lines.join(`\n${rest}`));
  }
}

/** The runs on one line, for headings and table cells. */
function withoutBreaks(runs: Run[]): Run[] {
  return runs.map((run) => (run.text === null ? { ...run, text: ' ' } : run));
}

/** The link's destination as Markdown writes it, when it is an absolute `http(s)` URL. */
function linkDestination(tag: string): string | undefined {
  const match = HREF.exec(tag);
  const href = decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '').trim();
  if (!/^https?:\/\//i.test(href) || /\s/.test(href) || !URL.canParse(href)) return;
  // A bare `|` would end the cell of a table, even inside `<…>`.
  return BARE_DESTINATION.test(href) ? href : `<${href.replace(/[\\<>|]/g, '\\$&')}>`;
}

/** Collects inline Markdown piece by piece, remembering only the last character written. */
class InlineWriter {
  #last = '';
  readonly #pieces: string[] = [];

  /** Undefined at the start of a line. */
  get last(): string | undefined {
    return this.#last === '' || this.#last === '\n' ? undefined : this.#last;
  }

  write(text: string): void {
    if (text === '') return;
    this.#pieces.push(text);
    this.#last = text.at(-1) as string;
  }

  /** Writes one space unless the line is empty or already ends in one. */
  space(): void {
    if (this.last !== undefined && this.last !== ' ') this.write(' ');
  }

  toString(): string {
    return this.#pieces.join('').trim();
  }
}

/**
 * Renders runs as escaped inline Markdown.
 *
 * @param dropped - Style bits to leave out; a heading is bold already.
 */
function renderInline(runs: Run[], dropped = 0): string {
  const line = new InlineWriter();
  for (let index = 0; index < runs.length; ) {
    const run = runs[index] as Run;
    if (run.text === null) {
      line.write('  \n');
      index++;
    } else if (run.url === undefined) {
      writeStyled(line, run, dropped, runs[index + 1]?.text?.[0]);
      index++;
    } else {
      // Consecutive runs of one link share its brackets.
      const start = index;
      while (runs[index]?.url === run.url) index++;
      writeLink(line, runs.slice(start, index), run.url, dropped);
    }
  }
  return line.toString();
}

/** Writes one run, with its edge spaces outside the emphasis markers. */
function writeStyled(line: InlineWriter, run: Run, dropped: number, next: string | undefined) {
  const raw = run.text as string;
  const text = raw.trim();
  if (raw.startsWith(' ')) line.space();
  if (text === '') return;
  const escaped = escapeMarkdownInline(text);
  const endsInSpace = raw.endsWith(' ');
  const style = run.style & ~dropped;
  const marker = style === (BOLD | ITALIC) ? '***' : style === BOLD ? '**' : style ? '*' : '';
  const isEmphasized =
    marker !== '' && canOpen(line.last, escaped) && canClose(escaped, endsInSpace ? ' ' : next);
  line.write(isEmphasized ? `${marker}${escaped}${marker}` : escaped);
  if (endsInSpace) line.space();
}

const isBoundary = (character: string | undefined) =>
  character === undefined || /\s/.test(character) || PUNCTUATION.test(character);

/** CommonMark's left-flanking rule, plus no marker directly after another one. */
function canOpen(previous: string | undefined, text: string): boolean {
  return previous !== '*' && (!PUNCTUATION.test(text[0] as string) || isBoundary(previous));
}

/** CommonMark's right-flanking rule. */
function canClose(text: string, next: string | undefined): boolean {
  return !PUNCTUATION.test(text.at(-1) as string) || isBoundary(next);
}

/** Writes a link, or nothing for one that wrapped only an image. */
function writeLink(line: InlineWriter, runs: Run[], url: string, dropped: number): void {
  const label = new InlineWriter();
  runs.forEach((run, index) => {
    writeStyled(label, run, dropped, runs[index + 1]?.text?.[0]);
  });
  const text = label.toString();
  if (runs[0]?.text?.startsWith(' ')) line.space();
  if (text === '') return;
  line.write(`[${text}](${url})`);
  if (runs.at(-1)?.text?.endsWith(' ')) line.space();
}

/** An escaped character, kept, or the target half of a link; a literal `]` is always escaped. */
const ESCAPE_OR_TARGET = /\\[\s\S]|\]\((?:<(?:\\.|[^\\<>])*>|[^()\s]*)\)/g;
const WRITTEN_URL = /\b(?:https?:\/\/|www\.)\S+/gi;

/**
 * A converted field as the search index sees it: the words a reader sees,
 * without link targets or URLs written out in the text. Markdown's own
 * punctuation stays, since the tokenizer drops it.
 */
export function searchText(markdown: string): string {
  return markdown
    .replace(ESCAPE_OR_TARGET, (match) => (match.startsWith('\\') ? match : '] '))
    .replace(WRITTEN_URL, ' ');
}

/**
 * A record's short text and its `Long Description` attribute as one description:
 * the long one when it repeats the short one, else both. Spacing is ignored, since
 * the short copy can lack the space where the long one starts a paragraph.
 */
export function mergeDescriptions(short: string | null, long: string | null): string | null {
  if (!short || !long) return short ?? long;
  const fold = (text: string) => text.replace(/\s+/g, '').toLowerCase();
  return fold(long).includes(fold(short)) ? long : `${short}\n\n${long}`;
}
