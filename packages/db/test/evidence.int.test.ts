import { randomBytes, randomUUID } from 'node:crypto';
import type { Engine, ExtractionStatus, StoredBrand, StoredCitation } from '@cq/core';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  fillReport,
  fillWorkspace,
  inRolledBackTransaction,
  sha256Hex,
  type Tx,
} from './support';

// Step 09's reads (sections 4.1, 4.4 and 4.5; F3-10, SP-05, SP-33): the answers behind a number
// with each row's permalink, flags and run filter, and one answer as the evidence card shows it.
// Both run with the member's own rights, so another workspace sees nothing. A client link opens the
// answers its report cites without a session, and nothing else. Every test runs in a transaction that
// is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;

async function customer(tx: Tx, name: string, workspace: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', workspace);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, ws, rows };
}

type Customer = Awaited<ReturnType<typeof customer>>;

const jsonb = (tx: Tx, value: unknown) => tx.json(value as postgres.JSONValue);

const brand = (position: number, brandId: string, name: string, role: 'client' | 'rival'): StoredBrand => ({
  position,
  brand_id: brandId,
  name,
  role,
  first_offset: position * 10,
  mention_count: 1,
  spans: [{ alias: name, start: position * 10, end: position * 10 + name.length }],
  sentiment: 'neutral',
  phrases: [],
  found_by: 'both',
});

const citation = (
  position: number,
  url: string,
  cls: StoredCitation['class'],
  brandId: string | null = null,
): StoredCitation => {
  const host = new URL(url).hostname;
  return {
    position,
    kind: 'website',
    title: null,
    url,
    source_url: null,
    host,
    site: host,
    class: cls,
    brand_id: brandId,
    subtype: null,
    by: cls === 'own' ? 'own_domain' : cls === 'rival' ? 'rival_domain' : 'default',
    review_brand_ids: null,
  };
};

interface Run {
  readonly engine: Engine;
  readonly run: number;
  readonly status?: ExtractionStatus;
  readonly brands: StoredBrand[];
  readonly citations: StoredCitation[];
  readonly flags: { cited_not_named?: boolean; named_not_cited?: boolean; no_sources?: boolean };
}

/** One closed check of the customer's prompt with the runs given, collected and extracted. */
async function check(tx: Tx, c: Customer, runs: readonly Run[], at = '2031-01-14T06:00:00Z') {
  const [row] = await tx<{ id: string }[]>`
    insert into public.checks (workspace_id, project_id, prompt_version_id, scheduled_for, runs_expected)
    values (${c.ws.id}, ${c.rows.projectId}, ${c.rows.promptId}, ${at}, ${runs.length})
    returning id`;
  const links = new Map<string, string>();
  for (const run of runs) {
    const cacheKey = sha256Hex(randomUUID());
    const [task] = await tx<{ id: string }[]>`
      insert into public.tasks (unique_key, provider_task_id, engine, queue, run_index, cache_key, prompt_text,
                                location_code, language_code, device, state, posted_at, fetched_at, status_code)
      values (${`${cacheKey}.r${run.run}.a1`}, ${randomUUID()}, ${run.engine}, 'standard', ${run.run}, ${cacheKey},
              'best crm for small business in india', 2356, 'en', 'desktop', 'collected', now(), now(), 20000)
      returning id`;
    const [answer] = await tx<{ id: string }[]>`
      insert into public.answers (task_id, provider, engine, model_label, location_code, language_code, device,
                                  captured_at, prompt_text, cache_key, run_index, status, markdown, fanout_queries,
                                  raw_object_key, raw_bytes, cost_micros)
      values (${task!.id}, 'dataforseo', ${run.engine}, 'gpt-6', 2356, 'en', 'desktop', '2031-01-14T06:12:00Z',
              'best crm for small business in india', ${cacheKey}, ${run.run}, 'ok',
              ${`Run ${run.run}: PipeLoop and Corvana.`}, ${tx.array(['best crm india 2031'])},
              ${`raw/dataforseo/${run.engine}/2031/01/${randomUUID()}.json`}, 100, 1200)
      returning id`;
    const [link] = await tx<{ id: string }[]>`
      insert into public.answer_links (workspace_id, project_id, prompt_version_id, check_id, engine, run_index,
                                       cache_key, task_id, answer_id, answered_at)
      values (${c.ws.id}, ${c.rows.projectId}, ${c.rows.promptId}, ${row!.id}, ${run.engine}, ${run.run},
              ${cacheKey}, ${task!.id}, ${answer!.id}, now())
      returning id`;
    await tx`
      insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status, brands,
                                      citations, no_sources, cited_not_named, named_not_cited, llm, facts_hash,
                                      cost_micros)
      values (${c.ws.id}, ${c.rows.projectId}, ${answer!.id}, '05.1', ${run.status ?? 'complete'},
              ${jsonb(tx, run.brands)}, ${jsonb(tx, run.citations)}, ${run.flags.no_sources ?? false},
              ${run.flags.cited_not_named ?? false}, ${run.flags.named_not_cited ?? false}, '{}', 'none', 140)`;
    links.set(`${run.engine}:${run.run}`, link!.id);
  }
  return { checkId: row!.id, links };
}

