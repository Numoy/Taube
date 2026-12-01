BEGIN;

ALTER TABLE "Design Target"."items" ALTER COLUMN "title" DROP DEFAULT;
ALTER TABLE "Design Target"."items" ALTER COLUMN "title" TYPE character varying(100) USING "title"::character varying(100);
ALTER TABLE "Design Target"."items" ALTER COLUMN "title" SET DEFAULT 'new';
ALTER TABLE "Design Target"."items" ALTER COLUMN "title" SET NOT NULL;

ALTER TABLE "Design Target"."items" DROP COLUMN "obsolete";

ALTER TABLE "Design Target"."items" ADD COLUMN "active" boolean DEFAULT true NOT NULL;

ALTER TABLE "Design Target"."items" ADD COLUMN "parent_id" integer;

CREATE INDEX "items_title" ON "Design Target"."items" USING "btree" ("title");

ALTER TABLE "Design Target"."items" ADD CONSTRAINT "items_parent" FOREIGN KEY ("parent_id") REFERENCES "Design Target"."parents" ("id") ON UPDATE NO ACTION ON DELETE CASCADE;

COMMIT;
