import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';

/** Static dashboard files: `<repo>/public/dashboard/`. Same depth from src/ and dist/. */
export const DEFAULT_DASHBOARD_DIR = fileURLToPath(new URL('../../public/dashboard/', import.meta.url));

/**
 * Strict content security policy: only same-origin scripts, styles and API calls; no inline
 * code, no framing, no form posts elsewhere.
 */
export const DASHBOARD_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const FILES: Record<string, { file: string; type: string }> = {
  '/dashboard': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/dashboard/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/dashboard/style.css': { file: 'style.css', type: 'text/css; charset=utf-8' },
  // Redesign 2026-12-31: vendored Lucide icons (ISC) and the sign-in illustration.
  '/dashboard/icons.js': { file: 'icons.js', type: 'text/javascript; charset=utf-8' },
  '/dashboard/sign-in.svg': { file: 'sign-in.svg', type: 'image/svg+xml; charset=utf-8' },
};

/** Serves the dashboard page. The page holds no data; everything comes from the authenticated API. */
export function registerDashboardUi(app: FastifyInstance, dir: string = DEFAULT_DASHBOARD_DIR): void {
  for (const [path, { file, type }] of Object.entries(FILES)) {
    const body = readFileSync(join(dir, file), 'utf8');
    app.get(path, async (_req, reply) =>
      reply
        .header('content-security-policy', DASHBOARD_CSP)
        .header('x-content-type-options', 'nosniff')
        .header('referrer-policy', 'no-referrer')
        .header('x-frame-options', 'DENY')
        .header('cache-control', 'no-cache')
        .type(type)
        .send(body),
    );
  }
}
