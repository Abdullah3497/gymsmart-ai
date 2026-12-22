import { StrictMode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiGet = vi.fn();
vi.mock('../api/client.js', () => ({
  default: { get: (...a) => apiGet(...a), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), defaults: { baseURL: '/api' } },
}));
const toast = { success: vi.fn(), error: vi.fn() };
vi.mock('../context/ToastContext.jsx', () => ({ useToast: () => toast }));

const images = [
  { _id: 'a', caption: 'Strength floor', url: '/public/gallery/a?v=1' },
  { _id: 'b', caption: '', url: '/public/gallery/b?v=1' },
];

beforeEach(() => {
  apiGet.mockReset();
  let n = 0;
  let listCalls = 0;
  globalThis.URL.createObjectURL = vi.fn(() => `blob:preview-${++n}`);
  globalThis.URL.revokeObjectURL = vi.fn();
  apiGet.mockImplementation((url) => {
    // Every call returns a fresh list object, and image downloads finish later than the list loads.
    if (url === '/settings/gallery') {
      // The second load lands after the first one's image downloads have started, as on a real network.
      const delay = 15 * listCalls++;
      return new Promise((resolve) => setTimeout(() => resolve({ data: { images: images.map((i) => ({ ...i })), max: 12 } }), delay));
    }
    return new Promise((resolve) => setTimeout(() => resolve({ data: new Blob(['x'], { type: 'image/jpeg' }) }), 30));
  });
});

describe('gallery manager previews', () => {
  it('shows every photo even when the list loads twice (React StrictMode)', async () => {
    const { default: GalleryManager } = await import('../components/GalleryManager.jsx');
    render(
      <StrictMode>
        <MemoryRouter>
          <GalleryManager publicUrl="/gym/x" publicEnabled />
        </MemoryRouter>
      </StrictMode>
    );
    await waitFor(() => {
      expect(screen.getByAltText('Strength floor').getAttribute('src')).toMatch(/^blob:preview-/);
      expect(screen.getByAltText('Gallery photo 2').getAttribute('src')).toMatch(/^blob:preview-/);
    });
    expect(apiGet.mock.calls.filter(([u]) => u === '/settings/gallery').length).toBeGreaterThan(1);
  });
});
