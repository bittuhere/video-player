import { useEffect } from 'react';
import { Clapperboard } from 'lucide-react';
import { Library } from './components/Library';
import { lazy, Suspense } from 'react';
import { Loader2 } from 'lucide-react';
const Player = lazy(() => import('./components/Player').then((m) => ({ default: m.Player })));
import { useCinemaStore } from './store';

export default function App() {
  const selected = useCinemaStore((s) => s.selected);
  const fetchLibrary = useCinemaStore((s) => s.fetchLibrary);
  const fetchHealth = useCinemaStore((s) => s.fetchHealth);
  const closePlayer = useCinemaStore((s) => s.closePlayer);

  const select = useCinemaStore((s) => s.select);

  useEffect(() => {
    void fetchHealth();
    void fetchLibrary();
    // Shareable deep link: ?file=<driveId>&size=<bytes>&name=<title>
    const params = new URLSearchParams(window.location.search);
    const file = params.get('file');
    if (file) {
      select(
        { id: 'shared', name: 'Shared', episodes: [] },
        {
          id: file,
          name: params.get('name') ?? 'Shared video.mkv',
          size: Number(params.get('size') ?? 0) || 0,
        },
      );
    }
  }, [fetchHealth, fetchLibrary, select]);

  return (
    <div className="app">
      <header className="app-header">
        <button className="brand" onClick={closePlayer} aria-label="Drive Cinema home">
          <span className="brand-icon">
            <Clapperboard size={22} />
          </span>
          <span className="brand-text">
            <strong>Drive Cinema</strong>
            <small>Advanced MKV streaming player</small>
          </span>
        </button>
      </header>

      <main className="app-main">
        {selected ? (
          <Suspense
            fallback={
              <div className="empty-state">
                <Loader2 className="spin" size={30} />
                <p>Loading player…</p>
              </div>
            }
          >
            <Player />
          </Suspense>
        ) : (
          <Library />
        )}
      </main>

      <footer className="app-footer">
        Streams directly from Google Drive with HTTP byte ranges. HEVC Main 10 is decoded in
        software (WASM) where the browser cannot play it natively.
      </footer>
    </div>
  );
}
