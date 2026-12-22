/**
 * @fileoverview Turns SQLite's nulls into absent fields, so a value RIDB doesn't
 * publish is missing from a result and never reads as a fact.
 * @module services/query/present
 */

type AbsentKeys<T> = {
  [K in keyof T]: null extends T[K] ? K : undefined extends T[K] ? K : never;
}[keyof T];

/** `T` with every key that could hold null or undefined made optional. */
export type Present<T> = Omit<T, AbsentKeys<T>> & {
  [K in AbsentKeys<T>]?: NonNullable<T[K]>;
};

/** Drops the keys that hold null or undefined. */
export function present<T extends object>(fields: T): Present<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== null && value !== undefined),
  ) as Present<T>;
}
