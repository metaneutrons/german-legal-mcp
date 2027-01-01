import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LegisProvider } from './index.js';
import type { LegisAdapter, TocEntry } from './types.js';

const LONG = 'Dies ist der materielle Inhalt des Paragraphen mit ausreichender Länge. ';
const DOC_CONTENT =
  '# Allgemeines\n'
  + `## § 1 Zweck\n${LONG.repeat(3)}\n`
  + `## § 2 Geltungsbereich\n${LONG.repeat(3)}\n`
  + `### Art. 3 Sonderfall\n${LONG.repeat(2)}\n`;

// Heading-extraction adapter (no toc()).
const flat: LegisAdapter = {
  states: ['XX'] as unknown as LegisAdapter['states'],
  search: vi.fn(async () => [{ id: 'g1', title: 'Gesetz', subtitle: 'Kurz', date: '2020' }]),
  get: vi.fn(async () => ({ title: 'Gesetz X', content: DOC_CONTENT, url: 'http://x/g1' })),
};

// Adapter providing its own toc().
const tocEntries: TocEntry[] = [
  { id: 'section-1', depth: 0, num: '§ 1', title: 'Zweck' },
  { depth: 1, num: '', title: 'Unterpunkt' },
];
const structured: LegisAdapter = {
  states: ['YY'] as unknown as LegisAdapter['states'],
  search: vi.fn(async () => []),
  get: vi.fn(async () => ({ title: 'Y', content: DOC_CONTENT, url: 'http://y' })),
  toc: vi.fn(async () => tocEntries),
};

function provider(): LegisProvider {
  return new LegisProvider([flat, structured]);
}

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true }))); });

describe('LegisProvider', () => {
  it('dispatches search and formats results', async () => {
    const res = await provider().handleToolCall('legis_search', { query: 'q', state: 'XX' });
    expect(res.content[0].text).toContain('Found 1 results');
    expect(res.content[0].text).toContain('`g1`');
  });

  it('returns an empty search response without marking it as an error', async () => {
    const res = await provider().handleToolCall('legis_search', {
      query: 'Kammergesetz Heilberufe',
      state: 'YY',
    });

    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain('Found 0 results');
  });

  it('renders a document and saves it to a file', async () => {
    const res = await provider().handleToolCall('legis_get', { id: 'g1', state: 'XX' });
    expect(res.content[0].text).toContain('# Gesetz X');
    expect(res.content[0].text).toContain('**Source:** http://x/g1');

    const exportRoot = join(process.env.GLMCP_STATE_DIR!, 'exports');
    await mkdir(exportRoot, { recursive: true });
    const dir = await mkdtemp(join(exportRoot, 'legis-')); dirs.push(dir);
    const file = join(dir, 'g.md');
    const saved = await provider().handleToolCall('legis_get', { id: 'g1', state: 'XX', save_path: file });
    expect(saved.content[0].text).toMatch(/saved|gespeichert|→|wrote/i);
    expect(await readFile(file, 'utf-8')).toContain('Gesetz X');
  });

  it('extracts a TOC from document headings with depth and range filters', async () => {
    const all = await provider().handleToolCall('legis_toc', { id: 'g1', state: 'XX' });
    expect(all.content[0].text).toContain('§ 1 Zweck');
    expect(all.content[0].text).toContain('Art. 3 Sonderfall');

    const shallow = await provider().handleToolCall('legis_toc', { id: 'g1', state: 'XX', depth: 1 });
    expect(shallow.content[0].text).not.toContain('Art. 3'); // depth 2 filtered out

    const ranged = await provider().handleToolCall('legis_toc', { id: 'g1', state: 'XX', from: '§ 1', to: '§ 2' });
    expect(ranged.content[0].text).toContain('§ 1');
    expect(ranged.content[0].text).toContain('§ 2');
    expect(ranged.content[0].text).not.toContain('Art. 3');
  });

  it('uses an adapter-provided toc() when available', async () => {
    const res = await provider().handleToolCall('legis_toc', { id: 'x', state: 'YY' });
    expect(structured.toc).toHaveBeenCalledWith('YY', 'x');
    expect(res.content[0].text).toContain('§ 1 Zweck');
    expect(res.content[0].text).toContain('ID: `section-1`');
    expect(res.content[0].text).toContain('**Unterpunkt**'); // num-less entry rendered bold
  });

  it('lists supported jurisdictions', async () => {
    const res = await provider().handleToolCall('legis_states', {});
    expect(res.content[0].text).toContain('| BUND |');
    expect(res.content[0].text).toContain('gesetze-bayern.de');
  });

  it('errors on an unknown tool and an unsupported state', async () => {
    const p = provider();
    expect((await p.handleToolCall('legis_bogus', {})).isError).toBe(true);
    await expect(p.handleToolCall('legis_search', { query: 'q', state: 'ZZ' }))
      .rejects.toThrow(/not yet supported/i);
  });

  it('shuts down cleanly', async () => {
    await expect(provider().shutdown()).resolves.toBeUndefined();
  });
});

