import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { Empty, PageHead } from '../../../shell/parts';

export const metadata: Metadata = { title: 'Audits' };

/** Instant audits of a prospect's domain (F1, a later step). Agencies only, as in the prototype. */
export default async function AuditsPage(props: PageProps<'/w/[workspaceId]/audits'>) {
  const { workspaceId } = await props.params;
  const { workspace } = await requireWorkspace(workspaceId, `/w/${workspaceId}/audits`);
  if (workspace.type !== 'agency') notFound();
  return (
    <div className="wrap">
      <PageHead title="Audits" sub="Instant audits of a prospect’s domain, to open a conversation." />
      <div className="card">
        <Empty title="No audits yet">
          An audit shows how AI answer engines talk about any domain in a few minutes. Audits arrive soon;
          each one you run will be listed here with its report.
        </Empty>
      </div>
    </div>
  );
}
