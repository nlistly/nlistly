import { eq } from "drizzle-orm";
import { createRecruitmentPostgresFixture } from "./recruitmentPostgres.js";
import * as s from "../../db/schema.js";

export async function interviewChatFixture(url: string) {
  const fixture = await createRecruitmentPostgresFixture(url!);
  try {
    const db = fixture.database;
    const insert = async (query: PromiseLike<unknown>) =>
      Number(((await query) as Array<{ id: number }>)[0].id);
    const staff: Record<string, number> = {};
    for (const role of ["user", "recruiter", "manager", "admin"] as const) {
      for (const prefix of ["panel", "other"])
        staff[`${prefix}-${role}`] = await insert(
          db
            .insert(s.employees)
            .values({
              namecode: `${prefix}-${role}`,
              firstName: prefix === "panel" ? "Alex" : "Sam",
              lastName: role,
              securityRole: role,
              disabled: false,
              orgUnitId: 1,
            })
            .returning()
        );
    }
    const band = await insert(db.insert(s.payBands).values({ name: "Chat band" }).returning());
    const discipline = await insert(
      db.insert(s.disciplines).values({ name: "Chat engineering" }).returning()
    );
    const competency = await insert(
      db
        .insert(s.competencies)
        .values({ name: "Chat competency", disciplineId: discipline })
        .returning()
    );
    const role = await insert(
      db
        .insert(s.roles)
        .values({
          name: "Chat engineer",
          title: "Engineer",
          payBandId: band,
          competencyId: competency,
        })
        .returning()
    );
    const location = await insert(
      db.insert(s.locations).values({ name: "Chat office" }).returning()
    );
    const room = await insert(
      db.insert(s.locationRooms).values({ name: "Chat room", locationId: location }).returning()
    );
    const status = await insert(
      db
        .insert(s.rarStatuses)
        .values({ name: "Chat open", stage: "start", sortOrder: 0 })
        .returning()
    );
    const workflow = (
      await db.select().from(s.workflowStates).where(eq(s.workflowStates.name, "New"))
    )[0]!.id;
    const type = (
      await db.select().from(s.interviewTypes).where(eq(s.interviewTypes.name, "technical"))
    )[0]!.id;
    const rar = await insert(
      db
        .insert(s.rars)
        .values({
          orgUnitId: 1,
          roleId: role,
          locationId: location,
          statusId: status,
          quantity: 2,
          req: "chat-req",
          link: "https://example.test/chat-req",
          createdByEmployeeId: staff["other-admin"]!,
        })
        .returning()
    );
    const bookings: Array<{ interview: number; profile: number; application: number }> = [];
    for (const other of [false, true]) {
      const profile = await insert(
        db
          .insert(s.applicantProfiles)
          .values({ firstName: other ? "Jordan" : "Taylor", lastName: "Applicant" })
          .returning()
      );
      const application = await insert(
        db
          .insert(s.rarApplicants)
          .values({ rarId: rar, applicantProfileId: profile, workflowStateId: workflow })
          .returning()
      );
      const interview = await insert(
        db
          .insert(s.interviews)
          .values({
            rarApplicantId: application,
            interviewTypeId: type,
            roomId: room,
            scheduledAt: new Date("2026-11-15T00:00:00Z"),
            durationMinutes: 60,
          })
          .returning()
      );
      for (const role of ["user", "recruiter", "manager", "admin"])
        await db
          .insert(s.interviewPanelMembers)
          .values({
            interviewId: interview,
            employeeId: staff[`${other ? "other" : "panel"}-${role}`]!,
          })
          .returning();
      bookings.push({ interview, profile, application });
    }
    return { ...fixture, staff, first: bookings[0]!, second: bookings[1]! };
  } catch (error) {
    await fixture.cleanup();
    throw error;
  }
}
