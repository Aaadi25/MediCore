import request from 'supertest';
import { createApp } from '../src/app.js';
import { q } from '../src/db.js';
import { DEMO, DEMO_PASSWORD } from '../src/seed.js';
export const app = createApp();
export { DEMO, q };
export async function login(email: string) {
  const r = await request(app).post('/api/v1/auth/login').send({ email, password: DEMO_PASSWORD });
  if (r.status !== 200) throw new Error(`login failed ${email} ${r.status}`);
  const h = { Authorization: `Bearer ${r.body.data.accessToken}` };
  return {
    get: (u: string) => request(app).get(u).set(h),
    post: (u: string, body?: object, extra: Record<string, string> = {}) => request(app).post(u).set({ ...h, ...extra }).send(body ?? {}),
  };
}
export const pid = async (name: string) => (await q(`SELECT id FROM patients WHERE full_name=$1`, [name])).rows[0].id as string;
export const uid = async (email: string) => (await q(`SELECT id FROM users WHERE email=$1`, [email])).rows[0].id as string;
/** ISO time in Asia/Kolkata, `days` ahead, at hh:mm local */
export const ist = (days: number, hhmm: string) => {
  const d = new Date(Date.now() + days * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  return `${d}T${hhmm}:00+05:30`;
};
