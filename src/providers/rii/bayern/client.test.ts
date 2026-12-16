import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mockAxios } = vi.hoisted(() => ({ mockAxios: { get: vi.fn(), post: vi.fn() } }));
vi.mock('axios', () => ({ default: mockAxios }));

import { searchBayern, fetchBayernDecision } from './client.js';

beforeEach(() => { mockAxios.get.mockReset(); mockAxios.post.mockReset(); });

describe('rii bayern client', () => {
  it('opens a session then parses Y- decision links, honouring the limit', async () => {
    mockAxios.get.mockResolvedValue({
      data: '<input name="__RequestVerificationToken" value="rvt">',
      headers: { 'set-cookie': ['sess=1; Path=/'] },
    });
    mockAxios.post.mockResolvedValue({
      data:
        '<div><a class="hltitel" href="/Content/Document/Y-300-Z-BECKRS-2020-1">BayObLG Beschluss</a>'
        + '<p class="hlSubTitel">Leitsatz hier</p></div>'
        + '<div><a class="hltitel" href="/Content/Document/Y-300-Z-BECKRS-2020-2">Zweiter</a></div>'
        + '<a class="hltitel" href="/Content/Document/NotY-1">ignored, not a decision</a>',
    });

    const page = await searchBayern('mietrecht', 1);

    expect(page.results).toEqual([
      { title: 'BayObLG Beschluss', docId: 'Y-300-Z-BECKRS-2020-1', subtitle: 'Leitsatz hier' },
    ]);
    // The CSRF token + cookie from the session were sent with the search POST.
    const [, body, cfg] = mockAxios.post.mock.calls[0];
    expect(body).toContain('rvt');
    expect(cfg.headers.Cookie).toBe('sess=1');
  });

  it('filters a statute-only first page before limiting and keeps the decision pager', async () => {
    const facet = '/Search/Filter/DOKTYP/rspr';
    const link = `<a href="${facet}">Gerichtsentscheidungen</a>`;
    mockAxios.post.mockResolvedValue({
      data: `100 Treffer <a class="hltitel" href="/Content/Document/BayDSG">Gesetz</a>${link}`,
    });
    mockAxios.get.mockImplementation(async (url: string) => {
      if (url.endsWith(facet)) return {
        data: '4 Treffer in 3 Gerichtsentscheidungen <a class="hltitel" href="/Content/Document/Y-1">First</a>',
      };
      if (url.endsWith('/Search/Page/2')) return {
        data: `${link}<a class="hltitel" href="/Content/Document/Y-2">Second</a>`,
      };
      return { data: '<input name="__RequestVerificationToken" value="rvt">', headers: { 'set-cookie': ['sess=1'] } };
    });

    const first = await searchBayern('Datenschutz', 1);
    expect(first.totalHits).toBe(3);
    expect(first.results[0]?.docId).toBe('Y-1');
    expect(mockAxios.get).toHaveBeenLastCalledWith('https://www.gesetze-bayern.de' + facet,
      expect.objectContaining({ headers: expect.objectContaining({ Cookie: 'sess=1' }) }));
    expect((await searchBayern('Datenschutz', 1, 2)).results[0]?.docId).toBe('Y-2');
  });

  it('fetches raw decision HTML by document id', async () => {
    mockAxios.get.mockResolvedValue({ data: '<html>decision</html>' });
    await expect(fetchBayernDecision('Y-300-Z-BECKRS-2020-1')).resolves.toBe('<html>decision</html>');
  });
});
