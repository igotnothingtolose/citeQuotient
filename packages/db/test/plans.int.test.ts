import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  inRolledBackTransaction,
  refusal,
  type TestUser,
  type Tx,
} from './support';

// Step 07's plans, their limits and the free-plan controls, checked in SQL with each person's JWT
// claims as the Data API applies them (F8-08, F8-17, F8-20; sections 4.3 to 4.5 and 4.8). Every test
// runs in a transaction that is rolled back.

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

/** As postgres, the seed or the workers would run it, in a savepoint so a refusal leaves `tx` usable. */
const asService = <T>(tx: Tx, work: (sp: Tx) => Promise<T>): Promise<T> => tx.savepoint(work) as Promise<T>;

/** As a security-definer function runs for a signed-in person: their claims, the owner's rights. */
async function asDefiner<T>(tx: Tx, user: TestUser, work: (sp: Tx) => Promise<T>): Promise<T> {
  return (await tx.savepoint(async (sp) => {
    const claims = JSON.stringify({ sub: user.id, role: 'authenticated' });
    await sp`select set_config('request.jwt.claims', ${claims}, true)`;
    const result = await work(sp);
    await sp`select set_config('request.jwt.claims', '', true)`;
    return result;
  })) as T;
}

const addProject = (tx: Tx, user: TestUser, workspaceId: string, name: string) =>
  asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      insert into public.projects (workspace_id, brand_name, market, language)
      values (${workspaceId}, ${name}, 'IN', 'en') returning id`,
  ).then(([row]) => row!.id);

const addPrompt = (
  tx: Tx,
  user: TestUser,
  workspaceId: string,
  projectId: string,
  text: string,
  schedule: 'weekly' | 'daily' = 'weekly',
) =>
  asUser(
    tx,
    user,
    (as) => as<{ id: string }[]>`
      insert into public.prompts (workspace_id, project_id, text, intent, language, country, schedule)
      values (${workspaceId}, ${projectId}, ${text}, 'discovery', 'en', 'IN', ${schedule}) returning id`,
  ).then(([row]) => row!.id);

const setLimits = (tx: Tx, workspaceId: string, limits: Record<string, number | null>) =>
  tx`update public.workspaces set custom_limits = ${tx.json(limits)} where id = ${workspaceId}`;

const usage = (tx: Tx, user: TestUser, workspaceId: string) =>
  asUser(tx, user, (as) => as`select * from public.plan_usage(${workspaceId})`).then(([row]) => row!);

const tracks = (tx: Tx, workspaceId: string) =>
  tx<{ tracks: boolean }[]>`select private.plan_allows_tracking(${workspaceId}) as tracks`.then(
    ([row]) => row!.tracks,
  );

const PUBLIC_PLANS = ['free', 'brand', 'starter', 'growth', 'scale', 'trial'];

describe('plans as data (F8-20, section 4.3)', () => {
  it('holds the strategy table’s prices and limits, GBP left empty (G3)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const plans = await tx`
        select id, name, kind, audience, is_public, self_serve, price_inr_minor::integer as inr,
               price_usd_minor::integer as usd, price_gbp_minor::integer as gbp, projects_limit,
               prompts_limit, daily_prompts_limit, audits_limit, tracking, white_label, days
        from public.plans order by sort`;
      const row = (
        id: string,
        name: string,
        kind: string,
        audience: string,
        listed: [isPublic: boolean, selfServe: boolean],
        prices: [inr: number | null, usd: number | null],
        limits: [
          projects: number | null,
          prompts: number | null,
          daily: number | null,
          audits: number | null,
        ],
        flags: [tracking: boolean, whiteLabel: boolean, days: number | null],
      ) => ({
        id,
        name,
        kind,
        audience,
        is_public: listed[0],
        self_serve: listed[1],
        inr: prices[0],
        usd: prices[1],
        gbp: null,
        projects_limit: limits[0],
        prompts_limit: limits[1],
        daily_prompts_limit: limits[2],
        audits_limit: limits[3],
        tracking: flags[0],
        white_label: flags[1],
        days: flags[2],
      });
      expect(plans).toEqual([
        row('free', 'Free', 'free', 'brand', [true, true], [0, 0], [0, 0, 0, 3], [false, false, null]),
        row(
          'brand',
          'Brand',
          'paid',
          'brand',
          [true, true],
          [299_900, 3_900],
          [1, 25, 0, 0],
          [true, false, null],
        ),
        row(
          'starter',
          'Agency Starter',
          'paid',
          'agency',
          [true, true],
          [999_900, 11_900],
          [5, 100, 0, 10],
          [true, true, null],
        ),
        row(
          'growth',
          'Agency Growth',
          'paid',
          'agency',
          [true, true],
          [2_499_900, 29_900],
          [15, 300, 30, 15],
          [true, true, null],
        ),
        row(
          'scale',
          'Agency Scale',
          'custom',
          'agency',
          [true, false],
          [null, null],
          [40, null, null, null],
          [true, true, null],
        ),
        row('trial', '14-day trial', 'trial', 'any', [true, true], [0, 0], [1, 25, 0, 1], [true, false, 14]),
        row('pilot', 'Pilot', 'pilot', 'agency', [false, false], [0, 0], [3, 100, 0, 10], [true, true, 30]),
      ]);
    });
  });

  it('shows the public plans to anyone and every plan to signed-in people; no one changes them', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const ids = (rows: readonly { id: string }[]) => rows.map((plan) => plan.id);
      expect(
        ids(await asAnon(tx, (as) => as<{ id: string }[]>`select id from public.plans order by sort`)),
      ).toEqual(PUBLIC_PLANS);
      const alice = await createUser(tx, 'alice');
      expect(
        ids(await asUser(tx, alice, (as) => as<{ id: string }[]>`select id from public.plans order by sort`)),
      ).toEqual([...PUBLIC_PLANS, 'pilot']);
      for (const write of [
        (as: Tx) => as`update public.plans set projects_limit = 999`,
        (as: Tx) => as`delete from public.plans where id = 'starter'`,
        (as: Tx) => as`insert into public.plans (id, name, kind, audience, sort, tracking, white_label, blurb)
                       values ('forged', 'Forged', 'paid', 'any', 1, true, true, 'x')`,
      ]) {
        await expect(asUser(tx, alice, write)).rejects.toThrow(/permission denied/);
        await expect(asAnon(tx, write)).rejects.toThrow(/permission denied/);
      }
    });
  });
});

describe('choosing a plan at sign-up (F8-01, section 4.1)', () => {
  it('starts the 14-day trial for the Owner once, logged, and needs no card', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner', { confirmed: true, domain: 'northlight.test' });
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', null);
      const [chosen] = await asUser(
        tx,
        owner,
        (as) => as<{ plan_id: string; plan_started_at: Date; plan_ends_at: Date }[]>`
          select plan_id, plan_started_at, plan_ends_at from public.choose_plan(${ws.id}, 'trial')`,
      );
      expect(chosen!.plan_id).toBe('trial');
      expect(chosen!.plan_ends_at.getTime() - chosen!.plan_started_at.getTime()).toBe(14 * 86_400_000);
      const [logged] = await tx`
        select actor_id, details from public.audit_log where workspace_id = ${ws.id} and action = 'plan.chosen'`;
      expect(logged).toEqual({
        actor_id: owner.id,
        details: { plan: 'trial', plan_name: '14-day trial', ends_at: expect.any(String) as unknown },
      });
      expect(
        await refusal(asUser(tx, owner, (as) => as`select public.choose_plan(${ws.id}, 'trial')`)),
      ).toMatchObject({ hint: 'plan_already_chosen' });
    });
  });

  it('starts the Free plan for a brand: three audits a month, no project and no end (F8-20)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner', { confirmed: true, domain: 'lakeview.test' });
      const ws = await createWorkspace(tx, owner, 'brand', 'Lakeview Yoga', null);
      const usage = await asUser(tx, owner, async (as) => {
        await as`select public.choose_plan(${ws.id}, 'free')`;
        return as<{ plan_id: string; ends_at: Date | null; audits_limit: number; projects_limit: number }[]>`
          select plan_id, ends_at, audits_limit, projects_limit from public.plan_usage(${ws.id})`;
      });
      expect(usage.map((row) => ({ ...row }))).toEqual([
        { plan_id: 'free', ends_at: null, audits_limit: 3, projects_limit: 0 },
      ]);
    });
  });

  it('refuses what a person may not choose: paid plans before payment, others’ plans, others’ workspaces', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner', { confirmed: true, domain: 'halvora.test' });
      const admin = await createUser(tx, 'admin', { confirmed: true, domain: 'halvora.test' });
      const outsider = await createUser(tx, 'outsider', { confirmed: true, domain: 'elsewhere.test' });
      const agency = await createWorkspace(tx, owner, 'agency', 'Halvora Agency', null);
      await tx`insert into public.members (workspace_id, user_id, role) values (${agency.id}, ${admin.id}, 'admin')`;
      const choose = (user: TestUser, plan: string, workspaceId = agency.id) =>
        refusal(asUser(tx, user, (as) => as`select public.choose_plan(${workspaceId}, ${plan})`));

      expect(await choose(owner, 'starter')).toMatchObject({ hint: 'payment_required' });
      expect(await choose(owner, 'scale')).toMatchObject({ hint: 'plan_unavailable' });
      expect(await choose(owner, 'pilot')).toMatchObject({ hint: 'plan_unavailable' });
      expect(await choose(owner, 'free')).toMatchObject({ hint: 'plan_unavailable' }); // for brands
      expect(await choose(owner, 'nothing')).toMatchObject({ hint: 'plan_unavailable' });
      expect(await choose(admin, 'trial')).toMatchObject({ hint: 'not_owner' });
      expect(await choose(outsider, 'trial')).toMatchObject({ hint: 'not_owner' });
      await expect(asAnon(tx, (as) => as`select public.choose_plan(${agency.id}, 'trial')`)).rejects.toThrow(
        /permission denied/,
      );

      const unverified = await createUser(tx, 'unverified', { domain: 'quillmark.test' });
      const theirs = await createWorkspace(tx, unverified, 'brand', 'Quillmark', null);
      expect(await choose(unverified, 'trial', theirs.id)).toMatchObject({ hint: 'email_not_verified' });

      await asUser(tx, owner, (as) => as`select public.request_workspace_deletion(${agency.id})`);
      expect(await choose(owner, 'trial')).toMatchObject({ hint: 'workspace_unavailable' });
      const [row] = await tx`select plan_id from public.workspaces where id = ${agency.id}`;
      expect(row).toEqual({ plan_id: null });
    });
  });
});

describe('free-plan abuse controls (F8-17, section 4.5)', () => {
  it('gives a company domain one free workspace, whoever asks and whatever the workspace', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const asha = await createUser(tx, 'asha', { confirmed: true, domain: 'corvana.test' });
      const ravi = await createUser(tx, 'ravi', { confirmed: true, domain: 'Corvana.TEST' });
      const first = await createWorkspace(tx, asha, 'agency', 'Corvana Agency', null);
      const second = await createWorkspace(tx, ravi, 'brand', 'Corvana', null);
      await asUser(tx, asha, (as) => as`select public.choose_plan(${first.id}, 'trial')`);
      expect(
        await refusal(asUser(tx, ravi, (as) => as`select public.choose_plan(${second.id}, 'trial')`)),
      ).toMatchObject({ hint: 'free_workspace_taken' });
      // Asha's own second workspace too.
      const third = await createWorkspace(tx, asha, 'brand', 'Corvana Labs', null);
      expect(
        await refusal(asUser(tx, asha, (as) => as`select public.choose_plan(${third.id}, 'trial')`)),
      ).toMatchObject({ hint: 'free_workspace_taken' });

      // Kept as a hash, never as the address or the domain.
      const claims = await tx<{ claim_key: string }[]>`
        select claim_key from private.free_workspace_claims where workspace_id = ${first.id}`;
      expect(claims).toEqual([{ claim_key: expect.stringMatching(/^domain:[0-9a-f]{64}$/) as unknown }]);
    });
  });

  it('counts one address at public providers, so name+tag and Gmail’s dots are the same person', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const tag = randomUUID().slice(0, 8);
      const person = async (label: string, email: string) => {
        const user = await createUser(tx, label, { confirmed: true, domain: 'gmail.com' });
        await tx`update auth.users set email = ${email} where id = ${user.id}`;
        return { ...user, email };
      };
      const priya = await person('priya', `priyashah${tag}@gmail.com`);
      const again = await person('again', `Priya.Shah${tag}+trial@googlemail.com`);
      const neighbour = await person('neighbour', `sana${tag}@gmail.com`);
      const trial = async (user: TestUser) => {
        const ws = await createWorkspace(tx, user, 'agency', `Agency ${user.id.slice(0, 4)}`, null);
        return asUser(tx, user, (as) => as`select public.choose_plan(${ws.id}, 'trial')`);
      };
      await trial(priya);
      expect(await refusal(trial(again))).toMatchObject({ hint: 'free_workspace_taken' });
      await expect(trial(neighbour)).resolves.toBeDefined();
      const [key] = await tx<{ key: string }[]>`select private.free_email_key(${priya.email}) as key`;
      expect(key!.key).toMatch(/^address:[0-9a-f]{64}$/);
    });
  });

  it('starts an audit only with a verified email and an audit left, and rate-limits free audits', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const audit = (user: TestUser, workspaceId: string, domain: string) =>
        asDefiner(tx, user, (sp) => sp`select private.claim_audit(${workspaceId}, ${domain})`);
      const recordAudit = (workspaceId: string) =>
        tx`insert into public.usage_events (workspace_id, kind, quantity, cost_micros, source)
           values (${workspaceId}, 'audit', 1, 0, ${`audit:${randomUUID()}`})`;

      // Email verification first (step 03), on any plan.
      const unverified = await createUser(tx, 'unverified');
      const growth = await createWorkspace(tx, unverified, 'agency', 'Unverified Agency');
      expect(await refusal(audit(unverified, growth.id, 'corvana.com'))).toMatchObject({
        hint: 'email_not_verified',
      });

      // The trial's one audit, over its whole length.
      const owner = await createUser(tx, 'owner', { confirmed: true, domain: 'brindle.test' });
      const ws = await createWorkspace(tx, owner, 'agency', 'Brindle Agency', null);
      await asUser(tx, owner, (as) => as`select public.choose_plan(${ws.id}, 'trial')`);
      await audit(owner, ws.id, 'corvana.com');
      await recordAudit(ws.id);
      const limit = await refusal(audit(owner, ws.id, 'halvora.com'));
      expect(limit).toMatchObject({ hint: 'limit_audits', message: 'Audit limit reached on 14-day trial' });
      expect(limit.detail).toMatchObject({ limit: 1, used: 1, plan: '14-day trial' });
      expect(await usage(tx, owner, ws.id)).toMatchObject({ audits_limit: 1, audits_used: 1 });

      // Free audits: three a day per account, and three a day per audited domain, whoever asks.
      const free = await createUser(tx, 'free', { confirmed: true, domain: 'quillmark.test' });
      const freeWs = await createWorkspace(tx, free, 'brand', 'Quillmark', 'free');
      for (const domain of ['a.example', 'b.example', 'c.example']) await audit(free, freeWs.id, domain);
      expect(await refusal(audit(free, freeWs.id, 'd.example'))).toMatchObject({
        hint: 'free_audit_rate_account',
      });
      for (const label of ['one', 'two']) {
        const someone = await createUser(tx, label, { confirmed: true, domain: `${label}.test` });
        const theirs = await createWorkspace(tx, someone, 'brand', `Brand ${label}`, 'free');
        await audit(someone, theirs.id, 'popular.example');
      }
      const third = await createUser(tx, 'third', { confirmed: true, domain: 'third.test' });
      const thirdWs = await createWorkspace(tx, third, 'brand', 'Brand three', 'free');
      await audit(third, thirdWs.id, 'Popular.example ');
      const fourth = await createUser(tx, 'fourth', { confirmed: true, domain: 'fourth.test' });
      const fourthWs = await createWorkspace(tx, fourth, 'brand', 'Brand four', 'free');
      expect(await refusal(audit(fourth, fourthWs.id, 'popular.example'))).toMatchObject({
        hint: 'free_audit_rate_domain',
      });

      // Paid plans have their monthly allowance and no rate limit.
      const paid = await createUser(tx, 'paid', { confirmed: true });
      const paidWs = await createWorkspace(tx, paid, 'agency', 'Paid Agency', 'growth');
      for (let i = 0; i < 5; i += 1) await audit(paid, paidWs.id, 'popular.example');
      const [rows] = await tx<{ n: number }[]>`
        select count(*)::int as n from private.free_audits where workspace_id = ${paidWs.id}`;
      expect(rows!.n).toBe(0);

      // Not for people outside the workspace, nor callable from the Data API.
      expect(await refusal(audit(fourth, paidWs.id, 'x.example'))).toMatchObject({ hint: 'not_member' });
      await expect(
        asUser(tx, paid, (as) => as`select private.claim_audit(${paidWs.id}, 'x.example')`),
      ).rejects.toThrow(/permission denied/);
    });
  });
});

describe('limits on projects and prompts (section 4.4, F8-08)', () => {
  it('refuses a sixth project on Agency Starter with the numbers for the upgrade prompt', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const member = await createUser(tx, 'member');
      const outsider = await createUser(tx, 'outsider');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'starter');
      await createWorkspace(tx, outsider, 'agency', 'Elsewhere');
      await tx`insert into public.members (workspace_id, user_id, role) values (${ws.id}, ${member.id}, 'member')`;
      const ids: string[] = [];
      for (let i = 1; i <= 5; i += 1) ids.push(await addProject(tx, owner, ws.id, `Client ${i}`));

      const sixth = await refusal(addProject(tx, owner, ws.id, 'Client 6'));
      expect(sixth).toEqual({
        hint: 'limit_projects',
        message: 'Project limit reached on Agency Starter',
        detail: { limit: 5, used: 5, plan: 'Agency Starter' },
      });
      // Everyone is bound: Members, and the service role the seed and the workers use.
      expect(await refusal(addProject(tx, member, ws.id, 'Client 6'))).toMatchObject({
        hint: 'limit_projects',
      });
      expect(
        await refusal(
          asService(
            tx,
            (sp) => sp`insert into public.projects (workspace_id, brand_name, market, language)
                       values (${ws.id}, 'Client 6', 'IN', 'en')`,
          ),
        ),
      ).toMatchObject({ hint: 'limit_projects' });
      // Someone outside meets row-level security, which says nothing about the limit.
      await expect(addProject(tx, outsider, ws.id, 'Sneaky')).rejects.toThrow(/row-level security/);

      // Pausing keeps the place; archiving frees it, and bringing the project back needs one.
      await asUser(tx, owner, (as) => as`update public.projects set status = 'paused' where id = ${ids[0]!}`);
      expect(await refusal(addProject(tx, owner, ws.id, 'Client 6'))).toMatchObject({
        hint: 'limit_projects',
      });
      await asUser(
        tx,
        owner,
        (as) => as`update public.projects set status = 'archived' where id = ${ids[1]!}`,
      );
      await addProject(tx, owner, ws.id, 'Client 6');
      expect(
        await refusal(
          asUser(tx, owner, (as) => as`update public.projects set status = 'active' where id = ${ids[1]!}`),
        ),
      ).toMatchObject({ hint: 'limit_projects' });
      // Changing anything else about an existing project is not adding one.
      await asUser(
        tx,
        owner,
        (as) => as`update public.projects set brand_name = 'Renamed' where id = ${ids[2]!}`,
      );
      expect(await usage(tx, owner, ws.id)).toMatchObject({ projects_limit: 5, projects_used: 5 });
    });
  });

  it('refuses a 101st prompt on Agency Starter, and the 100 go on being tracked (F8-08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'starter');
      const project = await addProject(tx, owner, ws.id, 'Corvana');
      // The 100 the plan allows, in one statement: each row's check sees the ones before it.
      await asUser(
        tx,
        owner,
        (as) => as`
          insert into public.prompts (workspace_id, project_id, text, intent, language, country, schedule)
          select ${ws.id}::uuid, ${project}::uuid, 'best crm for small business, question ' || n,
                 'discovery', 'en', 'IN', 'weekly'
          from generate_series(1, 100) n`,
      );

      expect(await refusal(addPrompt(tx, owner, ws.id, project, 'best crm in india'))).toEqual({
        hint: 'limit_prompts',
        message: 'Prompt limit reached on Agency Starter',
        detail: { limit: 100, used: 100, plan: 'Agency Starter' },
      });
      // Reaching the limit stops only additions: the 100 stay active and the workspace still tracks.
      expect(await tracks(tx, ws.id)).toBe(true);
      expect(await usage(tx, owner, ws.id)).toMatchObject({ prompts_limit: 100, prompts_used: 100 });
    });
  });

  it('counts the current versions of active prompts, so editing and pausing never cost a place', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'growth');
      await setLimits(tx, ws.id, { prompts: 2 });
      const project = await addProject(tx, owner, ws.id, 'Corvana');
      const first = await addPrompt(tx, owner, ws.id, project, 'best crm for small business in india');
      await addPrompt(tx, owner, ws.id, project, 'corvana vs pipeloop');
      expect(await refusal(addPrompt(tx, owner, ws.id, project, 'cheapest crm in india'))).toEqual({
        hint: 'limit_prompts',
        message: 'Prompt limit reached on Agency Growth',
        detail: { limit: 2, used: 2, plan: 'Agency Growth' },
      });

      // A new version takes the old one's place (F2-20).
      const [edited] = await asUser(
        tx,
        owner,
        (as) =>
          as<
            { id: string }[]
          >`select id from public.edit_prompt_text(${first}, 'best crm for startups in india', false)`,
      );
      expect(edited!.id).not.toBe(first);

      // Pausing frees a place; resuming needs one again.
      await asUser(
        tx,
        owner,
        (as) => as`update public.prompts set status = 'paused' where id = ${edited!.id}`,
      );
      await addPrompt(tx, owner, ws.id, project, 'cheapest crm in india');
      expect(
        await refusal(
          asUser(tx, owner, (as) => as`update public.prompts set status = 'active' where id = ${edited!.id}`),
        ),
      ).toMatchObject({ hint: 'limit_prompts' });
      // A paused prompt's new version stays paused, so editing it costs nothing either.
      await asUser(
        tx,
        owner,
        (as) => as`select public.edit_prompt_text(${edited!.id}, 'best crm for founders', false)`,
      );
      expect(await usage(tx, owner, ws.id)).toMatchObject({ prompts_limit: 2, prompts_used: 2 });
    });
  });

  it('allows daily prompts only up to the plan’s daily limit: none on Starter, 30 on Growth', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const starter = await createWorkspace(tx, owner, 'agency', 'Starter Agency', 'starter');
      const starterProject = await addProject(tx, owner, starter.id, 'Corvana');
      expect(
        await refusal(addPrompt(tx, owner, starter.id, starterProject, 'best crm in india', 'daily')),
      ).toEqual({
        hint: 'limit_daily_prompts',
        message: 'Daily prompt limit reached on Agency Starter',
        detail: { limit: 0, used: 0, plan: 'Agency Starter' },
      });
      const weekly = await addPrompt(tx, owner, starter.id, starterProject, 'best crm in india');
      expect(
        await refusal(
          asUser(tx, owner, (as) => as`update public.prompts set schedule = 'daily' where id = ${weekly}`),
        ),
      ).toMatchObject({ hint: 'limit_daily_prompts' });

      const growth = await createWorkspace(tx, owner, 'agency', 'Growth Agency', 'growth');
      await setLimits(tx, growth.id, { daily_prompts: 1 });
      const project = await addProject(tx, owner, growth.id, 'Halvora');
      await addPrompt(tx, owner, growth.id, project, 'best sunscreen in india', 'daily');
      const second = await addPrompt(tx, owner, growth.id, project, 'halvora reviews');
      expect(
        await refusal(
          asUser(tx, owner, (as) => as`update public.prompts set schedule = 'daily' where id = ${second}`),
        ),
      ).toMatchObject({ hint: 'limit_daily_prompts', detail: { limit: 1, used: 1, plan: 'Agency Growth' } });
      expect(await usage(tx, owner, growth.id)).toMatchObject({
        daily_prompts_limit: 1,
        daily_prompts_used: 1,
      });
    });
  });

  it('frees an archived project’s prompts, and brings them back only if they fit', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'growth');
      await setLimits(tx, ws.id, { prompts: 2 });
      const old = await addProject(tx, owner, ws.id, 'Old client');
      await addPrompt(tx, owner, ws.id, old, 'best crm in india');
      await addPrompt(tx, owner, ws.id, old, 'corvana pricing');
      await asUser(tx, owner, (as) => as`update public.projects set status = 'archived' where id = ${old}`);
      const current = await addProject(tx, owner, ws.id, 'New client');
      await addPrompt(tx, owner, ws.id, current, 'best sunscreen in india');
      expect(
        await refusal(
          asUser(tx, owner, (as) => as`update public.projects set status = 'active' where id = ${old}`),
        ),
      ).toMatchObject({
        hint: 'limit_prompts',
        detail: { limit: 2, used: 1, adding: 2, plan: 'Agency Growth' },
      });
    });
  });

  it('never stops what already runs when the limits fall below it (F8-08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'starter');
      const projects = [
        await addProject(tx, owner, ws.id, 'Corvana'),
        await addProject(tx, owner, ws.id, 'Halvora'),
      ];
      const prompt = await addPrompt(tx, owner, ws.id, projects[0]!, 'best crm in india');
      await setLimits(tx, ws.id, { projects: 1, prompts: 0 });

      const [counts] = await tx`
        select (select count(*)::int from public.projects where workspace_id = ${ws.id} and status = 'active') as projects,
               (select count(*)::int from public.prompts where workspace_id = ${ws.id} and status = 'active') as prompts`;
      expect(counts).toEqual({ projects: 2, prompts: 1 });
      expect(await tracks(tx, ws.id)).toBe(true);
      // Existing rows still change as before; only adding is refused.
      await asUser(
        tx,
        owner,
        (as) => as`select public.edit_prompt_text(${prompt}, 'best crm for startups', false)`,
      );
      await asUser(
        tx,
        owner,
        (as) => as`update public.projects set brand_name = 'Corvana CRM' where id = ${projects[0]!}`,
      );
      expect(await refusal(addProject(tx, owner, ws.id, 'Brindle'))).toMatchObject({
        hint: 'limit_projects',
      });
      expect(await usage(tx, owner, ws.id)).toMatchObject({
        projects_limit: 1,
        projects_used: 2,
        prompts_limit: 0,
        prompts_used: 1,
      });
    });
  });
});

describe('no plan, and the end of a trial or pilot (section 4.8)', () => {
  it('adds nothing to a workspace without a plan, and tracks nothing there', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'New Agency', null);
      expect(await refusal(addProject(tx, owner, ws.id, 'Corvana'))).toEqual({
        hint: 'no_plan',
        message: 'Choose a plan first',
      });
      expect(await tracks(tx, ws.id)).toBe(false);
      expect(await usage(tx, owner, ws.id)).toMatchObject({
        plan_id: null,
        projects_used: 0,
        audits_used: 0,
        period_start: null,
      });
    });
  });

  it('pauses tracking when a trial ends, keeps the data, and adds nothing until a plan is chosen', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner', { confirmed: true, domain: 'ended.test' });
      const ws = await createWorkspace(tx, owner, 'agency', 'Trial Agency', null);
      await asUser(tx, owner, (as) => as`select public.choose_plan(${ws.id}, 'trial')`);
      const project = await addProject(tx, owner, ws.id, 'Corvana');
      await addPrompt(tx, owner, ws.id, project, 'best crm in india');
      expect(await tracks(tx, ws.id)).toBe(true);

      await tx`update public.workspaces
               set plan_started_at = now() - interval '15 days', plan_ends_at = now() - interval '1 day'
               where id = ${ws.id}`;
      expect(await tracks(tx, ws.id)).toBe(false);
      expect(await refusal(addPrompt(tx, owner, ws.id, project, 'corvana reviews'))).toEqual({
        hint: 'plan_ended',
        message: '14-day trial has ended',
      });
      expect(
        await refusal(asDefiner(tx, owner, (sp) => sp`select private.claim_audit(${ws.id}, 'corvana.com')`)),
      ).toMatchObject({ hint: 'plan_ended' });
      const [kept] = await tx`
        select (select count(*)::int from public.projects where workspace_id = ${ws.id}) as projects,
               (select count(*)::int from public.prompts where workspace_id = ${ws.id}) as prompts`;
      expect(kept).toEqual({ projects: 1, prompts: 1 });
      expect(await usage(tx, owner, ws.id)).toMatchObject({
        plan_id: 'trial',
        ended: true,
        projects_used: 1,
      });
    });
  });

  it('tracks only on plans that track: not on Free', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const free = await createWorkspace(tx, owner, 'brand', 'Brindle', 'free');
      const paid = await createWorkspace(tx, owner, 'brand', 'Quillmark', 'brand');
      expect(await tracks(tx, free.id)).toBe(false);
      expect(await tracks(tx, paid.id)).toBe(true);
      expect(await refusal(addProject(tx, owner, free.id, 'Brindle'))).toMatchObject({
        hint: 'limit_projects',
        detail: { limit: 0, used: 0, plan: 'Free' },
      });
    });
  });
});

describe('plan_usage and the audit period', () => {
  it('shows a workspace’s plan and usage to its members only', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const member = await createUser(tx, 'member');
      const outsider = await createUser(tx, 'outsider');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'starter');
      await tx`insert into public.members (workspace_id, user_id, role) values (${ws.id}, ${member.id}, 'member')`;
      const project = await addProject(tx, owner, ws.id, 'Corvana');
      await addPrompt(tx, owner, ws.id, project, 'best crm in india');
      await tx`insert into public.usage_events (workspace_id, kind, quantity, cost_micros, source)
               values (${ws.id}, 'audit', 1, 0, ${`audit:${randomUUID()}`})`;
      expect(await usage(tx, member, ws.id)).toMatchObject({
        plan_id: 'starter',
        plan_name: 'Agency Starter',
        kind: 'paid',
        tracking: true,
        white_label: true,
        ended: false,
        projects_limit: 5,
        prompts_limit: 100,
        daily_prompts_limit: 0,
        audits_limit: 10,
        projects_used: 1,
        prompts_used: 1,
        daily_prompts_used: 0,
        audits_used: 1,
      });
      expect(await refusal(usage(tx, outsider, ws.id))).toMatchObject({ hint: 'not_member' });
      await expect(asAnon(tx, (as) => as`select * from public.plan_usage(${ws.id})`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('runs monthly from the day the plan started, the last day of shorter months included', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'starter');
      await tx`update public.workspaces set plan_started_at = '2026-01-31T10:00:00Z' where id = ${ws.id}`;
      const period = async (at: string) => {
        const [row] = await tx<{ period_start: Date; period_end: Date }[]>`
          select period_start, period_end from private.plan_period(${ws.id}, ${at}::timestamptz)`;
        return [row!.period_start.toISOString(), row!.period_end.toISOString()];
      };
      expect(await period('2026-01-31T10:00:00Z')).toEqual([
        '2026-01-31T10:00:00.000Z',
        '2026-02-28T10:00:00.000Z',
      ]);
      expect(await period('2026-02-28T12:00:00Z')).toEqual([
        '2026-02-28T10:00:00.000Z',
        '2026-03-31T10:00:00.000Z',
      ]);
      expect(await period('2026-03-15T00:00:00Z')).toEqual([
        '2026-02-28T10:00:00.000Z',
        '2026-03-31T10:00:00.000Z',
      ]);
      expect(await period('2026-12-16T00:00:00Z')).toEqual([
        '2026-11-30T10:00:00.000Z',
        '2026-12-31T10:00:00.000Z',
      ]);

      // A trial's or pilot's audits last its whole length.
      await tx`update public.workspaces
               set plan_id = 'pilot', plan_started_at = '2026-12-01T00:00:00Z', plan_ends_at = '2026-12-31T00:00:00Z'
               where id = ${ws.id}`;
      expect(await period('2026-12-16T00:00:00Z')).toEqual([
        '2026-12-01T00:00:00.000Z',
        '2026-12-31T00:00:00.000Z',
      ]);
    });
  });
});

describe('the founders’ workspace tools on /admin (section 4.6, Gate 2)', () => {
  /** A founder: a person listed in platform_admins. */
  async function founder(tx: Tx): Promise<TestUser> {
    const person = await createUser(tx, 'founder', { confirmed: true });
    await tx`insert into public.platform_admins (user_id) values (${person.id})`;
    return person;
  }

  const DAY = 86_400_000;
  const nowOf = (tx: Tx) => tx<{ now: Date }[]>`select now() as now`.then(([row]) => row!.now.getTime());

  const createPilot = (tx: Tx, user: TestUser, email: string, name = 'Northlight Digital', country = 'IN') =>
    asUser(
      tx,
      user,
      (as) => as<{ id: string }[]>`
        select public.admin_create_pilot_workspace(${email}, ${name}, ${country}) as id`,
    ).then(([row]) => row!.id);

  const setPlan = (
    tx: Tx,
    user: TestUser,
    workspaceId: string,
    planId: string,
    days: number | null = null,
    limits: unknown = null,
  ) =>
    asUser(
      tx,
      user,
      (as) => as`select plan_id, plan_started_at, plan_ends_at, custom_limits
                 from public.admin_set_plan(${workspaceId}, ${planId}, ${days},
                                            ${limits === null ? null : as.json(limits as never)})`,
    ).then(([row]) => row!);

  const extend = (tx: Tx, user: TestUser, workspaceId: string, days: number) =>
    asUser(
      tx,
      user,
      (as) => as<{ plan_ends_at: Date }[]>`
        select plan_ends_at from public.admin_extend_plan(${workspaceId}, ${days})`,
    ).then(([row]) => row!.plan_ends_at.getTime());

  it('sets up a pilot workspace with 3 client projects and white-label for a confirmed account', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const us = await founder(tx);
      const owner = await createUser(tx, 'agency', { confirmed: true, domain: 'northlight.example' });
      const id = await createPilot(tx, us, ` ${owner.email.toUpperCase()} `, '  Northlight   Digital ', 'in');

      const [workspace] = await tx<
        { type: string; name: string; billing_country: string; plan_id: string; days: number }[]
      >`
        select type, name, billing_country, plan_id,
               extract(epoch from plan_ends_at - plan_started_at)::integer / 86400 as days
        from public.workspaces where id = ${id}`;
      expect(workspace).toEqual({
        type: 'agency',
        name: 'Northlight Digital',
        billing_country: 'IN',
        plan_id: 'pilot',
        days: 30,
      });
      // The Owner sees it when they sign in, with the pilot's terms.
      expect(
        await asUser(
          tx,
          owner,
          (as) => as`select id, role from public.workspaces w join public.members m
                                           on m.workspace_id = w.id where m.user_id = ${owner.id}`,
        ),
      ).toEqual([{ id, role: 'owner' }]);
      expect(await usage(tx, owner, id)).toMatchObject({
        plan_id: 'pilot',
        kind: 'pilot',
        white_label: true,
        tracking: true,
        ended: false,
        projects_limit: 3,
        prompts_limit: 100,
        audits_limit: 10,
      });
      for (const name of ['Corvana', 'Plum', 'Brindle']) await addProject(tx, owner, id, name);
      expect(await refusal(addProject(tx, owner, id, 'Halvora'))).toMatchObject({ hint: 'limit_projects' });
      // The log says who did it: the founder set up the pilot, then added its Owner.
      expect(
        await tx`select action, actor_id, entity_id from public.audit_log where workspace_id = ${id} order by id`,
      ).toEqual([
        { action: 'pilot.created', actor_id: us.id, entity_id: id },
        { action: 'member.added', actor_id: us.id, entity_id: owner.id },
      ]);
    });
  });

  it('refuses an address without a confirmed account, and anyone but the founders', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const us = await founder(tx);
      const unconfirmed = await createUser(tx, 'unconfirmed');
      const owner = await createUser(tx, 'agency', { confirmed: true });
      const customer = await createUser(tx, 'customer', { confirmed: true });
      const name = `Never Made ${randomUUID().slice(0, 8)}`;
      for (const email of [unconfirmed.email, 'nobody@nowhere.example', '']) {
        expect(await refusal(createPilot(tx, us, email, name))).toMatchObject({ hint: 'owner_unknown' });
      }
      expect(await refusal(createPilot(tx, us, owner.email, ' '))).toMatchObject({ hint: 'invalid_name' });
      expect(await refusal(createPilot(tx, us, owner.email, name, 'India'))).toMatchObject({
        hint: 'invalid_country',
      });
      expect(await refusal(createPilot(tx, customer, owner.email, name))).toMatchObject({
        hint: 'not_founder',
      });
      await expect(
        asAnon(tx, (as) => as`select public.admin_create_pilot_workspace(${owner.email}, 'X', 'IN')`),
      ).rejects.toThrow(/permission denied/);
      expect(await tx`select id from public.workspaces where name = ${name}`).toEqual([]);
    });
  });

  it('changes a plan by hand, with a deal’s own limits, and extends a trial or pilot', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const us = await founder(tx);
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Lakeview Media', 'starter');
      const now = await nowOf(tx);

      // An Agency Scale deal: 1,200 prompts and audits not limited, over the plan's own.
      expect(await setPlan(tx, us, ws.id, 'scale', null, { prompts: 1200, audits: null })).toMatchObject({
        plan_id: 'scale',
        plan_ends_at: null,
        custom_limits: { prompts: 1200, audits: null },
      });
      expect(await usage(tx, owner, ws.id)).toMatchObject({
        projects_limit: 40,
        prompts_limit: 1200,
        audits_limit: null,
      });

      // Back to a trial: 14 days from today, the deal's limits gone; then 7 days longer.
      const trial = await setPlan(tx, us, ws.id, 'trial');
      expect(trial).toMatchObject({ plan_id: 'trial', custom_limits: null });
      expect((trial.plan_ends_at as Date).getTime() - now).toBe(14 * DAY);
      expect(await extend(tx, us, ws.id, 7)).toBe(now + 21 * DAY);
      // Once it has ended, an extension counts from today and tracking starts again (section 4.8).
      await tx`update public.workspaces set plan_ends_at = now() - interval '3 days' where id = ${ws.id}`;
      expect(await tracks(tx, ws.id)).toBe(false);
      expect(await extend(tx, us, ws.id, 14)).toBe(now + 14 * DAY);
      expect(await tracks(tx, ws.id)).toBe(true);
      // A pilot of its own length.
      expect(((await setPlan(tx, us, ws.id, 'pilot', 45)).plan_ends_at as Date).getTime() - now).toBe(
        45 * DAY,
      );

      expect(
        await tx`select action, details ->> 'plan' as plan from public.audit_log
                 where workspace_id = ${ws.id} and actor_id = ${us.id} order by id`,
      ).toEqual([
        { action: 'plan.set_by_founders', plan: 'scale' },
        { action: 'plan.set_by_founders', plan: 'trial' },
        { action: 'plan.extended', plan: 'trial' },
        { action: 'plan.extended', plan: 'trial' },
        { action: 'plan.set_by_founders', plan: 'pilot' },
      ]);
    });
  });

  it('refuses a plan the workspace cannot have, days or limits that make no sense, and non-founders', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const us = await founder(tx);
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Lakeview Media', 'starter');
      const brand = await createWorkspace(tx, owner, 'brand', 'Plum', 'brand');
      const hint = async (work: Promise<unknown>) => (await refusal(work)).hint;

      expect(await hint(setPlan(tx, us, ws.id, 'brand'))).toBe('plan_unavailable');
      expect(await hint(setPlan(tx, us, brand.id, 'pilot'))).toBe('plan_unavailable');
      expect(await hint(setPlan(tx, us, ws.id, 'nope'))).toBe('plan_unavailable');
      expect(await hint(setPlan(tx, us, ws.id, 'starter', 30))).toBe('invalid_days');
      expect(await hint(setPlan(tx, us, ws.id, 'trial', 0))).toBe('invalid_days');
      for (const limits of [{ seats: 3 }, { prompts: -1 }, { prompts: 1.5 }, { prompts: '10' }, [1]]) {
        expect(await hint(setPlan(tx, us, ws.id, 'scale', null, limits))).toBe('invalid_limits');
      }
      expect(await hint(setPlan(tx, us, randomUUID(), 'starter'))).toBe('workspace_not_found');
      expect(await hint(extend(tx, us, ws.id, 14))).toBe('plan_has_no_end');
      expect(await hint(extend(tx, us, ws.id, 0))).toBe('invalid_days');
      expect(await hint(setPlan(tx, owner, ws.id, 'scale'))).toBe('not_founder');
      expect(await hint(extend(tx, owner, ws.id, 14))).toBe('not_founder');
      const [row] = await tx`select plan_id, custom_limits from public.workspaces where id = ${ws.id}`;
      expect(row).toEqual({ plan_id: 'starter', custom_limits: null });
    });
  });

  it('shows the founders every workspace with its Owner and usage, and no one else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const us = await founder(tx);
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'starter');
      await addProject(tx, owner, ws.id, 'Corvana');
      const rows = await asUser(
        tx,
        us,
        (as) => as`select * from public.admin_workspaces() where id = ${ws.id}`,
      );
      expect(rows).toEqual([
        expect.objectContaining({
          name: 'Northlight Digital',
          type: 'agency',
          status: 'active',
          owner_email: owner.email,
          plan_id: 'starter',
          plan_name: 'Agency Starter',
          projects_limit: 5,
          projects_used: 1,
          prompts_used: 0,
          audits_used: 0,
          custom_limits: null,
        }),
      ]);
      expect(
        await refusal(asUser(tx, owner, (as) => as`select * from public.admin_workspaces()`)),
      ).toMatchObject({
        hint: 'not_founder',
      });
      await expect(asAnon(tx, (as) => as`select * from public.admin_workspaces()`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });

  it('shows the founders each active project’s tracked prompts, weekly and daily, and no one else (step 08)', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const us = await founder(tx);
      const owner = await createUser(tx, 'owner', { confirmed: true, domain: 'volume.test' });
      const ws = await createWorkspace(tx, owner, 'agency', 'Fernhill Growth Partners', 'growth');
      const ledgerline = await addProject(tx, owner, ws.id, 'Ledgerline');
      await addPrompt(tx, owner, ws.id, ledgerline, 'best accounting software for retailers in india');
      await addPrompt(tx, owner, ws.id, ledgerline, 'gst billing software for clinics');
      await addPrompt(tx, owner, ws.id, ledgerline, 'accounting software for restaurants', 'daily');
      // A paused prompt and a paused project are not checked, so they plan nothing.
      const paused = await addPrompt(tx, owner, ws.id, ledgerline, 'tally alternatives');
      await tx`update public.prompts set status = 'paused' where id = ${paused}`;
      const resting = await addProject(tx, owner, ws.id, 'Bookwise');
      await addPrompt(tx, owner, ws.id, resting, 'bookwise reviews');
      await tx`update public.projects set status = 'paused' where id = ${resting}`;
      const empty = await addProject(tx, owner, ws.id, 'Taxly');

      // A trial that has ended keeps its prompts but tracks nothing.
      const trialOwner = await createUser(tx, 'owner', { confirmed: true, domain: 'lapsed.test' });
      const trial = await createWorkspace(tx, trialOwner, 'agency', 'Lapsed Agency', null);
      await asUser(tx, trialOwner, (as) => as`select public.choose_plan(${trial.id}, 'trial')`);
      const lapsed = await addProject(tx, trialOwner, trial.id, 'Corvana');
      await addPrompt(tx, trialOwner, trial.id, lapsed, 'best crm in india');
      await tx`update public.workspaces
               set plan_started_at = now() - interval '15 days', plan_ends_at = now() - interval '1 day'
               where id = ${trial.id}`;

      const rows = await asUser(
        tx,
        us,
        (as) => as`
          select workspace_name, workspace_type::text, plan_name, tracking, project_id, project_name,
                 weekly_prompts, daily_prompts
          from public.admin_tracking_volume()
          where workspace_id in (${ws.id}, ${trial.id})`,
      );
      const growth = {
        workspace_name: 'Fernhill Growth Partners',
        workspace_type: 'agency',
        plan_name: 'Agency Growth',
      };
      expect(rows).toEqual([
        {
          ...growth,
          tracking: true,
          project_id: ledgerline,
          project_name: 'Ledgerline',
          weekly_prompts: 2,
          daily_prompts: 1,
        },
        {
          ...growth,
          tracking: true,
          project_id: empty,
          project_name: 'Taxly',
          weekly_prompts: 0,
          daily_prompts: 0,
        },
        {
          workspace_name: 'Lapsed Agency',
          workspace_type: 'agency',
          plan_name: '14-day trial',
          tracking: false,
          project_id: lapsed,
          project_name: 'Corvana',
          weekly_prompts: 1,
          daily_prompts: 0,
        },
      ]);
      expect(
        await refusal(asUser(tx, owner, (as) => as`select * from public.admin_tracking_volume()`)),
      ).toMatchObject({ hint: 'not_founder' });
      await expect(asAnon(tx, (as) => as`select * from public.admin_tracking_volume()`)).rejects.toThrow(
        /permission denied/,
      );
    });
  });
});

describe('a downgrade (step 08 section 4.3, decision S08-08)', () => {
  const promptAt = (
    tx: Tx,
    workspaceId: string,
    projectId: string,
    text: string,
    createdAt: string,
    schedule: 'weekly' | 'daily' = 'weekly',
    rank: number | null = null,
  ) =>
    tx<{ id: string }[]>`
      insert into public.prompts
        (workspace_id, project_id, text, intent, language, country, schedule, priority_rank, created_at)
      values (${workspaceId}, ${projectId}, ${text}, 'discovery', 'en', 'IN', ${schedule}, ${rank}, ${createdAt})
      returning id`.then(([row]) => row!.id);

  const states = (tx: Tx, workspaceId: string) =>
    tx<{ id: string; status: string; schedule: string }[]>`
      select id, status::text, schedule::text from public.prompts where workspace_id = ${workspaceId}`.then(
      (rows) => Object.fromEntries(rows.map((row) => [row.id, `${row.status} ${row.schedule}`])),
    );

  it('pauses the lowest-priority prompts over the new plan’s limit and makes daily ones weekly, keeping history', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'owner');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'growth');
      const project = await addProject(tx, owner, ws.id, 'Corvana');
      const a = await promptAt(
        tx,
        ws.id,
        project,
        'best crm for small business in india',
        '2026-11-01T00:00:00Z',
      );
      const b = await promptAt(
        tx,
        ws.id,
        project,
        'crm with whatsapp integration',
        '2026-11-02T00:00:00Z',
        'daily',
      );
      const c = await promptAt(
        tx,
        ws.id,
        project,
        'corvana vs pipeloop',
        '2026-11-05T00:00:00Z',
        'weekly',
        1,
      );
      const d = await promptAt(
        tx,
        ws.id,
        project,
        'crm under 1000 a month',
        '2026-11-03T00:00:00Z',
        'daily',
        2,
      );
      const e = await promptAt(tx, ws.id, project, 'cheapest crm in india', '2026-11-04T00:00:00Z');

      // Limits lowered by hand on the same plan stop nothing (S07-02).
      await setLimits(tx, ws.id, { prompts: 3, daily_prompts: 1 });
      expect(await states(tx, ws.id)).toEqual({
        [a]: 'active weekly',
        [b]: 'active daily',
        [c]: 'active weekly',
        [d]: 'active daily',
        [e]: 'active weekly',
      });

      // Moving to Agency Starter (no daily prompts) with a deal's 3 prompts: both daily prompts go
      // weekly, then the ranked prompts and the oldest stay; the newest unranked ones pause.
      await tx`update public.workspaces set plan_id = 'starter', custom_limits = ${tx.json({ prompts: 3 })}
               where id = ${ws.id}`;
      expect(await states(tx, ws.id)).toEqual({
        [a]: 'active weekly',
        [b]: 'paused weekly',
        [c]: 'active weekly',
        [d]: 'active weekly',
        [e]: 'paused weekly',
      });
      expect(await usage(tx, owner, ws.id)).toMatchObject({ prompts_used: 3, daily_prompts_used: 0 });
      const [entry] = await tx<{ action: string; details: Record<string, unknown> }[]>`
        select action, details from public.audit_log
        where workspace_id = ${ws.id} and action = 'plan.prompts_fitted'`;
      expect(entry).toEqual({
        action: 'plan.prompts_fitted',
        details: {
          plan: 'starter',
          prompts_limit: 3,
          daily_prompts_limit: 0,
          paused: [b, e].sort(),
          projects_paused: [],
          made_weekly: [b, d].sort(),
        },
      });
      // Nothing is deleted, and an upgrade resumes nothing by itself.
      await tx`update public.workspaces set plan_id = 'growth', custom_limits = null where id = ${ws.id}`;
      expect(Object.keys(await states(tx, ws.id))).toHaveLength(5);
      expect(await states(tx, ws.id)).toMatchObject({ [b]: 'paused weekly', [e]: 'paused weekly' });
      const [count] = await tx<{ entries: number }[]>`
        select count(*)::int as entries from public.audit_log
        where workspace_id = ${ws.id} and action = 'plan.prompts_fitted'`;
      expect(count).toEqual({ entries: 1 });
    });
  });

  it('pauses a project whose prompts all paused, and wakes it when one of them runs again', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const owner = await createUser(tx, 'priya');
      const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital', 'growth');
      const corvana = await addProject(tx, owner, ws.id, 'Corvana');
      const halvex = await addProject(tx, owner, ws.id, 'Halvex');
      const empty = await addProject(tx, owner, ws.id, 'Not set up yet');
      const first = await promptAt(tx, ws.id, corvana, 'best crm in india', '2026-11-01T00:00:00Z');
      const later = await promptAt(tx, ws.id, halvex, 'best running shoes', '2026-11-02T00:00:00Z');
      const statuses = async () =>
        Object.fromEntries(
          (
            await tx<{ id: string; status: string }[]>`
              select id, status from public.projects where workspace_id = ${ws.id}`
          ).map(({ id, status }) => [id, status]),
        );

      await tx`update public.workspaces set plan_id = 'starter', custom_limits = ${tx.json({ prompts: 1 })}
               where id = ${ws.id}`;
      expect(await states(tx, ws.id)).toEqual({ [first]: 'active weekly', [later]: 'paused weekly' });
      // One that never had a prompt is as it was.
      expect(await statuses()).toEqual({ [corvana]: 'active', [halvex]: 'paused', [empty]: 'active' });
      const [entry] = await tx<{ details: Record<string, unknown> }[]>`
        select details from public.audit_log
        where workspace_id = ${ws.id} and action = 'plan.prompts_fitted'`;
      expect(entry?.details).toMatchObject({ paused: [later], projects_paused: [halvex] });

      await setLimits(tx, ws.id, { prompts: 5 });
      expect((await statuses())[halvex]).toBe('paused');
      await asUser(tx, owner, (as) => as`update public.prompts set status = 'active' where id = ${later}`);
      expect((await statuses())[halvex]).toBe('active');
    });
  });
});
