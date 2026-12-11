import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/* ============================================================
   Types: the shapes /api/briefing returns
   ============================================================ */

type Theme = 'focus' | 'editorial' | 'night';
type Group = 'morning' | 'afternoon' | 'evening' | 'anytime';
type Kind = 'event' | 'task' | 'assignment';

interface Entry {
  title: string;
  group: Group;
  time: string | null;
  sources: string[];
  flag: string | null;
  overdue: boolean;
  kind?: Kind;
}
interface MailLine { from: string; subject: string; time: string | null; unread: boolean; account?: 'gmail' | 'outlook' }
interface MailSection { key: string; title: string; folded: boolean; emails: MailLine[] }
interface Source { name: string; configured: boolean; ok: boolean; error?: string | null }
interface Assignment { title: string; course: string | null; due: string; dueLabel: string; allDay: boolean }
interface ProjectCard {
  title: string; url: string | null; due: string | null; dueLabel: string | null; done: boolean; overdue: boolean;
  labels: string[]; checklist: { done: number; total: number } | null; excerpt: string;
}
interface Projects { board: string | null; list: string | null; lists: string[]; cards: ProjectCard[]; error: string | null }
interface School { assignments: Assignment[] }
interface Brief {
  status: 'ok' | 'empty' | 'offtopic' | 'model_error';
  note?: string;
  message?: string;
  entries?: Entry[];
  email?: { summary: string; sections: MailSection[] } | null;
  sources: Source[];
  school?: School;
  projects?: Projects | null;
}
type BriefState =
  | { phase: 'loading' }
  | { phase: 'ready'; data: Brief; at: number }
  | { phase: 'error'; message: string };

interface Weather { place: string; temp: number; high: number; low: number; code: number }

/* ============================================================
   Constants
   ============================================================ */

const QUESTION = 'What do I have to do today?'; // same as DEFAULT_QUESTION in lib/prompt.js
// Browser storage. Only the theme is still kept here; the rest lives on the server.
// The old keys are read once, on a person's first sign-in, then removed.
const KEY = {
  theme: 'museTheme',
  profile: 'museProfile',
  done: 'museDone:',
  saved: 'museSaved:',
};

const THEMES: { id: Theme; label: string; note: string }[] = [
  { id: 'focus', label: 'Focus', note: 'Warm neutral, violet' },
  { id: 'editorial', label: 'Editorial', note: 'Cream paper, serif' },
  { id: 'night', label: 'Night', note: 'Charcoal, lavender' },
];

const MUSES = [
  { id: 'ward', name: 'Sir Ward', role: 'Guardian' },
  { id: 'scarlet', name: 'Scarlet', role: 'Messenger' },
  { id: 'shade', name: 'Shade', role: 'Strategist' },
  { id: 'sunny', name: 'Sunny', role: 'Optimist' },
  { id: 'grub', name: 'Grub', role: 'Fixer' },
  { id: 'bones', name: 'Bones', role: 'Minimalist' },
  { id: 'brute', name: 'Brute', role: 'Driver' },
  { id: 'count', name: 'Count', role: 'Night owl' },
  { id: 'ogle', name: 'Ogle', role: 'Watcher' },
  { id: 'blip', name: 'Blip', role: 'Pacer' },
  { id: 'wisp', name: 'Wisp', role: 'Quiet mind' },
  { id: 'grok', name: 'Grok', role: 'Planner' },
] as const;
type MuseId = (typeof MUSES)[number]['id'];

const REFLECTIONS = [
  'What would make today feel finished, even if the list is not?',
  'Which hour today belonged most to you?',
  'What did you put off, and what was it protecting you from?',
  'Who made your day easier, and did they know it?',
  'What is one thing you would do the same way again?',
  'Where did your attention go when no one was asking for it?',
  'What is the smallest thing that went better than expected?',
];

const WEATHER_TEXT: Record<number, string> = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Fog',
  51: 'Drizzle', 53: 'Drizzle', 55: 'Drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm', 99: 'Thunderstorm',
};

// New York City (the brief's time zone), used until (or unless) the browser shares a location.
const HOME = { lat: 40.7128, lon: -74.006, place: 'New York, NY' };

/* ============================================================
   Small helpers and hooks
   ============================================================ */

function readStore<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function usePersistent<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => readStore(key, initial));
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
  }, [key, value]);
  return [value, setValue] as const;
}

type SavedItem = { key: string; title: string; time: string | null };
type Profile = { name: string; muse: MuseId };
interface ServerState {
  theme?: Theme;
  layout?: 'sections' | 'timeline' | 'focus';
  profile?: Partial<Profile> & { museChangedAt?: string };
  onboarded?: boolean;
  done?: Record<string, string[]>;
  saved?: Record<string, SavedItem[]>;
}
interface Account { name: string; email: string; image: string | null; since?: string | null }

const SIGN_IN_ERRORS: Record<string, string> = {
  access_denied: 'Sign-in was cancelled.',
};
const signInError = (code: string) => SIGN_IN_ERRORS[code] ?? "Sign-in didn't work. Try again.";

// Saves changes to /api/me a moment after the last one, and right away when the tab is hidden.
function useServerSave(onSignedOut: () => void) {
  const pending = useRef<ServerState>({});
  const timer = useRef<number | undefined>(undefined);
  const flush = useCallback(async (): Promise<void> => {
    window.clearTimeout(timer.current);
    const body = pending.current;
    if (!Object.keys(body).length) return;
    pending.current = {};
    return fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true })
      .then((res) => {
        if (res.status === 401) onSignedOut();
        else if (res.status >= 500) pending.current = mergePatch(body, pending.current); // goes with the next change
      })
      .catch(() => { pending.current = mergePatch(body, pending.current); });
  }, [onSignedOut]);
  const save = useCallback((patch: ServerState) => {
    pending.current = mergePatch(pending.current, patch);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => { void flush(); }, 800);
  }, [flush]);
  const drop = useCallback(() => { window.clearTimeout(timer.current); pending.current = {}; }, []);
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === 'hidden') void flush(); };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, [flush]);
  return { save, flush, drop };
}

function mergePatch(a: ServerState, b: ServerState): ServerState {
  return {
    ...a, ...b,
    ...((a.profile || b.profile) && { profile: { ...a.profile, ...b.profile } }),
    ...((a.done || b.done) && { done: { ...a.done, ...b.done } }),
    ...((a.saved || b.saved) && { saved: { ...a.saved, ...b.saved } }),
  };
}

// What a person had in this browser before accounts, used once to fill in their new account.
function localSeed(account: Account): ServerState {
  const firstName = account.name.split(' ')[0] || '';
  const old = readStore<Partial<Profile>>(KEY.profile, {});
  return {
    theme: readStore<Theme>(KEY.theme, 'focus'),
    profile: { name: old.name || firstName, muse: old.muse || 'ward' },
    done: readStore<Record<string, string[]>>(KEY.done + 'v1', {}),
    saved: readStore<Record<string, SavedItem[]>>(KEY.saved + 'v1', {}),
    onboarded: false,
  };
}

