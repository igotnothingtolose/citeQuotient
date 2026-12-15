import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asUser,
  createUser,
  createWorkspace,
  fillPipeline,
  fillWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

// Step 05's tables (section 4.4; SP-05, F3-12, F3-14, F4-07). Members read their workspace's
// extractions without the LLM record, the facts hash, the batch or the cost; they edit their
// projects' domain labels; a change to what a project tracks files one recompute request, which
// needs the LLM only when the facts sheet changed. The domain cache and the batches are for the
// workers alone. Every test runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

const DENIED = /permission denied/;

async function customer(tx: Tx, name: string, workspace: string) {
  const user = await createUser(tx, name);
  const ws = await createWorkspace(tx, user, 'agency', workspace);
  const rows = await fillWorkspace(tx, user, ws.id, { invite: false });
  return { user, ws, rows };
}

/** An extraction as the extract worker writes it with the service connection. */
async function addExtraction(
  tx: Tx,
  workspaceId: string,
  projectId: string,
  answerId: string,
  fields: Record<string, unknown> = {},
): Promise<string> {
  const row = {
    workspace_id: workspaceId,
    project_id: projectId,
    answer_id: answerId,
    extractor_version: '05.1',
    status: 'complete',
    llm_model: 'claude-haiku-5-5',
    llm_timing: 'realtime',
    brands: tx.json([{ position: 1, brand_id: null, name: 'Corvana', role: 'client' }]),
    no_sources: false,
    cited_not_named: false,
    named_not_cited: false,
    llm: tx.json({ skipped: false, calls: [], output: null, factsHash: 'abc', failure: null }),
    facts_hash: 'abc',
    cost_micros: 210,
    ...fields,
  };
  const [inserted] = await tx<{ id: string }[]>`insert into public.extractions ${tx(row)} returning id`;
  return inserted!.id;
}

const recomputes = (tx: Tx, projectId: string) =>
  tx<{ needs_llm: boolean; reasons: string[]; started: boolean }[]>`
    select needs_llm, reasons, started_at is not null as started
    from public.extraction_recomputes where project_id = ${projectId} order by id`;

describe('extractions (section 4.4)', () => {
  it('lets members read their extractions, but not the LLM record, facts hash, batch or cost', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const run = await fillPipeline(tx, alice.ws.id, alice.rows);
      const id = await addExtraction(tx, alice.ws.id, alice.rows.projectId, run.answerId);

      const mine = await asUser(
        tx,
        alice.user,
        (as) => as`select id, status, llm_model, brands from public.extractions`,
      );
      expect(mine).toEqual([
        {
          id,
          status: 'complete',
          llm_model: 'claude-haiku-5-5',
          brands: [{ position: 1, brand_id: null, name: 'Corvana', role: 'client' }],
        },
      ]);
      for (const column of ['llm', 'facts_hash', 'batch_id', 'cost_micros', 'currency']) {
        await expect(
          asUser(tx, alice.user, (as) => as`select ${as(column)} from public.extractions`),
        ).rejects.toThrow(DENIED);
      }
      expect(await asUser(tx, bob.user, (as) => as`select id from public.extractions`)).toEqual([]);
    });
  });

  it('leaves writing extractions to the workers', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const run = await fillPipeline(tx, alice.ws.id, alice.rows);
      const id = await addExtraction(tx, alice.ws.id, alice.rows.projectId, run.answerId);
      await expect(
        asUser(
          tx,
          alice.user,
          (
            as,
          ) => as`insert into public.extractions (workspace_id, project_id, answer_id, extractor_version, status,
                                                    no_sources, cited_not_named, named_not_cited, llm, facts_hash)
                     values (${alice.ws.id}, ${alice.rows.projectId}, ${run.answerId}, 'x', 'complete',
                             false, false, false, '{}', 'x')`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(
          tx,
          alice.user,
          (as) => as`update public.extractions set status = 'llm_failed' where id = ${id}`,
        ),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(tx, alice.user, (as) => as`delete from public.extractions where id = ${id}`),
      ).rejects.toThrow(DENIED);
    });
  });

  it('keeps one extraction per answer and project, and a batch only on one that waits for the LLM', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const run = await fillPipeline(tx, alice.ws.id, alice.rows);
      await addExtraction(tx, alice.ws.id, alice.rows.projectId, run.answerId);
      await expect(
        tx.savepoint((sp) => addExtraction(sp, alice.ws.id, alice.rows.projectId, run.answerId)),
      ).rejects.toThrow(/extractions_answer_project_key/);

      const [batch] = await tx<{ id: string }[]>`
        insert into public.llm_batches (provider, model, provider_batch_id, items, item_count)
        values ('anthropic', 'claude-haiku-5-5', ${`msgbatch_${randomUUID()}`},
                ${tx.json([{ extraction_id: randomUUID(), ids: { b1: randomUUID() }, facts_hash: 'abc' }])}, 1)
        returning id`;
      // The same answer for another project (answers are shared): its own extraction.
      const bob = await customer(tx, 'bob', 'Rival Agency');
      await expect(
        tx.savepoint((sp) =>
          addExtraction(sp, bob.ws.id, bob.rows.projectId, run.answerId, { batch_id: batch!.id }),
        ),
      ).rejects.toThrow(/extractions_batch_only_waiting/);
      await addExtraction(tx, bob.ws.id, bob.rows.projectId, run.answerId, {
        batch_id: batch!.id,
        status: 'pending_llm',
        llm_model: null,
        llm_timing: null,
      });
      // A complete extraction a recompute queued for a new call keeps its content and may wait too.
      await tx`update public.extractions set llm_queued = true, batch_id = ${batch!.id}
               where answer_id = ${run.answerId} and project_id = ${alice.rows.projectId}`;
      await expect(
        tx.savepoint(
          (sp) => sp`insert into public.llm_batches (provider, model, provider_batch_id, items, item_count)
                     values ('google', 'gemini-2.5-flash-lite', 'batches/empty', '[]', 0)`,
        ),
      ).rejects.toThrow(/llm_batches_item_count/);
    });
  });
});

