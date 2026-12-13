/**
 * Live conformance against Amazon Bedrock. AWS lane only: requires TARGET=aws, credentials for a
 * sandbox account and BEDROCK_MODEL_ID with model access granted.
 */
import { describe } from 'vitest';
import { BedrockModel } from '../src/index.js';
import { providerConformance } from './conformance.js';

const modelId = process.env.BEDROCK_MODEL_ID;
const enabled = process.env.TARGET === 'aws' && !!modelId;

describe.skipIf(!enabled)(
  `Bedrock live (${modelId ?? 'set BEDROCK_MODEL_ID'})`,
  { timeout: 120_000 },
  () => {
    providerConformance(() => new BedrockModel({ modelId: modelId! }), { live: true });
  },
);
