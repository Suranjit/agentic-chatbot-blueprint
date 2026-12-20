import type { ToolSpec } from '@chatbot/providers';
import { searchHandbook } from './handbook.js';

export interface Source {
  id: string;
  title: string;
  /** The retrieved text, shown to the user when they open the citation. */
  excerpt?: string;
}

export interface ToolResult {
  /** What the model sees. */
  content: string;
  /** Documents the model may cite. */
  sources: Source[];
  /** Short text for the UI. */
  summary: string;
  isError?: boolean;
}

export interface Tool {
  spec: ToolSpec;
  run(input: Record<string, unknown>): Promise<ToolResult>;
}

export const searchHandbookTool: Tool = {
  spec: {
    name: 'search_handbook',
    description:
      'Search the employee handbook. Returns matching sections with their ids. Use it for any question about company policy.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for' },
        topK: { type: 'integer', minimum: 1, maximum: 5, description: 'How many sections' },
      },
      required: ['query'],
    },
  },
  async run(input) {
    const query = typeof input.query === 'string' ? input.query : '';
    const topK = typeof input.topK === 'number' ? input.topK : 3;
    const hits = searchHandbook(query, topK);
    return {
      content: JSON.stringify(hits.map((h) => ({ id: h.id, title: h.title, text: h.text }))),
      sources: hits.map((h) => ({ id: h.id, title: h.title, excerpt: h.text })),
      summary: hits.length
        ? `Found ${hits.map((h) => h.title).join(', ')}`
        : 'No matching sections',
    };
  },
};

export const defaultTools: Tool[] = [searchHandbookTool];