/** ChatGPT's three runs, one per flag, and a Gemini run still waiting for its LLM batch. */
function runs(c: Customer): Run[] {
  const client = brand(2, c.rows.clientBrandId, 'Corvana', 'client');
  const rival = brand(1, c.rows.rivalBrandId, 'PipeLoop', 'rival');
  return [
    {
      engine: 'chatgpt',
      run: 1,
      brands: [rival],
      citations: [
        citation(1, 'https://corvana.com/features/whatsapp', 'own', c.rows.clientBrandId),
        citation(2, 'https://pipeloop.com/pricing', 'rival', c.rows.rivalBrandId),
      ],
      flags: { cited_not_named: true },
    },
    {
      engine: 'chatgpt',
      run: 2,
      brands: [rival, client],
      citations: [citation(1, 'https://bestcrmguide.in/top-crm-india', 'third_party')],
      flags: { named_not_cited: true },
    },
    { engine: 'chatgpt', run: 3, brands: [client], citations: [], flags: { no_sources: true } },
    {
      engine: 'gemini',
      run: 1,
      status: 'pending_llm',
      brands: [rival],
      citations: [citation(1, 'https://corvana.com/', 'own', c.rows.clientBrandId)],
      flags: { cited_not_named: true },
    },
  ];
}

interface Behind {
  link_id: string;
  engine: Engine;
  run_index: number;
  citations: StoredCitation[] | null;
  no_sources: boolean | null;
  cited_not_named: boolean | null;
  named_not_cited: boolean | null;
  total: string;
}

const behind = (
  as: Tx,
  projectId: string,
  checkIds: readonly string[],
  { run = null as number | null, flag = null as string | null, links = null as string[] | null } = {},
) =>
  as<Behind[]>`
    select link_id, engine, run_index, citations, no_sources, cited_not_named, named_not_cited, total::text
    from public.answers_behind(${projectId}, ${as.array([...checkIds])}::uuid[], null, null, null, 25, 0,
                               ${run}::smallint, ${flag}, ${links ? as.array(links) : null}::uuid[])`;

