# <img src="client/public/icons/nlistly-192.png" width="36" height="36" alt=""> Nlistly

Nlistly is an open-source, self-hosted workforce app for organisations that hire people, bring them into teams and help them grow into new roles.

Recruiters can screen candidates on the applicant board, check panel and room availability, and ask Nlistly to suggest a panel and interview time. The shared question bank matches questions to the role and interview type, so panellists know what to ask and how much each answer counts towards the score.

When a recruiter marks an offer as accepted, Nlistly creates an induction record with the new hire’s planned start date. Graduate hires also appear in graduate intake, where coordinators can plan rotations with host teams. As employees look towards their next role, they can see which qualification it requires, choose skills to practise and track their development actions. When they’re ready, they can assess themselves against the published criteria and earn the qualification through a formal review.

[Take the product tour](https://nlistly.com/) · [Browse the user guides](https://docs.nlistly.com/guides/) · [MIT licence](LICENSE)

## Who uses Nlistly?

- **Hiring teams** screen applicants and schedule interviews on a shared applicant board. Panel members draft their notes and scores privately, then publish their feedback so the hiring manager can compare candidates.
- **Induction and graduate coordinators** organise starters into cohorts, track induction checklists and follow graduates through rotations to permanent placement.
- **Team managers** can see who works where, follow reporting lines and check which people on their team hold the qualification their role requires.
- **Discipline leads** define what it takes to earn a qualification. Employees and reviewers use those same criteria during an assessment.
- **Employees** can record their skills, choose a career target and track development actions. They can also share interest in an internal role privately with their department’s mobility coordinators.

Teams with existing records can import requisitions from other systems via CSV and bring in historical competency assessments from workbooks.

## Deploy

Docker Compose builds the web app and API into one image. Run a single instance behind an HTTPS reverse proxy. From a fresh clone, copy [`.env.example`](.env.example) to `.env`.

### Database setup

Create an empty PostgreSQL 18 database with ICU support and a dedicated account that can create and own its objects. Set the database connection in `.env` using a host the container can reach.

<a id="sign-in-and-notifications"></a>

### Authentication

Set `AUTH_PROVIDER` to `ldap` for directory sign-in over LDAPS or `saml` for SAML 2.0 single sign-on. Set a strong `SESSION_SECRET` and a separate random `INSTALLATION_TOKEN` of at least 32 characters. For a single trusted TLS-terminating proxy, set `TRUST_PROXY=1`.

### First run

```sh
docker compose up -d --build
```

Point the proxy at `127.0.0.1:8080` (the default). Open `/setup` on your public HTTPS site and follow the installer to confirm the first administrator. Remove `INSTALLATION_TOKEN` from `.env`, then run `docker compose up -d --force-recreate`.

For database provisioning, sign-in, optional notifications, backups and upgrades, see the [installation guide](https://docs.nlistly.com/installation/).

## Develop

To build from source, use Node.js 24.15 or later in the 24.x line and npm 10 or later.

```sh
git clone https://github.com/nlistly/nlistly.git
cd nlistly
npm ci
npm run build
```

The build compiles the shared TypeScript package, the Express API and the Vue client. To run locally, configure `.env` for your development database and identity provider, then run `npm run dev` and open `http://localhost:5173`. [Developer guide](https://docs.nlistly.com/developers/).
