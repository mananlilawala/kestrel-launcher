interface DetailSkeletonProps {
  onBack?: () => void;
  backLabel?: string;
}

export function DetailSkeleton({ onBack, backLabel = "Back" }: DetailSkeletonProps) {
  return (
    <div className="page detail" aria-busy="true" aria-label="Loading game page">
      <section className="ak-detail-hero">
        <div className="ak-detail-top">
          {onBack ? (
            <button type="button" className="ak-btn sm" onClick={onBack}>
              ← {backLabel}
            </button>
          ) : (
            <div className="ak-skel" style={{ width: 84, height: 30, borderRadius: 8 }} />
          )}

          <div className="ak-detail-stats">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="ak-detail-stat">
                <span className="ak-skel" style={{ width: 58, height: 10, borderRadius: 4 }} />
                <span className="ak-skel" style={{ width: 72, height: 16, borderRadius: 5, marginTop: 4 }} />
              </div>
            ))}
          </div>
        </div>

        <div className="ak-detail-bottom">
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="ak-skel-spinner-row">
              <span className="ak-spinner" aria-hidden="true" />
              <span className="subtle" style={{ fontSize: 13 }}>Loading game page…</span>
            </div>
            <div className="ak-skel" style={{ width: 320, height: 34, borderRadius: 8 }} />
            <div className="ak-skel" style={{ width: 190, height: 14, borderRadius: 6 }} />
          </div>

          <div style={{ display: "flex", gap: 8 }}>
            <div className="ak-skel" style={{ width: 136, height: 42, borderRadius: 8 }} />
            <div className="ak-skel" style={{ width: 136, height: 42, borderRadius: 8 }} />
          </div>
        </div>
      </section>

      <div className="detail-grid" style={{ marginTop: 22 }}>
        <div className="detail-main">
          <section className="panel media-panel">
            <div className="media-stage ak-skel" />
          </section>

          <section className="panel" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="ak-skel" style={{ width: 160, height: 18, borderRadius: 6 }} />
            <div className="ak-skel" style={{ width: "100%", height: 14, borderRadius: 5 }} />
            <div className="ak-skel" style={{ width: "92%", height: 14, borderRadius: 5 }} />
            <div className="ak-skel" style={{ width: "78%", height: 14, borderRadius: 5 }} />
          </section>
        </div>

        <aside className="detail-side">
          {Array.from({ length: 3 }).map((_, i) => (
            <section key={i} className="panel side-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="ak-skel" style={{ width: 140, height: 16, borderRadius: 5 }} />
              <div className="ak-skel" style={{ width: "100%", height: 38, borderRadius: 8 }} />
              <div className="ak-skel" style={{ width: "70%", height: 13, borderRadius: 5 }} />
            </section>
          ))}
        </aside>
      </div>
    </div>
  );
}
