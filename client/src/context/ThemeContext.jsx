import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';

// Public marketing pages (landing, gym directory, storefronts, portal sign-in) have a fixed light design;
// the theme choice applies to the workspace, staff sign-in and the member portal.
export function themedPath(pathname) {
  return pathname.startsWith('/app') || pathname === '/login' || pathname === '/register' || pathname === '/portal';
}

const ThemeContext = createContext(null);

export function ThemeProvider({ children }) {
  const [theme, setTheme] = useState(() => localStorage.getItem('gs_theme') || 'light');

  const { pathname } = useLocation();
  const themed = themedPath(pathname);

  useEffect(() => {
    localStorage.setItem('gs_theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark' && themed);
  }, [theme, themed]);

  const value = useMemo(
    () => ({
      theme,
      toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')),
      setTheme,
    }),
    [theme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  return useContext(ThemeContext);
}
