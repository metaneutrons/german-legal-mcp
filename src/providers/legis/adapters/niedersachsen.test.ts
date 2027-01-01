import { describe, expect, it, vi, beforeEach } from 'vitest';

const { mockAxios } = vi.hoisted(() => ({ mockAxios: { get: vi.fn(), post: vi.fn() } }));
vi.mock('axios', () => ({ default: mockAxios }));

import { NiedersachsenAdapter } from './niedersachsen.js';

beforeEach(() => mockAxios.get.mockReset());

describe('VORIS section links', () => {
  it('keeps only opaque document IDs supplied by the portal', async () => {
    mockAxios.get.mockResolvedValue({ data: `
      <a class="wk-tree-node-label" data-level="1" href="/browse/document/abc-123">§ 2, Zweck</a>
      <a class="wk-tree-node-label" data-level="1" href="https://other.invalid/browse/document/xyz">Teil</a>` });
    const result = await new NiedersachsenAdapter().toc('NI', 'root');
    expect(result[0]?.id).toBe('abc-123');
    expect(result[1]).not.toHaveProperty('id');
  });
});
