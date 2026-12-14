'use client';
import { useQuery } from '@tanstack/react-query';
import { Clock, FlaskConical, Percent, UserX } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/PageHeader';
import { Card, ErrorState, Loading, StatCard } from '@/components/ui';

const get = (r: string) => async () => (await fetch(`/api/v1/analytics/${r}?days=30`).then(async (x) => { const j = await x.json(); if (!x.ok) throw Object.assign(new Error(j.error?.message ?? 'Unavailable'), { status: x.status }); return j; }));
export default function Analytics() {
  const u = useQuery({ queryKey: ['an-u'], queryFn: get('utilization') }); const w = useQuery({ queryKey: ['an-w'], queryFn: get('wait-times') });
  const l = useQuery({ queryKey: ['an-l'], queryFn: get('lab-turnaround') }); const p = useQuery({ queryKey: ['an-p'], queryFn: get('population') });
  void api;
  if (u.isLoading) return <Loading rows={6} />;
  if (u.error) return <ErrorState error={u.error} onRetry={() => u.refetch()} />;
  const s = u.data.summary;
  return (
    <div className="space-y-6">
      <PageHeader title="Operational analytics" subtitle="Synthetic data, last 30 days. Operational statistics only, never diagnosis or treatment advice." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Completion rate" value={`${Math.round((s.completion_rate ?? 0) * 100)}%`} icon={<Percent className="size-5" />} />
        <StatCard label="No-show rate" value={`${Math.round((s.no_show_rate ?? 0) * 100)}%`} icon={<UserX className="size-5" />} tone="rose" />
        <StatCard label="Booking → visit" value={w.data ? `${w.data.mean_days_booking_to_visit ?? '–'} d` : '…'} hint={w.data ? `p90 ${w.data.p90_days} d` : ''} icon={<Clock className="size-5" />} tone="navy" />
        <StatCard label="Lab turnaround" value={l.data ? `${l.data.median_hours ?? '–'} h` : '…'} hint={l.data ? `${l.data.pending} pending` : ''} icon={<FlaskConical className="size-5" />} tone="amber" />
      </div>
      <Card title="Appointments per day">
        <div className="h-72"><ResponsiveContainer><BarChart data={u.data.by_day}><CartesianGrid strokeDasharray="3 3" vertical={false} opacity={0.3} /><XAxis dataKey="date" fontSize={11} tickFormatter={(d) => d.slice(5)} /><YAxis fontSize={11} allowDecimals={false} width={28} /><Tooltip /><Legend />
          <Bar dataKey="completed" stackId="a" fill="#14a38f" /><Bar dataKey="cancelled" stackId="a" fill="#94a3b8" /><Bar dataKey="no_show" stackId="a" fill="#f59e0b" /><Bar dataKey="booked" stackId="a" fill="#6366f1" radius={[4, 4, 0, 0]} /></BarChart></ResponsiveContainer></div>
      </Card>
      {p.data && <Card title="Synthetic population (cells under 3 suppressed)"><div className="grid gap-4 sm:grid-cols-2 text-sm">
        <div>{Object.entries(p.data.age_bands).map(([k, v]) => <p key={k} className="flex justify-between border-b border-navy-50 py-1 dark:border-navy-800"><span>Age {k}</span><b>{String(v)}</b></p>)}</div>
        <div>{Object.entries(p.data.sex).map(([k, v]) => <p key={k} className="flex justify-between border-b border-navy-50 py-1 capitalize dark:border-navy-800"><span>{k}</span><b>{String(v)}</b></p>)}</div></div></Card>}
    </div>
  );
}
