import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
vi.mock('../api/client.js', () => ({
  default: { get: (...a) => apiGet(...a), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), defaults: { baseURL: '/api' } },
  downloadCsv: vi.fn(),
}));
vi.mock('../components/PublicChatbot.jsx', () => ({ default: () => null }));

const gymPage = (gallery) => ({
  gym: { _id: 'g1', name: 'Iron Pulse', slug: 'iron-pulse', city: 'Lahore', address: 'Main Boulevard', facilities: [], services: [], openingHours: 'Mon–Sat 6am–11pm' },
  plans: [],
  trainers: [{ _id: 't1', name: 'Sana Khan', specialization: 'Yoga', experienceYears: 4 }],
  gallery,
});

beforeEach(() => apiGet.mockReset());

async function renderStorefront(data) {
  apiGet.mockResolvedValue({ data });
  const { default: GymStorefront } = await import('../pages/GymStorefront.jsx');
  render(
    <MemoryRouter initialEntries={['/gym/iron-pulse']}>
      <Routes><Route path="/gym/:slug" element={<GymStorefront />} /></Routes>
    </MemoryRouter>
  );
  await screen.findAllByText('Iron Pulse');
}

describe('public gym page', () => {
  it('shows the gallery, uses the first photo as the header, and opens a photo viewer', async () => {
    await renderStorefront(gymPage([
      { _id: 'a', caption: 'Strength floor', url: '/public/gallery/a?v=1' },
      { _id: 'b', caption: 'Cardio', url: '/public/gallery/b?v=1' },
    ]));
    expect(screen.getByText('Inside Iron Pulse')).toBeInTheDocument();
    expect(document.querySelector('section.isolate img').getAttribute('src')).toBe('/api/public/gallery/a?v=1');
    fireEvent.click(screen.getByRole('button', { name: 'Open photo: Cardio' }));
    const viewer = screen.getByRole('dialog', { name: 'Photo viewer' });
    expect(within(viewer).getByText(/2 \/ 2/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(within(screen.getByRole('dialog', { name: 'Photo viewer' })).getByText(/1 \/ 2/)).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Photo viewer' })).not.toBeInTheDocument();
    expect(screen.getByText('Sana Khan')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /get directions/i })).toHaveAttribute(
      'href',
      'https://www.google.com/maps/search/?api=1&query=Iron%20Pulse%2C%20Main%20Boulevard%2C%20Lahore'
    );
    // Contact form: email is required, phone is optional.
    expect(screen.getByLabelText('Email')).toBeRequired();
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Phone / WhatsApp (optional)')).not.toBeRequired();
  });

  it('hides the gallery section and nav link when the gym has no photos', async () => {
    await renderStorefront(gymPage([]));
    expect(screen.queryByText('Inside Iron Pulse')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('link', { name: 'Gallery' })).toHaveLength(0);
    expect(document.querySelector('section.isolate')).toBeNull();
  });
});
