import { afterAll, describe, expect, it } from 'vitest';
import { JPORTAL_STATES } from '../../src/shared/clients/jportal.js';
import type { LegislationReference } from '../../src/contracts/legal-resource.js';
import {
  CaseLawClient,
  createGermanDecisionAdapters,
} from '../../src/providers/rii/client.js';
import {
  LegislationClient,
  PUBLIC_LEGISLATION_RIGHTS,
  createGermanLegislationAdapters,
} from '../../src/providers/legis/client.js';
import {
  liveEnabled,
  monitoredContract,
  reportLiveContract,
  retryTransientUpstream,
  verifyDocument,
  verifySearchAndGet,
  verifyTableOfContents,
} from './contract-assertions.js';

const LIVE = liveEnabled('GLMCP_LIVE_PUBLIC');
const retrySources = new Set(['BUND', ...JPORTAL_STATES]);
const caseLaw = new CaseLawClient(createGermanDecisionAdapters());
const legislation = new LegislationClient(createGermanLegislationAdapters());

const CASE_LAW_QUERIES: Readonly<Record<string, string>> = {
  HB: '',
  SN: '',
};

const LEGISLATION_QUERIES: Readonly<Record<string, string>> = {
  BB: 'Datenschutzgesetz',
  HB: 'Datenschutzgesetz',
  SN: 'Datenschutzgesetz',
};

afterAll(() => {
  caseLaw.shutdown();
  legislation.shutdown();
});

describe.skipIf(!LIVE)('German case-law adapters against live sources', () => {
  for (const source of caseLaw.aggregateSources) {
    it(`${source}: search → normalized reference → document`, monitoredContract(`de-case-law:${source}`, async () => {
      const runContract = () => verifySearchAndGet(caseLaw, {
        query: CASE_LAW_QUERIES[source] ?? 'Datenschutz',
        sourceIds: [`de-case-law:${source}`],
        resourceTypes: ['case-law'],
        limit: 1,
      }, {
        providerId: 'de-case-law',
        sourceId: `de-case-law:${source}`,
        resourceType: 'case-law',
        jurisdiction: ['BUND', 'NEURIS', 'OPENLEGALDATA'].includes(source) ? 'DE' : `DE-${source}`,
        minimumContentLength: 80,
      });
      const { reference, document } = retrySources.has(source)
        ? await retryTransientUpstream(`${source} case-law`, runContract)
        : await runContract();

      expect(reference.resourceType).toBe('case-law');
      expect(document.reference.resourceType).toBe('case-law');
      expect(
        Boolean(document.reference.court?.trim())
          || Boolean(document.reference.fileNumber?.trim())
          || Boolean(document.reference.ecli?.trim()),
        `${source} returned no court, file number or ECLI`,
      ).toBe(true);
      expect(document.content.value, `${source} returned a search portal instead of a decision`)
        .not.toMatch(/Entscheidungsfindung\s*-\s*Suche|Neueste Entscheidungen/i);
    }));
  }
});

