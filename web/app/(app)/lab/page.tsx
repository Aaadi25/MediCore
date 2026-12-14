'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, fmt } from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Button, Card, ErrorState, Loading, Table } from '@/components/ui';

export default function Lab() {
  const qc = useQueryClient(); const [status, setStatus] = useState('');
  const [entry, setEntry] = useState<Record<string, { value: string; mrn: string }>>({}); const [msg, setMsg] = useState('');
  const list = useQuery({ queryKey: ['lab', status], queryFn: async () => (await api<any[]>(`/lab/orders?limit=100${status ? `&status=${status}` : ''}`)).data });
  const act = useMutation({ mutationFn: ({ id, kind, json }: any) => api(`/lab/orders/${id}/${kind}`, { method: 'POST', json }), onSuccess: () => { setMsg(''); qc.invalidateQueries({ queryKey: ['lab'] }); }, onError: (e: any) => setMsg(e.message) });
  return (
    <div className="space-y-6">
      <PageHeader title="Lab work queue" subtitle="Collect specimen, confirm MRN, enter result. Units and patient match are enforced by the server.">
        <div className="flex gap-1">{['', 'ordered', 'collected', 'resulted'].map((s) => <Button key={s} variant={status === s ? 'primary' : 'ghost'} className="px-3 py-1.5" onClick={() => setStatus(s)}>{s || 'All'}</Button>)}</div>
      </PageHeader>
      {msg && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{msg}</p>}
      <Card>{list.isLoading ? <Loading rows={6} /> : list.error ? <ErrorState error={list.error} /> :
        <Table rows={list.data!} empty="Queue is empty" cols={[
          { key: 'p', label: 'Patient', render: (o: any) => <span>{o.patient_name}<br /><code className="text-xs opacity-60">{o.mrn}</code></span> },
          { key: 't', label: 'Test', render: (o: any) => <span>{o.test_code}<br /><span className="text-xs opacity-60">{o.catalog?.unit}</span></span> },
          { key: 'o', label: 'Ordered', render: (o: any) => fmt(o.ordered_at) },
          { key: 's', label: 'Status', render: (o: any) => <Badge>{o.status}</Badge> },
          { key: 'a', label: 'Action', render: (o: any) => o.status === 'ordered' ? <Button className="px-2 py-1 text-xs" onClick={() => act.mutate({ id: o.id, kind: 'collect' })}>Collect</Button>
            : o.status === 'collected' ? <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); const v = entry[o.id] ?? { value: '', mrn: '' }; act.mutate({ id: o.id, kind: 'result', json: { value: Number(v.value), unit: o.catalog.unit, patientMrn: v.mrn } }); }}>
                <input aria-label="Specimen MRN" placeholder="MRN on tube" className="w-28 rounded-lg border px-2 py-1 text-xs dark:bg-navy-950" onChange={(e) => setEntry({ ...entry, [o.id]: { ...(entry[o.id] ?? { value: '' }), mrn: e.target.value } })} />
                <input aria-label="Value" type="number" step="any" placeholder="Value" className="w-20 rounded-lg border px-2 py-1 text-xs dark:bg-navy-950" onChange={(e) => setEntry({ ...entry, [o.id]: { ...(entry[o.id] ?? { mrn: '' }), value: e.target.value } })} />
                <Button type="submit" className="px-2 py-1 text-xs">Save</Button></form>
            : o.value != null ? <span>{o.value} {o.unit} <Badge>{o.flag}</Badge></span> : '–' }]} />}
      </Card>
    </div>
  );
}
