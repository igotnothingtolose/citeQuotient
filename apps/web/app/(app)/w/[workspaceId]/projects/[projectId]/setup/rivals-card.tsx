'use client';

import { useId, useState } from 'react';
import type { ProductItem, RivalItem, RivalSite } from '../../../../../../../lib/workspaces/rivals';
import { MAX_RIVALS, UNREACHABLE } from '../../../../../../../lib/workspaces/wizard';
import { addRivalSiteAction, removeBrandAction, removeRivalSiteAction } from '../../../../../actions';
import { ConfirmButton } from '../../../../../shell/dialog';
import { Icon } from '../../../../../shell/icons';
import { NewRivalPanel, RivalSiteForm, useNewRival, type CheckedSite } from '../../../../../shell/new-rival';
import { Outcome } from '../../../../../shell/parts';
import type { FormState } from '../../../../../states';
import { NamesEditor } from './names-editor';

export interface Shared {
  readonly workspaceId: string;
  readonly projectId: string;
  /** Websites a rival cannot be given, with why. */
  readonly taken: Readonly<Record<string, string>>;
  /** Says under the list how a change went: the row it was made on may be gone. */
  readonly report: (state: FormState) => void;
}

const siteWords = (site: RivalSite): string =>
  site.product_path ? `${site.domain} · product page ${site.product_path}` : site.domain;

/** A rival's websites: each checked before it was saved, and a way to add or remove one. */
function Websites({ rival, shared }: { rival: RivalItem; shared: Shared }) {
  const { workspaceId, taken, report } = shared;
  /** A fresh form after each website added. */
  const [form, setForm] = useState(0);
  const [removing, setRemoving] = useState(false);
  const change = async (run: () => Promise<FormState>): Promise<boolean> => {
    const result = await run().catch((): FormState => ({ error: UNREACHABLE }));
    report(result);
    return result.notice !== undefined;
  };
  const add = async ({ requestId }: CheckedSite) => {
    if (await change(() => addRivalSiteAction(workspaceId, rival.id, requestId)))
      setForm((count) => count + 1);
  };
  const remove = async (site: RivalSite) => {
    setRemoving(true);
    await change(() => removeRivalSiteAction(workspaceId, site.id));
    setRemoving(false);
  };
  return (
    <div className="mt16">
      <div className="small strong">Website</div>
      {rival.sites.map((site) => (
        <div key={site.id} className="row between nowrap alias-row">
          <span className="small">{siteWords(site)}</span>
          <button
            type="button"
            className="iconbtn"
            aria-label={`Remove ${site.domain}`}
            disabled={removing}
            onClick={() => void remove(site)}
          >
            <Icon name="x" size={16} />
          </button>
        </div>
      ))}
      <RivalSiteForm
        key={form}
        workspaceId={workspaceId}
        label={`Website of ${rival.name}`}
        taken={taken}
        onAsked={() => report({})}
        onAccepted={(checked) => void add(checked)}
      />
    </div>
  );
}

