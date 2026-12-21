import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FAVICON, useFavicon } from '../hooks/useFavicon.js';

const icon = () => document.querySelector("link[rel~='icon']");

// jsdom never loads images, so drive Image load/error by hand.
function mockImage(outcome) {
  const instances = [];
  vi.stubGlobal('Image', class {
    constructor() { instances.push(this); }
    set src(value) { this._src = value; queueMicrotask(() => (outcome === 'load' ? this.onload?.() : this.onerror?.())); }
    get src() { return this._src; }
  });
  return instances;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.innerHTML = '';
});

describe('useFavicon', () => {
  it('shows the GymSmart icon when the gym has no logo', () => {
    renderHook(() => useFavicon(''));
    expect(icon().getAttribute('href')).toBe(DEFAULT_FAVICON);
  });

  it('ignores non-http logo values', () => {
    renderHook(() => useFavicon('javascript:alert(1)'));
    expect(icon().getAttribute('href')).toBe(DEFAULT_FAVICON);
  });

  it("shows the gym's logo once it loads, and restores the default on unmount", async () => {
    mockImage('load');
    const { unmount } = renderHook(() => useFavicon('https://cdn.example.com/gym-logo.png'));
    await Promise.resolve();
    expect(icon().getAttribute('href')).toBe('https://cdn.example.com/gym-logo.png');
    unmount();
    expect(icon().getAttribute('href')).toBe(DEFAULT_FAVICON);
  });

  it('falls back to the GymSmart icon when the logo fails to load', async () => {
    mockImage('error');
    renderHook(() => useFavicon('https://cdn.example.com/broken.png'));
    await Promise.resolve();
    expect(icon().getAttribute('href')).toBe(DEFAULT_FAVICON);
  });
});
