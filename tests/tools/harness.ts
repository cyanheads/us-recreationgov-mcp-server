/**
 * @fileoverview Runs tools the way a client does, against a real directory. The
 * fixture export goes through the real loader into a temporary folder, the store
 * opens it, and every call goes through the framework's contract runner, which
 * parses the input and the output as production does. Only the clock is fixed.
 *
 * ```ts
 * const directory = useDirectory();
 * it('finds one', async () => {
 *   const { data, text } = await call(findCampgroundsTool, { state: 'AZ' });
 * });
 * ```
 *
 * {@link call} also checks that `content[]` carries what `structuredContent`
 * does, so every successful call in a suite is a parity test.
 * @module tests/tools/harness
 */

import type { AnyToolDefinition, z } from '@cyanheads/mcp-ts-core';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, expect, vi } from 'vitest';
import { ControlDb } from '@/services/directory/control-db.js';
import { type ListedPages, versionDir, writeListed } from '@/services/directory/current-files.js';
import { closeStore, openStore, type StoreOptions } from '@/services/directory/directory-store.js';
import { SCHEMA_VERSION } from '@/services/directory/schema.js';
import { historyPeriod } from '@/services/history/booking-history.js';
import {
  buildFixtureDirectory,
  type FixtureEdits,
  type FixtureTable,
} from '../fixtures/export-fixture.js';
import { tempDir } from '../fixtures/temp-dir.js';

/** The day after the fixture's export, when its sitemaps were read. */
export const NOW = new Date('2026-12-22T12:00:00Z');

// ── The directory ───────────────────────────────────────────────────────

/** Fixes `Date` alone, so timers and I/O run as usual. */
export function freezeClock(now: Date = NOW): void {
  vi.useFakeTimers({ now, toFake: ['Date'] });
}

/** Opens the store on a folder, with nothing logged and no automatic builds unless asked. */
export function openStoreOn(mirrorDir: string, options: Partial<StoreOptions> = {}): void {
  openStore({ autoBuild: false, log: () => {}, mirrorDir, ...options });
}

/** Writes to a folder's `control.db`, as a build in another process does. */
export async function withControl(
  mirrorDir: string,
  act: (control: ControlDb) => void,
): Promise<void> {
  const control = await ControlDb.open(versionDir(mirrorDir));
  act(control);
  control.close();
}

/** Builds a fixture directory and serves it to the calling suite. */
export function useDirectory(edits: FixtureEdits = {}): { mirrorDir: string } {
  const directory = { mirrorDir: '' };
  beforeAll(async () => {
    freezeClock();
    directory.mirrorDir = tempDir();
    await buildFixtureDirectory(directory.mirrorDir, edits);
    openStoreOn(directory.mirrorDir);
    // Unpacked once per process; here, so that no suite's first test pays for it.
    historyPeriod();
  });
  afterAll(() => {
    closeStore();
    vi.useRealTimers();
  });
  return directory;
}

// ── Page lists ──────────────────────────────────────────────────────────

/** Fixture records with a page on 2026-12-22, by sitemap file. */
export const PAGES = {
  '/campground/sitemap1.xml.gz': [
    '/camping/campgrounds/10207636',
    '/camping/campgrounds/258617',
    '/camping/campgrounds/232147',
    '/camping/campgrounds/233552',
    '/camping/campgrounds/250001',
    '/camping/campgrounds/232447',
    '/camping/campgrounds/10158475',
    '/camping/campgrounds/10004589',
    '/camping/campgrounds/10060971',
    '/camping/campgrounds/10314707',
  ],
  '/facility/sitemap1.xml.gz': ['/camping/poi/239049'],
  '/recarea/sitemap1.xml.gz': ['/gateways/1092'],
};

/**
 * Publishes page lists beside a directory, as a sitemap pass does.
 *
 * @param unread Files the index names that have not been read yet.
 */
