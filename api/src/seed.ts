// Synthetic demo data only. Idempotent: skips if the demo tenant exists (unless reset=true).
import bcrypt from 'bcryptjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';
import { config } from './config.js';
import { ingestPolicies, reindexPatient } from './ai/retrieval.js';

export const DEMO_PASSWORD = 'Demo@1234';
export const DEMO = {
  admin: 'admin@medicore.test', reception: 'reception@medicore.test', drMehta: 'dr.mehta@medicore.test', drRao: 'dr.rao@medicore.test',
  nurse: 'nurse.kaur@medicore.test', lab: 'lab.singh@medicore.test', billing: 'billing.das@medicore.test',
  asha: 'patient.asha@medicore.test', rahul: 'patient.rahul@medicore.test', other: 'dr.other@otherclinic.test',
};
let s = 42; const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31); // deterministic PRNG

export async function seed(reset = false) {
  const c = await pool.connect();
  try {
    if (reset) await c.query(`TRUNCATE tenants, departments, users, refresh_tokens, patients, care_team, provider_schedules, appointments, waitlist, encounters, diagnoses, prescriptions, lab_orders, lab_results, invoices, payments, consents, audit_logs, notifications, failed_jobs, documents, doc_chunks, ai_requests, agent_runs CASCADE`);
    if ((await c.query(`SELECT 1 FROM tenants WHERE name='MediCore General Hospital'`)).rowCount) return;
    await c.query('BEGIN');
    const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
    const one = async (sql: string, p: unknown[]) => (await c.query(sql, p)).rows[0];
    const t1 = (await one(`INSERT INTO tenants(name) VALUES ('MediCore General Hospital') RETURNING id`, [])).id;
    const t2 = (await one(`INSERT INTO tenants(name) VALUES ('Other Clinic (isolation test)') RETURNING id`, [])).id;
    const dep: Record<string, string> = {};
    for (const n of ['Cardiology', 'General Medicine', 'Laboratory', 'Billing', 'Front Desk', 'Administration']) dep[n] = (await one(`INSERT INTO departments(tenant_id,name) VALUES ($1,$2) RETURNING id`, [t1, n])).id;
    const user = async (t: string, email: string, role: string, name: string, d?: string) => (await one(`INSERT INTO users(tenant_id,email,password_hash,role,full_name,department_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [t, email, hash, role, name, d ? dep[d] : null])).id as string;
    const U = {
      admin: await user(t1, DEMO.admin, 'admin', 'Anita Admin', 'Administration'),
      reception: await user(t1, DEMO.reception, 'receptionist', 'Ravi Reception', 'Front Desk'),
      drMehta: await user(t1, DEMO.drMehta, 'doctor', 'Dr. Kavya Mehta', 'Cardiology'),
      drRao: await user(t1, DEMO.drRao, 'doctor', 'Dr. Arjun Rao', 'General Medicine'),
      nurse: await user(t1, DEMO.nurse, 'nurse', 'Nurse Simran Kaur', 'General Medicine'),
      lab: await user(t1, DEMO.lab, 'lab_tech', 'Lab Tech Vikram Singh', 'Laboratory'),
      billing: await user(t1, DEMO.billing, 'billing', 'Billing Officer Priya Das', 'Billing'),
      asha: await user(t1, DEMO.asha, 'patient', 'Asha Verma'),
      rahul: await user(t1, DEMO.rahul, 'patient', 'Rahul Iyer'),
      other: await user(t2, DEMO.other, 'doctor', 'Dr. Other Tenant'),
    };
    for (const d of [U.drMehta, U.drRao, U.other]) for (let w = 0; w < 7; w++) await c.query(`INSERT INTO provider_schedules(doctor_id,weekday,start_time,end_time,timezone) VALUES ($1,$2,'09:00','17:00','Asia/Kolkata')`, [d, w]);
    let n = 1000;
    const patient = async (t: string, name: string, dob: string, sex: string, uid?: string) => (await one(`INSERT INTO patients(tenant_id,user_id,mrn,full_name,dob,sex,email) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [t, uid ?? null, `MRN-${++n}`, name, dob, sex, `${name.split(' ')[0].toLowerCase()}@example.test`])).id as string;
    const P = {
      asha: await patient(t1, 'Asha Verma', '1988-04-12', 'female', U.asha),
      rahul: await patient(t1, 'Rahul Iyer', '1975-09-30', 'male', U.rahul),
      neha: await patient(t1, 'Neha Gupta', '1995-01-21', 'female'),
      zed: await patient(t2, 'Zed Othertenant', '1980-06-06', 'male'),
    };
    const consent = (p: string, scope: string, status: string) => c.query(`INSERT INTO consents(patient_id,scope,status,recorded_by) VALUES ($1,$2,$3,$4)`, [p, scope, status, U.reception]);
    for (const p of [P.asha, P.neha, P.zed]) { await consent(p, 'treatment', 'granted'); await consent(p, 'ai_processing', 'granted'); await consent(p, 'notifications', 'granted'); }
    await consent(P.rahul, 'treatment', 'granted'); await consent(P.rahul, 'treatment', 'revoked'); // revoked -> clinicians blocked
    await c.query(`INSERT INTO care_team VALUES ($1,$2),($3,$2)`, [P.asha, U.nurse, P.neha]);
    // clinical history for Asha (Dr Mehta) and Neha (Dr Rao)
    const clinical = async (p: string, doc: string, daysAgo: number, dx: [string, string], drug: string, test: string, val: number, unit: string, lo: number, hi: number) => {
      const a = await one(`INSERT INTO appointments(tenant_id,patient_id,doctor_id,starts_at,ends_at,status,reason,created_by) VALUES ($1,$2,$3, date_trunc('day', now()) - ($4 || ' days')::interval + interval '4 hours', date_trunc('day', now()) - ($4 || ' days')::interval + interval '4 hours 30 min','completed','Follow-up',$5) RETURNING id, starts_at`, [t1, p, doc, daysAgo, U.reception]);
      const e = await one(`INSERT INTO encounters(tenant_id,patient_id,doctor_id,appointment_id,status,started_at,ended_at,notes) VALUES ($1,$2,$3,$4,'finished',$5,$5::timestamptz + interval '25 min','Synthetic note: routine review.') RETURNING id`, [t1, p, doc, a.id, a.starts_at]);
      await c.query(`INSERT INTO diagnoses(encounter_id,patient_id,code,description,created_by) VALUES ($1,$2,$3,$4,$5)`, [e.id, p, dx[0], dx[1], doc]);
      await c.query(`INSERT INTO prescriptions(encounter_id,patient_id,prescriber_id,drug,dose,frequency,duration_days) VALUES ($1,$2,$3,$4,'1 tab','once daily',30)`, [e.id, p, doc, drug]);
      const o = await one(`INSERT INTO lab_orders(encounter_id,patient_id,ordered_by,test_code,status,ordered_at,collected_at,resulted_at) VALUES ($1,$2,$3,$4,'resulted',$5,$5::timestamptz + interval '1 hour',$5::timestamptz + interval '6 hours') RETURNING id`, [e.id, p, doc, test, a.starts_at]);
      await c.query(`INSERT INTO lab_results(lab_order_id,patient_id,value,unit,ref_low,ref_high,flag,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [o.id, p, val, unit, lo, hi, val < lo ? 'low' : val > hi ? 'high' : 'normal', U.lab]);
      await c.query(`INSERT INTO invoices(tenant_id,patient_id,encounter_id,amount_cents,status) VALUES ($1,$2,$3,$4,'issued')`, [t1, p, e.id, 150000]);
      return e.id;
    };
    await clinical(P.asha, U.drMehta, 10, ['I10', 'Essential hypertension (synthetic)'], 'Amlodipine 5mg', 'LIPID', 210, 'mg/dL', 0, 200);
    await clinical(P.neha, U.drRao, 5, ['E55.9', 'Vitamin D deficiency (synthetic)'], 'Cholecalciferol 1000IU', 'VITD', 18, 'ng/mL', 30, 100);
    await clinical(P.rahul, U.drMehta, 20, ['R51', 'Headache (synthetic)'], 'Paracetamol 500mg', 'CBC', 13.5, 'g/dL', 13, 17);
    await c.query(`INSERT INTO lab_orders(encounter_id,patient_id,ordered_by,test_code) SELECT id, patient_id, doctor_id, 'HBA1C' FROM encounters WHERE patient_id=$1`, [P.asha]); // pending lab
    // historic appointment volume for analytics (synthetic patients, no logins)
    const extra: string[] = [];
    for (const nm of ['Ishaan Bose', 'Meera Pillai', 'Kabir Khan', 'Tara Nair', 'Dev Malhotra', 'Sara Thomas', 'Om Prakash', 'Zoya Ali']) { const id = await patient(t1, nm, `19${60 + Math.floor(rnd() * 40)}-0${1 + Math.floor(rnd() * 9)}-1${Math.floor(rnd() * 9)}`, rnd() > 0.5 ? 'female' : 'male'); extra.push(id); await consent(id, 'treatment', 'granted'); }
    for (let d = 1; d <= 14; d++) for (const [i, doc] of [U.drMehta, U.drRao].entries()) for (let k = 0; k < 3; k++) {
      const st = rnd(); const status = st < 0.75 ? 'completed' : st < 0.88 ? 'cancelled' : 'no_show';
      await c.query(`INSERT INTO appointments(tenant_id,patient_id,doctor_id,starts_at,ends_at,status,reason,created_by,created_at) VALUES ($1,$2,$3, date_trunc('day', now()) - ($4 || ' days')::interval + ($5 || ' minutes')::interval, date_trunc('day', now()) - ($4 || ' days')::interval + ($5 || ' minutes')::interval + interval '30 min', $6, 'Synthetic visit', $7, date_trunc('day', now()) - (($4::int + 1 + floor($8::float8*10)::int) || ' days')::interval)`,
        [t1, extra[(d + k + i * 3) % extra.length], doc, d, 300 + k * 60 + i * 30, status, U.reception, rnd()]);
    }
    // upcoming bookings (IST afternoons) so dashboards have live data
    for (const [p, d, day, hh] of [[P.asha, U.drMehta, 1, 15], [P.neha, U.drRao, 1, 15], [P.rahul, U.drMehta, 2, 16], [extra[0], U.drRao, 2, 15], [extra[1], U.drMehta, 3, 15]] as [string, string, number, number][])
      await c.query(`INSERT INTO appointments(tenant_id,patient_id,doctor_id,starts_at,ends_at,reason,created_by) VALUES ($1,$2,$3, ((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + ($4 || ' days')::interval + ($5 || ' hours')::interval) AT TIME ZONE 'Asia/Kolkata'), ((date_trunc('day', now() AT TIME ZONE 'Asia/Kolkata') + ($4 || ' days')::interval + ($5 || ' hours')::interval + interval '30 min') AT TIME ZONE 'Asia/Kolkata'), 'Consultation', $6)`, [t1, p, d, day, hh, U.reception]);
    await c.query('COMMIT');
    await ingestPolicies(t1); await ingestPolicies(t2);
    for (const p of Object.values(P)) await reindexPatient(p);
    await c.query(`INSERT INTO waitlist (patient_id, doctor_id, preferred_date) VALUES ($1,$2,(now() AT TIME ZONE 'Asia/Kolkata')::date + 1)`, [P.rahul, U.drMehta]);
    console.log('seeded demo data');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  if (!config.seedDemo) { console.log('SEED_DEMO=false, skipping'); process.exit(0); }
  seed(process.argv.includes('--reset')).then(() => pool.end()).catch((e) => { console.error('seed failed:', e.message); process.exit(1); });
}
