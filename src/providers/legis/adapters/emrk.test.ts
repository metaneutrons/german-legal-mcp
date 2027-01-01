import { expect, it, vi } from 'vitest';
import { LegisProvider } from '../index.js';
import { LegislationClient } from '../client.js';
import { EmrkAdapter, spreadLines } from './emrk.js';

const sample = [
  'in der Fassung der Protokolle Nr. 11,\n14 und 15',
  ...[59, 6, 7, 9, 10, 6, 8, 11].map((count, i) => [
    ['Europäische Konvention\nzum Schutz der Menschenrechte\nund Grundfreiheiten\nRom, 4.XI.1950',
      'Zusatzprotokoll', ...[4, 6, 7, 12, 13, 16].map(n => 'Protokoll Nr. ' + n)][i],
    'Preamble',
    ...Array.from({ length: count }, (_, j) => 'ARTIKEL ' + (j + 1) + '\nHeading ' + i + '/' + j + '\nSample text'),
    'Geschehen zu Example',
  ].join('\n')),
].join('\n');

it('orders facing pages independently and removes footer numbers', () => {
  expect(spreadLines([
    { x: 320, y: 380, text: 'right' }, { x: 20, y: 40, text: 'second' },
    { x: 20, y: 370, text: 'first' }, { x: 30, y: 370, text: 'line' }, { x: 10, y: 18, text: '4' },
  ], 300)).toEqual(['first line', 'second', 'right']);
});

it('exposes article search, protocol outlines and attributed retrieval through MCP', async () => {
  const read = vi.fn(async () => sample);
  const adapter = new EmrkAdapter(read);
  const provider = new LegisProvider([adapter]);
  const call = async (name: string, args: object) =>
    (await provider.handleToolCall(name, { state: 'EMRK', ...args })).content[0]?.text;
  const aggregate = await new LegislationClient([adapter]).searchLegislation('Sample text', { sources: 'ALL', limit: 3 });
  expect(aggregate.results.map(hit => hit.id)).toEqual(['EMRK-1', 'EMRK-2', 'EMRK-3']);
  const [results, toc, body] = await Promise.all([
    call('legis_search', { query: 'Art. 6' }),
    call('legis_toc', { id: 'P1' }),
    call('legis_get', { id: 'P1-6' }),
  ]);
  expect(results).toContain('EMRK-6');
  expect(toc).toContain('P1-6');
  expect(body).toContain('Heading 1/5');
  expect(body).toContain('nichtamtliche deutsche Übersetzung');
  expect(body).not.toContain('Geschehen');
  expect(await call('legis_get', { id: 'EMRK' })).toContain('Preamble');
  expect(await call('legis_search', { query: 'Heading 0/58' })).toContain('EMRK-59');
  expect(read).toHaveBeenCalledTimes(1);
});

it('rejects impossible IDs before downloading', async () => {
  const read = vi.fn(async () => sample);
  const client = new LegislationClient([new EmrkAdapter(read)]);
  for (const id of ['P1-7', 'P2', 'EMRK-0', 'EMRK-6/7']) {
    await expect(client.getLegislation('EMRK', id)).rejects.toThrow(/Invalid/);
  }
  expect(read).not.toHaveBeenCalled();
});

it('discards incomplete or changed editions and expires the in-memory copy', async () => {
  vi.useFakeTimers();
  try {
    const read = vi.fn(async () => sample)
      .mockResolvedValueOnce(sample.replace('14 und 15', 'other'))
      .mockResolvedValueOnce(sample.replace('ARTIKEL 59', 'ARTIKEL 58'));
    const adapter = new EmrkAdapter(read);
    for (let n = 0; n < 2; n++) await expect(adapter.get('EMRK', 'EMRK')).rejects.toThrow(/edition/);
    expect(await adapter.toc('EMRK', 'EMRK')).toHaveLength(59);
    vi.advanceTimersByTime(6 * 3600_000);
    expect(await adapter.toc('EMRK', 'P16')).toHaveLength(11);
    expect(read).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});
