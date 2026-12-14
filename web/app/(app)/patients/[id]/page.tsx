'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { use } from 'react';
import { FlaskConical, Pill, ShieldCheck, Stethoscope } from 'lucide-react';
import { api, fmt } from '@/lib/api';
import { useMe } from '@/lib/useMe';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Button, Card, ErrorState, Loading, Table } from '@/components/ui';

export default function PatientRecord({ params }: { params: Promise<{ id: string }> }) {
  const me = useMe().data!; const qc = useQueryClient();
  const raw = use(params).id; const id = raw === 'me' ? me.patient_id ?? '' : raw;
  const demo = useQuery({ queryKey: ['patient', id], queryFn: async () => (await api(`/patients/${id}`)).data, retry: false });
  const rec = useQuery({ queryKey: ['record', id], queryFn: async () => (await api(`/patients/${id}/record`)).data, retry: false });
  const canConsent = ['patient', 'receptionist', 'admin'].includes(me.role);
  const consents = useQuery({ queryKey: ['consents', id], enabled: canConsent, queryFn: async () => (await api<any[]>(`/patients/${id}/consents`)).data, retry: false });
  const setConsent = useMutation({ mutationFn: (b: { scope: string; status: string }) => api(`/patients/${id}/consents`, { method: 'POST', json: b }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['consents', id] }); qc.invalidateQueries({ queryKey: ['record', id] }); } });

  return (
    <div className="space-y-6">
      <PageHeader title={demo.data?.full_name ?? 'Patient record'} subtitle={demo.data ? `${demo.data.mrn} · DOB ${new Date(demo.data.dob).toLocaleDateString('en-IN')} · ${demo.data.sex}` : 'Access is checked and audited'} />
      {demo.error && <ErrorState error={demo.error} />}
      {canConsent && consents.data && (
        <Card title={<span className="flex items-center gap-2"><ShieldCheck className="size-4 text-brand-600" />Consent</span>}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {['treatment', 'ai_processing', 'notifications', 'data_sharing'].map((scope) => { const c = consents.data.find((x) => x.scope === scope); const on = c?.status === 'granted'; return (
              <div key={scope} className="rounded-xl border border-navy-100 p-3 dark:border-navy-800">
                <p className="text-sm font-medium capitalize">{scope.replace('_', ' ')}</p>
                <div className="mt-2 flex items-center justify-between"><Badge>{c?.status ?? 'not set'}</Badge>
                  <Button variant={on ? 'ghost' : 'primary'} className="px-2.5 py-1 text-xs" loading={setConsent.isPending && setConsent.variables?.scope === scope} onClick={() => setConsent.mutate({ scope, status: on ? 'revoked' : 'granted' })}>{on ? 'Revoke' : 'Grant'}</Button></div>
              </div>); })}
          </div>
        </Card>
      )}
      {rec.isLoading ? <Loading rows={4} /> : rec.error ? <ErrorState error={rec.error} /> : rec.data && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card title={<span className="flex items-center gap-2"><Stethoscope className="size-4 text-brand-600" />Diagnoses</span>}>
            <Table rows={rec.data.diagnoses} empty="No diagnoses" cols={[{ key: 'c', label: 'Code', render: (d: any) => <code>{d.code}</code> }, { key: 'd', label: 'Description', render: (d: any) => d.description }, { key: 't', label: 'Date', render: (d: any) => fmt(d.created_at) }]} />
          </Card>
          <Card title={<span className="flex items-center gap-2"><Pill className="size-4 text-brand-600" />Prescriptions</span>}>
            <Table rows={rec.data.prescriptions} empty="No prescriptions" cols={[{ key: 'd', label: 'Drug', render: (p: any) => p.drug }, { key: 'o', label: 'Dose', render: (p: any) => `${p.dose}, ${p.frequency}` }, { key: 's', label: 'Status', render: (p: any) => <Badge>{p.status}</Badge> }]} />
          </Card>
          <Card title={<span className="flex items-center gap-2"><FlaskConical className="size-4 text-brand-600" />Lab results</span>} className="lg:col-span-2">
            <Table rows={rec.data.labs} empty="No lab orders" cols={[{ key: 't', label: 'Test', render: (l: any) => l.test_code }, { key: 's', label: 'Status', render: (l: any) => <Badge>{l.status}</Badge> }, { key: 'v', label: 'Result', render: (l: any) => l.value != null ? `${l.value} ${l.unit}` : 'pending' }, { key: 'r', label: 'Reference', render: (l: any) => l.ref_low != null ? `${l.ref_low}–${l.ref_high}` : '–' }, { key: 'f', label: 'Flag', render: (l: any) => l.flag ? <Badge>{l.flag}</Badge> : '–' }]} />
          </Card>
        </div>
      )}
    </div>
  );
}
