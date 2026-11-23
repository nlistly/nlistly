import type { RequestHandler } from "express";
import request from "supertest";
import { createApp, type AppOptions } from "../../http/app.js";
import { createOrganisationStore } from "../../db/organisation/organisation.js";
import { createEmployeeStore } from "../../db/people/employees.js";
import { createAdminStore, createCapabilityBenchmarkStore } from "../../db/settings/admin.js";
import { createApplicantProfileStore } from "../../db/recruitment/applicantProfiles.js";
import { createCapabilityAppointmentStore } from "../../db/capability/capabilityAppointments.js";
import { createCapabilityFrameworkStore } from "../../db/capability/capabilityFrameworks.js";
import { createCapabilityCatalogueStore } from "../../db/capability/capabilityCatalogue.js";
import { createCapabilityReviewStore } from "../../db/capability/capabilityReviews.js";
import { createCapabilityDevelopmentStore } from "../../db/capability/capabilityDevelopment.js";
import { createCapabilityExceptionStore } from "../../db/capability/capabilityExceptions.js";
import { createCapabilityTeamStore } from "../../db/capability/capabilityTeams.js";
import { createCapabilityMobilityStore } from "../../db/capability/capabilityMobility.js";
import { createCapabilitySkillsStore } from "../../db/capability/capabilitySkills.js";
import { employees } from "../../db/schema.js";
import { createHistoricalCapabilityStore } from "../../db/transfer/historicalCapability.js";
import { createCapabilityPostgresFixture } from "./recruitmentPostgres.js";