describe('domain labels (F3-14)', () => {
  it('lets members label their project’s domains, each label fitting its class', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      const { projectId, rivalBrandId } = alice.rows;
      const label = (fields: Record<string, unknown>) =>
        asUser(
          tx,
          alice.user,
          (as) =>
            as<{ id: string }[]>`
              insert into public.project_domain_labels ${as({ workspace_id: alice.ws.id, project_id: projectId, ...fields })}
              returning id`,
        );

      await label({ domain: 'corvana-partner.com', class: 'own' });
      await label({ domain: 'pipeloop.io', class: 'rival', brand_id: rivalBrandId });
      const [directory] = await label({
        domain: 'listings.example',
        class: 'third_party',
        subtype: 'directory',
      });
      await expect(label({ domain: 'nobody.example', class: 'rival' })).rejects.toThrow(
        /project_domain_labels_rival_brand/,
      );
      await expect(label({ domain: 'forum.example', class: 'community', subtype: 'news' })).rejects.toThrow(
        /project_domain_labels_subtype_class/,
      );
      await expect(
        label({ domain: 'bob.example', class: 'rival', brand_id: bob.rows.rivalBrandId }),
      ).rejects.toThrow(/foreign key/);
      await expect(label({ domain: 'Not A Domain', class: 'community' })).rejects.toThrow(
        /project_domain_labels_domain_format/,
      );

      await asUser(
        tx,
        alice.user,
        (as) =>
          as`update public.project_domain_labels set subtype = 'review_site' where id = ${directory!.id}`,
      );
      const labels = await asUser(
        tx,
        alice.user,
        (as) => as`select domain, class, subtype from public.project_domain_labels order by domain`,
      );
      expect(labels).toEqual([
        { domain: 'corvana-partner.com', class: 'own', subtype: null },
        { domain: 'listings.example', class: 'third_party', subtype: 'review_site' },
        { domain: 'pipeloop.io', class: 'rival', subtype: null },
      ]);
      expect(await asUser(tx, bob.user, (as) => as`select id from public.project_domain_labels`)).toEqual([]);
      await asUser(
        tx,
        alice.user,
        (as) => as`delete from public.project_domain_labels where id = ${directory!.id}`,
      );
    });
  });
});

