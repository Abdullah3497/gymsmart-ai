import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import api from '../api/client.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [gym, setGym] = useState(null);
  const [loading, setLoading] = useState(true);

  async function loadMe() {
    const token = localStorage.getItem('gs_token');
    if (!token) {
      setLoading(false);
      return;
    }
    try {
      const { data } = await api.get('/auth/me');
      setUser(data.user);
      setGym(data.gym);
    } catch {
      localStorage.removeItem('gs_token');
      setUser(null);
      setGym(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMe();
  }, []);

  function applyAuth(data) {
    localStorage.setItem('gs_token', data.token);
    setUser(data.user);
    setGym(data.gym);
  }

  function logout() {
    localStorage.removeItem('gs_token');
    setUser(null);
    setGym(null);
  }

  const can = (key) => {
    if (!user) return false;
    if (user.role === 'owner') return true;
    return Boolean(user.permissions?.[key]);
  };

  const value = useMemo(
    () => ({ user, gym, setGym, setUser, loading, applyAuth, logout, can, refresh: loadMe }),
    [user, gym, loading]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
