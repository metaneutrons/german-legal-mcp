import axios from 'axios';
import { load } from 'cheerio';
import { z } from 'zod';
import { safeAxiosGet } from '../network-policy.js';
import { createBaseTurndownService } from '../converter.js';

const base = 'https://testphase.rechtsinformationen.bund.de';
export const lawId = /^eli\/bund\/[A-Za-z0-9_-]+\/\d{4}\/[A-Za-z0-9_-]+\/\d{4}-\d{2}-\d{2}\/\d+\/deu$/;
export const caseId = /^[A-Z0-9_-]{4,80}$/;
const pathPattern = /^\/v1\/(?:legislation|rechtsprechung)(?:\/[A-Za-z0-9_-]+)*(?:\.html)?$/;
const policy = { name: 'NeuRIS', rules: [{ hostname: 'testphase.rechtsinformationen.bund.de', paths: [pathPattern] }] };
const metadata = z.object({
  encoding: z.array(z.object({ encodingFormat: z.string(), contentUrl: z.string() })),
});
let blockedUntil = 0;
let next = 0;

async function request(path: string, params?: Record<string, string | number>) {
  const wait = Math.max(0, next - Date.now());
  if (wait > 5000) throw new Error('NeuRIS is busy. Retry later.');
  next = Date.now() + wait + 125;
  if (wait) await new Promise(resolve => setTimeout(resolve, wait));
  if (Date.now() < blockedUntil) throw new Error('NeuRIS rate limit. Retry later.');
  const result = await safeAxiosGet<unknown>(axios, base + path, policy, {
    params, responseType: path.endsWith('.html') ? 'text' : 'json',
    validateStatus: status => status === 200 || status === 429,
    maxContentLength: 24 * 1024 * 1024,
  });
  if (result.status === 429) {
    const seconds = Number(result.headers['retry-after']);
    blockedUntil = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
    throw new Error('NeuRIS rate limit. Retry later.');
  }
  return result.data;
}

export async function search<T>(kind: 'legislation' | 'rechtsprechung', schema: z.ZodType<T>, query: string, limit: number, page = 1) {
  const result = await request('/v1/' + kind, { searchTerm: query, size: limit, pageIndex: page - 1 });
  const parsed = z.object({
    totalItems: z.number(), member: z.array(z.object({ item: schema })),
  }).parse(result);
  return { hits: parsed.member.map(hit => hit.item), totalHits: parsed.totalItems };
}

export async function document<T>(path: string, schema: z.ZodType<T>) {
  const result = await request(path);
  const data = schema.parse(result);
  const html = metadata.parse(result).encoding.find(item => item.encodingFormat === 'text/html'
    && item.contentUrl.startsWith(path + '/') && pathPattern.test(item.contentUrl) && item.contentUrl.endsWith('.html'));
  if (!html) throw new Error('NeuRIS did not publish an HTML document for this ID.');
  const body = await request(html.contentUrl);
  if (typeof body !== 'string') throw new Error('NeuRIS returned invalid HTML.');
  const $ = load(body);
  $('script, style, template, nav, iframe, img').remove();
  if (!$('body').text().trim() || $('title').text().trim().match(/^(?:Error|Fehler|Not Found)\b/i)) {
    throw new Error('NeuRIS returned no usable text.');
  }
  $('a').each((_, link) => { $(link).replaceWith($(link).contents()); });
  return { data, $, url: base + html.contentUrl };
}

export function markdown(html: string) {
  const text = createBaseTurndownService().turndown(html).trim();
  if (!text) throw new Error('NeuRIS returned an empty document.');
  return text;
}
