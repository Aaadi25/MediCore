'use client';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { Card, ErrorState, Loading, Table } from '@/components/ui';

export default function Patients() {
  const [q, setQ] = useState('');
  const list = useQuery({ queryKey: ['patients', q], queryFn: async () => api<any[]>(`/patients?limit=50&q=${encodeURIComponent(q)}`) });
  return (
    <div className="space-y-6">
      <PageHeader title="Patients" subtitle="Directory shows demographics only. Opening a clinical record is checked for role, care relationship and consent, and audited." />
      <Card action={<label className="relative block"><span className="sr-only">Search patients</span><Search className="absolute left-3 top-2.5 size-4 text-navy-700/50" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" className="rounded-xl border border-navy-200 py-2 pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500/30 dark:border-navy-700 dark:bg-navy-950" /></label>} title={`${list.data?.meta?.total ?? '…'} patients`}>
        {list.isLoading ? <Loading rows={6} /> : list.error ? <ErrorState error={list.error} /> :
          <Table rows={list.data!.data} empty="No patients match" cols={[
            { key: 'n', label: 'Name', render: (p: any) => <Link className="font-medium text-brand-700 hover:underline dark:text-brand-300" href={`/patients/${p.id}`}>{p.full_name}</Link> },
            { key: 'm', label: 'MRN', render: (p: any) => <code className="text-xs">{p.mrn}</code> },
            { key: 'd', label: 'Date of birth', render: (p: any) => new Date(p.dob).toLocaleDateString('en-IN') },
            { key: 's', label: 'Sex', render: (p: any) => <span className="capitalize">{p.sex}</span> }]} />}
      </Card>
    </div>
  );
}
