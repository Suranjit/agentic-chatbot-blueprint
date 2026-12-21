import type { AgentEntry } from '@chatbot/agent';
import { demoTickets } from './agent.js';

/** The support agent in the API: its sample tickets are the scenarios the web app offers. */
export const supportEntry = (): AgentEntry => ({
  id: 'support',
  name: 'Kubernetes support desk',
  description:
    'Tier 2/3 assistant: investigates tickets on customer clusters with the Prometheus Operator runbooks.',
  scenarios: async () =>
    demoTickets().map((t) => ({
      id: t.id,
      title: `${t.id} ${t.subject}`,
      subtitle: t.customer,
      badge: t.priority,
      prompt: `Please investigate ticket ${t.id}.`,
    })),
});
