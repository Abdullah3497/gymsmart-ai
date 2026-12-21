import { useEffect } from 'react';

export const DEFAULT_FAVICON = '/favicon.svg';

function iconLink() {
  let link = document.querySelector("link[rel~='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  return link;
}

function showDefault(link) {
  link.type = 'image/svg+xml';
  link.href = DEFAULT_FAVICON;
}

/**
 * Show the gym's logo as the browser-tab icon while a page is mounted. Falls back to the GymSmart
 * icon when the gym has no logo, the URL is not http(s), or the image fails to load.
 */
export function useFavicon(logoUrl) {
  useEffect(() => {
    const link = iconLink();
    const url = typeof logoUrl === 'string' ? logoUrl.trim() : '';
    if (!/^https?:\/\//i.test(url)) {
      showDefault(link);
      return undefined;
    }
    let active = true;
    const probe = new Image();
    probe.onload = () => {
      if (!active) return;
      link.removeAttribute('type');
      link.href = url;
    };
    probe.onerror = () => {
      if (active) showDefault(link);
    };
    probe.src = url;
    return () => {
      active = false;
      showDefault(link);
    };
  }, [logoUrl]);
}
