// Local runtime configuration for Meridian Ops n8n suite.
// Uses local node_modules or a shared n8n + MailDev directory via MERIDIAN_MODULES,
// keeping state isolated inside .n8n-data.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = dirname(fileURLToPath(import.meta.url));
const fwd = (p) => String(p).replace(/\\/g, '/');

const localMods = join(HERE, 'node_modules');
const sharedMods = join(homedir(), 'n8n-demos-runtime', 'node_modules');
export const MODULES = fwd(
  process.env.MERIDIAN_MODULES || (existsSync(join(localMods, 'n8n')) ? localMods : sharedMods)
);
export const DATA = fwd(process.env.MERIDIAN_DATA || join(HERE, '.n8n-data'));

export const N8N_PORT = 5678;
export const INBOX_PORT = 8025;
export const SMTP_PORT = 2525;
export const ASSETS_PORT = 8027;

export const BASE_URL = `http://127.0.0.1:${N8N_PORT}`;
export const INBOX_URL = `http://127.0.0.1:${INBOX_PORT}`;
export const ASSETS_URL = `http://127.0.0.1:${ASSETS_PORT}`;

// Demo-only webhook signing secret for the Call Handoff HMAC verification workflow.
export const DEMO_WEBHOOK_SECRET = 'meridian-demo-hmac-secret-local-only';
// Cut-off timestamp simulating a clean Zapier -> n8n live cutover boundary.
export const MIGRATION_CUTOFF_ISO = '2026-10-15T13:00:00Z';
