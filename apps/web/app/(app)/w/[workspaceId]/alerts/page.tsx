import type { Metadata } from 'next';
import { requireWorkspace } from '../../../../../lib/workspaces/access';
import { Empty, PageHead } from '../../../shell/parts';

export const metadata: Metadata = { title: 'Alerts' };

export default async function AlertsPage(props: PageProps<'/w/[workspaceId]/alerts'>) {
  const { workspaceId } = await props.params;
  await requireWorkspace(workspaceId, `/w/${workspaceId}/alerts`);
  return (
    <div className="wrap">
      <PageHead title="Alerts" sub="Real changes and broken sources, as they happen." />
      <div className="card">
        <Empty title="No alerts">
          Alerts tell you by email or Slack when a number really changes, not when it moves within its normal
          swing. They start once tracking runs.
        </Empty>
      </div>
    </div>
  );
}