describe.skipIf(!LIVE)('German legislation adapters against live sources', () => {
  for (const source of legislation.searchableSources) {
    if (source === 'BUND' || source === 'NEURIS' || source === 'OPENLEGALDATA' || source === 'EMRK') continue; // Federal overview and provisions have a separate contract below.
    it(`${source}: search → normalized reference → document → TOC`, monitoredContract(`de-legislation:${source}`, async () => {
      const expected = {
        providerId: 'de-legislation',
        sourceId: `de-legislation:${source}`,
        resourceType: 'legislation' as const,
        jurisdiction: `DE-${source}`,
        minimumContentLength: 80,
      };
      const runContract = () => verifySearchAndGet(legislation, {
        query: LEGISLATION_QUERIES[source] ?? 'Datenschutz',
        sourceIds: [`de-legislation:${source}`],
        resourceTypes: ['legislation'],
        limit: 1,
      }, expected);
      const { reference } = retrySources.has(source)
        ? await retryTransientUpstream(`${source} legislation`, runContract)
        : await runContract();

      const getToc = () => legislation.getTableOfContents(reference);
      const toc = retrySources.has(source)
        ? await retryTransientUpstream(`${source} legislation table of contents`, getToc)
        : await getToc();
      verifyTableOfContents(toc);
      if (JPORTAL_STATES.includes(source)) {
        const section = toc.entries.find((entry) => entry.label && /NN\d{8,12}$/.test(entry.id));
        if (!section) throw new Error(`${source}: no addressable provision in the full edition`);
        const entry = await retryTransientUpstream(`${source} section`, () =>
          legislation.getLegislation(source, section.id));
        const normalized = (value: string) => value.replace(/\s+/g, '').toLowerCase();
        expect(normalized(entry.title + entry.content)).toContain(normalized(section.label!));
        expect(entry.content.trim().length).toBeGreaterThan(80);
      }
    }));
  }

  it('BW DSchG: verify the same provision in both views', monitoredContract('de-legislation:BW-DSchG', async () => {
    const id = 'jlr-NNLBW00007C82';
    const law = await legislation.getLegislation('BW', id);
    expect(law.title).toMatch(/Denkmalschutz|DSchG/i);
    const toc = await legislation.getTableOfContents('BW', id);
    const first = toc.find(entry => entry.id && /^§\s*1$/.test(entry.num));
    if (!first?.id) throw new Error('DSchG § 1 missing from native TOC');
    const section = await legislation.getLegislation('BW', first.id);
    const normalize = (text: string) => text.toLowerCase().replace(/[^a-zäöüß0-9]/gu, '');
    const body = normalize(section.content.split('\n---\n').at(-1) ?? '');
    expect(body).toContain(normalize(first.title));
    expect(body.length).toBeGreaterThan(100);
    const start = body.indexOf('1aufgabe1');
    expect(start).toBeGreaterThanOrEqual(0);
    const excerpt = body.slice(start, start + 140);
    expect(excerpt).toHaveLength(140);
    expect(normalize(law.content).includes(excerpt)).toBe(true);
    console.info('BW DSchG verified', id, toc.length, first.id, first.title);
  }));

  it('BUND: direct section retrieval and native law TOC', monitoredContract('de-legislation:BUND', async () => {
    const hits = await retryTransientUpstream('BUND legislation index', async () => {
      const page = await legislation.searchLegislation('BGB', { sources: ['BUND'], limit: 1 });
      if (page.failures[0]) throw page.failures[0].error;
      return page;
    });
    expect(hits.results[0]?.id).toBe('bgb');
    const sectionReference = federalReference('bgb/823', 'BGB § 823');
    const document = await retryTransientUpstream(
      'BUND direct legislation',
      () => legislation.get(sectionReference),
    );
    verifyDocument(document, {
      providerId: 'de-legislation',
      sourceId: 'de-legislation:BUND',
      resourceType: 'legislation',
      jurisdiction: 'DE',
      minimumContentLength: 80,
    });
    reportLiveContract('de-legislation', 'de-legislation:BUND', {
      resourceType: 'legislation',
      documentId: document.reference.provenance.providerDocumentId,
      title: document.reference.title,
      contentLength: document.content.value.length,
    });

    verifyTableOfContents(await retryTransientUpstream(
      'BUND legislation table of contents',
      () => legislation.getTableOfContents(federalReference('bgb', 'Bürgerliches Gesetzbuch')),
    ));
  }));
});

function federalReference(id: string, title: string): LegislationReference {
  return {
    resourceType: 'legislation',
    title,
    jurisdiction: 'DE',
    language: 'de',
    provenance: {
      providerId: 'de-legislation',
      sourceId: 'de-legislation:BUND',
      providerDocumentId: id,
    },
    rights: PUBLIC_LEGISLATION_RIGHTS,
  };
}
