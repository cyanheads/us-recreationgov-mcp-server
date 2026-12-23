/**
 * @fileoverview Tests for the context every response carries: the credit, the
 * dates, and one notice made of every sentence.
 * @module tests/tools/enrichment.test
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { createMockContext, getEnrichment } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type DirectoryDates,
  directoryTrailer,
  enrichDirectory,
} from '@/mcp-server/tools/definitions/_enrichment.js';
import { allToolDefinitions } from '@/mcp-server/tools/definitions/index.js';
import { listReferenceTool } from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { call, freezeClock, plain, useDirectory } from './harness.js';

const CREDIT = 'Data Source: Recreation.gov, https://www.recreation.gov';

describe('enrichDirectory', () => {
  beforeEach(() => freezeClock());
  afterEach(() => vi.useRealTimers());

  const enriched = (dates: DirectoryDates | undefined, notices: string[] = []) => {
    const ctx = createMockContext();
    enrichDirectory(ctx, dates, notices);
    return getEnrichment(ctx);
  };

  it('credits the source even when no directory answers', () => {
    expect(enriched(undefined)).toEqual({ attribution: CREDIT });
    expect(enriched(undefined, ['One.'])).toEqual({ attribution: CREDIT, notice: 'One.' });
  });

  it('dates the directory, and the page lists once there are any', () => {
    expect(enriched({ dataAsOf: '2026-12-21' })).toEqual({
      attribution: CREDIT,
      data_as_of: '2026-12-21',
    });
    expect(enriched({ dataAsOf: '2026-12-21', sitemapDate: '2026-12-22' })).toMatchObject({
      sitemap_date: '2026-12-22',
    });
  });

  it('joins every sentence into one notice, the directory’s age last', () => {
    const { notice } = enriched({ dataAsOf: '2026-12-01' }, ['One.', 'Two.']);
    expect(notice).toBe(
      'One. Two. This directory is 21 days old, so recent changes may be missing.',
    );
  });
});

describe('what sorted_by can read', () => {
  it('includes bookings_fy only where the rows can be ordered by it', () => {
    const orders = allToolDefinitions.flatMap(({ enrichment = {}, input, name }) => {
      const { sorted_by: sortedBy } = enrichment as { sorted_by?: z.ZodEnum };
      return sortedBy ? [[name, 'order' in input.shape, sortedBy.options]] : [];
    });
    const usual = ['distance', 'relevance', 'name'];
    expect(orders).toEqual([
      ['recreation_find_campgrounds', true, [...usual, 'bookings_fy']],
      ['recreation_find_facilities', true, [...usual, 'bookings_fy']],
      ['recreation_find_permit_entries', false, usual],
      ['recreation_find_tours', false, usual],
      ['recreation_find_areas', false, usual],
    ]);
  });
});

describe('in the text', () => {
  useDirectory();

  it('prints the credit and the date, and labels the notice', async () => {
    const { data, text } = await call(listReferenceTool, { topic: 'agencies', offset: 900 });
    expect(data.attribution).toBe(CREDIT);
    expect(plain(text)).toContain(CREDIT);
    expect(text).toMatch(/Directory as of\W+2026-12-21/);
    expect(text).toMatch(/^\*\*Notice:\*\* Offset 900 is past the end/m);
  });

  it('keeps a name that looks like markup inside the notice', () => {
    const line = directoryTrailer.notice.render('No loop is named "*A*"; <b>\nthe loops are B.');
    expect(line).toMatch(/^\*\*Notice:\*\* /);
    expect(line).not.toMatch(/(?<!\\)(?:\*A|<b)/);
    expect(plain(line)).toBe('**Notice:** No loop is named "*A*"; <b>\nthe loops are B.');
  });
});