export function publishPages(
  mirrorDir: string,
  files: Record<string, readonly string[]>,
  { readAt = '2026-12-22T06:30:00.000Z', unread = [] as readonly string[] } = {},
): void {
  const pages: ListedPages = {
    schemaVersion: SCHEMA_VERSION,
    expected: [...Object.keys(files), ...unread],
    files: Object.fromEntries(
      Object.entries(files).map(([file, paths]) => [
        file,
        { checkedAt: readAt, readAt, paths: [...paths] },
      ]),
    ),
  };
  writeListed(versionDir(mirrorDir), pages);
}

// ── Rows for edits ──────────────────────────────────────────────────────

const quote = (value: string) =>
  /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;

/** Appends rows to a table's CSV text, by column name. A column left out is empty. */
export const appendRows =
  (rows: readonly Record<string, string>[]) =>
  (csv: string): string => {
    const header = csv.slice(0, csv.indexOf('\n')).split(',');
    const lines = rows.map((row) => {
      const unknown = Object.keys(row).filter((name) => !header.includes(name));
      if (unknown.length > 0) throw new Error(`No such column: ${unknown.join(', ')}.`);
      return header.map((name) => quote(row[name] ?? '')).join(',');
    });
    return `${csv}${lines.join('\n')}\n`;
  };

/** Replaces one piece of a table's CSV text, which must be there exactly once. */
export const replaceOnce =
  (from: string, to: string) =>
  (csv: string): string => {
    const parts = csv.split(from);
    if (parts.length !== 2) throw new Error(`Found ${parts.length - 1} times: ${from}`);
    return parts.join(to);
  };

/** A made-up campground: its facility row and its sites. */
export interface MadeUpCampground {
  id: string;
  latitude?: number;
  longitude?: number;
  name: string;
  reservable?: boolean;
  sites?: readonly {
    attributes?: Record<string, string>;
    equipment?: Record<string, number>;
    id: string;
    loop?: string;
    name: string;
    type?: string;
    /** `TypeOfUse`; `Overnight` by default. */
    use?: string;
  }[];
  /** RIDB's type name; `Campground` by default. */
  type?: string;
}

/** The edits that add made-up campgrounds to the fixture. */
export function addCampgrounds(campgrounds: readonly MadeUpCampground[]): FixtureEdits {
  const sites = campgrounds.flatMap(({ id, sites: own = [] }) =>
    own.map((site) => ({ ...site, facilityId: id })),
  );
  const edits: Partial<Record<FixtureTable, Record<string, string>[]>> = {
    Facilities: campgrounds.map(
      ({ id, latitude = 0, longitude = 0, name, reservable = true, type = 'Campground' }) => ({
        FacilityID: id,
        FacilityName: name,
        FacilityTypeDescription: type,
        FacilityLatitude: String(latitude),
        FacilityLongitude: String(longitude),
        Reservable: String(reservable),
        Enabled: 'true',
        LastUpdatedDate: '2026-12-01',
      }),
    ),
    Campsites: sites.map((site) => ({
      CampsiteID: site.id,
      FacilityID: site.facilityId,
      CampsiteName: site.name,
      CampsiteType: site.type ?? 'STANDARD NONELECTRIC',
      TypeOfUse: site.use ?? 'Overnight',
      Loop: site.loop ?? '',
      CampsiteAccessible: 'false',
      CampsiteLatitude: '0',
      CampsiteLongitude: '0',
      CreatedDate: '2020-01-01',
      LastUpdatedDate: '2026-12-01',
    })),
    CampsiteAttributes: sites.flatMap(({ attributes = {}, id }) =>
      Object.entries(attributes).map(([name, value]) => ({
        AttributeID: '1',
        AttributeName: name,
        AttributeValue: value,
        EntityID: id,
        EntityType: 'Campsite',
      })),
    ),
    PermittedEquipment: sites.flatMap(({ equipment = {}, id }) =>
      Object.entries(equipment).map(([name, feet]) => ({
        CampsiteID: id,
        EquipmentName: name,
        MaxLength: String(feet),
      })),
    ),
  };
  return Object.fromEntries(
    Object.entries(edits)
      .filter(([, rows]) => rows.length > 0)
      .map(([table, rows]) => [table, appendRows(rows)]),
  );
}