describe('the answers behind a number, with permalinks and flags (section 4.5)', () => {
  it('gives each answer its link id, filters by run and by flag, and leaves out answers waiting for the LLM', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { checkId, links } = await check(tx, alice, runs(alice));

      const all = await asUser(tx, alice.user, (as) => behind(as, alice.rows.projectId, [checkId]));
      expect(all).toHaveLength(4);
      for (const row of all) expect(row.link_id).toBe(links.get(`${row.engine}:${row.run_index}`));
      const first = all.find((row) => row.engine === 'chatgpt' && row.run_index === 1);
      expect(first?.citations?.map((each) => each.site)).toEqual(['corvana.com', 'pipeloop.com']);
      expect(first).toMatchObject({ cited_not_named: true, named_not_cited: false, no_sources: false });

      const second = await asUser(tx, alice.user, (as) =>
        behind(as, alice.rows.projectId, [checkId], { run: 2 }),
      );
      expect(second.map((row) => [row.engine, row.run_index])).toEqual([['chatgpt', 2]]);

      const flagged = async (flag: string) =>
        (await asUser(tx, alice.user, (as) => behind(as, alice.rows.projectId, [checkId], { flag }))).map(
          (row) => `${row.engine}:${row.run_index}`,
        );
      // Gemini's run is flagged too, but waits for its LLM batch: no metric counts it yet.
      expect(await flagged('cited_not_named')).toEqual(['chatgpt:1']);
      expect(await flagged('named_not_cited')).toEqual(['chatgpt:2']);
      expect(await flagged('no_sources')).toEqual(['chatgpt:3']);
      expect(await flagged('anything else')).toEqual([]);

      const bob = await customer(tx, 'bob', 'Rival Agency');
      expect(await asUser(tx, bob.user, (as) => behind(as, alice.rows.projectId, [checkId]))).toEqual([]);
    });
  });

  it('lists only the answers named, those that cite a site or a page, within the checks (step 12, F5-01)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { checkId, links } = await check(tx, alice, runs(alice));
      const { links: elsewhere } = await check(tx, alice, runs(alice), '2031-01-21T06:00:00Z');
      const named = [links.get('chatgpt:1')!, links.get('chatgpt:3')!];
      const read = async (filters: Parameters<typeof behind>[3]) =>
        (await asUser(tx, alice.user, (as) => behind(as, alice.rows.projectId, [checkId], filters))).map(
          (row) => [`${row.engine}:${row.run_index}`, row.total],
        );
      expect((await read({ links: named })).sort()).toEqual([
        ['chatgpt:1', '2'],
        ['chatgpt:3', '2'],
      ]);
      // Another check's answer is not listed, and the other filters still hold.
      expect(await read({ links: [elsewhere.get('chatgpt:1')!] })).toEqual([]);
      expect(await read({ links: named, run: 3 })).toEqual([['chatgpt:3', '1']]);
      // A source no answer cites any more has none, which is not the same as no filter.
      expect(await read({ links: [] })).toEqual([]);
      expect(await read({ links: null })).toHaveLength(4);
    });
  });
});

describe('one answer as the evidence card shows it (sections 4.1 and 4.4)', () => {
  const card = (as: Tx, projectId: string, linkId: string) =>
    as<{ card: Record<string, unknown> | null }[]>`
      select public.evidence_answer(${projectId}, ${linkId}) as card`.then((rows) => rows[0]?.card ?? null);

  it('reads the run, prompt, check, client, answer and extraction for members of the workspace only', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const { checkId, links } = await check(tx, alice, runs(alice));
      const linkId = links.get('chatgpt:1')!;

      const read = await asUser(tx, alice.user, (as) => card(as, alice.rows.projectId, linkId));
      expect(read).toMatchObject({
        link: { id: linkId, check_id: checkId, engine: 'chatgpt', run_index: 1, audit_id: null },
        prompt: {
          id: alice.rows.promptId,
          text: 'best crm for small business in india',
          language: 'en',
          country: 'IN',
          schedule: 'weekly',
        },
        check: { id: checkId, status: 'open', is_branded: false },
        project: { id: alice.rows.projectId, name: 'Corvana CRM', market: 'IN' },
        client: { id: alice.rows.clientBrandId, name: 'Corvana' },
        answer: {
          status: 'ok',
          model_label: 'gpt-6',
          markdown: 'Run 1: PipeLoop and Corvana.',
          fanout_queries: ['best crm india 2031'],
        },
        extraction: { status: 'complete', cited_not_named: true, named_not_cited: false, no_sources: false },
      });
      // The answer as stored for the card, never the raw file, cache key or cost (SP-33).
      expect(JSON.stringify(read)).not.toMatch(/raw_object_key|cache_key|cost_micros|task_id|"llm"/);

      // Another workspace, the wrong project or a link that does not exist: nothing, shown as "not found".
      expect(await asUser(tx, bob.user, (as) => card(as, alice.rows.projectId, linkId))).toBeNull();
      expect(await asUser(tx, bob.user, (as) => card(as, bob.rows.projectId, linkId))).toBeNull();
      expect(await asUser(tx, alice.user, (as) => card(as, alice.rows.projectId, randomUUID()))).toBeNull();
      await expect(asAnon(tx, (as) => card(as, alice.rows.projectId, linkId))).rejects.toThrow(DENIED);
    });
  });
});

