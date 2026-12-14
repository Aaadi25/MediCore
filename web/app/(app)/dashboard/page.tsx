'use client';
import { useQuery } from '@tanstack/react-query';
import { Activity, CalendarClock, ShieldAlert, Stethoscope, Users } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, fmt, ROLE_LABEL } from '@/lib/api';
import { useMe } from '@/lib/useMe';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Card, ErrorState, Loading, StatCard, Table } from '@/components/ui';

export default function Dashboard() {
  const me = useMe().data!;
  const canAppts = ['patient', 'receptionist', 'doctor', 'nurse', 'admin'].includes(me.role);
  const stats = useQuery({ queryKey: ['stats'], enabled: ['admin', 'receptionist'].includes(me.role), queryFn: async () => (await api('/admin/stats')).data });
  const appts = useQuery({ queryKey: ['appts', 'dash'], enabled: canAppts, queryFn: async () => (await api<any[]>('/appointments?limit=100')).data });
  const consents = useQuery({ queryKey: ['consents', me.patient_id], enabled: !!me.patient_id, queryFn: async () => (await api<any[]>(`/patients/${me.patient_id}/consents`)).data });
  const list = appts.data ?? [];
  const upcoming = list.filter((a) => new Date(a.starts_at) > new Date() && a.status === 'booked');
  const byStatus = Object.entries(list.reduce((m: Record<string, number>, a) => ((m[a.status] = (m[a.status] ?? 0) + 1), m), {})).map(([status, n]) => ({ status: status.replace('_', ' '), n }));
  const hello = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <div className="space-y-6">
      <div className="animate-in overflow-hidden rounded-2xl bg-gradient-to-r from-navy-900 via-navy-800 to-brand-700 p-6 text-white shadow-soft">
        <p className="text-sm text-brand-200">{ROLE_LABEL[me.role]} workspace</p>
        <h1 className="mt-1 text-2xl font-bold md:text-3xl">{hello}, {me.name.split(' ').slice(0, 2).join(' ')}</h1>
        <p className="mt-1 text-sm text-navy-100/80">{me.tenant} · {new Date().toLocaleDateString('en-IN', { dateStyle: 'full' })}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.data && <>
          <StatCard label="Registered patients" value={stats.data.patients} icon={<Users className="size-5" />} />
          <StatCard label="Appointments today" value={stats.data.today} icon={<CalendarClock className="size-5" />} tone="navy" />
          <StatCard label="Upcoming booked" value={stats.data.upcoming} icon={<Activity className="size-5" />} tone="amber" />
          <StatCard label="Denied access (7d)" value={stats.data.denied_7d} icon={<ShieldAlert className="size-5" />} tone="rose" hint="from audit trail" />
        </>}
        {!stats.data && canAppts && <>
          <StatCard label="Upcoming appointments" value={appts.isLoading ? '…' : upcoming.length} icon={<CalendarClock className="size-5" />} />
          <StatCard label="Completed visits" value={appts.isLoading ? '…' : list.filter((a) => a.status === 'completed').length} icon={<Stethoscope className="size-5" />} tone="navy" />
        </>}
        {consents.data && <StatCard label="Treatment consent" value={consents.data.find((c) => c.scope === 'treatment')?.status ?? 'none'} icon={<ShieldAlert className="size-5" />} tone="amber" hint="you control who sees your record" />}
      </div>
      {canAppts ? (
        <div className="grid gap-6 xl:grid-cols-3">
          <Card title="Upcoming appointments" className="xl:col-span-2">
            {appts.isLoading ? <Loading /> : appts.error ? <ErrorState error={appts.error} onRetry={() => appts.refetch()} /> :
              <Table rows={upcoming.slice(0, 8)} empty="No upcoming appointments" cols={[
                { key: 't', label: 'When', render: (a: any) => fmt(a.starts_at) },
                { key: 'p', label: 'Patient', render: (a: any) => a.patient_name },
                { key: 'd', label: 'Doctor', render: (a: any) => a.doctor_name },
                { key: 's', label: 'Status', render: (a: any) => <Badge>{a.status}</Badge> }]} />}
          </Card>
          <Card title="Appointments by status">
            {appts.isLoading ? <Loading /> : byStatus.length ? <div className="h-56"><ResponsiveContainer><BarChart data={byStatus}><XAxis dataKey="status" fontSize={12} tickLine={false} axisLine={false} /><YAxis fontSize={12} allowDecimals={false} tickLine={false} axisLine={false} width={28} /><Tooltip cursor={{ fill: 'rgba(20,163,143,.08)' }} /><Bar dataKey="n" name="Appointments" fill="#14a38f" radius={[6, 6, 0, 0]} /></BarChart></ResponsiveContainer></div> : <p className="text-sm">No data</p>}
          </Card>
        </div>
      ) : (
        <Card title={`${ROLE_LABEL[me.role]} queue`}><p className="text-sm text-navy-700/70 dark:text-navy-200/70">Open the <a className="font-semibold text-brand-700 underline" href={me.role === 'lab_tech' ? '/lab' : '/billing'}>{me.role === 'lab_tech' ? 'lab work queue' : 'billing worklist'}</a>. You only see the data your role needs.</p></Card>
      )}
    </div>
  );
}
