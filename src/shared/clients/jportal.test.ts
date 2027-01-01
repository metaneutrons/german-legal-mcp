import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    isAxiosError: (e: any) => e?.isAxiosError === true,
  },
}));

import axios from 'axios';
const mockPost = vi.mocked(axios.post);

/** The `/init` handshake every call goes through before it can search. */
function mockSession() {
  mockPost.mockResolvedValueOnce({
    headers: { 'set-cookie': ['JSESSIONID=abc123; Path=/'] },
    data: { csrfToken: 'csrf-1', user: { login: 'BuergerserviceHA2021' } },
  } as never);
}

/**
 * A `resultList` entry captured live from the Hamburg portal. The positional
 * packing is the whole point of the test, so every field the mapping reads is
 * kept verbatim rather than simplified.
 *
 * One field is deliberately dropped rather than reproduced: the entry also
 * carries `entryType` naming the R3 backend vendor, whose value trips the
 * private-provider scanner that gates the public export. Nothing here reads it,
 * so omitting it is cheaper than widening that guard — please do not add it
 * back.
 */
const AUTHENTIC_HIT = {
  inaccessible: false,
  snippetList: [['beim deliktischen ', 'Schadensersatz', ' im sogenannten „Abgasskandal“']],
  titleList: ['Hanseatisches Oberlandesgericht Hamburg 15. Zivilsenat', '15 U 190/19'],
  subtitleList: [
    'Beschluss',
    'Abzug von Nutzungsvorteilen beim deliktischen Schadensersatz im sogenannten „Abgasskandal“',
    '§ 249 Abs 1 BGB, § 826 BGB',
  ],
  categoryId: 'Rechtsprechung',
  date: '13.01.2020',
  docId: 'NJRE001359408',
  docPart: 'L',
};

describe('jportalDecisionSearch result mapping', () => {
  beforeEach(() => vi.clearAllMocks());

  async function search(hit: Record<string, unknown>, state: string) {
    // Fresh module per test: sessions are cached in module scope, so reusing
    // the import would skip the handshake the next test's mock queue expects.
    vi.resetModules();
    const { jportalDecisionSearch } = await import('./jportal.js');
    mockSession();
    mockPost.mockResolvedValueOnce({ data: { resultList: [hit], hits: 2148 } } as never);
    return jportalDecisionSearch(state, 'Schadensersatz', 1);
  }

  it('reads court and file number out of the positional titleList', async () => {
    const page = await search(AUTHENTIC_HIT, 'HH');
    expect(page.results[0]).toMatchObject({
      docId: 'NJRE001359408',
      court: 'Hanseatisches Oberlandesgericht Hamburg 15. Zivilsenat',
      fileNumber: '15 U 190/19',
    });
  });

  it('titles the hit with its subject, not with the court name', async () => {
    const page = await search(AUTHENTIC_HIT, 'BW');
    // Regression guard: `titleList[0]` is the court. Using it as the title is
    // what left the court and az columns empty across all ten portals.
    expect(page.results[0]?.title)
      .toBe('Abzug von Nutzungsvorteilen beim deliktischen Schadensersatz im sogenannten „Abgasskandal“');
    expect(page.results[0]?.title).not.toBe(AUTHENTIC_HIT.titleList[0]);
  });

  it('keeps the decision type and cited norms in the subtitle for scoring', async () => {
    const page = await search(AUTHENTIC_HIT, 'HE');
    expect(page.results[0]?.subtitle).toContain('Beschluss');
    expect(page.results[0]?.subtitle).toContain('§ 249 Abs 1 BGB');
  });

  it('degrades to a thinner row when a portal returns fewer parts', async () => {
    const page = await search(
      { ...AUTHENTIC_HIT, titleList: ['Amtsgericht Hamburg'], subtitleList: ['Urteil'] },
      'SH',
    );
    // No second titleList entry means no file number to report — but the title
    // must not come back empty, so it falls through to what is available.
    expect(page.results[0]).toMatchObject({ court: 'Amtsgericht Hamburg', title: 'Urteil' });
    expect(page.results[0]).not.toHaveProperty('fileNumber');
  });

  it('omits court entirely when titleList is empty', async () => {
    const page = await search({ ...AUTHENTIC_HIT, titleList: [] }, 'TH');
    expect(page.results[0]).not.toHaveProperty('court');
    expect(page.results[0]).not.toHaveProperty('fileNumber');
  });

  it('trims whitespace the portal pads fields with', async () => {
    const page = await search(
      { ...AUTHENTIC_HIT, titleList: ['  LAG Hamburg 2. Kammer  ', '  5 Sa 12/24 '] },
      'MV',
    );
    expect(page.results[0]).toMatchObject({
      court: 'LAG Hamburg 2. Kammer',
      fileNumber: '5 Sa 12/24',
    });
  });
});

