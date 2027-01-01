import { z } from 'zod';
import { load } from 'cheerio';
import { recordId, recordUrl, retrieve, search } from '../../../shared/clients/openlegaldata.js';
import type { DecisionAdapter } from '../types.js';

const hit = z.object({
  id: recordId, court: z.string().nullish(), ecli: z.string().nullish(), file_number: z.string().nullish(), slug: z.string(), date: z.string().nullish(),
  decision_type: z.string().nullish(), snippets: z.array(z.object({ text: z.string() })).nullish(),
});

export class OpenLegalDataCases implements DecisionAdapter {
  readonly sources = ['OPENLEGALDATA'];

  async searchPage(_source: string, query: string, limit: number, page = 1) {
    const data = await search('cases', hit, query, limit, page);
    return {
      totalHits: data.count,
      results: data.results.map(item => ({
        id: String(item.id), slug: item.slug, title: [item.court, item.decision_type, item.slug].filter(Boolean).join(' · '),
        subtitle: 'Open Legal Data · ODbL 1.0', date: item.date ?? '', court: item.court ?? '',
        ...(item.ecli ? { ecli: item.ecli } : {}),
        ...(item.file_number ? { fileNumber: item.file_number } : {}),
        snippet: load(item.snippets?.[0]?.text ?? '').text(), url: recordUrl('cases', item.id),
      })),
    };
  }

  async search(source: string, query: string, limit: number) {
    return (await this.searchPage(source, query, limit)).results;
  }

  async get(_source: string, id: string) {
    const { data, content, url } = await retrieve('cases', id, z.object({
      court: z.object({ name: z.string() }), date: z.string().nullish(), file_number: z.string().nullish(),
      type: z.string().nullish(), ecli: z.string().nullish(),
    }));
    return {
      title: [data.court.name, data.type, data.file_number].filter(Boolean).join(' · '),
      court: data.court.name, date: data.date ?? '', fileNumber: data.file_number ?? '',
      ...(data.ecli ? { ecli: data.ecli } : {}), url, content,
    };
  }
}
