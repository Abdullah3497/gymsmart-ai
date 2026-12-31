import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Users,
  CreditCard,
  CalendarCheck,
  BadgePercent,
  Sparkles,
  MessageSquare,
  LineChart,
  UserCog,
  Settings,
  LogOut,
  Menu,
  Sun,
  Moon,
  ShoppingBag,
  Inbox,
  ExternalLink,
  Wallet,
  Dumbbell,
  BookOpen,
} from 'lucide-react';
import NotificationBell from '../components/NotificationBell.jsx';
import { useFavicon } from '../hooks/useFavicon.js';
import { Suspense, useState } from 'react';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';

const links = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/app/members', label: 'Members', icon: Users, permission: 'members' },
  { to: '/app/inquiries', label: 'Inquiries', icon: Inbox, permission: 'members' },
  { to: '/app/plans', label: 'Plans', icon: BadgePercent, permission: 'plans' },
  { to: '/app/attendance', label: 'Attendance', icon: CalendarCheck, permission: 'attendance' },
  { to: '/app/trainers', label: 'Trainers', icon: Dumbbell, permission: 'trainers' },
  { to: '/app/exercises', label: 'Exercises', icon: BookOpen },
  { to: '/app/payments', label: 'Payments', icon: CreditCard, permission: 'payments' },
  { to: '/app/pos', label: 'POS & Stock', icon: ShoppingBag, permission: 'pos' },
  { to: '/app/renewals', label: 'Renewals', icon: Sparkles, permission: 'renewals' },
  { to: '/app/assistant', label: 'AI Assistant', icon: MessageSquare, permission: 'ai' },
  { to: '/app/insights', label: 'Insights', icon: LineChart, permission: 'reports' },
  { to: '/app/reports', label: 'Finance & Reports', icon: Wallet, permission: 'reports' },
  { to: '/app/staff', label: 'Staff', icon: UserCog, owner: true },
  { to: '/app/settings', label: 'Settings', icon: Settings },
];

export default function AppLayout() {
  const { user, gym, logout, can } = useAuth();
  useFavicon(gym?.logoUrl);
  const { theme, toggle } = useTheme();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  const visible = links.filter((l) => {
    if (l.owner) return user.role === 'owner';
    if (l.permission) return can(l.permission);
    return true;
  });

  return (
    <div className="app-themed min-h-screen bg-slate-50 dark:bg-navy-900">
      <aside
        className={`fixed inset-y-0 left-0 z-40 w-72 transform bg-navy-800 text-slate-200 transition md:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center gap-2 border-b border-white/10 px-5">
          {gym?.logoUrl ? (
            <img src={gym.logoUrl} alt="" className="h-9 w-9 rounded-lg bg-white object-cover" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
          ) : (
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-gradient-to-br from-accent-light to-accent-dark text-sm font-bold text-white shadow">
              GS
            </div>
          )}
          <div>
            <p className="text-sm font-semibold text-white">GymSmart AI</p>
            <p className="truncate text-xs text-slate-400">{gym?.name}</p>
          </div>
        </div>
        <nav className="space-y-1 overflow-y-auto p-3 pb-32" style={{ maxHeight: 'calc(100vh - 4rem)' }} aria-label="Main">
          {visible.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              end={l.end}
              onClick={() => setOpen(false)}
              className={({ isActive }) =>
                `group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition ${
                  isActive
                    ? 'bg-gradient-to-r from-accent/30 to-white/5 font-medium text-white shadow-inner before:absolute before:left-0 before:top-2 before:h-6 before:w-1 before:rounded-r before:bg-accent-light'
                    : 'text-slate-300 hover:bg-white/5 hover:text-white'
                }`
              }
            >
              <l.icon size={18} />
              {l.label}
            </NavLink>
          ))}
        </nav>
        <div className="absolute bottom-0 w-full border-t border-white/10 bg-navy-800 p-4">
          <p className="text-sm text-white">{user.name}</p>
          <p className="text-xs capitalize text-slate-400">{user.role}</p>
          <button
            type="button"
            onClick={() => {
              logout();
              navigate('/');
            }}
            className="mt-3 flex items-center gap-2 text-sm text-slate-300 hover:text-white"
          >
            <LogOut size={16} /> Sign out
          </button>
        </div>
      </aside>

      {open && <div className="fixed inset-0 z-30 bg-black/40 md:hidden" onClick={() => setOpen(false)} />}

      <div className="md:pl-72">
        <header className="sticky top-0 z-20 flex h-16 items-center justify-between border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-navy-900/90">
          <button type="button" className="md:hidden" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu />
          </button>
          <p className="hidden text-sm text-slate-500 md:block">Manage smarter. Retain better.</p>
          <div className="flex items-center gap-2">
            {gym?.slug && (
              <a
                href={`/gym/${gym.slug}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
              >
                Public page <ExternalLink size={13} />
              </a>
            )}
            <NotificationBell />
            <button
              type="button"
              onClick={toggle}
              className="rounded-xl border border-slate-200 p-2 dark:border-slate-700"
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
            </button>
          </div>
        </header>
        <main className="p-4 md:p-8">
          <Suspense fallback={<p className="text-sm text-slate-500" role="status">Loading…</p>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}
