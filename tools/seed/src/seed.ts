import { createHash, randomBytes } from 'node:crypto';
import { PRICE_MICROS } from '@cq/adapters';
import { reportBranding } from '@cq/audit';
import { corvanaAudit, corvanaReport } from '@cq/audit/sample';
import { LEGAL_VERSIONS } from '@cq/config/legal';
import { aliasScript, auditEstimateMicros, auditLinkPath, isBrandedPrompt } from '@cq/core';
import { newLinkToken } from '@cq/db/pipeline';
import { PRODUCT } from '@cq/ui/brand';
import type postgres from 'postgres';
import {
  PEOPLE,
  type BrandSpec,
  type BrandingSpec,
  type PersonKey,
  type ProjectSpec,
  type WorkspaceSpec,
} from './data';

type Tx = postgres.TransactionSql;

export interface SeedSummary {
  workspaces: number;
  projects: number;
  brands: number;
  aliases: number;
  facts: number;
  prompts: number;
  people: number;
  /** The published demo audits' links, as `/a/{token}`. */
  reports: string[];
}

export const emptySummary = (): SeedSummary => ({
  workspaces: 0,
  projects: 0,
  brands: 0,
  aliases: 0,
  facts: 0,
  prompts: 0,
  people: 0,
  reports: [],
});

/**
 * Acts as `userId` for the rest of the transaction, so the database functions run for them and
 * the audit log names them, as it would for a person using the app.
 */
async function actAs(tx: Tx, userId: string) {
  const claims = JSON.stringify({ sub: userId, role: 'authenticated' });
  await tx`select set_config('request.jwt.claims', ${claims}, true)`;
}

async function writeBrand(
  tx: Tx,
  workspaceId: string,
  projectId: string,
  brand: BrandSpec,
  role: 'client' | 'rival',
  source: ProjectSpec['source'],
  summary: SeedSummary,
) {
  const [row] = await tx<{ id: string }[]>`
    insert into public.brands (workspace_id, project_id, name, role, source)
    values (${workspaceId}, ${projectId}, ${brand.name}, ${role}, ${source})
    returning id`;
  const brandId = row!.id;
  const aliases = brand.aliases.map((alias) => ({
    workspace_id: workspaceId,
    brand_id: brandId,
    alias,
    script: aliasScript(alias),
    match_case: brand.matchCase ?? false,
  }));
  await tx`insert into public.brand_aliases ${tx(aliases, 'workspace_id', 'brand_id', 'alias', 'script', 'match_case')}`;
  for (const domain of brand.domains ?? []) {
    await tx`insert into public.rival_domains (workspace_id, brand_id, domain)
             values (${workspaceId}, ${brandId}, ${domain})`;
  }
  summary.brands += 1;
  summary.aliases += aliases.length;
}

async function writeProject(tx: Tx, workspaceId: string, project: ProjectSpec, summary: SeedSummary) {
  const [row] = await tx<{ id: string }[]>`
    insert into public.projects (workspace_id, brand_name, market, language)
    values (${workspaceId}, ${project.brandName}, ${project.market}, ${project.language})
    returning id`;
  const projectId = row!.id;
  for (const [index, domain] of project.domains.entries()) {
    await tx`insert into public.project_domains (workspace_id, project_id, domain, is_primary)
             values (${workspaceId}, ${projectId}, ${domain}, ${index === 0})`;
  }
  await writeBrand(tx, workspaceId, projectId, project.client, 'client', project.source, summary);
  for (const rival of project.rivals) {
    await writeBrand(tx, workspaceId, projectId, rival, 'rival', project.source, summary);
  }
  for (const fact of project.facts) {
    // The prototype read these facts off the client's site and the client confirmed them.
    await tx`insert into public.facts (workspace_id, project_id, field, value, source, confirmed_at)
             values (${workspaceId}, ${projectId}, ${fact.field}, ${fact.value}, 'website', now())`;
  }
  const clientAliases = project.client.aliases.map((alias) => ({
    alias,
    matchCase: project.client.matchCase ?? false,
  }));
  for (const prompt of project.prompts) {
    await tx`insert into public.prompts (workspace_id, project_id, text, intent, language, country, schedule, is_branded)
             values (${workspaceId}, ${projectId}, ${prompt.text}, ${prompt.intent}, ${prompt.language},
                     ${project.market}, ${prompt.schedule ?? 'weekly'}, ${isBrandedPrompt(prompt.text, clientAliases)})`;
  }
  summary.projects += 1;
  summary.facts += project.facts.length;
  summary.prompts += project.prompts.length;
}

/** The branding columns an agency fills in once (F1-13). */
export const brandingRow = (branding: BrandingSpec) => ({
  display_name: branding.displayName,
  accent: branding.accent,
  logo: null,
  footer: branding.footer,
  cta_label: branding.ctaLabel,
  cta_url: branding.ctaUrl,
});

/**
 * The requirements' Corvana audit (step 10 section 5) as the worker leaves a published one: its own
 * hidden project, the report and the branding frozen together, and a link that works for 90 days from
 * today, as if the agency had extended it. It was sold: Corvana is now a client. Nothing was asked of
 * an engine for it, so it has no answers of its own.
 */
