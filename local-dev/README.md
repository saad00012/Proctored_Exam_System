# Local Development, Testing & CI/CD

## 1. Local Infrastructure (PostgreSQL 17 + Valkey 9)

Start local PostgreSQL (port `54322`) and Valkey (port `6379`):

```powershell
docker compose -f docker-compose.local.yml up -d
```

On first startup, `local-dev/init-db.sql` automatically creates all tables and seeds `dnyanshree.edu.in` + default `settings` (`config`, `departments`, `system_maintenance`, `app_version`).

Stop local infrastructure:

```powershell
docker compose -f docker-compose.local.yml down
```

## 2. Backend (Local Dev & Tests)

1. Copy `backend/.env.example` to `backend/.env` (and place your Firebase `service-account.json` in `backend/` if testing authenticated endpoints).
2. Install & run:

```powershell
cd backend
npm install
npm run dev      # http://localhost:5000
```

3. Run syntax check & integration tests:

```powershell
cd backend
npm run lint
npm test
```

## 3. Dashboard (Local Dev & Build)

```powershell
cd dashboard
npm install
npm run dev      # http://localhost:5173
npm run lint
npm run build
```

## 4. Android (Local Build & Tests)

```powershell
cd android
.\gradlew.bat assembleDebug testDebugUnitTest
```

## 5. GitHub Actions CI/CD (`.github/workflows/ci-cd.yml`)

Every push or PR to `vps-migration` or `main` runs:
1. **`backend-test`**: Spins up PostgreSQL 17 + Valkey 9 services, loads `local-dev/init-db.sql`, runs `npm run lint` and `npm test`.
2. **`dashboard-build`**: Runs `npm run lint` (`oxlint`) and `npm run build` (`vite build`).
3. **`android-build`**: Compiles the debug APK (`assembleDebug`), runs `testDebugUnitTest`, and uploads `app-debug-apk` as a workflow artifact.
4. **`deploy-vps-staging`** (on push to `vps-migration`): Triggers Coolify webhooks when configured.

### Optional GitHub Repository Secrets
- `COOLIFY_BACKEND_WEBHOOK` — Coolify deploy webhook URL for `proctored-exam-backend`
- `COOLIFY_DASHBOARD_WEBHOOK` — Coolify deploy webhook URL for `proctored-exam-dashboard`
- `COOLIFY_API_TOKEN` — Coolify API token (if webhook requires Bearer auth)
- `GOOGLE_SERVICES_JSON` — Real `android/app/google-services.json` contents (optional; CI uses a placeholder if unset)
- `VITE_API_URL` — Defaults to `https://api-vps.dnyanshree.edu.in` if unset
