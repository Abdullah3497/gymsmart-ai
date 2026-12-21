import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export default function ProtectedRoute({ children, permission, ownerOnly = false }) {
  const { user, loading, can } = useAuth();
  if (loading) {
    return <div className="flex min-h-screen items-center justify-center text-slate-500">Loading workspace…</div>;
  }
  if (!user) return <Navigate to="/login" replace />;
  if (ownerOnly && user.role !== 'owner') return <Navigate to="/app" replace />;
  if (permission && !can(permission)) return <Navigate to="/app" replace />;
  return children;
}
