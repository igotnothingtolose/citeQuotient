import { lostPrompts } from '@cq/core';
import {
  closeSourceRequest,
  failSourceRequest,
  fixToBrief,
  storeBrief,
  type ClaimedSourceRequest,
  type FixToBrief,
  type MeteredCall,
} from '@cq/db/pipeline';
import {
  briefRequest,
  gapKind,
  plainBrief,
  readBrief,
  readFixBrief,
  readNamed,
  sellsSoftware,
  type BriefContext,
} from '@cq/source-gaps';
import { askModel } from '../extract/ask';
import { metered } from '../extract/project';
import type { SourceDeps } from './deps';
import type { SourceProject } from './project';
import { cellsNow, rivalsByWins } from './site';

/**
 * A fix's brief (step 12 section 4.6; F5-10, F5-14): Claude Sonnet words it from the project's own
 * data, asked twice at most; a brief that does not keep to what it was given is not used, and our plain
 * wording takes its place.
 */

const ANSWER_WITHIN_MS = 120_000;

export async function writeBrief(
  deps: SourceDeps,
  request: ClaimedSourceRequest,
  project: SourceProject,
  calls: MeteredCall[],
): Promise<void> {
  const { db, models, log } = deps;
  const fix = request.fixId === null ? null : await fixToBrief(db, request.fixId);
  if (!fix) {
    await closeSourceRequest(db, request.id, deps.now());
    return;
  }
  const context = await contextOf(deps, fix, project);
  const model = models.byProvider.anthropic;
  const asked = await askModel({
    call: model ? (ask) => model.reason(ask) : null,
    request: briefRequest(context),
    read: (json) => readBrief(json, context, model?.model ?? ''),
    onFailure: (reason) => log.warn(`sources: the model failed on a brief (${reason})`),
    withinMs: ANSWER_WITHIN_MS,
  });
  calls.push(...metered(asked.calls, `source:${request.id}:${request.attempts}`));
  const written = asked.value ? { ...asked.value, model: asked.model } : null;
  // A brief the model wrote before is worth more than our plain wording.
  if (!written && readFixBrief(fix.brief)?.source === 'model') {
    const failure = 'A new brief could not be written, so this one stays. Try again in a few minutes.';
    await failSourceRequest(db, request.id, failure, calls, deps.now());
    return;
  }
  await storeBrief(db, { id: request.id, fixId: fix.id }, written ?? plainBrief(context), calls, deps.now());
}

/** Everything a brief is written from; the model sees nothing else. */
async function contextOf(deps: SourceDeps, fix: FixToBrief, project: SourceProject): Promise<BriefContext> {
  const { client, facts } = project;
  const now = deps.now();
  const cells = await cellsNow(deps.db, project.projectId, now);
  const lost = lostPrompts(cells, client.id);
  const { page } = fix;
  return {
    type: fix.type,
    title: fix.title,
    finding: fix.finding,
    url: fix.url,
    page: page && {
      title: page.title,
      kind: gapKind({ ...page, page_kind: page.kind }),
      named: readNamed(page.named).map((brand) => brand.name),
      snippet: page.snippet,
      payment: page.payment,
      answers: page.answers,
    },
    client: {
      name: client.name,
      short: client.short,
      domain: fix.client.domain,
      software: sellsSoftware(fix.questions),
      market: fix.client.market,
    },
    agency: fix.agency,
    facts,
    rivals: rivalsByWins(cells, project).map((rival) => rival.name),
    questions: fix.targets.map(({ prompt_id, text }) => ({ text, lost: lost.has(prompt_id) })),
    notes: fix.notes,
    now,
  };
}
