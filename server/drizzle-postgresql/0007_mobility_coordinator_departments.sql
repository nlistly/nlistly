CREATE TABLE "capability_mobility_coordinator_departments" (
	"employeeId" bigint NOT NULL,
	"orgUnitId" bigint NOT NULL,
	CONSTRAINT "mobility_coordinator_departments_pk" PRIMARY KEY("employeeId","orgUnitId")
);
--> statement-breakpoint
ALTER TABLE "capability_mobility_coordinator_departments" ADD CONSTRAINT "mobility_coordinator_departments_appointment_fk" FOREIGN KEY ("employeeId") REFERENCES "public"."capability_mobility_coordinators"("employeeId") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capability_mobility_coordinator_departments" ADD CONSTRAINT "mobility_coordinator_departments_unit_fk" FOREIGN KEY ("orgUnitId") REFERENCES "public"."org_units"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mobility_coordinator_departments_unit_idx" ON "capability_mobility_coordinator_departments" USING btree ("orgUnitId");
--> statement-breakpoint
INSERT INTO "capability_mobility_coordinator_departments" ("employeeId", "orgUnitId")
SELECT coordinator."employeeId", employee."orgUnitId"
FROM "capability_mobility_coordinators" AS coordinator
JOIN "employees" AS employee ON employee.id = coordinator."employeeId";