export async function createReviewFixture(
  url: string,
  options: { peopleEditorScope?: boolean; prepareLeadDraft?: boolean } = {}
) {
  const fixture = await createCapabilityPostgresFixture(url);
  try {
    await fixture.database.insert(employees).values(
      [
        {
          id: 1,
          firstName: "Synthetic",
          lastName: "Subject",
          namecode: "subject",
          securityRole: "user",
        },
        {
          id: 2,
          firstName: "Synthetic",
          lastName: "Reviewer",
          namecode: "reviewer",
          securityRole: "user",
        },
        { id: 3, firstName: "Synthetic", lastName: "Lead", namecode: "lead", securityRole: "user" },
        {
          id: 4,
          firstName: "Synthetic",
          lastName: "Admin",
          namecode: "admin",
          securityRole: "admin",
        },
        {
          id: 5,
          firstName: "Synthetic",
          lastName: "Replacement",
          namecode: "replacement",
          securityRole: "user",
        },
        {
          id: 6,
          firstName: "Synthetic",
          lastName: "Manager",
          namecode: "manager",
          securityRole: "manager",
        },
        {
          id: 7,
          firstName: "Synthetic",
          lastName: "Disabled",
          namecode: "disabled",
          securityRole: "user",
          disabled: true,
        },
        { id: 8, firstName: "Synthetic", lastName: "Roleless", namecode: "roleless" },
      ].map((employee) => ({ ...employee, orgUnitId: 1 }))
    );
    if (options.peopleEditorScope)
      await fixture.pool.query(
        'INSERT INTO employee_org_scope_grants ("employeeId","orgUnitId","includeDescendants") VALUES (6,1,false)'
      );
    await fixture.pool.query('UPDATE employees SET "lineManagerId"=2 WHERE id=1');
    await fixture.pool.query(
      "INSERT INTO disciplines (id,name,\"leadEmployeeId\") VALUES (10,'Synthetic discipline',3),(20,'Other discipline',5)"
    );
    const frameworks = createCapabilityFrameworkStore(fixture.database);
    const appointments = createCapabilityAppointmentStore(fixture.database);
    const scale = await frameworks.createScale(
      {
        levels: [
          { rank: 1, label: "Supported" },
          { rank: 2, label: "Independent" },
        ],
      },
      "admin"
    );
    await frameworks.publishScale(scale.id, { version: scale.version }, "admin");
    const criterion = await frameworks.createCriterion(
      10,
      {
        code: "synthetic",
        name: "Synthetic criterion",
        description: "Synthetic definition",
        scaleVersionId: scale.id,
        anchors: [
          { rank: 1, text: "Supported example" },
          { rank: 2, text: "Independent example" },
        ],
      },
      "lead"
    );
    let nextCompetency = 100;
    async function target() {
      const id = ++nextCompetency;
      await fixture.pool.query(
        'INSERT INTO competencies (id,name,"disciplineId") VALUES ($1, $2, 10)',
        [id, `Synthetic qualification ${id}`]
      );
      const draft = await frameworks.createFramework(
        id,
        { scaleVersionId: scale.id, criteria: [{ criterionId: criterion.id, targetRank: 2 }] },
        "lead"
      );
      return frameworks.publishFramework(draft.id, { version: draft.version }, "lead");
    }
    function app(
      username: string,
      developmentStore?: ReturnType<typeof createCapabilityDevelopmentStore>,
      overrides: Pick<
        AppOptions,
        | "capabilityTeamStore"
        | "capabilityMobilityStore"
        | "capabilitySkillsStore"
        | "dataTransferStore"
        | "notifications"
      > & { database?: typeof fixture.database } = {}
    ) {
      const { database = fixture.database, ...stores } = overrides;
      const authenticate: RequestHandler = (req, _res, next) =>
        req.logIn({ uid: username, authorizedByGroupSearch: true }, (error) =>
          next(error ?? undefined)
        );
      return createApp({
        historicalCapabilityStore: createHistoricalCapabilityStore(database),
        organisationStore: createOrganisationStore(database),
        authenticate,
        employeeStore: createEmployeeStore(database),
        adminStore: createAdminStore(database),
        applicantProfileStore: createApplicantProfileStore(database),
        databaseCheck: async () => true,
        capabilityBenchmarkStore: createCapabilityBenchmarkStore(database),
        capabilityMobilityStore: createCapabilityMobilityStore(database),
        capabilitySkillsStore: createCapabilitySkillsStore(database),
        capabilityTeamStore: createCapabilityTeamStore(database),
        capabilityFrameworkStore: createCapabilityFrameworkStore(database),
        capabilityAppointmentStore: createCapabilityAppointmentStore(database),
        capabilityCatalogueStore: createCapabilityCatalogueStore(database),
        capabilityReviewStore: createCapabilityReviewStore(database),
        capabilityDevelopmentStore: developmentStore ?? createCapabilityDevelopmentStore(database),
        capabilityExceptionStore: createCapabilityExceptionStore(database),
        ...stores,
      });
    }
    async function agent(username: string) {
      const client = request.agent(app(username));
      await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
      return client;
    }
    const answers = (rank: number | null = 1, narrative = "Synthetic private evidence") => [
      { criterionId: criterion.id, rank, narrative, links: ["https://example.test/evidence"] },
    ];
    async function selfSubmitted(competencyId?: number) {
      const targetId = competencyId ?? (await target()).competencyId;
      const subject = await agent("subject");
      const review = (
        await subject.post("/api/capability/reviews").send({ competencyId: targetId }).expect(201)
      ).body;
      const path = `/api/capability/reviews/${review.id}`;
      const saved = (
        await subject
          .put(`${path}/self`)
          .send({ version: review.version, answers: answers() })
          .expect(200)
      ).body;
      return (
        await subject.post(`${path}/self/submit`).send({ version: saved.version }).expect(200)
      ).body;
    }
    async function reviewerSubmitted(rank = 1, competencyId?: number) {
      const review = await selfSubmitted(competencyId);
      const reviewer = await agent("reviewer");
      const path = `/api/capability/reviews/${review.id}`;
      const saved = (
        await reviewer
          .put(`${path}/reviewer`)
          .send({ version: review.version, answers: answers(rank) })
          .expect(200)
      ).body;
      const submitted = (
        await reviewer.post(`${path}/reviewer/submit`).send({ version: saved.version }).expect(200)
      ).body;
      if (!options.prepareLeadDraft) return submitted;
      const { rows: authors } = await fixture.pool.query<{ namecode: string }>(
        "SELECT namecode FROM employees WHERE id=$1",
        [submitted.approverEmployeeId]
      );
      const lead = await agent(authors[0]!.namecode);
      await lead
        .put(`${path}/approver`)
        .send({ version: submitted.version, answers: answers(rank) })
        .expect(200);
      return (await reviewer.get(path).expect(200)).body;
    }
    return {
      ...fixture,
      frameworks,
      appointments,
      criterion,
      scale,
      target,
      app,
      agent,
      answers,
      selfSubmitted,
      reviewerSubmitted,
    };
  } catch (error) {
    await fixture.cleanup();
    throw error;
  }
}