describe('recompute requests (F3-14, F4-07)', () => {
  it('files one request per burst of changes, which needs the LLM only after a facts change', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const { projectId, clientBrandId, rivalBrandId } = alice.rows;
      // fillWorkspace added brands, aliases, domains and facts before any extraction: nothing to redo.
      expect(await recomputes(tx, projectId)).toEqual([]);

      const run = await fillPipeline(tx, alice.ws.id, alice.rows);
      await addExtraction(tx, alice.ws.id, projectId, run.answerId);
      await asUser(
        tx,
        alice.user,
        (as) => as`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
                   values (${alice.ws.id}, ${clientBrandId}, 'Corvana CRM', 'latin')`,
      );
      await asUser(
        tx,
        alice.user,
        (as) => as`insert into public.rival_domains (workspace_id, brand_id, domain)
                   values (${alice.ws.id}, ${rivalBrandId}, 'pipeloop.io')`,
      );
      expect(await recomputes(tx, projectId)).toEqual([
        { needs_llm: false, reasons: ['brand_aliases', 'rival_domains'], started: false },
      ]);

      await asUser(
        tx,
        alice.user,
        (as) => as`update public.facts set value = 'Starter plan ₹899/month' where project_id = ${projectId}`,
      );
      expect(await recomputes(tx, projectId)).toEqual([
        { needs_llm: true, reasons: ['brand_aliases', 'rival_domains', 'facts'], started: false },
      ]);

      // Step 07's domain check changes only the status: nothing to recompute.
      await tx`update public.project_domains set check_status = 'live', checked_at = now()
               where project_id = ${projectId}`;
      expect((await recomputes(tx, projectId))[0]!.reasons).not.toContain('project_domains');

      // Once the worker has started on it, the next change files a new request.
      await tx`update public.extraction_recomputes set started_at = now() where project_id = ${projectId}`;
      await asUser(
        tx,
        alice.user,
        (as) => as`insert into public.project_domain_labels (workspace_id, project_id, domain, class)
                   values (${alice.ws.id}, ${projectId}, 'forum.example', 'community')`,
      );
      expect(await recomputes(tx, projectId)).toEqual([
        { needs_llm: true, reasons: ['brand_aliases', 'rival_domains', 'facts'], started: true },
        { needs_llm: false, reasons: ['project_domain_labels'], started: false },
      ]);

      // Members see their requests (for an "updating past answers" note), not the worker's error.
      const seen = await asUser(
        tx,
        alice.user,
        (as) =>
          as`select reasons from public.extraction_recomputes where project_id = ${projectId} order by id`,
      );
      expect(seen).toHaveLength(2);
      await expect(
        asUser(tx, alice.user, (as) => as`select error from public.extraction_recomputes`),
      ).rejects.toThrow(DENIED);
      await expect(
        asUser(
          tx,
          alice.user,
          (as) => as`delete from public.extraction_recomputes where project_id = ${projectId}`,
        ),
      ).rejects.toThrow(DENIED);
    });
  });

  it('files requests for brand edits and removals, and only for the project changed', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      const bob = await customer(tx, 'bob', 'Rival Agency');
      for (const who of [alice, bob]) {
        const run = await fillPipeline(tx, who.ws.id, who.rows);
        await addExtraction(tx, who.ws.id, who.rows.projectId, run.answerId);
      }
      await asUser(
        tx,
        alice.user,
        (as) => as`delete from public.brands where id = ${alice.rows.rivalBrandId}`,
      );
      expect(await recomputes(tx, alice.rows.projectId)).toEqual([
        { needs_llm: false, reasons: ['brands'], started: false },
      ]);
      expect(await recomputes(tx, bob.rows.projectId)).toEqual([]);
    });
  });

  it('files nothing for a project with no extractions, or for a workspace being deleted', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      await asUser(
        tx,
        alice.user,
        (as) => as`insert into public.brand_aliases (workspace_id, brand_id, alias, script)
                   values (${alice.ws.id}, ${alice.rows.clientBrandId}, 'Corvana CRM', 'latin')`,
      );
      expect(await recomputes(tx, alice.rows.projectId)).toEqual([]);

      const run = await fillPipeline(tx, alice.ws.id, alice.rows);
      await addExtraction(tx, alice.ws.id, alice.rows.projectId, run.answerId);
      await tx`delete from public.workspaces where id = ${alice.ws.id}`;
      const [left] = await tx<{ rows: number }[]>`
        select count(*)::int as rows from public.extraction_recomputes where workspace_id = ${alice.ws.id}`;
      expect(left!.rows).toBe(0);
    });
  });
});

describe('the workers’ tables (F3-12, SP-37)', () => {
  it('refuses the domain cache and the batches to signed-in people', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const alice = await customer(tx, 'alice', 'Northlight Digital');
      await tx`insert into public.domain_classes (site, class, subtype, model)
               values ('listings.example', 'third_party', 'directory', 'claude-haiku-5-5')`;
      for (const table of ['domain_classes', 'llm_batches']) {
        await expect(
          asUser(tx, alice.user, (as) => as`select * from ${as(`public.${table}`)}`),
        ).rejects.toThrow(DENIED);
      }
    });
  });

  it('caches only what the classifier may learn: community or third party', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      await expect(
        tx.savepoint(
          (sp) => sp`insert into public.domain_classes (site, class, model)
                     values ('someone.example', 'own', 'claude-haiku-5-5')`,
        ),
      ).rejects.toThrow(/domain_classes_learned_class/);
      await expect(
        tx.savepoint(
          (sp) => sp`insert into public.domain_classes (site, class, subtype, model)
                     values ('forum.example', 'community', 'news', 'claude-haiku-5-5')`,
        ),
      ).rejects.toThrow(/domain_classes_subtype_class/);
    });
  });
});
