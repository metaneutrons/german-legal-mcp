import { z } from 'zod';
import { document, lawId, markdown, search } from '../../../shared/clients/neuris.js';
import type { LegisAdapter, TocEntry } from '../types.js';

const law = z.object({
  legislationIdentifier: z.string().regex(lawId), name: z.string(),
  abbreviation: z.string().nullish(), temporalCoverage: z.string().nullish(),
  legislationLegalForce: z.string().nullish(),
});

export class NeurisLegislation implements LegisAdapter {
  readonly states = ['NEURIS'];

  async search(_state: string, query: string, limit: number) {
    const { hits } = await search('legislation', law, query, limit);
    return hits.map(item => ({
      id: item.legislationIdentifier, title: item.name, date: '',
      subtitle: [item.abbreviation, item.temporalCoverage, item.legislationLegalForce, 'NeuRIS (test phase)'].filter(Boolean).join(' · '),
    }));
  }

  private async edition(id: string) {
    const eli = id.split('#')[0]!;
    if (!lawId.test(eli) || !/^[^#]+(?:#[\w-]+)?$/.test(id)) throw new Error('Invalid NeuRIS legislation ID.');
    const result = await document('/v1/legislation/' + eli, law);
    if (result.data.legislationIdentifier !== eli) throw new Error('NeuRIS returned a different edition.');
    return result;
  }

  async toc(_state: string, id: string): Promise<TocEntry[]> {
    const { $, data } = await this.edition(id);
    return $('h2.einzelvorschrift').toArray().flatMap(node => {
      const anchor = $(node).closest('div[id]').attr('id');
      const heading = $(node).text().replace(/\s+/g, ' ').trim();
      const num = heading.match(/^(?:§|Artikel|Art\.)\s*\d+[a-z]?/)?.[0] ?? '';
      if (!anchor || !/^[\w-]+$/.test(anchor)) return [];
      return [{ id: data.legislationIdentifier + '#' + anchor, depth: 1, num, title: heading.slice(num.length).trim() }];
    });
  }

  async get(_state: string, id: string) {
    const { $, data, url } = await this.edition(id);
    const anchor = id.split('#')[1];
    const node = anchor ? $(`div[id="${anchor}"]`) : $('body');
    if (!node.length || (anchor && !node.find('h2.einzelvorschrift').length)) throw new Error('Unknown NeuRIS provision.');
    const text = markdown(node.html() ?? '');
    const info = [data.legislationIdentifier, data.temporalCoverage, data.legislationLegalForce].filter(Boolean).join(' · ');
    return { title: data.name, content: `NeuRIS (test phase) · ${info}\n\n${text}`, url: anchor ? url + '#' + anchor : url };
  }
}
