import { describe, expect, it, vi, beforeEach } from 'vitest';

const { jportalSearch, jportalGetDocument } = vi.hoisted(() => ({
  jportalSearch: vi.fn(),
  jportalGetDocument: vi.fn(),
}));
vi.mock('../../../shared/clients/jportal.js', () => ({
  jportalSearch,
  jportalGetDocument,
  JPORTAL_STATES: ['HE', 'RP'],
}));

import { JPortalAdapter } from './jportal.js';

beforeEach(() => { jportalSearch.mockReset(); jportalGetDocument.mockReset(); });

describe('JPortalAdapter', () => {
  it('reranks and deduplicates jPortal section hits to root laws', async () => {
    jportalSearch.mockResolvedValue([
      {
        docId: 'jlr-FooNN00000000003',
        title: '§ 2 HGes',
        subtitle: 'Landesnorm Hessen | - Einzelregel | Hessisches Gesetz (HGes) vom 1. Januar 2020 | gültig ab: 2020',
        date: '2020-01-01',
      },
      {
        docId: 'jlr-Foo',
        title: 'HGes',
        subtitle: 'Landesnorm Hessen | Hessisches Gesetz (HGes) vom 1. Januar 2020 | gültig ab: 2020',
        date: '2020-01-01',
      },
    ]);

    const results = await new JPortalAdapter().search('HE', 'HGes', 5);

    expect(jportalSearch).toHaveBeenCalledWith('HE', 'HGes', 100);
    expect(results).toEqual([
      {
        id: 'jlr-Foo',
        sections: [{ id: 'jlr-FooNN00000000003', title: '§ 2 HGes' }],
        title: 'HGes',
        subtitle: 'Landesnorm Hessen | Hessisches Gesetz (HGes) vom 1. Januar 2020 | gültig ab: 2020',
        date: '2020-01-01',
      },
    ]);
  });

  it('prepends parsed metadata to the rendered document body', async () => {
    jportalGetDocument.mockResolvedValue({
      head: '<table><tr><th>Gültig ab:</th><td>2020</td></tr></table>',
      text: '<h2>§ 1</h2><p>Inhalt.</p>',
      title: 'Hessisches Gesetz',
      permalink: 'https://example.test/jlr-Foo',
    });

    const entry = await new JPortalAdapter().get('HE', 'jlr-FooNN00000000003');

    expect(entry.title).toBe('Hessisches Gesetz');
    expect(entry.content).toContain('**Gültig ab:** 2020'); // metadata block
    expect(entry.content).toContain('§ 1');
    expect(entry.content).toContain('---'); // separator between metadata and body
    expect(entry.url).toBe('https://example.test/jlr-Foo');
  });

  it('reports unknown validity when dates are absent', async () => {
    jportalGetDocument.mockResolvedValue({
      head: '<table></table>', text: '<p>Body.</p>', title: 'T', permalink: 'u',
    });
    const entry = await new JPortalAdapter().get('RP', 'xNN00000000001');
    expect(entry.content).toContain('could not be established');
    expect(entry.content).toContain('Body');
  });

  it('uses the full edition and follows an actual section identifier', async () => {
    const adapter = new JPortalAdapter();
    const id = 'jlr-FooNN00000000004';
    const html = `<a name="jlr-OtherNN00000000004"></a><h6>§ 99 Foreign</h6>
      <a name="${id}"></a><div><h6>§&nbsp;1<br>Zweck</h6><p>Normtext</p></div>
      <a name="${id}"></a><h6>§ 1 Duplicate</h6>`;
    jportalGetDocument.mockResolvedValue({ head: '', text: html, title: 'Gesetz', permalink: 'u' });
    expect((await adapter.get('HE', 'jlr-Foo')).content).toContain('Normtext');
    expect(jportalGetDocument).toHaveBeenCalledWith('HE', 'jlr-Foo', 'X');
    jportalGetDocument.mockClear();
    const entries = await adapter.toc('HE', id);
    expect(entries).toEqual([{ id, depth: 1, num: '§ 1', title: 'Zweck' }]);
    expect(jportalGetDocument).not.toHaveBeenCalled();
    jportalGetDocument.mockResolvedValue({ head: '', text: '<p>Normtext</p>', title: '§ 1', permalink: 'u' });
    expect((await adapter.get('HE', entries[0]!.id!)).content).toContain('Normtext');
    expect(jportalGetDocument).toHaveBeenLastCalledWith('HE', id, 'S');
  });

  it('rejects a title page even if the metadata passes the length threshold', async () => {
    jportalGetDocument.mockResolvedValue({ head: '', text: '<h1>Gesetz</h1>' + 'Stand '.repeat(60) });
    await expect(new JPortalAdapter().get('HE', 'jlr-Foo')).rejects.toThrow(/no section anchors/);
    await expect(new JPortalAdapter().toc('HE', 'jlr-Foo')).rejects.toThrow(/no section anchors/);
  });
});

it.each([
  ['01.01.2015', '31.12.2018', 'Historical version'],
  ['2099-01-01', '', 'Future version'],
  ['01.01.2015', '', 'could not be established'],
  ['31.02.2015', '31.12.2099', 'could not be established'],
  ['01.01.2015', '31.12.2099', ''],
])('preserves the requested text for validity %s to %s', async (start, end, notice) => {
  jportalGetDocument.mockResolvedValue({
    head: `<table><tr><th>Gültig&nbsp;ab:</th><td>${start}</td></tr>
      <tr><th>Gültig bis:</th><td>${end}</td></tr></table>
      <a href="https://other.invalid/perma?j=Wrong">wrong</a><a href="/perma?j=GemO_HE_!_62">current</a>`,
    text: '<p>Requested text</p>', title: '§ 62', permalink: 'https://example.test/perma?d=test',
  });
  const { content } = await new JPortalAdapter().get('HE', 'fooNN00000001');
  expect(content).toContain('Requested text');
  expect(content).toContain('https://example.test/perma?j=GemO_HE_!_62');
  expect(content).not.toContain('Wrong');
  if (notice) expect(content).toContain(notice);
  else expect(content).not.toMatch(/^>/);
});

it('explains invalid section suffixes and missing provisions while preserving upstream failures', async () => {
  const adapter = new JPortalAdapter();
  await expect(adapter.get('HE', 'jlr-FooNN123')).rejects.toThrow(/legis_toc/);
  expect(jportalGetDocument).not.toHaveBeenCalled();
  jportalGetDocument.mockRejectedValueOnce({ response: { status: 404 } });
  await expect(adapter.get('HE', 'jlr-FooNN00000001')).rejects.toThrow(/legis_toc with jlr-Foo/);
  const failure = { response: { status: 500 } };
  jportalGetDocument.mockRejectedValueOnce(failure);
  await expect(adapter.get('HE', 'jlr-FooNN00000001')).rejects.toBe(failure);
});
