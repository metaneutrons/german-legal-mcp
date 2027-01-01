import { z } from 'zod';
import { attribution, recordId, recordUrl, retrieve, search } from '../../../shared/clients/openlegaldata.js';
import type { LegisAdapter } from '../types.js';

export class OpenLegalDataLaws implements LegisAdapter {
  readonly states = ['OPENLEGALDATA'];

  async search(_state: string, query: string, limit: number) {
    const hit = z.object({ id: recordId, title: z.string() });
    const data = await search('laws', hit, query, limit);
    return data.results.map(item => ({
      id: String(item.id), title: item.title, subtitle: attribution, date: '', url: recordUrl('laws', item.id),
    }));
  }

  async get(_state: string, id: string) {
    const { data, url, content } = await retrieve('laws', id, z.object({
      book_code: z.string(), section: z.string(), title: z.string().nullish(),
    }));
    return { title: [data.book_code, data.section, data.title].filter(Boolean).join(' '), url, content };
  }
}
