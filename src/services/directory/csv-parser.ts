/**
 * @fileoverview Streaming CSV parser for the export's members and the yearly
 * reservation file. Bytes go in as they arrive and rows come out through a
 * callback, so no member is ever held whole.
 *
 * Fields are slices of the decoded chunk, and a slice keeps the whole chunk
 * alive. A caller that keeps a field past the callback copies it with
 * {@link copyString}.
 * @module services/directory/csv-parser
 */

import { buildFailure, exportRejected } from './build-errors.js';

const QUOTE = 34;
const COMMA = 44;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;

/** A row longer than this means a quote never closed. The longest real row is about 25,000 characters. */
const MAX_ROW_CHARACTERS = 8 * 1024 * 1024;

/** An independent copy of `text`, sharing no memory with the string it was sliced from. */
export function copyString(text: string): string {
  return Buffer.from(text, 'utf8').toString('utf8');
}

/**
 * Receives one row. `fields` is reused for the next row and holds, once
 * {@link CsvParser.select} was called, only the selected columns in that order.
 */
export type CsvRowHandler = (fields: string[]) => void;

/**
 * Parses RFC 4180 CSV (`"` quotes, doubled to escape) incrementally. The first
 * row goes to `onHeader`; every later one must have as many fields.
 */
export class CsvParser {
  readonly #decoder = new TextDecoder();
  readonly #fields: string[] = [];
  readonly #name: string;
  readonly #onHeader: (fields: readonly string[]) => void;
  readonly #onRow: CsvRowHandler;
  /** For each source column, its position in `#fields`, or -1 when it isn't selected. */
  #positions: Int32Array | undefined;
  #expectedFields = 0;
  #pending = '';
  #rows = 0;

  /** @param name - Names the file in error messages. */
  constructor(name: string, onHeader: (fields: readonly string[]) => void, onRow: CsvRowHandler) {
    this.#name = name;
    this.#onHeader = onHeader;
    this.#onRow = onRow;
  }

  /** Data rows seen so far, the header excluded. */
  get rows(): number {
    return this.#rows;
  }

  /**
   * Limits rows to these source columns. The others are skipped without being
   * read into a string. Call it from `onHeader`.
   */
  select(columns: readonly number[]): void {
    this.#positions = new Int32Array(this.#expectedFields).fill(-1);
    columns.forEach((column, position) => {
      (this.#positions as Int32Array)[column] = position;
    });
    this.#fields.length = columns.length;
  }

  /**
   * Parses every complete row in the bytes so far.
   *
   * @throws {McpError} `export_rejected` for a row with the wrong number of
   *   fields, `export_corrupt` for a quote that never closes.
   */
  write(chunk: Uint8Array): void {
    this.#parse(this.#pending + this.#decoder.decode(chunk, { stream: true }));
  }

  /**
   * Parses the last row, which may lack its line break. Call once, after the
   * last {@link write}.
   *
   * @throws {McpError} What {@link write} throws, and `export_rejected` for a
   *   file without even a header.
   */
  end(): void {
    const rest = this.#pending + this.#decoder.decode();
    this.#parse(rest === '' || rest.endsWith('\n') ? rest : `${rest}\n`);
    if (this.#pending !== '') {
      throw buildFailure('export_corrupt', `${this.#name} ends inside a quoted field.`);
    }
    if (this.#expectedFields === 0) {
      throw exportRejected('missing_column', `${this.#name} is empty.`);
    }
  }

  #parse(text: string): void {
    let start = 0;
    while (start < text.length) {
      const next = this.#row(text, start);
      if (next === -1) break;
      start = next;
    }
    this.#pending = start === 0 ? text : text.slice(start);
    if (this.#pending.length > MAX_ROW_CHARACTERS) {
      throw buildFailure('export_corrupt', `${this.#name} has a quoted field that never closes.`);
    }
  }

  /** Parses the row starting at `start`; returns where the next one starts, or -1 when it isn't complete. */
  #row(text: string, start: number): number {
    const fields = this.#fields;
    const positions = this.#positions;
    let column = 0;
    let index = start;
    for (;;) {
      let from = index;
      let to: number;
      let unescaped: string | undefined;
      const wanted = positions === undefined ? column : (positions[column] ?? -1);
      if (text.charCodeAt(index) === QUOTE) {
        from = index + 1;
        let escaped = false;
        let close = text.indexOf('"', from);
        while (close !== -1 && text.charCodeAt(close + 1) === QUOTE) {
          escaped = true;
          close = text.indexOf('"', close + 2);
        }
        // A quote on the very last character may be the first half of an escaped pair.
        if (close === -1 || close + 1 >= text.length) return -1;
        to = close;
        if (escaped && wanted !== -1) unescaped = text.slice(from, to).replaceAll('""', '"');
        index = close + 1;
        if (text.charCodeAt(index) === CARRIAGE_RETURN) index++;
        if (index >= text.length) return -1;
      } else {
        let code = text.charCodeAt(index);
        while (code !== COMMA && code !== LINE_FEED) {
          index++;
          if (index >= text.length) return -1;
          code = text.charCodeAt(index);
        }
        to =
          code === LINE_FEED && index > from && text.charCodeAt(index - 1) === CARRIAGE_RETURN
            ? index - 1
            : index;
      }
      if (wanted !== -1) fields[wanted] = unescaped ?? text.slice(from, to);
      column++;
      const separator = text.charCodeAt(index);
      index++;
      if (separator === LINE_FEED) break;
      if (separator !== COMMA) {
        throw buildFailure(
          'export_corrupt',
          `${this.#name} row ${this.#rows + 1} has text after a closing quote.`,
        );
      }
      if (index >= text.length) return -1;
    }
    const length = index - start;
    const isLineBreak =
      length === 1 || (length === 2 && text.charCodeAt(start) === CARRIAGE_RETURN);
    this.#emit(column, isLineBreak);
    return index;
  }

  #emit(fieldCount: number, isLineBreak: boolean): void {
    if (this.#expectedFields === 0) {
      this.#expectedFields = fieldCount;
      this.#onHeader(this.#fields.slice());
      return;
    }
    // A blank line at the end of the file, not a row.
    if (isLineBreak && this.#expectedFields > 1) return;
    this.#rows++;
    if (fieldCount !== this.#expectedFields) {
      throw exportRejected(
        'field_count',
        `${this.#name} row ${this.#rows} has ${fieldCount} fields where the header has ${this.#expectedFields}.`,
      );
    }
    this.#onRow(this.#fields);
  }
}
