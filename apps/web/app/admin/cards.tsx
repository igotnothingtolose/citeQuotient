import type { ReactNode } from 'react';

/** A card of the console, with what it is about beneath its title. */
export function Card({
  title,
  sub,
  id,
  children,
}: {
  title: string;
  sub?: ReactNode;
  id?: string;
  children: ReactNode;
}) {
  return (
    <section className="card" id={id}>
      <div className="card-h">
        <div className="t">
          <h3>{title}</h3>
          {sub ? <p>{sub}</p> : null}
        </div>
      </div>
      {children}
    </section>
  );
}

/** One of the figures in the row on top. */
export function Stat({ k, v, d }: { k: string; v: ReactNode; d: ReactNode }) {
  return (
    <div className="stat">
      <div className="k">{k}</div>
      <div className="v num">{v}</div>
      <div className="d">{d}</div>
    </div>
  );
}
