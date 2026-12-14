'use client';
// Streaming AI assistant: progressive tokens (SSE), cancel, history, sources, feedback. Optional: app works without it.
import { useEffect, useRef, useState } from 'react';
import { Bot, Send, Square, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { api } from '@/lib/api';
import { Badge, Button } from './ui';

interface Msg { role: 'user' | 'ai'; text: string; meta?: any; error?: string; rated?: number }
export function Assistant() {
  const [open, setOpen] = useState(false); const [q, setQ] = useState(''); const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false); const [status, setStatus] = useState<any>(null); const ctl = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open && !status) api('/ai/status').then((r) => setStatus(r.data)).catch(() => setStatus({ enabled: false })); }, [open, status]);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [msgs]);
  const upd = (f: (m: Msg) => Msg) => setMsgs((all) => [...all.slice(0, -1), f(all[all.length - 1])]);

  async function ask(e: React.FormEvent) {
    e.preventDefault(); const question = q.trim(); if (question.length < 3 || busy) return;
    setQ(''); setBusy(true); setMsgs((m) => [...m, { role: 'user', text: question }, { role: 'ai', text: '' }]);
    ctl.current = new AbortController();
    try {
      const res = await fetch('/api/v1/ai/stream', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question }), signal: ctl.current.signal });
      if (!res.ok || !res.body) { const b = await res.json().catch(() => ({})); throw new Error(b.error?.message ?? 'Assistant unavailable'); }
      const rd = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { done, value } = await rd.read(); if (done) break;
        buf += dec.decode(value, { stream: true }); const evs = buf.split('\n\n'); buf = evs.pop()!;
        for (const ev of evs) {
          const type = /event: (\w+)/.exec(ev)?.[1]; const data = JSON.parse(/data: (.*)/s.exec(ev)?.[1] ?? 'null');
          if (type === 'meta') upd((m) => ({ ...m, meta: data })); else if (type === 'token') upd((m) => ({ ...m, text: m.text + data }));
        }
      }
    } catch (err: any) { upd((m) => ({ ...m, error: err.name === 'AbortError' ? 'Stopped.' : err.message })); }
    finally { setBusy(false); }
  }
  const rate = async (i: number, rating: 1 | -1) => {
    const m = msgs[i]; const correction = rating === -1 ? prompt('Optional: what should the answer say?') ?? undefined : undefined;
    await api('/ai/feedback', { method: 'POST', json: { requestId: m.meta.requestId, rating, correction } }).catch(() => {});
    setMsgs((all) => all.map((x, j) => (j === i ? { ...x, rated: rating } : x)));
  };
  if (!open) return <button onClick={() => setOpen(true)} aria-label="Open AI assistant" className="fixed bottom-5 right-5 z-40 flex items-center gap-2 rounded-full bg-gradient-to-r from-brand-600 to-emerald-500 px-4 py-3 text-sm font-semibold text-white shadow-lg transition hover:scale-105"><Bot className="size-5" />Ask MediCore</button>;
  return (
    <aside aria-label="AI assistant" className="fixed inset-x-3 bottom-3 z-40 flex h-[70vh] flex-col rounded-2xl border border-navy-100 bg-white shadow-2xl sm:left-auto sm:w-[400px] dark:border-navy-800 dark:bg-navy-900">
      <header className="flex items-center justify-between rounded-t-2xl bg-gradient-to-r from-navy-900 to-brand-700 px-4 py-3 text-white">
        <div><p className="font-semibold">MediCore assistant</p><p className="text-xs text-brand-200">Grounded in records you can access · {status?.provider ?? '…'} · prompt {status?.promptVersion ?? ''}</p></div>
        <button onClick={() => { ctl.current?.abort(); setOpen(false); }} aria-label="Close"><X className="size-5" /></button>
      </header>
      <div className="flex-1 space-y-3 overflow-y-auto p-4 text-sm" aria-live="polite">
        {status && !status.enabled && <p className="rounded-lg bg-amber-50 p-3 text-amber-800">AI is turned off. Every feature still works from the menu.</p>}
        {!msgs.length && <p className="text-navy-700/60 dark:text-navy-200/60">Try: “What are the clinic hours?” or “How do I cancel an appointment?”. I summarise records and policies; I never give diagnoses or treatment advice.</p>}
        {msgs.map((m, i) => m.role === 'user' ? <p key={i} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-brand-600 px-3 py-2 text-white">{m.text}</p> : (
          <div key={i} className="max-w-[95%] space-y-2 rounded-2xl rounded-bl-sm bg-navy-50 px-3 py-2 dark:bg-navy-800">
            {m.text ? <p className="whitespace-pre-wrap">{m.text}</p> : !m.error && <p className="animate-pulse">Thinking…</p>}
            {m.error && <p role="alert" className="text-rose-600">{m.error}</p>}
            {m.meta && <>
              <div className="flex flex-wrap items-center gap-1"><Badge tone={m.meta.confidence === 'high' ? 'green' : m.meta.confidence === 'medium' ? 'amber' : 'gray'}>{`${m.meta.confidence} confidence`}</Badge>{m.meta.fallback && <Badge tone="amber">fallback model</Badge>}</div>
              {m.meta.sources?.length > 0 && <details className="text-xs"><summary className="cursor-pointer font-medium">Sources ({m.meta.sources.length})</summary><ul className="mt-1 space-y-1">{m.meta.sources.map((s: any) => <li key={s.ref}><b>[{s.ref}]</b> {s.title} <span className="opacity-60">({s.sourceType}, score {s.score})</span></li>)}</ul></details>}
              {m.meta.notes?.map((n: string) => <p key={n} className="text-xs text-amber-700">{n}</p>)}
              <p className="text-[11px] opacity-60">{m.meta.disclaimer}</p>
              {!busy && <div className="flex gap-1">{m.rated ? <span className="text-xs">Thanks for the feedback</span> : <><button aria-label="Helpful" onClick={() => rate(i, 1)} className="rounded p-1 hover:bg-white/60"><ThumbsUp className="size-4" /></button><button aria-label="Not helpful, correct it" onClick={() => rate(i, -1)} className="rounded p-1 hover:bg-white/60"><ThumbsDown className="size-4" /></button></>}</div>}
            </>}
          </div>))}
        <div ref={end} />
      </div>
      <form onSubmit={ask} className="flex gap-2 border-t border-navy-100 p-3 dark:border-navy-800">
        <label htmlFor="ai-q" className="sr-only">Question</label>
        <input id="ai-q" value={q} onChange={(e) => setQ(e.target.value)} maxLength={500} placeholder="Ask about records or policies…" className="flex-1 rounded-xl border border-navy-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-navy-700 dark:bg-navy-950" />
        {busy ? <Button type="button" variant="danger" onClick={() => ctl.current?.abort()} aria-label="Stop"><Square className="size-4" /></Button> : <Button type="submit" aria-label="Send" disabled={q.trim().length < 3}><Send className="size-4" /></Button>}
      </form>
    </aside>
  );
}
