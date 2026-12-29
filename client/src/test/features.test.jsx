import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('../api/client.js', () => ({
  default: { get: (...a) => apiGet(...a), post: (...a) => apiPost(...a), patch: vi.fn(), delete: vi.fn() },
  downloadCsv: vi.fn(),
}));

let authState;
vi.mock('../context/AuthContext.jsx', () => ({ useAuth: () => authState }));
const toast = { success: vi.fn(), error: vi.fn(), push: vi.fn() };
vi.mock('../context/ToastContext.jsx', () => ({ useToast: () => toast }));
// A fake camera: starting the scanner "reads" the QR code in scannedCode.
let scannedCode = 'GYMSMART:GS-0001';
vi.mock('html5-qrcode', () => ({
  Html5Qrcode: class {
    constructor() {
      this.isScanning = false;
    }
    async start(_camera, _config, onScan) {
      this.isScanning = true;
      setTimeout(() => onScan(scannedCode), 0);
    }
    async stop() {
      this.isScanning = false;
    }
    clear() {}
  },
}));

const owner = () => ({
  user: { name: 'Owner', role: 'owner', permissions: {} },
  gym: { name: 'FitZone', slug: 'fitzone', paymentMethods: ['cash'] },
  loading: false,
  can: () => true,
});
const staff = (permissions) => ({
  user: { name: 'Staff', role: 'staff', permissions },
  gym: { name: 'FitZone', slug: 'fitzone', paymentMethods: ['cash'] },
  loading: false,
  can: (k) => Boolean(permissions[k]),
});

beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset();
  Object.values(toast).forEach((fn) => fn.mockReset());
  authState = owner();
});

describe('status labels', () => {
  it('shows readable labels for the new membership statuses', async () => {
    const { statusLabel, statusTone } = await import('../components/ui.jsx');
    expect(statusLabel('pending_payment')).toBe('Awaiting payment');
    expect(statusLabel('scheduled')).toBe('Scheduled');
    expect(statusLabel('bank_transfer')).toBe('Bank transfer');
    expect(statusTone('scheduled')).toBe('teal');
    expect(statusTone('pending_payment')).toBe('amber');
    expect(statusTone('expired')).toBe('red');
  });
});

describe('owner-only routes', () => {
  it('redirects staff away from an owner-only page and lets the owner in', async () => {
    const { default: ProtectedRoute } = await import('../components/ProtectedRoute.jsx');
    const tree = (
      <MemoryRouter initialEntries={['/app/staff']}>
        <Routes>
          <Route path="/app" element={<p>Dashboard home</p>} />
          <Route path="/app/staff" element={<ProtectedRoute ownerOnly><p>Staff admin</p></ProtectedRoute>} />
        </Routes>
      </MemoryRouter>
    );
    authState = staff({ members: true, staff: true });
    const { unmount } = render(tree);
    expect(screen.getByText('Dashboard home')).toBeInTheDocument();
    expect(screen.queryByText('Staff admin')).not.toBeInTheDocument();
    unmount();
    authState = owner();
    render(tree);
    expect(screen.getByText('Staff admin')).toBeInTheDocument();
  });
});

describe('attendance override', () => {
  it('asks for a reason when a membership is inactive and sends the override', async () => {
    const { default: Attendance } = await import('../pages/Attendance.jsx');
    apiGet.mockImplementation((url) => {
      if (url === '/members') return Promise.resolve({ data: { items: [{ _id: 'm1', memberCode: 'GS-0001', fullName: 'Ali Raza', membershipStatus: 'expired' }] } });
      if (url === '/attendance/stats') return Promise.resolve({ data: { today: 0, monthCount: 0, week: [] } });
      return Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1 } });
    });
    apiPost
      .mockRejectedValueOnce({
        response: { status: 403, data: { code: 'membership_inactive', canOverride: true, status: 'expired', message: 'Membership expired.', member: { fullName: 'Ali Raza' } } },
      })
      .mockResolvedValueOnce({ data: { member: { fullName: 'Ali Raza' }, warnings: [] } });
    render(<MemoryRouter><Attendance /></MemoryRouter>);
    expect(screen.queryByLabelText('Member')).not.toBeInTheDocument(); // no manual check-in
    fireEvent.click(screen.getByRole('button', { name: 'Scan member QR' }));
    const dialog = await screen.findByRole('dialog', { name: 'Membership not active' });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'Paying tomorrow, owner approved' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Check in anyway' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiPost.mock.calls[0]).toEqual(['/attendance/check-in', { qrCode: 'GYMSMART:GS-0001' }]);
    expect(apiPost.mock.calls[1]).toEqual(['/attendance/check-in', { qrCode: 'GYMSMART:GS-0001', override: true, overrideReason: 'Paying tomorrow, owner approved' }]);
   }, 20000); // the first test loads the page and its charts

  it('tells staff to ask the owner when they cannot override', async () => {
    authState = staff({ attendance: true });
    const { default: Attendance } = await import('../pages/Attendance.jsx');
    apiGet.mockImplementation((url) =>
      url === '/members'
        ? Promise.resolve({ data: { items: [{ _id: 'm1', memberCode: 'GS-0001', fullName: 'Ali Raza', membershipStatus: 'pending_payment' }] } })
        : Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, week: [] } })
    );
    apiPost.mockRejectedValueOnce({ response: { status: 403, data: { code: 'membership_inactive', canOverride: false, message: 'Membership is awaiting payment.' } } });
    render(<MemoryRouter><Attendance /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Scan member QR' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/awaiting payment.*Ask the owner/i)));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('a second scan of the same QR checks the member out', async () => {
    const { default: Attendance } = await import('../pages/Attendance.jsx');
    apiGet.mockImplementation(() => Promise.resolve({ data: { items: [], total: 0, pages: 1, page: 1, week: [] } }));
    apiPost.mockResolvedValueOnce({ data: { action: 'check_out', minutesInside: 75, member: { fullName: 'Ali Raza' } } });
    render(<MemoryRouter><Attendance /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Scan member QR' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Checked out Ali Raza after 75 min'));
  });
});

