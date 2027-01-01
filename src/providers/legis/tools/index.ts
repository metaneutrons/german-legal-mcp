import { z } from 'zod';
import type { ToolDefinition } from '../../../shared/types.js';
import { STATES } from '../types.js';
import {
  providerIdSchema,
  resultLimitSchema,
  savePathSchema,
  searchQuerySchema,
  sectionSelectorSchema,
} from '../../../shared/tool-inputs.js';

const stateEnum = z.enum(STATES);

export const legisTools: ToolDefinition[] = [
  {
    name: 'legis_search',
    description:
      'Search legislation by keyword. ALL searches all sources including NEURIS, OPENLEGALDATA and EMRK. Use each result’s state and ID for retrieval. Unavailable sources are reported. ' +
      'Returns results with IDs for retrieval via legis_get. ' +
      'Official abbreviations such as "HKG" or "PolG" are often more reliable than descriptive phrases. ' +
      'Covers all 16 Bundesländer. Use EMRK for the Convention and protocols (unofficial German translation). Use OPENLEGALDATA for individual provisions (ODbL). Use NEURIS for federal full-text search (test phase, incomplete coverage). BUND searches federal titles and abbreviations. On timeout it falls back to NEURIS full text. Check the returned state.',
    inputSchema: z.object({
      query: searchQuerySchema.describe('Search query (e.g., "Polizeigesetz", "Schulgesetz", "PolG")'),
      state: z.enum([...STATES, 'ALL']).describe('ALL, BUND, a state code such as BW, NEURIS, OPENLEGALDATA or EMRK.'),
      limit: resultLimitSchema.optional().default(10).describe('Maximum number of results (default: 10)'),
    }),
  },
  {
    name: 'legis_get',
    description:
      'Retrieve a specific law/norm from German federal or state legislation. ' +
      'BUND: id is "law/section" — law is the lowercase abbreviation (e.g. "bgb", "gg", "stgb"), section is just the number. ' +
      'An optional "§", "Art.", "Paragraph", or "Para." prefix on the section is stripped automatically, so "bgb/823", "bgb/§ 823", and "bgb/§823" are equivalent; ' +
      'use whichever prefix matches the document type (§ for codes, Art. for the Grundgesetz). ' +
      'Not every law is hosted under its plain abbreviation on gesetze-im-internet.de — some reissued laws use a different URL slug. ' +
      'If this returns "not found", a subscription provider that resolves abbreviations through its own index may still find it. ' +
      'EMRK: use EMRK or P1, P4, P6, P7, P12, P13, P16, optionally followed by an article number (EMRK-6, P1-1). OPENLEGALDATA: pass the numeric law record ID. NEURIS: use the versioned ELI from search or a TOC ID. Länder: use the law ID from legis_search or the section ID from legis_toc. On jPortal a law ID returns the full edition.',
    inputSchema: z.object({
      id: providerIdSchema.describe('Document ID. BUND: "law/section" (e.g., "bgb/823", "gg/Art. 1"). Länder: ID from legis_search.'),
      state: stateEnum.describe('Jurisdiction (e.g., "BUND", "BW", "NW")'),
      full_text: z.boolean().optional().describe('Export the entire federal statute as text. Requires a bare BUND law ID and save_path. Images are omitted.'),
      save_path: savePathSchema.optional().describe('Absolute file path for the full document. Relative paths are not supported.'),
    }),
  },
  {
    name: 'legis_toc',
    description:
      'Get table of contents for a law — compact list of section numbers and headings. ' +
      'Pass a listed section ID to legis_get for its text. On jPortal the outline is extracted from the full edition. ' +
      'BUND: id is just the law abbreviation (e.g., "bgb", "stgb"). ' +
      'EMRK: use EMRK or a protocol ID such as P1. Länder: id from legis_search results.',
    inputSchema: z.object({
      id: providerIdSchema.describe('Law identifier. BUND: law abbreviation (e.g., "bgb"). Länder: ID from legis_search.'),
      state: stateEnum.describe('Jurisdiction (e.g., "BUND", "BW", "NW")'),
      from: sectionSelectorSchema.optional().describe('Start at section (e.g., "§ 823", "Art 1"). Inclusive.'),
      to: sectionSelectorSchema.optional().describe('End at section (e.g., "§ 853"). Inclusive.'),
      depth: z.number().int().min(0).max(10).optional().describe('Max depth level (0=top structure only, 1=sections, 2=subsections, 3=norms)'),
    }),
  },
  {
    name: 'legis_states',
    description: 'List legislation sources, including EMRK, NeuRIS and Open Legal Data.',
    inputSchema: z.object({}),
  },
];