describe('the project’s cited domains, for its Domain labels card (section 4.6, F3-14)', () => {
  interface Cited {
    site: string;
    class: string;
    brand_id: string | null;
    subtype: string | null;
    classified_by: string;
    answers: string;
    urls: string;
  }
  const domains = (as: Tx, projectId: string) =>
    as<Cited[]>`
      select site, class::text, brand_id, subtype::text, classified_by, answers::text, urls::text
      from public.cited_domains(${projectId})`;

  it('lists each cited site once per classification, with how many answers and URLs cite it, for members only', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const client = alice.rows.clientBrandId;
      const profile: StoredCitation = {
        ...citation(4, 'https://maps.google.com/?cid=1', 'rival', alice.rows.rivalBrandId),
        kind: 'business_profile',
        title: 'PipeLoop',
        by: 'profile',
      };
      const marketplace: StoredCitation = {
        ...citation(2, 'https://www.amazon.in/crm', 'third_party'),
        site: 'amazon.in',
        subtype: 'marketplace',
        by: 'label',
      };
      await check(tx, alice, [
        {
          engine: 'chatgpt',
          run: 1,
          brands: [],
          citations: [
            // One answer citing two of the client's pages counts once, with two URLs.
            citation(1, 'https://corvana.com/features', 'own', client),
            citation(2, 'https://corvana.com/pricing', 'own', client),
            citation(3, 'https://pipeloop.com/pricing', 'rival', alice.rows.rivalBrandId),
            profile,
          ],
          flags: {},
        },
        {
          engine: 'chatgpt',
          run: 2,
          brands: [],
          citations: [citation(1, 'https://corvana.com/', 'own', client), marketplace],
          flags: {},
        },
        { engine: 'chatgpt', run: 3, brands: [], citations: [], flags: { no_sources: true } },
        {
          // A site split by a rival's product path: its product pages a rival, the rest third party.
          engine: 'gemini',
          run: 1,
          brands: [],
          citations: [
            citation(1, 'https://pipeloop.com/crm', 'rival', alice.rows.rivalBrandId),
            citation(2, 'https://pipeloop.com/blog', 'third_party'),
          ],
          flags: {},
        },
      ]);

      const rows = await asUser(tx, alice.user, (as) => domains(as, alice.rows.projectId));
      expect(rows).toEqual([
        {
          site: 'corvana.com',
          class: 'own',
          brand_id: client,
          subtype: null,
          classified_by: 'own_domain',
          answers: '2',
          urls: '3',
        },
        {
          site: 'pipeloop.com',
          class: 'rival',
          brand_id: alice.rows.rivalBrandId,
          subtype: null,
          classified_by: 'rival_domain',
          answers: '2',
          urls: '2',
        },
        {
          site: 'amazon.in',
          class: 'third_party',
          brand_id: null,
          subtype: 'marketplace',
          classified_by: 'label',
          answers: '1',
          urls: '1',
        },
        {
          site: 'pipeloop.com',
          class: 'third_party',
          brand_id: null,
          subtype: null,
          classified_by: 'default',
          answers: '1',
          urls: '1',
        },
      ]);
      // The business profile has no domain to label: it is not listed.
      expect(rows.map((row) => row.site)).not.toContain('maps.google.com');

      expect(await asUser(tx, bob.user, (as) => domains(as, alice.rows.projectId))).toEqual([]);
      await expect(asAnon(tx, (as) => domains(as, alice.rows.projectId))).rejects.toThrow(DENIED);
    });
  });
});