// ── Calls ───────────────────────────────────────────────────────────────

/** What every tool adds beside its own output. */
interface Enrichment {
  applied_filters?: Record<string, unknown>;
  attribution: string;
  bookings_fiscal_year?: number;
  data_as_of?: string;
  notice?: string;
  sitemap_date?: string;
  sorted_by?: string;
}

export interface Reply<T extends AnyToolDefinition> {
  data: z.output<T['output']> & Enrichment;
  /** Every text block of `content[]`. */
  text: string;
}

type ToolInput<T extends AnyToolDefinition> = z.input<T['input']>;

const textOf = (content: readonly { type: string }[]) =>
  content
    .map((block) => {
      if (block.type !== 'text') throw new Error(`Unexpected ${block.type} block.`);
      return (block as unknown as { text: string }).text;
    })
    .join('\n\n');

/** Runs a call that must succeed, and checks that its text carries its data. */
export async function call<T extends AnyToolDefinition>(
  tool: T,
  input: ToolInput<T>,
): Promise<Reply<T>> {
  const { content, isError, structuredContent } = await runToolContract(tool, input);
  const text = textOf(content);
  if (isError) throw new Error(`${tool.name} failed: ${text}`);
  expectParity(structuredContent as Record<string, unknown>, text);
  return { data: structuredContent as Reply<T>['data'], text };
}

export interface Failure {
  code: number;
  data: Record<string, unknown> & { reason?: string; recovery?: { hint: string } };
  message: string;
  text: string;
}

/** Runs a call that must fail. Unlike {@link call}, it takes input the types refuse. */
export async function fail(tool: AnyToolDefinition, input: unknown): Promise<Failure> {
  const { content, isError, structuredContent } = await runToolContract(tool, input as never);
  const text = textOf(content);
  if (!isError) throw new Error(`${tool.name} answered: ${text}`);
  const { error } = structuredContent as { error: Omit<Failure, 'text'> };
  return { ...error, data: error.data ?? {}, text };
}

/** The recovery a tool declares for a reason. */
export function recoveryOf(tool: AnyToolDefinition, reason: string): string {
  const contract = tool.errors?.find((entry) => entry.reason === reason);
  if (!contract) throw new Error(`${tool.name} declares no ${reason}.`);
  return contract.recovery;
}

// ── Reading content[] ───────────────────────────────────────────────────

