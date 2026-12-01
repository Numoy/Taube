BEGIN;

CREATE TABLE "target"."children" (
  "parent_id" integer
);

CREATE TABLE "target"."parents" (
  "id" integer NOT NULL
);

ALTER TABLE "target"."parents" ADD CONSTRAINT "parents_pkey" PRIMARY KEY (id);

ALTER TABLE "target"."children" ADD CONSTRAINT "children_fk" FOREIGN KEY ("parent_id") REFERENCES "target"."parents" ("id") ON UPDATE NO ACTION ON DELETE NO ACTION;

COMMIT;
