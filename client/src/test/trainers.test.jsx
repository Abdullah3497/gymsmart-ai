import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
const apiDelete = vi.fn();
vi.mock('../api/client.js', () => ({
  default: { get: (...a) => apiGet(...a), post: (...a) => apiPost(...a), patch: (...a) => apiPatch(...a), delete: (...a) => apiDelete(...a) },
  downloadCsv: vi.fn(),
}));

let authState;
vi.mock('../context/AuthContext.jsx', () => ({ useAuth: () => authState }));
const toast = { success: vi.fn(), error: vi.fn(), push: vi.fn() };
vi.mock('../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const owner = () => ({ user: { name: 'Owner', role: 'owner', permissions: {} }, gym: { name: 'FitZone' }, loading: false, can: () => true });
const staff = (permissions) => ({
  user: { name: 'Staff', role: 'staff', permissions },
  gym: { name: 'FitZone' },
  loading: false,
  can: (k) => Boolean(permissions[k]),
});

const trainer = (over = {}) => ({
  _id: 't1',
  name: 'Hamza Ali',
  phone: '03001234567',
  specialization: 'Strength',
  status: 'active',
  archivedAt: null,
  showOnPublicPage: false,
  availability: [{ day: 1, start: '09:00', end: '13:00' }],
  assignedMembers: 2,
  todaySessions: 1,
  todayAttendance: null,
  ...over,
});

beforeEach(() => {
  [apiGet, apiPost, apiPatch, apiDelete].forEach((fn) => fn.mockReset());
  Object.values(toast).forEach((fn) => fn.mockReset());
  authState = owner();
});

describe('trainer date helpers', () => {
  it('works in Pakistan time and calendar days', async () => {
    const { addDaysKey, dayKeyOf, timeKeyOf, weekdayOfKey, formatMinutes, availabilityText } = await import('../components/trainers.jsx');
    // 20:30 UTC is 01:30 the next day in Pakistan.
    expect(dayKeyOf('2026-12-21T20:30:00Z')).toBe('2026-12-22');
    expect(timeKeyOf('2026-12-21T20:30:00Z')).toBe('01:30');
    expect(addDaysKey('2026-12-30', 3)).toBe('2027-01-02');
    expect(weekdayOfKey('2026-12-22')).toBe(2);
    expect(formatMinutes(90)).toBe('1h 30m');
    expect(formatMinutes(45)).toBe('45m');
    expect(availabilityText([])).toMatch(/Any time/);
    expect(availabilityText([{ day: 1, start: '09:00', end: '13:00' }])).toBe('Mon 09:00–13:00');
  });
});

describe('Trainers page', () => {
  it('lists trainers with stats, filters by status and adds a trainer', async () => {
    apiGet.mockImplementation((url) => {
      if (url === '/trainers') return Promise.resolve({ data: { trainers: [trainer(), trainer({ _id: 't2', name: 'Sana Khan', status: 'inactive', assignedMembers: 0, todaySessions: 0 })], specializations: ['Strength'] } });
      return Promise.reject(new Error(`unexpected ${url}`));
    });
    apiPost.mockResolvedValue({ data: trainer({ _id: 't3', name: 'New Coach' }) });
    const { default: Trainers } = await import('../pages/Trainers.jsx');
    render(
      <MemoryRouter initialEntries={['/app/trainers']}>
        <Routes>
          <Route path="/app/trainers" element={<Trainers />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('Hamza Ali')).toBeInTheDocument();
    expect(screen.getByText('Sana Khan')).toBeInTheDocument();
    expect(screen.getByText('Members assigned').parentElement).toHaveTextContent('2');

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'inactive' } });
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/trainers', { params: { q: undefined, status: 'inactive', specialization: undefined } }));

    fireEvent.click(screen.getAllByRole('button', { name: /Add trainer/ })[0]);
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'New Coach' } });
    fireEvent.change(screen.getByLabelText('Phone'), { target: { value: '03009876543' } });
    fireEvent.click(screen.getByRole('button', { name: /Add working hours/ }));
    fireEvent.submit(screen.getByLabelText('Full name').closest('form'));
    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    const [url, body] = apiPost.mock.calls[0];
    expect(url).toBe('/trainers');
    expect(body).toMatchObject({ name: 'New Coach', phone: '03009876543', status: 'active', showOnPublicPage: false, availability: [{ day: 1, start: '09:00', end: '17:00' }] });
    expect(toast.success).toHaveBeenCalledWith('Trainer added');
  });

  it('shows booking conflicts from the server in the booking dialog', async () => {
    apiGet.mockImplementation((url, opts) => {
      if (url === '/trainers') return Promise.resolve({ data: { trainers: [trainer()], specializations: [] } });
      if (url === '/training-sessions') return Promise.resolve({ data: { sessions: [] } });
      if (url === '/trainers/member-options') return Promise.resolve({ data: [{ _id: 'm1', fullName: 'Ali Raza', memberCode: 'GS-0001', membershipStatus: 'active' }] });
      return Promise.reject(new Error(`unexpected ${url} ${JSON.stringify(opts)}`));
    });
    apiPost.mockRejectedValue({ response: { data: { message: 'Hamza Ali already has a session on 23 Dec from 10:00 am to 11:00 am' } } });
    const { default: Trainers } = await import('../pages/Trainers.jsx');
    render(
      <MemoryRouter initialEntries={['/app/trainers?tab=schedule']}>
        <Routes>
          <Route path="/app/trainers" element={<Trainers />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('No sessions on this day.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Book session/ }));
    fireEvent.click(await screen.findByRole('button', { name: /Ali Raza/ }));
    fireEvent.change(screen.getByLabelText('Trainer'), { target: { value: 't1' } });
    fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '10:00' } });
    fireEvent.submit(screen.getByLabelText('Start time').closest('form'));
    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(apiPost.mock.calls[0][0]).toBe('/training-sessions');
    expect(apiPost.mock.calls[0][1]).toMatchObject({ trainerId: 't1', memberId: 'm1', time: '10:00', durationMinutes: 60 });
    expect(await screen.findByRole('alert')).toHaveTextContent('Hamza Ali already has a session');
  });
});