/** What a CommonMark reader shows for escaped inline text: escapes and references undone. */
export const plain = (markdown: string) =>
  markdown.replace(
    /\\\n|\\([!-/:-@[-`{-~])|&#(\d+);/g,
    (_, punctuation: string | undefined, code: string | undefined) =>
      punctuation ?? (code === undefined ? '\n' : String.fromCodePoint(Number(code))),
  );

/** The records of an answer: each `###` heading with what follows it, up to the next heading. */
export function records(text: string): string[] {
  const [, ...found] = text.split(/^### /m);
  return found;
}

/** The `**Label:** value` pairs of a record, unescaped, by label. */
export function factsOf(recordText: string): Record<string, string> {
  const pairs = recordText.matchAll(/\*\*([^*]+):\*\* (.*?)(?= · \*\*| {2}\n|\n|$)/g);
  return Object.fromEntries([...pairs].map(([, label = '', value = '']) => [label, plain(value)]));
}

/** Output fields whose keys are data too. */
const KEYED_BY_DATA: ReadonlySet<string> = new Set([
  'applied_filters',
  'attributes',
  'by_type',
  'facility_counts',
  'left_out_unrecorded',
  'site_types',
]);

/** The label each yes-or-no field is printed under. */
const BOOLEAN_LABELS: ReadonlyMap<string, string> = new Map([
  ['accessible', 'Marked accessible'],
  ['electric', 'Electric'],
  ['email_withheld', 'Email withheld'],
  ['found', 'Found'],
  ['listed', 'Listed'],
  ['pets_allowed', 'Pets allowed'],
  ['reservable', 'Reservable'],
  ['sewer', 'Sewer'],
  ['water', 'Water'],
]);

/** A yes or no with its label, since the word alone could be any field's. */
function labelledBoolean(field: string, value: boolean): string {
  const label = BOOLEAN_LABELS.get(field);
  if (label === undefined) throw new Error(`BOOLEAN_LABELS has no label for ${field}.`);
  return `**${label}:** ${value ? 'yes' : 'no'}`;
}

/** Every string, number, and boolean in a value, and the names in objects keyed by data. */
function leaves(value: unknown, key = ''): string[] {
  if (typeof value === 'string' || typeof value === 'number') return [String(value)];
  if (typeof value === 'boolean') return [labelledBoolean(key, value)];
  if (Array.isArray(value)) return value.flatMap((item) => leaves(item));
  if (typeof value !== 'object' || value === null) return [];
  if (!KEYED_BY_DATA.has(key)) {
    return Object.entries(value).flatMap(([name, item]) => leaves(item, name));
  }
  return Object.entries(value).flatMap(([name, item]) =>
    // Only applied filters hold booleans here, printed as `name = yes`.
    typeof item === 'boolean'
      ? [`${name} = ${item ? 'yes' : 'no'}`]
      : [name, ...leaves(item, name)],
  );
}

/** The output fields whose rows are printed as records. */
const RECORD_FIELDS = ['campgrounds', 'campsites', 'facilities', 'entries', 'tours', 'areas'];

type RecordRow = Record<string, unknown> & { facility_id?: string; name?: string };

/** A name as its heading shows it: a line break and the spaces around it are one space. */
const headingOf = ({ facility_id, name = facility_id ?? '' }: RecordRow) =>
  name.replace(/\s*[\r\n]+\s*/g, ' ');

/** Each row's record, found by its heading. */
function sectionsOf(rows: readonly RecordRow[], text: string): string[] {
  const headings = [...text.matchAll(/^### (.*)$/gm)].map(({ 1: name = '', index }) => ({
    index,
    name: plain(name),
  }));
  let from = 0;
  const starts = rows.map((row) => {
    const at = headings.findIndex(({ name }, i) => i >= from && name === headingOf(row));
    if (at < 0) throw new Error(`No heading for ${JSON.stringify(headingOf(row))} in: ${text}`);
    from = at + 1;
    return headings[at]?.index;
  });
  return starts.map((start, i) => text.slice(start, starts[i + 1]));
}

/** Converted Markdown is in the text as a quotation, and any other string escaped. */
function expectLeaves(value: unknown, text: string): void {
  const unquoted = text.replace(/^> ?/gm, '');
  const unescaped = plain(text);
  for (const leaf of leaves(value)) {
    if (!unquoted.includes(leaf)) expect(unescaped).toContain(leaf);
  }
}

/**
 * Every value of the structured result is in the text. A row's name is its
 * record's heading, whole, and its other values are in that record.
 */
function expectParity(data: Record<string, unknown>, text: string): void {
  // A reference topic lists its entries as bullets.
  const field = 'topic' in data ? undefined : RECORD_FIELDS.find((name) => name in data);
  if (field === undefined) {
    expectLeaves(data, text);
    return;
  }
  const { [field]: list, ...rest } = data;
  const rows = list as RecordRow[];
  const sections = sectionsOf(rows, text);
  rows.forEach(({ name: _, ...others }, i) => {
    expectLeaves(others, sections[i] as string);
  });
  expectLeaves(rest, text);
}
