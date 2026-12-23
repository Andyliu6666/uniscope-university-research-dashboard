# Reviewed general admissions data

Use a new versioned JSON artifact for each reviewed batch. The importer accepts exact existing institution identifiers, official source URLs, applicant scope and concise requirements. Matching facts reuse their original rows, conflicting content requires review, and the whole batch commits in one transaction.

## Programme requirements

`programId: null` without `programKey` means a university-wide profile. To reference an existing catalogue entry, supply its UUID as `programId`. It must belong to the resolved institution and study level.

If a sourced programme is absent from the catalogue, declare it in the optional top-level `programs` array:

```json
{
  "key": "local_batch_course_key",
  "institutionKey": "institution_key",
  "name": "Exact official programme name",
  "level": "undergraduate",
  "field": "Published subject area",
  "source": {
    "url": "https://official.example.edu/course",
    "title": "Official programme page",
    "checkedOn": "2026-10-18"
  }
}
```

The corresponding profile uses `programId: null` and `programKey: "local_batch_course_key"`. The school and level must agree. Supported catalogue levels are `undergraduate` and `graduate`; other admission routes can still be recorded as university-wide profiles where appropriate. The full working example is `data/sources/admissions-facts-botswana-programs-20261018.json`.

Programme names are normalized for case, spacing and Unicode within one exact institution. One matching course with the same field is reused without changing its ownership or metadata. Ambiguous names or changed metadata stop the batch. New programmes receive official source attribution and a stable internal identity independent of the batch key or source URL. The catalogue identity uses `academicYear: "unspecified"`; the admission profile carries the actual published year and intake. Changing a course's name or mapping requires maintainer review.

Do not repeat university rules in every programme. Record only distinct programme conditions, preserving AND/OR subject requirements and qualification systems. BGCSE points must never populate an IB score field. Where one published requirement combines subject grades and a programme cut-off, keep that condition together. Alternative diploma/transfer routes belong in their own profiles, and a source saying "may be considered" must retain that conditional meaning.

## Shared programme requirements

A programme declaration can use optional `sharedRequirementKeys` to name facts in this same artifact's university-wide profiles. Each key must resolve exactly once in the same institution and exact study level; programme-specific facts, missing/ambiguous keys and duplicate references are rejected. A declaration must have its own programme profile, valid shared references, or both. This allows a catalogue award to reuse a shared qualification rule without duplicating its profile or text.

The importer resolves programme identities before inserting facts and saves `sharedProgramIds` on the fact's provenance metadata. The API resolves those IDs to current catalogue names within the same institution/level; the website displays those names beside the shared rule. Its parent profile still controls year, intake, delivery mode, entry route and applicant group. The association is explicit evidence applicability, not a rule automatically inherited by every programme. Missing, duplicate, cross-institution and wrong-level associations fail the data-quality gate. This metadata adds no new database table or migration.

Use optional `priorSharedRequirements` on a programme to link to an earlier official fact. Supply its original `datasetVersion` and fact `key` as an object for each association. The reference must match one university-wide fact for the same institution and level. The earlier fact's year, intake, delivery mode, applicant group and route control when the association applies. An artifact containing only these references can use an empty `profiles` array. See [the Lesotho catalogue artifact](../data/sources/admissions-facts-lesotho-catalogue-20261112.json).

The importer adds these associations to the prior fact's programme IDs in the same transaction as the new catalogue entries and ledger. It retains earlier associations, requirement text and citations. The preview reports `priorSharedLinksAdded`, and a complete repeat reports zero. Both reference fields are optional without defaults so completed artifact hashes still match.

### Assign a rule to a reviewed group

If several programmes share a set of references, list their exact keys in a top-level `linkGroups` array. A group may contain `sharedRequirementKeys`, `priorSharedRequirements` or both. Here is one group from the [Bath engineering dataset](../data/sources/admissions-facts-bath-engineering-20261223.json).

```json
{
  "programKeys": ["bath_t100", "bath_t101", "bath_t102", "bath_t103"],
  "sharedRequirementKeys": ["bath_27_eng_malaysia"]
}
```

This assigns the Malaysian diploma assessment only to the four named Aerospace courses. Explicitly check every programme page before including its key. A group must stay within one institution and level. The importer expands groups before checking for duplicate or missing references, applying each list’s 200-reference limit and calculating the import hash. A programme can appear in several groups if the references are distinct.

### When an official score is withdrawn

