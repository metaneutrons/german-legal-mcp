import * as cheerio from 'cheerio';
import TurndownService from 'turndown';
import {
  jportalSearch,
  jportalGetDocument,
  JPORTAL_STATES,
  type JPortalSearchResult,
} from '../../../shared/clients/jportal.js';
import type { LegisAdapter, SearchResult, LegisEntry, TocEntry } from '../types.js';
import { rankSearchResults, type RankableSearchResult } from './search-ranking.js';

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
const JPORTAL_SECTION_SUFFIX = /NN\d{8,12}$/;
const SEARCH_EXPANSION_FACTOR = 20;
const MAX_SEARCH_RESULTS_TO_RERANK = 200;

function calendarDate(value: string): string | undefined {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  const iso = match ? `${match[3]}-${match[2]}-${match[1]}` : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : undefined;
}

function validityNotice(fields: Map<string, string>): string {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
  const start = calendarDate(fields.get('gültig ab') ?? '');
  const end = calendarDate(fields.get('gültig bis') ?? '');
  if (end && end < today) return `> Historical version. Valid through ${end}.`;
  if (start && start > today) return `> Future version. Valid from ${start}.`;
  return start && end ? '' : '> Current validity could not be established from the published dates.';
}

function extractMetadata(headHtml: string, permalink: string): string {
  const $ = cheerio.load(headHtml);
  const fields = new Map<string, string>();
  const pairs: string[] = [];
  $('th').each((_, th) => {
    const key = $(th).text().trim().replace(/:$/, '');
    const val = $(th).next('td').text().trim();
    fields.set(key.replace(/\s+/gu, ' ').toLowerCase(), val);
    if (key && val) pairs.push(`**${key}:** ${val}`);
  });
  const notice = validityNotice(fields);
  if (notice) pairs.unshift(notice);
  if (URL.canParse(permalink) && permalink.startsWith('https://')) {
    const origin = new URL(permalink).origin;
    for (const link of $('a[href]').toArray()) {
      const href = $(link).attr('href');
      if (!href || !URL.canParse(href, origin)) continue;
      const url = new URL(href, origin);
      if (url.origin === origin && !url.username && !url.password && url.pathname === '/perma'
          && /^\?j=[\w!.-]+$/u.test(url.search) && !url.hash) {
        pairs.push(`[Current version on the portal](${url.href})`);
        break;
      }
    }
  }
  return pairs.join('  \n');
}

function rootDocId(docId: string): string {
  return docId.replace(JPORTAL_SECTION_SUFFIX, '');
}

function isRootDocument(docId: string): boolean {
  return rootDocId(docId) === docId;
}

function extractRootTitle(result: JPortalSearchResult): string {
  if (isRootDocument(result.docId)) return result.title;

  const parts = result.subtitle.split('|').map((part) => part.trim()).filter(Boolean);
  const lawTitle = parts.find((part) => (
    !part.startsWith('-') &&
    !part.startsWith('gültig') &&
    !part.startsWith('Landesnorm') &&
    /(?:gesetz|verordnung|satzung|ordnung|gesetzbuch|staatsvertrag|bekanntmachung)/i.test(part)
  ));

  return lawTitle ?? result.title;
}

function toRankableResult(result: JPortalSearchResult): RankableSearchResult {
  const root = rootDocId(result.docId);
  const title = extractRootTitle(result);
  const isRoot = isRootDocument(result.docId);

  return {
    id: root,
    ...(!isRoot ? { sections: [{ id: result.docId, title: result.title }] } : {}),
    title,
    subtitle: isRoot ? result.subtitle : `${result.title} | ${result.subtitle}`,
    date: result.date,
    rankText: `${title} ${result.title} ${result.subtitle}`,
    isRootDocument: isRoot,
  };
}

function dedupeById(results: readonly RankableSearchResult[]): RankableSearchResult[] {
  const deduped = new Map<string, RankableSearchResult>();
  for (const result of results) {
    const existing = deduped.get(result.id);
    const preferred = existing && !result.isRootDocument ? existing : result;
    const sections = new Map([...existing?.sections ?? [], ...result.sections ?? []]
      .map((section) => [section.id, section]));
    deduped.set(result.id, sections.size ? { ...preferred, sections: [...sections.values()] } : preferred);
  }
  return [...deduped.values()];
}

