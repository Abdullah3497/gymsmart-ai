import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

const KEY = 'gymsmart:lastPublicPage';
// Public pages someone can arrive at a login page from.
const PUBLIC_PAGE = /^\/($|gyms\/?$|gym\/[^/]+\/?$)/;

/** Remembers the last public page visited (home, gyms list, a gym's page). Mounted once in App. */
export function RememberPublicPage() {
  const location = useLocation();
  useEffect(() => {
    if (PUBLIC_PAGE.test(location.pathname)) {
      try {
        sessionStorage.setItem(KEY, location.pathname + location.search);
      } catch {
        /* storage unavailable: Back falls back to the home page */
      }
    }
  }, [location.pathname, location.search]);
  return null;
}

function backTarget() {
  try {
    const saved = sessionStorage.getItem(KEY);
    if (saved && PUBLIC_PAGE.test(saved.split('?')[0])) return saved;
  } catch {
    /* ignore */
  }
  return '/';
}

/**
 * Back button for the sign-in pages. Goes straight to the public page the visitor came from,
 * however many times they switched between staff login, register and member login.
 */
export default function AuthBackLink({ className = '' }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => navigate(backTarget())}
      className={`inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-slate-500 hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 dark:text-slate-400 ${className}`}
    >
      <ArrowLeft size={16} aria-hidden="true" />
      Back
    </button>
  );
}
