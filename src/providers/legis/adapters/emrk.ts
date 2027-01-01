import axios from 'axios';
import { safeAxiosGet } from '../../../shared/network-policy.js';
import type { LegisAdapter } from '../types.js';

const url = 'https://www.echr.coe.int/documents/d/echr/convention_deu';
const edition = 'EGMR · in der Fassung der Protokolle 11, 14 und 15 · nichtamtliche deutsche Übersetzung';
const counts = new Map([['EMRK', 59], ['P1', 6], ['P4', 7], ['P6', 9], ['P7', 10], ['P12', 6], ['P13', 8], ['P16', 11]]);
const invalid = () => new Error('Unrecognised ECHR booklet edition or incomplete extraction.');
type Fragment = { text: string; x: number; y: number };

export function spreadLines(parts: Fragment[], middle: number) {
  return [true, false].flatMap(left => {
    const lines: string[] = [];
    let y = Infinity;
    for (const part of parts.filter(p => p.text.trim() && p.y > 24 && (p.x < middle) === left)
      .sort((a, b) => b.y - a.y || a.x - b.x)) {
      if (Math.abs(part.y - y) > 1.5) {
        lines.push(part.text.trim());
        y = part.y;
      } else {
        lines[lines.length - 1] += ' ' + part.text.trim();
      }
    }
    return lines;
  });
}

async function download() {
  const { data } = await safeAxiosGet<ArrayBuffer>(axios, url, {
    name: 'ECHR', rules: [{ hostname: 'www.echr.coe.int', paths: ['/documents/d/echr/convention_deu'] }],
  }, { responseType: 'arraybuffer', maxContentLength: 8 * 1024 * 1024 });
  const { getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(data), { verbosity: 0 });
  try {
    if (pdf.numPages !== 34) throw invalid();
    const lines: string[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const { items } = await page.getTextContent();
      const parts: Fragment[] = [];
      for (const item of items) {
        if ('str' in item) parts.push({ text: item.str, x: Number(item.transform[4]), y: Number(item.transform[5]) });
      }
      lines.push(...spreadLines(parts, page.view[2]! / 2));
      page.cleanup();
    }
    return lines.join('\n');
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function parse(text: string) {
  if (!text.includes('in der Fassung der Protokolle Nr. 11,\n14 und 15\n')) throw invalid();
  const start = text.indexOf('Europäische Konvention\nzum Schutz der Menschenrechte\nund Grundfreiheiten\nRom, 4.XI.1950');
  if (start < 0) throw invalid();
  const sections = text.slice(start).split('\nDie Europäische\nMenschenrechtskonvention')[0]!
    .split(/\n(?=Zusatzprotokoll\n|Protokoll Nr\. \d+\n)/);
  if (sections.length !== counts.size) throw invalid();
  return Array.from(counts, ([key, count], i) => {
    const body = sections[i]!;
    const title = key === 'EMRK' ? 'Europäische Menschenrechtskonvention'
      : key === 'P1' ? 'Zusatzprotokoll' : 'Protokoll Nr. ' + key.slice(1);
    if (i && !body.startsWith(title + '\n')) throw invalid();
    const chunks = body.split(/^ARTIKEL (\d+)$/m);
    if (chunks.length !== 2 * count + 1 || !body.includes('\nGeschehen zu ')) throw invalid();
    const articles = Array.from({ length: count }, (_, j) => {
      const number = j + 1;
      const content = chunks[2 * number]!.split(/\n(?:ABSCHNITT |Zu Urkund |Geschehen zu )/)[0]!.trim();
      if (chunks[2 * number - 1] !== String(number) || !content) throw invalid();
      const heading = content.split('\n')[0]!;
      const label = title + ' · Art. ' + number;
      return { id: key + '-' + number, num: 'Art. ' + number, depth: 1,
        title: key === 'P16' ? label : label + ' · ' + heading, content };
    });
    return { id: key, title, content: body.trim(), articles };
  });
}

export class EmrkAdapter implements LegisAdapter {
  readonly states = ['EMRK'];
  private cached?: Promise<ReturnType<typeof parse>>;
  private expires = 0;
  constructor(private readonly read = download) {}

  private booklet() {
    if (!this.cached || Date.now() >= this.expires) {
      this.expires = Date.now() + 6 * 3600_000;
      this.cached = this.read().then(parse).catch((error: unknown) => {
        this.expires = 0;
        throw error;
      });
    }
    return this.cached;
  }

  async search(_state: string, query: string, limit: number) {
    const term = query.trim().toLowerCase().replace(/^art(?:ikel)?\.?\s*(\d+)(?:\s+emrk)?$/, 'emrk-$1');
    const books = await this.booklet();
    const rows = [...books, ...books.flatMap(b => b.articles)];
    const exact = rows.find(row => row.id.toLowerCase() === term);
    return (exact ? [exact] : rows.filter(row => row.title.toLowerCase().includes(term)
      || ('num' in row && row.content.replace(/\s+/g, ' ').toLowerCase().includes(term))))
      .slice(0, limit).map(({ id, title }) => ({ id, title, subtitle: edition, date: '', url }));
  }

  private async resolve(id: string) {
    const [key, number] = id.toUpperCase().split('-');
    const count = counts.get(key!);
    if (!count || !/^(?:EMRK|P\d+)(?:-[1-9]\d?)?$/i.test(id) || Number(number) > count) {
      throw new Error('Invalid EMRK document or article ID.');
    }
    const book = (await this.booklet()).find(b => b.id === key)!;
    return { book, row: number ? book.articles[Number(number) - 1]! : book };
  }

  async get(_state: string, id: string) {
    const { row } = await this.resolve(id);
    return { title: row.title, url, content: edition + '\n\n' + row.content };
  }

  async toc(_state: string, id: string) {
    const { book } = await this.resolve(id);
    return book.articles.map(({ id, num, depth, title }) => ({ id, num, depth, title }));
  }
}
