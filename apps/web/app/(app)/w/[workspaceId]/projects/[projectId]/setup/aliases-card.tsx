'use client';

import { useState } from 'react';
import type { NameItem } from '../../../../../../../lib/workspaces/aliases';
import type { ProductItem } from '../../../../../../../lib/workspaces/rivals';
import { Outcome } from '../../../../../shell/parts';
import type { FormState } from '../../../../../states';
import { NamesEditor } from './names-editor';
import { BrandRow } from './rivals-card';

/**
 * The prototype's Aliases card (Project setup): the names that count as the client. Adding or
 * removing one marks every prompt branded or not again (F2-03); a prompt that moves leaves or joins
 * the headline numbers at its next check, where the chart marks the restart. Under them, the
 * products kept apart from the client (step 11 section 4.5), whose names mark prompts too.
 */
export function AliasesCard({
  workspaceId,
  projectId,
  brandId,
  brandName,
  names,
  products,
}: {
  workspaceId: string;
  projectId: string;
  brandId: string;
  brandName: string;
  names: readonly NameItem[];
  products: readonly ProductItem[];
}) {
  const [state, setState] = useState<FormState>({});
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
      {products.length > 0 ? (
        <div className="mt16">
          <div className="small strong">Products of {brandName}, counted as brands of their own</div>
          {products.map((product) => (
            <BrandRow
              key={product.id}
              brand={product}
              rival={null}
              shared={{ workspaceId, projectId, taken: {}, report: setState }}
            />
          ))}
        </div>
      ) : null}
      <Outcome state={state} />
    </div>
  );
}