it('requires a bare BUND identifier and a destination for full_text', async () => {
  await expect(provider().handleToolCall('legis_get', { state: 'BUND', id: 'bgb', full_text: true })).rejects.toThrow(/save_path/);
  await expect(provider().handleToolCall('legis_get', { state: 'BUND', id: 'bgb/1', full_text: true, save_path: '/tmp/test.md' })).rejects.toThrow(/bare law/);
});

it('accepts ALL for search only and shares result slots even with a failed source', async () => {
  const search = vi.fn(async (source: string) => {
    if (source === 'BW') throw new Error('upstream private detail');
    if (source === 'BY') throw new Error('HTTP 429');
    return [1, 2].map(n => ({
      id: source + '-' + n, title: 'Same title', subtitle: '', date: '', url: 'https://example.org/' + source,
    }));
  });
  const states = ['BUND', 'NEURIS', 'OPENLEGALDATA', 'EMRK', 'BW', 'BY'];
  const p = new LegisProvider([{ states, search, get: vi.fn() }]);
  const schema = (name: string) => p.getTools().find(tool => tool.name === name)!.inputSchema;
  const args = { state: 'ALL', query: 'example', limit: 4 };
  expect(schema('legis_search').safeParse(args).success).toBe(true);
  for (const name of ['legis_get', 'legis_toc']) {
    expect(schema(name).safeParse({ state: 'ALL', id: 'my-law' }).success).toBe(false);
  }
  const text = (await p.handleToolCall('legis_search', args)).content[0].text;
  expect(search).toHaveBeenCalledTimes(states.length);
  for (const state of states.slice(0, 4)) expect(text).toContain('State: ' + state);
  expect(text).toContain('BW, BY (rate limited)');
  expect(text).not.toContain('private detail');
  expect(text).toContain('Found 4 results');
  search.mockClear();
  await p.handleToolCall('legis_search', { ...args, state: 'EMRK' });
  expect(search).toHaveBeenCalledTimes(1);
});

it('preserves alternative IDs for a shared official URL without merging distinct articles in a booklet', async () => {
  const p = new LegisProvider([{
    states: ['BUND', 'NEURIS', 'EMRK'], get: vi.fn(),
    search: async state => (state === 'EMRK' ? ['Art 1', 'Art 2'] : ['Law']).map(title => ({
      title, id: state + title, subtitle: '', date: '', url: 'https://example.org/text',
    })),
  }]);
  const text = (await p.handleToolCall('legis_search', { state: 'ALL', query: 'law' })).content[0].text;
  expect(text).toContain('Found 3 results');
  expect(text).toContain('Also available: NEURIS:NEURISLaw');
});

it('labels federal full-text fallback and never redirects failed state searches or empty hits', async () => {
  const timeout = Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const search = vi.fn(async (source: string, query: string) => {
    if (query === 'none') return [];
    if (source !== 'NEURIS') throw timeout;
    return [{ title: 'Sample', subtitle: 'test', id: 'eli/test', date: '' }];
  });
  const p = new LegisProvider([{ states: ['BUND', 'NEURIS', 'BW'], search, get: vi.fn() }]);
  const run = (state: string, query = 'law') => p.handleToolCall('legis_search', { query, state });
  expect((await run('BUND')).content[0].text).toMatch(/BUND timed out.*incomplete[\s\S]*State: NEURIS/);
  await expect(run('BW')).rejects.toBe(timeout);
  expect((await run('BUND', 'none')).content[0].text).toContain('Found 0 results');
  expect(search.mock.calls.map(call => call[0])).toEqual(['BUND', 'NEURIS', 'BW', 'BUND']);
});
