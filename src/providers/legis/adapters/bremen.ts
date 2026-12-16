import axios from 'axios';
import { load } from 'cheerio';
import TurndownService from 'turndown';
import type { LegisAdapter, SearchResult, LegisEntry } from '../types.js';
import { rankSearchResults, type RankableSearchResult } from './search-ranking.js';
import { assertUrlAllowed, safeAxiosGet } from '../../../shared/network-policy.js';
import { LEGIS_BREMEN_POLICY } from '../network-policy.js';

const BASE = 'https://www.transparenz.bremen.de';
const turndown = new TurndownService({ headingStyle: 'atx' });

function docUrl(id: string): string {
  if (id.startsWith('http://') || id.startsWith('https://')) {
    const url = new URL(assertUrl(id));
    url.searchParams.set('asl', 'bremen203_tpgesetz.c.55340.de');
    url.searchParams.set('template', '20_gp_ifg_meta_detail_d');
    return url.toString();
  }
  return `${BASE}/sixcms/detail.php?gsid=bremen2014_tp.c.${id}.de&asl=bremen203_tpgesetz.c.55340.de&template=20_gp_ifg_meta_detail_d`;
}

function assertUrl(url: string): string {
  return assertUrlAllowed(url, LEGIS_BREMEN_POLICY).toString();
}

function toSearchResult(result: RankableSearchResult): SearchResult {
  return {
    id: result.id,
    title: result.title,
    subtitle: result.subtitle,
    date: result.date,
  };
}

export class BremenAdapter implements LegisAdapter {
  readonly states = ['HB'] as const;

  async search(_state: string, query: string, limit: number): Promise<SearchResult[]> {
    // The global search also lists press releases and bills under /metainformationen/.
    // Only the legislation index supplies links to the full legal text.
    const resp = await safeAxiosGet<string>(axios, `${BASE}/vorschriften-72741`, LEGIS_BREMEN_POLICY, {
      params: {
        gsid: 'kogis_tp_berlin01.c.60176.de',
        _article_id: 72741,
        fulltext: query,
        max: Math.max(20, limit * 5),
      },
    });

    const $ = load(resp.data);
    const results: RankableSearchResult[] = [];
    $('li.search-result-item').each((_, el) => {
      const href = $(el).find('.links a.more[href*="/metainformationen/"]').first().attr('href');
      const text = $(el).find('h2').first().text().replace(/\s+/g, ' ').trim();
      if (!href || !text) return;
      const url = new URL(href, BASE);
      if (url.origin !== BASE || !url.pathname.startsWith('/metainformationen/')) return;
      const id = assertUrl(url.origin + url.pathname);
      if (!results.some((r) => r.id === id)) {
        results.push({
          id,
          title: text,
          subtitle: '',
          date: '',
          rankText: `${text} ${href}`,
          isRootDocument: true,
        });
      }
    });
    return rankSearchResults(results, query, limit).map(toSearchResult);
  }

  async get(_state: string, id: string): Promise<LegisEntry> {
    const url = docUrl(id);
    const resp = await safeAxiosGet<string>(axios, url, LEGIS_BREMEN_POLICY, { maxRedirects: 5 });
    const $ = load(resp.data);

    const title = $('title').text().replace(/\s*-\s*Transparenzportal Bremen$/, '').trim();
    const content = $('.main_article.gesetz');
    content.find('.interfaceicon, .jwsinhaltsverzeichnis, .docLayoutCopyright, .documentHeader, .jgwsHead, .jgwsTitle, script').remove();
    content.find('a[href*="javascript"], a[href*="verschicken"], a[href*="#inhaltsverzeichnis"]').remove();
    // Strip internal anchor links (TOC entries like [§ 1](#jlr-...))
    content.find('a[href^="#jlr-"], a[href^="#P"]').each((_, el) => {
      $(el).replaceWith($(el).text());
    });
    $('h1 br, h2 br, h3 br, h4 br, h5 br').replaceWith(' ');

    const md = turndown.turndown(content.html() || '');
    const responseUrl = (resp.request as { res?: { responseUrl?: unknown } } | undefined)
      ?.res?.responseUrl;
    return { title, content: md, url: typeof responseUrl === 'string' ? responseUrl : url };
  }
}
