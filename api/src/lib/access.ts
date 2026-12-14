import type { Request } from 'express';
import { q } from '../db.js';
import { ApiError } from './http.js';
import type { AuthUser } from './auth.js';

export type Purpose = 'demographics' | 'clinical' | 'lab' | 'billing' | 'consent';

export async function audit(req: Request, a: { action: string; resourceType: string; resourceId?: string | null; patientId?: string | null; decision: 'allow' | 'deny'; reason?: string }) {
  const u = req.user;
  await q(`INSERT INTO audit_logs (tenant_id, actor_id, actor_role, action, resource_type, resource_id, patient_id, decision, reason, request_id, ip)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [u?.tenantId ?? null, u?.id ?? null, u?.role ?? null, a.action, a.resourceType, a.resourceId ?? null, a.patientId ?? null, a.decision, a.reason ?? null, req.id, req.ip]);
}

export async function activeConsent(patientId: string, scope: string): Promise<boolean> {
  const r = await q(`SELECT status FROM consents WHERE patient_id=$1 AND scope=$2 ORDER BY created_at DESC LIMIT 1`, [patientId, scope]);
  return r.rows[0]?.status === 'granted';
}

async function hasRelationship(u: AuthUser, patientId: string): Promise<boolean> {
  const r = await q(`SELECT 1 FROM care_team WHERE patient_id=$1 AND user_id=$2
                     UNION ALL SELECT 1 FROM appointments WHERE patient_id=$1 AND doctor_id=$2 AND status <> 'cancelled'
                     UNION ALL SELECT 1 FROM encounters WHERE patient_id=$1 AND doctor_id=$2 LIMIT 1`, [patientId, u.id]);
  return r.rowCount! > 0;
}

// Least-privilege matrix: which role may use which purpose at all.
const ROLE_PURPOSES: Record<string, Purpose[]> = {
  patient: ['demographics', 'clinical', 'lab', 'billing', 'consent'], // own record only
  doctor: ['demographics', 'clinical', 'lab'],
  nurse: ['demographics', 'clinical', 'lab'],
  lab_tech: ['demographics', 'lab'],
  receptionist: ['demographics', 'consent'],
  billing: ['demographics', 'billing'],
  admin: ['demographics', 'consent'], // admin cannot read clinical notes (no break-glass in this build)
};

/** Decide + audit access to a patient's data. Throws 403/404. Every call writes one audit row. */
export async function assertPatientAccess(req: Request, patientId: string, purpose: Purpose, action = `read:${purpose}`) {
  const u = req.user!;
  const deny = async (reason: string, status = 403) => {
    await audit(req, { action, resourceType: 'patient', resourceId: patientId, patientId: status === 404 ? null : patientId, decision: 'deny', reason });
    throw status === 404 ? new ApiError(404, 'NOT_FOUND', 'Patient not found') : new ApiError(403, 'ACCESS_DENIED', 'You are not allowed to access this record');
  };
  if (!/^[0-9a-f-]{36}$/i.test(patientId)) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid patient id');
  const p = (await q(`SELECT id, tenant_id, user_id FROM patients WHERE id=$1 AND deleted_at IS NULL`, [patientId])).rows[0];
  // Other tenant looks exactly like "not found" (no existence oracle / IDOR)
  if (!p || p.tenant_id !== u.tenantId) return deny('not_found_or_other_tenant', 404);
  if (!ROLE_PURPOSES[u.role]?.includes(purpose)) return deny(`role_${u.role}_not_allowed_${purpose}`);
  if (u.role === 'patient') {
    if (p.user_id !== u.id) return deny('not_own_record');
  } else if (['doctor', 'nurse'].includes(u.role)) {
    if (!(await hasRelationship(u, patientId))) return deny('no_care_relationship');
    if (!(await activeConsent(patientId, 'treatment'))) return deny('treatment_consent_not_active');
  } else if (u.role === 'lab_tech' && purpose === 'lab') {
    if (!(await activeConsent(patientId, 'treatment'))) return deny('treatment_consent_not_active');
  }
  await audit(req, { action, resourceType: 'patient', resourceId: patientId, patientId, decision: 'allow', reason: purpose });
  return p;
}
