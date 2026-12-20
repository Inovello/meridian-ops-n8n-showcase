// Setup and run Meridian Ops real local n8n 2.45.5 + MailDev showcase.
//   node run.mjs setup  -> build JSONs, import into isolated .n8n-data, publish all 8 workflows
//   node run.mjs start  -> launch MailDev (8025), font server (8027), and real n8n (5678)

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { basename, join } from 'node:path';
import {
  HERE,
  MODULES,
  DATA,
  N8N_PORT,
  INBOX_PORT,
  SMTP_PORT,
  ASSETS_PORT,
  BASE_URL,
  INBOX_URL,
} from './config.mjs';

const N8N = join(MODULES, 'n8n/bin/n8n');
const MAILDEV = join(MODULES, 'maildev/bin/maildev');

const env = {
  ...process.env,
  N8N_USER_FOLDER: DATA,
  N8N_PORT: String(N8N_PORT),
  N8N_LISTEN_ADDRESS: '127.0.0.1',
  WEBHOOK_URL: `${BASE_URL}/`,
  EXECUTIONS_DATA_PRUNE: 'true',
  EXECUTIONS_DATA_MAX_AGE: '72',
  GENERIC_TIMEZONE: 'America/New_York',
  N8N_DIAGNOSTICS_ENABLED: 'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  N8N_PERSONALIZATION_ENABLED: 'false',
  N8N_HIRING_BANNER_ENABLED: 'false',
  N8N_INSECURE_DISABLE_WEBHOOK_IFRAME_SANDBOX: 'true',
};

const runOpts = { env, cwd: DATA };

const runN8n = (...args) => {
  const r = spawnSync(process.execPath, [N8N, ...args], { ...runOpts, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`n8n ${args.join(' ')} failed (exit ${r.status})`);
};

const portBusy = (port) =>
  new Promise((resolve) => {
    const s = createConnection({ port, host: '127.0.0.1' });
    s.on('connect', () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
  });

const ensureModules = () => {
  if (existsSync(N8N) && existsSync(MAILDEV)) return;
  console.error(`n8n or MailDev not found in ${MODULES}`);
  process.exit(1);
};

const cmd = process.argv[2];

if (cmd === 'setup') {
  ensureModules();
  if (await portBusy(N8N_PORT)) {
    console.error(`Port ${N8N_PORT} is already in use. Stop existing n8n first.`);
    process.exit(1);
  }
  mkdirSync(DATA, { recursive: true });
  const built = spawnSync(process.execPath, [join(HERE, 'build.mjs')], { env, stdio: 'inherit' });
  if (built.status !== 0) process.exit(built.status ?? 1);

  runN8n('import:credentials', `--input=${join(HERE, 'build/credentials.json')}`);
  runN8n('import:workflow', '--separate', `--input=${join(HERE, 'workflows')}`);

  for (const file of readdirSync(join(HERE, 'workflows')).filter((f) => f.endsWith('.json')).sort()) {
    const { id, name } = JSON.parse(readFileSync(join(HERE, 'workflows', file), 'utf8'));
    console.log(`publishing: ${name} (${id})`);
    runN8n('publish:workflow', `--id=${id}`);
  }
  console.log(`\nSetup complete. Next: node run.mjs start, then open ${BASE_URL}/webhook/meridian-reset`);
} else if (cmd === 'start') {
  ensureModules();
  if (await portBusy(N8N_PORT)) {
    console.error(`Port ${N8N_PORT} is already in use.`);
    process.exit(1);
  }
  mkdirSync(DATA, { recursive: true });

  const mail = spawn(
    process.execPath,
    [MAILDEV, '--smtp', String(SMTP_PORT), '--web', String(INBOX_PORT), '--ip', '127.0.0.1'],
    { ...runOpts, stdio: ['ignore', 'ignore', 'inherit'] }
  );

  const TYPES = { '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };
  const assets = createServer((req, res) => {
    const name = basename(decodeURIComponent(String(req.url || '').split('?')[0]));
    const ext = name.slice(name.lastIndexOf('.'));
    const file = join(HERE, 'assets', name);
    if (!TYPES[ext] || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': TYPES[ext],
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'max-age=86400',
    }).end(readFileSync(file));
  }).listen(ASSETS_PORT, '127.0.0.1');

  const app = spawn(process.execPath, [N8N, 'start'], { ...runOpts, stdio: 'inherit' });
  console.log(`
  Meridian Ops Production n8n Showcase
  ------------------------------------
  n8n Editor:        ${BASE_URL}
  Live Ops Board:    ${BASE_URL}/webhook/ops-board
  Reset Sample Data: ${BASE_URL}/webhook/meridian-reset
  Demo Inbox:        ${INBOX_URL}
  Press Ctrl+C to stop.
`);

  const stop = () => {
    mail.kill();
    app.kill();
    assets.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  app.on('exit', stop);
} else {
  console.log('Usage: node run.mjs setup | start');
}