function useNow(everyMs: number) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const partOfDay = (h: number) => (h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening');
const entryKey = (e: Entry) => `${e.title}|${e.sources.join(',')}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const SOURCE_NAMES: Record<string, string> = {
  'Google (personal)': 'Google Calendar',
  Outlook: 'Outlook calendar',
};
const sourceName = (s: string) => SOURCE_NAMES[s] ?? s;
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

function useWeather(): Weather | null | 'error' {
  const [weather, setWeather] = useState<Weather | null | 'error'>(null);
  useEffect(() => {
    let alive = true;
    let spot = HOME;
    const load = (lat: number, lon: number, place: string) => {
      spot = { lat, lon, place };
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`
        + '&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min'
        + '&temperature_unit=fahrenheit&timezone=auto&forecast_days=1';
      fetch(url)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('weather'))))
        .then((w) => {
          if (!alive) return;
          setWeather({
            place,
            temp: Math.round(w.current.temperature_2m),
            code: w.current.weather_code,
            high: Math.round(w.daily.temperature_2m_max[0]),
            low: Math.round(w.daily.temperature_2m_min[0]),
          });
        })
        .catch(() => { if (alive) setWeather((prev) => (prev && prev !== 'error' ? prev : 'error')); });
    };
    load(HOME.lat, HOME.lon, HOME.place);
    navigator.geolocation?.getCurrentPosition((pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en&latitude=${lat.toFixed(3)}&longitude=${lon.toFixed(3)}`)
        .then((r) => (r.ok ? r.json() : {}))
        .catch(() => ({}))
        .then((g: { city?: string; locality?: string; principalSubdivisionCode?: string; countryName?: string }) => {
          const city = g.city || g.locality || '';
          const region = (g.principalSubdivisionCode || '').split('-')[1] || g.countryName || '';
          load(lat, lon, city ? `${city}${region ? `, ${region}` : ''}` : 'Current location');
        });
    }, () => { /* declined: keep the default place */ }, { timeout: 10000, maximumAge: 30 * 60 * 1000 });
    const id = setInterval(() => { if (!document.hidden) load(spot.lat, spot.lon, spot.place); }, 30 * 60 * 1000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return weather;
}

/* ============================================================
   Icons: one outline set, drawn on a 24px grid
   ============================================================ */

const PATHS = {
  brief: 'M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10A.5.5 0 0 1 7 20V3.5ZM14 3.5V8h4M10 12h5M10 15.5h5',
  calendar: 'M4.5 6.5h15v13h-15zM4.5 10h15M8.5 4v4M15.5 4v4',
  tasks: 'M4.5 4.5h15v15h-15zM8.5 12l2.5 2.5 4.5-5',
  saved: 'M7 4h10v16l-5-3.5L7 20V4Z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM19 12l1.8-1-1.5-2.6-2 .4a6.9 6.9 0 0 0-1.6-.9L15.2 6h-3l-.5 1.9c-.6.2-1.1.5-1.6.9l-2-.4L6.6 11 8.4 12l-1.8 1 1.5 2.6 2-.4c.5.4 1 .7 1.6.9l.5 1.9h3l.5-1.9c.6-.2 1.1-.5 1.6-.9l2 .4 1.5-2.6L19 12Z',
  share: 'M12 15V4M8 7.5 12 3.5l4 4M6 11v8.5h12V11',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  play: 'M8 5.5v13l10.5-6.5L8 5.5Z',
  pause: 'M8 5.5v13M16 5.5v13',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  clock: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM12 7.5V12l3 2',
  flag: 'M5.5 20.5V4M5.5 4.5h11l-2 4 2 4h-11',
  mail: 'M3.5 6h17v12h-17zM3.5 6.5l8.5 6.5 8.5-6.5',
  sun: 'M12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9ZM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  cloud: 'M7 18.5h10a4 4 0 0 0 .6-8A5.5 5.5 0 0 0 7 9a4.75 4.75 0 0 0 0 9.5Z',
  rain: 'M7 15.5h10a4 4 0 0 0 .6-8A5.5 5.5 0 0 0 7 6a4.75 4.75 0 0 0 0 9.5ZM9 18.5l-1 2M13 18.5l-1 2M17 18.5l-1 2',
  snow: 'M7 15.5h10a4 4 0 0 0 .6-8A5.5 5.5 0 0 0 7 6a4.75 4.75 0 0 0 0 9.5ZM9 19h.01M13 20.5h.01M17 19h.01',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.5H15',
  logout: 'M14.5 4.5h4.5v15h-4.5M10 8l-4 4 4 4M6 12h9.5',
  close: 'M6 6l12 12M18 6 6 18',
  alert: 'M12 4 2.8 19.5h18.4L12 4ZM12 10v4M12 16.8h.01',
  dot: 'M12 12h.01',
  briefcase: 'M3.5 8h17v11.5h-17zM9 8V5h6v3M3.5 13h17',
  coin: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17ZM14.5 9.5c-.4-.9-1.4-1.5-2.5-1.5-1.5 0-2.5.8-2.5 2s1 1.6 2.5 2 2.5.8 2.5 2-1 2-2.5 2c-1.2 0-2.2-.6-2.6-1.5M12 6.5V8M12 16v1.5',
  trash: 'M5 7h14M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13',
  board: 'M4.5 4.5h15v15h-15zM9.5 4.5v15M14.5 4.5v9',
  school: 'M2.5 9.5 12 5l9.5 4.5L12 14 2.5 9.5ZM6.5 11.5v4c0 1.4 2.5 2.5 5.5 2.5s5.5-1.1 5.5-2.5v-4M21.5 9.5V15',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  lock: 'M6.5 11h11v9h-11zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4.5 20.5c.8-3.6 3.8-5.5 7.5-5.5s6.7 1.9 7.5 5.5',
  device: 'M3.5 5.5h17v11h-17zM9 20h6M12 16.5V20',
  phone: 'M7.5 3h9v18h-9zM11 18h2',
  back: 'M19 12H5M11 6l-6 6 6 6',
} as const;
type IconName = keyof typeof PATHS;

function Icon({ name, className = 'size-5', strokeWidth = 1.6 }: { name: IconName; className?: string; strokeWidth?: number }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={strokeWidth}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

// VEX's mark: a pixel creature shaped like a V, on a 9x9 grid.
// Ears and body are separate groups so they can move on their own when poked.
const BODY: [number, number, number][] = [ // [x, y, width]
  [0, 2, 9], [0, 3, 9], [0, 4, 9], [1, 5, 7], [2, 6, 5], [3, 7, 3], [4, 8, 1],
];
const EAR_L: [number, number, number][] = [[0, 0, 1], [0, 1, 2]];
const EAR_R: [number, number, number][] = [[8, 0, 1], [7, 1, 2]];
const SPARKS: [number, number][] = [[-2, 1], [10, 2], [-1, 7], [9, 7]];
const px = (cells: [number, number, number][]) =>
  cells.map(([x, y, w]) => <rect key={`${x}-${y}`} x={x} y={y} width={w} height={1} />);

// `watch`: the eyes follow the pointer anywhere on the page, in half-pixel steps.
// `auto`: hops on its own every few seconds, and glances around when the pointer is still.
function Logo({ size = 'size-8', watch = false, auto = false, onPoke }: { size?: string; watch?: boolean; auto?: boolean; onPoke?: () => void }) {
  const [act, setAct] = useState<{ n: number; kind: 'poked' | 'hopped' | null }>({ n: 0, kind: null });
  const [look, setLook] = useState<[number, number]>([0, 0]);
  const ref = useRef<HTMLSpanElement>(null);
  const lastMove = useRef(0);
  const poke = () => { setAct((a) => ({ n: a.n + 1, kind: 'poked' })); onPoke?.(); };

  useEffect(() => {
    if (!watch) return;
    const move = (e: PointerEvent) => {
      const el = ref.current;
      if (!el) return;
      lastMove.current = Date.now();
      const r = el.getBoundingClientRect();
      const x = e.clientX - (r.left + r.width / 2);
      const y = e.clientY - (r.top + r.height / 2);
      const d = Math.hypot(x, y);
      const next: [number, number] = d < r.width * 0.2 ? [0, 0] : [Math.round((x / d) * 2) / 2, Math.round(y / d) * 0.5];
      setLook((l) => (l[0] === next[0] && l[1] === next[1] ? l : next));
    };
    window.addEventListener('pointermove', move, { passive: true });
    return () => window.removeEventListener('pointermove', move);
  }, [watch]);

  useEffect(() => {
    if (!auto) return;
    const GLANCES: [number, number][] = [[0, 0], [-1, 0], [1, 0], [0.5, -0.5], [-0.5, 0.5], [0, 0]];
    const id = window.setInterval(() => {
      if (document.hidden) return;
      setAct((a) => ({ n: a.n + 1, kind: 'hopped' }));
      if (Date.now() - lastMove.current > 3000) setLook(GLANCES[Math.floor(Math.random() * GLANCES.length)]);
    }, 4200);
    return () => window.clearInterval(id);
  }, [auto]);

  return (
    <span ref={ref} className={cx('vex-logo inline-grid place-items-center', act.kind, watch && 'cursor-pointer')} key={act.n}
      onPointerEnter={watch ? undefined : poke} onClick={poke}
      role="img" aria-label="VEX">
      <svg viewBox="-3 -2 15 12" className={cx(size, 'overflow-visible')} shapeRendering="crispEdges" aria-hidden="true">
        <g className="vex-sparks fill-accent">{SPARKS.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} />)}</g>
        <g className="vex-hop">
          <g className="fill-accent themed">
            <g className="vex-ear-l">{px(EAR_L)}</g>
            <g className="vex-ear-r">{px(EAR_R)}</g>
            {px(BODY)}
          </g>
          <g transform={`translate(${look[0]} ${look[1]})`}>
            <g className="vex-eyes" style={{ fill: 'var(--on-accent)' }}>
              <rect x={2} y={3} width={1} height={2} /><rect x={6} y={3} width={1} height={2} />
            </g>
          </g>
          <rect className="vex-mouth" x={4} y={5} width={1} height={1} style={{ fill: 'var(--on-accent)' }} />
        </g>
      </svg>
    </span>
  );
}

// Small pixel drawings, one string per row: '#' is a filled pixel.
const SPRITES = {
  star: ['...#...', '..###..', '#######', '.#####.', '..###..', '.##.##.', '##...##'],
  heart: ['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'],
  mail: ['#########', '##.....##', '#.#...#.#', '#..#.#..#', '#...#...#', '#########'],
  calendar: ['.#...#.', '#######', '#######', '#.....#', '#.#.#.#', '#.....#', '#######'],
  check: ['......#', '.....##', '#...##.', '##.##..', '.###...', '..#....'],
  sparkle: ['..#..', '..#..', '##.##', '..#..', '..#..'],
  book: ['##...##', '#.#.#.#', '#..#..#', '#..#..#', '#..#..#', '#######'],
} as const;
type SpriteName = keyof typeof SPRITES;

function PixelSprite({ art, scale = 3, className }: { art: SpriteName; scale?: number; className?: string }) {
  const rows = SPRITES[art];
  const w = Math.max(...rows.map((r) => r.length));
  const cells: [number, number, number][] = [];
  rows.forEach((row, y) => {
    for (const m of row.matchAll(/#+/g)) cells.push([m.index ?? 0, y, m[0].length]);
  });
  return (
    <svg viewBox={`0 0 ${w} ${rows.length}`} width={w * scale} height={rows.length * scale}
      shapeRendering="crispEdges" className={cx('shrink-0 fill-current', className)} aria-hidden="true">
      {px(cells)}
    </svg>
  );
}

function weatherIcon(code: number): IconName {
  if (code <= 1) return 'sun';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
  if (code >= 51) return 'rain';
  return 'cloud';
}

/* ============================================================
   Connector marks, drawn inline on a 48px grid
   ============================================================ */

function TodoistLogo({ className = 'size-8' }: { className?: string }) {
  return <img src="/logos/todoist.png" alt="" aria-hidden="true" draggable={false} className={cx('object-contain', className)} />;
}

function TrelloLogo({ className = 'size-8' }: { className?: string }) {
  return <img src="/logos/trello.png" alt="" aria-hidden="true" draggable={false} className={cx('object-contain', className)} />;
}

function CanvasLogo({ className = 'size-8' }: { className?: string }) {
  return <img src="/logos/canvas.png" alt="" aria-hidden="true" draggable={false} className={cx('object-contain', className)} />;
}

// Google Tasks' mark: a blue circle with a white check.
function GoogleTasksLogo({ className = 'size-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <circle cx="24" cy="24" r="20" fill="#1A73E8" />
      <path d="m15 24.5 6 6 12-13" fill="none" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

// Any other calendar feed (Moodle, Blackboard, Apple...): a plain calendar in the accent colour.
function CalendarLinkLogo({ className = 'size-8' }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cx('grid shrink-0 place-items-center rounded-[22%] bg-accent-soft text-accent', className)}>
      <Icon name="calendar" className="size-[62%]" />
    </span>
  );
}

function GoogleCalendarLogo({ className = 'size-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path d="M36 6H10a4 4 0 0 0-4 4v26h6V12h24Z" fill="#4285F4" />
      <path d="M12 36H6v2a4 4 0 0 0 4 4h2Z" fill="#188038" />
      <path d="M36 42H12v-6h24Z" fill="#34A853" />
      <path d="M42 12v24h-6V12Z" fill="#FBBC04" />
      <path d="M36 6v6h6V10a4 4 0 0 0-4-4Z" fill="#1967D2" />
      <path d="M36 36h6l-6 6Z" fill="#EA4335" />
      <rect x="12" y="12" width="24" height="24" fill="#fff" />
      <text x="24" y="31" textAnchor="middle" fontFamily="Manrope, sans-serif" fontWeight="800" fontSize="14" fill="#4285F4">31</text>
    </svg>
  );
}

// Source names from the API, and onboarding connector ids, both map to a mark.
const LOGOS: Record<string, typeof TodoistLogo> = {
  Todoist: TodoistLogo, todoist: TodoistLogo,
  Trello: TrelloLogo, trello: TrelloLogo,
  Canvas: CanvasLogo, canvas: CanvasLogo,
  'Google (personal)': GoogleCalendarLogo, 'Google (business)': GoogleCalendarLogo, gcal: GoogleCalendarLogo,
  Outlook: OutlookLogo, outlook: OutlookLogo,
  Gmail: GmailLogo, gmail: GmailLogo,
  'Google Tasks': GoogleTasksLogo, gtasks: GoogleTasksLogo,
  'Other calendar': CalendarLinkLogo, ical: CalendarLinkLogo,
};

function SourceLogo({ name, className = 'size-4' }: { name: string; className?: string }) {
  const Mark = LOGOS[name];
  return Mark ? <Mark className={cx('shrink-0', className)} /> : null;
}

// "Todoist and Trello", each name led by its mark.
function SourceNames({ sources }: { sources: string[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 align-middle">
      {sources.map((src) => (
        <span key={src} className="inline-flex items-center gap-1"><SourceLogo name={src} className="size-3.5" />{sourceName(src)}</span>
      ))}
    </span>
  );
}

/* ============================================================
   Building blocks
   ============================================================ */

function Card({ children, className = '', as: Tag = 'section', ...rest }: { children: ReactNode; className?: string; as?: 'section' | 'div' | 'article' } & Record<string, unknown>) {
  return (
    <Tag className={cx('themed rounded-card border border-line bg-surface shadow-card', className)} {...rest}>
      {children}
    </Tag>
  );
}

function SectionHead({ id, title, aside }: { id?: string; title: string; aside?: ReactNode }) {
  return (
    <div className="mb-4 flex items-baseline justify-between gap-4 border-b border-line pb-3 themed">
      <h2 id={id} className="head text-[22px] leading-tight text-ink">{title}</h2>
      {aside && <div className="font-ui text-sm text-muted">{aside}</div>}
    </div>
  );
}

function IconButton({ label, icon, onClick, active = false, className = '' }: { label: string; icon: IconName; onClick?: () => void; active?: boolean; className?: string }) {
  return (
    <button type="button" onClick={onClick} aria-label={label} title={label} aria-pressed={active || undefined}
      className={cx('themed grid size-9 place-items-center rounded-control text-muted hover:bg-surface-2 hover:text-ink', active && 'text-accent', className)}>
      <Icon name={icon} className="size-[18px]" />
    </button>
  );
}

/* ============================================================
   Sign in
   ============================================================ */

function SignIn({ notice }: { notice: string }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(notice);
  // What VEX says: the next of BUBBLE_LINES every few seconds, or a reply right after a poke.
  const [talk, setTalk] = useState({ line: 0, poke: 0, poked: false });
  useEffect(() => {
    const id = window.setTimeout(() => setTalk((t) => ({ ...t, line: t.line + 1, poked: false })), talk.poked ? 2400 : 3800);
    return () => window.clearTimeout(id);
  }, [talk]);
  useEffect(() => setMsg(notice), [notice]);
  const said = talk.poked ? POKE_LINES[(talk.poke - 1) % POKE_LINES.length] : BUBBLE_LINES[talk.line % BUBBLE_LINES.length];

  const continueWithGoogle = async () => {
    if (busy) return;
    setBusy(true);
    setMsg('');
    try {
      const res = await fetch('/api/auth/sign-in/social', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google', callbackURL: '/', errorCallbackURL: '/' }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && typeof data.url === 'string') { window.location.href = data.url; return; }
      setMsg("Sign-in isn't working right now. Try again in a minute.");
    } catch {
      setMsg("Couldn't reach VEX. Check your connection and try again.");
    }
    setBusy(false);
  };

  return (
    <main className="vex-dots relative grid min-h-dvh place-items-center overflow-hidden px-4 py-10 sm:px-6">
      {FLOATERS.map((f, i) => (
        <span key={i} className={cx('vex-float pointer-events-none absolute hidden lg:block', f.tone)} style={{ ...f.at, animationDelay: `${i * -0.7}s` }}>
          <PixelSprite art={f.art} scale={f.scale} />
        </span>
      ))}
      <Card className="relative z-10 grid w-full max-w-4xl overflow-hidden md:grid-cols-[1.15fr_1fr]">
        <div className="vex-plus relative order-last bg-accent-soft p-7 sm:p-10 md:order-none">
          <div className="relative flex items-end gap-5">
            <Logo size="size-32" watch auto onPoke={() => setTalk((t) => ({ ...t, poke: t.poke + 1, poked: true }))} />
            <Bubble text={said} id={`${talk.line}-${talk.poke}`} />
          </div>
          <h1 className="head relative mt-8 text-3xl leading-tight text-ink sm:text-4xl">Your whole day on one page.</h1>
          <p className="relative mt-3 max-w-prose text-muted">
            VEX reads your classes, calendars, to-dos and inbox, then writes one calm plan for today. Made for students and professors.
          </p>
          <ul className="relative mt-6 space-y-3">
            {FEATURES.map((f) => (
              <li key={f.art} className="flex items-center gap-3 text-sm text-ink">
                <span className="themed grid size-8 shrink-0 place-items-center rounded-control bg-surface text-accent"><PixelSprite art={f.art} scale={2} /></span>
                {f.text}
              </li>
            ))}
          </ul>
          <div className="relative mt-8 flex flex-wrap items-center gap-2">
            <span className="mr-1 basis-full font-ui text-xs text-muted sm:basis-auto">Works with</span>
            {['canvas', 'gcal', 'gmail', 'gtasks', 'todoist', 'trello', 'ical'].map((id) => (
              <span key={id} title={CONNECTOR_NAMES[id]} className="themed grid size-8 place-items-center rounded-control bg-surface">
                <SourceLogo name={id} className="size-4" />
                <span className="sr-only">{CONNECTOR_NAMES[id]}</span>
              </span>
            ))}
          </div>
        </div>

        <div className="flex flex-col justify-center p-7 sm:p-10">
          <div className="flex items-center gap-2 text-accent"><PixelSprite art="sparkle" scale={2} /><span className="font-ui text-sm font-semibold">VEX</span></div>
          <h2 className="head mt-3 text-2xl text-ink">Open your brief</h2>
          <p className="mt-2 text-muted">Sign in to see today's brief. It's private to you.</p>
          <button type="button" onClick={continueWithGoogle} disabled={busy}
            className="themed mt-6 flex w-full items-center justify-center gap-3 rounded-control border border-line bg-surface px-4 py-3 font-ui font-semibold text-ink hover:border-accent disabled:opacity-60">
            <GoogleG className="size-5" />
            {busy ? 'Opening Google…' : 'Continue with Google'}
          </button>
          <p role="alert" className="mt-3 min-h-6 font-ui text-sm text-warn">{msg}</p>
          <div className="vex-rule mt-4" aria-hidden="true" />
          <p className="mt-4 flex items-center gap-2 font-ui text-xs text-muted">
            <PixelSprite art="heart" scale={2} className="text-accent" />Tap VEX to say hi.
          </p>
          <p className="mt-6 font-ui text-xs text-muted">
            By continuing you agree to the <a href="/terms" className="underline underline-offset-2 hover:text-ink">Terms</a> and <a href="/privacy" className="underline underline-offset-2 hover:text-ink">Privacy Policy</a>.
          </p>
        </div>
      </Card>
    </main>
  );
}

// Google's "G", for the sign-in button.
function GoogleG({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 48 48" className={className} aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

const FEATURES: { art: SpriteName; text: string }[] = [
  { art: 'check', text: 'A to-do list with overdue tasks first' },
  { art: 'calendar', text: 'Meetings from Google Calendar or any calendar link' },
  { art: 'book', text: 'Canvas assignments due in the next two weeks' },
  { art: 'mail', text: 'Email sorted into action items, job alerts, finance and spam' },
];

const CONNECTOR_NAMES: Record<string, string> = {
  todoist: 'Todoist', trello: 'Trello', canvas: 'Canvas', gcal: 'Google Calendar', gmail: 'Gmail', gtasks: 'Google Tasks',
  ical: 'Moodle, Blackboard, Apple or any calendar link',
};

// Pixel drawings drifting in the margins on wide screens.
const FLOATERS: { art: SpriteName; scale: number; tone: string; at: React.CSSProperties }[] = [
  { art: 'star', scale: 5, tone: 'text-accent/40', at: { left: '7%', top: '12%' } },
  { art: 'sparkle', scale: 3, tone: 'text-accent/50', at: { left: '14%', top: '30%' } },
  { art: 'mail', scale: 5, tone: 'text-muted/30', at: { left: '5%', top: '62%' } },
  { art: 'check', scale: 4, tone: 'text-accent/35', at: { left: '12%', bottom: '10%' } },
  { art: 'heart', scale: 5, tone: 'text-accent/40', at: { right: '8%', top: '16%' } },
  { art: 'calendar', scale: 5, tone: 'text-muted/30', at: { right: '12%', top: '44%' } },
  { art: 'sparkle', scale: 3, tone: 'text-accent/50', at: { right: '6%', bottom: '24%' } },
  { art: 'book', scale: 4, tone: 'text-accent/35', at: { right: '13%', bottom: '8%' } },
];

const BUBBLE_LINES = ["Hi, I'm VEX.", "I read your day so you don't have to.", 'Six apps in, one plan out.', "Tap me. I don't bite."];
const POKE_LINES = ['Hehe, that tickles.', 'Boop!', 'Ready when you are.'];

function Bubble({ text, id }: { text: string; id: string }) {
  return (
    <div className="mb-20 min-w-0 flex-1" aria-live="polite">
      <p key={id} className="vex-pop pixel-box relative inline-block max-w-[15rem] bg-surface px-3 py-2 font-ui text-sm text-ink">
        {text}
        <span className="absolute -bottom-[8px] left-3 size-[4px] bg-ink" aria-hidden="true" />
        <span className="absolute -bottom-[12px] left-[6px] size-[4px] bg-ink" aria-hidden="true" />
      </p>
    </div>
  );
}

/* ============================================================
   Onboarding: a short walkthrough for demos. Name, guide and theme are real
   settings; the connector step is for show only. Every connector configured on
   the server is read no matter what is picked here.
   ============================================================ */

const STEPS = ['Welcome', 'Connect', 'Guide', 'Look', 'Ready'];

// Connecting a tool leaves the page; this remembers to come back to the Connect step.
const SETUP_STEP = 'vexSetupStep';

function Onboarding({ name, setName, museId, setMuse, theme, setTheme, onBuild, onSignOut, lock, connectNotice }: {
  lock: GuideLock; connectNotice: string;
  name: string; setName: (n: string) => void; museId: MuseId; setMuse: (m: MuseId) => void;
  theme: Theme; setTheme: (t: Theme) => void; onBuild: () => void; onSignOut: () => void;
}) {
  const [step, setStep] = useState(() => {
    const saved = Number(sessionStorage.getItem(SETUP_STEP));
    sessionStorage.removeItem(SETUP_STEP);
    return Number.isInteger(saved) && saved > 0 && saved < STEPS.length ? saved : 0;
  });
  const [draft, setDraft] = useState(name);
  const [toolsChanged, setToolsChanged] = useState(Boolean(connectNotice));
  const heading = useRef<HTMLHeadingElement>(null);
  const now = useNow(60_000);
  useEffect(() => { heading.current?.focus(); }, [step]);

  const muse = MUSES.find((m) => m.id === museId) ?? MUSES[0];
  const next = () => {
    if (step === 0) setName(draft.trim().slice(0, 24) || name);
    setStep((n) => Math.min(n + 1, STEPS.length - 1));
  };
  const title = (text: ReactNode) => (
    <h1 ref={heading} tabIndex={-1} className="head text-[clamp(30px,4.5vw,44px)] leading-[1.08] text-ink outline-none">{text}</h1>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="mx-auto flex w-full max-w-3xl items-center gap-4 px-6 pt-8">
        <Logo />
        <ol className="flex flex-1 gap-1.5" aria-label={`Step ${step + 1} of ${STEPS.length}: ${STEPS[step]}`}>
          {STEPS.map((s, i) => (
            <li key={s} className="flex-1">
              <span className={cx('themed block h-1 rounded-full', i <= step ? 'bg-accent' : 'bg-line')} />
              <span className={cx('mt-1.5 hidden font-ui text-[11px] font-bold sm:block', i === step ? 'text-ink' : 'text-muted')}>{s}</span>
            </li>
          ))}
        </ol>
        <button type="button" onClick={onSignOut} className="font-ui text-sm font-semibold text-muted hover:text-ink">Sign out</button>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col px-6 pb-10 pt-12 sm:pt-16">
        {step === 0 && (
          <section>
            {title(<>Good {partOfDay(now.getHours())}. <span className="font-serif font-normal italic tracking-normal">Let's set up your day.</span></>)}
            <p className="mt-4 max-w-[52ch] text-lg text-muted">VEX reads your tasks, classes, meetings and email, and turns them into one plan for today.</p>
            <label htmlFor="ob-name" className="mt-10 block font-ui text-sm font-bold text-ink">What should VEX call you?</label>
            <input id="ob-name" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={24}
              onKeyDown={(e) => { if (e.key === 'Enter') next(); }}
              className="themed mt-2 w-full max-w-sm rounded-control border border-line bg-surface px-4 py-3 font-ui text-lg text-ink focus:border-accent focus:outline-none" />
          </section>
        )}

        {step === 1 && (
          <section>
            {title('Connect your tools')}
            <p className="mt-4 max-w-[56ch] text-lg text-muted">
              Connect the places your day lives. Each one asks you to say yes, then brings you back here. VEX only reads; it never changes anything. You can skip this and connect later from your profile.
            </p>
            <div className="mt-6">
              <ConnectedTools notice={connectNotice} onChange={() => setToolsChanged(true)} onLeave={() => sessionStorage.setItem(SETUP_STEP, '1')} />
            </div>
          </section>
        )}

        {step === 2 && (
          <section>
            {title('Choose your guide')}
            <p className="mt-4 max-w-[52ch] text-lg text-muted">Your guide reads the day with you and points out what matters.</p>
            <div className="mt-8 flex items-center gap-5">
              <div className="themed grid size-24 shrink-0 place-items-center rounded-full border border-line bg-accent-soft">
                <img key={muse.id} src={`/avatars/${muse.id}.png`} alt="" className="pixel vex-pop size-16 object-contain" />
              </div>
              <div aria-live="polite">
                <p className="head text-2xl text-ink">{muse.name}</p>
                <p className="font-ui text-sm font-semibold text-accent">{muse.role}</p>
              </div>
            </div>
            <div role="radiogroup" aria-label="Guide" className="mt-6 grid grid-cols-4 gap-2 sm:grid-cols-6">
              {MUSES.map((m) => (
                <button key={m.id} type="button" role="radio" aria-checked={m.id === museId} onClick={() => setMuse(m.id)}
                  disabled={lock.locked && m.id !== museId}
                  className={cx('themed flex flex-col items-center gap-1 rounded-control border p-2.5 font-ui text-[11px] font-bold disabled:cursor-not-allowed disabled:opacity-40',
                    m.id === museId ? 'border-accent bg-accent-soft text-ink' : 'border-line bg-surface text-muted enabled:hover:text-ink')}>
                  <img src={`/avatars/${m.id}.png`} alt="" className="pixel size-9 object-contain" />{m.name}
                </button>
              ))}
            </div>
            <GuideNote lock={lock} className="mt-4" />
          </section>
        )}

        {step === 3 && (
          <section>
            {title('Pick a look')}
            <p className="mt-4 max-w-[52ch] text-lg text-muted">Three designs, same plan. Switch later from the top bar.</p>
            <div role="radiogroup" aria-label="Design" className="mt-8 grid gap-3 sm:grid-cols-3">
              {THEMES.map((t) => (
                <button key={t.id} type="button" role="radio" aria-checked={theme === t.id} onClick={() => setTheme(t.id)}
                  className={cx('themed rounded-card border-2 p-1.5 text-left', theme === t.id ? 'border-accent' : 'border-transparent')}>
                  <div data-theme={t.id} className="rounded-[calc(var(--radius-card)-2px)] bg-bg p-4">
                    <div className="rounded-card border border-line bg-surface p-3 shadow-card">
                      <p className="head text-lg leading-tight text-ink">Good morning, <span className="font-serif font-normal italic">{name}.</span></p>
                      <div className="mt-3 flex items-center gap-2">
                        <span className="size-6 rounded-full bg-accent" />
                        <span className="h-1.5 flex-1 rounded-full bg-line" />
                      </div>
                      <div className="mt-2 h-1.5 w-2/3 rounded-full bg-surface-2" />
                    </div>
                  </div>
                  <p className="mt-2 px-1.5 font-ui text-sm font-bold text-ink">{t.label}</p>
                  <p className="px-1.5 pb-1 text-xs text-muted">{t.note}</p>
                </button>
              ))}
            </div>
          </section>
        )}

        {step === 4 && (
          <section className="flex flex-col items-start">
            {title(<>You're all set, <span className="font-serif font-normal italic tracking-normal">{name}.</span></>)}
            <ul className="mt-8 space-y-3 font-ui text-[15px] font-semibold text-ink">
              <li className="flex items-center gap-3"><Icon name="check" className="size-5 text-accent" strokeWidth={2.2} />{toolsChanged ? 'Your tools are connected' : 'Connect more tools any time from your profile'}</li>
              <li className="flex items-center gap-3"><img src={`/avatars/${muse.id}.png`} alt="" className="pixel size-5 object-contain" />{muse.name} will guide you today</li>
              <li className="flex items-center gap-3"><Icon name="check" className="size-5 text-accent" strokeWidth={2.2} />{THEMES.find((t) => t.id === theme)?.label} design</li>
            </ul>
            <button type="button" onClick={onBuild}
              className="themed mt-12 rounded-control bg-accent px-8 py-4 font-ui text-lg font-bold text-on-accent shadow-card hover:opacity-90">
              What do I have to do today?
            </button>
          </section>
        )}

        {step < 4 && (
          <div className="mt-auto flex items-center gap-3 pt-12">
            {step > 0 && <button type="button" onClick={() => setStep((n) => n - 1)} className="themed rounded-control px-4 py-3 font-ui font-semibold text-ink hover:bg-surface-2">Back</button>}
            <button type="button" onClick={next} className="themed ml-auto rounded-control bg-accent px-6 py-3 font-ui font-bold text-on-accent hover:opacity-90">Continue</button>
          </div>
        )}
        {step < 4 && (
          <button type="button" onClick={onBuild} className="mt-4 self-end font-ui text-sm font-semibold text-muted hover:text-ink">Skip to my plan</button>
        )}
      </main>
    </div>
  );
}

// Shown while the brief is gathered: each source ticks off in turn, then the plan opens.
const BUILD_STEPS: { label: string; logo?: string }[] = [
  { label: 'Reading Todoist', logo: 'todoist' },
  { label: 'Checking Trello projects', logo: 'trello' },
  { label: 'Pulling Canvas assignments', logo: 'canvas' },
  { label: 'Reading Google Calendar', logo: 'gcal' },
  { label: 'Reading Outlook', logo: 'outlook' },
  { label: 'Sorting Gmail', logo: 'gmail' },
  { label: 'Writing your plan' },
];

function Building({ done, onFinish, museId }: { done: boolean; onFinish: () => void; museId: MuseId }) {
  const [at, setAt] = useState(0);
  const last = BUILD_STEPS.length - 1;
  useEffect(() => {
    if (at < last) { const id = setTimeout(() => setAt((n) => n + 1), 520); return () => clearTimeout(id); }
    if (at === last && done) { const id = setTimeout(() => setAt(last + 1), 300); return () => clearTimeout(id); }
    if (at > last) { const id = setTimeout(onFinish, 450); return () => clearTimeout(id); }
  }, [at, done, last, onFinish]);
  return (
    <main className="grid min-h-dvh place-items-center px-6">
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-4">
          <div className="themed grid size-14 place-items-center rounded-full border border-line bg-accent-soft">
            <img src={`/avatars/${museId}.png`} alt="" className="pixel vex-bob size-10 object-contain" />
          </div>
          <h1 className="head text-2xl text-ink">Building your plan</h1>
        </div>
        <ol className="mt-8 space-y-3" aria-live="polite">
          {BUILD_STEPS.map(({ label, logo }, i) => (
            <li key={label} className={cx('flex items-center gap-3 font-ui text-[15px] font-semibold transition-opacity duration-300', i <= at ? 'opacity-100' : 'opacity-30')}>
              <span className="grid size-5 shrink-0 place-items-center">
                {i < at ? <Icon name="check" className="size-5 text-accent" strokeWidth={2.4} />
                  : i === at ? <span className="vex-spin size-4 rounded-full border-2 border-line border-t-accent" aria-hidden="true" />
                  : <span className="size-1.5 rounded-full bg-muted" />}
              </span>
              {logo ? <SourceLogo name={logo} className="size-5" /> : <Logo size="size-5" />}
              <span className={i < at ? 'text-ink' : 'text-muted'}>{label}{i === at ? '…' : ''}</span>
            </li>
          ))}
        </ol>
      </div>
    </main>
  );
}

/* ============================================================
   Navigation rail and top bar
   ============================================================ */

type NavId = 'brief' | 'tasks' | 'projects' | 'school' | 'calendar' | 'mail' | 'saved' | 'settings';
const NAV: { id: NavId; label: string; icon: IconName; target?: string }[] = [
  { id: 'brief', label: 'Daily brief', icon: 'brief', target: 'top' },
  { id: 'tasks', label: 'To-do list', icon: 'tasks', target: 'todo' },
  { id: 'projects', label: 'Projects in progress', icon: 'board', target: 'projects' },
  { id: 'school', label: 'School', icon: 'school', target: 'school' },
  { id: 'calendar', label: "Today's rhythm", icon: 'calendar', target: 'rhythm' },
  { id: 'mail', label: 'Important emails', icon: 'mail', target: 'mail' },
  { id: 'saved', label: 'Saved', icon: 'saved', target: 'saved' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
];

function Rail({ active, onNav, onProfile, profileOpen, museId }: {
  active: NavId; onNav: (id: NavId) => void; onProfile: () => void; profileOpen: boolean; museId: MuseId;
}) {
  return (
    <nav aria-label="Main" className="themed fixed inset-x-0 bottom-0 z-30 flex h-16 items-center justify-around border-t border-line bg-surface md:inset-y-0 md:left-0 md:right-auto md:h-auto md:w-[76px] md:flex-col md:justify-start md:gap-2 md:border-r md:border-t-0 md:py-5">
      <div className="hidden md:mb-6 md:block"><Logo /></div>
      {NAV.map((n) => (
        <button key={n.id} type="button" onClick={() => onNav(n.id)} aria-label={n.label} title={n.label}
          aria-current={!profileOpen && active === n.id ? 'page' : undefined}
          className={cx('themed group relative grid size-11 place-items-center rounded-control',
            !profileOpen && active === n.id ? 'bg-accent-soft text-accent' : 'text-muted hover:bg-surface-2 hover:text-ink')}>
          <Icon name={n.icon} />
          <span className="pointer-events-none absolute left-full ml-3 hidden whitespace-nowrap rounded-control bg-ink px-2 py-1 font-ui text-xs font-semibold text-bg opacity-0 transition-opacity group-hover:opacity-100 md:block">{n.label}</span>
        </button>
      ))}
      <button type="button" onClick={onProfile} aria-label="Your profile" title="Your profile"
        aria-current={profileOpen ? 'page' : undefined}
        className={cx('themed grid size-11 place-items-center overflow-hidden rounded-full border bg-surface-2 hover:border-accent md:mt-auto',
          profileOpen ? 'border-accent ring-2 ring-accent/30' : 'border-line')}>
        <img src={`/avatars/${museId}.png`} alt="" className="pixel size-7 object-contain" />
      </button>
    </nav>
  );
}

function ThemeSwitcher({ theme, setTheme }: { theme: Theme; setTheme: (t: Theme) => void }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = (i + d + THEMES.length) % THEMES.length;
    setTheme(THEMES[n].id);
    refs.current[n]?.focus();
  };
  return (
    <div role="radiogroup" aria-label="Design" className="themed flex rounded-control border border-line bg-bg p-0.5">
      {THEMES.map((t, i) => (
        <button key={t.id} ref={(el) => { refs.current[i] = el; }} type="button" role="radio" aria-checked={theme === t.id}
          tabIndex={theme === t.id ? 0 : -1} onClick={() => setTheme(t.id)} onKeyDown={(e) => onKey(e, i)} title={t.note}
          className={cx('themed rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1.5 font-ui text-[13px] font-semibold sm:px-3',
            theme === t.id ? 'bg-surface text-ink shadow-card' : 'text-muted hover:text-ink')}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

function Menu({ items }: { items: { label: string; icon: IconName; onSelect: () => void }[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div ref={box} className="relative">
      <button type="button" aria-haspopup="menu" aria-expanded={open} aria-label="More options" title="More options"
        onClick={() => setOpen((o) => !o)}
        className="themed grid size-9 place-items-center rounded-control text-muted hover:bg-surface-2 hover:text-ink">
        <Icon name="more" strokeWidth={2.6} />
      </button>
      {open && (
        <div role="menu" className="themed absolute right-0 top-11 z-40 w-48 rounded-card border border-line bg-surface p-1.5 shadow-card">
          {items.map((it) => (
            <button key={it.label} role="menuitem" type="button" onClick={() => { setOpen(false); it.onSelect(); }}
              className="themed flex w-full items-center gap-3 rounded-control px-3 py-2 text-left font-ui text-sm font-semibold text-ink hover:bg-surface-2">
              <Icon name={it.icon} className="size-4 text-muted" />{it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function TopBar({ now, menu }: { now: Date; menu: { label: string; icon: IconName; onSelect: () => void }[] }) {
  const [shared, setShared] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (shared === 'idle') return;
    const id = setTimeout(() => setShared('idle'), 2000);
    return () => clearTimeout(id);
  }, [shared]);
  const share = () => {
    navigator.clipboard?.writeText(window.location.origin)
      .then(() => setShared('copied'), () => setShared('failed'))
      ?? setShared('failed');
  };
  return (
    <header className="themed sticky top-0 z-20 border-b border-line bg-bg/90 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-[1240px] items-center gap-3 px-5 sm:px-8">
        <p className="mr-auto font-ui text-sm font-semibold text-ink">
          <span className="sm:hidden">{now.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span>
          <span className="hidden sm:inline">{now.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</span>
        </p>
        <button type="button" onClick={share} aria-live="polite"
          className={cx('themed hidden items-center gap-2 rounded-control border px-3 py-2 font-ui text-[13px] font-semibold sm:flex',
            shared === 'copied' ? 'border-accent text-accent' : 'border-line text-ink hover:bg-surface-2')}>
          <Icon name={shared === 'copied' ? 'check' : 'share'} className="size-4" />
          {shared === 'copied' ? 'Link copied' : shared === 'failed' ? 'Copy failed' : 'Share'}
        </button>
        <Menu items={[{ label: shared === 'copied' ? 'Link copied' : 'Copy link', icon: 'link', onSelect: share }, ...menu]} />
      </div>
    </header>
  );
}

/* ============================================================
   Daily report pieces
   ============================================================ */

function AudioBrief({ script, minutes }: { script: string; minutes: number }) {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const [state, setState] = useState<'idle' | 'playing' | 'paused'>('idle');
  const [progress, setProgress] = useState(0);
  const utter = useRef<SpeechSynthesisUtterance | null>(null);

  // A new brief means a new script: stop whatever was being read.
  useEffect(() => {
    if (!supported) return;
    window.speechSynthesis.cancel();
    setState('idle');
    setProgress(0);
    return () => window.speechSynthesis.cancel();
  }, [script, supported]);

  const toggle = () => {
    if (!supported) return;
    const synth = window.speechSynthesis;
    if (state === 'playing') { synth.pause(); setState('paused'); return; }
    if (state === 'paused') { synth.resume(); setState('playing'); return; }
    synth.cancel();
    const u = new SpeechSynthesisUtterance(script);
    u.rate = 1.02;
    u.onboundary = (e) => setProgress(Math.min(1, e.charIndex / script.length));
    u.onend = () => { setState('idle'); setProgress(0); };
    u.onerror = () => { setState('idle'); setProgress(0); };
    utter.current = u;
    synth.speak(u);
    setState('playing');
  };

  const bars = useMemo(() => Array.from({ length: 36 }, (_, i) => {
    const h = 0.25 + 0.75 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.45));
    return { h: h.toFixed(2), d: `${((i * 73) % 100) / 100 - 1}s` };
  }), []);
  const playing = state === 'playing';

  return (
    <Card className="flex items-center gap-5 p-5 sm:p-6">
      <button type="button" onClick={toggle} disabled={!supported}
        aria-label={playing ? 'Pause audio brief' : state === 'paused' ? 'Resume audio brief' : 'Play audio brief'}
        className="themed grid size-14 shrink-0 place-items-center rounded-full bg-accent text-on-accent hover:scale-[1.04] disabled:opacity-40">
        <Icon name={playing ? 'pause' : 'play'} className={cx('size-6', !playing && 'translate-x-[1px]')} strokeWidth={playing ? 2.4 : 1.8} />
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-ui text-[15px] font-bold text-ink">Listen to today's brief</p>
          <p className="shrink-0 font-ui text-xs font-semibold text-muted">
            {!supported ? 'Not available' : playing ? 'Playing' : state === 'paused' ? 'Paused' : `About ${minutes} min`}
          </p>
        </div>
        <div className={cx('wave mt-3 flex h-9 items-center justify-between', playing && 'playing')} aria-hidden="true">
          {bars.map((b, i) => (
            <span key={i} className={cx('wave-bar h-full w-[3px] rounded-[2px]', i / bars.length <= progress && state !== 'idle' ? 'bg-accent' : 'bg-line')}
              style={{ '--h': b.h, '--d': b.d } as React.CSSProperties} />
          ))}
        </div>
      </div>
    </Card>
  );
}

function SaveToggle({ saved, onToggle, title }: { saved: boolean; onToggle: () => void; title: string }) {
  return (
    <button type="button" onClick={onToggle} aria-pressed={saved} aria-label={saved ? `Remove ${title} from saved` : `Save ${title}`}
      title={saved ? 'Saved' : 'Save'}
      className={cx('themed grid size-8 shrink-0 place-items-center rounded-control hover:bg-surface-2', saved ? 'text-accent' : 'text-muted opacity-60 hover:opacity-100')}>
      <svg viewBox="0 0 24 24" className="size-4" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" aria-hidden="true">
        <path d={PATHS.saved} />
      </svg>
    </button>
  );
}

// A calendar shared as "free/busy only" sends these words instead of meeting names.
const BUSY_ONLY = /^(busy|free|tentative|away|out of office|working elsewhere)$/i;

function Rhythm({ events, savedKeys, toggleSave }: { events: Entry[]; savedKeys: string[]; toggleSave: (e: Entry) => void }) {
  const [all, setAll] = useState(false);
  if (!events.length) return <p className="text-muted">No meetings or events on your calendar today.</p>;
  const shown = all ? events : events.slice(0, 4);
  const hidden = [...new Set(events.filter((e) => BUSY_ONLY.test(e.title.trim())).flatMap((e) => e.sources).map(sourceName))];
  return (
    <>
      {hidden.length > 0 && (
        <p className="mb-2 flex items-start gap-2 rounded-control bg-surface-2 px-3 py-2.5 font-ui text-[13px] font-semibold text-ink themed">
          <Icon name="alert" className="mt-0.5 size-4 shrink-0 text-warn" />
          <span>{hidden.join(' and ')} {hidden.length === 1 ? 'is' : 'are'} shared as busy-only, so meeting names are hidden. Share {hidden.length === 1 ? 'it' : 'them'} with full details and update the link in Vercel.</span>
        </p>
      )}
      <ol className="relative">
        {shown.map((e, i) => (
          <li key={entryKey(e) + i} className="group grid grid-cols-[76px_1fr_auto] items-start gap-4 border-b border-line py-4 last:border-b-0 themed sm:grid-cols-[96px_1fr_auto]">
            <p className="font-ui text-sm font-bold tabular-nums text-ink">{e.time ?? 'All day'}</p>
            <div className="min-w-0">
              <p className="font-medium text-ink">{e.title}</p>
              <p className="mt-0.5 font-ui text-xs font-semibold text-muted"><SourceNames sources={e.sources} /></p>
              {e.flag && <p className="mt-2 flex gap-2 text-sm text-ink"><Icon name="flag" className="mt-0.5 size-4 shrink-0 text-accent" />{e.flag}</p>}
            </div>
            <SaveToggle saved={savedKeys.includes(entryKey(e))} onToggle={() => toggleSave(e)} title={e.title} />
          </li>
        ))}
      </ol>
      {events.length > 4 && (
        <button type="button" onClick={() => setAll((a) => !a)} className="mt-3 font-ui text-sm font-semibold text-accent hover:underline">
          {all ? 'Show fewer' : `Show ${plural(events.length - 4, 'more event')}`}
        </button>
      )}
    </>
  );
}

/* ---------- Brief layouts: by topic (default), by time of day, top three ---------- */

type Layout = 'sections' | 'timeline' | 'focus';
const LAYOUTS: { id: Layout; label: string; blurb: string }[] = [
  { id: 'sections', label: 'By topic', blurb: 'To-dos, projects, school, meetings and email, each with its own heading.' },
  { id: 'timeline', label: 'By time of day', blurb: 'Morning, afternoon and evening, with meetings, tasks and deadlines in order.' },
  { id: 'focus', label: 'Top three', blurb: 'The three things to do first, with everything else folded away.' },
];
// A small drawing of each layout, for the picker in Settings.
function LayoutPreview({ id }: { id: Layout }) {
  const bar = (w: string, tone = 'bg-line') => <span className={cx('block h-1.5 rounded-full', tone)} style={{ width: w }} />;
  const head = (w: string) => <span className="block h-2 rounded-full bg-ink/70" style={{ width: w }} />;
  return (
    <span aria-hidden="true" className="themed block h-[92px] overflow-hidden rounded-[8px] border border-line bg-bg p-2">
      {id === 'sections' && (
        <span className="flex flex-col gap-1.5">
          {['45%', '60%', '35%', '55%'].map((w, i) => (
            <span key={i} className="flex flex-col gap-1">{head(w)}{bar('85%')}{i < 2 && bar('65%')}</span>
          ))}
        </span>
      )}
      {id === 'timeline' && (
        <span className="flex flex-col gap-2">
          {['Morning', 'Afternoon', 'Evening'].map((g) => (
            <span key={g} className="grid grid-cols-[30%_1fr] gap-1.5">
              <span className="block h-2 rounded-full bg-accent" />
              <span className="flex flex-col gap-1">{bar('90%')}{bar('70%')}</span>
            </span>
          ))}
        </span>
      )}
      {id === 'focus' && (
        <span className="flex flex-col gap-1.5">
          {[1, 2, 3].map((n) => (
            <span key={n} className="flex items-center gap-1.5 rounded-[4px] border border-line bg-surface p-1">
              <span className="grid size-3 shrink-0 place-items-center rounded-full bg-accent text-[7px] font-bold leading-none text-on-accent">{n}</span>
              {bar('70%', 'bg-ink/40')}
            </span>
          ))}
          <span className="flex flex-col gap-1 pt-0.5">{bar('80%')}{bar('80%')}</span>
        </span>
      )}
    </span>
  );
}

const GROUP_LABEL: Record<Group, string> = { morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', anytime: 'Any time today' };

interface LayoutProps {
  plan: { todos: Entry[]; events: Entry[] };
  school: School;
  data: Brief | null;
  done: string[];
  doneCount: number;
  toggleDone: (e: Entry) => void;
  savedKeys: string[];
  toggleSave: (e: Entry) => void;
}

// Assignments due today, as brief entries placed by their due time.
function dueToday(school: School): Entry[] {
  return school.assignments.filter((a) => a.dueLabel.startsWith('Today')).map((a) => ({
    title: a.course ? `${a.title} (${a.course})` : a.title,
    group: a.allDay ? 'anytime' : partOfDay(new Date(a.due).getHours()),
    time: a.allDay ? null : `Due ${new Date(a.due).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`,
    sources: ['Canvas'], flag: null, overdue: false, kind: 'assignment',
  }));
}

function PlainRow({ e, icon, savedKeys, toggleSave }: { e: Entry; icon: IconName; savedKeys: string[]; toggleSave: (e: Entry) => void }) {
  return (
    <li className="flex items-start gap-3 rounded-control px-2 py-2.5">
      <span className="themed mt-0.5 grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-accent-soft text-accent"><Icon name={icon} className="size-3.5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-ink">{e.title}</span>
        <span className="mt-0.5 block font-ui text-xs font-semibold text-muted">{e.time ?? 'All day'}<span className="mx-1.5">·</span><SourceNames sources={e.sources} /></span>
        {e.flag && <span className="mt-1.5 flex gap-2 text-sm text-ink"><Icon name="flag" className="mt-0.5 size-4 shrink-0 text-accent" />{e.flag}</span>}
      </span>
      {e.kind === 'event' && <SaveToggle saved={savedKeys.includes(entryKey(e))} onToggle={() => toggleSave(e)} title={e.title} />}
    </li>
  );
}

// The parts every layout keeps: projects, school and email.
function ProjectsBlock({ data }: { data: Brief | null }) {
  return (
    <section aria-labelledby="projects" className="scroll-mt-24">
      <SectionHead id="projects" title="Projects in progress"
        aside={<span className="inline-flex items-center gap-1.5"><TrelloLogo className="size-4" />{data?.projects?.cards.length ? `${data.projects.board}, ${plural(data.projects.cards.length, 'card')}` : 'Trello'}</span>} />
      <ProjectsSection projects={data?.projects} />
    </section>
  );
}
function SchoolBlock({ school }: { school: School }) {
  return (
    <section aria-labelledby="school" className="scroll-mt-24">
      <SectionHead id="school" title="School" aside={<span className="inline-flex items-center gap-1.5"><CanvasLogo className="size-4" />{school.assignments.length ? plural(school.assignments.length, 'assignment') : 'Canvas'}</span>} />
      <SchoolSection school={school} />
    </section>
  );
}
function MailBlock({ data }: { data: Brief | null }) {
  return (
    <section aria-labelledby="mail" className="scroll-mt-24">
      <SectionHead id="mail" title="Important emails" aside="Last 24 hours" />
      <EmailSection email={data?.email ?? null} source={data?.sources.find((x) => x.name === 'Gmail')} />
    </section>
  );
}

function SectionsLayout({ plan, school, data, done, doneCount, toggleDone, savedKeys, toggleSave }: LayoutProps) {
  return (
    <>
      <section aria-labelledby="todo" className="scroll-mt-24">
        <SectionHead id="todo" title="To-do list" aside={plan.todos.length ? `${doneCount} of ${plan.todos.length} done` : undefined} />
        <TodoList tasks={plan.todos} done={done} toggleDone={toggleDone} savedKeys={savedKeys} toggleSave={toggleSave} />
      </section>
      <ProjectsBlock data={data} />
      <SchoolBlock school={school} />
      <section aria-labelledby="rhythm" className="scroll-mt-24">
        <SectionHead id="rhythm" title="Today's rhythm" aside={plan.events.length ? plural(plan.events.length, 'meeting') : undefined} />
        <Rhythm events={plan.events} savedKeys={savedKeys} toggleSave={toggleSave} />
      </section>
      <MailBlock data={data} />
    </>
  );
}

function TimelineLayout({ plan, school, data, done, doneCount, toggleDone, savedKeys, toggleSave }: LayoutProps) {
  const due = dueToday(school);
  const groups = (['morning', 'afternoon', 'evening', 'anytime'] as Group[]).map((g) => ({
    g,
    events: plan.events.filter((e) => e.group === g),
    due: due.filter((e) => e.group === g),
    tasks: plan.todos.filter((e) => e.group === g),
  })).filter((x) => x.events.length + x.due.length + x.tasks.length > 0);
  return (
    <>
      <section aria-labelledby="todo" className="scroll-mt-24">
        <SectionHead id="todo" title="Your day, in order" aside={plan.todos.length ? `${doneCount} of ${plan.todos.length} done` : undefined} />
        {groups.length === 0 && <p className="text-muted">Nothing scheduled or due today.</p>}
        <div id="rhythm" className="scroll-mt-24 space-y-7">
          {groups.map(({ g, events, due: deadlines, tasks }) => (
            <div key={g} className="grid gap-x-6 sm:grid-cols-[120px_1fr]">
              <h3 className="head pt-2.5 text-lg text-accent">{GROUP_LABEL[g]}</h3>
              <div>
                {(events.length > 0 || deadlines.length > 0) && (
                  <ul className="space-y-1">
                    {events.map((e, i) => <PlainRow key={`e${i}`} e={e} icon="calendar" savedKeys={savedKeys} toggleSave={toggleSave} />)}
                    {deadlines.map((e, i) => <PlainRow key={`d${i}`} e={e} icon="school" savedKeys={savedKeys} toggleSave={toggleSave} />)}
                  </ul>
                )}
                {tasks.length > 0 && <TodoList tasks={tasks} done={done} toggleDone={toggleDone} savedKeys={savedKeys} toggleSave={toggleSave} />}
              </div>
            </div>
          ))}
        </div>
      </section>
      <SchoolBlock school={school} />
      <ProjectsBlock data={data} />
      <MailBlock data={data} />
    </>
  );
}

function Folded({ id, title, aside, children }: { id: string; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <details id={id} className="themed group scroll-mt-24 rounded-card border border-line bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <Icon name="back" className="size-4 shrink-0 rotate-180 text-muted transition-transform group-open:rotate-[270deg]" />
        <span className="head flex-1 text-lg text-ink">{title}</span>
        {aside && <span className="font-ui text-xs font-semibold text-muted">{aside}</span>}
      </summary>
      <div className="border-t border-line px-5 py-4">{children}</div>
    </details>
  );
}

function FocusLayout({ plan, school, data, done, toggleDone, savedKeys, toggleSave }: LayoutProps) {
  const action = data?.email?.sections.find((s) => s.key === 'action')?.emails ?? [];
  const overdue = plan.todos.filter((t) => t.overdue && !done.includes(entryKey(t)));
  const open = plan.todos.filter((t) => !t.overdue && !done.includes(entryKey(t)));
  // Overdue work first, then today's deadlines, the first meeting, an email to answer, then other tasks.
  const picks: ({ type: 'task' | 'plain'; e: Entry; icon?: IconName } | { type: 'mail'; m: MailLine })[] = [
    ...overdue.map((e) => ({ type: 'task' as const, e })),
    ...dueToday(school).map((e) => ({ type: 'plain' as const, e, icon: 'school' as IconName })),
    ...plan.events.slice(0, 1).map((e) => ({ type: 'plain' as const, e, icon: 'calendar' as IconName })),
    ...action.slice(0, 1).map((m) => ({ type: 'mail' as const, m })),
    ...open.map((e) => ({ type: 'task' as const, e })),
  ].slice(0, 3);
  const pickedTasks = picks.flatMap((p) => (p.type === 'task' ? [entryKey(p.e)] : []));
  const rest = plan.todos.filter((t) => !pickedTasks.includes(entryKey(t)));
  return (
    <>
      <section aria-labelledby="todo" className="scroll-mt-24">
        <SectionHead id="todo" title="Start here" aside={picks.length ? 'Your top three' : undefined} />
        {picks.length === 0 ? <p className="text-muted">Nothing pressing today. Enjoy the open time.</p> : (
          <ol className="space-y-3">
            {picks.map((p, i) => (
              <li key={i} className="themed flex items-start gap-4 rounded-card border border-line bg-surface p-4 shadow-card">
                <span className="head grid size-9 shrink-0 place-items-center rounded-full bg-accent text-lg text-on-accent">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  {p.type === 'task' && <TodoList tasks={[p.e]} done={done} toggleDone={toggleDone} savedKeys={savedKeys} toggleSave={toggleSave} />}
                  {p.type === 'plain' && <ul><PlainRow e={p.e} icon={p.icon ?? 'calendar'} savedKeys={savedKeys} toggleSave={toggleSave} /></ul>}
                  {p.type === 'mail' && (
                    <div className="flex items-start gap-3 px-2 py-2.5">
                      <span className="themed mt-0.5 grid size-[22px] shrink-0 place-items-center rounded-[6px] bg-accent-soft text-accent"><Icon name="mail" className="size-3.5" /></span>
                      <span className="min-w-0"><span className="block text-ink">Reply to {p.m.from}</span><span className="mt-0.5 block font-ui text-xs font-semibold text-muted">{p.m.subject}</span></span>
                    </div>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}
      </section>
      <div className="space-y-3">
        {rest.length > 0 && (
          <Folded id="also" title="Also on your list" aside={plural(rest.length, 'task')}>
            <TodoList tasks={rest} done={done} toggleDone={toggleDone} savedKeys={savedKeys} toggleSave={toggleSave} />
          </Folded>
        )}
        <Folded id="rhythm" title="Today's meetings" aside={plan.events.length ? plural(plan.events.length, 'meeting') : 'None'}>
          <Rhythm events={plan.events} savedKeys={savedKeys} toggleSave={toggleSave} />
        </Folded>
        <Folded id="school" title="School" aside={school.assignments.length ? plural(school.assignments.length, 'assignment') : 'Canvas'}>
          <SchoolSection school={school} />
        </Folded>
        <Folded id="projects" title="Projects in progress" aside={data?.projects?.cards.length ? plural(data.projects.cards.length, 'card') : 'Trello'}>
          <ProjectsSection projects={data?.projects} />
        </Folded>
        <Folded id="mail" title="Important emails" aside="Last 24 hours">
          <EmailSection email={data?.email ?? null} source={data?.sources.find((x) => x.name === 'Gmail')} />
        </Folded>
      </div>
    </>
  );
}

function TodoList({ tasks, done, toggleDone, savedKeys, toggleSave }: {
  tasks: Entry[]; done: string[]; toggleDone: (e: Entry) => void; savedKeys: string[]; toggleSave: (e: Entry) => void;
}) {
  if (!tasks.length) return <p className="text-muted">Nothing on your to-do list today. Todoist and Trello items due today show up here.</p>;
  return (
    <ul className="space-y-1">
      {tasks.map((t, i) => {
        const k = entryKey(t);
        const isDone = done.includes(k);
        return (
          <li key={k + i} className="flex items-center gap-2">
            <label className="themed flex min-w-0 flex-1 cursor-pointer items-center gap-4 rounded-control px-2 py-2.5 hover:bg-surface-2">
              <input type="checkbox" checked={isDone} onChange={() => toggleDone(t)} className="peer sr-only" />
              <span aria-hidden="true" className={cx('themed grid size-[22px] shrink-0 place-items-center rounded-[6px] border-[1.5px] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent',
                isDone ? 'border-accent bg-accent text-on-accent' : 'border-muted/60 text-transparent')}>
                <Icon name="check" className="size-3.5" strokeWidth={2.6} />
              </span>
              <span className="min-w-0 flex-1">
                <span className={cx('strike text-ink', isDone && 'done')}>{t.title}</span>
                <span className="mt-0.5 block font-ui text-xs font-semibold text-muted">
                  {t.overdue ? <span className="text-warn">Overdue</span> : t.time ?? 'Anytime'}<span className="mx-1.5">·</span><SourceNames sources={t.sources} />
                </span>
              </span>
            </label>
            <SaveToggle saved={savedKeys.includes(k)} onToggle={() => toggleSave(t)} title={t.title} />
          </li>
        );
      })}
    </ul>
  );
}

function WeatherCard({ weather }: { weather: Weather | null | 'error' }) {
  if (weather === 'error') return <Card className="p-6"><p className="text-muted">Weather is unavailable right now.</p></Card>;
  if (!weather) return <Card className="p-6"><div className="skeleton h-5 w-2/3" /><div className="skeleton mt-3 h-4 w-1/2" /></Card>;
  const text = WEATHER_TEXT[weather.code] ?? 'Mixed skies';
  const advice = weather.code >= 51 && weather.code < 70 || weather.code >= 80 && weather.code < 85
    ? 'Bring an umbrella if you head out.'
    : [71, 73, 75, 77, 85, 86].includes(weather.code) ? 'Leave a little early; roads may be slow.'
    : weather.low <= 35 ? 'Cold later on. Take a warm layer.'
    : weather.high >= 85 ? 'A hot one. Keep water close.'
    : 'Comfortable for getting outside between things.';
  return (
    <Card className="flex items-center gap-5 p-6">
      <div className="grid size-12 shrink-0 place-items-center rounded-full bg-accent-soft text-accent themed">
        <Icon name={weatherIcon(weather.code)} className="size-6" />
      </div>
      <div className="min-w-0">
        <p className="font-ui text-[15px] font-bold text-ink">{weather.temp}° and {text.toLowerCase()} in {weather.place}</p>
        <p className="mt-0.5 text-sm text-muted">High {weather.high}°, low {weather.low}°. {advice}</p>
      </div>
    </Card>
  );
}

/* ============================================================
   Muses: each avatar reads the same day through a different lens
   ============================================================ */

interface DayContext {
  focus: Entry | null;
  events: Entry[];
  tasks: Entry[];
  doneCount: number;
  email: Brief['email'];
  sources: Source[];
  weather: Weather | null | 'error';
}

function museGuidance(id: MuseId, c: DayContext): { lead: string; body: string } {
  const reply = c.email?.sections.find((s) => s.key === 'action')?.emails ?? [];
  const overdue = [c.focus, ...c.tasks].filter((e): e is Entry => !!e && e.overdue);
  const firstEvent = c.events.find((e) => e.time);
  const evening = c.events.filter((e) => e.group === 'evening');
  const busiest = (['morning', 'afternoon', 'evening'] as Group[])
    .map((g) => ({ g, n: c.events.filter((e) => e.group === g).length + c.tasks.filter((e) => e.group === g).length }))
    .sort((a, b) => b.n - a.n)[0];
  const broken = c.sources.filter((s) => s.configured && !s.ok);
  const left = c.tasks.length - c.doneCount;
  switch (id) {
    case 'ward':
      return c.focus
        ? { lead: `Guard the time for ${c.focus.title}.`, body: firstEvent ? `Block the stretch before ${firstEvent.time} and keep messages closed until it is done.` : 'Nothing on the calendar competes with it, so start it before anything else.' }
        : { lead: 'Nothing urgent to guard.', body: 'Use the open time for the thing you keep postponing.' };
    case 'scarlet':
      return reply.length
        ? { lead: `${plural(reply.length, 'email')} need${reply.length === 1 ? 's' : ''} you.`, body: `Start with ${reply[0].from}: "${reply[0].subject}". Short replies now save long ones later.` }
        : { lead: 'Your inbox can wait.', body: c.email?.summary || 'No email needs an answer from you today.' };
    case 'shade':
      return firstEvent
        ? { lead: `Your day turns on ${firstEvent.time}.`, body: `Everything before ${firstEvent.title} is your deep-work window. Sequence the hard thing first.` }
        : { lead: 'No fixed points today.', body: 'Set your own: pick a start time for the top of your to-do list and protect it like a meeting.' };
    case 'sunny':
      return c.tasks.length
        ? { lead: c.doneCount ? `${plural(c.doneCount, 'win')} already.` : 'Every win counts.', body: left > 0 ? `${plural(left, 'more task')} after this one. Clear one in the next ten minutes and the rest feel lighter.` : 'Every small task is done. That is a good day.' }
        : { lead: 'A light list today.', body: 'Spend the spare energy on what is next at school and call it a win.' };
    case 'grub':
      return overdue.length
        ? { lead: `${plural(overdue.length, 'thing')} slipped.`, body: `Fix "${overdue[0].title}" first. Overdue work gets heavier every hour it waits.` }
        : { lead: 'Nothing is broken.', body: 'No overdue tasks. Keep it that way by finishing today\'s before tonight.' };
    case 'bones':
      return { lead: 'If you do one thing:', body: c.focus ? `${c.focus.title}. The rest is optional.` : 'Rest properly. That counts.' };
    case 'brute':
      return busiest && busiest.n > 1
        ? { lead: `Your ${busiest.g} is the push.`, body: `${plural(busiest.n, 'item')} land then. Eat before it starts and do not schedule anything new into it.` }
        : { lead: 'The day is evenly spread.', body: 'Keep a steady pace and finish strong before evening.' };
    case 'count':
      return evening.length
        ? { lead: 'Your evening is spoken for.', body: `${evening[0].title}${evening[0].time ? ` at ${evening[0].time}` : ''}. Finish work early enough to arrive rested.` }
        : { lead: 'Your evening is free.', body: 'Decide now when work ends, so it actually does.' };
    case 'ogle':
      return broken.length
        ? { lead: `${plural(broken.length, 'source')} went quiet.`, body: `${broken.map((s) => s.name).join(' and ')} could not be reached, so check them directly today.` }
        : { lead: 'All sources are in view.', body: `VEX read ${plural(c.sources.filter((s) => s.configured).length, 'source')} for this brief. Nothing is hidden.` };
    case 'blip':
      return { lead: 'Pace, not panic.', body: `${plural(c.events.length, 'event')} and ${plural(c.tasks.length + (c.focus ? 1 : 0), 'task')} fit in a normal day. Take a real break between them.` };
    case 'wisp':
      return { lead: 'Leave room to think.', body: 'Keep fifteen quiet minutes before the day ends. Answer the reflection below with a single honest line.' };
    case 'grok': {
      const wx = c.weather && c.weather !== 'error' ? ` ${c.weather.temp}° outside.` : '';
      return { lead: 'Today at a glance.', body: `${plural(c.events.length, 'event')}, ${plural(c.tasks.length + (c.focus ? 1 : 0), 'task')}, ${plural(reply.length, 'email action', 'email actions')}.${wx}` };
    }
  }
}

// The guide is free to pick during first-time setup; after that, one change a week (the server
// enforces it too: lib/store.js mergeState).
const GUIDE_LOCK_DAYS = 7;
interface GuideLock { firstTime: boolean; locked: boolean; until: Date | null }
function GuideNote({ lock, className = '' }: { lock: GuideLock; className?: string }) {
  const thing = 'your guide';
  const text = lock.firstTime
    ? `Pick freely now. Once you start, you can change ${thing} once a week.`
    : lock.locked && lock.until
      ? `You can change ${thing} once a week. Next change: ${lock.until.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}.`
      : `You can change ${thing} once a week. Picking a new one now starts the week again.`;
  return (
    <p className={cx('flex items-start gap-1.5 font-ui text-xs font-semibold text-muted', className)}>
      {lock.locked && <Icon name="lock" className="mt-px size-3.5 shrink-0" />}{text}
    </p>
  );
}

function MusePanel({ museId, setMuse, ctx, lock }: { museId: MuseId; setMuse: (id: MuseId) => void; ctx: DayContext | null; lock: GuideLock }) {
  const muse = MUSES.find((m) => m.id === museId) ?? MUSES[0];
  const guide = ctx ? museGuidance(muse.id, ctx) : null;
  return (
    <Card className="p-6">
      <div className="flex items-center gap-4">
        <div className="themed grid size-16 shrink-0 place-items-center rounded-full border border-line bg-accent-soft">
          <img src={`/avatars/${muse.id}.png`} alt="" className="pixel size-11 object-contain" />
        </div>
        <div>
          <p className="font-ui text-xs font-bold text-accent">Your guide</p>
          <p className="head text-xl text-ink">{muse.name}</p>
          <p className="font-ui text-xs font-semibold text-muted">{muse.role}</p>
        </div>
      </div>
      <div aria-live="polite" className="mt-5 min-h-[92px] border-l-2 border-accent pl-4 themed">
        {guide ? (
          <>
            <p className="font-serif text-lg italic leading-snug text-ink">{guide.lead}</p>
            <p className="mt-1.5 text-[15px] text-muted">{guide.body}</p>
          </>
        ) : (
          <><div className="skeleton h-5 w-3/4" /><div className="skeleton mt-3 h-4 w-full" /></>
        )}
      </div>
      <div role="radiogroup" aria-label="Choose a guide" className="mt-6 grid grid-cols-6 gap-1.5">
        {MUSES.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={m.id === museId} onClick={() => setMuse(m.id)}
            disabled={lock.locked && m.id !== museId}
            title={`${m.name}, ${m.role}`} aria-label={`${m.name}, ${m.role}`}
            className={cx('themed grid aspect-square place-items-center rounded-control border disabled:cursor-not-allowed disabled:opacity-40',
              m.id === museId ? 'border-accent bg-accent-soft' : 'border-transparent enabled:hover:border-line enabled:hover:bg-surface-2')}>
            <img src={`/avatars/${m.id}.png`} alt="" className="pixel size-7 object-contain" />
          </button>
        ))}
      </div>
      <GuideNote lock={lock} className="mt-3" />
    </Card>
  );
}

function ProjectsSection({ projects }: { projects: Projects | null | undefined }) {
  if (!projects) return <p className="text-muted">Trello isn't connected, so there are no projects to show.</p>;
  if (!projects.board) return <p className="text-muted">Add a list with "in progress" in its name to any Trello board, and its cards show up here.</p>;
  if (projects.error && !projects.cards.length) return <p className="text-warn">The {projects.board} cards could not be loaded. Try refreshing.</p>;
  if (!projects.list) {
    return (
      <p className="text-muted">
        {projects.board} has no list with "in progress" in its name{projects.lists.length ? `. Its lists are: ${projects.lists.join(', ')}.` : '.'}
      </p>
    );
  }
  if (!projects.cards.length) return <p className="text-muted">Nothing in {projects.list} on {projects.board} right now.</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {projects.cards.map((c, i) => (
        <li key={c.title + i}>
          <Card as="article" className="flex h-full flex-col p-5">
            <h3 className="font-ui text-[15px] font-bold leading-snug text-ink">
              {c.url ? <a href={c.url} target="_blank" rel="noreferrer" className="hover:text-accent hover:underline">{c.title}</a> : c.title}
            </h3>
            {(c.dueLabel || c.labels.length > 0) && (
              <p className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-ui text-xs font-semibold text-muted">
                {c.dueLabel && (
                  <span className={cx(c.overdue && 'text-warn', c.done && 'line-through')}>
                    {c.overdue ? 'Overdue, ' : 'Due '}{c.dueLabel.replace(/^(Today|Tomorrow|Yesterday)/, (d) => d.toLowerCase())}
                  </span>
                )}
                {c.labels.map((l) => <span key={l} className="text-accent">{l}</span>)}
              </p>
            )}
            {c.excerpt && <p className="mt-2 text-sm text-muted">{c.excerpt}</p>}
            {c.checklist && (
              <div className="mt-auto pt-4">
                <div className="flex justify-between font-ui text-xs font-semibold text-muted">
                  <span>Checklist</span><span>{c.checklist.done} of {c.checklist.total}</span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={`${c.title} checklist`}
                  aria-valuemin={0} aria-valuemax={c.checklist.total} aria-valuenow={c.checklist.done}>
                  <div className="h-full bg-accent themed" style={{ width: `${Math.round((c.checklist.done / c.checklist.total) * 100)}%` }} />
                </div>
              </div>
            )}
          </Card>
        </li>
      ))}
    </ul>
  );
}

function SchoolSection({ school }: { school: School }) {
  const [all, setAll] = useState(false);
  const { assignments } = school;
  const shown = all ? assignments : assignments.slice(0, 6);
  return (
    <div className="space-y-8">
      <div>
        <h3 className="font-ui text-sm font-bold text-ink">Assignments, next two weeks</h3>
        {assignments.length ? (
          <>
            <ol className="mt-1">
              {shown.map((a, i) => {
                const soon = a.dueLabel.startsWith('Today') || a.dueLabel.startsWith('Tomorrow');
                return (
                  <li key={a.title + a.due + i} className="grid grid-cols-[112px_1fr] items-baseline gap-4 border-b border-line py-3 last:border-b-0 themed sm:grid-cols-[150px_1fr]">
                    <p className={cx('font-ui text-sm font-bold tabular-nums', soon ? 'text-accent' : 'text-muted')}>{a.dueLabel}</p>
                    <div className="min-w-0">
                      <p className="font-medium text-ink">{a.title}</p>
                      {a.course && <p className="mt-0.5 font-ui text-xs font-semibold text-muted">{a.course}</p>}
                    </div>
                  </li>
                );
              })}
            </ol>
            {assignments.length > 6 && (
              <button type="button" onClick={() => setAll((v) => !v)} className="mt-3 font-ui text-sm font-semibold text-accent hover:underline">
                {all ? 'Show fewer' : `Show ${plural(assignments.length - 6, 'more assignment')}`}
              </button>
            )}
          </>
        ) : (
          <p className="mt-2 text-muted">Nothing due on Canvas in the next two weeks.</p>
        )}
      </div>
    </div>
  );
}

// The four email cards always show, so the layout stays the same from day to day.
const MAIL_CARDS: { key: string; title: string; icon: IconName; empty: string }[] = [
  { key: 'action', title: 'Action items', icon: 'flag', empty: 'Nothing waiting on you.' },
  { key: 'job', title: 'Job alerts', icon: 'briefcase', empty: 'No job emails today.' },
  { key: 'finance', title: 'Finance', icon: 'coin', empty: 'No money emails today.' },
  { key: 'spam', title: 'Spam and irrelevant', icon: 'trash', empty: 'Nothing to ignore.' },
];

function MailCard({ title, icon, empty, section }: { title: string; icon: IconName; empty: string; section?: MailSection }) {
  const emails = section?.emails ?? [];
  const folded = !!section?.folded;
  const [open, setOpen] = useState(!folded);
  const [all, setAll] = useState(false);
  const shown = all ? emails : emails.slice(0, 4);
  return (
    <Card as="article" className="flex flex-col p-5">
      <div className="flex items-center gap-3">
        <span className="themed grid size-9 shrink-0 place-items-center rounded-control bg-accent-soft text-accent"><Icon name={icon} className="size-[18px]" /></span>
        <h3 className="font-ui text-[15px] font-bold text-ink">{title}</h3>
        <span className="ml-auto font-ui text-sm font-bold tabular-nums text-muted">{emails.length}</span>
      </div>
      {!emails.length ? (
        <p className="mt-4 text-sm text-muted">{empty}</p>
      ) : !open ? (
        <button type="button" onClick={() => setOpen(true)} aria-expanded={false} className="mt-4 self-start font-ui text-sm font-semibold text-accent hover:underline">
          Show {plural(emails.length, 'email')}
        </button>
      ) : (
        <>
          <ul className="mt-3 divide-y divide-line">
            {shown.map((m, i) => (
              <li key={i} className="grid grid-cols-[1fr_auto] gap-x-3 py-2.5">
                <p className="flex min-w-0 items-center gap-2 font-ui text-sm font-bold text-ink">
                  {m.unread && <span aria-label="Unread" className="size-1.5 shrink-0 rounded-full bg-accent" />}
                  <span className="truncate">{m.from}</span>
                </p>
                <p className="font-ui text-xs font-semibold text-muted">{m.time}</p>
                <p className={cx('col-span-2 truncate text-sm text-muted', m.unread && 'pl-3.5')}>{m.subject}</p>
              </li>
            ))}
          </ul>
          <div className="mt-auto flex gap-4 pt-2">
            {emails.length > 4 && (
              <button type="button" onClick={() => setAll((v) => !v)} className="font-ui text-sm font-semibold text-accent hover:underline">
                {all ? 'Show fewer' : `Show ${plural(emails.length - 4, 'more email')}`}
              </button>
            )}
            {folded && (
              <button type="button" onClick={() => setOpen(false)} className="font-ui text-sm font-semibold text-muted hover:text-ink">Hide</button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

// Small marks so each inbox is recognisable at a glance.
function GmailLogo({ className = 'size-8' }: { className?: string }) {
  return <img src="/logos/gmail.png" alt="" aria-hidden="true" draggable={false} className={cx('object-contain', className)} />;
}

function OutlookLogo({ className = 'size-8' }: { className?: string }) {
  return <img src="/logos/outlook.png" alt="" aria-hidden="true" draggable={false} className={cx('object-contain', className)} />;
}

// Mail sent to a school address. Kept under the 'outlook' key so saved briefs still read.
function SchoolMailLogo({ className = 'size-8' }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cx('grid shrink-0 place-items-center rounded-[22%] bg-accent-soft text-accent', className)}>
      <Icon name="school" className="size-[62%]" />
    </span>
  );
}

const INBOXES: { key: 'gmail' | 'outlook'; title: string; Logo: typeof GmailLogo; empty: string }[] = [
  { key: 'gmail', title: 'Gmail', Logo: GmailLogo, empty: 'No new Gmail in the last 24 hours.' },
  { key: 'outlook', title: 'School', Logo: SchoolMailLogo, empty: 'No school email yet. Forward your school email to Gmail and it shows up here.' },
];

function EmailSection({ email, source }: { email: Brief['email']; source?: Source }) {
  const [open, setOpen] = useState<'gmail' | 'outlook' | null>(null);
  if (!source?.configured) return <p className="text-muted">Gmail isn't connected, so there are no emails to sort.</p>;
  const sections = email?.sections ?? [];
  // The same four cards for each inbox, holding only that inbox's mail.
  const forInbox = (key: 'gmail' | 'outlook'): MailSection[] => sections
    .map((sec) => ({ ...sec, emails: sec.emails.filter((m) => (m.account ?? 'gmail') === key) }))
    .filter((sec) => sec.emails.length);
  const shown = open ? forInbox(open) : [];
  const find = (key: string) => shown.find((x) => x.key === key);
  const unsorted = find('unsorted');
  return (
    <div className="space-y-5">
      {email?.summary && <p className="max-w-[62ch] text-[17px] leading-relaxed text-ink">{email.summary}</p>}
      <div role="tablist" aria-label="Inbox" className="grid gap-3 sm:grid-cols-2">
        {INBOXES.map(({ key, title, Logo }) => {
          const secs = forInbox(key);
          const total = secs.reduce((n, x) => n + x.emails.length, 0);
          const count = (k: string) => secs.find((x) => x.key === k)?.emails.length ?? 0;
          const active = open === key;
          return (
            <button key={key} type="button" role="tab" aria-selected={active} aria-controls="inbox-panel" onClick={() => setOpen(active ? null : key)}
              className={cx('themed flex items-center gap-4 rounded-card border p-5 text-left',
                active ? 'border-accent bg-accent-soft' : 'border-line bg-surface shadow-card hover:border-muted')}>
              <span className="themed grid size-14 shrink-0 place-items-center rounded-control bg-white"><Logo className="size-9" /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="font-ui text-lg font-bold text-ink">{title}</span>
                  <span className="font-ui text-sm font-bold tabular-nums text-muted">{plural(total, 'email')}</span>
                </span>
                <span className="mt-1 block truncate font-ui text-xs font-semibold text-muted">
                  {total ? `${count('action')} action, ${count('job')} job, ${count('finance')} finance, ${count('spam')} spam` : key === 'outlook' ? 'Not forwarded yet' : 'Nothing new'}
                </span>
              </span>
              <svg viewBox="0 0 24 24" className={cx('size-5 shrink-0 text-muted transition-transform duration-200', active && 'rotate-180')} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
            </button>
          );
        })}
      </div>
      {open && (
        <div id="inbox-panel" role="tabpanel" aria-label={`${open === 'gmail' ? 'Gmail' : 'Outlook'} categories`}>
          {!shown.length ? (
            <p className="text-muted">{INBOXES.find((x) => x.key === open)?.empty}</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {MAIL_CARDS.map((c) => <MailCard key={open + c.key} title={c.title} icon={c.icon} empty={c.empty} section={find(c.key)} />)}
              {unsorted && <MailCard key={open + 'unsorted'} title="Not sorted this time" icon="mail" empty="" section={unsorted} />}
            </div>
          )}
        </div>
      )}
      {!open && <p className="font-ui text-sm font-semibold text-muted">Choose an inbox to see its emails by category.</p>}
    </div>
  );
}

function SourcesCard({ sources }: { sources: Source[] }) {
  const shown = sources.filter((s) => !(s.name === 'Google (business)' && !s.configured));
  return (
    <Card className="p-6">
      <p className="font-ui text-sm font-bold text-ink">Sources</p>
      <ul className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2">
        {shown.map((s) => (
          <li key={s.name} className="flex items-center gap-2 font-ui text-[13px] font-semibold text-ink" title={!s.configured ? 'Not set up' : s.ok ? 'Connected' : "Couldn't reach"}>
            <span className="relative shrink-0">
              <SourceLogo name={s.name} className="size-5" />
              <span aria-hidden="true" className={cx('absolute -bottom-0.5 -right-0.5 size-2 rounded-full ring-2 ring-surface', !s.configured ? 'bg-line' : s.ok ? 'bg-good' : 'bg-warn')} />
            </span>
            <span className="truncate">{sourceName(s.name)}</span>
            <span className="sr-only">{!s.configured ? 'not set up' : s.ok ? 'connected' : 'could not be reached'}</span>
          </li>
        ))}
      </ul>
      {shown.some((s) => s.configured && !s.ok) && (
        <ul className="mt-4 space-y-2 border-t border-line pt-3 themed">
          {shown.filter((s) => s.configured && !s.ok).map((s) => (
            <li key={s.name} className="text-[13px] leading-snug text-muted">
              <span className="font-ui font-bold text-warn">{sourceName(s.name)}:</span> {s.error || "couldn't be reached"}.
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function SavedCard({ items, remove }: { items: { key: string; title: string; time: string | null }[]; remove: (key: string) => void }) {
  return (
    <Card className="p-6">
      <h2 id="saved" className="flex scroll-mt-24 items-center gap-2 font-ui text-sm font-bold text-ink"><Icon name="saved" className="size-4 text-accent" />Saved for today</h2>
      {items.length ? (
        <ul className="mt-2">
          {items.map((s) => (
            <li key={s.key} className="flex items-center justify-between gap-3 border-b border-line py-2 last:border-b-0 themed">
              <span className="min-w-0"><span className="block truncate text-sm text-ink">{s.title}</span>{s.time && <span className="font-ui text-xs font-semibold text-muted">{s.time}</span>}</span>
              <button type="button" onClick={() => remove(s.key)} aria-label={`Remove ${s.title}`} className="grid size-7 place-items-center rounded-control text-muted hover:bg-surface-2 hover:text-ink">
                <Icon name="close" className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-muted">Use the bookmark on any item to keep it here for the day.</p>
      )}
    </Card>
  );
}

/* ============================================================
   Profile page
   ============================================================ */

interface Device { id: string; userAgent?: string | null; createdAt: string; updatedAt: string }

// "Chrome on Mac" from a browser's user agent; good enough to tell devices apart.
function deviceName(ua?: string | null): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : 'A browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

const longDate = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
function lastActive(iso: string, now: Date): string {
  const d = new Date(iso);
  const days = Math.round((new Date(now.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 864e5);
  return days <= 0 ? 'Active today' : days === 1 ? 'Active yesterday' : `Active ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

function Avatar({ account, museId }: { account: Account; museId: MuseId }) {
  const [broken, setBroken] = useState(false);
  const initials = account.name.split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';
  return (
    <div className="relative w-fit shrink-0">
      {account.image && !broken
        ? <img src={account.image} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} className="size-20 rounded-full object-cover ring-1 ring-line" />
        : <div className="grid size-20 place-items-center rounded-full bg-accent-soft font-ui text-2xl font-bold text-accent ring-1 ring-line">{initials}</div>}
      <span className="absolute -bottom-1 -right-1 grid size-9 place-items-center rounded-full border border-line bg-surface shadow-card" title="Your guide">
        <img src={`/avatars/${museId}.png`} alt="" className="pixel size-6 object-contain" />
      </span>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-line py-3.5 last:border-b-0 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
      <dt className="font-ui text-sm font-semibold text-muted">{label}</dt>
      <dd className="min-w-0 break-words font-ui text-[15px] font-semibold text-ink sm:text-right">{children}</dd>
    </div>
  );
}

type ToolId = 'canvas' | 'gcal' | 'gmail' | 'gtasks' | 'todoist' | 'trello' | 'ical';
interface ToolStatus { available: boolean; connected: boolean; label: string | null; since: string | null }
// link: connected by pasting a calendar feed link, with how to find it.
const TOOL_INFO: { id: ToolId; name: string; logo: typeof TodoistLogo; reads: string; link?: { help: ReactNode; placeholder: string } }[] = [
  { id: 'canvas', name: 'Canvas', logo: CanvasLogo, reads: 'Assignments due in the next two weeks', link: {
    help: <>In Canvas, open <b className="text-ink">Calendar</b>, then <b className="text-ink">Calendar Feed</b> (bottom right), and copy the link. Keep it private: anyone with it can see your assignments.</>,
    placeholder: 'https://school.instructure.com/feeds/calendars/user_….ics' } },
  { id: 'gcal', name: 'Google Calendar', logo: GoogleCalendarLogo, reads: "Today's events from your calendars" },
  { id: 'gmail', name: 'Gmail', logo: GmailLogo, reads: 'Last 24 hours of inbox: sender, subject, first line' },
  { id: 'gtasks', name: 'Google Tasks', logo: GoogleTasksLogo, reads: 'Tasks due today and overdue' },
  { id: 'todoist', name: 'Todoist', logo: TodoistLogo, reads: "Today's and overdue tasks" },
  { id: 'trello', name: 'Trello', logo: TrelloLogo, reads: 'Cards due today, from every board' },
  { id: 'ical', name: 'Another calendar', logo: CalendarLinkLogo, reads: 'Moodle, Blackboard, Brightspace, Apple, Outlook, timetables', link: {
    help: <>Paste a calendar feed link (it often ends in <b className="text-ink">.ics</b>). Moodle: Calendar, then Export calendar. Blackboard: Calendar, then Share calendar. Brightspace: Calendar, then Subscribe. Outlook: Settings, Calendar, Shared calendars, Publish, then the ICS link. Keep it private.</>,
    placeholder: 'https://…/calendar.ics' } },
];
const GOOGLE_TOOLS: ToolId[] = ['gcal', 'gmail', 'gtasks'];
const connectHref = (id: ToolId) => (GOOGLE_TOOLS.includes(id) ? `/api/google-connect?tool=${id}` : `/api/${id}-connect`);
const CONNECT_RESULT: Record<string, string> = {
  'connected=todoist': 'Todoist is connected. Your brief now includes your tasks.',
  'connected=trello': 'Trello is connected. Your brief now includes your cards.',
  'connect_error=todoist': "Todoist wasn't connected. Try again.",
  'connect_error=trello': "Trello wasn't connected. Try again.",
  'connected=gcal': 'Google Calendar is connected. Your brief now includes your events.',
  'connected=gmail': 'Gmail is connected. Your brief now includes your inbox.',
  'connect_error=gcal': "Google Calendar wasn't connected. Try again, and leave the permission box ticked.",
  'connect_error=gmail': "Gmail wasn't connected. Try again, and leave the permission box ticked.",
  'connect_error=google': "Google wasn't connected. Try again.",
  'connected=gtasks': 'Google Tasks is connected. Your brief now includes your tasks.',
  'connect_error=gtasks': "Google Tasks wasn't connected. Try again, and leave the permission box ticked.",
};

// onLeave: called just before the browser goes to a service to connect it (the setup walkthrough
// uses it to come back to the right step).
function ConnectedTools({ notice, onChange, onLeave }: { notice: string; onChange: () => void; onLeave?: () => void }) {
  const [data, setData] = useState<{ owner: boolean; tools: Record<ToolId, ToolStatus> } | 'error' | null>(null);
  const [busy, setBusy] = useState<ToolId | null>(null);
  const [linkForm, setLinkForm] = useState<{ tool: ToolId | null; link: string; error: string; saving: boolean }>({ tool: null, link: '', error: '', saving: false });
  const loadTools = useCallback(async () => {
    try {
      const res = await fetch('/api/connections');
      if (!res.ok) throw new Error();
      setData(await res.json());
    } catch {
      setData('error');
    }
  }, []);
  useEffect(() => { void loadTools(); }, [loadTools]);

  const disconnect = async (id: ToolId) => {
    setBusy(id);
    await fetch(`/api/connections?provider=${id}`, { method: 'DELETE' }).catch(() => {});
    await loadTools();
    setBusy(null);
    onChange();
  };

  const saveLink = async (e: React.FormEvent) => {
    e.preventDefault();
    setLinkForm((f) => ({ ...f, saving: true, error: '' }));
    try {
      const res = await fetch('/api/connections', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: linkForm.tool, link: linkForm.link }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't save the link. Try again.");
      setLinkForm({ tool: null, link: '', error: '', saving: false });
      await loadTools();
      onChange();
    } catch (err) {
      setLinkForm((f) => ({ ...f, saving: false, error: err instanceof Error ? err.message : "Couldn't save the link. Try again." }));
    }
  };

  return (
    <Card className="p-6 sm:p-7" id="tools">
      <SectionHead title="Connected tools" />
      {notice && <p className="mb-3 rounded-control bg-accent-soft p-3 font-ui text-sm font-semibold text-ink" aria-live="polite">{notice}</p>}
      {data === null && <div className="skeleton h-12 w-full" />}
      {data === 'error' && <p className="font-ui text-sm text-muted">Couldn't load your tools.</p>}
      {data && data !== 'error' && (
        <>
          <ul>
            {TOOL_INFO.map(({ id, name, logo: Logo, reads, link }) => {
              // A tool the server doesn't know yet (an older deploy) shows as not available.
              const t = data.tools[id] ?? { available: false, connected: false, label: null, since: null };
              const open = linkForm.tool === id;
              return (
                <li key={id} className="border-b border-line py-3.5 last:border-b-0">
                <div className="flex items-center gap-3">
                  <Logo className="size-9 shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="font-ui text-[15px] font-semibold text-ink">{name}</p>
                    <p className="truncate font-ui text-xs text-muted">
                      {t.connected ? `Connected${t.label ? ` as ${t.label}` : ''}` : t.available ? reads : 'Not available yet'}
                    </p>
                  </div>
                  {t.connected ? (
                    <button type="button" onClick={() => disconnect(id)} disabled={busy === id}
                      className="themed shrink-0 rounded-control border border-line px-3 py-1.5 font-ui text-[13px] font-semibold text-ink hover:bg-surface-2 disabled:opacity-60">
                      {busy === id ? 'Disconnecting…' : 'Disconnect'}
                    </button>
                  ) : link && t.available ? (
                    <button type="button" onClick={() => setLinkForm({ tool: open ? null : id, link: '', error: '', saving: false })} aria-expanded={open}
                      className={cx('themed shrink-0 rounded-control px-3 py-1.5 font-ui text-[13px] font-semibold',
                        open ? 'border border-line text-ink hover:bg-surface-2' : 'bg-accent text-on-accent hover:opacity-90')}>
                      {open ? 'Cancel' : 'Add link'}
                    </button>
                  ) : t.available ? (
                    <a href={connectHref(id)} onClick={onLeave}
                      className="themed shrink-0 rounded-control bg-accent px-3 py-1.5 font-ui text-[13px] font-semibold text-on-accent hover:opacity-90">
                      Connect
                    </a>
                  ) : null}
                </div>
                {link && !t.connected && open && (
                  <form onSubmit={saveLink} className="mt-3 space-y-2">
                    <label htmlFor={`${id}-link`} className="block font-ui text-xs text-muted">{link.help}</label>
                    <div className="flex gap-2">
                      <input id={`${id}-link`} type="url" inputMode="url" autoComplete="off" spellCheck={false} required autoFocus
                        placeholder={link.placeholder}
                        value={linkForm.link} onChange={(e) => setLinkForm((f) => ({ ...f, link: e.target.value }))}
                        className="themed min-w-0 flex-1 rounded-control border border-line bg-surface px-3 py-1.5 font-ui text-[13px] text-ink placeholder:text-muted" />
                      <button type="submit" disabled={linkForm.saving || !linkForm.link.trim()}
                        className="themed shrink-0 rounded-control bg-accent px-3 py-1.5 font-ui text-[13px] font-semibold text-on-accent hover:opacity-90 disabled:opacity-60">
                        {linkForm.saving ? 'Checking…' : 'Save'}
                      </button>
                    </div>
                    {linkForm.error && <p className="font-ui text-xs font-semibold text-warn" role="alert">{linkForm.error}</p>}
                  </form>
                )}
                </li>
              );
            })}
          </ul>
          <p className="mt-3 font-ui text-xs text-muted">
            VEX only reads. It never changes, sends or deletes anything.{data.owner ? " As the owner, the site's tools are on for you too." : ''}
          </p>
        </>
      )}
    </Card>
  );
}

interface PastDay { day: string; status: Brief['status']; note: string; tasks: number; events: number; assignments: number; emails: number }
// "2026-12-05" -> "Saturday, December 5". Built from parts so it is the same day in any time zone.
const pastDate = (day: string) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
};
// Ticks are stored under "2026-12-5" (no leading zeros).
const tickKey = (day: string) => day.split('-').map(Number).join('-');

function PastBrief({ day, doneKeys, onBack }: { day: string; doneKeys: string[]; onBack: () => void }) {
  const [brief, setBrief] = useState<Brief | 'error' | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/history?day=${day}`)
      .then((r) => { if (!r.ok) throw new Error(); return r.json() as Promise<{ brief: Brief }>; })
      .then((b) => { if (!cancelled) setBrief(b.brief); })
      .catch(() => { if (!cancelled) setBrief('error'); });
    return () => { cancelled = true; };
  }, [day]);
  const entries = brief && brief !== 'error' ? brief.entries ?? [] : [];
  const tasks = entries.filter((e) => e.kind === 'task');
  const events = entries.filter((e) => e.kind === 'event');
  const action = brief && brief !== 'error' ? brief.email?.sections.find((s) => s.key === 'action')?.emails ?? [] : [];
  const assignments = brief && brief !== 'error' ? brief.school?.assignments ?? [] : [];
  return (
    <>
      <button type="button" onClick={onBack}
        className="themed -ml-2 inline-flex items-center gap-2 rounded-control px-2 py-1.5 font-ui text-sm font-semibold text-muted hover:bg-surface-2 hover:text-ink">
        <Icon name="back" className="size-4" />All past briefs
      </button>
      <h1 id="history-title" className="head mt-6 text-[clamp(32px,5vw,44px)] leading-tight text-ink">{pastDate(day)}</h1>
      {brief === null && <div className="mt-8 space-y-4"><div className="skeleton h-6 w-2/3" /><div className="skeleton h-32 w-full" /></div>}
      {brief === 'error' && <p className="mt-6 text-muted">Couldn't load this brief.</p>}
      {brief && brief !== 'error' && (
        <div className="mt-6 space-y-8">
          {brief.note ? <p className="max-w-[60ch] font-serif text-[21px] leading-snug text-ink">{brief.note}</p>
            : brief.message ? <p className="max-w-[60ch] text-[17px] text-muted">{brief.message}</p> : null}
          <div className="grid gap-6 md:grid-cols-2">
            <Card className="p-6">
              <SectionHead title="To-do list" aside={tasks.length ? `${tasks.filter((t) => doneKeys.includes(entryKey(t))).length} of ${tasks.length} done` : undefined} />
              {tasks.length ? (
                <ul className="space-y-2.5">
                  {tasks.map((t) => {
                    const isDone = doneKeys.includes(entryKey(t));
                    return (
                      <li key={entryKey(t)} className="flex items-start gap-2.5">
                        <Icon name="check" className={cx('mt-1 size-4 shrink-0', isDone ? 'text-good' : 'text-line')} strokeWidth={2.4} />
                        <span className={cx('text-[15px]', isDone ? 'text-muted line-through' : 'text-ink')}>{t.title}</span>
                        <span className="sr-only">{isDone ? 'done' : 'not done'}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : <p className="text-muted">No tasks that day.</p>}
            </Card>
            <Card className="p-6">
              <SectionHead title="Meetings" />
              {events.length ? (
                <ul className="space-y-2.5">
                  {events.map((e) => (
                    <li key={entryKey(e)} className="flex gap-3 text-[15px]">
                      <span className="w-32 shrink-0 font-ui text-sm font-semibold text-muted">{e.time ?? 'All day'}</span>
                      <span className="min-w-0 text-ink">{e.title}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-muted">No meetings that day.</p>}
            </Card>
            <Card className="p-6">
              <SectionHead title="Email" />
              {brief.email?.summary ? <p className="text-[15px] text-ink">{brief.email.summary}</p> : <p className="text-muted">No email summary that day.</p>}
              {action.length > 0 && (
                <ul className="mt-4 space-y-2 border-t border-line pt-3">
                  {action.map((m, i) => (
                    <li key={i} className="text-sm"><span className="font-ui font-semibold text-ink">{m.from}</span><span className="text-muted">: {m.subject}</span></li>
                  ))}
                </ul>
              )}
            </Card>
            <Card className="p-6">
              <SectionHead title="School" />
              {assignments.length ? (
                <ul className="space-y-2">
                  {assignments.slice(0, 6).map((a, i) => (
                    <li key={i} className="flex justify-between gap-3 text-[15px]"><span className="min-w-0 text-ink">{a.title}</span><span className="shrink-0 font-ui text-sm text-muted">{a.dueLabel}</span></li>
                  ))}
                  {assignments.length > 6 && <li className="font-ui text-sm text-muted">and {plural(assignments.length - 6, 'more')}</li>}
                </ul>
              ) : <p className="text-muted">Nothing due on Canvas then.</p>}
            </Card>
          </div>
        </div>
      )}
    </>
  );
}

function HistoryPage({ doneMap, onBack }: { doneMap: Record<string, string[]>; onBack: () => void }) {
  const [days, setDays] = useState<PastDay[] | 'error' | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/history')
      .then((r) => { if (!r.ok) throw new Error(); return r.json() as Promise<{ days: PastDay[] }>; })
      .then((b) => setDays(b.days))
      .catch(() => setDays('error'));
  }, []);
  const show = (day: string | null) => { setOpen(day); window.scrollTo(0, 0); };
  return (
    <main id="top" className="mx-auto max-w-[1040px] px-5 pb-16 pt-8 sm:px-8 sm:pt-12" aria-labelledby="history-title">
      {open ? <PastBrief day={open} doneKeys={doneMap[tickKey(open)] ?? []} onBack={() => show(null)} /> : (
        <>
          <button type="button" onClick={onBack}
            className="themed -ml-2 inline-flex items-center gap-2 rounded-control px-2 py-1.5 font-ui text-sm font-semibold text-muted hover:bg-surface-2 hover:text-ink">
            <Icon name="back" className="size-4" />Today's brief
          </button>
          <h1 id="history-title" className="head mt-6 text-[clamp(32px,5vw,44px)] leading-tight text-ink">Past briefs</h1>
          <p className="mt-2 text-muted">The last 30 days. Briefs are kept for 60 days.</p>
          {days === null && <div className="mt-8 space-y-3"><div className="skeleton h-20 w-full" /><div className="skeleton h-20 w-full" /></div>}
          {days === 'error' && <p className="mt-8 text-muted">Couldn't load your past briefs.</p>}
          {Array.isArray(days) && days.length === 0 && <p className="mt-8 text-muted">No past briefs yet. Come back tomorrow.</p>}
          {Array.isArray(days) && days.length > 0 && (
            <ul className="mt-8 space-y-3">
              {days.map((d) => {
                const ticked = (doneMap[tickKey(d.day)] ?? []).length;
                const bits = [d.tasks && plural(d.tasks, 'task'), d.events && plural(d.events, 'meeting'), d.emails && plural(d.emails, 'email'), d.assignments && plural(d.assignments, 'assignment')].filter(Boolean);
                return (
                  <li key={d.day}>
                    <button type="button" onClick={() => show(d.day)}
                      className="themed flex w-full items-center gap-4 rounded-card border border-line bg-surface p-5 text-left shadow-card hover:bg-surface-2">
                      <span className="min-w-0 flex-1">
                        <span className="block font-ui text-[15px] font-bold text-ink">{pastDate(d.day)}</span>
                        <span className="mt-1 block truncate text-sm text-muted">{d.note || (bits.length ? bits.join(' · ') : 'Nothing was due')}</span>
                        {d.note && bits.length > 0 && <span className="mt-1 block font-ui text-xs font-semibold text-muted">{bits.join(' · ')}{ticked ? ` · ${ticked} ticked off` : ''}</span>}
                      </span>
                      <Icon name="back" className="size-4 shrink-0 rotate-180 text-muted" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </main>
  );
}

function ProfilePage({ account, profile, theme, now, connectNotice, onBack, onEdit, onSignOut, onToolsChange }: {
  account: Account; profile: Profile; theme: Theme; now: Date; connectNotice: string;
  onBack: () => void; onEdit: () => void; onSignOut: () => void; onToolsChange: () => void;
}) {
  const [info, setInfo] = useState<{ tools: boolean; briefs: number; limit: number } | null>(null);
  const [devices, setDevices] = useState<{ list: Device[]; current: string | null } | 'error' | null>(null);
  const [revoking, setRevoking] = useState<'idle' | 'busy' | 'done' | 'failed'>('idle');
  const [deleting, setDeleting] = useState<'idle' | 'confirm' | 'busy' | 'failed'>('idle');
  const deleteAccount = async () => {
    setDeleting('busy');
    try {
      const res = await fetch('/api/account', { method: 'DELETE' });
      if (!res.ok) throw new Error();
      // Clear this browser's copy and its sign-in cookie, then start over at the sign-in page.
      for (const k of Object.keys(localStorage)) if (k.startsWith('muse')) localStorage.removeItem(k);
      await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
      window.location.replace('/');
    } catch {
      setDeleting('failed');
    }
  };
  const muse = MUSES.find((m) => m.id === profile.muse) ?? MUSES[0];
  const themeLabel = THEMES.find((t) => t.id === theme)?.label ?? theme;

  const loadDevices = useCallback(async () => {
    try {
      const [list, session] = await Promise.all([
        fetch('/api/auth/list-sessions').then((r) => { if (!r.ok) throw new Error(); return r.json() as Promise<Device[]>; }),
        fetch('/api/auth/get-session').then((r) => r.json() as Promise<{ session?: { id: string } } | null>).catch(() => null),
      ]);
      const current = session?.session?.id ?? null;
      list.sort((a, b) => Number(b.id === current) - Number(a.id === current) || b.updatedAt.localeCompare(a.updatedAt));
      setDevices({ list, current });
    } catch {
      setDevices('error');
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/me').then((r) => (r.ok ? r.json() : null)).then((me) => {
      if (!cancelled && me) setInfo({ tools: !!me.access?.tools, briefs: me.usage?.briefs ?? 0, limit: me.usage?.limit ?? 10 });
    }).catch(() => {});
    void loadDevices();
    return () => { cancelled = true; };
  }, [loadDevices]);

  const signOutOthers = async () => {
    setRevoking('busy');
    try {
      const res = await fetch('/api/auth/revoke-other-sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error();
      setRevoking('done');
      await loadDevices();
    } catch {
      setRevoking('failed');
    }
  };

  const others = devices && devices !== 'error' ? devices.list.filter((d) => d.id !== devices.current).length : 0;
  const pct = info && info.limit > 0 ? Math.min(100, Math.round((info.briefs / info.limit) * 100)) : 0;

  return (
    <main id="top" className="mx-auto max-w-[1040px] px-5 pb-16 pt-8 sm:px-8 sm:pt-12" aria-labelledby="profile-title">
      <button type="button" onClick={onBack}
        className="themed -ml-2 inline-flex items-center gap-2 rounded-control px-2 py-1.5 font-ui text-sm font-semibold text-muted hover:bg-surface-2 hover:text-ink">
        <Icon name="back" className="size-4" />Today's brief
      </button>

      <header className="mt-6 flex flex-col gap-6 sm:flex-row sm:items-center">
        <Avatar account={account} museId={profile.muse} />
        <div className="min-w-0">
          <h1 id="profile-title" className="head text-[clamp(32px,5vw,44px)] leading-tight text-ink">{account.name || profile.name}</h1>
          <p className="mt-1 break-words font-ui text-[15px] text-muted">{account.email}</p>
          <p className="mt-3 inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1 font-ui text-xs font-semibold text-ink">
            <GoogleG className="size-3.5" />Signed in with Google
          </p>
        </div>
      </header>

      <div className="mt-10 grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <Card className="p-6 sm:p-7">
            <SectionHead title="Account" />
            <dl>
              <Row label="Full name">{account.name || '—'}</Row>
              <Row label="Email">{account.email}</Row>
              <Row label="Sign-in method">Google</Row>
              <Row label="Member since">{account.since ? longDate(account.since) : '—'}</Row>
              <Row label="Your tools">
                {!info ? <span className="text-muted">Checking…</span>
                  : info.tools
                    ? <span className="inline-flex items-center gap-1.5 text-good"><Icon name="check" className="size-4" strokeWidth={2.4} />Connected</span>
                    : <span className="text-muted">Not connected yet</span>}
              </Row>
            </dl>
          </Card>

          <ConnectedTools notice={connectNotice} onChange={onToolsChange} />

          <Card className="p-6 sm:p-7">
            <SectionHead title="Preferences" aside={
              <button type="button" onClick={onEdit} className="themed rounded-control border border-line px-3 py-1.5 font-ui text-[13px] font-semibold text-ink hover:bg-surface-2">Edit</button>
            } />
            <dl>
              <Row label="Called">{profile.name || '—'}</Row>
              <Row label="Guide">
                <span className="inline-flex items-center gap-2"><img src={`/avatars/${muse.id}.png`} alt="" className="pixel size-5 object-contain" />{muse.name}</span>
              </Row>
              <Row label="Design">{themeLabel}</Row>
            </dl>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="p-6 sm:p-7">
            <SectionHead title="Today" />
            {!info ? <div className="skeleton h-12 w-full" /> : (
              <>
                <p className="font-ui text-[15px] font-semibold text-ink">
                  {info.briefs} of {info.limit} new {info.limit === 1 ? 'brief' : 'briefs'} used
                </p>
                <div className="mt-3 h-2 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={info.limit} aria-valuenow={info.briefs} aria-label="New briefs used today">
                  <div className={cx('h-full rounded-full', pct >= 100 ? 'bg-warn' : 'bg-accent')} style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-3 font-ui text-sm text-muted">Opening today's saved brief is free. Only Refresh counts. Resets each day.</p>
              </>
            )}
          </Card>

          <Card className="p-6 sm:p-7">
            <SectionHead title="Devices" aside={devices && devices !== 'error' ? plural(devices.list.length, 'device') : undefined} />
            {devices === null && <div className="skeleton h-12 w-full" />}
            {devices === 'error' && <p className="font-ui text-sm text-muted">Couldn't load your devices.</p>}
            {devices && devices !== 'error' && (
              <ul>
                {devices.list.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 border-b border-line py-3 last:border-b-0">
                    <span className="grid size-9 shrink-0 place-items-center rounded-control bg-surface-2 text-muted"><Icon name={/iPhone|Android/.test(d.userAgent ?? '') ? 'phone' : 'device'} className="size-4" /></span>
                    <div className="min-w-0">
                      <p className="font-ui text-[15px] font-semibold text-ink">{deviceName(d.userAgent)}</p>
                      <p className="font-ui text-xs text-muted">
                        {d.id === devices.current ? 'This device' : lastActive(d.updatedAt, now)} · Signed in {new Date(d.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {others > 0 && (
              <button type="button" onClick={signOutOthers} disabled={revoking === 'busy'}
                className="themed mt-4 rounded-control border border-line px-4 py-2 font-ui text-sm font-semibold text-ink hover:bg-surface-2 disabled:opacity-60">
                {revoking === 'busy' ? 'Signing out…' : 'Sign out of other devices'}
              </button>
            )}
            {revoking === 'done' && others === 0 && <p className="mt-3 font-ui text-sm text-muted" aria-live="polite">Other devices are signed out.</p>}
            {revoking === 'failed' && <p className="mt-3 font-ui text-sm text-warn" aria-live="polite">That didn't work. Try again.</p>}
          </Card>

          <Card className="p-6 sm:p-7">
            <SectionHead title="Your data" />
            <ul className="space-y-2 font-ui text-sm text-muted">
              <li>Your settings, ticks and saved items follow you between devices. Ticks and saves are kept for 60 days.</li>
              <li>Each day's brief is saved, including email senders and subjects. Email bodies are never stored. Briefs are kept for 60 days.</li>
              <li>Read the <a href="/privacy" className="font-semibold text-accent underline underline-offset-2">Privacy Policy</a> and <a href="/terms" className="font-semibold text-accent underline underline-offset-2">Terms</a>.</li>
            </ul>
            <div className="mt-5 flex flex-wrap gap-2">
              <button type="button" onClick={onSignOut}
                className="themed inline-flex items-center gap-2 rounded-control border border-line px-4 py-2 font-ui text-sm font-semibold text-ink hover:bg-surface-2">
                <Icon name="logout" className="size-4" />Sign out
              </button>
              {deleting === 'idle' && (
                <button type="button" onClick={() => setDeleting('confirm')}
                  className="themed inline-flex items-center gap-2 rounded-control px-4 py-2 font-ui text-sm font-semibold text-warn hover:bg-surface-2">
                  Delete account
                </button>
              )}
            </div>
            {deleting !== 'idle' && (
              <div role="alertdialog" aria-labelledby="delete-title" className="mt-4 rounded-control border border-warn/40 bg-surface-2 p-4">
                <p id="delete-title" className="font-ui text-sm font-bold text-ink">Delete your VEX account?</p>
                <p className="mt-1 font-ui text-sm text-muted">This deletes your settings, saved briefs and connected tools, and cancels VEX's access to them. It can't be undone.</p>
                {deleting === 'failed' && <p className="mt-2 font-ui text-sm font-semibold text-warn" role="alert">Couldn't delete your account. Try again.</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button type="button" onClick={deleteAccount} disabled={deleting === 'busy'}
                    className="themed rounded-control bg-warn px-4 py-2 font-ui text-sm font-semibold text-bg hover:opacity-90 disabled:opacity-60">
                    {deleting === 'busy' ? 'Deleting…' : 'Delete everything'}
                  </button>
                  <button type="button" onClick={() => setDeleting('idle')} disabled={deleting === 'busy'}
                    className="themed rounded-control border border-line px-4 py-2 font-ui text-sm font-semibold text-ink hover:bg-surface-2">
                    Keep my account
                  </button>
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    </main>
  );
}

/* ============================================================
   Settings dialog
   ============================================================ */

function Settings({ open, onClose, name, setName, museId, setMuse, theme, setTheme, lock, layout, setLayout }: {
  lock: GuideLock; layout: Layout; setLayout: (l: Layout) => void;
  open: boolean; onClose: () => void; name: string; setName: (n: string) => void;
  museId: MuseId; setMuse: (m: MuseId) => void; theme: Theme; setTheme: (t: Theme) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(name);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) { setDraft(name); d.showModal(); }
    if (!open && d.open) d.close();
  }, [open, name]);
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="settings-title"
      className="themed m-auto w-[min(480px,calc(100vw-32px))] rounded-card border border-line bg-surface p-0 text-ink shadow-card backdrop:bg-black/40">
      <form method="dialog" onSubmit={() => setName(draft.trim().slice(0, 24) || name)} className="p-7">
        <div className="flex items-center justify-between">
          <h2 id="settings-title" className="head text-2xl">Settings</h2>
          <IconButton label="Close settings" icon="close" onClick={onClose} />
        </div>
        <label htmlFor="name" className="mt-5 block font-ui text-xs font-bold text-muted">Your name</label>
        <input id="name" value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={24}
          className="themed mt-1.5 w-full rounded-control border border-line bg-bg px-4 py-2.5 font-ui text-ink focus:border-accent focus:outline-none" />
        <p className="mt-5 font-ui text-xs font-bold text-muted">Design</p>
        <div className="mt-1.5"><ThemeSwitcher theme={theme} setTheme={setTheme} /></div>
        <p className="mt-5 font-ui text-xs font-bold text-muted">Brief layout</p>
        <div role="radiogroup" aria-label="Brief layout" className="mt-1.5 grid gap-2 sm:grid-cols-3">
          {LAYOUTS.map((l) => (
            <button key={l.id} type="button" role="radio" aria-checked={l.id === layout} onClick={() => setLayout(l.id)}
              className={cx('themed rounded-control border p-2.5 text-left',
                l.id === layout ? 'border-accent bg-accent-soft' : 'border-line hover:bg-surface-2')}>
              <LayoutPreview id={l.id} />
              <span className="mt-2 block font-ui text-[13px] font-bold text-ink">{l.label}</span>
              <span className="mt-0.5 block font-ui text-[11px] leading-snug text-muted">{l.blurb}</span>
            </button>
          ))}
        </div>
        <p className="mt-2 font-ui text-xs text-muted">Pick one to see it on your brief behind this window. Change it any time.</p>
        <p className="mt-5 font-ui text-xs font-bold text-muted">Guide</p>
        <div role="radiogroup" aria-label="Guide" className="mt-1.5 grid grid-cols-4 gap-2 sm:grid-cols-6">
          {MUSES.map((m) => (
            <button key={m.id} type="button" role="radio" aria-checked={m.id === museId} onClick={() => setMuse(m.id)}
              disabled={lock.locked && m.id !== museId}
              className={cx('themed flex flex-col items-center gap-1 rounded-control border p-2 font-ui text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-40',
                m.id === museId ? 'border-accent bg-accent-soft text-ink' : 'border-line text-muted enabled:hover:text-ink')}>
              <img src={`/avatars/${m.id}.png`} alt="" className="pixel size-8 object-contain" />{m.name}
            </button>
          ))}
        </div>
        <GuideNote lock={lock} className="mt-2" />
        <div className="mt-7 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="themed rounded-control px-4 py-2.5 font-ui text-sm font-semibold text-ink hover:bg-surface-2">Cancel</button>
          <button type="submit" className="themed rounded-control bg-accent px-5 py-2.5 font-ui text-sm font-semibold text-on-accent hover:opacity-90">Save</button>
        </div>
      </form>
    </dialog>
  );
}

/* ============================================================
   The app
   ============================================================ */

export default function App() {
  const [theme, setTheme] = usePersistent<Theme>(KEY.theme, 'focus');
  const [profile, setProfile] = useState<Profile>({ name: '', muse: 'ward' });
  // Whether first-time setup is done, and when the guide was last locked in (see GUIDE_LOCK_DAYS).
  const [onboarded, setOnboarded] = useState(false);
  const [guideChangedAt, setGuideChangedAt] = useState<string | null>(null);
  const [layout, setLayoutState] = useState<Layout>('sections');
  // undefined while checking, null when signed out.
  const [account, setAccount] = useState<Account | null | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [brief, setBrief] = useState<BriefState>({ phase: 'loading' });
  // The intro runs on a person's first sign-in, or from "Replay the intro". Nothing is fetched until it ends.
  const [stage, setStage] = useState<'onboarding' | 'building' | 'ready'>('ready');
  const started = stage !== 'onboarding';
  const [nav, setNav] = useState<NavId>('brief');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [view, setView] = useState<'brief' | 'profile' | 'history'>('brief');
  // After connecting a tool: a message for the profile page, and a fresh brief.
  const [connectNotice, setConnectNotice] = useState('');
  const refreshNext = useRef(false);
  const now = useNow(30_000);
  const weather = useWeather();
  const today = dayKey(now);
  const [doneMap, setDoneMap] = useState<Record<string, string[]>>({});
  const [savedMap, setSavedMap] = useState<Record<string, SavedItem[]>>({});
  const done = doneMap[today] ?? [];
  const saved = savedMap[today] ?? [];
  const request = useRef(0);
  // The last value the server has for each field, so only real changes are sent.
  const synced = useRef<Record<string, string>>({});

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);

  const reset = useCallback((msg: string) => {
    request.current++;
    window.speechSynthesis?.cancel();
    synced.current = {};
    setAccount(null);
    setStage('ready');
    setBrief({ phase: 'loading' });
    setDoneMap({});
    setSavedMap({});
    setProfile({ name: '', muse: 'ward' });
    setView('brief');
    setConnectNotice('');
    setNotice(msg);
  }, []);
  const expired = useCallback(() => reset('You were signed out. Sign in again.'), [reset]);
  const signingOut = useRef(false);
  const { save, flush, drop } = useServerSave(useCallback(() => { if (!signingOut.current) expired(); }, [expired]));

  const signOut = useCallback(async () => {
    signingOut.current = true;
    await flush();
    drop();
    reset('');
    await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).catch(() => {});
    signingOut.current = false;
  }, [flush, drop, reset]);

  // Who is signed in, and their saved state. A first sign-in is filled in from this browser's old settings.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const error = params.get('error');
    if (error) {
      setNotice(signInError(error));
      params.delete('error');
      const qs = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    }
    // Back from connecting a tool: ?connected=, ?connect_error=, or Trello's ?connect=trello&state=...#token=...
    let result = ['connected', 'connect_error'].map((k) => (params.get(k) ? `${k}=${params.get(k)}` : '')).find(Boolean) ?? '';
    const trelloState = params.get('connect') === 'trello' ? params.get('state') : null;
    const trelloToken = new URLSearchParams(window.location.hash.slice(1)).get('token');
    if (result || params.get('connect')) {
      for (const k of ['connected', 'connect_error', 'connect', 'state']) params.delete(k);
      const qs = params.toString();
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''));
    }
    let cancelled = false;
    (async () => {
      try {
        if (trelloState !== null) {
          const ok = trelloToken && await fetch('/api/trello-connect', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: trelloToken, state: trelloState }),
          }).then((r) => r.ok, () => false);
          result = ok ? 'connected=trello' : 'connect_error=trello';
        }
        const res = await fetch('/api/me');
        if (res.status === 401) { if (!cancelled) setAccount(null); return; }
        if (!res.ok) throw new Error(String(res.status));
        const me = await res.json() as { user: Account; state: ServerState | null };
        let state = me.state;
        if (!state) {
          const put = await fetch('/api/me', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(localSeed(me.user)) });
          if (!put.ok) throw new Error(String(put.status));
          state = (await put.json()).state as ServerState;
          for (const k of [KEY.profile, KEY.done + 'v1', KEY.saved + 'v1']) localStorage.removeItem(k);
        }
        if (cancelled) return;
        const nextProfile: Profile = { name: state.profile?.name ?? me.user.name.split(' ')[0] ?? '', muse: state.profile?.muse ?? 'ward' };
        const nextTheme = state.theme ?? 'focus';
        synced.current = { theme: JSON.stringify(nextTheme), profile: JSON.stringify(nextProfile) };
        for (const [day, list] of Object.entries(state.done ?? {})) synced.current[`done:${day}`] = JSON.stringify(list);
        for (const [day, list] of Object.entries(state.saved ?? {})) synced.current[`saved:${day}`] = JSON.stringify(list);
        setTheme(nextTheme);
        setProfile(nextProfile);
        setOnboarded(Boolean(state.onboarded));
        setGuideChangedAt(state.profile?.museChangedAt ?? null);
        setLayoutState(state.layout ?? 'sections');
        setDoneMap(state.done ?? {});
        setSavedMap(state.saved ?? {});
        setStage(state.onboarded ? 'ready' : 'onboarding');
        setAccount(me.user);
        if (result && CONNECT_RESULT[result]) {
          setConnectNotice(CONNECT_RESULT[result]);
          if (result.startsWith('connected=')) refreshNext.current = true;
          setView('profile');
        } else setView('brief');
      } catch {
        if (!cancelled) { setNotice("Couldn't load your account. Try again in a minute."); setAccount(null); }
      }
    })();
    return () => { cancelled = true; };
  }, [setTheme]);

  // Send each change once the account is loaded.
  const sync = useCallback((field: string, value: unknown, patch: ServerState) => {
    const json = JSON.stringify(value);
    if (synced.current[field] === json) return;
    // A day with nothing ticked or saved yet has nothing to send.
    if (synced.current[field] === undefined && json === '[]') { synced.current[field] = json; return; }
    synced.current[field] = json;
    save(patch);
  }, [save]);
  useEffect(() => { if (account) sync('theme', theme, { theme }); }, [account, theme, sync]);
  useEffect(() => { if (account) sync('profile', profile, { profile }); }, [account, profile, sync]);
  useEffect(() => { if (account) sync(`done:${today}`, doneMap[today] ?? [], { done: { [today]: doneMap[today] ?? [] } }); }, [account, doneMap, today, sync]);
  useEffect(() => { if (account) sync(`saved:${today}`, savedMap[today] ?? [], { saved: { [today]: savedMap[today] ?? [] } }); }, [account, savedMap, today, sync]);

  // Opening VEX shows today's saved brief; refresh builds a new one.
  const load = useCallback(async (refresh: boolean) => {
    const id = ++request.current;
    setBrief({ phase: 'loading' });
    try {
      const res = await fetch('/api/briefing', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: QUESTION, refresh }),
      });
      if (id !== request.current) return;
      if (res.status === 401) { expired(); return; }
      const data = await res.json().catch(() => ({}));
      if (id !== request.current) return;
      if (!res.ok) { setBrief({ phase: 'error', message: data.error || "Couldn't build today's brief." }); return; }
      setBrief({ phase: 'ready', data: data as Brief, at: Date.now() });
    } catch {
      if (id === request.current) setBrief({ phase: 'error', message: "Couldn't reach VEX. Check your connection." });
    }
  }, [expired]);

  useEffect(() => {
    if (!account || !started) return;
    load(refreshNext.current);
    refreshNext.current = false;
  }, [account, started, load]);

  const data = brief.phase === 'ready' ? brief.data : null;
  const plan = useMemo(() => {
    const entries = data?.entries ?? [];
    const events = entries.filter((e) => e.kind === 'event');
    // Canvas work lives in the School section, so the to-do list is Todoist and Trello. Overdue first.
    const todos = entries.filter((e) => e.kind === 'task').sort((a, b) => Number(b.overdue) - Number(a.overdue));
    return { todos, events };
  }, [data]);

  const school: School = data?.school ?? { assignments: [] };
  const doneCount = plan.todos.filter((t) => done.includes(entryKey(t))).length;
  const ctx: DayContext | null = data ? {
    focus: plan.todos[0] ?? null, events: plan.events, tasks: plan.todos.slice(1),
    doneCount: plan.todos.slice(1).filter((t) => done.includes(entryKey(t))).length,
    email: data.email ?? null, sources: data.sources ?? [], weather,
  } : null;

  const toggleDone = (e: Entry) => {
    const k = entryKey(e);
    setDoneMap((m) => ({ ...m, [today]: done.includes(k) ? done.filter((x) => x !== k) : [...done, k] }));
  };
  const toggleSave = (e: Entry) => {
    const k = entryKey(e);
    setSavedMap((m) => ({
      ...m,
      [today]: saved.some((s) => s.key === k) ? saved.filter((s) => s.key !== k) : [...saved, { key: k, title: e.title, time: e.time }],
    }));
  };
  const removeSaved = (k: string) => setSavedMap((m) => ({ ...m, [today]: saved.filter((s) => s.key !== k) }));
  const savedKeys = saved.map((s) => s.key);

  const goTo = (id: NavId) => {
    if (id === 'settings') { setSettingsOpen(true); return; }
    setNav(id);
    const target = NAV.find((n) => n.id === id)?.target;
    const scroll = () => {
      if (target === 'top') window.scrollTo({ top: 0, behavior: 'smooth' });
      else if (target) document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    // Coming from another page, the brief has to be on screen before it can scroll.
    if (view !== 'brief') { setView('brief'); window.setTimeout(scroll, 0); } else scroll();
  };
  const openProfile = () => { setConnectNotice(''); setView('profile'); window.scrollTo(0, 0); };
  const closeProfile = () => { setView('brief'); setConnectNotice(''); window.scrollTo(0, 0); };

  const part = partOfDay(now.getHours());
  const reflection = REFLECTIONS[Math.floor((now.getTime() - new Date(now.getFullYear(), 0, 0).getTime()) / 864e5) % REFLECTIONS.length];

  const script = useMemo(() => {
    if (!data) return '';
    const bits = [`Good ${part}, ${profile.name}.`];
    if (data.note) bits.push(data.note);
    if (plan.todos.length) bits.push(`On your to-do list: ${plan.todos.slice(0, 5).map((t) => t.title).join('; ')}${plan.todos.length > 5 ? `, and ${plural(plan.todos.length - 5, 'more')}` : ''}.`);
    const proj = data.projects?.cards ?? [];
    if (proj.length) bits.push(`${plural(proj.length, 'project')} in progress: ${proj.slice(0, 5).map((c) => c.title).join('; ')}.`);
    const dueSoon = school.assignments.filter((a) => a.dueLabel.startsWith('Today') || a.dueLabel.startsWith('Tomorrow'));
    if (dueSoon.length) bits.push(`For school: ${dueSoon.map((a) => `${a.title}, due ${a.dueLabel.toLowerCase()}`).join('; ')}.`);
    if (plan.events.length) bits.push(`On your calendar: ${plan.events.map((e) => `${e.title}${e.time ? ` at ${e.time}` : ''}`).join('; ')}.`);
    if (data.email?.summary) bits.push(`In your inbox: ${data.email.summary}`);
    if (weather && weather !== 'error') bits.push(`It is ${weather.temp} degrees and ${(WEATHER_TEXT[weather.code] ?? 'mixed').toLowerCase()}, with a high of ${weather.high}.`);
    return bits.join(' ');
  }, [data, plan, school, part, profile.name, weather]);
  const minutes = Math.max(1, Math.round(script.split(/\s+/).length / 160));
  const finishBuild = useCallback(() => { setStage('ready'); window.scrollTo(0, 0); }, []);
  const finishIntro = () => {
    save({ onboarded: true });
    setView('brief');
    if (!onboarded) { setOnboarded(true); setGuideChangedAt(new Date().toISOString()); }
    setStage('building');
  };
  const guideUntil = onboarded && guideChangedAt ? new Date(Date.parse(guideChangedAt) + GUIDE_LOCK_DAYS * 864e5) : null;
  const guideLock: GuideLock = { firstTime: !onboarded, locked: Boolean(guideUntil && now < guideUntil), until: guideUntil };
  const chooseLayout = (l: Layout) => {
    if (l === layout) return;
    setLayoutState(l);
    save({ layout: l });
  };
  const chooseGuide = (m: MuseId) => {
    if (m === profile.muse || guideLock.locked) return;
    setProfile((p) => ({ ...p, muse: m }));
    if (onboarded) setGuideChangedAt(new Date().toISOString());
  };

  if (account === undefined) return <main className="vex-dots min-h-dvh" aria-busy="true" />;
  if (!account) return <SignIn notice={notice} />;
  if (stage === 'onboarding') {
    return (
      <Onboarding name={profile.name} setName={(n) => setProfile((p) => ({ ...p, name: n }))}
        museId={profile.muse} setMuse={chooseGuide} lock={guideLock} connectNotice={connectNotice}
        theme={theme} setTheme={setTheme} onBuild={finishIntro} onSignOut={() => signOut()} />
    );
  }
  if (stage === 'building') {
    return <Building done={brief.phase !== 'loading'} museId={profile.muse} onFinish={finishBuild} />;
  }

  const failed = data?.sources.filter((s) => s.configured && !s.ok) ?? [];
  const menu = [
    { label: 'Refresh brief', icon: 'refresh' as IconName, onSelect: () => { setView('brief'); load(true); } },
    { label: 'Profile', icon: 'user' as IconName, onSelect: openProfile },
    { label: 'Past briefs', icon: 'calendar' as IconName, onSelect: () => { setView('history'); window.scrollTo(0, 0); } },
    { label: 'Settings', icon: 'settings' as IconName, onSelect: () => setSettingsOpen(true) },
    { label: 'Replay the intro', icon: 'play' as IconName, onSelect: () => { window.speechSynthesis?.cancel(); setStage('onboarding'); } },
    { label: 'Sign out', icon: 'logout' as IconName, onSelect: () => signOut() },
  ];

  return (
    <div className="min-h-dvh pb-20 md:pb-0 md:pl-[76px]">
      <Rail active={nav} onNav={goTo} onProfile={openProfile} profileOpen={view === 'profile'} museId={profile.muse} />
      <TopBar now={now} menu={menu} />

      {view === 'profile' ? (
        <ProfilePage account={account} profile={profile} theme={theme} now={now} connectNotice={connectNotice}
          onBack={closeProfile} onEdit={() => setSettingsOpen(true)} onSignOut={() => signOut()}
          onToolsChange={() => load(true)} />
      ) : view === 'history' ? (
        <HistoryPage doneMap={doneMap} onBack={() => { setView('brief'); window.scrollTo(0, 0); }} />
      ) : (

      <main id="top" className="mx-auto grid max-w-[1240px] gap-x-12 gap-y-10 px-5 pb-16 pt-10 sm:px-8 sm:pt-14 lg:grid-cols-[minmax(0,1fr)_340px]">
        {/* ---------- The daily report ---------- */}
        <article className="min-w-0 space-y-12" aria-labelledby="greeting">
          <header>
            <h1 id="greeting" className="head text-[clamp(40px,7vw,68px)] leading-[1.02] text-ink">
              Good {part}, <span className="font-serif font-normal italic tracking-normal">{profile.name}.</span>
            </h1>
            <p className="mt-5 max-w-[56ch] text-lg text-muted">
              Today's brief: your to-do list, projects in progress, what's coming up for school, your meetings, and the emails that matter.
            </p>
            {brief.phase === 'ready' && (
              data?.status === 'model_error'
                ? <p className="mt-4 max-w-[60ch] text-[17px] text-ink">The summary could not be written this time, so everything is listed as it came in.</p>
                : data?.note ? <p className="mt-4 max-w-[60ch] font-serif text-[21px] leading-snug text-ink">{data.note}</p> : null
            )}
            {brief.phase === 'ready' && data && !data.sources.some((s) => s.configured) && (
              <Card className="mt-6 flex flex-wrap items-center gap-4 p-5">
                <p className="min-w-0 flex-1 text-[16px] text-ink">
                  <b className="font-ui">Nothing is connected yet.</b> Connect Canvas, Google Calendar, Gmail or your to-do app and VEX fills this page for you.
                </p>
                <button type="button" onClick={() => { openProfile(); window.setTimeout(() => document.getElementById('tools')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }}
                  className="themed shrink-0 rounded-control bg-accent px-4 py-2.5 font-ui text-sm font-semibold text-on-accent hover:opacity-90">
                  Connect your tools
                </button>
              </Card>
            )}
            {failed.length > 0 && (
              <p className="mt-4 flex items-start gap-2 font-ui text-sm font-semibold text-warn">
                <Icon name="alert" className="mt-0.5 size-4 shrink-0" />
                {failed.map((s) => s.name).join(' and ')} could not be reached, so {failed.length === 1 ? 'its' : 'their'} items are missing.
                <button type="button" onClick={() => load(true)} className="underline underline-offset-2">Try again</button>
              </p>
            )}
          </header>

          {brief.phase === 'loading' && (
            <div className="space-y-6" aria-live="polite">
              <p className="sr-only">Gathering today's brief</p>
              <Card className="p-6"><div className="skeleton h-14 w-full" /></Card>
              <Card className="p-8"><div className="skeleton h-4 w-24" /><div className="skeleton mt-4 h-8 w-3/4" /><div className="skeleton mt-4 h-4 w-1/2" /></Card>
              <div className="space-y-3"><div className="skeleton h-5 w-full" /><div className="skeleton h-5 w-5/6" /><div className="skeleton h-5 w-4/6" /></div>
            </div>
          )}

          {brief.phase === 'error' && (
            <Card className="p-7" role="alert">
              <p className="head text-xl text-ink">{brief.message}</p>
              <button type="button" onClick={() => load(true)} className="mt-4 rounded-control bg-accent px-4 py-2.5 font-ui text-sm font-semibold text-on-accent hover:opacity-90">Try again</button>
            </Card>
          )}

          {brief.phase === 'ready' && (
            <>
              <AudioBrief script={script} minutes={minutes} />

              <div className="-mt-6 flex items-center gap-2 font-ui text-xs font-semibold text-muted">
                <span>Layout: {LAYOUTS.find((l) => l.id === layout)?.label}</span>
                <button type="button" onClick={() => setSettingsOpen(true)} className="text-accent hover:underline">Change</button>
              </div>
              {(() => {
                const props: LayoutProps = { plan, school, data, done, doneCount, toggleDone, savedKeys, toggleSave };
                if (layout === 'timeline') return <TimelineLayout {...props} />;
                if (layout === 'focus') return <FocusLayout {...props} />;
                return <SectionsLayout {...props} />;
              })()}
            </>
          )}

          <section aria-labelledby="weather-title">
            <SectionHead id="weather-title" title="Outside" />
            <WeatherCard weather={weather} />
          </section>

          <section aria-labelledby="reflect-title" className="border-t border-line pt-10 themed">
            <h2 id="reflect-title" className="font-ui text-xs font-bold text-accent">Before the day ends</h2>
            <p className="mt-3 max-w-[30ch] font-serif text-[clamp(26px,3.6vw,34px)] italic leading-[1.2] text-ink">{reflection}</p>
          </section>
        </article>

        {/* ---------- Muse and context ---------- */}
        <aside className="min-w-0 space-y-5 lg:sticky lg:top-24 lg:self-start" aria-label="Your guide and insights">
          <MusePanel museId={profile.muse} setMuse={chooseGuide} ctx={ctx} lock={guideLock} />
          <SavedCard items={saved} remove={removeSaved} />
          {data && <SourcesCard sources={data.sources} />}
        </aside>
      </main>
      )}

      <Settings open={settingsOpen} onClose={() => setSettingsOpen(false)}
        name={profile.name} setName={(n) => setProfile((p) => ({ ...p, name: n }))}
        museId={profile.muse} setMuse={chooseGuide} lock={guideLock}
        layout={layout} setLayout={chooseLayout}
        theme={theme} setTheme={setTheme} />
    </div>
  );
}
