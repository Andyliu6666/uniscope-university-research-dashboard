import { readFile } from 'node:fs/promises';
import { ibDatasetSchema } from '@urd/shared';
import { describe, expect, it } from 'vitest';
import { scoreWithdrawalSchema } from './admission-score-withdrawal.js';
import { admissionFactsDatasetSchema } from './admissions-facts-format.js';

async function read(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`../../../../data/${path}`, import.meta.url), 'utf8'));
}
const withdrawal = scoreWithdrawalSchema.parse(
  await read('corrections/bath-mechanical-italy-20261223.json'),
);
const grouped = await read('sources/admissions-facts-bath-engineering-20261223.json');
const facts = admissionFactsDatasetSchema.parse(grouped);
const ib = ibDatasetSchema.parse(
  await read('sources/ib-requirements-bath-engineering-20261223.json'),
);
const mechanical = admissionFactsDatasetSchema.parse(
  await read('sources/admissions-facts-bath-mechanical-20261213.json'),
);
const programs = facts.programs ?? [];
const oldPrograms = mechanical.programs ?? [];
const added = programs.filter((p) => !oldPrograms.some((old) => old.name === p.name));

describe('Bath engineering entry for 2027', () => {
  it('limits the review to the original four courses and requires the correction before reuse', () => {
    expect(withdrawal.programs.map((p) => p.name).sort()).toEqual(
      oldPrograms.map((p) => p.name).sort(),
    );
    expect(mechanical.profiles.flatMap((p) => p.requirements)).toContainEqual(withdrawal.fact);
    expect(withdrawal.originalDatasetVersion).toBe(mechanical.datasetVersion);
    for (const p of added) {
      expect(p.priorSharedRequirements?.filter((r) => r.key === withdrawal.fact.key)).toEqual([
        { key: withdrawal.fact.key, datasetVersion: withdrawal.datasetVersion },
      ]);
    }
    expect(JSON.stringify(facts)).not.toContain('98%');
  });
  it('rejects undocumented replacements, other sites, duplicate courses and old checks', () => {
    const first = withdrawal.programs[0];
    for (const change of [
      { newScore: 99 },
      { programs: [...withdrawal.programs, first] },
      {
        programs: [
          ...withdrawal.programs,
          { ...first, name: 'Other', url: 'https://unrelated.invalid/' },
        ],
      },
      { reviewedOn: withdrawal.fact.source.checkedOn },
      { fact: { ...withdrawal.fact, category: 'application' } },
    ])
      expect(scoreWithdrawalSchema.safeParse({ ...withdrawal, ...change }).success).toBe(false);
  });
  it('normalizes groups once and retains the membership of every source and placement condition', () => {
    expect(programs).toHaveLength(20);
    expect(added).toHaveLength(16);
    expect(JSON.stringify(admissionFactsDatasetSchema.parse(facts))).toBe(JSON.stringify(facts));
    expect(new Set(facts.profiles.flatMap((p) => p.requirements.map((r) => r.details))).size).toBe(
      50,
    );
    for (const p of programs) {
      expect(p.sharedRequirementKeys).toContain('bath_27_eng_en_ap');
      expect(p.sharedRequirementKeys?.includes('bath_27_eng_malaysia')).toBe(
        p.key.startsWith('bath_t10'),
      );
      if (!added.includes(p)) continue;
      expect(p.priorSharedRequirements?.some((r) => r.key === 'bath_27_me_placement')).toBe(
        p.name.endsWith('placement'),
      );
      for (const key of [
        'bath_27_me_ap',
        'bath_27_me_alevel',
        'bath_27_me_context',
        'bath_27_me_sg_advanced',
      ])
        expect(p.priorSharedRequirements?.filter((r) => r.key === key)).toHaveLength(1);
    }
  });
  it('rejects missing, repeated, mixed-level and conflicting group references', () => {
    const [one, two] = programs;
    if (!one || !two) throw new Error('Missing course fixture');
    const rule = 'bath_27_eng_en_ap';
    for (const programKeys of [['missing'], [one.key, one.key], [one.key, two.key], [one.key]]) {
      const input = {
        ...facts,
        programs: programs.map((p) =>
          p === two && programKeys.includes(two.key) ? { ...p, level: 'graduate' } : p,
        ),
        linkGroups: [{ programKeys, sharedRequirementKeys: [rule] }],
      };
      const parsed = admissionFactsDatasetSchema.safeParse(input);
      expect(parsed.error?.issues.map((issue) => issue.message).join(' ')).toContain(
        programKeys.length === 1 && programKeys[0] === one.key
          ? 'Duplicate shared requirement reference'
          : 'Link groups require',
      );
    }
  });
  it('keeps each route, IB offer type, contextual exception and source together', () => {
    expect(ib.records).toHaveLength(32);
    for (const p of added) {
      const records = ib.records.filter((r) => r.program?.name === p.name);
      expect(records.map((r) => r.requirement.scoreKind).sort()).toEqual([
        'contextual_offer',
        'typical_offer',
      ]);
      for (const { program, requirement: q } of records) {
        const contextual = q.scoreKind === 'contextual_offer';
        expect(program?.courseCode).toBe(p.key.slice(5).toUpperCase());
        expect(q.source.url).toBe(p.source.url);
        expect(q).toMatchObject({
          academicYear: '2027',
          applicantType: contextual ? 'domestic' : 'all',
          totalMin: 36,
          totalMax: null,
          includesCorePoints: true,
          hlGrades: contextual ? [] : [7, 7, 6],
        });
        expect(q.conditions).toContain('SL Physics at 7');
        expect(q.conditions).toContain(contextual ? 'HL 6, 6, 5' : 'HL 7, 6, 6');
      }
    }
  });
});