describe('one answer under a client link, without an account (section 4.4)', () => {
  const shared = (as: Tx, token: string | null, linkId: string | null) =>
    as<{ shared: Record<string, unknown> | null }[]>`
      select public.shared_evidence(${token}, ${linkId}) as shared`.then((rows) => rows[0]?.shared ?? null);

  /** The link of a report that went out, citing these answers (step 13). */
  async function clientLink(tx: Tx, c: Customer, evidence: readonly string[]) {
    const project = { workspaceId: c.ws.id, projectId: c.rows.projectId };
    const report = await fillReport(tx, project, { evidence });
    await tx`select private.release_report(${report.reportId}, null)`;
    return { id: report.linkId, reportId: report.reportId, token: report.token };
  }

  /** What a page without an answer says of the agency: who it is, and how to reach it. */
  const agencyOf = (c: Customer) => ({
    name: 'Northlight Digital',
    white_label: true,
    branding: null,
    contact: c.user.email,
  });

  it('opens an answer the link’s report cites, in the agency’s name, and nothing else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const { links } = await check(tx, alice, runs(alice));
      const { links: bobs } = await check(tx, bob, runs(bob));
      const linkId = links.get('chatgpt:2')!;
      // Even a report that names another workspace's answer opens none of it.
      const { token } = await clientLink(tx, alice, [linkId, bobs.get('chatgpt:1')!]);

      const read = await asAnon(tx, (as) => shared(as, token, linkId));
      expect(read).toMatchObject({
        state: 'answer',
        agency: { name: 'Northlight Digital' },
        branding: { owner: 'agency', name: 'Northlight Digital' },
        card: {
          link: { id: linkId, engine: 'chatgpt', run_index: 2 },
          project: { id: alice.rows.projectId, name: 'Corvana CRM' },
          answer: { status: 'ok', model_label: 'gpt-6', markdown: 'Run 2: PipeLoop and Corvana.' },
        },
      });
      // The card as the app shows it: never the raw file, cache key, costs or the link's own hash (SP-33).
      expect(JSON.stringify(read)).not.toMatch(/raw_object_key|cache_key|cost_micros|token_hash|raw_bytes/);
      // Signed in elsewhere changes nothing: the link decides what opens.
      expect(await asUser(tx, bob.user, (as) => shared(as, token, linkId))).toMatchObject({
        state: 'answer',
        card: { link: { id: linkId } },
      });

      // Another workspace's answer, one of the project's the report does not cite (S09-13), or one that
      // does not exist: the agency's name and no answer.
      const missing = { state: 'missing', agency: agencyOf(alice) };
      expect(await asAnon(tx, (as) => shared(as, token, bobs.get('chatgpt:1')!))).toEqual(missing);
      expect(await asAnon(tx, (as) => shared(as, token, links.get('chatgpt:1')!))).toEqual(missing);
      expect(await asAnon(tx, (as) => shared(as, token, randomUUID()))).toEqual(missing);
      expect(await asAnon(tx, (as) => shared(as, token, null))).toEqual(missing);

      // A token nobody issued, a malformed one or none: nothing at all, not even a name.
      for (const wrong of [randomBytes(32).toString('base64url'), `${token}=`, token.slice(1), '', null])
        expect(await asAnon(tx, (as) => shared(as, wrong, linkId))).toBeNull();
    });
  });

  it('opens none of a draft’s answers but to the agency, and none at all under a live view', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { links } = await check(tx, alice, runs(alice));
      const linkId = links.get('chatgpt:1')!;
      const project = { workspaceId: alice.ws.id, projectId: alice.rows.projectId };
      const draft = await fillReport(tx, project, { evidence: [linkId] });
      expect(await asAnon(tx, (as) => shared(as, draft.token, linkId))).toBeNull();
      expect(await asUser(tx, alice.user, (as) => shared(as, draft.token, linkId))).toMatchObject({
        state: 'answer',
      });

      const [view] = await tx<{ token: string }[]>`
        select l.token from private.add_client_link(${alice.ws.id}, ${alice.rows.projectId}, 'view',
                                                    'northlight-digital', null, '{tiles}') l`;
      expect(await asAnon(tx, (as) => shared(as, view!.token, linkId))).toEqual({
        state: 'missing',
        agency: agencyOf(alice),
      });
    });
  });

  it('stops when the link is revoked, its project archived or its workspace closing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { links } = await check(tx, alice, runs(alice));
      const linkId = links.get('chatgpt:1')!;
      const link = await clientLink(tx, alice, [linkId]);
      const stopped = { state: 'stopped', agency: agencyOf(alice) };
      const read = () => asAnon(tx, (as) => shared(as, link.token, linkId));

      expect(await read()).toMatchObject({ state: 'answer' });
      await tx`update public.client_links set revoked_at = now() where id = ${link.id}`;
      expect(await read()).toEqual(stopped);
      await tx`update public.client_links set revoked_at = null where id = ${link.id}`;

      await tx`update public.projects set status = 'archived' where id = ${alice.rows.projectId}`;
      expect(await read()).toEqual(stopped);
      await tx`update public.projects set status = 'active' where id = ${alice.rows.projectId}`;
      expect(await read()).toMatchObject({ state: 'answer' });

      await tx`update public.workspaces
               set status = 'deletion_scheduled', deletion_requested_at = now(),
                   deletion_scheduled_for = now() + interval '30 days'
               where id = ${alice.ws.id}`;
      expect(await read()).toEqual(stopped);
    });
  });

  it('lets members read their own links, never the token hashes, and nobody write them', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const link = await clientLink(tx, alice, []);

      const mine = await asUser(
        tx,
        alice.user,
        (as) =>
          as<{ id: string; project_id: string; report_id: string | null; token: string }[]>`
          select id, project_id, report_id, token from public.client_links`,
      );
      expect(mine).toEqual([
        { id: link.id, project_id: alice.rows.projectId, report_id: link.reportId, token: link.token },
      ]);
      expect(
        await asUser(tx, bob.user, (as) => as`select id from public.client_links where id = ${link.id}`),
      ).toEqual([]);

      await expect(
        asUser(tx, alice.user, (as) => as`select token_hash from public.client_links`),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(
          tx,
          alice.user,
          (
            as,
          ) => as`insert into public.client_links (workspace_id, project_id, kind, sections, agency_path, token,
                                                      token_hash)
                     values (${alice.ws.id}, ${alice.rows.projectId}, 'view', '{tiles}', 'mine', ${link.token},
                             ${sha256Hex('mine')})`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(
          tx,
          alice.user,
          (as) => as`update public.client_links set revoked_at = now() where id = ${link.id}`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(tx, alice.user, (as) => as`delete from public.client_links where id = ${link.id}`),
      ).rejects.toThrow(DENIED);
      await expect(asAnon(tx, (as) => as`select id from public.client_links`)).rejects.toThrow(DENIED);
    });
  });
});