function toSearchResult(result: RankableSearchResult): SearchResult {
  return {
    id: result.id,
    ...(result.sections ? { sections: result.sections } : {}),
    title: result.title,
    subtitle: result.subtitle,
    date: result.date,
  };
}

// Full editions wrap each provision in a named anchor followed by a heading
// and its body. Navigation links and references to other laws are not entries.
function editionEntries($: cheerio.CheerioAPI, root: string): TocEntry[] {
  const entries = new Map<string, TocEntry>();
  $('a[name]').each((_, node) => {
    const id = $(node).attr('name') ?? '';
    if (id === root || rootDocId(id) !== root || entries.has(id)) return;
    const block = $(node).next();
    const heading = block.is(':header') ? block : block.children(':header').first();
    const label = heading.clone().find('br').replaceWith(' ').end().text().replace(/\s+/g, ' ').trim();
    if (!label) return;
    const num = label.match(/^(?:§|Art(?:ikel|\.)?)\s*\d+[a-z]?(?=\s|$)/i)?.[0] ?? '';
    entries.set(id, { id, depth: num ? 1 : 0, num, title: label.slice(num.length).trim() });
  });
  return [...entries.values()];
}

async function fullEdition(state: string, root: string) {
  const doc = await jportalGetDocument(state, root, 'X');
  const $ = cheerio.load(doc.text);
  const entries = editionEntries($, root);
  if (!entries.length) throw new Error(`${state}: no section anchors in full edition ${root}`);
  return { doc, $, entries };
}

export class JPortalAdapter implements LegisAdapter {
  readonly states = JPORTAL_STATES;

  private recentToc?: { state: string; root: string; until: number; entries: TocEntry[] };

  async search(state: string, query: string, limit: number): Promise<SearchResult[]> {
    const expandedLimit = Math.min(MAX_SEARCH_RESULTS_TO_RERANK, Math.max(limit, limit * SEARCH_EXPANSION_FACTOR));
    const results = await jportalSearch(state, query, expandedLimit);
    return rankSearchResults(dedupeById(results.map(toRankableResult)), query, limit).map(toSearchResult);
  }

  private async section(state: string, id: string) {
    const doc = await jportalGetDocument(state, id, 'S').catch((error: unknown) => {
      if ((error as { response?: { status?: number } })?.response?.status === 404) {
        throw new Error(`Provision ${id} not found. Use legis_toc with ${rootDocId(id)} or legis_search to obtain a section ID.`, { cause: error });
      }
      throw error;
    });
    return { doc, $: cheerio.load(doc.text), entries: undefined };
  }

  async toc(state: string, id: string): Promise<TocEntry[]> {
    const root = rootDocId(id);
    const recent = this.recentToc;
    if (recent && recent.state === state && recent.root === root && recent.until > Date.now()) {
      return structuredClone(recent.entries);
    }
    return (await fullEdition(state, root)).entries;
  }

  async get(state: string, id: string): Promise<LegisEntry> {
    if (/NN\d+$/.test(id) && isRootDocument(id)) {
      throw new Error('Malformed section ID. Use the exact ID returned by legis_toc or legis_search.');
    }
    const result = isRootDocument(id)
      ? await fullEdition(state, id)
      : await this.section(state, id);
    if (result.entries) {
      this.recentToc = { state, root: id, until: Date.now() + 30_000, entries: result.entries };
    }
    const { doc, $ } = result;
    const metadata = extractMetadata(doc.head, doc.permalink);
    $('a').filter((_, el) => /^zur Einzelansicht/i.test($(el).text().trim())).remove();
    // Remove internal navigation anchors and empty tags
    $('a[name]').not('[href]').remove();
    $('comment, .docLayoutNavigation').remove();
    $('h1 br, h2 br, h3 br, h4 br, h5 br, h6 br').replaceWith(' ');
    const content = turndown.turndown($.html() || '');

    return {
      title: doc.title,
      content: metadata ? `${metadata}\n\n---\n\n${content}` : content,
      url: doc.permalink,
    };
  }
}
