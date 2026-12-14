'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { use, useState } from 'react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Button, Card, ErrorState, Field, Loading, Select, Table } from '@/components/ui';

export default function Visit({ params }: { params: Promise<{ id: string }> }) {
  const id = use(params).id; const qc = useQueryClient();
  const enc = useQuery({ queryKey: ['enc', id], queryFn: async () => (await api(`/encounters/${id}`)).data, retry: false });
  const [dx, setDx] = useState({ code: '', description: '' }); const [rx, setRx] = useState({ drug: '', dose: '', frequency: 'once daily', durationDays: 7 }); const [test, setTest] = useState('CBC');
  const [err, setErr] = useState('');
  const m = useMutation({ mutationFn: ({ path, json, method = 'POST' }: any) => api(path, { method, json }), onSuccess: () => { setErr(''); qc.invalidateQueries({ queryKey: ['enc', id] }); }, onError: (e: any) => setErr(e.details?.map((d: any) => d.message).join('; ') || e.message) });
  if (enc.isLoading) return <Loading rows={6} />;
  if (enc.error) return <ErrorState error={enc.error} />;
  const e = enc.data; const live = e.status === 'in_progress';
  return (
    <div className="space-y-6">
      <PageHeader title={`Visit · ${e.patient.full_name}`} subtitle={`${e.patient.mrn} · ${e.patient.sex} · DOB ${new Date(e.patient.dob).toLocaleDateString('en-IN')}`}>
        <div className="flex items-center gap-2"><Badge>{e.status}</Badge>{live && <Button onClick={() => m.mutate({ path: `/encounters/${id}`, method: 'PATCH', json: { status: 'finished' } })}>Finish visit</Button>}</div>
      </PageHeader>
      {err && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">{err}</p>}
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Diagnoses">
          <Table rows={e.diagnoses} empty="None yet" cols={[{ key: 'c', label: 'Code', render: (d: any) => <code>{d.code}</code> }, { key: 'd', label: 'Description', render: (d: any) => d.description }]} />
          {live && <form className="mt-3 space-y-2" onSubmit={(ev) => { ev.preventDefault(); m.mutate({ path: `/encounters/${id}/diagnoses`, json: dx }); }}>
            <Field id="dxc" label="ICD-10 code" placeholder="I10" value={dx.code} onChange={(x) => setDx({ ...dx, code: x.target.value.toUpperCase() })} />
            <Field id="dxd" label="Description" value={dx.description} onChange={(x) => setDx({ ...dx, description: x.target.value })} />
            <Button type="submit" className="w-full">Add diagnosis</Button></form>}
        </Card>
        <Card title="Prescriptions">
          <Table rows={e.prescriptions} empty="None yet" cols={[{ key: 'd', label: 'Drug', render: (p: any) => `${p.drug} ${p.dose}` }, { key: 's', label: 'Status', render: (p: any) => <Badge>{p.status}</Badge> }]} />
          {live && <form className="mt-3 space-y-2" onSubmit={(ev) => { ev.preventDefault(); m.mutate({ path: `/encounters/${id}/prescriptions`, json: { ...rx, durationDays: Number(rx.durationDays) } }); }}>
            <Field id="rxd" label="Drug" value={rx.drug} onChange={(x) => setRx({ ...rx, drug: x.target.value })} />
            <Field id="rxo" label="Dose" placeholder="500 mg" value={rx.dose} onChange={(x) => setRx({ ...rx, dose: x.target.value })} />
            <Select id="rxf" label="Frequency" value={rx.frequency} onChange={(x) => setRx({ ...rx, frequency: x.target.value })}>{['once daily', 'twice daily', 'three times daily', 'at night', 'as needed'].map((f) => <option key={f}>{f}</option>)}</Select>
            <Field id="rxn" label="Days" type="number" min={1} max={365} value={rx.durationDays} onChange={(x) => setRx({ ...rx, durationDays: Number(x.target.value) })} />
            <Button type="submit" className="w-full">Prescribe</Button></form>}
        </Card>
        <Card title="Lab orders">
          <Table rows={e.labs} empty="None yet" cols={[{ key: 't', label: 'Test', render: (l: any) => l.test_code }, { key: 's', label: 'Status', render: (l: any) => <Badge>{l.status}</Badge> }, { key: 'v', label: 'Result', render: (l: any) => l.value != null ? `${l.value} ${l.unit}` : 'pending' }]} />
          {live && <form className="mt-3 flex items-end gap-2" onSubmit={(ev) => { ev.preventDefault(); m.mutate({ path: `/encounters/${id}/lab-orders`, json: { testCode: test } }); }}>
            <div className="flex-1"><Select id="lt" label="Test" value={test} onChange={(x) => setTest(x.target.value)}>{['CBC', 'LIPID', 'HBA1C', 'VITD', 'TSH'].map((t) => <option key={t}>{t}</option>)}</Select></div><Button type="submit">Order</Button></form>}
        </Card>
      </div>
    </div>
  );
}
