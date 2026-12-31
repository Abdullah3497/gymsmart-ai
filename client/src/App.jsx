import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import ProtectedRoute from './components/ProtectedRoute.jsx';
import AppLayout from './layouts/AppLayout.jsx';
import { RememberPublicPage } from './components/AuthBackLink.jsx';
import Landing from './pages/Landing.jsx';
const PublicGyms = lazy(() => import('./pages/PublicGyms.jsx'));
const GymStorefront = lazy(() => import('./pages/GymStorefront.jsx'));
const PortalLogin = lazy(() => import('./pages/PortalLogin.jsx'));
const PortalDashboard = lazy(() => import('./pages/PortalDashboard.jsx'));
const Login = lazy(() => import('./pages/Login.jsx'));
const Register = lazy(() => import('./pages/Register.jsx'));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Members = lazy(() => import('./pages/Members.jsx'));
const MemberDetail = lazy(() => import('./pages/MemberDetail.jsx'));
const Trainers = lazy(() => import('./pages/Trainers.jsx'));
const TrainerDetail = lazy(() => import('./pages/TrainerDetail.jsx'));
const Plans = lazy(() => import('./pages/Plans.jsx'));
const Attendance = lazy(() => import('./pages/Attendance.jsx'));
const Payments = lazy(() => import('./pages/Payments.jsx'));
const Pos = lazy(() => import('./pages/Pos.jsx'));
const Inquiries = lazy(() => import('./pages/Inquiries.jsx'));
const Renewals = lazy(() => import('./pages/Renewals.jsx'));
const Assistant = lazy(() => import('./pages/Assistant.jsx'));
const Insights = lazy(() => import('./pages/Insights.jsx'));
const Reports = lazy(() => import('./pages/Reports.jsx'));
const Staff = lazy(() => import('./pages/Staff.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const Exercises = lazy(() => import('./pages/Exercises.jsx'));

function PageFallback() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center text-sm text-slate-500" role="status">
      Loading…
    </div>
  );
}

export default function App() {
  return (
    <Suspense fallback={<PageFallback />}>
    <RememberPublicPage />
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
          path="trainers"
          element={
            <ProtectedRoute permission="trainers">
              <Trainers />
            </ProtectedRoute>
          }
        />
        <Route
          path="trainers/:id"
          element={
            <ProtectedRoute permission="trainers">
              <TrainerDetail />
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
        <Route
          path="reports"
          element={
            <ProtectedRoute permission="reports">
              <Reports />
            </ProtectedRoute>
          }
        />
        <Route
          path="staff"
          element={
            <ProtectedRoute ownerOnly>
              <Staff />
            </ProtectedRoute>
          }
        />
        <Route path="exercises" element={<Exercises />} />
        <Route path="settings" element={<Settings />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
  );
}
