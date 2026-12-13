/**
 * Live conformance against a local Ollama. Opt-in: set OLLAMA_MODEL (and optionally OLLAMA_URL).
 *   OLLAMA_MODEL=qwen3:4b pnpm --filter @chatbot/providers test
 */
import { describe } from 'vitest';
import { ollama } from '../src/index.js';
import { providerConformance } from './conformance.js';

const model = process.env.OLLAMA_MODEL;

describe.skipIf(!model)(
  `Ollama live (${model ?? 'set OLLAMA_MODEL'})`,
  { timeout: 300_000 },
  () => {
    providerConformance(() => ollama(model!), { live: true });
  },
);
