'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, fmt } from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Card, ErrorState, Loading, Table } from '@/components/ui';

export default function Audit() {
  const [decision, setDecision] = useState('');
  const q = useQuery({ queryKey: ['audit', decision], queryFn: async () => (await api<any[]>(`/admin/audit?limit=100${decision ? `&decision=${decision}` : ''}`)).data });
  return (
    <div className="space-y-6">
      <PageHeader title="Audit trail" subtitle="Append-only. Every record access, allowed or denied, is recorded with a request id.">
        <div role="group" aria-label="Filter" className="flex gap-1 rounded-xl bg-white p-1 shadow-soft dark:bg-navy-900">{[['', 'All'], ['allow', 'Allowed'], ['deny', 'Denied']].map(([v, l]) => <button key={v} onClick={() => setDecision(v)} aria-pressed={decision === v} className={`rounded-lg px-3 py-1.5 text-sm ${decision === v ? 'bg-brand-600 text-white' : 'hover:bg-navy-50 dark:hover:bg-navy-800'}`}>{l}</button>)}</div>
      </PageHeader>
      <Card>{q.isLoading ? <Loading rows={8} /> : q.error ? <ErrorState error={q.error} /> :
        <Table rows={q.data!} empty="No audit events" cols={[
          { key: 'at', label: 'Time', render: (a: any) => fmt(a.at) },
          { key: 'who', label: 'Actor', render: (a: any) => <span>{a.actor ?? 'anonymous'} <span className="text-xs text-navy-700/60">({a.actor_role ?? '-'})</span></span> },
          { key: 'act', label: 'Action', render: (a: any) => <code className="text-xs">{a.action}</code> },
          { key: 'd', label: 'Decision', render: (a: any) => <Badge>{a.decision}</Badge> },
          { key: 'r', label: 'Reason', render: (a: any) => <span className="text-xs">{a.reason}</span> },
          { key: 'id', label: 'Request', render: (a: any) => <code className="text-[10px] opacity-60">{a.request_id?.slice(0, 8)}</code> }]} />}
      </Card>
    </div>
  );
}