async function writeCorvanaAudit(tx: Tx, workspaceId: string, spec: WorkspaceSpec): Promise<string> {
  const { brand, domain, category, market, language, questions, rivals, startedAt } = corvanaAudit;
  const branding = reportBranding({
    whiteLabel: true,
    workspaceName: spec.name,
    branding: spec.branding ? brandingRow(spec.branding) : null,
    product: { name: PRODUCT.name, url: 'http://localhost:3000/sign-up' },
  });
  const [client] = await tx<{ id: string }[]>`
    select id from public.projects
    where workspace_id = ${workspaceId} and brand_name = ${brand} and kind = 'tracking'`;
  const [hidden] = await tx<{ id: string }[]>`
    insert into public.projects (workspace_id, brand_name, market, language, status, kind)
    values (${workspaceId}, ${brand}, ${market}, ${language}, 'archived', 'audit')
    returning id`;
  const token = newLinkToken();
  const after = (minutes: number) => new Date(Date.parse(startedAt) + minutes * 60_000).toISOString();
  await tx`
    insert into public.audits (workspace_id, project_id, created_at, domain, brand_name, category, market, language,
                               rivals, question_count, settings_key, state, started_at, submitted_at, live_at,
                               closed_at, published_at, answers_requested, answers_returned, cost_micros, currency,
                               report, branding, link_token, link_hash, link_expires_at, link_views,
                               tracked_project_id)
    values (${workspaceId}, ${hidden!.id}, ${startedAt}, ${domain}, ${brand}, ${category}, ${market}, ${language},
            ${tx.array(rivals.map((rival) => rival.name))}::text[], ${questions.length}, ${sha256(`seed:${brand}`)},
            'published', ${startedAt}, ${after(1)}, ${after(6)}, ${after(7)}, ${after(8)}, 240, 236,
            ${auditEstimateMicros(questions.length, PRICE_MICROS.priority.chatgpt)}, 'USD',
            ${tx.json(JSON.parse(JSON.stringify(corvanaReport)) as postgres.JSONValue)},
            ${tx.json(JSON.parse(JSON.stringify(branding)) as postgres.JSONValue)},
            ${token}, ${sha256(token)}, now() + interval '90 days', 14, ${client?.id ?? null})`;
  return auditLinkPath(token);
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export async function writeWorkspace(
  tx: Tx,
  people: Readonly<Record<PersonKey, string>>,
  spec: WorkspaceSpec,
  summary: SeedSummary,
) {
  const ownerId = people[spec.owner];
  await actAs(tx, ownerId);
  const [workspace] = await tx<{ id: string }[]>`
    select id from public.create_workspace(${spec.type}, ${spec.name}, ${spec.billingCountry})`;
  const workspaceId = workspace!.id;
  // The seed puts its workspaces on paid plans directly, as the founders' /admin does: people choose
  // only the trial or the Free plan themselves until payment arrives (step 15).
  await tx`update public.workspaces set plan_id = ${spec.plan}, plan_started_at = now() where id = ${workspaceId}`;
  for (const member of spec.members) {
    await tx`insert into public.members (workspace_id, user_id, role, invited_by)
             values (${workspaceId}, ${people[member.person]}, ${member.role}, ${ownerId})`;
  }
  for (const invite of spec.pendingInvites) {
    // A pending invite whose link was never sent: only a hash of a random token is stored.
    const tokenHash = createHash('sha256').update(randomBytes(32)).digest('hex');
    await tx`insert into public.invites (workspace_id, email, role, token_hash)
             values (${workspaceId}, ${invite.email}, ${invite.role}, ${tokenHash})`;
  }
  for (const project of spec.projects) await writeProject(tx, workspaceId, project, summary);
  if (spec.branding)
    await tx`insert into public.workspace_branding ${tx({ workspace_id: workspaceId, ...brandingRow(spec.branding) })}`;
  if (spec.corvanaAudit) summary.reports.push(await writeCorvanaAudit(tx, workspaceId, spec));
  summary.workspaces += 1;
}

/**
 * Replaces the seeded workspaces in one transaction: the workspaces the seeded owners own are
 * deleted (with everything in them), then written again. The audit log keeps its old entries.
 */
export async function writeSeed(
  sql: postgres.Sql,
  people: Readonly<Record<PersonKey, string>>,
  workspaces: readonly WorkspaceSpec[],
): Promise<SeedSummary> {
  const summary: SeedSummary = { ...emptySummary(), people: Object.keys(PEOPLE).length };
  await sql.begin(async (tx) => {
    const owners = [...new Set(workspaces.map((spec) => people[spec.owner]))];
    await tx`
      delete from public.workspaces
      where id in (
        select workspace_id from public.members
        where role = 'owner' and user_id = any(${tx.array(owners)}::uuid[])
      )`;
    for (const spec of workspaces) await writeWorkspace(tx, people, spec, summary);
    // Seeded people skipped sign-up, so their consent to the current texts is recorded here; without
    // it the app would ask them on the consent page first (SP-33).
    for (const userId of Object.values(people)) {
      await tx`insert into public.consents (user_id, document, version)
               values (${userId}, 'terms', ${LEGAL_VERSIONS.terms}), (${userId}, 'privacy', ${LEGAL_VERSIONS.privacy})
               on conflict do nothing`;
    }
  });
  return summary;
}
