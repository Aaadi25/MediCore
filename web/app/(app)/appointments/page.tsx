'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarPlus } from 'lucide-react';
import { api, fmt } from '@/lib/api';
import { useMe } from '@/lib/useMe';
import { PageHeader } from '@/components/PageHeader';
import { Badge, Button, Card, ErrorState, Field, Loading, Select, Table } from '@/components/ui';

export default function Appointments() {
  const me = useMe().data!; const qc = useQueryClient(); const router = useRouter();
  const startVisit = useMutation({ mutationFn: (appointmentId: string) => api('/encounters', { method: 'POST', json: { appointmentId } }), onSuccess: (r: any) => router.push(`/visit/${r.data.id}`), onError: (e: any) => setMsg({ ok: false, text: e.message }) });
  const canBook = ['patient', 'receptionist', 'admin'].includes(me.role);
  const [f, setF] = useState({ patientId: me.patient_id ?? '', doctorId: '', date: new Date(Date.now() + 864e5).toISOString().slice(0, 10), slot: '', reason: '' });
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const list = useQuery({ queryKey: ['appts'], queryFn: async () => (await api<any[]>('/appointments?limit=100')).data });
  const doctors = useQuery({ queryKey: ['doctors'], queryFn: async () => (await api<any[]>('/doctors')).data });
  const patients = useQuery({ queryKey: ['patients'], enabled: me.role !== 'patient' && canBook, queryFn: async () => (await api<any[]>('/patients?limit=100')).data });
  const slots = useQuery({ queryKey: ['slots', f.doctorId, f.date], enabled: !!f.doctorId && !!f.date, queryFn: async () => (await api<any[]>(`/doctors/${f.doctorId}/availability?date=${f.date}`)).data });
  const book = useMutation({
    mutationFn: () => api('/appointments', { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, json: { patientId: f.patientId, doctorId: f.doctorId, startsAt: f.slot, durationMin: 30, reason: f.reason || undefined } }),
    onSuccess: () => { setMsg({ ok: true, text: 'Appointment booked' }); setF({ ...f, slot: '' }); qc.invalidateQueries({ queryKey: ['appts'] }); qc.invalidateQueries({ queryKey: ['slots'] }); },
    onError: (e: any) => setMsg({ ok: false, text: e.message }),
  });
  const setStatus = useMutation({ mutationFn: ({ id, status }: { id: string; status: string }) => api(`/appointments/${id}/status`, { method: 'POST', json: { status } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['appts'] }), onError: (e: any) => setMsg({ ok: false, text: e.message }) });
  const ready = f.patientId && f.doctorId && f.slot;

  return (
    <div className="space-y-6">
      <PageHeader title="Appointments" subtitle="Double-booking is blocked by the database, even under concurrent requests." />
      <div className="grid gap-6 xl:grid-cols-3">
        {canBook && (
          <Card title={<span className="flex items-center gap-2"><CalendarPlus className="size-4 text-brand-600" />Book appointment</span>}>
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); setMsg(null); book.mutate(); }}>
              {me.role !== 'patient' && <Select id="patient" label="Patient" value={f.patientId} onChange={(e) => setF({ ...f, patientId: e.target.value })}><option value="">Select patient</option>{patients.data?.map((p) => <option key={p.id} value={p.id}>{p.full_name} · {p.mrn}</option>)}</Select>}
              <Select id="doctor" label="Doctor" value={f.doctorId} onChange={(e) => setF({ ...f, doctorId: e.target.value, slot: '' })}><option value="">Select doctor</option>{doctors.data?.map((d) => <option key={d.id} value={d.id}>{d.full_name} · {d.department}</option>)}</Select>
              <Field id="date" label="Date" type="date" value={f.date} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setF({ ...f, date: e.target.value, slot: '' })} />
              <div>
                <p className="mb-1 text-sm font-medium">Available slots (IST)</p>
                {!f.doctorId ? <p className="text-xs text-navy-700/60">Pick a doctor first</p> : slots.isLoading ? <Loading rows={1} /> :
                  <div className="grid max-h-40 grid-cols-3 gap-1.5 overflow-y-auto" role="radiogroup" aria-label="Time slot">
                    {slots.data?.length ? slots.data.map((s) => { const v = s.starts_at; const on = f.slot === v; return <button type="button" role="radio" aria-checked={on} key={v} onClick={() => setF({ ...f, slot: v })} className={`rounded-lg px-2 py-1.5 text-xs font-medium ring-1 transition ${on ? 'bg-brand-600 text-white ring-brand-600' : 'ring-navy-200 hover:bg-brand-50 dark:ring-navy-700 dark:hover:bg-navy-800'}`}>{new Date(v).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })}</button>; }) : <p className="col-span-3 text-xs">No free slots this day</p>}
                  </div>}
              </div>
              <Field id="reason" label="Reason (optional)" maxLength={300} value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
              {msg && <p role="status" className={`rounded-lg p-2 text-sm ${msg.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>{msg.text}</p>}
              <Button type="submit" className="w-full" disabled={!ready} loading={book.isPending}>Confirm booking</Button>
            </form>
          </Card>
        )}
        <Card title="Schedule" className={canBook ? 'xl:col-span-2' : 'xl:col-span-3'}>
          {list.isLoading ? <Loading rows={5} /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> :
            <Table rows={[...(list.data ?? [])].reverse()} empty="No appointments" cols={[
              { key: 't', label: 'When', render: (a: any) => fmt(a.starts_at) },
              { key: 'p', label: 'Patient', render: (a: any) => a.patient_name },
              { key: 'd', label: 'Doctor', render: (a: any) => a.doctor_name },
              { key: 's', label: 'Status', render: (a: any) => <Badge>{a.status}</Badge> },
              { key: 'x', label: '', render: (a: any) => ['booked', 'checked_in'].includes(a.status) ? <div className="flex gap-1">
                  {me.role === 'doctor' && <Button className="px-2 py-1 text-xs" onClick={() => startVisit.mutate(a.id)}>Start visit</Button>}
                  {me.role !== 'patient' && <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setStatus.mutate({ id: a.id, status: 'checked_in' })}>Check in</Button>}
                  <Button variant="ghost" className="px-2 py-1 text-xs text-rose-600" onClick={() => setStatus.mutate({ id: a.id, status: 'cancelled' })}>Cancel</Button></div> : null }]} />}
        </Card>
      </div>
    </div>
  );
}
