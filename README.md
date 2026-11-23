# Nlistly

Nlistly brings recruitment, workforce planning and employee development into one application.

- **Recruitment:** requisitions and applicants, screening, interview scheduling, private panel notes and scoring, review decisions and offers.
- **Workforce:** employees, departments, teams, job roles and reporting lines. Employee histories show who changed what and when.
- **Capability:** competency frameworks, self and reviewer assessments, final decisions, qualification awards, a shared skills catalogue and development plans.
- **Data:** Workday requisition imports, historical competency assessment imports, scoped reporting and audited administrator backups.
- **Notifications:** configurable email and independent opt-in browser notifications.

## Deploy

Use Docker Compose, an external **PostgreSQL 18** database with ICU support, an LDAP directory or SAML 2.0 identity provider, and an HTTPS reverse proxy. Run one API instance: sessions and SAML sign-in state are process-local.

1. Provision an empty database and a dedicated service account login that can create and own its application objects.
2. Copy [`.env.example`](.env.example) to `.env`. Set the five `DATABASE_*` connection settings, or remove those entries and use `DATABASE_URL` instead. Use the database address reachable from the container. Set a strong `SESSION_SECRET`, a separate random `INSTALLATION_TOKEN` of at least 32 characters and the deployment's identity settings.
3. Run `docker compose up -d --build`. Compose binds to `127.0.0.1:8080` by default; `PUBLISH_PORT` changes the host port. Point the HTTPS proxy at that port, preserve the public Host, and overwrite forwarded headers. Set `TRUST_PROXY=1` for exactly one trusted TLS-terminating proxy; leave it disabled otherwise.
4. Open `/setup` at the public HTTPS origin. Unlock the installer, check the database, choose the organisation and scheduling timezone, confirm the exact database name, then verify and confirm the first administrator. Remove `INSTALLATION_TOKEN` and recreate the container after setup.

### Sign-in and notifications

- Set `AUTH_PROVIDER=ldap` for directory sign-in and use LDAPS for production. Set `AUTH_PROVIDER=saml` for organisation SSO. In SAML mode, register `/api/auth/saml/metadata` with the IdP and use the exact public `SAML_APP_URL`; Nlistly requires signed assertions and application-initiated sign-in. Directory identities are matched to employee namecodes, and application roles are assigned in Nlistly, not inferred from the IdP.
- Email is disabled by default. Live delivery uses Microsoft 365 SMTP with `SMTP.SendAsApp` and sender-mailbox permissions. Browser alerts require HTTPS and the `PUSH_*` settings in `.env.example`, including a persistent VAPID key pair. Enable notifications per browser under **User → Notifications**.

## Develop

Use Node.js 24.15+ and a dedicated development database. For local development, configure `.env` with your own development database and identity provider. The Vue/Vuetify client is in `client/`, the Express/Drizzle API in `server/`, and common contracts in `shared/`.

```sh
npm ci
npm run build --workspace shared
npm run dev
```

Vite serves `http://localhost:5173` and proxies `/api` to port 3000. Use an HTTPS origin when working on SAML.

```sh
npm run format
npm run lint
npm run typecheck
npm test
npm run build
```

The default tests do not require a configured database. PostgreSQL integration tests are opt-in and must point to an owned, disposable PostgreSQL 18 fixture.
