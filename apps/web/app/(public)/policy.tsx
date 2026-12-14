import { PLACEHOLDER_NOTICE, type PolicyPage } from '../../lib/legal';

/** One public policy page. Every text is a placeholder until the legal documents arrive (brief B8). */
export function Policy({ page }: { page: PolicyPage }) {
  return (
    <article className="card">
      <h1>{page.title}</h1>
      <p className="muted mt8">{page.summary}</p>
      {page.version ? <p className="fine mt8">Version {page.version}</p> : null}
      <div className="banner warn mt16" role="note">
        <div className="t">{PLACEHOLDER_NOTICE}</div>
      </div>
      {page.sections.map((section) => (
        <section key={section.heading}>
          <h2>{section.heading}</h2>
          <p>{section.body}</p>
        </section>
      ))}
    </article>
  );
}
