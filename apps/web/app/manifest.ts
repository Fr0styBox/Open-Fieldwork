import type { MetadataRoute } from 'next';

/** Web app manifest: lets people add Open Fieldwork to their home screen (the offline service worker is public/sw.js). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Open Fieldwork',
    short_name: 'Open Fieldwork',
    description: 'Open-source field service management software.',
    start_url: '/',
    display: 'standalone',
    background_color: '#f5f6f3',
    theme_color: '#11382e',
    icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
  };
}