describe('payments', () => {
  const list = {
    items: [
      { _id: 'p1', receiptNo: 'RCP-000007', member: { fullName: 'Ali Raza', memberCode: 'GS-0001' }, plan: { name: 'Monthly' }, amountDue: 3000, amountPaid: 3000, method: 'cash', status: 'paid', paidAt: '2026-12-20T10:00:00Z' },
      { _id: 'p2', receiptNo: 'RCP-000006', member: { fullName: 'Sara', memberCode: 'GS-0002' }, plan: { name: 'Monthly' }, amountDue: 3000, amountPaid: 1000, method: 'cash', status: 'partial', paidAt: '2026-12-19T10:00:00Z', voidedAt: '2026-12-21T10:00:00Z', voidType: 'refund', voidReason: 'Left the city' },
    ],
    page: 1,
    pages: 1,
  };
  const mockLoads = () =>
    apiGet.mockImplementation((url) => {
      if (url === '/payments') return Promise.resolve({ data: list });
      if (url === '/payments/outstanding') return Promise.resolve({ data: { items: [], total: 0 } });
      return Promise.resolve({ data: { collected: 3000, byMethod: { cash: 3000 } } });
    });

  it('shows receipt numbers, voided state, and owner-only void/refund buttons', async () => {
    mockLoads();
    const { default: Payments } = await import('../pages/Payments.jsx');
    const { unmount } = render(<MemoryRouter><Payments /></MemoryRouter>);
    expect(await screen.findByText('RCP-000007')).toBeInTheDocument();
    expect(screen.getByText('Refunded')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Void payment' })).toHaveLength(1);
    unmount();

    authState = staff({ payments: true });
    render(<MemoryRouter><Payments /></MemoryRouter>);
    expect(await screen.findByText('RCP-000007')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void payment' })).not.toBeInTheDocument();
  });

  it('requires a reason and posts the void', async () => {
    mockLoads();
    apiPost.mockResolvedValue({ data: {} });
    const { default: Payments } = await import('../pages/Payments.jsx');
    render(<MemoryRouter><Payments /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Void payment' }));
    const dialog = await screen.findByRole('dialog', { name: 'Void payment' });
    const reason = within(dialog).getByLabelText(/Reason/);
    expect(reason).toBeRequired();
    fireEvent.change(reason, { target: { value: 'Entered twice' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Void payment' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/payments/p1/void', { reason: 'Entered twice', refundMethod: undefined }));
  });
});

describe('theme scope', () => {
  it('applies dark mode only to the workspace, staff sign-in and member portal', async () => {
    const { themedPath } = await import('../context/ThemeContext.jsx');
    expect(themedPath('/app/members')).toBe(true);
    expect(themedPath('/login')).toBe(true);
    expect(themedPath('/portal')).toBe(true);
    expect(themedPath('/')).toBe(false);
    expect(themedPath('/gym/fitzone')).toBe(false);
    expect(themedPath('/gyms')).toBe(false);
    expect(themedPath('/portal/login')).toBe(false);
  });
});

describe('gym dates', () => {
  it('uses the Pakistan date, not UTC, between midnight and 5am PKT', async () => {
    const { gymToday } = await import('../components/ui.jsx');
    // 21 Dec 20:52 UTC is 22 Dec 01:52 in Pakistan.
    expect(gymToday(new Date('2026-12-21T20:52:00Z'))).toBe('2026-12-22');
    expect(gymToday(new Date('2026-12-22T18:59:00Z'))).toBe('2026-12-22');
    expect(gymToday(new Date('2026-12-22T19:00:00Z'))).toBe('2026-12-23');
  });
});
