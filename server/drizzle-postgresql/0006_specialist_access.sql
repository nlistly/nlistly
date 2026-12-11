ALTER TABLE "employees" ADD COLUMN "specialistAssignments" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
UPDATE "employees"
SET "specialistAssignments" = jsonb_build_array(jsonb_build_object(
  'role', "securityRole",
  'scope', CASE WHEN "securityRole" = 'graduate' THEN 'organisation' ELSE 'legacy' END,
  'departmentIds', '[]'::jsonb
)), "securityRole" = 'user'
WHERE "securityRole" IN ('graduate', 'recruiter', 'induction');
