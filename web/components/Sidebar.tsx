'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BarChart3, Bot, CalendarClock, FileHeart, FlaskConical, HeartPulse, LayoutDashboard, LogOut, Menu, Moon, Receipt, ShieldCheck, Sun, Users, X } from 'lucide-react';
import { useState } from 'react';
import { api, ROLE_LABEL, type Me, type Role } from '@/lib/api';
import { cx } from './ui';

const NAV: { href: string; label: string; icon: any; roles: Role[] | 'all' }[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: 'all' },
  { href: '/appointments', label: 'Appointments', icon: CalendarClock, roles: ['patient', 'receptionist', 'doctor', 'nurse', 'admin'] },
  { href: '/patients', label: 'Patients', icon: Users, roles: ['receptionist', 'doctor', 'nurse', 'lab_tech', 'billing', 'admin'] },
  { href: '/patients/me', label: 'My health record', icon: FileHeart, roles: ['patient'] },
  { href: '/lab', label: 'Lab queue', icon: FlaskConical, roles: ['lab_tech', 'admin'] },
  { href: '/billing', label: 'Billing', icon: Receipt, roles: ['billing', 'patient', 'admin'] },
  { href: '/agent', label: 'Follow-up agent', icon: Bot, roles: ['receptionist', 'doctor', 'admin'] },
  { href: '/analytics', label: 'Analytics', icon: BarChart3, roles: ['admin', 'receptionist', 'doctor'] },
  { href: '/audit', label: 'Audit trail', icon: ShieldCheck, roles: ['admin'] },
];

export function Sidebar({ me }: { me: Me }) {
  const path = usePathname(); const [open, setOpen] = useState(false);
  const toggleTheme = () => { const d = document.documentElement.classList.toggle('dark'); localStorage.theme = d ? 'dark' : 'light'; };
  const logout = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); window.location.href = '/login'; };
  const items = NAV.filter((n) => n.roles === 'all' || n.roles.includes(me.role));
  return (
    <>
      <button className="fixed left-4 top-4 z-40 rounded-xl bg-navy-900 p-2 text-white shadow lg:hidden" onClick={() => setOpen(!open)} aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open}>{open ? <X className="size-5" /> : <Menu className="size-5" />}</button>
      <aside className={cx('fixed inset-y-0 left-0 z-30 flex w-64 flex-col bg-gradient-to-b from-navy-900 via-navy-900 to-navy-950 text-navy-100 transition-transform lg:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex items-center gap-3 px-6 py-6">
          <div className="grid size-10 place-items-center rounded-xl bg-gradient-to-br from-brand-400 to-emerald-500 shadow-lg shadow-brand-500/30"><HeartPulse className="size-5 text-white" aria-hidden /></div>
          <div><p className="text-lg font-bold text-white">MediCore</p><p className="text-xs text-navy-200/70">{me.tenant}</p></div>
        </div>
        <nav aria-label="Main" className="flex-1 space-y-1 px-3">
          {items.map(({ href, label, icon: I }) => {
            const active = path === href || (href !== '/dashboard' && path.startsWith(href) && !(href === '/patients' && path === '/patients/me'));
            return <Link key={href} href={href} onClick={() => setOpen(false)} aria-current={active ? 'page' : undefined}
              className={cx('flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition', active ? 'bg-brand-500/15 text-white ring-1 ring-brand-400/30' : 'text-navy-200/80 hover:bg-white/5 hover:text-white')}><I className={cx('size-4', active && 'text-brand-300')} aria-hidden />{label}</Link>;
          })}
        </nav>
        <div className="m-3 rounded-xl bg-white/5 p-3">
          <p className="truncate text-sm font-semibold text-white">{me.name}</p>
          <p className="text-xs text-brand-300">{ROLE_LABEL[me.role]}</p>
          <div className="mt-3 flex gap-2">
            <button onClick={toggleTheme} className="flex-1 rounded-lg bg-white/5 p-2 text-xs hover:bg-white/10" aria-label="Toggle dark mode"><Sun className="mx-auto size-4 dark:hidden" /><Moon className="mx-auto hidden size-4 dark:block" /></button>
            <button onClick={logout} className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-white/5 p-2 text-xs hover:bg-rose-500/20"><LogOut className="size-4" aria-hidden />Logout</button>
          </div>
        </div>
      </aside>
    </>
  );
}
