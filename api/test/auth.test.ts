import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { seed, DEMO_PASSWORD } from '../src/seed.js';
import { app, DEMO } from './helpers.js';

beforeAll(() => seed(true));
const cookie = (r: request.Response, name: string) => ([] as string[]).concat(r.headers['set-cookie'] ?? []).find((c) => c.startsWith(name + '='))!.split(';')[0];

describe('auth and sessions', () => {
  it('login sets httpOnly cookies and /me works with cookie', async () => {
    const r = await request(app).post('/api/v1/auth/login').send({ email: DEMO.drMehta, password: DEMO_PASSWORD });
    expect(r.status).toBe(200);
    expect(String(r.headers['set-cookie'])).toMatch(/mc_at=.*HttpOnly/);
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie(r, 'mc_at'));
    expect(me.body.data.role).toBe('doctor');
  });
  it('wrong password is 401 with generic message', async () => {
    const r = await request(app).post('/api/v1/auth/login').send({ email: DEMO.drMehta, password: 'nope' });
    expect(r.status).toBe(401); expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
  });
  it('invalid body is 400; malformed JSON is 400 without stack trace', async () => {
    expect((await request(app).post('/api/v1/auth/login').send({ email: 'x' })).status).toBe(400);
    const r = await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{bad');
    expect(r.status).toBe(400); expect(JSON.stringify(r.body)).not.toMatch(/at .*\.ts/);
  });
  it('refresh rotates; reusing an old refresh token revokes the family', async () => {
    const l = await request(app).post('/api/v1/auth/login').send({ email: DEMO.nurse, password: DEMO_PASSWORD });
    const rt1 = cookie(l, 'mc_rt');
    const r1 = await request(app).post('/api/v1/auth/refresh').set('Cookie', rt1);
    expect(r1.status).toBe(200);
    const rt2 = cookie(r1, 'mc_rt');
    expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', rt1)).body.error.code).toBe('TOKEN_REUSED');
    expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', rt2)).status).toBe(401); // family revoked
  });
  it('logout revokes refresh token', async () => {
    const l = await request(app).post('/api/v1/auth/login').send({ email: DEMO.lab, password: DEMO_PASSWORD });
    const rt = cookie(l, 'mc_rt');
    await request(app).post('/api/v1/auth/logout').set('Cookie', rt);
    expect((await request(app).post('/api/v1/auth/refresh').set('Cookie', rt)).status).toBe(401);
  });
  it('no token -> 401, tampered token -> 401', async () => {
    expect((await request(app).get('/api/v1/appointments')).status).toBe(401);
    expect((await request(app).get('/api/v1/appointments').set('Authorization', 'Bearer abc.def.ghi')).body.error.code).toBe('TOKEN_INVALID');
  });
  it('CSRF: cross-site cookie POST is blocked, same-origin via proxy host allowed', async () => {
    const l = await request(app).post('/api/v1/auth/login').send({ email: DEMO.asha, password: DEMO_PASSWORD });
    const c = cookie(l, 'mc_at');
    const evil = await request(app).post('/api/v1/auth/logout').set('Cookie', c).set('Origin', 'https://evil.example');
    expect(evil.status).toBe(403); expect(evil.body.error.code).toBe('CSRF');
    const good = await request(app).post('/api/v1/auth/logout').set('Cookie', c).set('Origin', 'https://medicore-web.onrender.com').set('X-Forwarded-Host', 'medicore-web.onrender.com');
    expect(good.status).toBe(200);
  });
  it('health, readiness and request id', async () => {
    const r = await request(app).get('/ready').set('x-request-id', 'test-req-12345');
    expect(r.status).toBe(200); expect(r.headers['x-request-id']).toBe('test-req-12345');
  });
  it('role guard: doctor cannot register patients', async () => {
    const l = await request(app).post('/api/v1/auth/login').send({ email: DEMO.drRao, password: DEMO_PASSWORD });
    const r = await request(app).post('/api/v1/patients').set('Authorization', `Bearer ${l.body.data.accessToken}`).send({ fullName: 'X Y', dob: '2000-01-01', sex: 'male' });
    expect(r.status).toBe(403);
  });
  it('receptionist registers patient; future DOB rejected', async () => {
    const l = await request(app).post('/api/v1/auth/login').send({ email: DEMO.reception, password: DEMO_PASSWORD });
    const h = { Authorization: `Bearer ${l.body.data.accessToken}` };
    expect((await request(app).post('/api/v1/patients').set(h).send({ fullName: 'New Synthetic', dob: '2001-02-03', sex: 'female' })).status).toBe(201);
    expect((await request(app).post('/api/v1/patients').set(h).send({ fullName: 'Future Kid', dob: '2999-01-01', sex: 'female' })).status).toBe(400);
  });
});
