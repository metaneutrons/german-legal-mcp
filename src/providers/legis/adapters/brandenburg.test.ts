import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mockAxios } = vi.hoisted(() => ({ mockAxios: { get: vi.fn(), post: vi.fn() } }));
vi.mock('axios', () => ({ default: mockAxios }));

import { assertLegisDocumentId, LEGIS_BRANDENBURG_POLICY } from '../network-policy.js';
import { assertUrlAllowed } from '../../../shared/network-policy.js';
import { BrandenburgAdapter } from './brandenburg.js';

beforeEach(() => { mockAxios.get.mockReset(); mockAxios.post.mockReset(); });

describe('BrandenburgAdapter', () => {
  it('keeps only Vorschrift links (gesetze/verordnungen/...) from the results', async () => {
    mockAxios.get.mockResolvedValue({ data: '', headers: { 'set-cookie': ['c=1; Path=/'] } });
    mockAxios.post.mockResolvedValue({
      data: '<a href="/gesetze/bbgnatschg">Brandenburgisches Naturschutzausführungsgesetz (BbgNatSchAG)</a>'
        + '<a href="/gesetze/list">list ignored</a>'
        + '<a href="/impressum">chrome ignored</a>',
    });

    const results = await new BrandenburgAdapter().search('BB', 'naturschutz', 10);

    expect(results).toEqual([
      {
        id: 'gesetze/bbgnatschg',
        title: 'Brandenburgisches Naturschutzausführungsgesetz (BbgNatSchAG)',
        subtitle: '',
        date: '',
      },
    ]);
  });

  it('tries Brandenburg abbreviation suffix aliases', async () => {
    mockAxios.get.mockResolvedValue({ data: '', headers: { 'set-cookie': ['c=1; Path=/'] } });
    mockAxios.post
      .mockResolvedValueOnce({ data: '' })
      .mockResolvedValueOnce({
        data: '<a href="/gesetze/vwvfgbbg">Verwaltungsverfahrensgesetz für das Land Brandenburg (VwVfGBbg)</a>',
      })
      .mockResolvedValueOnce({ data: '' });

    const results = await new BrandenburgAdapter().search('BB', 'BbgVwVfG', 10);

    expect(mockAxios.post).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.stringContaining('VwVfGBbg'),
      expect.any(Object),
    );
    expect(results[0]).toEqual({
      id: 'gesetze/vwvfgbbg',
      title: 'Verwaltungsverfahrensgesetz für das Land Brandenburg (VwVfGBbg)',
      subtitle: '',
      date: '',
    });
  });

  it('renders a document to markdown', async () => {
    mockAxios.get.mockResolvedValue({
      data: '<title>BbgNatSchG</title>'
        + '<div class="services">x</div>'
        + '<div class="reiterbox_innen_2"><h2>§ 1</h2><p>Schutz.</p></div>',
    });

    const entry = await new BrandenburgAdapter().get('BB', 'gesetze/bbgnatschg');

    expect(entry.title).toBe('BbgNatSchG');
    expect(entry.content).toContain('§ 1');
    expect(entry.content).toContain('Schutz');
    expect(entry.content).not.toContain('x');
  });
});

it('resolves the constitution from search and accepts the exact BRAVORS legacy route', async () => {
  const adapter = new BrandenburgAdapter();
  mockAxios.get.mockResolvedValue({ data: '<title>Verfassung des Landes Brandenburg</title><div class="reiterbox_innen_2">Artikel 1</div>' });
  const [hit] = await adapter.search('BB', 'Verfassung des Landes Brandenburg', 1);
  expect(hit?.id).toBe(assertLegisDocumentId('BB', '/de/gesetze-212792'));
  expect((await adapter.get('BB', hit!.id)).content).toContain('Artikel 1');
  expect(mockAxios.post).not.toHaveBeenCalled();
  for (const id of ['de/gesetze-111111', 'de/../gesetze-212792', 'https://other.invalid/']) {
    expect(() => assertLegisDocumentId('BB', id)).toThrow();
    expect(() => assertUrlAllowed(`https://bravors.brandenburg.de/${id}`, LEGIS_BRANDENBURG_POLICY)).toThrow();
  }
});