describe('Member trainer card', () => {
  const memberTrainer = {
    current: { _id: 'a1', trainer: trainer(), startedAt: '2026-12-01T05:00:00Z', assignedBy: { name: 'Owner' }, notes: '' },
    history: [{ _id: 'a0', trainer: { name: 'Old Coach' }, startedAt: '2026-11-01T05:00:00Z', endedAt: '2026-12-01T05:00:00Z', endReason: 'reassigned', endedBy: { name: 'Owner' } }],
    upcomingSessions: [],
    recentSessions: [],
    sessionCounts: { scheduled: 0, completed: 3, missed: 1, cancelled: 0, total: 4 },
  };
  const member = { _id: 'm1', fullName: 'Ali Raza', memberCode: 'GS-0001', membershipStatus: 'active' };

  it('shows the trainer and history, and lets trainer managers reassign or remove', async () => {
    apiGet.mockResolvedValue({ data: memberTrainer });
    apiDelete.mockResolvedValue({ data: { message: 'Trainer removed' } });
    const { default: MemberTrainerCard } = await import('../components/MemberTrainerCard.jsx');
    render(<MemoryRouter><MemberTrainerCard member={member} /></MemoryRouter>);
    expect(await screen.findByText('Hamza Ali')).toBeInTheDocument();
    expect(screen.getByText(/Old Coach/)).toBeInTheDocument();
    expect(screen.getByText(/3 completed · 1 missed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reassign' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove trainer' }));
    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/members/m1/trainer'));
    expect(toast.success).toHaveBeenCalledWith('Trainer removed');
  });

  it('is read-only for staff without the trainers permission', async () => {
    authState = staff({ members: true });
    apiGet.mockResolvedValue({ data: memberTrainer });
    const { default: MemberTrainerCard } = await import('../components/MemberTrainerCard.jsx');
    render(<MemoryRouter><MemberTrainerCard member={member} /></MemoryRouter>);
    expect(await screen.findByText('Hamza Ali')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reassign' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Hamza Ali' })).not.toBeInTheDocument();
  });

  it('supports members without a trainer', async () => {
    apiGet.mockResolvedValue({ data: { ...memberTrainer, current: null, history: [] } });
    const { default: MemberTrainerCard } = await import('../components/MemberTrainerCard.jsx');
    render(<MemoryRouter><MemberTrainerCard member={member} /></MemoryRouter>);
    expect(await screen.findByText('No trainer assigned.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assign trainer' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Book session/ })).not.toBeInTheDocument();
  });
});

describe('trainer route permission', () => {
  it('keeps staff without the trainers permission out of the Trainers page', async () => {
    const { default: ProtectedRoute } = await import('../components/ProtectedRoute.jsx');
    const tree = (
      <MemoryRouter initialEntries={['/app/trainers']}>
        <Routes>
          <Route path="/app" element={<p>Dashboard home</p>} />
          <Route path="/app/trainers" element={<ProtectedRoute permission="trainers"><p>Trainer admin</p></ProtectedRoute>} />
        </Routes>
      </MemoryRouter>
    );
    authState = staff({ members: true });
    const { unmount } = render(tree);
    expect(screen.queryByText('Trainer admin')).not.toBeInTheDocument();
    unmount();
    authState = staff({ trainers: true });
    render(tree);
    expect(screen.getByText('Trainer admin')).toBeInTheDocument();
  });
});