/** A rival, or a product kept apart from a brand: its names, and its editor behind "Edit". */
export function BrandRow({
  brand,
  rival,
  shared,
}: {
  brand: ProductItem;
  /** The rival itself; null for a product, which has no website of its own. */
  rival: RivalItem | null;
  shared: Shared;
}) {
  const { workspaceId, projectId, report } = shared;
  const [open, setOpen] = useState(false);
  const id = useId();
  const products = rival?.products ?? [];
  // The row goes with the brand, so the card says how it went.
  const remove = async (previous: FormState, formData: FormData): Promise<FormState> => {
    const result = await removeBrandAction(previous, formData);
    if (result.notice) report(result);
    return result;
  };
  return (
    <>
      <div className="alias-row" style={rival ? undefined : { paddingLeft: 18 }}>
        <div className="row between nowrap">
          <span>
            <b>{brand.name}</b>{' '}
            <span className="small muted">
              {rival ? rival.sites.map(siteWords).join(', ') || 'No website yet' : 'Kept apart'}
            </span>
          </span>
          <button
            type="button"
            className="btn sm ghost"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
          >
            {open ? 'Close' : 'Edit'}
            <span className="sr"> {brand.name}</span>
          </button>
        </div>
        <div className="small muted">{brand.names.map((item) => item.name).join(' · ')}</div>
        {open ? (
          <div className="callout mt8" id={id}>
            <div className="small strong">Names that count as {brand.name}</div>
            <NamesEditor
              workspaceId={workspaceId}
              projectId={projectId}
              brandId={brand.id}
              brandName={brand.name}
              names={brand.names}
            />
            {rival ? <Websites rival={rival} shared={shared} /> : null}
            <div className="mt16">
              <ConfirmButton
                action={remove}
                fields={{ workspaceId, projectId, brandId: brand.id }}
                label={`Remove ${brand.name}`}
                className="btn sm danger"
                title={`Remove ${brand.name}?`}
                text={
                  rival
                    ? `Its gaps and head-to-head leave every week, past ones included, and its ${
                        products.length > 0
                          ? `names, website and products (${products.map((product) => product.name).join(', ')})`
                          : 'names and website'
                      } go with it. The stored answers stay, so adding it again brings its history back.`
                    : 'It stops counting as a brand of its own, past weeks included. The stored answers stay, so keeping it apart again brings its numbers back.'
                }
                confirm="Remove"
                danger
              />
            </div>
          </div>
        ) : null}
      </div>
      {products.map((product) => (
        <BrandRow key={product.id} brand={product} rival={null} shared={shared} />
      ))}
    </>
  );
}

/**
 * The prototype's Rivals card (Project setup; step 11): up to 5 rivals, each with its names and
 * website. A change has step 05 read the past answers again and step 06 recompute their weeks, and
 * the Competitors page marks the day the list changed (F4-09, F4-12).
 */
export function RivalsCard({
  workspaceId,
  projectId,
  rivals,
  taken,
  devanagari,
  updating,
}: {
  workspaceId: string;
  projectId: string;
  rivals: readonly RivalItem[];
  taken: Readonly<Record<string, string>>;
  /** Whether answers may be in Hindi, so Devanagari spellings are suggested. */
  devanagari: boolean;
  /** Past answers are being read again right now. */
  updating: boolean;
}) {
  const [state, setState] = useState<FormState>({});
  /** A fresh website form after each rival added, or not added after all. */
  const [form, setForm] = useState(0);
  const again = () => setForm((count) => count + 1);
  const rival = useNewRival({
    workspaceId,
    projectId,
    devanagari,
    onAdded: (notice) => {
      setState({ notice });
      again();
    },
  });
  const shared: Shared = { workspaceId, projectId, taken, report: setState };
  const imported = rivals.filter((item) => item.imported).length;
  const full = rivals.length - imported >= MAX_RIVALS;

  return (
    <div className="card" id="rivals">
      <div className="card-h">
        <div className="t">
          <h3>Rivals</h3>
          <p>Up to {MAX_RIVALS} per project, each with its own aliases.</p>
        </div>
      </div>
      {rivals.length > 0 ? (
        rivals.map((item) => <BrandRow key={item.id} brand={item} rival={item} shared={shared} />)
      ) : (
        <p className="small muted">
          No rivals yet. Answers are still read for every brand they name, so a rival added later has its
          history.
        </p>
      )}
      {full ? (
        <p className="small mt12">Projects track up to {MAX_RIVALS} rivals. Remove one to add another.</p>
      ) : (
        <RivalSiteForm
          key={form}
          workspaceId={workspaceId}
          label="New rival’s website"
          taken={taken}
          onAsked={() => setState({})}
          onAccepted={(checked) => rival.begin({ name: checked.site.name ?? '', checked })}
        />
      )}
      {rival.open ? (
        <NewRivalPanel
          rival={rival}
          onCancel={() => {
            rival.cancel();
            again();
          }}
        />
      ) : null}
      <Outcome state={state} />
      <p className="small muted mt8">
        Rivals are checked like your domain. Paths become product pages; social profiles are rejected. History
        is recomputed from stored answers{updating ? ', which is happening now' : ''}.
        {imported > 0
          ? ` ${imported} ${imported === 1 ? 'rival' : 'rivals'} came with imported data and ${imported === 1 ? 'does' : 'do'} not count toward the ${MAX_RIVALS}.`
          : null}
      </p>
    </div>
  );
}
