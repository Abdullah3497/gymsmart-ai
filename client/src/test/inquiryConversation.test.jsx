import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('../api/client.js', () => ({ default: { get: (...a) => apiGet(...a), post: (...a) => apiPost(...a), patch: vi.fn() } }));
vi.mock('../context/AuthContext.jsx', () => ({ useAuth: () => ({ gym: { paymentMethods: ['cash'] }, user: { role: 'owner' } }) }));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const webInquiry = {
  _id: 'i1', name: 'Hina Akhtar', email: 'hina@visitor.test', phone: '0321-5550001', message: 'What are your fees?',
  status: 'new', autoResponse: { status: 'sent', author: 'ai' }, createdAt: '2026-12-29T10:00:00Z',
};
const other = {
  _id: 'i2', name: 'Kamran', email: 'kamran@visitor.test', phone: '', message: 'Salam', status: 'new',
  lastCustomerReplyAt: '2026-12-29T11:30:00Z', createdAt: '2026-12-29T11:00:00Z',
};
const customerReply = {
  _id: 'c0', kind: 'inquiry_customer_reply', channel: 'email', direction: 'incoming', author: 'customer', status: 'received',
  text: 'I want to become a member now.', createdAt: '2026-12-29T11:30:00Z',
};
const ack = {
  _id: 'c1', kind: 'inquiry_ack', channel: 'email', direction: 'outgoing', author: 'ai', status: 'sent',
  text: 'Hi Hina, our Monthly plan is PKR 3,000.', createdAt: '2026-12-29T10:00:05Z',
};

beforeEach(() => {
  apiGet.mockReset();
  apiPost.mockReset();
  toast.success.mockReset();
  apiGet.mockImplementation((url) => {
    if (url === '/inquiries') return Promise.resolve({ data: [webInquiry, other] });
    if (url === '/plans') return Promise.resolve({ data: [] });
    if (url === '/inquiries/i1/messages') return Promise.resolve({ data: { inquiry: webInquiry, messages: [ack] } });
    if (url === '/inquiries/i2/messages') return Promise.resolve({ data: { inquiry: other, messages: [customerReply] } });
    return Promise.resolve({ data: {} });
  });
});

describe('Inquiries → conversation and reply', () => {
  it('shows the auto-answer, the conversation, and sends a staff reply', async () => {
    const { default: Inquiries } = await import('../pages/Inquiries.jsx');
    render(<MemoryRouter><Inquiries /></MemoryRouter>);
    expect(await screen.findByText('Auto-answered by AI')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: /conversation & reply/i })[0]);
    expect(await screen.findByText('Hi Hina, our Monthly plan is PKR 3,000.')).toBeInTheDocument();
    expect(screen.getAllByText('Automatic answer', { exact: false }).length).toBeGreaterThan(0);

    const reply = { _id: 'c2', kind: 'inquiry_reply', channel: 'email', direction: 'outgoing', author: 'staff', status: 'sent', text: 'Hi Hina, see you soon!', createdAt: '2026-12-29T10:05:00Z' };
    apiPost.mockResolvedValue({ data: { result: { email: 'sent', whatsapp: 'queued' }, inquiry: { ...webInquiry, status: 'contacted' }, messages: [ack, reply] } });
    fireEvent.change(screen.getByLabelText('Reply to Hina Akhtar'), { target: { value: 'See you soon!' } });
    fireEvent.click(screen.getByRole('button', { name: /send reply/i }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/inquiries/i1/reply', { message: 'See you soon!', channels: ['email', 'whatsapp'] }));
    expect(await screen.findByText('Hi Hina, see you soon!')).toBeInTheDocument();
    expect(toast.success).toHaveBeenCalledWith('Reply email sent · WhatsApp on its way');
  });

  it("flags an inquiry whose visitor replied by email and shows the reply", async () => {
    const { default: Inquiries } = await import('../pages/Inquiries.jsx');
    render(<MemoryRouter><Inquiries /></MemoryRouter>);
    expect(await screen.findByText('Customer replied')).toBeInTheDocument();
    expect(screen.getAllByText('Customer replied')).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: /conversation & reply/i })[1]);
    expect(await screen.findByText('I want to become a member now.')).toBeInTheDocument();
    expect(screen.getByText('Customer')).toBeInTheDocument();
  });
});
