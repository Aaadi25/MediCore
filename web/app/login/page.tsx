'use client';
import { useState } from 'react';
import { z } from 'zod';
import { Activity, CalendarCheck, HeartPulse, Lock, ShieldCheck } from 'lucide-react';
import { api, ApiErr } from '@/lib/api';
import { Button, Field } from '@/components/ui';

const Schema = z.object({ email: z.string().email('Enter a valid email'), password: z.string().min(1, 'Password is required') });
const DEMOS = [['Patient', 'patient.asha@medicore.test'], ['Doctor', 'dr.mehta@medicore.test'], ['Receptionist', 'reception@medicore.test'], ['Nurse', 'nurse.kaur@medicore.test'], ['Lab', 'lab.singh@medicore.test'], ['Billing', 'billing.das@medicore.test'], ['Admin', 'admin@medicore.test']];

export default function LoginPage() {
  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState(''); const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault(); setMsg('');
    const p = Schema.safeParse(form);
    if (!p.success) { setErrors(Object.fromEntries(p.error.issues.map((i) => [i.path[0], i.message]))); return; }
    setErrors({}); setBusy(true);
    try { await api('/auth/login', { method: 'POST', json: p.data }); window.location.href = '/dashboard'; }
    catch (err) { setMsg(err instanceof ApiErr ? err.message : 'Network error'); setBusy(false); }
  }
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-gradient-to-br from-navy-950 via-navy-800 to-brand-800 p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <div aria-hidden className="absolute -right-24 -top-24 size-96 rounded-full bg-brand-400/20 blur-3xl" />
        <div aria-hidden className="absolute -bottom-32 -left-16 size-96 rounded-full bg-emerald-400/10 blur-3xl" />
        <div className="relative flex items-center gap-3"><div className="grid size-11 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-emerald-500"><HeartPulse className="size-6" aria-hidden /></div><span className="text-xl font-bold">MediCore</span></div>
        <div className="relative max-w-md space-y-6">
          <h1 className="text-4xl font-bold leading-tight">Hospital operations,<br /><span className="bg-gradient-to-r from-brand-300 to-emerald-200 bg-clip-text text-transparent">secure by design.</span></h1>
          <p className="text-navy-100/80">Appointments, encounters, labs and billing with consent-aware access and a complete audit trail.</p>
          <ul className="space-y-3 text-sm">
            {[[CalendarCheck, 'Conflict-free doctor scheduling'], [ShieldCheck, 'Role + consent based record access'], [Activity, 'Every access audited']].map(([I, t]: any) => <li key={t} className="flex items-center gap-3"><span className="grid size-8 place-items-center rounded-lg bg-white/10"><I className="size-4 text-brand-300" aria-hidden /></span>{t}</li>)}
          </ul>
        </div>
        <p className="relative text-xs text-navy-200/60">Synthetic data only. Not for clinical use.</p>
      </div>
      <div className="flex items-center justify-center p-6">
        <form onSubmit={submit} noValidate className="animate-in w-full max-w-sm space-y-5" aria-labelledby="login-title">
          <div className="lg:hidden flex items-center gap-2 text-brand-600"><HeartPulse aria-hidden /><span className="font-bold">MediCore</span></div>
          <div><h2 id="login-title" className="text-2xl font-bold">Welcome back</h2><p className="text-sm text-navy-700/70 dark:text-navy-200/70">Sign in to your MediCore workspace</p></div>
          <Field id="email" label="Email" type="email" autoComplete="username" value={form.email} error={errors.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <Field id="password" label="Password" type="password" autoComplete="current-password" value={form.password} error={errors.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          {msg && <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{msg}</p>}
          <Button type="submit" loading={busy} className="w-full py-2.5"><Lock className="size-4" aria-hidden />Sign in</Button>
          <fieldset className="rounded-xl border border-dashed border-navy-200 p-3 dark:border-navy-700">
            <legend className="px-1 text-xs font-medium text-navy-700/70 dark:text-navy-200/70">Demo accounts (password Demo@1234)</legend>
            <div className="flex flex-wrap gap-1.5">{DEMOS.map(([r, e]) => <button type="button" key={e} onClick={() => setForm({ email: e, password: 'Demo@1234' })} className="rounded-lg bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700 transition hover:bg-brand-100 dark:bg-brand-500/10 dark:text-brand-300">{r}</button>)}</div>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
