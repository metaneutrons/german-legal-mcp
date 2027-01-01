import axios from 'axios';
import { load } from 'cheerio';
import { z } from 'zod';
import { safeAxiosGet } from '../network-policy.js';
import { createBaseTurndownService } from '../converter.js';

const origin = 'https://de.openlegaldata.io';
const policy = { name: 'Open Legal Data', rules: [{
  hostname: 'de.openlegaldata.io', paths: [/^\/api\/(?:cases|laws)\/(?:search|[1-9]\d{0,14})\/$/],
}] };
export const attribution = 'Open Legal Data (https://de.openlegaldata.io/) · ODbL 1.0 (https://opendatacommons.org/licenses/odbl/1-0/)';
export const recordId = z.number().int().positive().max(999_999_999_999_999);
let retryAt = 0;

async function request(url: string, params?: Record<string, string | number>) {
  if (Date.now() < retryAt) throw new Error('Open Legal Data rate limit. Retry later.');
  const result = await safeAxiosGet<unknown>(axios, url, policy, {
    params, responseType: 'json', maxContentLength: 12 * 1024 * 1024,
    validateStatus: status => [200, 404, 429].includes(status),
  });
  if (result.status === 404) throw new Error('Open Legal Data record not found.');
  if (result.status === 429) {
    const seconds = Number(result.headers['retry-after']);
    retryAt = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
    throw new Error('Open Legal Data rate limit. Retry later.');
  }
  return result.data;
}

type Collection = 'cases' | 'laws';
export function recordUrl(kind: Collection, id: number) {
  return `${origin}/api/${kind}/${id}/`;
}

// Share identical in-flight requests and cache validated search pages only.
// A short TTL and byte budget bound both staleness and process memory.
const pages = new Map<string, { expires: number; json: string }>();
const pending = new Map<string, Promise<unknown>>();
const budget = 2 * 1024 * 1024;
let bytes = 0;

function remove(key: string) {
  const page = pages.get(key);
  if (page) bytes -= Buffer.byteLength(page.json);
  pages.delete(key);
}

export async function search<T>(kind: Collection, item: z.ZodType<T>, text: string, limit: number, page = 1) {
  const key = JSON.stringify([kind, text, page, limit]);
  const schema = z.object({ count: z.number(), results: z.array(item) });
  const cached = pages.get(key);
  if (cached && cached.expires > Date.now()) return schema.parse(JSON.parse(cached.json));
  remove(key);
  const existing = pending.get(key);
  if (existing) return schema.parse(await existing);
  const task = request(`${origin}/api/${kind}/search/`, { text, page, page_size: limit });
  pending.set(key, task);
  try {
    const data = schema.parse(await task);
    const json = JSON.stringify(data);
    const size = Buffer.byteLength(json);
    if (size <= budget) {
      while (pages.size >= 100 || bytes + size > budget) remove(pages.keys().next().value!);
      pages.set(key, { expires: Date.now() + 15 * 60_000, json });
      bytes += size;
    }
    return data;
  } finally {
    pending.delete(key);
  }
}

export async function retrieve<T>(kind: Collection, id: string, schema: z.ZodType<T>) {
  if (!/^[1-9]\d{0,14}$/.test(id)) throw new Error('Expected a numeric Open Legal Data ID.');
  const url = recordUrl(kind, Number(id));
  const result = await request(url);
  const fields = z.object({ id: z.literal(Number(id)), content: z.string() }).parse(result);
  const $ = load(fields.content);
  $('script, style, iframe, img, template').remove();
  $('a').each((_, node) => { $(node).replaceWith($(node).contents()); });
  const body = createBaseTurndownService().turndown($('body').html() ?? '').trim();
  if (!body) throw new Error('Open Legal Data returned no text.');
  return { data: schema.parse(result), url, content: `${body}\n\n---\nSource: ${attribution} · Record ${id}: ${url}` };
}
