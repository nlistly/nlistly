import request from "supertest";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AdminData } from "@nlistly/shared";
import { createReviewFixture } from "../../__tests__/fixtures/capabilityReviewFixture.js";
import { createAdminStore } from "../settings/admin.js";
import { createCapabilityReviewStore } from "../capability/capabilityReviews.js";
import { createCapabilityDevelopmentStore } from "../capability/capabilityDevelopment.js";
import { createOrganisationStore } from "../organisation/organisation.js";
import type { db } from "../index.js";
import * as s from "../schema.js";

vi.mock("../index.js", () => ({ db: undefined }));
const explicitUrl = process.env.POSTGRES_TEST_DATABASE_URL;

describe.skipIf(!explicitUrl)("batched Admin and Capability metadata on owned PostgreSQL", () => {
  let f: Awaited<ReturnType<typeof createReviewFixture>>;
  let database: typeof db;
  let definitions: Array<Awaited<ReturnType<typeof f.target>>>;
  const queries: string[] = [];
  const questionIds: number[] = [];
  const reviewIds: number[] = [];
  const roleIds: number[] = [];
  let assessmentSeeded = false;
  let hiddenQuestion: number;
  let typeIds: number[];
  const insert = async (query: PromiseLike<unknown>) =>
    Number(((await query) as Array<{ id: number }>)[0].id);
  const selects = () => queries.filter((query) => /^select\b/i.test(query));

  beforeAll(async () => {
    f = await createReviewFixture(explicitUrl!, { peopleEditorScope: true });
    database = f.snapshotDatabase(f.pool, (query) => queries.push(query));
    definitions = [await f.target(), await f.target()];
    await f.pool.query("UPDATE competency_framework_versions SET state='retired' WHERE id=$1", [
      definitions[0]!.id,
    ]);
    await f.pool.query("UPDATE competencies SET name='Renamed current qualification' WHERE id=$1", [
      definitions[0]!.competencyId,
    ]);
    await f.pool.query("UPDATE disciplines SET name='Renamed current discipline' WHERE id=10");
    const band = await insert(
      database.insert(s.payBands).values({ name: "Synthetic band" }).returning()
    );
    for (const name of ["Zed role", "Alpha role"])
      roleIds.push(
        await insert(
          database
            .insert(s.roles)
            .values({
              name,
              title: name,
              payBandId: band,
              competencyId: definitions[0]!.competencyId,
            })
            .returning()
        )
      );
    await database
      .insert(s.interviewTypes)
      .values([
        { name: "technical", durationMinutes: 60 },
        { name: "soft-skills", durationMinutes: 45 },
      ])
      .onConflictDoNothing({ target: s.interviewTypes.name });
    await database
      .update(s.interviewTypes)
      .set({ durationMinutes: 45 })
      .where(eq(s.interviewTypes.name, "soft-skills"));
    typeIds = (await database.select().from(s.interviewTypes)).map((type) => type.id);
    expect(typeIds.length).toBeGreaterThanOrEqual(2);
    const hiddenUnit = await insert(
      database.insert(s.orgUnits).values({ name: "Hidden department" }).returning()
    );
    hiddenQuestion = await insert(
      database
        .insert(s.interviewQuestions)
        .values({
          question: "HIDDEN_QUESTION",
          expectedAnswer: "HIDDEN_ANSWER",
          interviewTypeId: typeIds[0]!,
          orgUnitId: hiddenUnit,
          employeeId: 4,
        })
        .returning()
    );
    await database
      .insert(s.interviewQuestionRoles)
      .values({ questionId: hiddenQuestion, roleId: roleIds[0]! })
      .returning();
    await database
      .insert(s.employees)
      .values({
        id: 9,
        namecode: "recruiter",
        firstName: "Synthetic",
        lastName: "Recruiter",
        securityRole: "recruiter",
        orgUnitId: 1,
      })
      .returning();
  }, 120000);
  afterAll(async () => f?.cleanup());

  async function read<T>(username: string, action: () => Promise<T>) {
    return createOrganisationStore(database).readSnapshot(username, async () => {
      queries.length = 0;
      return action();
    });
  }
  async function agent(username: string) {
    const client = request.agent(f.app(username, undefined, { database }));
    await client.post("/api/auth/login").send({ username, password: "fixture" }).expect(200);
    return client;
  }
  async function question(index: number) {
    const id = await insert(
      database
        .insert(s.interviewQuestions)
        .values({
          question: `Visible question ${index}`,
          expectedAnswer: `Expected answer ${index}`,
          orgUnitId: 1,
          employeeId: 4,
          interviewTypeId: typeIds[index % 2]!,
          active: index % 2 === 0,
          appliesToAllRoles: index % 2 === 0,
          weight: (index % 5) + 1,
          sortOrder: 25 - index,
        })
        .returning()
    );
    if (index % 2)
      await database
        .insert(s.interviewQuestionRoles)
        .values(roleIds.map((roleId) => ({ questionId: id, roleId })))
        .returning();
    questionIds.push(id);
  }
  async function review(index: number) {
    const definition = definitions[index % 2]!;
    reviewIds.push(
      await insert(
        database
          .insert(s.competencyReviews)
          .values({
            employeeId: 1,
            reviewerEmployeeId: 2,
            approverEmployeeId: 3,
            competencyId: definition.competencyId,
            frameworkVersionId: definition.id,
            state: "withdrawn",
            version: index + 1,
            createdByEmployeeId: 1,
            decisionReason: "PRIVATE_DECISION_SENTINEL",
          })
          .returning()
      )
    );
  }

  async function ensureReviews() {
    while (reviewIds.length < 25) await review(reviewIds.length);
    if (!assessmentSeeded) {
      await database
        .insert(s.competencyAssessments)
        .values({
          reviewId: reviewIds[0]!,
          phase: "self",
          authorEmployeeId: 1,
          createdByEmployeeId: 1,
          answers: [
            {
              criterionId: f.criterion.id,
              rank: null,
              narrative: "PRIVATE_ASSESSMENT_SENTINEL",
              links: [],
            },
          ],
        })
        .returning();
      assessmentSeeded = true;
    }
  }

  it("keeps Admin at thirteen SELECTs as global and role-specific questions grow", async () => {
    const store = createAdminStore(database);
    for (const size of [0, 1, 25]) {
      while (questionIds.length < size) await question(questionIds.length);
      const admin = (await read("admin", () => store.list())) as AdminData;
      expect(selects()).toHaveLength(13);
      expect(admin.questions).toHaveLength(questionIds.length + 1);
      const scoped = (await read("manager", () => store.list())) as AdminData;
      expect(selects()).toHaveLength(13);
      expect(scoped.questions.map((question) => question.id)).toEqual([...questionIds].reverse());
      expect(JSON.stringify(scoped)).not.toMatch(/HIDDEN_QUESTION|HIDDEN_ANSWER|Hidden department/);
      expect(scoped.questions.some((question) => question.id === hiddenQuestion)).toBe(false);
      for (const [index, id] of questionIds.entries()) {
        const question = scoped.questions.find((question) => question.id === id)!;
        const type = (
          await database
            .select()
            .from(s.interviewTypes)
            .where(eq(s.interviewTypes.id, typeIds[index % 2]!))
        )[0]!;
        expect(question).toMatchObject({
          interviewType: type.name,
          active: index % 2 === 0,
          weight: (index % 5) + 1,
          sortOrder: 25 - index,
          roleIds: index % 2 ? roleIds : [],
          roleNames: index % 2 ? ["Zed role", "Alpha role"] : [],
        });
      }
    }
  });

  it.each([
    ["subject", 403, 403],
    ["recruiter", 403, 403],
    ["manager", 403, 200],
    ["admin", 200, 200],
  ] as const)(
    "preserves %s Administration and Question Bank HTTP permissions",
    async (username, adminStatus, bankStatus) => {
      while (questionIds.length < 25) await question(questionIds.length);
      const client = await agent(username);
      await client.get("/api/admin").expect(adminStatus);
      const bank = await client.get("/api/admin/question-bank").expect(bankStatus);
      if (bankStatus === 200) {
        expect(bank.body.questions).toHaveLength(
          questionIds.length + (username === "admin" ? 1 : 0)
        );
        if (username === "manager") expect(bank.text).not.toContain("HIDDEN_");
      }
    }
  );

  it("keeps a review list at four SELECTs, preserving DESC order and pinned framework labels", async () => {
    const store = createCapabilityReviewStore(database);
    for (const size of [0, 1, 25]) {
      while (reviewIds.length < size) await review(reviewIds.length);
      const rows = await read("subject", () => store.listReviews("subject"));
      expect(selects()).toHaveLength(reviewIds.length ? 4 : 2);
      expect(rows.map((row) => row.id)).toEqual([...reviewIds].reverse());
      for (const [index, id] of reviewIds.entries()) {
        const row = rows.find((row) => row.id === id)!;
        const definition = definitions[index % 2]!;
        expect(row).toMatchObject({
          frameworkVersionId: definition.id,
          competencyName: definition.snapshot.competencyName,
          disciplineId: definition.snapshot.disciplineId,
          disciplineName: definition.snapshot.disciplineName,
          subject: { id: 1 },
          reviewer: { id: 2 },
          approver: { id: 3 },
          routingBlockers: [],
          nextActor: null,
        });
      }
      expect(JSON.stringify(rows)).not.toMatch(
        /PRIVATE_|Renamed current|decisionReason|answers|assessments/
      );
    }
    await ensureReviews();
  });

  it.each(["subject", "reviewer", "lead", "admin", "manager", "replacement", "recruiter"])(
    "keeps %s review summaries and private HTTP access participant-only",
    async (username) => {
      await ensureReviews();
      const client = await agent(username);
      const rows = await client.get("/api/capability/reviews").expect(200);
      const participant = ["subject", "reviewer", "lead"].includes(username);
      expect(rows.body.map((row: { id: number }) => row.id)).toEqual(
        participant ? [...reviewIds].reverse() : []
      );
      expect(rows.text).not.toMatch(/PRIVATE_|decisionReason|answers|assessments/);
      const detail = await client
        .get(`/api/capability/reviews/${reviewIds[0]}`)
        .expect(participant ? 200 : 404);
      if (username === "subject") expect(detail.text).toContain("PRIVATE_ASSESSMENT_SENTINEL");
      else expect(detail.text).not.toContain("PRIVATE_ASSESSMENT_SENTINEL");
    }
  );

  it("batches own-development summaries on the same snapshot without changing owner privacy", async () => {
    await ensureReviews();
    const result = await read("subject", () =>
      createCapabilityDevelopmentStore(database).me("subject")
    );
    expect(selects()).toHaveLength(10);
    expect(result.reviews.map((row) => row.id)).toEqual([...reviewIds].reverse());
    expect(result).toMatchObject({
      employeeId: 1,
      targets: [],
      activeAwards: [],
      primaryCompetencyId: null,
      actions: [],
    });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_|decisionReason|answers|assessments/);
    const other = await (
      await agent("reviewer")
    )
      .get("/api/capability/me?employeeId=1")
      .expect(200);
    expect(other.body).toMatchObject({ employeeId: 2, reviews: [] });
  });
});