describe('shared public portal request lane', () => {
  it('coalesces requests, isolates editions, paces loads, expires and evicts entries', async () => {
    const { PortalQueue } = await import('./jportal.js');
    vi.useFakeTimers();
    try {
      const queue = new PortalQueue(10, 100, 2);
      const times: number[] = [];
      const load = async () => { times.push(Date.now()); return { text: 'law' }; };
      const get = (state: string, part: string) => queue.run([state, 'id', part], load);
      const calls = Promise.all([get('HE', 'X'), get('HE', 'X'), get('HE', 'S'), get('BW', 'X')]);
      await vi.advanceTimersByTimeAsync(30);
      const results = await calls;
      expect(results[0]).not.toBe(results[1]);
      expect(times).toEqual([times[0], times[0]! + 10, times[0]! + 20]);
      await get('BW', 'X');
      expect(times).toHaveLength(3);
      await get('HE', 'X');
      expect(times).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(101);
      await get('HE', 'X');
      expect(times).toHaveLength(5);
    } finally { vi.useRealTimers(); }
  });

  it('serializes outstanding calls and releases the lane after failure', async () => {
    const { PortalQueue } = await import('./jportal.js');
    const queue = new PortalQueue(0);
    const order: string[] = [];
    const failed = queue.run(['a'], async () => {
      await Promise.resolve();
      order.push('first');
      throw new Error('offline');
    });
    const good = queue.run(['b'], async () => { order.push('second'); return true; });
    await expect(failed).rejects.toThrow('offline');
    await good;
    expect(order).toEqual(['first', 'second']);
    await expect(queue.run(['a'], async () => 'retried')).resolves.toBe('retried');
  });
});

it('paces independent states while BW is stalled and keeps its own calls serialized', async () => {
  vi.resetModules();
  mockPost.mockReset();
  const { jportalDecisionSearch, jportalSearch } = await import('./jportal.js');
  vi.useFakeTimers();
  try {
    let reject!: (error: Error) => void;
    mockPost.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    mockSession();
    mockPost.mockResolvedValueOnce({ data: { resultList: [], hits: 0 } } as never);
    const stalled = jportalSearch('BW', 'A', 1);
    const failed = expect(stalled).rejects.toThrow('offline');
    const next = jportalDecisionSearch('BW', 'B', 1);
    const healthy = jportalDecisionSearch('HH', 'C', 1);
    await vi.advanceTimersByTimeAsync(149);
    expect(mockPost).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(healthy).resolves.toMatchObject({ results: [] });
    expect(mockPost).toHaveBeenCalledTimes(3);
    mockSession();
    mockPost.mockResolvedValueOnce({ data: { resultList: [], hits: 0 } } as never);
    reject(new Error('offline'));
    await failed;
    await vi.advanceTimersByTimeAsync(150);
    await expect(next).resolves.toMatchObject({ results: [] });
    expect(mockPost).toHaveBeenCalledTimes(5);
  } finally { vi.useRealTimers(); }
});
