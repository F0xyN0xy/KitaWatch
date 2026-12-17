import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  Play,
  Home,
  TrendingUp,
  Flame,
  Bookmark,
  Trophy,
  Settings,
  Newspaper,
} from 'lucide-react';
import Disclaimer from '@/components/ui/Disclaimer';
import { isDesktopApp } from '@/services/platform';

const navItems = [
  {
    to: '/',
    label: 'Home',
    icon: Home,
    match: (p: string) =>
      p === '/' ||
      (!p.startsWith('/browse') &&
        !p.startsWith('/anime') &&
        !p.startsWith('/watch') &&
        !['/my-list', '/leaderboard', '/settings'].includes(p)),
  },
  {
    to: '/browse?sort=trending',
    label: 'Trending',
    icon: TrendingUp,
    match: (p: string, s: string) => {
      if (p !== '/browse') return false;
      const sp = new URLSearchParams(s);
      return !sp.get('q') && !sp.get('genre') && sp.get('sort') !== 'popular' && sp.get('sort') !== 'recent';
    },
  },
  {
    to: '/browse?sort=popular',
    label: 'Popular',
    icon: Flame,
    match: (p: string, s: string) =>
      p === '/browse' && new URLSearchParams(s).get('sort') === 'popular' && !new URLSearchParams(s).get('q'),
  },
  {
    to: '/my-list',
    label: 'My List',
    icon: Bookmark,
    match: (p: string) => p === '/my-list',
  },
  {
    to: '/leaderboard',
    label: 'Leaderboard',
    icon: Trophy,
    match: (p: string) => p === '/leaderboard',
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: Settings,
    match: (p: string) => p === '/settings',
  },
];


export default function Sidebar() {
  const { pathname, search } = useLocation();

  return (
    <aside
      className="hidden w-60 shrink-0 flex-col border-r border-white/10 bg-ink-900 md:flex"
    >
      <div className="flex h-16 items-center gap-2.5 border-b border-white/10 px-5">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-accent-400/40 bg-ink-800 text-accent-300">
          <Play className="h-4 w-4 fill-white text-white" />
        </div>
        <span className="text-lg font-semibold tracking-tight text-white">
          Kita<span className="text-accent-400">Watch</span>
        </span>
        {!isDesktopApp() && (
          <span className="rounded-md border border-amber-400/30 bg-amber-400/10 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-amber-300">
            BETA
          </span>
        )}
      </div>

      <nav
        className="flex flex-col gap-1 p-3"
      >
        {navItems.map(({ to, label, icon: Icon, match }) => {
          const active = match(pathname, search);
          return (
            <div key={label}>
              <NavLink
                to={to}
                className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                  active
                    ? 'bg-accent-600/15 text-accent-300 ring-1 ring-accent-500/30'
                    : 'text-zinc-400 hover:bg-ink-800 hover:text-zinc-100'
                }`}
              >
                <Icon className="h-4.5 w-4.5" />
                {label}
              </NavLink>
            </div>
          );
        })}
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event('kitawatch:open-whats-new'))}
          className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-medium text-zinc-400 transition hover:bg-ink-800 hover:text-zinc-100"
        >
          <Newspaper className="h-4.5 w-4.5" />
          What’s New
        </button>
      </nav>

      <div className="mt-auto space-y-2 p-4">
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
          <Link to="/terms" className="text-zinc-500 hover:text-zinc-300">Terms</Link>
          <Link to="/privacy" className="text-zinc-500 hover:text-zinc-300">Privacy</Link>
          <Link to="/dmca" className="text-zinc-500 hover:text-zinc-300">DMCA</Link>
          <a
            href="https://github.com/F0xyN0xy/KitaWatch/issues"
            target="_blank"
            rel="noreferrer"
            className="text-zinc-500 hover:text-zinc-300"
          >
            Bugs & Ideas
          </a>
          <a
            href="https://status.kitawatch.free.nf"
            target="_blank"
            rel="noreferrer"
            className="text-zinc-500 hover:text-zinc-300"
          >
            Service Status
          </a>
          <a
            href="https://kitawatch.foxynoxy.de/"
            target="_blank"
            rel="noopener noreferrer"
            className="text-zinc-500 hover:text-zinc-300"
          >
            Watch on Web
          </a>
          <a
            href="https://discord.gg/RpWcRSUhUe"
            target="_blank"
            rel="noreferrer"
            className="text-zinc-500 hover:text-zinc-300"
          >
            Discord
          </a>
        </div>
        <Disclaimer />
        <p className="text-[10px] uppercase tracking-widest text-zinc-700">
          v4.4.0
        </p>
      </div>
    </aside>
  );
}