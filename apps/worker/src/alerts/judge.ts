import {
  judgeCheck,
  outcomeOf,
  readFinding,
  settle,
  settleNote,
  type CheckToJudge,
  type Finding,
  type KnownAlert,
  type Verdict,
} from '@cq/alerts';
import { ENGINE_NAMES, plural } from '@cq/audit';
import type { NoiseParams } from '@cq/core';
import {
  alertCells,
  alertCheckInput,
  alertCheckKey,
  alertChecksDue,
  answersNaming,
  enginesUnheard,
  passOverAlertCheck,
  raiseAlert,
  resolveAlertsExcept,
  storeAlertCheck,
  type AlertCheckId,
  type AlertCheckInput,
  type Db,
  type StoredAlert,
} from '@cq/db/pipeline';
import type { AlertDeps } from './deps';

/*
 * The rules run over each check once it is whole (step 14 sections 4.1 and 4.2; F7-01 to F7-04): the
 * database says which are, `@cq/alerts` judges them, and what it finds is stored with the messages about
 * it. An engine that gives too few answers is ours to look into, and nobody else hears of it (F7-09).
 */

const CHECKS_PER_LOOK = 100;
/** A check that fails is left alone for this long, so it neither blocks the others nor floods Sentry. */
const REST_MS = 15 * 60_000;

/** The checks a worker rests from, with when each may be tried again. */
export type Resting = Map<string, number>;

/** Judges what is due, one check after another. */
export async function judgeChecks(deps: AlertDeps, resting: Resting, errors: unknown[]): Promise<number> {
  const now = deps.now();
  for (const [key, until] of resting) if (until <= now.getTime()) resting.delete(key);
  let judged = 0;
  for (const id of await alertChecksDue(deps.db, now, { limit: CHECKS_PER_LOOK, skip: [...resting.keys()] }))
    try {
      if (await judgeOne(deps, id)) judged += 1;
    } catch (error) {
      deps.log.warn(
        `alerts: the ${id.cadence} check of ${id.check} could not be judged (project ${id.projectId})`,
      );
      resting.set(alertCheckKey(id), deps.now().getTime() + REST_MS);
      errors.push(error);
    }
  if (judged > 0) await reportThinEngines(deps);
  return judged;
}

async function judgeOne(deps: AlertDeps, id: AlertCheckId): Promise<boolean> {
  const { db } = deps;
  const judged = await judgeStored(db, id);
  if (!judged) {
    await passOverAlertCheck(db, id, { live: false, muted: false, series: [], found: [] }, deps.now());
    return false;
  }
  const { input, verdict } = judged;
  const { rules } = input.watched;
  const result = await storeAlertCheck(
    db,
    id,
    { seen: input.watched, on: input.on, slack: deps.slack.open !== null },
    {
      settle(stored, state) {
        const known = stored.map((alert) => ({ alert, read: readAlert(alert) }));
        const settlement = settle({
          verdict,
          known: known.flatMap(({ read }) => read ?? []),
          rules,
          muted: state.muted,
        });
        // One whose numbers cannot be read any more has nothing to be compared with.
        const unread = known
          .filter(({ alert, read }) => alert.open && read === null)
          .map(({ alert }) => ({ key: alert.key, reason: 'not_comparable' as const }));
        return {
          decision: { ...settlement, closed: [...unread, ...settlement.closed] },
          outcome: outcomeOf(verdict, settlement, state),
        };
      },
      note(found, last) {
        const { finding, told } = settleNote(
          found as Finding<'engine_changed'>,
          (last && readAlert(last)) ?? undefined,
        );
        return { facts: finding.facts, told };
      },
    },
    deps.now(),
  );
  // Something it was judged by has changed since: it is due again at the next look.
  return result === 'stored';
}

/**
 * A check as it is stored, and what the rules say of it; null when its project has no client brand to
 * judge. The replay gives the noise its own weeks show, in place of the stored one.
 */
export async function judgeStored(
  db: Db,
  id: AlertCheckId,
  noise?: NoiseParams,
): Promise<{ readonly input: AlertCheckInput; readonly verdict: Verdict } | null> {
  const stored = await alertCheckInput(db, id);
  if (!stored?.watched.client) return null;
  const input = noise ? { ...stored, noise } : stored;
  return { input, verdict: await judged(db, id, checkToJudge(id, input, stored.watched.client)) };
}

/** Reads what only some findings need, once there is one. */
async function judged(db: Db, id: AlertCheckId, check: CheckToJudge): Promise<Verdict> {
  let verdict = judgeCheck(check);
  if (verdict.findings.some((finding) => finding.rule === 'sov_drop')) {
    const { cells, before } = await alertCells(db, id);
    verdict = judgeCheck({ ...check, cells, cells_before: before });
  }
  const names = verdict.findings.flatMap((finding) =>
    finding.rule === 'new_rival' ? [finding.facts.name] : [],
  );
  if (names.length === 0) return verdict;
  const links = await answersNaming(db, id, names);
  return {
    ...verdict,
    findings: verdict.findings.map((finding) =>
      finding.rule === 'new_rival'
        ? { ...finding, facts: { ...finding.facts, link_id: links.get(finding.facts.name) ?? null } }
        : finding,
    ),
  };
}

const checkToJudge = (
  id: AlertCheckId,
  input: AlertCheckInput,
  client: { readonly id: string; readonly name: string },
): CheckToJudge => ({
  ...input.watched,
  client,
  cadence: id.cadence,
  check: id.check,
  on: input.on,
  both: input.both,
  noise: input.noise,
  readings: input.readings,
  cells: [],
  cells_before: [],
  week_rows: input.weekRows,
  partial: input.partial,
  partial_weeks: input.partialWeeks,
  claims: input.claims,
});

/** A stored alert as the rules know one; null when it cannot be read. */
function readAlert({ rule, key, facts, open, told, quiet_checks }: StoredAlert): KnownAlert | null {
  const finding = readFinding(rule, key, facts);
  if (!finding) return null;
  const before = told && readFinding(rule, key, told.facts);
  return { finding, open, told: told && before && { on: told.on, finding: before }, quiet_checks };
}

/**
 * Tells us of the engines that gave too few valid answers, once each and for as long as it lasts (F7-09).
 * The message goes to Sentry, so it counts projects and names none.
 */
async function reportThinEngines({ db, notify, now, log }: AlertDeps): Promise<void> {
  const at = now();
  const thin = await enginesUnheard(db, at);
  for (const { engine, projects } of thin) {
    const alert = {
      kind: 'low_coverage' as const,
      subject: engine,
      message: `${ENGINE_NAMES[engine]} gave too few valid answers in the last check of ${plural(projects.length, 'project')}: their share-of-voice alerts are held`,
      details: { projects },
    };
    const { id, isNew } = await raiseAlert(db, alert, at);
    if (!isNew) continue;
    log.warn(`alerts: ${alert.message}`);
    notify({ ...alert, id });
  }
  await resolveAlertsExcept(
    db,
    'low_coverage',
    thin.map(({ engine }) => engine),
    at,
  );
}
