# MediCore – RUN.md (Windows PowerShell)

## Prerequisites
Node.js 22 LTS, Git, Docker Desktop (optional, for compose). PostgreSQL 16 only if you run without Docker.

## Option A: Docker (easiest)
```powershell
cd medicore
Copy-Item .env.example .env
docker compose up --build
```
Open http://localhost:3000 → login with any demo account (password `Demo@1234`).

## Option B: without Docker (local Postgres 16 must be running)
```powershell
cd medicore\api
npm ci
$env:DATABASE_URL="postgres://postgres:<your-local-pw>@localhost:5432/medicore"
npm run migrate; npm run seed
npm run dev            # API on http://localhost:4000
```
New PowerShell window:
```powershell
cd medicore\web
npm ci
$env:API_URL="http://localhost:4000"
npm run dev            # UI on http://localhost:3000
```

## Tests
```powershell
cd medicore\api
$env:DATABASE_URL="postgres://postgres:<your-local-pw>@localhost:5432/medicore_test"   # separate empty DB
npm test
cd ..\web; npm test
```

## Demo logins (password: Demo@1234)
| Role | Email |
|---|---|
| Patient | patient.asha@medicore.test |
| Patient (treatment consent revoked) | patient.rahul@medicore.test |
| Doctor | dr.mehta@medicore.test |
| Doctor (no relationship to Asha) | dr.rao@medicore.test |
| Receptionist | reception@medicore.test |
| Nurse | nurse.kaur@medicore.test |
| Lab technician | lab.singh@medicore.test |
| Billing officer | billing.das@medicore.test |
| Admin | admin@medicore.test |

## Deploy (Render Blueprint)
See README "Deploy" section. `render.yaml` creates DB + API + Web. Redis/worker are not deployed (known limitation).
