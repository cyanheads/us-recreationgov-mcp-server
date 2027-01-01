/**
 * @fileoverview Whole words in a campsite name or loop. Labels retain their letters
 * and suffixes, including in numbered loops, so 12A and A12 stay distinct from 12.
 * @module services/query/site-label
 */

import { foldApostrophes, joinApostrophes } from '@/services/directory/schema.js';

/** Short code prefixes RIDB separates from their digits, unlike words in "South Rim 2". */
const CODE = /(?<![\p{L}\p{N}])([a-z]{1,2}|ksg)[\s#‐‑–—-]+(?=\d)/gu;

function words(text: string): string[] {
  const folded = joinApostrophes(foldApostrophes(text.toLowerCase()))
    .replace(CODE, '$1')
    .replace(/(?<=\d)[‐‑–—-](?=[a-z](?![\p{L}\p{N}]))/gu, '')
    .replace(/(?<!\d)0+(?=\d)/g, '');
  return folded.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Compile once per request. A range in a loop describes the section, not the site's number. */
export function siteLabelMatch(query: string) {
  // Keep explicitly numbered sites separate from the loop, even when both numbers occur.
  const site: string[] = [];
  const section: string[] = [];
  const collect = (target: string[]) => (_: string, label: string) => {
    target.push(...words(label));
    return ' ';
  };
  const rest = query
    .replace(/\b([a-z]{1,2})\s+loop\b/gi, collect(section))
    .replace(/\bloop[\s#]+([a-z]{1,2}|\d+)\b/gi, collect(section))
    .replace(
      /(?:\b(?:camp)?site\b\s*(?:#\s*)?|(?:^|\s)#\s*)(\d+)\b(?![‐‑–—-][a-z]\b)/gi,
      collect(site),
    )
    .replace(/\b(\d+)\s+loop\b/gi, collect(section));
  const terms = words(rest).filter((word) => word !== 'site' && word !== 'campsite');
  if (!terms.length && !site.length && !section.length) return;
  if (section.length || terms.every((term) => /^\d+$/.test(term))) {
    site.push(...terms.filter((term) => /^\d+$/.test(term)));
  }
  return (name: string, loop: string | null): boolean => {
    const tokens = new Set(words(name));
    if (!site.every((word) => tokens.has(word))) return false;
    if (section.length || terms.length) {
      const labels = words((loop ?? '').replace(/(?<!\d)\d+\s*(?:[-‐‑–—]|to)\s*\d+/gi, ' '));
      // A group site can itself be called "Group Loop 3" in a section called "Group".
      if (section.length && tokens.has('loop')) {
        const label = name.match(/\bloop[\s#]+([a-z]{1,2}|\d+)\b/i)?.[1];
        if (label) labels.push(...words(label));
      }
      if (!section.every((word) => labels.includes(word))) return false;
      for (const word of labels) tokens.add(word);
    }
    return terms.every((term) => tokens.has(term));
  };
}
