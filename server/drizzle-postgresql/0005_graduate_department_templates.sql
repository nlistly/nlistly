ALTER TABLE "graduate_templates" ADD COLUMN "orgUnitId" bigint;--> statement-breakpoint
ALTER TABLE "graduates" ADD COLUMN "programmeOrgUnitId" bigint;--> statement-breakpoint
-- Historical intake departments cannot be reconstructed reliably. Pin the
-- current hiring RAR or source employee department, not a rotation placement
-- or the current department of a subsequently linked recruitment employee.
UPDATE "graduates" AS g
SET "programmeOrgUnitId" = rar."orgUnitId"
FROM "rar_applicants" AS application
JOIN "rars" AS rar ON rar."id" = application."rarId"
WHERE application."id" = g."sourceApplicationId";
--> statement-breakpoint
UPDATE "graduates" AS g
SET "programmeOrgUnitId" = employee."orgUnitId"
FROM "employees" AS employee
WHERE employee."id" = g."sourceEmployeeId";
--> statement-breakpoint
ALTER TABLE "graduates" ALTER COLUMN "programmeOrgUnitId" SET NOT NULL;
--> statement-breakpoint
-- Copy only the latest active definition. Keep original IDs and definitions
-- for assigned programmes. No active source (including fresh installs) means no copies.
INSERT INTO "graduate_templates" ("orgUnitId", "name", "enabled", "steps")
SELECT department."id", latest."name", true, latest."steps"
FROM "org_units" AS department
CROSS JOIN (
  SELECT "name", "steps" FROM "graduate_templates"
  WHERE "enabled" ORDER BY "id" DESC LIMIT 1
) AS latest
ORDER BY department."id";
--> statement-breakpoint
UPDATE "graduate_templates" SET "enabled" = false
WHERE "orgUnitId" IS NULL AND "enabled";
--> statement-breakpoint
ALTER TABLE "graduate_templates" ADD CONSTRAINT "graduate_templates_orgUnitId_org_units_id_fk" FOREIGN KEY ("orgUnitId") REFERENCES "public"."org_units"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "graduates" ADD CONSTRAINT "graduates_programmeOrgUnitId_org_units_id_fk" FOREIGN KEY ("programmeOrgUnitId") REFERENCES "public"."org_units"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "graduate_active_template_department" ON "graduate_templates" USING btree ("orgUnitId") WHERE "graduate_templates"."enabled";--> statement-breakpoint
ALTER TABLE "graduate_templates" ADD CONSTRAINT "graduate_template_enabled_department" CHECK (not "graduate_templates"."enabled" or "graduate_templates"."orgUnitId" is not null);
