import { estimateTokens, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { installCap } from './cap.ts';

const textTokens = (content: string) => estimateTokens({ role: 'user', content, timestamp: 0 });
const safeName = (name: string) => name.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 80);

function report(pi: ExtensionAPI, ctx: ExtensionContext): string {
  const usage = ctx.getContextUsage();
  const window = usage?.contextWindow ?? ctx.model?.contextWindow ?? 'unknown';
  const counts = new Map<string, number>();
  const add = (group: string, tokens: number) => {
    if (tokens) counts.set(group, (counts.get(group) ?? 0) + tokens);
  };
  const active = new Set(pi.getActiveTools());
  const schemas = pi.getAllTools().filter(t => active.has(t.name));
  add('System prompt', textTokens(ctx.getSystemPrompt()));
  if (schemas.length) add(`Active tool schemas (${schemas.length})`, textTokens(JSON.stringify(
    schemas.map(({ name, description, parameters }) => ({ name, description, parameters })),
  )));
  const labels: Record<string, string> = {
    user: 'User', assistant: 'Assistant', compactionSummary: 'Compaction',
    branchSummary: 'Branch summary', bashExecution: 'Bash', custom: 'Extension', system: 'System',
  };
  for (const message of ctx.sessionManager.buildSessionProjection().messages) {
    const group = message.role === 'toolResult' ? `Tool ${safeName(message.toolName ?? 'unknown')}` : labels[message.role] ?? 'Other';
    add(group, estimateTokens(message));
  }
  const rows = [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name}: ${count}`);
  return [`Context: ${usage?.tokens ?? 'unknown'} / ${window} tokens`, 'Estimated by source:', ...rows].join('\n');
}

export default function context(pi: ExtensionAPI) {
  installCap(pi);
  pi.registerCommand('context', {
    description: 'Show context usage and estimated tokens by source',
    handler: async (_args, ctx) => ctx.ui.notify(report(pi, ctx), 'info'),
  });
}
