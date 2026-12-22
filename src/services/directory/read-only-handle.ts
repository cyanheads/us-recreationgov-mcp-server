/**
 * @fileoverview Read-only SQLite access to a finished generation. The
 * framework's `openSqliteHandle` creates the parent folder and switches the file
 * to WAL, and on Node a WAL file in a read-only folder doesn't open at all, so
 * readers use the drivers directly on the DELETE-mode file the builder leaves.
 * @module services/directory/read-only-handle
 */

import type { SqlValue } from '@cyanheads/mcp-ts-core/mirror';
import { runtimeCaps } from '@cyanheads/mcp-ts-core/utils';

/** A prepared query. Parameters bind to anonymous `?` placeholders in order. */
export interface ReadStatement<TRow> {
  all(...params: SqlValue[]): TRow[];
  /** The first row, or undefined on both drivers. */
  get(...params: SqlValue[]): TRow | undefined;
  /** Rows one at a time, for results too large to hold as objects. */
  iterate(...params: SqlValue[]): IterableIterator<TRow>;
}

/** An open generation. Reads are synchronous on both drivers. */
export interface ReadHandle {
  close(): void;
  prepare<TRow>(sql: string): ReadStatement<TRow>;
}

type DriverParam = bigint | number | string | null;

/** The part of `bun:sqlite` and `better-sqlite3` this file uses; both behave alike here. */
interface DriverDatabase {
  close(): void;
  prepare(sql: string): {
    all(...params: DriverParam[]): unknown[];
    get(...params: DriverParam[]): unknown;
    iterate(...params: DriverParam[]): IterableIterator<unknown>;
  };
}

/**
 * Variable module names keep `tsc` from resolving either driver: `bun:sqlite`
 * has no types here and `better-sqlite3` ships none.
 */
const BUN_DRIVER: string = 'bun:sqlite';
const NODE_DRIVER: string = 'better-sqlite3';

/** `better-sqlite3` binds a JS number as REAL, so whole numbers go in as integers on both drivers. */
function toDriverParam(value: SqlValue): DriverParam {
  return typeof value === 'number' && Number.isSafeInteger(value) ? BigInt(value) : value;
}

async function openDriver(file: string): Promise<DriverDatabase> {
  if (runtimeCaps.isBun) {
    const { Database } = (await import(BUN_DRIVER)) as {
      Database: new (file: string, options: { readonly: boolean }) => DriverDatabase;
    };
    return new Database(file, { readonly: true });
  }
  const { default: Database } = (await import(NODE_DRIVER)) as {
    default: new (
      file: string,
      options: { fileMustExist: boolean; readonly: boolean },
    ) => DriverDatabase;
  };
  return new Database(file, { readonly: true, fileMustExist: true });
}

/** Opens an existing SQLite file for reading only. Throws the driver's error when it can't. */
export async function openReadOnly(file: string): Promise<ReadHandle> {
  const database = await openDriver(file);
  return {
    close: () => database.close(),
    prepare<TRow>(sql: string): ReadStatement<TRow> {
      const statement = database.prepare(sql);
      return {
        all: (...params) => statement.all(...params.map(toDriverParam)) as TRow[],
        get: (...params) =>
          (statement.get(...params.map(toDriverParam)) ?? undefined) as TRow | undefined,
        iterate: (...params) =>
          statement.iterate(...params.map(toDriverParam)) as IterableIterator<TRow>,
      };
    },
  };
}
