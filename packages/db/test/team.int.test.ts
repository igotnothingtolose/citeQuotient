import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import {
  DATABASE_URL,
  asAnon,
  asUser,
  createUser,
  createWorkspace,
  inRolledBackTransaction,
  type Tx,
} from './support';

const sql = postgres(DATABASE_URL, { max: 1, onnotice: () => undefined });
afterAll(() => sql.end());

interface TeamRow {
  user_id: string;
  email: string;
  full_name: string | null;
  role: string;
  status: string;
}

const listTeam = (tx: Tx, workspaceId: string) =>
  tx<
    TeamRow[]
  >`select user_id, email, full_name, role, status from public.list_workspace_members(${workspaceId})`;

async function team(tx: Tx) {
  const owner = await createUser(tx, 'owner');
  const admin = await createUser(tx, 'admin');
  const member = await createUser(tx, 'member');
  await tx`update auth.users set raw_user_meta_data = ${tx.json({ full_name: ' Asha Rao ' })} where id = ${owner.id}`;
  await tx`update auth.users set raw_user_meta_data = ${tx.json({ name: 'Ravi Menon' })} where id = ${admin.id}`;
  const ws = await createWorkspace(tx, owner, 'agency', 'Northlight Digital');
  // They join one after the other: inside one transaction now() is the same for every row, and the
  // list orders people who joined at the same moment by their random user ids.
  await tx`insert into public.members (workspace_id, user_id, role, created_at) values
    (${ws.id}, ${admin.id}, 'admin', now() + interval '1 minute'),
    (${ws.id}, ${member.id}, 'member', now() + interval '2 minutes')`;
  return { owner, admin, member, ws };
}

describe('list_workspace_members: the Team page (SP-04, decision S03-18)', () => {
  it('gives Owners and Admins everyone in the workspace, Owner first, with names and addresses', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, admin, member, ws } = await team(tx);
      const expected = [
        { user_id: owner.id, email: owner.email, full_name: 'Asha Rao', role: 'owner', status: 'active' },
        { user_id: admin.id, email: admin.email, full_name: 'Ravi Menon', role: 'admin', status: 'active' },
        { user_id: member.id, email: member.email, full_name: null, role: 'member', status: 'active' },
      ];
      expect(await asUser(tx, owner, (as) => listTeam(as, ws.id))).toEqual(expected);
      expect(await asUser(tx, admin, (as) => listTeam(as, ws.id))).toEqual(expected);
    });
  });

  it('refuses Members, outsiders and the anonymous key alike, naming nothing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { member, ws } = await team(tx);
      const outsider = await createUser(tx, 'outsider');
      await createWorkspace(tx, outsider, 'brand', 'Brindle Pet Foods');
      for (const person of [member, outsider]) {
        await expect(asUser(tx, person, (as) => listTeam(as, ws.id))).rejects.toThrow(
          /Only Owners and Admins can see the team/,
        );
      }
      await expect(asAnon(tx, (as) => listTeam(as, ws.id))).rejects.toThrow(/permission denied/);
    });
  });

  it('includes suspended people, with their state', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, member, ws } = await team(tx);
      await tx`update public.members set status = 'suspended' where user_id = ${member.id}`;
      const rows = await asUser(tx, owner, (as) => listTeam(as, ws.id));
      expect(rows.find((row) => row.user_id === member.id)?.status).toBe('suspended');
    });
  });
});

describe('workspace_people: who a fix can be given to (step 12, F5-09)', () => {
  const listPeople = (tx: Tx, workspaceId: string) =>
    tx<{ user_id: string; name: string }[]>`
      select user_id, name from public.workspace_people(${workspaceId})`;

  it('gives every member the names of the people who are in the workspace, and nothing else', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, admin, member, ws } = await team(tx);
      const expected = [
        { user_id: owner.id, name: 'Asha Rao' },
        { user_id: admin.id, name: 'Ravi Menon' },
        // Somebody without a name goes by the part of their email before the @, never the whole of it.
        { user_id: member.id, name: member.email.toLowerCase().split('@')[0] },
      ];
      for (const person of [owner, admin, member]) {
        const people = await asUser(tx, person, (as) => listPeople(as, ws.id));
        expect(people).toHaveLength(3);
        expect(people).toEqual(expect.arrayContaining(expected));
      }
    });
  });

  it('leaves out a suspended person, and refuses one', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { owner, member, ws } = await team(tx);
      await tx`update public.members set status = 'suspended' where user_id = ${member.id}`;
      const people = await asUser(tx, owner, (as) => listPeople(as, ws.id));
      expect(people.map((person) => person.user_id)).not.toContain(member.id);
      await expect(asUser(tx, member, (as) => listPeople(as, ws.id))).rejects.toThrow(/Only its members/);
    });
  });

  it('refuses outsiders and the anonymous key, naming nothing', async () => {
    await inRolledBackTransaction(sql, async (tx) => {
      const { ws } = await team(tx);
      const outsider = await createUser(tx, 'outsider');
      await createWorkspace(tx, outsider, 'brand', 'Brindle Pet Foods');
      await expect(asUser(tx, outsider, (as) => listPeople(as, ws.id))).rejects.toThrow(/Only its members/);
      await expect(asAnon(tx, (as) => listPeople(as, ws.id))).rejects.toThrow(/permission denied/);
    });
  });
});
