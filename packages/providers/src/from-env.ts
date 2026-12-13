import { BedrockModel } from './bedrock.js';
import { ollama } from './openai-compatible.js';
import { ScriptedModel } from './scripted.js';
import type { ModelProvider } from './types.js';
import { handbookScript } from './scripts/handbook.js';

/**
 * Select the model by configuration, never by code branches (docs/architecture.md):
 *
 *   MODEL_PROVIDER=scripted                      deterministic fixture (default; tests, CI)
 *   MODEL_PROVIDER=ollama   OLLAMA_MODEL=qwen3:4b local real model via OpenAI-compatible API
 *   MODEL_PROVIDER=bedrock  BEDROCK_MODEL_ID=...  AWS lane only
 *
 * A local-only profile never falls back to an external provider (spec §4 "Endpoint profiles").
 */
export function providerFromEnv(env: NodeJS.ProcessEnv = process.env): ModelProvider {
  const kind = env.MODEL_PROVIDER ?? 'scripted';
  switch (kind) {
    case 'scripted':
      return new ScriptedModel({
        rules: handbookScript,
        chunkDelayMs: Number(env.SCRIPTED_CHUNK_DELAY_MS ?? 30),
        streaming: env.SCRIPTED_STREAMING !== 'false',
      });
    case 'ollama':
      return ollama(env.OLLAMA_MODEL ?? 'qwen3:4b', env.OLLAMA_URL);
    case 'bedrock': {
      if (env.TARGET === 'emulator') {
        throw new Error(
          'MODEL_PROVIDER=bedrock is for the AWS lane; use scripted or ollama locally',
        );
      }
      const modelId = env.BEDROCK_MODEL_ID;
      if (!modelId) throw new Error('BEDROCK_MODEL_ID is required for MODEL_PROVIDER=bedrock');
      return new BedrockModel({ modelId });
    }
    default:
      throw new Error(`unknown MODEL_PROVIDER "${kind}"`);
  }
}
