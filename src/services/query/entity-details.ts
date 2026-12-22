/**
 * @fileoverview The details facilities and areas share: contacts, addresses,
 * activities, and links. Each is read for a whole page of records at once.
 * @module services/query/entity-details
 */

import type { Directory } from '@/services/directory/directory-store.js';
import type { ActivityRow, AddressRow, FacilityRow, LinkRow } from '@/services/directory/types.js';
import { type Present, present } from './present.js';

export type EntityAddress = Present<Omit<AddressRow, 'entity_id'>>;
export type EntityLink = Present<Omit<LinkRow, 'entity_id'>>;
export interface EntityActivity {
  activity_id: string;
  name: string;
}

/** What each record has, by the record's ID. A record with none is missing from the map. */
type ByEntity<T> = ReadonlyMap<string, T[]>;

function byEntity<TRow extends { entity_id: string }, T>(
  { handle }: Directory,
  sql: string,
  ids: readonly string[],
  toValue: (row: TRow) => T,
): ByEntity<T> {
  const values = new Map<string, T[]>();
  for (const row of handle.prepare<TRow>(sql).all(JSON.stringify(ids))) {
    const list = values.get(row.entity_id);
    if (list) list.push(toValue(row));
    else values.set(row.entity_id, [toValue(row)]);
  }
  return values;
}

/** The place itself first, then where its mail goes. */
export const readAddresses = (
  directory: Directory,
  ids: readonly string[],
): ByEntity<EntityAddress> =>
  byEntity<AddressRow, EntityAddress>(
    directory,
    `SELECT * FROM address WHERE entity_id IN (SELECT value FROM json_each(?))
     ORDER BY CASE type WHEN 'Physical' THEN 0 WHEN 'Default' THEN 1 ELSE 2 END, rowid`,
    ids,
    ({ city, country, postal_code, state, street, type }) =>
      present({ type, street, city, state, postal_code, country }),
  );

export const readActivities = (
  directory: Directory,
  ids: readonly string[],
): ByEntity<EntityActivity> =>
  byEntity<Pick<ActivityRow, 'id' | 'name'> & { entity_id: string }, EntityActivity>(
    directory,
    `SELECT entity_activity.entity_id, activity.id, activity.name
     FROM entity_activity JOIN activity ON activity.id = entity_activity.activity_id
     WHERE entity_activity.entity_id IN (SELECT value FROM json_each(?)) ORDER BY activity.name`,
    ids,
    ({ id, name }) => ({ activity_id: id, name }),
  );

export const readLinks = (directory: Directory, ids: readonly string[]): ByEntity<EntityLink> =>
  byEntity<LinkRow, EntityLink>(
    directory,
    'SELECT * FROM link WHERE entity_id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
    ids,
    ({ title, type, url }) => present({ title, url, type }),
  );

/** The contact columns, with `email_withheld` only where an address was dropped. */
export const contactFields = ({
  email,
  email_withheld,
  phone,
}: Pick<FacilityRow, 'email' | 'email_withheld' | 'phone'>) =>
  present({ phone, email, email_withheld: email_withheld === 1 ? true : null });
