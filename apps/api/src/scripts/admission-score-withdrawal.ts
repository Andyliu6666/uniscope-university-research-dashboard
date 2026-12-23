import { createHash } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { catalogueLevelFor } from '../admission-level.js';
import type { Database } from '../db/client.js';
import {
  admissionProfiles,
  admissionRequirements,
  importRuns,
  institutionIdentifiers,
  programs,
  sources,
  universities,
} from '../db/schema.js';
import { citationRefreshSchema } from './admissions-citation-format.js';
import { admissionFactProfileSchema, admissionFactSchema } from './admissions-facts-format.js';

const provider = 'official_score_withdrawal';
const review = citationRefreshSchema.shape;
const target = review.records.element.shape;

// A withdrawal removes one published score from display. It cannot supply a new grade.
export const scoreWithdrawalSchema = z
  .strictObject({
    datasetVersion: review.datasetVersion,
    reviewedOn: review.reviewedOn,
    institution: review.institution,
    originalDatasetVersion: target.originalDatasetVersion,
    scope: admissionFactProfileSchema
      .pick({
        academicYear: true,
        intakeTerm: true,
        deliveryMode: true,
        entryType: true,
        applicantType: true,
      })
      .required()
      .extend({ level: z.enum(['undergraduate', 'graduate', 'doctoral']) }),
    fact: admissionFactSchema,
    programs: z
      .array(
        z.strictObject({
          name: z.string().trim().min(1).max(160),
          url: admissionFactSchema.shape.source.shape.url,
          sha256: review.canonicalSource.shape.sha256,
        }),
      )
      .min(1)
      .max(200),
  })
  .superRefine((data, ctx) => {
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (
      data.datasetVersion === data.originalDatasetVersion ||
      data.reviewedOn <= data.fact.source.checkedOn ||
      data.reviewedOn > new Date().toISOString().slice(0, 10)
    )
      fail('Use a distinct version with a newer, non-future review date.');
    if (
      data.fact.category !== 'academic' ||
      data.fact.status === 'unknown' ||
      !/\d/u.test(data.fact.details)
    )
      fail('Expected a published academic score.');
    if (
      new Set(data.programs.map((p) => p.name)).size !== data.programs.length ||
      !data.programs.some((p) => p.url === data.fact.source.url)
    )
      fail('Review distinct programmes including the original source.');
    for (const item of data.programs) {
      const host = new URL(item.url).hostname;
      if (!data.institution.officialDomains.some((d) => host === d || host.endsWith(`.${d}`)))
        fail('Programme source outside reviewed domains.');
    }
  });

export const withdrawalNotice =
  'The university is reviewing this qualification. Contact admissions for the current requirements before applying.';

