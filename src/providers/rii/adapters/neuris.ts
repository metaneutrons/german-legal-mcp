import { z } from 'zod';
import { caseId, document, markdown, search } from '../../../shared/clients/neuris.js';
import type { DecisionAdapter } from '../types.js';

const hit = z.object({
  documentNumber: z.string().regex(caseId), courtName: z.string().nullish(), headline: z.string().nullish(),
  fileNumbers: z.array(z.string()).nullish(), decisionDate: z.string().nullish(), ecli: z.string().nullish(),
});

export class NeurisDecisions implements DecisionAdapter {
  readonly sources = ['NEURIS'];

  async searchPage(_source: string, query: string, limit: number, page = 1) {
    const { hits, totalHits } = await search('rechtsprechung', hit, query, limit, page);
    return { totalHits, results: hits.map(item => ({
      id: item.documentNumber, title: item.headline || item.documentNumber,
      court: item.courtName ?? '', fileNumber: item.fileNumbers?.join(', ') ?? '',
      date: item.decisionDate ?? '', subtitle: 'NeuRIS (test phase)',
      ...(item.ecli ? { ecli: item.ecli } : {}),
    })) };
  }

  async search(source: string, query: string, limit: number) {
    return (await this.searchPage(source, query, limit)).results;
  }

  async get(_source: string, id: string) {
    if (!caseId.test(id)) throw new Error('Invalid NeuRIS decision ID.');
    const { data, $, url } = await document('/v1/rechtsprechung/' + id, z.object({
      dokumentNummer: z.literal(id), courtName: z.string().nullish(), aktenzeichen: z.string().nullish(),
      datum: z.string().nullish(), ecli: z.string().nullish(),
    }));
    return {
      title: $('title').text().replace(/\s+/g, ' ').trim() || id,
      court: data.courtName ?? '', fileNumber: data.aktenzeichen ?? '', date: data.datum ?? '',
      ...(data.ecli ? { ecli: data.ecli } : {}), url,
      content: `${markdown($('body').html() ?? '')}\n\nSource: [NeuRIS (test phase)](${url})`,
    };
  }
}
