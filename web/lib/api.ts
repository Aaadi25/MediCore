export class ApiErr extends Error { constructor(public status: number, public code: string, message: string, public details?: { path: string; message: string }[], public requestId?: string) { super(message); } }
let refreshing: Promise<boolean> | null = null;
const refresh = () => (refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST' }).then((r) => r.ok).finally(() => setTimeout(() => (refreshing = null), 0)));

/** Typed fetch wrapper: JSON envelope, one silent refresh on 401, friendly errors. */
export async function api<T = any>(path: string, init: RequestInit & { json?: unknown; retried?: boolean } = {}): Promise<{ data: T; meta?: any }> {
  const { json, retried, ...rest } = init;
  const res = await fetch(`/api/v1${path}`, { ...rest, headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...rest.headers }, body: json !== undefined ? JSON.stringify(json) : rest.body });
  if (res.status === 401 && !retried && !path.startsWith('/auth/')) { if (await refresh()) return api(path, { ...init, retried: true }); }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/login')) window.location.href = '/login';
    const e = body.error ?? {}; throw new ApiErr(res.status, e.code ?? 'ERROR', e.message ?? 'Something went wrong', e.details, e.requestId);
  }
  return body;
}
export type Role = 'patient' | 'receptionist' | 'doctor' | 'nurse' | 'lab_tech' | 'billing' | 'admin';
export interface Me { id: string; email: string; role: Role; name: string; tenant: string; patient_id: string | null; timezone: string }
export const ROLE_LABEL: Record<Role, string> = { patient: 'Patient', receptionist: 'Receptionist', doctor: 'Doctor', nurse: 'Nurse', lab_tech: 'Lab Technician', billing: 'Billing Officer', admin: 'Administrator' };
export const fmt = (d: string, tz = 'Asia/Kolkata') => new Date(d).toLocaleString('en-IN', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' });
