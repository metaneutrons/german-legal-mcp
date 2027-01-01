import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('NeuRIS discovery contract', () => {
  function htmlPath(encodings: { encodingFormat: string; contentUrl: string }[]) {
    return encodings.find(item => item.encodingFormat === 'text/html'
      && item.contentUrl.startsWith('/v1/legislation/eli/'))?.contentUrl;
  }

  it('uses the expression and format-specific path rather than a work identifier', () => {
    const path = '/v1/legislation/eli/bund/bgbl-1/1998/s2955/2026-07-13/1/deu/2026-11-16/regelungstext-1.html';
    expect(htmlPath([{ encodingFormat: 'text/xml', contentUrl: 'other' },
      { encodingFormat: 'text/html', contentUrl: path }])).toBe(path);
    expect(htmlPath([])).toBeUndefined();
  });

  it.skipIf(process.env.GLMCP_SOURCE_PROBES !== '1')('follows law and case search results to documents', async () => {
    const base = 'https://testphase.rechtsinformationen.bund.de/v1/';
    const law = await (await fetch(base + 'legislation?searchTerm=Kakao&size=1')).json();
    const path = htmlPath(law.member[0].item.encoding);
    if (!path) throw new Error('No HTML expression');
    const text = await (await fetch(new URL(path, base))).text();
    expect(text).toContain(law.member[0].item.abbreviation);
    const cases = await (await fetch(base + 'rechtsprechung?court=BGH&size=1')).json();
    const { documentNumber, ecli } = cases.member[0].item;
    const record = await (await fetch(base + 'rechtsprechung/' + encodeURIComponent(documentNumber))).json();
    expect(record).toMatchObject({ dokumentNummer: documentNumber, ecli });
  }, 45_000);
});

describe('Open Legal Data comparison', () => {
  type RecordKey = { court: string; date: string; docket: string; ecli?: string };
  function candidate(a: RecordKey, b: RecordKey) {
    if (a.ecli && b.ecli) return a.ecli.toUpperCase() === b.ecli.toUpperCase();
    const normalize = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
    return Boolean(a.date && a.court && normalize(a.docket)) && a.date === b.date && a.court === b.court
      && normalize(a.docket) === normalize(b.docket);
  }
  it('requires complete fallback metadata and respects conflicting ECLIs', () => {
    const hb = { court: 'OVG HB', docket: '2 B 97/26', date: '2026-11-10' };
    expect(candidate(hb, { ...hb, docket: '2B97/26' })).toBe(true);
    expect(candidate(hb, { ...hb, court: 'OVG SN' })).toBe(false);
    expect(candidate({ ...hb, ecli: 'A' }, { ...hb, ecli: 'B' })).toBe(false);
    expect(candidate({ ...hb, date: '' }, { ...hb, date: '' })).toBe(false);
  });

  it.skipIf(process.env.GLMCP_SOURCE_PROBES !== '1')('checks both court filters against returned decisions', async () => {
    for (const id of [364, 982]) {
      const result = await (await fetch(`https://de.openlegaldata.io/api/cases/?court=${id}`)).json();
      expect(result.count).toBeGreaterThan(0);
      expect(result.results[0].court.id).toBe(id);
      expect(result.results[0].file_number).toBeTruthy();
    }
  }, 45_000);
});

describe('German Convention booklet', () => {
  function articles(text: string) {
    const main = text.split(/^Zusatzprotokoll\s*$/m)[0]!;
    return [...main.matchAll(/^ARTIKEL (\d+)\r?\n([\s\S]*?)(?=^ARTIKEL \d+\r?\n|(?![\s\S]))/gm)];
  }

  it('keeps the first article of a protocol separate from the Convention', () => {
    const result = articles('ARTIKEL 1\nFirst\nARTIKEL 2\nSecond\nZusatzprotokoll\nARTIKEL 1\nOther');
    expect(result.map(match => match[2]?.trim())).toEqual(['First', 'Second']);
  });

  it.skipIf(process.env.GLMCP_SOURCE_PROBES !== '1')('checks the edition, numbering and Article 6 heading', async () => {
    const pdf = await fetch('https://www.echr.coe.int/documents/d/echr/convention_deu');
    expect(pdf.ok).toBe(true);
    const text = execFileSync('pdftotext', ['-raw', '-', '-'], {
      input: Buffer.from(await pdf.arrayBuffer()), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    });
    expect(text).toContain('14 und 15');
    const result = articles(text);
    expect(result.map(match => Number(match[1]))).toEqual(Array.from({ length: 59 }, (_, i) => i + 1));
    expect(result[5]?.[2]).toContain('Recht auf ein faires Verfahren');
  }, 45_000);
});
