// Minimal in-process metrics exposed in Prometheus text format at /metrics.
const counters = new Map<string, number>();
const latency = new Map<string, { sum: number; count: number }>();
export const inc = (name: string, labels = '', by = 1) => counters.set(`${name}{${labels}}`, (counters.get(`${name}{${labels}}`) ?? 0) + by);
export const observe = (name: string, ms: number) => { const l = latency.get(name) ?? { sum: 0, count: 0 }; l.sum += ms; l.count++; latency.set(name, l); };
export const render = () => [
  ...[...counters].map(([k, v]) => `${k.replace('{}', '')} ${v}`),
  ...[...latency].flatMap(([k, v]) => [`${k}_ms_sum ${v.sum.toFixed(1)}`, `${k}_ms_count ${v.count}`]),
].join('\n') + '\n';
