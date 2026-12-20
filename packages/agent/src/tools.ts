import type { ToolSpec } from '@chatbot/providers';

export interface Source {
  id: string;
  title: string;
  /** The retrieved text, shown to the user when they open the citation. */
  excerpt?: string;
  /** Where the full document lives. */
  url?: string;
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
