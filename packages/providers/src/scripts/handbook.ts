import type { ScriptRule } from '../scripted.js';

/**
 * The spec §9 walkthrough as a script: the carry-over question searches the handbook, then
 * answers from the tool result with a citation.
 */
export const handbookScript: ScriptRule[] = [
  {
    when: /carry over|carryover|unused leave/i,
    toolCall: { name: 'search_handbook', input: { query: 'leave carry-over policy', topK: 3 } },
  },
  {
    afterTool: 'search_handbook',
    reply:
      'According to the employee handbook, you can carry over up to five days of unused leave ' +
      'into the next year, and carried-over days must be used by 31 March. [doc:handbook#leave-3]',
  },
  { when: /model outage/i, fail: { afterChunks: 0 } },
  {
    when: /stream drop/i,
    reply: 'This answer will be cut off part way through.',
    fail: { afterChunks: 2 },
  },
  { when: /^(hi|hello|hey)\b/i, reply: 'Hello! Ask me about the employee handbook.' },
];
