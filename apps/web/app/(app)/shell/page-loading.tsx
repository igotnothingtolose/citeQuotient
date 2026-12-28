/**
 * What a page of the workspace shows until its data is read: the shape of a page head and a card. The
 * browser has it before the click, so the menu answers at once. It names no page and shows no number,
 * because nothing is known yet (SP-35), and whether the person may see the page is still being checked.
 */
export function PageLoading() {
  return (
    <div className="wrap" role="status">
      <span className="sr">Loading…</span>
      <div className="ph" aria-hidden="true">
        <div className="t">
          <div className="skel" style={{ width: 220, maxWidth: '60%', height: 28 }} />
          <div className="skel mt12" style={{ width: 420, maxWidth: '90%' }} />
        </div>
      </div>
      <div className="card" aria-hidden="true">
        {['38%', '92%', '84%', '88%', '61%'].map((width) => (
          <div key={width} className="skel mb12" style={{ width }} />
        ))}
      </div>
    </div>
  );
}