describe('the processed CSV’s answers: the list’s own, without their text (section 4.7, SP-33)', () => {
  interface Filters {
    readonly engine?: Engine;
    readonly brand?: string;
    readonly phrase?: string;
    readonly run?: number;
    readonly flag?: string;
    readonly links?: readonly string[];
  }
  const exported = (
    as: Tx,
    projectId: string,
    checkIds: readonly string[],
    f: Filters = {},
    limit = 1000,
    offset = 0,
  ) =>
    as<Record<string, unknown>[]>`
      select * from public.answers_export(${projectId}, ${as.array([...checkIds])}::uuid[],
                                          ${f.engine ?? null}::public.engine, ${f.brand ?? null}::uuid,
                                          ${f.phrase ?? null}, ${f.run ?? null}::smallint, ${f.flag ?? null},
                                          ${limit}, ${offset}, ${f.links ? as.array([...f.links]) : null}::uuid[])`;
  const listed = (as: Tx, projectId: string, checkIds: readonly string[], f: Filters = {}) =>
    as<{ link_id: string }[]>`
      select link_id from public.answers_behind(${projectId}, ${as.array([...checkIds])}::uuid[],
                                                ${f.engine ?? null}::public.engine, ${f.brand ?? null}::uuid,
                                                ${f.phrase ?? null}, 100, 0, ${f.run ?? null}::smallint,
                                                ${f.flag ?? null}, ${f.links ? as.array([...f.links]) : null}::uuid[])`;

  /** The runs with what the CSV must leave out: a phrase, a cited page's title, a business profile. */
  function withText(c: Customer): Run[] {
    return runs(c).map((run) => ({
      ...run,
      brands: run.brands.map((each) =>
        each.role === 'rival' ? { ...each, sentiment: 'positive', phrases: ['simple pipeline'] } : each,
      ),
      citations: [
        ...run.citations.map((each) => ({ ...each, title: 'Top 10 CRM tools for Indian SMEs' })),
        ...(run.run === 2
          ? [
              {
                position: run.citations.length + 1,
                kind: 'business_profile' as const,
                title: 'Briskly Technologies',
                url: null,
                source_url: null,
                host: null,
                site: null,
                class: 'rival' as const,
                brand_id: c.rows.rivalBrandId,
                subtype: null,
                by: 'profile' as const,
                review_brand_ids: null,
              },
            ]
          : []),
      ],
    }));
  }

  it('lists the same answers as the list, for every filter, in its order, a page at a time', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { checkId, links } = await check(tx, alice, withText(alice));
      const projectId = alice.rows.projectId;
      const ids = (rows: readonly Record<string, unknown>[]) => rows.map((row) => row.link_id);
      const cited = [links.get('chatgpt:1')!, links.get('gemini:1')!];
      for (const filters of [
        {},
        { engine: 'chatgpt' },
        { engine: 'gemini' },
        { run: 2 },
        { flag: 'cited_not_named' },
        { flag: 'named_not_cited' },
        { flag: 'no_sources' },
        { flag: 'anything else' },
        { brand: alice.rows.rivalBrandId },
        { brand: alice.rows.rivalBrandId, phrase: '  Simple   Pipeline ' },
        { brand: alice.rows.rivalBrandId, phrase: 'popular pick' },
        { brand: alice.rows.clientBrandId },
        { links: cited },
        { links: cited, engine: 'gemini' },
        { links: [] },
      ] satisfies Filters[]) {
        const theirs = await asUser(tx, alice.user, (as) => listed(as, projectId, [checkId], filters));
        const ours = await asUser(tx, alice.user, (as) => exported(as, projectId, [checkId], filters));
        expect(ids(ours), JSON.stringify(filters)).toEqual(ids(theirs));
      }
      // Four answers, one page of one at a time, in the same order as all at once.
      const all = ids(await asUser(tx, alice.user, (as) => exported(as, projectId, [checkId])));
      expect(all).toHaveLength(4);
      const paged: unknown[] = [];
      for (let offset = 0; offset < 5; offset++)
        paged.push(
          ...ids(await asUser(tx, alice.user, (as) => exported(as, projectId, [checkId], {}, 1, offset))),
        );
      expect(paged).toEqual(all);
    });
  });

  it('returns what the extraction derived, never the answer’s text, phrases or page titles, for members only', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const { checkId, links } = await check(tx, alice, withText(alice));
      const projectId = alice.rows.projectId;

      const rows = await asUser(tx, alice.user, (as) => exported(as, projectId, [checkId]));
      for (const row of rows)
        expect(Object.keys(row).sort()).toEqual(
          [
            'link_id',
            'check_id',
            'prompt_version_id',
            'engine',
            'run_index',
            'answered_at',
            'status',
            'model_label',
            'captured_at',
            'extraction_status',
            'brands',
            'citations',
            'no_sources',
            'cited_not_named',
            'named_not_cited',
          ].sort(),
        );
      const second = rows.find((row) => row.link_id === links.get('chatgpt:2'));
      expect(second).toMatchObject({
        status: 'ok',
        model_label: 'gpt-6',
        extraction_status: 'complete',
        named_not_cited: true,
        brands: [
          {
            position: 1,
            name: 'PipeLoop',
            role: 'rival',
            sentiment: 'positive',
            brand_id: alice.rows.rivalBrandId,
          },
          {
            position: 2,
            name: 'Corvana',
            role: 'client',
            sentiment: 'neutral',
            brand_id: alice.rows.clientBrandId,
          },
        ],
        citations: [
          {
            position: 1,
            kind: 'website',
            url: 'https://bestcrmguide.in/top-crm-india',
            class: 'third_party',
          },
          // A business profile keeps its name: it is how the card names that source.
          { position: 2, kind: 'business_profile', title: 'Briskly Technologies', class: 'rival' },
        ],
      });
      const text = JSON.stringify(rows);
      for (const absent of [
        'PipeLoop and Corvana.',
        'simple pipeline',
        '"phrases"',
        '"spans"',
        'Top 10 CRM tools',
        'best crm india 2031',
        'raw/dataforseo',
        'cost_micros',
        'cache_key',
      ])
        expect(text, absent).not.toContain(absent);

      expect(await asUser(tx, bob.user, (as) => exported(as, projectId, [checkId]))).toEqual([]);
      await expect(asAnon(tx, (as) => exported(as, projectId, [checkId]))).rejects.toThrow(DENIED);
    });
  });
});
