import { SITE_LABEL_MIN_ANSWERS, formatCount } from '@cq/core';
import Link from 'next/link';
import { sourcesHref } from '../../../../../../../lib/sources/address';
import { citedWords } from '../../../../../../../lib/sources/gaps';
import { siteWords, type SiteOfAnswers } from '../../../../../../../lib/sources/reads';
import type { PageLine, ProfileInDoubt, SiteLine } from '../../../../../../../lib/sources/sites';
import { answersHref } from '../../../../../../../lib/tracking/filters';
import { Icon } from '../../../../../shell/icons';
import { Empty } from '../../../../../shell/parts';
import { PageAddress, type TabOf } from './gaps-tab';

/** "Cited sites by who they help": Missing, Shared and Unique sites, or unlabelled (F5-01, F5-02). */
export function SitesTab({
  tab,
  lines,
  profiles,
}: {
  tab: TabOf;
  lines: readonly SiteLine[];
  profiles: readonly ProfileInDoubt[];
}) {
  const { base, brand } = tab;
  return (
    <>
      <p className="secsub">
        For each site, the share of answers citing it that name {brand}: none is <b>Missing</b>, all is{' '}
        <b>Unique</b> (protect these), anything between is <b>Shared</b>. Sites cited in fewer than{' '}
        {SITE_LABEL_MIN_ANSWERS} answers stay unlabelled.
      </p>
      {lines.length === 0 ? (
        <div className="card">
          <Empty title="No sites cited">
            No answer of these 30 days cites a site other than {brand}’s and its rivals’.
          </Empty>
        </div>
      ) : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Site</th>
                <th className="r">Answers citing it</th>
                <th className="r">Prompts</th>
                <th className="r">Engines</th>
                <th>Share that name {brand}</th>
                <th>Label</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.site}>
                  <td>
                    <Link href={sourcesHref(base, { tab: 'sites', site: line.site })} className="strong">
                      {line.site}
                    </Link>
                  </td>
                  <td className="r num">
                    <Link href={answersHref(base, { site: line.site })}>{formatCount(line.answers)}</Link>
                  </td>
                  <td className="r num">{formatCount(line.prompts)}</td>
                  <td className="r num">{line.engines}</td>
                  <td>
                    <div className="row nowrap">
                      <span className="meter" style={{ width: 120, flex: 'none' }} aria-hidden="true">
                        <i style={{ width: `${line.percent}%` }} />
                      </span>
                      <span className="num">{line.share}</span>
                      <span className="small muted num">{line.naming}</span>
                    </div>
                  </td>
                  <td>
                    <span className={`pill ${line.pill}`}>{line.label}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="small muted mt12">
        Is a site here {brand}’s own, or a rival’s? Say so under{' '}
        <Link href={`${base}/setup#domain-labels`}>Domain labels</Link>, and past and new answers count it as
        that.
      </p>
      {profiles.length === 0 ? null : (
        <div className="card mt16">
          <div className="card-h">
            <div className="t">
              <h3>Business profiles that may be a tracked brand’s</h3>
              <p>
                Google lists these businesses under names close to a brand of yours. Nobody is sure they are
                the same, so they count for no brand.
              </p>
            </div>
          </div>
          <div className="tblwrap bare">
            <table className="tbl">
              <thead>
                <tr>
                  <th>Business profile</th>
                  <th>May be</th>
                  <th className="r">Answers citing it</th>
                </tr>
              </thead>
              <tbody>
                {profiles.map((profile) => (
                  <tr key={profile.site}>
                    <td>
                      <b>{profile.name}</b>
                    </td>
                    <td>{profile.brands}</td>
                    <td className="r num">
                      <Link href={answersHref(base, { site: profile.site })}>
                        {formatCount(profile.answers)}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted mt12">
            If one is, add the business’s name to that brand’s names in{' '}
            <Link href={`${base}/setup#aliases`}>Project setup</Link>: past and new answers then count the
            profile as the brand’s.
          </p>
        </div>
      )}
    </>
  );
}

/** The pages of one site that answers cite, with what reading each found (F5-01, F5-05). */
export function SitePages({
  tab,
  site,
  counted,
  pages,
}: {
  tab: TabOf;
  site: string;
  /** The site as it was counted; undefined once no answer cites it. */
  counted: SiteOfAnswers | undefined;
  pages: readonly PageLine[];
}) {
  const { base } = tab;
  return (
    <>
      <p className="small mb12">
        <Link href={sourcesHref(base, { tab: 'sites' })}>
          <Icon name="arrowl" size={14} /> All cited sites
        </Link>
      </p>
      <h2 className="sec">Pages cited on {siteWords(site)}</h2>
      <p className="secsub">
        {counted ? (
          <>
            Cited in <Link href={answersHref(base, { site })}>{citedWords(counted)}</Link>. An answer that
            cites two pages of a site counts once for the site and once for each page.
          </>
        ) : (
          'No answer of these 30 days cites this site.'
        )}
      </p>
      {pages.length === 0 ? null : (
        <div className="tblwrap">
          <table className="tbl">
            <thead>
              <tr>
                <th>Page</th>
                <th className="r">Answers citing it</th>
                <th className="r">Prompts</th>
                <th className="r">Engines</th>
                <th>What it says</th>
              </tr>
            </thead>
            <tbody>
              {pages.map((page) => (
                <tr key={page.id}>
                  <td style={{ minWidth: 240 }}>
                    {page.title === null ? null : (
                      <div>
                        <b>{page.title}</b>
                      </div>
                    )}
                    <PageAddress url={page.url} address={page.address} />
                  </td>
                  <td className="r num">
                    <Link href={answersHref(base, { source: page.id })}>{formatCount(page.answers)}</Link>
                  </td>
                  <td className="r num">{formatCount(page.prompts)}</td>
                  <td className="r num">{page.engines}</td>
                  <td>
                    <span className={`pill ${page.pill}`}>{page.found}</span>
                    {page.checked === null ? null : <div className="small muted mt4">{page.checked}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
