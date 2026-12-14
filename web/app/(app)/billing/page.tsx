'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { IndianRupee, Receipt, Wallet } from 'lucide-react';
import { api, fmt } from '@/lib/api';
import { useMe } from '@/lib/useMe';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Button, Card, ErrorState, Field, Loading, Select, StatCard, Table } from '@/components/ui';

const inr = (c: number) => `₹${(c / 100).toLocaleString('en-IN')}`;
export default function Billing() {
  const me = useMe().data!; const qc = useQueryClient(); const [msg, setMsg] = useState('');
  const [f, setF] = useState({ patientId: '', amount: '' });
  const list = useQuery({ queryKey: ['invoices'], queryFn: async () => (await api<any[]>('/billing/invoices?limit=100')).data });
  const patients = useQuery({ queryKey: ['patients'], enabled: me.role === 'billing', queryFn: async () => (await api<any[]>('/patients?limit=100')).data });
  const done = () => { setMsg(''); qc.invalidateQueries({ queryKey: ['invoices'] }); };
  const create = useMutation({ mutationFn: () => api('/billing/invoices', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, json: { patientId: f.patientId, amountCents: Math.round(Number(f.amount) * 100) } }), onSuccess: done, onError: (e: any) => setMsg(e.message) });
  const pay = useMutation({ mutationFn: (i: any) => api(`/billing/invoices/${i.id}/pay`, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, json: { amountCents: i.amount_cents - i.paid_cents } }), onSuccess: done, onError: (e: any) => setMsg(e.message) });
  const rows = list.data ?? []; const due = rows.filter((i) => i.status === 'issued').reduce((s, i) => s + i.amount_cents - i.paid_cents, 0);
  return (
    <div className="space-y-6">
      <PageHeader title="Billing" subtitle="Sandbox payment gateway (Mock). Every write is idempotent, so retries never double charge." />
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Invoices" value={rows.length} icon={<Receipt className="size-5" />} />
        <StatCard label="Outstanding" value={inr(due)} icon={<Wallet className="size-5" />} tone="amber" />
        <StatCard label="Paid" value={rows.filter((i) => i.status === 'paid').length} icon={<IndianRupee className="size-5" />} tone="navy" />
      </div>
      {msg && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{msg}</p>}
      <div className="grid gap-6 xl:grid-cols-3">
        {me.role === 'billing' && <Card title="New invoice"><form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          <Select id="bp" label="Patient" value={f.patientId} onChange={(e) => setF({ ...f, patientId: e.target.value })}><option value="">Select</option>{patients.data?.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select>
          <Field id="ba" label="Amount (₹)" type="number" min={1} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} />
          <Button type="submit" className="w-full" disabled={!f.patientId || !(Number(f.amount) > 0)} loading={create.isPending}>Issue invoice</Button></form></Card>}
        <Card title="Invoices" className={me.role === 'billing' ? 'xl:col-span-2' : 'xl:col-span-3'}>{list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> :
          <Table rows={rows} empty="No invoices" cols={[
            { key: 'p', label: 'Patient', render: (i: any) => i.patient_name }, { key: 'd', label: 'Date', render: (i: any) => fmt(i.created_at) },
            { key: 'a', label: 'Amount', render: (i: any) => inr(i.amount_cents) }, { key: 'b', label: 'Balance', render: (i: any) => inr(i.amount_cents - i.paid_cents) },
            { key: 's', label: 'Status', render: (i: any) => <Badge>{i.status}</Badge> },
            { key: 'x', label: '', render: (i: any) => i.status === 'issued' ? <Button className="px-2 py-1 text-xs" loading={pay.isPending && pay.variables?.id === i.id} onClick={() => pay.mutate(i)}>Pay (sandbox)</Button> : null }]} />}
        </Card>
      </div>
    </div>
  );
}
