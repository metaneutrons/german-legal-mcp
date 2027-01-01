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

  it('omits the metadata block when the head has no key/value rows', async () => {
    jportalGetDocument.mockResolvedValue({
      head: '<table></table>', text: '<p>Body.</p>', title: 'T', permalink: 'u',
    });
    const entry = await new JPortalAdapter().get('RP', 'xNN00000000001');
    expect(entry.content).not.toContain('---');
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
