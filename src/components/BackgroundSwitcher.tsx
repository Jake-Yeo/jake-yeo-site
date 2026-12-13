import { createContext, useContext, useEffect, useRef, useState } from 'react';
import FluidSmoke from './FluidSmoke';
import SandField from './SandField';

type Background = 'smoke' | 'ripples' | 'off';

const ORDER: Background[] = ['smoke', 'ripples', 'off'];
const LABELS: Record<Background, string> = { smoke: 'Smoke', ripples: 'Ripples', off: 'Off' };
const STORAGE_KEY = 'jy-background';
const CROSSFADE_MS = 900; // keep in sync with the opacity transition in index.css

const loadBackground = (): Background => {
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    stored = null;
  }
  if (stored === 'off') return 'off';
  if (stored === 'ripples' || stored === 'sand') return 'ripples';
  return 'smoke';
};

const icons: Record<Background, JSX.Element> = {
  smoke: <path d="M4 14c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3M4 8c2.5 0 2.5-3 5-3s2.5 3 5 3 2.5-3 5-3M6 19.5c2 0 2-2 4-2s2 2 4 2" />,
  ripples: <><circle cx="12" cy="12" r="2" /><circle cx="12" cy="12" r="5.5" /><circle cx="12" cy="12" r="9" opacity="0.55" /></>,
  off: <><circle cx="12" cy="12" r="8" /><path d="m6.5 17.5 11-11" /></>,
};

const Controls = createContext<{ background: Background; setBackground: (value: Background) => void } | null>(null);

/**
 * Only mount the selected canvas. During a crossfade the outgoing background
 * stays mounted until its opacity transition finishes, then frees its buffers.
 */
const BackgroundSwitcher = ({ children }: { children: React.ReactNode }) => {
  const [background, setBackground] = useState<Background>(loadBackground);
  const [running, setRunning] = useState({ smoke: background === 'smoke', ripples: background === 'ripples' });
  const previous = useRef<Background>(background);

  useEffect(() => {
    document.documentElement.dataset.background = background;
    try {
      window.localStorage.setItem(STORAGE_KEY, background);
    } catch {
      // Storage can be unavailable (private mode); the choice just won't persist.
    }
    const from = previous.current;
    previous.current = background;
    if (from === background) return undefined;
    // Keep the outgoing effect animating while it fades out.
    setRunning({ smoke: background === 'smoke' || from === 'smoke', ripples: background === 'ripples' || from === 'ripples' });
    const timer = window.setTimeout(() => {
      setRunning({ smoke: background === 'smoke', ripples: background === 'ripples' });
    }, CROSSFADE_MS + 100);
    return () => window.clearTimeout(timer);
  }, [background]);

  return (
    <>
      {running.smoke && <FluidSmoke visible={background === 'smoke'} />}
      {running.ripples && <SandField visible={background === 'ripples'} />}
      <Controls.Provider value={{ background, setBackground }}>{children}</Controls.Provider>
    </>
  );
};

export const BackgroundToggle = () => {
  const controls = useContext(Controls);
  if (!controls) return null;
  const { background, setBackground } = controls;
  const next = ORDER[(ORDER.indexOf(background) + 1) % ORDER.length];
  return (
    <button
      type="button"
      className="bg-toggle"
      data-active={background}
      aria-label={`Background: ${LABELS[background]}. Switch to ${LABELS[next]}`}
      onClick={() => setBackground(next)}
    >
      {ORDER.map((mode) => (
        <svg key={mode} viewBox="0 0 24 24" aria-hidden="true" className={mode === background ? 'is-current' : ''}>{icons[mode]}</svg>
      ))}
      <span className="bg-toggle__tip" aria-hidden="true">
        {background === 'smoke' && 'Move to stir the ribbons. Click to start a swirl.'}
        {background === 'ripples' && 'Move through the sand. Click anywhere for a ripple.'}
        {background === 'off' && 'Background effects off.'}
        <strong>{next === 'off' ? 'Turn off effects' : 'Switch to ' + LABELS[next]}</strong>
      </span>
    </button>
  );
};

export default BackgroundSwitcher;
