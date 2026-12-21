import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  // Node 25+ exposes its own (possibly undefined) global localStorage; prefer jsdom's window storage.
  window.localStorage?.clear?.();
});

// jsdom has no ResizeObserver; recharts' ResponsiveContainer needs one.
if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
