import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
vi.mock('../api/client.js', () => ({ default: { get: (...a) => apiGet(...a), post: vi.fn(), patch: vi.fn() } }));
vi.mock('../context/AuthContext.jsx', () => ({ useAuth: () => ({ gym: { paymentMethods: ['cash'] }, user: { role: 'owner' } }) }));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const dashboard = (messagingOnThisServer) => ({
  counts: { expiringToday: 0, expiring3: 0, expiring7: 0, expired: 0 },
  expiringToday: [], expiring3: [], expiring7: [], expired: [], followUps: [], renewalRequests: [],
  geminiConfigured: true,
  messagingOnThisServer,
});

function mockApi(messagingOnThisServer) {
  apiGet.mockImplementation((rawUrl) => {
    const url = String(rawUrl);
    if (url === '/renewals') return Promise.resolve({ data: dashboard(messagingOnThisServer) });
    if (url.startsWith('/integrations/renewal-outbox/attention')) return Promise.resolve({ data: { items: [], page: 1, pages: 1 } });
    if (url.startsWith('/integrations/messages')) return Promise.resolve({ data: { outbound: [], inbound: [] } });
    return Promise.resolve({ data: { items: [] } });
  });
}

beforeEach(() => apiGet.mockReset());

describe('Renewals on the online version', () => {
  it('explains that WhatsApp messages are sent by the gym\'s own server', async () => {
    mockApi(false);
    const { default: Renewals } = await import('../pages/Renewals.jsx');
    render(<MemoryRouter><Renewals /></MemoryRouter>);
    expect(await screen.findByText(/This is the online version/)).toBeInTheDocument();
  });

  it('shows no such note on the gym\'s own server', async () => {
    mockApi(true);
    const { default: Renewals } = await import('../pages/Renewals.jsx');
    render(<MemoryRouter><Renewals /></MemoryRouter>);
    await screen.findByText('Renewals');
    expect(screen.queryByText(/This is the online version/)).not.toBeInTheDocument();
  });
});
