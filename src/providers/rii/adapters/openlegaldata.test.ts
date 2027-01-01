import { beforeEach, expect, it, vi } from 'vitest';
import { LegislationClient } from '../../legis/client.js';
import { OpenLegalDataLaws } from '../../legis/adapters/openlegaldata.js';
import { CaseLawClient } from '../client.js';
import { OpenLegalDataCases } from './openlegaldata.js';

const get = vi.hoisted(() => vi.fn());
vi.mock('axios', () => ({ default: { get } }));
beforeEach(() => get.mockReset());
const source = 'OPENLEGALDATA';

it('keeps anonymous quota available until explicitly selected', async () => {
  await new CaseLawClient([new OpenLegalDataCases()]).searchDecisions('x', { sources: 'ALL' });
  await new LegislationClient([new OpenLegalDataLaws()]).searchLegislation('x');
  expect(get).not.toHaveBeenCalled();
});

it('preserves ODbL attribution and fetches the individual law record', async () => {
  const client = new LegislationClient();
  const law = { id: 17, title: 'Datenschutz' };
  get.mockResolvedValueOnce({ data: { count: 1, results: [law] } })
    .mockResolvedValueOnce({ data: { ...law, book_code: 'BetrVG', section: '§ 79a', content: '<p>Sample</p><script>hidden</script>' } });
  const result = await client.search({ query: 'Datenschutz', sourceIds: ['de-legislation:OPENLEGALDATA'] });
  const doc = await client.get(result.results[0]!);
  expect(doc.reference.rights).toMatchObject({ licence: 'ODbL-1.0', redistribution: 'share-alike' });
  expect(doc.content.value).toContain('Sample');
  expect(doc.content.value).toContain('ODbL 1.0');
  expect(doc.content.value).not.toContain('hidden');
  expect(get.mock.calls[1]?.[0]).toMatch(/laws\/17\/$/);
});

it('pages decisions and resolves case metadata independently of the search slug', async () => {
  const client = new CaseLawClient();
  get.mockResolvedValueOnce({ data: { count: 3, results: [
    { id: 71, court: 'BAG', slug: 'bag-x', snippets: [{ text: '<em>Test</em>' }] },
  ] } }).mockResolvedValueOnce({ data: { id: 71, court: { name: 'BAG' }, file_number: 'X', content: '<p>Text</p>' } });
  const result = await client.searchDecisions('Test', { sources: [source], page: 2, limit: 1 });
  expect(get.mock.calls[0]?.[1].params).toEqual({ text: 'Test', page: 2, page_size: 1 });
  expect(result.results[0]).toMatchObject({ id: '71', snippet: 'Test' });
  expect(await client.getDecision(source, '71')).toMatchObject({ court: 'BAG', fileNumber: 'X', content: expect.stringContaining('ODbL') });
});

it('rejects invalid IDs and mismatched records', async () => {
  const client = new OpenLegalDataCases();
  await expect(client.get(source, '../17')).rejects.toThrow(/numeric/);
  expect(get).not.toHaveBeenCalled();
  get.mockResolvedValueOnce({ data: { id: 72, content: 'text', court: { name: 'BAG' } } });
  await expect(client.get(source, '71')).rejects.toThrow();
});

it('backs off across both collections on 429', async () => {
  get.mockResolvedValueOnce({ status: 429, headers: { 'retry-after': '60' } });
  await expect(new OpenLegalDataCases().get(source, '12')).rejects.toThrow(/rate limit/);
  await expect(new OpenLegalDataLaws().search(source, 'x', 1)).rejects.toThrow(/rate limit/);
  expect(get).toHaveBeenCalledTimes(1);
});
