/**
 * @fileoverview Decides which fields a result leaves out: a value RIDB doesn't
 * publish, so that it never reads as a fact, and a section the caller didn't ask
 * for.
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

/** Whether the caller asked for a section. Naming none asks for all of them. */
export const sectionPicker =
  <T extends string>(sections: readonly T[]) =>
  (section: T): boolean =>
    sections.length === 0 || sections.includes(section);
