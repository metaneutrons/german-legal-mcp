import { beforeEach, expect, it, vi } from 'vitest';
import { LegislationClient } from '../client.js';
import { CaseLawClient } from '../../rii/client.js';
import { NeurisLegislation } from './neuris.js';
import { NeurisDecisions } from '../../rii/adapters/neuris.js';

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get } }));
beforeEach(() => get.mockReset());
const id = 'eli/bund/bgbl-1/1998/s2955/2026-07-13/1/deu';
const law = { legislationIdentifier: id, name: 'Testgesetz' };
const html = (path: string) => [{ encodingFormat: 'text/html', contentUrl: path }];

it('follows a versioned federal hit through its TOC to the selected provision', async () => {
  const client = new LegislationClient([new NeurisLegislation()]);
  expect((await client.searchLegislation('x')).results).toEqual([]);
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValueOnce({ data: { totalItems: 1, member: [{ item: law }] } });
  const result = await client.searchLegislation('Test', { sources: ['NEURIS'] });
  expect(result.results[0]?.id).toBe(id);
  for (let n = 0; n < 2; n++) {
    get.mockResolvedValueOnce({ data: { ...law, encoding: html('/v1/legislation/' + id + '/law.html') } })
      .mockResolvedValueOnce({ data: '<body><div id="art-z1"><h2 class="einzelvorschrift">§ 1 Scope</h2>First</div>Other</body>' });
  }
  const [first] = await client.getTableOfContents('NEURIS', id);
  expect(first?.id).toBe(id + '#art-z1');
  const doc = await client.getLegislation('NEURIS', first!.id!);
  expect(doc.content).toContain('First');
  expect(doc.content).not.toContain('Other');
});

it('limits document retrieval to the matching edition and rejects arbitrary URLs', async () => {
  const adapter = new NeurisLegislation();
  await expect(adapter.get('NEURIS', '../law')).rejects.toThrow(/Invalid/);
  get.mockResolvedValueOnce({ data: { ...law, encoding: html('https://other.invalid/doc.html') } });
  await expect(adapter.get('NEURIS', id)).rejects.toThrow(/HTML/);
  expect(get).toHaveBeenCalledTimes(1);
});

it('keeps NeuRIS cases opt-in, pages from zero and follows the original number', async () => {
  const client = new CaseLawClient([new NeurisDecisions()]);
  await client.searchDecisions('x', { sources: 'ALL' });
  expect(get).not.toHaveBeenCalled();
  const number = 'KORE617842026';
  get.mockResolvedValueOnce({ data: { totalItems: 2, member: [{ item: { documentNumber: number, courtName: 'BGH' } }] } })
    .mockResolvedValueOnce({ data: { dokumentNummer: number, encoding: html('/v1/rechtsprechung/' + number + '/doc.html') } })
    .mockResolvedValueOnce({ data: '<title>BGH</title><p>Decision text</p>' });
  const result = await client.searchDecisions('x', { sources: ['NEURIS'], limit: 1, page: 2 });
  expect(get.mock.calls[0]?.[1].params.pageIndex).toBe(1);
  expect(result.results[0]?.id).toBe(number);
  expect((await client.getDecision('NEURIS', number)).content).toContain('Decision text');
  await expect(client.getDecision('NEURIS', 'abc/123')).rejects.toThrow(/Invalid/);
});
