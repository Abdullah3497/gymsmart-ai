import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
vi.mock('../api/client.js', () => ({
  default: { get: (...args) => apiGet(...args), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

let authState;
vi.mock('../context/AuthContext.jsx', () => ({
  useAuth: () => authState,
}));

vi.mock('../context/ToastContext.jsx', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), push: vi.fn() }),
}));

function ownerAuth() {
  return {
    user: { name: 'Owner', role: 'owner', permissions: {} },
    gym: { name: 'FitZone', slug: 'fitzone', paymentMethods: ['cash'] },
    loading: false,
    can: () => true,
  };
}

function staffAuth(permissions) {
  return {
    user: { name: 'Staff', role: 'staff', permissions },
    gym: { name: 'FitZone', slug: 'fitzone', paymentMethods: ['cash'] },
    loading: false,
    can: (key) => Boolean(permissions[key]),
  };
}

const memberPack = {
  member: {
    _id: 'm1',
    fullName: 'Ali Raza',
    memberCode: 'GS-0001',
    phone: '03001234567',
    email: '',
    joiningDate: '2026-01-01T00:00:00.000Z',
    membershipStatus: 'active',
    paymentStatus: 'paid',
    portalEnabled: false,
  },
  memberships: [],
  payments: [],
  attendance: [],
  membershipBalances: [],
};

beforeEach(() => {
  apiGet.mockReset();
  authState = ownerAuth();
});

describe('Member Detail navigation', () => {
  it('shows a Back to Members link that returns to the member list', async () => {
    const { default: MemberDetail } = await import('../pages/MemberDetail.jsx');
    apiGet.mockImplementation((url) => {
      if (url === '/members/m1') return Promise.resolve({ data: memberPack });
      if (url === '/plans') return Promise.resolve({ data: [] });
      return Promise.resolve({ data: { items: [] } });
    });
    render(
      <MemoryRouter initialEntries={['/app/members/m1']}>
        <Routes>
          <Route path="/app/members/:id" element={<MemberDetail />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByRole('heading', { name: 'Ali Raza' })).toBeInTheDocument();
    const back = screen.getByRole('link', { name: /back to members/i });
    expect(back).toHaveAttribute('href', '/app/members');
  });

  it('shows an error state with a way back when the member cannot be loaded', async () => {
    const { default: MemberDetail } = await import('../pages/MemberDetail.jsx');
    apiGet.mockImplementation((url) =>
      url === '/members/missing'
        ? Promise.reject({ response: { status: 404, data: { message: 'Member not found' } } })
        : Promise.resolve({ data: [] })
    );
    render(
      <MemoryRouter initialEntries={['/app/members/missing']}>
        <Routes>
          <Route path="/app/members/:id" element={<MemberDetail />} />
        </Routes>
      </MemoryRouter>
    );
    expect(await screen.findByText('Member not found')).toBeInTheDocument();
    expect(screen.queryByText(/loading profile/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to members/i })).toHaveAttribute('href', '/app/members');
  });
});

describe('Public mobile navigation', () => {
  it('Landing exposes storefront and portal links in the mobile nav', async () => {
    const { default: Landing } = await import('../pages/Landing.jsx');
    render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>
    );
    const mobileNav = screen.getByRole('navigation', { name: /site sections/i });
    expect(within(mobileNav).getByRole('link', { name: 'Gym Storefronts' })).toHaveAttribute('href', '/gyms');
    expect(within(mobileNav).getByRole('link', { name: 'Member Portal' })).toHaveAttribute('href', '/portal/login');
    expect(mobileNav.className).toContain('md:hidden');
  });

  it('Gym storefront exposes section links and staff login on mobile', async () => {
    const { default: GymStorefront } = await import('../pages/GymStorefront.jsx');
    apiGet.mockResolvedValue({
      data: {
        gym: { _id: 'g1', name: 'FitZone', slug: 'fitzone', facilities: ['Free weights'], services: [], whatsappDigits: '' },
        plans: [],
      },
    });
    render(
      <MemoryRouter initialEntries={['/gym/fitzone']}>
        <Routes>
          <Route path="/gym/:slug" element={<GymStorefront />} />
        </Routes>
      </MemoryRouter>
    );
    const mobileNav = await screen.findByRole('navigation', { name: /page sections/i });
    for (const name of ['Plans', 'Facilities', 'Contact']) {
      expect(within(mobileNav).getByRole('link', { name })).toBeInTheDocument();
    }
    expect(within(mobileNav).getByRole('link', { name: 'Staff Login' })).toHaveAttribute('href', '/login');
  });

  it('Gym storefront hides sections the gym has not filled in', async () => {
    const { default: GymStorefront } = await import('../pages/GymStorefront.jsx');
    apiGet.mockResolvedValue({
      data: { gym: { _id: 'g1', name: 'FitZone', slug: 'fitzone', facilities: [], services: [], whatsappDigits: '' }, plans: [] },
    });
    render(
      <MemoryRouter initialEntries={['/gym/fitzone']}>
        <Routes>
          <Route path="/gym/:slug" element={<GymStorefront />} />
        </Routes>
      </MemoryRouter>
    );
    const mobileNav = await screen.findByRole('navigation', { name: /page sections/i });
    expect(within(mobileNav).queryByRole('link', { name: 'Facilities' })).not.toBeInTheDocument();
    expect(within(mobileNav).queryByRole('link', { name: 'Gallery' })).not.toBeInTheDocument();
    expect(within(mobileNav).getByRole('link', { name: 'Plans' })).toBeInTheDocument();
  });
});

describe('AI assistant permissions', () => {
  async function renderAssistant() {
    const { default: Assistant } = await import('../pages/Assistant.jsx');
    apiGet.mockImplementation((url) =>
      Promise.resolve({ data: url === '/ai/tools' ? { geminiConfigured: true } : [] })
    );
    render(
      <MemoryRouter>
        <Assistant />
      </MemoryRouter>
    );
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/ai/conversations'));
  }

  it('hides revenue and balance suggestions from staff without finance access', async () => {
    authState = staffAuth({ ai: true });
    await renderAssistant();
    expect(screen.getByRole('button', { name: /active members/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /revenue/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /pending payments/i })).not.toBeInTheDocument();
  });

  it('shows finance suggestions to owners', async () => {
    await renderAssistant();
    expect(screen.getAllByRole('button', { name: /revenue/i }).length).toBeGreaterThan(0);
  });
});

describe('Protected routes', () => {
  it('redirects staff away from pages they lack permission for', async () => {
    const { default: ProtectedRoute } = await import('../components/ProtectedRoute.jsx');
    authState = staffAuth({ members: true });
    render(
      <MemoryRouter initialEntries={['/app/payments']}>
        <Routes>
          <Route path="/app" element={<p>Dashboard home</p>} />
          <Route
            path="/app/payments"
            element={
              <ProtectedRoute permission="payments">
                <p>Payments page</p>
              </ProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Dashboard home')).toBeInTheDocument();
    expect(screen.queryByText('Payments page')).not.toBeInTheDocument();
  });

  it('sends signed-out visitors to the login page', async () => {
    const { default: ProtectedRoute } = await import('../components/ProtectedRoute.jsx');
    authState = { user: null, loading: false, can: () => false };
    render(
      <MemoryRouter initialEntries={['/app']}>
        <Routes>
          <Route path="/login" element={<p>Login screen</p>} />
          <Route
            path="/app"
            element={
              <ProtectedRoute>
                <p>Workspace</p>
              </ProtectedRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );
    expect(screen.getByText('Login screen')).toBeInTheDocument();
  });
});
