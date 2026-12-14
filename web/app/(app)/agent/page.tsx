'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Bot, Check, X } from 'lucide-react';
import { api, fmt } from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Button, Card, Field, Select } from '@/components/ui';

export default function Agent() {
  const qc = useQueryClient(); const [f, setF] = useState({ patientId: '', doctorId: '', withinDays: 7, request: '' }); const [msg, setMsg] = useState('');
  const patients = useQuery({ queryKey: ['patients'], queryFn: async () => (await api<any[]>('/patients?limit=100')).data });
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: async () => (await api<any[]>('/doctors')).data });
  const runs = useQuery({ queryKey: ['runs'], queryFn: async () => (await api<any[]>('/agent/runs')).data });
  const ref = () => { setMsg(''); qc.invalidateQueries({ queryKey: ['runs'] }); qc.invalidateQueries({ queryKey: ['appts'] }); };
  const start = useMutation({ mutationFn: () => api('/agent/runs', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, json: { ...f, withinDays: Number(f.withinDays) } }), onSuccess: ref, onError: (e: any) => setMsg(e.message) });
  const decide = useMutation({ mutationFn: ({ id, approve }: any) => api(`/agent/runs/${id}/decision`, { method: 'POST', json: { approve } }), onSuccess: ref, onError: (e: any) => setMsg(e.message) });
  return (
    <div className="space-y-6">
      <PageHeader title="Follow-up booking agent" subtitle="Plans, checks access, finds slots and proposes. Nothing is booked until a human approves." />
      {msg && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{msg}</p>}
      <div className="grid gap-6 xl:grid-cols-3">
        <Card title={<span className="flex items-center gap-2"><Bot className="size-4 text-brand-600" />New run</span>}>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); start.mutate(); }}>
            <Select id="ap" label="Patient" value={f.patientId} onChange={(e) => setF({ ...f, patientId: e.target.value })}><option value="">Select</option>{patients.data?.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select>
            <Select id="ad" label="Doctor" value={f.doctorId} onChange={(e) => setF({ ...f, doctorId: e.target.value })}><option value="">Select</option>{doctors.data?.map((d) => <option key={d.id} value={d.id}>{d.full_name}</option>)}</Select>
            <Field id="aw" label="Within days" type="number" min={1} max={14} value={f.withinDays} onChange={(e) => setF({ ...f, withinDays: Number(e.target.value) })} />
            <Field id="ar" label="Request (optional)" placeholder="morning follow-up" value={f.request} onChange={(e) => setF({ ...f, request: e.target.value })} />
            <Button type="submit" className="w-full" disabled={!f.patientId || !f.doctorId} loading={start.isPending}>Run agent</Button>
          </form>
        </Card>
        <div className="space-y-4 xl:col-span-2">
          {runs.data?.length === 0 && <Card><p className="text-sm">No runs yet.</p></Card>}
          {runs.data?.map((r) => (
            <Card key={r.id} title={<span className="flex items-center gap-2">Run <code className="text-xs">{r.id.slice(0, 8)}</code><Badge tone={r.status === 'succeeded' ? 'green' : r.status === 'awaiting_approval' ? 'amber' : r.status === 'running' ? 'blue' : 'red'}>{r.status}</Badge></span>}
              action={r.status === 'awaiting_approval' && <div className="flex gap-2"><Button className="px-3 py-1.5" onClick={() => decide.mutate({ id: r.id, approve: true })}><Check className="size-4" />Approve</Button><Button variant="ghost" className="px-3 py-1.5" onClick={() => decide.mutate({ id: r.id, approve: false })}><X className="size-4" />Reject</Button></div>}>
              {r.state.proposal && <p className="mb-2 text-sm">Proposal: <b>{fmt(r.state.proposal)}</b>{r.approved_by && ' · approved'}</p>}
              <ol className="space-y-1 border-l-2 border-brand-200 pl-4 text-xs">{r.state.trace.map((t: any, i: number) => <li key={i}><b className="text-brand-700 dark:text-brand-300">{t.node}</b> · {t.note}</li>)}</ol>
            </Card>))}
        </div>
      </div>
    </div>
  );
}
