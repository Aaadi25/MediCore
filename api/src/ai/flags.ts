// Feature flags: env defaults + runtime override by admin (kill switch for incidents). Single-instance in-memory.
const state = { ai: (process.env.AI_ENABLED ?? 'true') === 'true', agent: (process.env.AGENT_ENABLED ?? 'true') === 'true', promptVersion: process.env.PROMPT_VERSION ?? 'assistant.v2' };
export const flags = () => ({ ...state });
export const setFlags = (p: Partial<typeof state>) => Object.assign(state, p);
