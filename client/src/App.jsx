import { Navigate, Route, Routes } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute.jsx';
import AppLayout from './layouts/AppLayout.jsx';
import Landing from './pages/Landing.jsx';
import PublicGyms from './pages/PublicGyms.jsx';
import GymStorefront from './pages/GymStorefront.jsx';
import PortalLogin from './pages/PortalLogin.jsx';
import PortalDashboard from './pages/PortalDashboard.jsx';
import Login from './pages/Login.jsx';
import Register from './pages/Register.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Members from './pages/Members.jsx';
import MemberDetail from './pages/MemberDetail.jsx';
import Plans from './pages/Plans.jsx';
import Attendance from './pages/Attendance.jsx';
import Payments from './pages/Payments.jsx';
import Pos from './pages/Pos.jsx';
import Inquiries from './pages/Inquiries.jsx';
import Renewals from './pages/Renewals.jsx';
import Assistant from './pages/Assistant.jsx';
import Insights from './pages/Insights.jsx';
import Staff from './pages/Staff.jsx';
import Settings from './pages/Settings.jsx';

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/gyms" element={<PublicGyms />} />
      <Route path="/gym/:slug" element={<GymStorefront />} />
      <Route path="/portal/login" element={<PortalLogin />} />
      <Route path="/portal" element={<PortalDashboard />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route
        path="/app"
        element={
          <ProtectedRoute>
            <AppLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<Dashboard />} />
        <Route
          path="members"
          element={
            <ProtectedRoute permission="members">
              <Members />
            </ProtectedRoute>
          }
        />
        <Route
          path="members/:id"
          element={
            <ProtectedRoute permission="members">
              <MemberDetail />
            </ProtectedRoute>
          }
        />
        <Route
          path="inquiries"
          element={
            <ProtectedRoute permission="members">
              <Inquiries />
            </ProtectedRoute>
          }
        />
        <Route
          path="plans"
          element={
            <ProtectedRoute permission="plans">
              <Plans />
            </ProtectedRoute>
          }
        />
        <Route
          path="attendance"
          element={
            <ProtectedRoute permission="attendance">
              <Attendance />
            </ProtectedRoute>
          }
        />
        <Route
          path="payments"
          element={
            <ProtectedRoute permission="payments">
              <Payments />
            </ProtectedRoute>
          }
        />
        <Route
          path="pos"
          element={
            <ProtectedRoute permission="pos">
              <Pos />
            </ProtectedRoute>
          }
        />
        <Route
          path="renewals"
          element={
            <ProtectedRoute permission="renewals">
              <Renewals />
            </ProtectedRoute>
          }
        />
        <Route
          path="assistant"
          element={
            <ProtectedRoute permission="ai">
              <Assistant />
            </ProtectedRoute>
          }
        />
        <Route
          path="insights"
          element={
            <ProtectedRoute permission="reports">
              <Insights />
            </ProtectedRoute>
          }
        />
        <Route path="staff" element={<Staff />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
