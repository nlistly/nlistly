ALTER TABLE "graduate_rotations" ALTER COLUMN "teamId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "graduate_rotations" ALTER COLUMN "orgUnitId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "graduate_rotations" ALTER COLUMN "leadId" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "graduate_rotations" ADD COLUMN "outsideDepartment" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "graduate_rotations" ADD CONSTRAINT "graduate_rotation_placement" CHECK (("graduate_rotations"."outsideDepartment" and "graduate_rotations"."teamId" is null and "graduate_rotations"."orgUnitId" is null and "graduate_rotations"."leadId" is not null)
        or (not "graduate_rotations"."outsideDepartment" and (num_nonnulls("graduate_rotations"."teamId", "graduate_rotations"."orgUnitId", "graduate_rotations"."leadId") = 3
          or ("graduate_rotations"."position" > 1 and "graduate_rotations"."startedAt" is null and num_nonnulls("graduate_rotations"."teamId", "graduate_rotations"."orgUnitId", "graduate_rotations"."leadId") = 0))));