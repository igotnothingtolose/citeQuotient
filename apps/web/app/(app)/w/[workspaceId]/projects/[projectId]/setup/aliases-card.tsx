import type { NameItem } from '../../../../../../../lib/workspaces/aliases';
import { NamesEditor } from './names-editor';

/**
 * The prototype's Aliases card (Project setup): the names that count as the client. Adding or
 * removing one marks every prompt branded or not again (F2-03); a prompt that moves leaves or joins
 * the headline numbers at its next check, where the chart marks the restart.
 */
export function AliasesCard({
  workspaceId,
  projectId,
  brandId,
  brandName,
  names,
}: {
  workspaceId: string;
  projectId: string;
  brandId: string;
  brandName: string;
  names: readonly NameItem[];
}) {
  return (
    <div className="card" id="aliases">
      <div className="card-h">
        <div className="t">
          <h3>Aliases</h3>
          <p>Names that count as the brand. A prompt containing one is branded.</p>
        </div>
      </div>
      <NamesEditor
        workspaceId={workspaceId}
        projectId={projectId}
        brandId={brandId}
        brandName={brandName}
        names={names}
      />
      <p className="small muted mt8">
        Adding an alias re-marks every prompt. If one becomes branded, the headline series restart from its
        next check, marked on the chart. Past answers are matched again with the new names.
      </p>
    </div>
  );
}
