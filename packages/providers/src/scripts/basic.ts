import type { ScriptRule } from '../scripted.js';

/**
 * Generic scripted replies, including the two failure drills the tests and the demo use:
 * "model outage" fails before any output; "stream drop" fails part way through an answer.
 */
export const basicScript = (greeting = 'Hello!'): ScriptRule[] => [
  { when: /model outage/i, fail: { afterChunks: 0 } },
  {
    when: /stream drop/i,
    reply: 'This answer will be cut off part way through.',
    fail: { afterChunks: 2 },
  },
  { when: /^(hi|hello|hey)\b/i, reply: greeting },
];