Leave the original artifact unchanged. If the university has placed a previously published numeric academic threshold under review, use the [reviewed withdrawal procedure](research/BATH_ENGINEERING_20261223.md#withdraw-a-score-safely). A normal fact import still rejects conflicting text. The separate citation workflow remains limited to source changes.

## Qualification scores

Use the IB artifact for structured Diploma totals. Score kinds include `competitive_reference` for published application benchmarks and `historical_reference` for score bands compiled from earlier admissions. Record a minimum only where the source establishes it as an eligibility threshold. A-level grade combinations and AP exam counts, grades and companion tests use reviewed admissions facts. Use the same catalogue name and profile scope so the IB importer can reuse the programme identity. See the [Hong Kong batch](research/HONG_KONG_QUALIFICATIONS_20261113.md).

The general admissions API accepts `programme` for a case-insensitive programme name search across all pages. The university detail page exposes this search above the general admissions results.

## Delivery modes

Profiles may supply `deliveryMode: "distance"`, `"campus"`, `"hybrid"` or `"unspecified"`. An omitted mode resolves to `unspecified` for database identity; parsing does not add a default field to completed JSON artifacts or change their hashes. Existing records remain unspecified, without assuming they are campus offers. The same programme/year/intake/level/applicant/entry route can have independent mode-specific profiles. Do not put delivery mode into `intakeTerm` or create a second catalogue award solely for distance study.

The admissions API accepts an exact optional `deliveryMode` filter and returns the mode on each profile. The website appends an explicit mode label to the scope selector when specified. Legacy IB and IPEDS imports continue to resolve only unspecified-mode profiles; the present structured IB artifact format does not support mode-specific imports. General admission conditions for distance routes can be recorded without inventing an IB minimum.

Apply checked-in migration `apps/api/drizzle/20261107020819_admission_delivery_mode/migration.sql` before starting the updated API. Docker does this through its existing startup migration command. After migration, `pnpm db:test` exercises both institution and programme scopes against PostgreSQL with all fixtures rolled back.

## Validate, preview, back up, import

From the repository root:

```sh
pnpm --filter @urd/api run import:admissions-facts ../../data/sources/admissions-facts-botswana-programs-20261018.json --validate-only
docker compose up --build -d api web
docker compose exec -T api pnpm --filter @urd/api run import:admissions-facts /app/data/sources/admissions-facts-botswana-programs-20261018.json --dry-run
```

Validation needs no database. A preview reads the configured database and reports proposed facts, skips and, for programme declarations, `programsCreated`/`programsReused`. It writes no programmes, sources, requirements or ledger rows. Review the preview and create a verified backup before the first import. Existing completed batches should not be imported as new versions merely to refresh a date.

```sh
docker compose exec -T api pnpm --filter @urd/api run import:admissions-facts /app/data/sources/admissions-facts-botswana-programs-20261018.json
pnpm data:check
pnpm data:status
```

Repeat previews should report zero new facts, programmes and links. A repeat real import of the same completed artifact is a no-op. Existing artifact parsing and checksums remain unchanged when the optional programme fields are absent. Removing local JSON does not delete database rows.

## Review dates and incomplete evidence

The Botswana programme batch was reviewed October 18 from the official PDF downloaded October 9. A fresh October 18 HTTPS retrieval failed. Each profile records that limitation, the historical 2026 cycle and the relevant guide pages. It establishes the preserved guide's requirements, not current availability or the absence of later revisions.

Preserve source retrieval dates separately from content review and deployment dates. Do not infer a current application opening, deadline, IB conversion or guaranteed offer from historical guidance. General requirements, catalogue coverage and reviewed IB coverage are separate measurements. Progress and remaining work are recorded in `ADMISSIONS_PROGRESS.md`.

## All admissions categories, without invented requirements

Academic qualifications (including A-level/AP), subject grades, exams, language, documents/essays, experience/awards, portfolios, interviews and application conditions use the existing fact categories. IB stays in its dedicated structured section. A fact must distinguish a compulsory requirement from conditional, considered or optional evidence. A page silent on competitions, AP or SAT does not establish `not_required`. Preserve alternative qualifications and AND/OR subject combinations rather than making every listed exam compulsory. Only explicitly published current prompts/counts may be presented as current essay instructions; old forms retain their historical year.

The October 18 Ghana/Pacific review is documented in `research/GHANA_PACIFIC_20261018.md`. It does not establish complete coverage of any institution or the global directory.

## Paginated admissions profiles

`GET /api/universities/:slug/admissions` accepts `page` (1–100000) and `pageSize` (1–50), in addition to exact year/level/applicant/entry/delivery-mode filters. Omitted pagination defaults to page 1 / 50 profiles for compatibility. Responses include `pagination: { page, pageSize, total, totalPages }` for the same filters; ordering ends with the unique profile ID to prevent tied rows shifting between pages. Empty result sets have one navigable page.

The website requests 20 profiles per page and provides previous/next controls. Counts include IB-only profiles even though their requirements are displayed by the dedicated IB browser; pages containing only IB profiles still expose navigation. An API/network error is not shown as a school with no requirements. Paging does not imply complete research coverage.
