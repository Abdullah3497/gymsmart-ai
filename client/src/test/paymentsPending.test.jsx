import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
vi.mock('../api/client.js', () => ({ default: { get: (...a) => apiGet(...a), post: vi.fn() } }));
vi.mock('../context/AuthContext.jsx', () => ({ useAuth: () => ({ gym: { paymentMethods: ['cash'] }, user: { role: 'owner' } }) }));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const member = { _id: 'm1', fullName: 'Areeba Khan', memberCode: 'GS-0023' };
const unpaidRow = {
  _id: 'ms1', kind: 'unpaid', membershipId: 'ms1', membershipStatus: 'pending_payment', member,
  plan: { name: 'Monthly' }, amountDue: 5000, amountPaid: 0, remainingBalance: 5000, status: 'pending', currentStatus: 'pending', paidAt: null,
};
const outstandingItem = { membershipId: 'ms1', membershipStatus: 'pending_payment', member, plan: { name: 'Monthly' }, amountDue: 5000, amountPaid: 0, remainingBalance: 5000, status: 'pending' };

beforeEach(() => {
  apiGet.mockReset();
  apiGet.mockImplementation((url, options) => {
    if (url === '/payments') {
      const pending = options?.params?.status === 'pending';
      return Promise.resolve({ data: { items: pending ? [unpaidRow] : [], total: pending ? 1 : 0, page: 1, pages: 1 } });
    }
    if (url === '/payments/outstanding') return Promise.resolve({ data: { items: [outstandingItem], total: 5000 } });
    return Promise.resolve({ data: { collected: 0, byMethod: {} } });
  });
});

describe('Payments → Pending tab', () => {
  it('lists an unpaid member and opens Record payment with that membership selected', async () => {
    const { default: Payments } = await import('../pages/Payments.jsx');
    render(<MemoryRouter><Payments /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('tab', { name: /pending/i }));
    const row = (await screen.findByText('Areeba Khan')).closest('tr');
    expect(within(row).getByText('No payment yet')).toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: 'Record payment for Areeba Khan' }));
    const select = await screen.findByLabelText('Membership with outstanding balance');
    expect(select.value).toBe('ms1');
  });
});