export async function withdrawAdmissionScore(db: Database, input: unknown, dryRun: boolean) {
  const data = scoreWithdrawalSchema.parse(input);
  const { fact, scope, datasetVersion, reviewedOn } = data;
  const artifactHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
  const perform = async (store: Pick<Database, 'select' | 'insert' | 'update'>, write: boolean) => {
    const rows = await store
      .select({ r: admissionRequirements, source: sources, universityId: universities.id })
      .from(admissionRequirements)
      .innerJoin(
        admissionProfiles,
        eq(admissionProfiles.id, admissionRequirements.admissionProfileId),
      )
      .innerJoin(universities, eq(universities.id, admissionProfiles.universityId))
      .innerJoin(institutionIdentifiers, eq(institutionIdentifiers.universityId, universities.id))
      .innerJoin(sources, eq(sources.id, admissionRequirements.sourceId))
      .where(
        and(
          eq(institutionIdentifiers.provider, 'ror'),
          eq(institutionIdentifiers.externalId, data.institution.ror),
          eq(universities.countryCode, data.institution.countryCode),
          isNull(admissionProfiles.programId),
          eq(admissionProfiles.academicYear, scope.academicYear),
          eq(admissionProfiles.intakeTerm, scope.intakeTerm),
          eq(admissionProfiles.deliveryMode, scope.deliveryMode),
          eq(admissionProfiles.entryType, scope.entryType),
          eq(admissionProfiles.applicantType, scope.applicantType),
          eq(admissionProfiles.level, scope.level),
          eq(admissionRequirements.requirementKey, fact.key),
        ),
      );
    const row = rows[0];
    if (rows.length !== 1 || !row) throw new Error('Expected one exact shared requirement.');
    const { r, source, universityId } = row;
    const flags = r.sourceFlags;
    if (
      flags.provider !== 'official_admissions' ||
      source.category !== 'official' ||
      source.universityId !== universityId ||
      source.url !== fact.source.url ||
      flags.sourceUrl !== fact.source.url ||
      flags.sourceTitle !== fact.source.title ||
      r.label !== fact.label ||
      r.category !== fact.category
    )
      throw new Error('Original score identity or source changed.');
    const runs = await store
      .select()
      .from(importRuns)
      .where(and(eq(importRuns.provider, provider), eq(importRuns.datasetVersion, datasetVersion)));
    const prior = runs[0];
    const ids = flags.sharedProgramIds;
    if (
      !Array.isArray(ids) ||
      new Set(ids).size !== ids.length ||
      !ids.every((id) => typeof id === 'string')
    )
      throw new Error('Invalid shared programme list.');
    const catalogue = await store
      .select({
        id: programs.id,
        name: programs.name,
        flags: programs.sourceFlags,
        url: sources.url,
      })
      .from(programs)
      .innerJoin(sources, eq(sources.id, programs.sourceId))
      .where(
        and(
          eq(programs.universityId, universityId),
          eq(sources.universityId, universityId),
          eq(sources.category, 'official'),
          eq(programs.level, catalogueLevelFor(scope.level)),
        ),
      );
    const checkedIds = data.programs.map((item) => {
      const candidates = catalogue.filter(
        (p) =>
          p.name === item.name &&
          ids.includes(p.id) &&
          p.url === item.url &&
          p.flags.sourceUrl === item.url &&
          p.flags.provider === 'official_admissions',
      );
      if (candidates.length !== 1 || !candidates[0])
        throw new Error('Unverified course or changed programme evidence.');
      return candidates[0].id;
    });
    const date = r.verifiedAt.toISOString().slice(0, 10);
    if (prior) {
      // Later reviewed imports can link additional courses to the corrected row.
      if (
        runs.length !== 1 ||
        prior.artifactHash !== artifactHash ||
        prior.status !== 'completed' ||
        prior.checkpoint.requirementId !== r.id ||
        flags.datasetVersion !== datasetVersion ||
        flags.withdrawalHash !== artifactHash ||
        flags.withdrawnFrom !== data.originalDatasetVersion ||
        !Array.isArray(prior.checkpoint.checkedIds) ||
        JSON.stringify(prior.checkpoint.checkedIds) !== JSON.stringify(checkedIds) ||
        r.status !== 'unknown' ||
        r.details !== withdrawalNotice ||
        date !== reviewedOn
      )
        throw new Error('Withdrawal ledger and current requirement differ.');
      return { mode: 'already-completed', updated: 0 };
    }
    if (
      ids.length !== checkedIds.length ||
      flags.datasetVersion !== data.originalDatasetVersion ||
      date !== fact.source.checkedOn ||
      r.details !== fact.details ||
      r.status !== fact.status
    )
      throw new Error('Original score, check date or programme coverage changed.');
    if (!write) return { mode: 'dry-run', updated: 1, databaseWrites: 0, programs: ids.length };
    const saved = await store
      .update(admissionRequirements)
      .set({
        status: 'unknown',
        details: withdrawalNotice,
        verifiedAt: new Date(`${reviewedOn}T00:00:00Z`),
        sourceFlags: {
          ...flags,
          datasetVersion,
          withdrawalHash: artifactHash,
          withdrawnFrom: data.originalDatasetVersion,
        },
      })
      .where(eq(admissionRequirements.id, r.id))
      .returning({ id: admissionRequirements.id });
    if (saved.length !== 1) throw new Error('Score withdrawal failed.');
    await store.insert(importRuns).values({
      provider,
      datasetVersion,
      artifactHash,
      status: 'completed',
      processedCount: 1,
      updatedCount: 1,
      finishedAt: new Date(),
      checkpoint: { requirementId: r.id, original: r, checkedIds, reviewedOn },
    });
    return { mode: 'completed', updated: 1, programs: ids.length };
  };
  if (dryRun) return perform(db, false);
  return db.transaction(
    async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('uniscope:admissions-import:v1'))`,
      );
      return perform(tx, true);
    },
    { isolationLevel: 'serializable' },
  );
}
