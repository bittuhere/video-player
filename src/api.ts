/**
 * Base URL of the Drive Cinema API server.
 *
 * Empty (same-origin) in the standard single-server deployment, where
 * Fastify serves both the built frontend and /api/*. Set VITE_API_BASE
 * at build time when the frontend is hosted separately from the API
 * (e.g. GitHub Pages frontend + API server on a VPS). The server
 * already sends permissive CORS headers for cross-origin use.
 */
const raw = (import.meta.env as Record<string, string | undefined>).VITE_API_BASE ?? '';

export const API_BASE = raw.replace(/\/+$/, '');

export function apiUrl(path: string): string {
  return `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;
}
