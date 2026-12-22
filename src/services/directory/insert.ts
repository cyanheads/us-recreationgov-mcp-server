/**
 * @fileoverview The one way the loader writes rows: a prepared insert that takes
 * booleans and keeps the column list next to the table name.
 * @module services/directory/insert
 */

import type { SqliteHandle, SqlValue } from '@cyanheads/mcp-ts-core/mirror';

/** A value as the loader has it; the handle stores a boolean as 1 or 0. */
export type InsertValue = SqlValue | boolean;

/** Prepares an insert; the returned function writes one row, its values in column order. */
export function insertInto(
  db: SqliteHandle,
  table: string,
  columns: readonly string[],
): (values: readonly InsertValue[]) => void {
  const statement = db.prepare(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  );
  return (values) => {
    if (values.length !== columns.length) {
      throw new TypeError(`${table} takes ${columns.length} values, got ${values.length}.`);
    }
    // The handle's own types leave booleans out although it binds them on both drivers.
    statement.run(...(values as readonly SqlValue[]));
  };
}
