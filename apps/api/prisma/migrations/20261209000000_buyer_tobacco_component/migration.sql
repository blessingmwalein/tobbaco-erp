-- The tobacco component of a bale (Lamina, Fines, Short Stems, Long Stems, Mixed Stem by default): a classification set when the bale is
-- received or registered in the warehouse, next to its buyer grade and TIMB grade. The list of components is CONFIGURABLE per company; no
-- processing rule is attached to any of them. Blend lines may ask for a component as well as a grade.

-- CreateTable
CREATE TABLE "tobacco_components" (
    "id" UUID NOT NULL,
    "buyerOrganisationId" UUID NOT NULL,
    "code" VARCHAR(30) NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tobacco_components_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "tobacco_components_buyerOrganisationId_code_key" ON "tobacco_components"("buyerOrganisationId", "code");
ALTER TABLE "tobacco_components" ADD CONSTRAINT "tobacco_components_code_format" CHECK ("code" ~ '^[A-Z][A-Z0-9_]*$');

-- A bale and a blend line carry the component's code (null = not classified / any component).
ALTER TABLE "bales" ADD COLUMN "component" VARCHAR(30);
CREATE INDEX "bales_buyerOrganisationId_component_idx" ON "bales"("buyerOrganisationId", "component");
ALTER TABLE "blend_lines" ADD COLUMN "component" VARCHAR(30);

-- One blend line per grade AND component (case-insensitive on the grade; a line with no component is its own slot). Replaces the
-- grade-only unique index, so "L4OMA / Lamina" and "L4OMA / Fines" can both be on one blend.
DROP INDEX "blend_lines_blendId_grade_key";
CREATE UNIQUE INDEX "blend_lines_one_per_grade_component" ON "blend_lines"("blendId", lower("grade"), COALESCE("component", ''));
CREATE INDEX "blend_lines_blendId_idx" ON "blend_lines"("blendId");

-- The five default components for every company that already exists (new companies get them on first use). Safe to re-run.
INSERT INTO "tobacco_components" ("id", "buyerOrganisationId", "code", "name", "sortOrder", "updatedAt")
SELECT gen_random_uuid(), o."id", d."code", d."name", d."sortOrder", CURRENT_TIMESTAMP
FROM "buyer_organisations" o
CROSS JOIN (VALUES ('LAMINA', 'Lamina', 1), ('FINES', 'Fines', 2), ('SHORT_STEMS', 'Short Stems', 3), ('LONG_STEMS', 'Long Stems', 4), ('MIXED_STEM', 'Mixed Stem', 5)) AS d("code", "name", "sortOrder")
ON CONFLICT ("buyerOrganisationId", "code") DO NOTHING;
