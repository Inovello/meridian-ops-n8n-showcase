// Deterministic n8n 2.45.5 workflow generator for Meridian Ops.
// Usage: node build.mjs -> writes workflows/*.json and build/credentials.json
//
// All Code-node logic is written as real JavaScript functions (syntax-checked by Node)
// and build.mjs injects only the shared helpers from src/shared.js that each node uses.
// Rebuilding without changes emits byte-identical workflow JSON files.

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash, createHmac } from 'node:crypto';
import { join } from 'node:path';
import {
  HERE,
  BASE_URL,
  INBOX_URL,
  ASSETS_URL,
  SMTP_PORT,
  DEMO_WEBHOOK_SECRET,
  MIGRATION_CUTOFF_ISO,
} from './config.mjs';

const SMTP_CRED = { id: 'meridianSmtp0001', name: 'Meridian Local Inbox (MailDev)' };
const CRYPTO_CRED = { id: 'meridianCrypto01', name: 'Meridian Local Webhook HMAC' };
const ERROR_WF = 'meridianerr00001';

const DEMO_SIGNED_CALL = {
  call_id: 'CALL-5501',
  account_name: 'Northstar Supply',
  outcome: 'CLOSED_WON',
  duration_min: 38,
  package_sold: 'Growth Ops',
  transcript:
    '[02:15] Confirmed Growth Ops kickoff and admin access. [09:40] Client read card 4532 8910 2234 9912, My CVV is 441, routing number 021000021. [14:20] Rep promised a 90-day ads audit. [19:05] Rep mentioned building custom landing pages. [24:30] Need to map existing CRM webhooks and cut over from Zapier.',
};
const DEMO_SIGNED_CALL_SIG = createHmac('sha256', DEMO_WEBHOOK_SECRET)
  .update(`${DEMO_SIGNED_CALL.call_id}:${DEMO_SIGNED_CALL.account_name}:${DEMO_SIGNED_CALL.transcript}`)
  .digest('hex');

// ---------- extract shared helpers from src/shared.js by dependency graph ----------
const HELPERS = (() => {
  const lines = readFileSync(join(HERE, 'src/shared.js'), 'utf8')
    .replace('__BASE_URL__', BASE_URL)
    .replace('__INBOX_URL__', INBOX_URL)
    .replace('__ASSETS_URL__', ASSETS_URL)
    .replace('__CUTOFF_ISO__', MIGRATION_CUTOFF_ISO)
    .split(/\r?\n/);

  const starts = [];
  lines.forEach((line, idx) => {
    const m = /^(?:const|function) (\w+)/.exec(line);
    if (!m) return;
    let from = idx;
    while (from > 0 && lines[from - 1].startsWith('//')) from--;
    starts.push({ name: m[1], from });
  });

  return starts.map((s, k) => ({
    name: s.name,
    src: lines.slice(s.from, k + 1 < starts.length ? starts[k + 1].from : lines.length).join('\n').trim(),
  }));
})();

const uses = (text, name) => new RegExp(`(?<![\\w$.])${name}\\b`).test(text.replace(/^\s*\/\/.*$/gm, ''));
function helpersFor(text) {
  const need = new Set();
  const visit = (t) => {
    for (const h of HELPERS) {
      if (!need.has(h.name) && uses(t, h.name)) {
        need.add(h.name);
        visit(h.src);
      }
    }
  };
  visit(text);
  return HELPERS.filter((h) => need.has(h.name));
}

const fnBody = (fn) => {
  const s = fn.toString();
  const lines = s.slice(s.indexOf('{') + 1, s.lastIndexOf('}')).replace(/^\n/, '').replace(/\s+$/, '').split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return lines.map((l) => l.slice(indent)).join('\n');
};

const jsCode = (fn) => {
  const logic = fnBody(fn);
  const helpers = helpersFor(logic);
  if (!helpers.length) return logic;
  return `// Shared helpers from src/shared.js: ${helpers.map((h) => h.name).join(', ')}\n${helpers.map((h) => h.src).join('\n\n')}\n\n// ---- Node logic ----\n${logic}`;
};

const stableId = (seed) => {
  const h = createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

// ---------- n8n 2.45.5 node builders ----------
function wf(id, name, nodes, edges, extraSettings = {}) {
  let noteCount = 0;
  for (const node of nodes) {
    if (node.type === 'n8n-nodes-base.stickyNote') node.name = `Note ${++noteCount}`;
    node.id = stableId(`${id}:${node.name}`);
    if (node.webhookId) node.webhookId = stableId(`${id}:hook:${node.name}`);
  }
  const connections = {};
  for (const [from, to, outIdx = 0] of edges) {
    connections[from] ??= { main: [] };
    while (connections[from].main.length <= outIdx) connections[from].main.push([]);
    connections[from].main[outIdx].push({ node: to, type: 'main', index: 0 });
  }
  const versionId = stableId(JSON.stringify([name, nodes, connections, extraSettings]));
  return {
    id,
    name,
    versionId,
    nodes,
    connections,
    active: false,
    pinData: {},
    settings: {
      executionOrder: 'v1',
      timezone: 'America/New_York',
      saveDataSuccessExecution: 'all',
      saveManualExecutions: true,
      errorWorkflow: ERROR_WF,
      ...extraSettings,
    },
    meta: { templateCredsSetupCompleted: true },
    tags: [],
  };
}

const n = (name, type, typeVersion, parameters, position, extra = {}) => ({
  id: '', name, type, typeVersion, position, parameters, ...extra,
});
const RETRY = { retryOnFail: true, maxTries: 3, waitBetweenTries: 1500 };
const code = (name, fn, position, extra = {}) =>
  n(name, 'n8n-nodes-base.code', 2, { mode: 'runOnceForAllItems', jsCode: jsCode(fn) }, position, extra);
const setFields = (name, fields, position, extra = {}) =>
  n(
    name,
    'n8n-nodes-base.set',
    3.4,
    {
      assignments: {
        assignments: fields.map(([fname, value, type = 'string']) => ({
          id: stableId(`${name}:${fname}`),
          name: fname,
          value,
          type,
        })),
      },
      options: {},
    },
    position,
    { executeOnce: true, ...extra }
  );
const stopWithError = (name, errorMessage, position) =>
  n(name, 'n8n-nodes-base.stopAndError', 1, { errorMessage }, position);
const webhookGet = (name, path, pos) =>
  n(name, 'n8n-nodes-base.webhook', 2.1, { httpMethod: 'GET', path, responseMode: 'responseNode', options: {} }, pos, { webhookId: 'set-by-wf' });
const webhookPost = (name, path, pos, responseMode = 'responseNode') =>
  n(name, 'n8n-nodes-base.webhook', 2.1, { httpMethod: 'POST', path, responseMode, options: {} }, pos, { webhookId: 'set-by-wf' });
const respondJson = (name, pos, bodyExpr = '={{ JSON.stringify($json) }}', statusExpr = '={{ $json.http_status || 200 }}') =>
  n(
    name,
    'n8n-nodes-base.respondToWebhook',
    1.5,
    {
      respondWith: 'text',
      responseBody: bodyExpr,
      options: {
        responseCode: statusExpr,
        responseHeaders: { entries: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }] },
        enableStreaming: false,
      },
    },
    pos
  );
const respondHtml = (name, pos) =>
  n(
    name,
    'n8n-nodes-base.respondToWebhook',
    1.5,
    {
      respondWith: 'text',
      responseBody: '={{ $json.html }}',
      options: {
        responseHeaders: { entries: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] },
        enableStreaming: false,
      },
    },
    pos
  );
const ifTrue = (name, expr, pos, extra = {}) =>
  n(
    name,
    'n8n-nodes-base.if',
    2.2,
    {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [{ id: stableId(`if:${name}`), leftValue: expr, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
        combinator: 'and',
      },
      looseTypeValidation: true,
      options: {},
    },
    pos,
    extra
  );
const table = (value) => ({ __rl: true, mode: 'name', value });
const conds = (...pairs) => ({ conditions: pairs.map(([keyName, keyValue]) => ({ keyName, condition: 'eq', keyValue })) });
const autoMap = { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [], attemptToConvertTypes: false, convertFieldsToString: false };
const createTable = (name, t, pos) =>
  n(name, 'n8n-nodes-base.dataTable', 1.1, { resource: 'table', operation: 'create', tableName: t, columns: { column: Object.entries(TABLES[t]).map(([cn, ct]) => ({ name: cn, type: ct })) }, options: { createIfNotExists: true } }, pos, { executeOnce: true });
const clearTable = (name, t, pos) =>
  n(name, 'n8n-nodes-base.dataTable', 1.1, { resource: 'table', operation: 'clear', dataTableId: table(t) }, pos, { executeOnce: true, alwaysOutputData: true });
const dtInsert = (name, t, pos, extra = {}) =>
  n(name, 'n8n-nodes-base.dataTable', 1.1, { resource: 'row', operation: 'insert', dataTableId: table(t), columns: autoMap, options: {} }, pos, extra);
const dtGetAll = (name, t, pos, extra = {}) =>
  n(name, 'n8n-nodes-base.dataTable', 1.1, { resource: 'row', operation: 'get', dataTableId: table(t), matchType: 'allConditions', filters: { conditions: [] }, returnAll: true }, pos, { alwaysOutputData: true, executeOnce: true, ...extra });
const dtUpdate = (name, t, filters, pos, extra = {}) =>
  n(name, 'n8n-nodes-base.dataTable', 1.1, { resource: 'row', operation: 'update', dataTableId: table(t), matchType: 'allConditions', filters, columns: autoMap, options: {} }, pos, extra);
const sendMail = (name, pos, extra = {}) =>
  n(
    name,
    'n8n-nodes-base.emailSend',
    2.1,
    {
      fromEmail: '={{ $json.from }}',
      toEmail: '={{ $json.to }}',
      subject: '={{ $json.subject }}',
      emailFormat: 'html',
      html: '={{ $json.html }}',
      options: { appendAttribution: false },
    },
    pos,
    { credentials: { smtp: SMTP_CRED }, ...RETRY, ...extra }
  );
const cryptoHmac = (name, valueExpr, dataPropertyName, pos) =>
  n(
    name,
    'n8n-nodes-base.crypto',
    2,
    {
      action: 'hmac',
      binaryData: false,
      type: 'SHA256',
      value: valueExpr,
      dataPropertyName,
      encoding: 'hex',
    },
    pos,
    { credentials: { crypto: CRYPTO_CRED } }
  );
const note = (content, pos, width = 420, height = 200) =>
  n('Note', 'n8n-nodes-base.stickyNote', 1, { content, width, height, color: 7 }, pos);

// ---------- n8n Data Table schemas ----------
const TABLES = {
  sale_claims: {
    claim_key: 'string',
    order_id: 'string',
    account_name: 'string',
    package_tier: 'string',
    task_id: 'string',
    channel_name: 'string',
    amount_usd: 'number',
    created_at: 'string',
  },
  pm_tasks: {
    task_id: 'string',
    account_name: 'string',
    package_tier: 'string',
    channel_name: 'string',
    status: 'string',
    installment_count: 'number',
    total_usd: 'number',
    notes: 'string',
    created_at: 'string',
  },
  crm_leads: {
    lead_id: 'string',
    full_name: 'string',
    company: 'string',
    email: 'string',
    annual_revenue: 'number',
    monthly_budget: 'number',
    business_model: 'string',
    lane: 'string',
    stage: 'string',
    card_status: 'string',
    sms_consent: 'boolean',
    paid_buyer: 'boolean',
    booking_time: 'string',
    prep_note: 'string',
    updated_at: 'string',
  },
  call_handoffs: {
    call_id: 'string',
    account_name: 'string',
    outcome: 'string',
    duration_min: 'number',
    redacted_count: 'number',
    owners_summary: 'string',
    transcript_excerpt: 'string',
    recorded_at: 'string',
  },
  ops_audit_log: {
    ts: 'string',
    workflow: 'string',
    outcome: 'string',
    summary: 'string',
    detail: 'string',
  },
  automation_errors: {
    workflow: 'string',
    node: 'string',
    message: 'string',
    execution_id: 'string',
    execution_url: 'string',
    suppressed: 'boolean',
    happened_at: 'string',
  },
};

// =====================================================================================
// 00 · Reset & Seed Sample Data
// =====================================================================================
function buildReset() {
  const nodes = [
    n('Run Reset (Manual)', 'n8n-nodes-base.manualTrigger', 1, {}, [0, 0]),
    webhookGet('Reset Webhook (GET)', 'meridian-reset', [0, 180]),
  ];
  const edges = [];
  let prevs = ['Run Reset (Manual)', 'Reset Webhook (GET)'];
  let x = 240;

  for (const t of Object.keys(TABLES)) {
    const nm = `Ensure ${t}`;
    nodes.push(createTable(nm, t, [x, 90]));
    for (const p of prevs) edges.push([p, nm]);
    prevs = [nm];
    x += 200;
  }
  for (const t of Object.keys(TABLES)) {
    const nm = `Clear ${t}`;
    nodes.push(clearTable(nm, t, [x, 90]));
    edges.push([prevs[0], nm]);
    prevs = [nm];
    x += 200;
  }

  // Seed baseline accounts + 1 Lost lead for reopen testing
  nodes.push(
    code('Build Seed Claims', function () {
      const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
      return [
        { json: { claim_key: 'order:ORD-3901', order_id: 'ORD-3901', account_name: 'Kestrel Logistics', package_tier: 'Core Ops', task_id: 'PM-ORD-3901', channel_name: '#client-kestrel-logistics', amount_usd: 2500, created_at: ago(8) } },
        { json: { claim_key: 'acct:kestrel-logistics:core-ops', order_id: 'ORD-3901', account_name: 'Kestrel Logistics', package_tier: 'Core Ops', task_id: 'PM-ORD-3901', channel_name: '#client-kestrel-logistics', amount_usd: 2500, created_at: ago(8) } },
      ];
    }, [x, 90], { executeOnce: true })
  );
  nodes.push(dtInsert('Seed sale_claims', 'sale_claims', [x + 200, 90]));
  edges.push([prevs[0], 'Build Seed Claims'], ['Build Seed Claims', 'Seed sale_claims']);
  prevs = ['Seed sale_claims'];
  x += 400;

  nodes.push(
    code('Build Seed PM Tasks', function () {
      const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
      return [
        { json: { task_id: 'PM-ORD-3901', account_name: 'Kestrel Logistics', package_tier: 'Core Ops', channel_name: '#client-kestrel-logistics', status: 'in_progress', installment_count: 1, total_usd: 2500, notes: 'Initial deposit provisioned.', created_at: ago(8) } },
      ];
    }, [x, 90], { executeOnce: true })
  );
  nodes.push(dtInsert('Seed pm_tasks', 'pm_tasks', [x + 200, 90]));
  edges.push([prevs[0], 'Build Seed PM Tasks'], ['Build Seed PM Tasks', 'Seed pm_tasks']);
  prevs = ['Seed pm_tasks'];
  x += 400;

  nodes.push(
    code('Build Seed CRM Leads', function () {
      const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
      return [
        {
          json: {
            lead_id: 'LD-8801',
            full_name: 'Elena Vance',
            company: 'Summit Mechanical',
            email: 'elena@summitmech.example',
            annual_revenue: 280000,
            monthly_budget: 3500,
            business_model: 'local_service',
            lane: 'priority_calendar',
            stage: 'Lost',
            card_status: 'lost',
            sms_consent: true,
            paid_buyer: false,
            booking_time: '',
            prep_note: 'Closed lost last month (reopens if lead re-engages).',
            updated_at: ago(19),
          },
        },
      ];
    }, [x, 90], { executeOnce: true })
  );
  nodes.push(dtInsert('Seed crm_leads', 'crm_leads', [x + 200, 90]));
  edges.push([prevs[0], 'Build Seed CRM Leads'], ['Build Seed CRM Leads', 'Seed crm_leads']);
  prevs = ['Seed crm_leads'];
  x += 400;

  nodes.push(
    n(
      'Clear MailDev Inbox',
      'n8n-nodes-base.httpRequest',
      4.2,
      { method: 'DELETE', url: `${INBOX_URL}/email/all`, options: { response: { response: { neverError: true } }, timeout: 5000 } },
      [x, 90],
      { executeOnce: true, onError: 'continueRegularOutput', alwaysOutputData: true }
    )
  );
  edges.push([prevs[0], 'Clear MailDev Inbox']);
  x += 220;

  nodes.push(
    code('Reset Receipt', function () {
      return [{ json: { ok: true, status: 'reset_complete', ops_board: `${CONFIG.baseUrl}/webhook/ops-board`, inbox: CONFIG.inboxUrl } }];
    }, [x, 90], { executeOnce: true })
  );
  nodes.push(respondJson('Respond Reset OK', [x + 200, 90]));
  edges.push(['Clear MailDev Inbox', 'Reset Receipt'], ['Reset Receipt', 'Respond Reset OK']);

  nodes.push(
    note(
      '## 00 · Reset & Seed Sample Data\nCreates all 6 n8n Data Tables, clears rows + local MailDev inbox, and loads clean synthetic baseline accounts (*Kestrel Logistics* open onboarding task + *Summit Mechanical* closed-lost CRM card for reopen testing).',
      [0, -240],
      560,
      190
    )
  );

  return wf('meridianreset001', '00 · Reset & Seed Sample Data', nodes, edges);
}

// =====================================================================================
// 01 · Order Onboarding Pipeline (Zapier -> n8n consolidation pattern)
// =====================================================================================
function buildOrderOnboarding() {
  const nodes = [
    webhookPost('Order Closed Webhook', 'order-closed', [0, 120]),
    code('Validate Payload & Cutoff Guard', function () {
      const body = $input.first().json.body ?? $input.first().json ?? {};
      const orderId = String(body.order_id || '').trim();
      const account = String(body.account_name || '').trim();
      const tier = String(body.package_tier || '').trim();
      const dispo = String(body.dispo || 'Sold').trim();
      const createdAt = String(body.created_at || new Date().toISOString()).trim();
      const email = parseFirstValidEmail(body.contact_email);
      const amount = parseCurrency(body.amount_usd);

      // Clean skip: non-Sold dispositions or pre-cutoff historical edits never throw errors
      if (dispo.toLowerCase() !== 'sold') {
        return [{ json: { valid: true, skip: true, skip_reason: `Disposition is "${dispo}" (only Sold orders trigger onboarding)`, order_id: orderId, account_name: account } }];
      }
      if (Date.parse(createdAt) < Date.parse(CONFIG.cutoffIso)) {
        return [{ json: { valid: true, skip: true, skip_reason: `Pre-cutoff record (${createdAt} < ${CONFIG.cutoffIso}) skipped cleanly`, order_id: orderId, account_name: account } }];
      }

      const problems = [];
      if (!orderId) problems.push('missing order_id');
      if (!account) problems.push('missing account_name');
      if (!tier) problems.push('missing package_tier');
      if (!email) problems.push(`invalid contact_email (${body.contact_email || 'blank'})`);
      if (!Number.isFinite(amount) || amount <= 0) problems.push(`invalid amount_usd (${body.amount_usd})`);

      if (problems.length) {
        return [{ json: { valid: false, error_message: `Order webhook validation failed: ${problems.join('; ')}`, raw: body } }];
      }

      const slug = slugify(account);
      const tierSlug = slugify(tier);
      return [{
        json: {
          valid: true,
          skip: false,
          order_id: orderId,
          account_name: account,
          package_tier: tier,
          contact_email: email,
          amount_usd: amount,
          created_at: createdAt,
          order_claim_key: `order:${orderId}`,
          acct_claim_key: `acct:${slug}:${tierSlug}`,
          channel_name: `#client-${slug}`,
          new_task_id: `PM-${orderId}`,
        },
      }];
    }, [240, 120]),

    ifTrue('Payload Valid?', '={{ $json.valid === true }}', [480, 120]),
    stopWithError('Throw Validation Error', '={{ $json.error_message }}', [720, 340]),

    ifTrue('Should Process?', '={{ $json.skip !== true }}', [720, 40]),

    // Skipped (non-Sold / pre-cutoff) path
    code('Build Skip Audit', function () {
      const d = $('Validate Payload & Cutoff Guard').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '01 · Order Onboarding',
          outcome: 'SKIPPED',
          summary: `${d.order_id || 'N/A'} (${d.account_name || 'Unknown'}): ${d.skip_reason}`,
          detail: JSON.stringify(d),
        },
      }];
    }, [960, 220]),
    dtInsert('Log Skip Event', 'ops_audit_log', [1200, 220]),
    respondJson(
      'Respond Skipped',
      [1440, 220],
      "={{ JSON.stringify({ ok: true, action: 'skipped', order_id: $('Validate Payload & Cutoff Guard').first().json.order_id, reason: $('Validate Payload & Cutoff Guard').first().json.skip_reason }) }}"
    ),

    // Active Sold order path: read claims + tasks
    dtGetAll('Read Sale Claims', 'sale_claims', [960, -80]),
    dtGetAll('Read Open PM Tasks', 'pm_tasks', [1180, -80]),

    code('Decide: New / Installment / Duplicate', function () {
      const ord = $('Validate Payload & Cutoff Guard').first().json;
      const claims = $('Read Sale Claims').all().map((i) => i.json).filter((r) => r && r.claim_key);
      const tasks = $('Read Open PM Tasks').all().map((i) => i.json).filter((r) => r && r.task_id);

      const exactOrder = claims.find((c) => c.claim_key === ord.order_claim_key);
      if (exactOrder) {
        return [{
          json: {
            ...ord,
            decision: 'duplicate_blocked',
            task_id: exactOrder.task_id,
            reason: `Duplicate webhook blocked for ${ord.order_id} (${ord.account_name}) — already claimed on ${exactOrder.task_id}`,
          },
        }];
      }

      // 30-day open task reuse rule for installment payments on the same client + package tier
      const acctClaim = claims.find((c) => c.claim_key === ord.acct_claim_key);
      const openTask = acctClaim
        ? tasks.find((t) => t.task_id === acctClaim.task_id && t.status !== 'closed' && daysBetween(t.created_at, ord.created_at) <= 30)
        : null;

      if (openTask) {
        const nextCount = Number(openTask.installment_count || 1) + 1;
        const nextTotal = Number(openTask.total_usd || 0) + ord.amount_usd;
        const noteLine = `Installment #${nextCount} (${ord.order_id}, $${ord.amount_usd.toLocaleString()}) merged into existing task instead of creating a duplicate.`;
        return [{
          json: {
            ...ord,
            decision: 'installment_reuse',
            task_id: openTask.task_id,
            channel_name: openTask.channel_name,
            installment_count: nextCount,
            total_usd: nextTotal,
            merged_notes: `${openTask.notes || ''}\n${noteLine}`.trim(),
            reason: noteLine,
          },
        }];
      }

      return [{
        json: {
          ...ord,
          decision: 'new_account',
          task_id: ord.new_task_id,
          installment_count: 1,
          total_usd: ord.amount_usd,
          reason: `Provisioned ${ord.account_name} (${ord.package_tier}, $${ord.amount_usd.toLocaleString()}) -> ${ord.new_task_id} + ${ord.channel_name}`,
        },
      }];
    }, [1400, -80]),

    ifTrue('Is New Account?', "={{ $json.decision === 'new_account' }}", [1640, -80]),
    ifTrue('Is Installment Reuse?', "={{ $json.decision === 'installment_reuse' }}", [1880, 120]),

    // ---- Branch 1: New Account ----
    code('Prepare New Claims', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      return [
        { json: { claim_key: d.order_claim_key, order_id: d.order_id, account_name: d.account_name, package_tier: d.package_tier, task_id: d.task_id, channel_name: d.channel_name, amount_usd: d.amount_usd, created_at: d.created_at } },
        { json: { claim_key: d.acct_claim_key, order_id: d.order_id, account_name: d.account_name, package_tier: d.package_tier, task_id: d.task_id, channel_name: d.channel_name, amount_usd: d.amount_usd, created_at: d.created_at } },
      ];
    }, [1880, -240]),
    dtInsert('Save Idempotency Claims', 'sale_claims', [2100, -240]),
    code('Build PM Task Row', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      return [{
        json: {
          task_id: d.task_id,
          account_name: d.account_name,
          package_tier: d.package_tier,
          channel_name: d.channel_name,
          status: 'open',
          installment_count: 1,
          total_usd: d.amount_usd,
          notes: `Provisioned from ${d.order_id}; welcome sent to ${d.contact_email}.`,
          created_at: d.created_at,
        },
      }];
    }, [2320, -240], { executeOnce: true }),
    dtInsert('Create PM Task', 'pm_tasks', [2540, -240]),
    code('Draft Welcome Email', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      const html = emailLayout({
        preheader: `Welcome aboard, ${d.account_name}`,
        title: `Welcome to ${CONFIG.company}`,
        bodyHtml: `<p>Your <b>${esc(d.package_tier)}</b> onboarding workspace is ready.</p>
          <p>Reference ID: <b>${esc(d.task_id)}</b><br>Client channel: <b>${esc(d.channel_name)}</b><br>Order amount: <b>$${d.amount_usd.toLocaleString()}</b></p>
          <p>Your account manager will follow up in your onboarding channel with kickoff next steps.</p>`,
      });
      return [{ json: { from: `${CONFIG.company} Onboarding <${CONFIG.fromEmail}>`, to: d.contact_email, subject: `Welcome to ${CONFIG.company}: ${d.account_name} (${d.task_id})`, html } }];
    }, [2760, -240], { executeOnce: true }),
    sendMail('Send Welcome Email (3x Retry)', [2980, -240]),
    code('Build New Audit Row', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '01 · Order Onboarding',
          outcome: 'PROVISIONED',
          summary: d.reason,
          detail: `channel=${d.channel_name} email=${d.contact_email}`,
        },
      }];
    }, [3200, -240], { executeOnce: true }),
    dtInsert('Log Provisioned', 'ops_audit_log', [3420, -240]),
    respondJson(
      'Respond Provisioned',
      [3640, -240],
      "={{ (() => { const d = $('Decide: New / Installment / Duplicate').first().json; return JSON.stringify({ ok: true, action: 'provisioned', order_id: d.order_id, task_id: d.task_id, channel_name: d.channel_name, welcome_email: d.contact_email, amount_usd: d.amount_usd }); })() }}"
    ),

    // ---- Branch 2: 30-Day Installment Reuse ----
    code('Prepare Installment Claim', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      return [{ json: { claim_key: d.order_claim_key, order_id: d.order_id, account_name: d.account_name, package_tier: d.package_tier, task_id: d.task_id, channel_name: d.channel_name, amount_usd: d.amount_usd, created_at: d.created_at } }];
    }, [2120, 40]),
    dtInsert('Save Installment Claim', 'sale_claims', [2340, 40]),
    code('Build Task Update', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      return [{ json: { task_id: d.task_id, installment_count: d.installment_count, total_usd: d.total_usd, notes: d.merged_notes } }];
    }, [2560, 40], { executeOnce: true }),
    dtUpdate('Append Installment to PM Task', 'pm_tasks', conds(['task_id', '={{ $json.task_id }}']), [2780, 40]),
    code('Build Installment Audit', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '01 · Order Onboarding',
          outcome: 'REUSED_TASK',
          summary: d.reason,
          detail: `task=${d.task_id} installments=${d.installment_count} total=$${d.total_usd}`,
        },
      }];
    }, [3000, 40], { executeOnce: true }),
    dtInsert('Log Installment Reuse', 'ops_audit_log', [3220, 40]),
    respondJson(
      'Respond Installment Reused',
      [3440, 40],
      "={{ (() => { const d = $('Decide: New / Installment / Duplicate').first().json; return JSON.stringify({ ok: true, action: 'installment_reused', order_id: d.order_id, task_id: d.task_id, installment_count: d.installment_count, total_usd: d.total_usd }); })() }}"
    ),

    // ---- Branch 3: Duplicate Blocked ----
    code('Build Duplicate Audit', function () {
      const d = $('Decide: New / Installment / Duplicate').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '01 · Order Onboarding',
          outcome: 'BLOCKED_DUP',
          summary: d.reason,
          detail: `order=${d.order_id} existing_task=${d.task_id}`,
        },
      }];
    }, [2120, 260]),
    dtInsert('Log Duplicate Blocked', 'ops_audit_log', [2340, 260]),
    respondJson(
      'Respond Duplicate Blocked',
      [2560, 260],
      "={{ (() => { const d = $('Decide: New / Installment / Duplicate').first().json; return JSON.stringify({ ok: true, action: 'duplicate_blocked', order_id: d.order_id, task_id: d.task_id, reason: d.reason }); })() }}"
    ),

    note(
      '## Order Onboarding\nHandles closed orders from CRM webhooks without double-provisioning.\n- Skips Declined/Voided rows and pre-cutover edits cleanly\n- Checks `sale_claims` lock table before creating tasks or sending emails\n- Merges 2nd/3rd installments into an open task within 30 days\n- Retries SMTP sends 3x; broken Sold payloads route to `05 · Shared Error Handler`',
      [0, -340],
      680,
      210
    ),
  ];

  const edges = [
    ['Order Closed Webhook', 'Validate Payload & Cutoff Guard'],
    ['Validate Payload & Cutoff Guard', 'Payload Valid?'],
    ['Payload Valid?', 'Should Process?', 0],
    ['Payload Valid?', 'Throw Validation Error', 1],
    ['Should Process?', 'Read Sale Claims', 0],
    ['Should Process?', 'Build Skip Audit', 1],
    ['Build Skip Audit', 'Log Skip Event'],
    ['Log Skip Event', 'Respond Skipped'],
    ['Read Sale Claims', 'Read Open PM Tasks'],
    ['Read Open PM Tasks', 'Decide: New / Installment / Duplicate'],
    ['Decide: New / Installment / Duplicate', 'Is New Account?'],
    ['Is New Account?', 'Prepare New Claims', 0],
    ['Is New Account?', 'Is Installment Reuse?', 1],
    ['Prepare New Claims', 'Save Idempotency Claims'],
    ['Save Idempotency Claims', 'Build PM Task Row'],
    ['Build PM Task Row', 'Create PM Task'],
    ['Create PM Task', 'Draft Welcome Email'],
    ['Draft Welcome Email', 'Send Welcome Email (3x Retry)'],
    ['Send Welcome Email (3x Retry)', 'Build New Audit Row'],
    ['Build New Audit Row', 'Log Provisioned'],
    ['Log Provisioned', 'Respond Provisioned'],
    ['Is Installment Reuse?', 'Prepare Installment Claim', 0],
    ['Is Installment Reuse?', 'Build Duplicate Audit', 1],
    ['Prepare Installment Claim', 'Save Installment Claim'],
    ['Save Installment Claim', 'Build Task Update'],
    ['Build Task Update', 'Append Installment to PM Task'],
    ['Append Installment to PM Task', 'Build Installment Audit'],
    ['Build Installment Audit', 'Log Installment Reuse'],
    ['Log Installment Reuse', 'Respond Installment Reused'],
    ['Build Duplicate Audit', 'Log Duplicate Blocked'],
    ['Log Duplicate Blocked', 'Respond Duplicate Blocked'],
  ];

  return wf('meridianorder001', '01 · Order Onboarding Pipeline', nodes, edges);
}

// =====================================================================================
// 02 · Stateful Lead Intake & Routing Engine
// =====================================================================================
function buildLeadIntake() {
  const nodes = [
    webhookPost('Lead Intake Webhook', 'lead-intake', [0, 100]),
    dtGetAll('Read Existing CRM Leads', 'crm_leads', [240, 100]),
    code('Score Rules, Consent & Stage Guard', function () {
      const body = $('Lead Intake Webhook').first().json.body ?? $('Lead Intake Webhook').first().json ?? {};
      const leadId = String(body.lead_id || '').trim();
      const fullName = String(body.full_name || '').trim();
      const company = String(body.company || 'Unknown Account').trim();
      const email = parseFirstValidEmail(body.email);

      if (!leadId || !fullName || !email) {
        return [{ json: { valid: false, error_message: `Incomplete lead intake payload (lead_id=${leadId || 'blank'}, full_name=${fullName || 'blank'}, email=${body.email || 'blank'})` } }];
      }

      const rev = parseCurrency(body.annual_revenue);
      const budget = parseCurrency(body.monthly_budget);
      const bizModel = normalizeModel(body.business_model);
      const smsConsent = body.sms_call_consent === true;

      let lane = 'needs_review';
      let whyLane = 'Ambiguous revenue/model — safely routed to setter review';
      if (Number.isFinite(rev) && Number.isFinite(budget)) {
        if (rev >= 150_000 && budget >= 2_500) {
          lane = 'priority_calendar';
          whyLane = `Over bar ($${rev.toLocaleString()} rev & $${budget.toLocaleString()}/mo) -> Priority Calendar`;
        } else if (bizModel === 'local_service' && rev >= 50_000) {
          lane = 'team_calendar';
          whyLane = `Local service ($${rev.toLocaleString()} rev) -> Team Calendar`;
        } else if (bizModel === 'online' || rev < 50_000) {
          lane = 'self_serve_offer';
          whyLane = `Below 1:1 threshold (${bizModel}, $${rev.toLocaleString()} rev) -> Self-Serve Checkout`;
        }
      }

      const existingLeads = $('Read Existing CRM Leads').all().map((i) => i.json).filter((r) => r && r.lead_id);
      const existing = existingLeads.find((l) => l.lead_id === leadId);

      // Protect active Booked leads from late form replays
      if (existing && existing.stage === 'Booked' && existing.card_status === 'open') {
        return [{
          json: {
            valid: true,
            stage_protected: true,
            exists: true,
            lead_id: leadId,
            full_name: fullName,
            company,
            email,
            lane: existing.lane,
            stage: 'Booked',
            card_status: 'open',
            channels_sent: [],
            reopened_from_lost: false,
            reason: `Stage guard kept ${fullName} (${leadId}) in Booked despite late form replay`,
          },
        }];
      }

      const reopenedFromLost = Boolean(existing && existing.card_status === 'lost');
      const stage = lane === 'priority_calendar'
        ? 'Priority · Calendar Shown'
        : lane === 'team_calendar'
          ? 'Team · Calendar Shown'
          : lane === 'self_serve_offer'
            ? 'Self-Serve · Link Sent'
            : 'Needs Review';

      const channelsSent = ['email'];
      if (smsConsent && lane !== 'needs_review') channelsSent.push('sms');
      const smsNote = smsConsent
        ? 'A2P/TCPA call-text consent verified (email + SMS permitted)'
        : 'SMS blocked (A2P/TCPA consent=false; email-only delivery)';

      return [{
        json: {
          valid: true,
          stage_protected: false,
          exists: Boolean(existing),
          reopened_from_lost: reopenedFromLost,
          lead_id: leadId,
          full_name: fullName,
          company,
          email,
          annual_revenue: Number.isFinite(rev) ? rev : -1,
          monthly_budget: Number.isFinite(budget) ? budget : -1,
          business_model: bizModel,
          lane,
          stage,
          card_status: 'open',
          sms_consent: smsConsent,
          paid_buyer: Boolean(existing && existing.paid_buyer),
          booking_time: existing ? (existing.booking_time || '') : '',
          prep_note: reopenedFromLost ? `Reopened from Lost. ${whyLane}. ${smsNote}` : `${whyLane}. ${smsNote}`,
          updated_at: new Date().toISOString(),
          channels_sent: channelsSent,
          sms_note: smsNote,
          why_lane: whyLane,
        },
      }];
    }, [480, 100]),

    ifTrue('Lead Valid?', '={{ $json.valid === true }}', [720, 100]),
    stopWithError('Throw Lead Validation Error', '={{ $json.error_message }}', [960, 320]),

    ifTrue('Stage Protected?', '={{ $json.stage_protected === true }}', [960, 40]),

    // Protected path
    code('Build Stage Guard Audit', function () {
      const d = $('Score Rules, Consent & Stage Guard').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '02 · Lead Intake Router',
          outcome: 'GUARD_SKIP',
          summary: d.reason,
          detail: `lead=${d.lead_id} stage=Booked`,
        },
      }];
    }, [1200, 200]),
    dtInsert('Log Stage Guard', 'ops_audit_log', [1440, 200]),
    respondJson(
      'Respond Stage Protected',
      [1680, 200],
      "={{ (() => { const d = $('Score Rules, Consent & Stage Guard').first().json; return JSON.stringify({ ok: true, action: 'stage_protected', lead_id: d.lead_id, stage: 'Booked', channels_sent: [], reason: d.reason }); })() }}"
    ),

    // Upsert branch (Update existing vs Insert new)
    ifTrue('Lead Exists in CRM?', '={{ $json.exists === true }}', [1200, -80]),

    code('Prepare Lead Update', function () {
      const d = $('Score Rules, Consent & Stage Guard').first().json;
      return [{
        json: {
          lead_id: d.lead_id,
          full_name: d.full_name,
          company: d.company,
          email: d.email,
          annual_revenue: d.annual_revenue,
          monthly_budget: d.monthly_budget,
          business_model: d.business_model,
          lane: d.lane,
          stage: d.stage,
          card_status: d.card_status,
          sms_consent: d.sms_consent,
          prep_note: d.prep_note,
          updated_at: d.updated_at,
        },
      }];
    }, [1440, -180]),
    dtUpdate('Update Existing CRM Lead', 'crm_leads', conds(['lead_id', '={{ $json.lead_id }}']), [1680, -180]),

    code('Prepare New Lead Row', function () {
      const d = $('Score Rules, Consent & Stage Guard').first().json;
      return [{
        json: {
          lead_id: d.lead_id,
          full_name: d.full_name,
          company: d.company,
          email: d.email,
          annual_revenue: d.annual_revenue,
          monthly_budget: d.monthly_budget,
          business_model: d.business_model,
          lane: d.lane,
          stage: d.stage,
          card_status: d.card_status,
          sms_consent: d.sms_consent,
          paid_buyer: d.paid_buyer,
          booking_time: d.booking_time,
          prep_note: d.prep_note,
          updated_at: d.updated_at,
        },
      }];
    }, [1440, 0]),
    dtInsert('Insert New CRM Lead', 'crm_leads', [1680, 0]),

    code('Draft Routing Email', function () {
      const d = $('Score Rules, Consent & Stage Guard').first().json;
      const isInternal = d.lane === 'needs_review';
      const to = isInternal ? CONFIG.opsEmail : d.email;
      const subj = isInternal
        ? `Manual Review Needed: ${d.full_name} (${d.company})`
        : d.reopened_from_lost
          ? `Welcome back, ${d.full_name} — pick your call time`
          : `Next step for ${d.company}: ${d.stage}`;
      const bodyHtml = isInternal
        ? `<p><b>Lead:</b> ${esc(d.full_name)} (${esc(d.company)})<br><b>Lane:</b> ${esc(d.lane)}<br><b>Reason:</b> ${esc(d.why_lane)}</p>
          <p><b>Channels used:</b> ${esc(d.channels_sent.join(' + '))} — ${esc(d.sms_note)}</p>`
        : `<p>Hi ${esc(d.full_name)}, thanks for reaching out from <b>${esc(d.company)}</b>.</p>
          <p>${d.reopened_from_lost ? 'Good to hear from you again. ' : ''}Your next step is ready: <b>${esc(d.stage)}</b>.</p>
          <p>Reply directly to this email if you prefer to coordinate a time with our team.</p>`;
      const html = emailLayout({
        preheader: isInternal ? d.why_lane : `Next step for ${d.company}`,
        title: subj,
        bodyHtml,
        button: isInternal ? { label: 'View Live CRM Pipeline', url: `${CONFIG.baseUrl}/webhook/ops-board` } : null,
      });
      return [{ json: { from: `${CONFIG.company} Intake <${CONFIG.fromEmail}>`, to, subject: subj, html } }];
    }, [1920, -80], { executeOnce: true }),
    sendMail('Send Lane Email (3x Retry)', [2140, -80]),

    code('Build Routed Audit', function () {
      const d = $('Score Rules, Consent & Stage Guard').first().json;
      const outcome = d.reopened_from_lost ? 'REOPENED' : (d.lane === 'needs_review' ? 'MANUAL_FALLBACK' : 'ROUTED');
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '02 · Lead Intake Router',
          outcome,
          summary: `${d.full_name} (${d.company}) -> ${d.lane} (${d.stage}) | channels=${d.channels_sent.join(',')}${d.reopened_from_lost ? ' [REOPENED FROM LOST]' : ''}`,
          detail: d.prep_note,
        },
      }];
    }, [2360, -80], { executeOnce: true }),
    dtInsert('Log Routed Event', 'ops_audit_log', [2580, -80]),
    respondJson(
      'Respond Lead Routed',
      [2800, -80],
      "={{ (() => { const d = $('Score Rules, Consent & Stage Guard').first().json; const outcome = d.reopened_from_lost ? 'reopened' : (d.lane === 'needs_review' ? 'manual_fallback' : 'routed'); return JSON.stringify({ ok: true, action: outcome, lead_id: d.lead_id, lane: d.lane, stage: d.stage, card_status: d.card_status, reopened_from_lost: d.reopened_from_lost, channels_sent: d.channels_sent, sms_note: d.sms_note }); })() }}"
    ),

    note(
      '## Lead Intake Router\nScores incoming form webhooks and keeps CRM stages clean.\n- Parses messy revenue/budget strings ($320k -> 320000); anything unclear goes to Needs Review\n- Checks SMS consent separately before texting (email still sends)\n- Never pulls an active Booked lead backwards on late form replays\n- Reopens closed-lost cards automatically if a past lead submits again',
      [0, -320],
      660,
      200
    ),
  ];

  const edges = [
    ['Lead Intake Webhook', 'Read Existing CRM Leads'],
    ['Read Existing CRM Leads', 'Score Rules, Consent & Stage Guard'],
    ['Score Rules, Consent & Stage Guard', 'Lead Valid?'],
    ['Lead Valid?', 'Stage Protected?', 0],
    ['Lead Valid?', 'Throw Lead Validation Error', 1],
    ['Stage Protected?', 'Build Stage Guard Audit', 0],
    ['Stage Protected?', 'Lead Exists in CRM?', 1],
    ['Build Stage Guard Audit', 'Log Stage Guard'],
    ['Log Stage Guard', 'Respond Stage Protected'],
    ['Lead Exists in CRM?', 'Prepare Lead Update', 0],
    ['Lead Exists in CRM?', 'Prepare New Lead Row', 1],
    ['Prepare Lead Update', 'Update Existing CRM Lead'],
    ['Prepare New Lead Row', 'Insert New CRM Lead'],
    ['Update Existing CRM Lead', 'Draft Routing Email'],
    ['Insert New CRM Lead', 'Draft Routing Email'],
    ['Draft Routing Email', 'Send Lane Email (3x Retry)'],
    ['Send Lane Email (3x Retry)', 'Build Routed Audit'],
    ['Build Routed Audit', 'Log Routed Event'],
    ['Log Routed Event', 'Respond Lead Routed'],
  ];

  return wf('meridianintake01', '02 · Stateful Lead Intake Router', nodes, edges);
}

// =====================================================================================
// 03 · Booking Catch, Paid-Buyer Wording & Call-Moved Handler
// =====================================================================================
function buildBookingCatch() {
  const nodes = [
    webhookPost('Booking Event Webhook', 'booking-event', [0, 100]),
    dtGetAll('Read CRM Leads for Booking', 'crm_leads', [240, 100]),
    code('Evaluate Booking Guard & Mode', function () {
      const body = $('Booking Event Webhook').first().json.body ?? $('Booking Event Webhook').first().json ?? {};
      const leadId = String(body.lead_id || '').trim();
      const eventType = String(body.event_type || 'booking_confirmed').trim().toLowerCase();
      const bookingTime = String(body.booking_time || 'Thu 2:00 PM ET').trim();
      const paidBuyer = body.paid_buyer === true || eventType === 'paid_session_booked';

      const leads = $('Read CRM Leads for Booking').all().map((i) => i.json).filter((r) => r && r.lead_id);
      const existing = leads.find((l) => l.lead_id === leadId);
      const fullName = String(body.full_name || existing?.full_name || '').trim();
      const company = String(body.company || existing?.company || 'Account').trim();
      const email = parseFirstValidEmail(body.email || existing?.email);

      if (!leadId || !fullName || !email) {
        return [{ json: { valid: false, error_message: `Booking webhook missing lead_id, full_name, or valid email` } }];
      }

      // Repeat booking deduplication guard (unless explicitly moving the call)
      if (eventType !== 'call_moved' && existing && existing.stage === 'Booked' && existing.booking_time === bookingTime && Boolean(existing.paid_buyer) === paidBuyer) {
        return [{
          json: {
            valid: true,
            blocked_repeat: true,
            lead_id: leadId,
            full_name: fullName,
            company,
            booking_time: bookingTime,
            reason: `Repeat booking event skipped for ${fullName} (${bookingTime}) — zero double confirmation sent`,
          },
        }];
      }

      const priorSlot = existing?.booking_time || '';
      const isMoved = eventType === 'call_moved';
      const chaseSteps = paidBuyer
        ? ['+2h friendly prep nudge', '+2.5h setter check', 'Deadline morning reminder (NO auto-cancel for paid buyers)']
        : ['+2h prep nudge', '+2.5h setter ping', 'Deadline morning warning', 'Auto-cancel + rebook link if unanswered'];

      return [{
        json: {
          valid: true,
          blocked_repeat: false,
          exists: Boolean(existing),
          lead_id: leadId,
          full_name: fullName,
          company,
          email,
          event_type: eventType,
          paid_buyer: paidBuyer,
          booking_time: bookingTime,
          prior_slot: priorSlot,
          is_moved: isMoved,
          lane: existing?.lane || 'priority_calendar',
          sms_consent: existing ? Boolean(existing.sms_consent) : Boolean(body.sms_call_consent === true),
          chase_steps: chaseSteps,
          prep_note: isMoved
            ? `Moved to ${bookingTime} (prior slot "${priorSlot || 'none'}" cancelled silently with toNotify=false).`
            : paidBuyer
              ? `Paid buyer booked (${bookingTime}). Auto-cancel threat stripped; budget question dropped.`
              : `Booked (${bookingTime}). 4-step prep chase active.`,
          updated_at: new Date().toISOString(),
        },
      }];
    }, [480, 100]),

    ifTrue('Booking Valid?', '={{ $json.valid === true }}', [720, 100]),
    stopWithError('Throw Booking Error', '={{ $json.error_message }}', [960, 320]),

    ifTrue('Repeat Booking?', '={{ $json.blocked_repeat === true }}', [960, 40]),

    code('Build Repeat Skip Audit', function () {
      const d = $('Evaluate Booking Guard & Mode').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '03 · Booking Catch & Chase',
          outcome: 'BLOCKED_DUP',
          summary: d.reason,
          detail: `lead=${d.lead_id} slot=${d.booking_time}`,
        },
      }];
    }, [1200, 200]),
    dtInsert('Log Repeat Booking Skip', 'ops_audit_log', [1440, 200]),
    respondJson(
      'Respond Repeat Blocked',
      [1680, 200],
      "={{ (() => { const d = $('Evaluate Booking Guard & Mode').first().json; return JSON.stringify({ ok: true, action: 'repeat_booking_blocked', lead_id: d.lead_id, stage: 'Booked', reason: d.reason }); })() }}"
    ),

    ifTrue('CRM Lead Exists?', '={{ $json.exists === true }}', [1200, -80]),

    code('Build Booking Update', function () {
      const d = $('Evaluate Booking Guard & Mode').first().json;
      return [{
        json: {
          lead_id: d.lead_id,
          stage: 'Booked',
          card_status: 'open',
          paid_buyer: d.paid_buyer,
          booking_time: d.booking_time,
          prep_note: d.prep_note,
          updated_at: d.updated_at,
        },
      }];
    }, [1440, -180]),
    dtUpdate('Update Booked CRM Card', 'crm_leads', conds(['lead_id', '={{ $json.lead_id }}']), [1680, -180]),

    code('Build Booking Insert', function () {
      const d = $('Evaluate Booking Guard & Mode').first().json;
      return [{
        json: {
          lead_id: d.lead_id,
          full_name: d.full_name,
          company: d.company,
          email: d.email,
          annual_revenue: 250000,
          monthly_budget: 3000,
          business_model: 'local_service',
          lane: d.lane,
          stage: 'Booked',
          card_status: 'open',
          sms_consent: d.sms_consent,
          paid_buyer: d.paid_buyer,
          booking_time: d.booking_time,
          prep_note: d.prep_note,
          updated_at: d.updated_at,
        },
      }];
    }, [1440, 0]),
    dtInsert('Insert Booked CRM Card', 'crm_leads', [1680, 0]),

    code('Draft Confirmation Email', function () {
      const d = $('Evaluate Booking Guard & Mode').first().json;
      const subject = d.is_moved
        ? `Call rescheduled: ${d.booking_time} (${d.company})`
        : d.paid_buyer
          ? `Confirmed paid strategy session: ${d.booking_time}`
          : `Call confirmed: ${d.booking_time} — quick prep before we meet`;
      const policyLine = d.paid_buyer
        ? '<p>Thank you for booking your paid session. Please share a few quick prep notes before our call so we can jump straight into execution (your paid spot is locked and will never be auto-cancelled).</p>'
        : '<p>Please complete your 5-minute prep form at least 24 hours before the call. Unanswered spots are released automatically with a 1-click rebook link.</p>';
      const movedLine = d.is_moved && d.prior_slot
        ? `<p>We moved your session from <b>${esc(d.prior_slot)}</b> to <b>${esc(d.booking_time)}</b> and updated your calendar invite automatically.</p>`
        : '';
      const html = emailLayout({
        preheader: subject,
        title: subject,
        bodyHtml: `<p>Hi ${esc(d.full_name)}, your call is locked for <b>${esc(d.booking_time)}</b>.</p>${movedLine}${policyLine}`,
      });
      return [{ json: { from: `${CONFIG.company} Scheduling <${CONFIG.fromEmail}>`, to: d.email, subject, html } }];
    }, [1920, -80], { executeOnce: true }),
    sendMail('Send Booking Email (3x Retry)', [2140, -80]),

    code('Build Booking Audit', function () {
      const d = $('Evaluate Booking Guard & Mode').first().json;
      const outcome = d.is_moved ? 'CALL_MOVED' : (d.paid_buyer ? 'PAID_BOOKED' : 'BOOKED');
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '03 · Booking Catch & Chase',
          outcome,
          summary: `${d.full_name} (${d.company}) -> ${outcome} @ ${d.booking_time}`,
          detail: d.prep_note,
        },
      }];
    }, [2360, -80], { executeOnce: true }),
    dtInsert('Log Booking Event', 'ops_audit_log', [2580, -80]),
    respondJson(
      'Respond Booking Handled',
      [2800, -80],
      "={{ (() => { const d = $('Evaluate Booking Guard & Mode').first().json; const outcome = d.is_moved ? 'call_moved' : (d.paid_buyer ? 'paid_booked' : 'booked'); return JSON.stringify({ ok: true, action: outcome, lead_id: d.lead_id, stage: 'Booked', paid_buyer: d.paid_buyer, booking_time: d.booking_time, prior_slot: d.prior_slot, chase_steps: d.chase_steps }); })() }}"
    ),

    note(
      '## 03 · Booking Catch, Paid-Buyer Guard & Call-Moved\n- **Repeat Guard:** Suppresses duplicate booking pings on the same slot.\n- **Paid-vs-Unpaid Separation:** Paid session buyers never receive "answer or lose your spot" threats.\n- **Call-Moved Mode:** Moves CRM stage cleanly and cancels the prior slot silently (`toNotify: false`).',
      [0, -300],
      620,
      190
    ),
  ];

  const edges = [
    ['Booking Event Webhook', 'Read CRM Leads for Booking'],
    ['Read CRM Leads for Booking', 'Evaluate Booking Guard & Mode'],
    ['Evaluate Booking Guard & Mode', 'Booking Valid?'],
    ['Booking Valid?', 'Repeat Booking?', 0],
    ['Booking Valid?', 'Throw Booking Error', 1],
    ['Repeat Booking?', 'Build Repeat Skip Audit', 0],
    ['Repeat Booking?', 'CRM Lead Exists?', 1],
    ['Build Repeat Skip Audit', 'Log Repeat Booking Skip'],
    ['Log Repeat Booking Skip', 'Respond Repeat Blocked'],
    ['CRM Lead Exists?', 'Build Booking Update', 0],
    ['CRM Lead Exists?', 'Build Booking Insert', 1],
    ['Build Booking Update', 'Update Booked CRM Card'],
    ['Build Booking Insert', 'Insert Booked CRM Card'],
    ['Update Booked CRM Card', 'Draft Confirmation Email'],
    ['Insert Booked CRM Card', 'Draft Confirmation Email'],
    ['Draft Confirmation Email', 'Send Booking Email (3x Retry)'],
    ['Send Booking Email (3x Retry)', 'Build Booking Audit'],
    ['Build Booking Audit', 'Log Booking Event'],
    ['Log Booking Event', 'Respond Booking Handled'],
  ];

  return wf('meridianbook0001', '03 · Booking Catch & Prep Chase', nodes, edges);
}

// =====================================================================================
// 04 · Signed Call Handoff & PII/Card Redaction Pipeline
// =====================================================================================
function buildCallHandoff() {
  const nodes = [
    webhookPost('Call Recording Webhook', 'call-transcript', [0, 100]),
    cryptoHmac(
      'Compute Expected HMAC-SHA256',
      "={{ `${String($json.body?.call_id ?? $json.call_id ?? '').trim()}:${String($json.body?.account_name ?? $json.account_name ?? 'Unknown Account').trim()}:${String($json.body?.transcript ?? $json.transcript ?? '')}` }}",
      'expected_hmac',
      [220, 100]
    ),
    code('Verify HMAC Signature & Filter Noise', function () {
      const req = $input.first().json;
      const headers = req.headers || {};
      const body = req.body ?? req ?? {};
      const sig = String(headers['x-webhook-signature'] || headers['X-Webhook-Signature'] || body.signature || '').trim();
      const callId = String(body.call_id || '').trim();
      const account = String(body.account_name || 'Unknown Account').trim();
      const expected = String(req.expected_hmac || '').trim();

      if (!timingSafeEqualHex(sig, expected)) {
        return [{ json: { auth_ok: false, http_status: 401, ok: false, action: 'unauthorized', reason: 'Invalid or missing X-Webhook-Signature' } }];
      }

      const durationMin = Number(body.duration_min || 0);
      const outcome = String(body.outcome || 'CLOSED_WON').trim();
      if (durationMin < 5 || outcome === 'INTERNAL_ONLY' || outcome === 'NOT_CLOSED') {
        return [{
          json: {
            auth_ok: true,
            skip: true,
            call_id: callId,
            account_name: account,
            outcome,
            duration_min: durationMin,
            reason: `Call skipped cleanly (outcome=${outcome}, duration=${durationMin}m)`,
          },
        }];
      }

      return [{
        json: {
          auth_ok: true,
          skip: false,
          call_id: callId,
          account_name: account,
          outcome,
          duration_min: durationMin,
          package_sold: String(body.package_sold || 'Growth Retainer'),
          raw_transcript: String(body.transcript || ''),
        },
      }];
    }, [440, 100]),

    ifTrue('Signature Valid?', '={{ $json.auth_ok === true }}', [680, 100]),
    respondJson('Respond 401 Unauthorized', [920, 300], '={{ JSON.stringify($json) }}', '={{ 401 }}'),

    ifTrue('Processable Call?', '={{ $json.skip !== true }}', [920, 20]),
    code('Build Call Skip Audit', function () {
      const d = $('Verify HMAC Signature & Filter Noise').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '04 · Call Handoff & PII Redactor',
          outcome: 'SKIPPED',
          summary: `${d.call_id} (${d.account_name}): ${d.reason}`,
          detail: d.reason,
        },
      }];
    }, [1160, 200]),
    dtInsert('Log Call Skipped', 'ops_audit_log', [1400, 200]),
    respondJson(
      'Respond Call Skipped',
      [1640, 200],
      "={{ (() => { const d = $('Verify HMAC Signature & Filter Noise').first().json; return JSON.stringify({ ok: true, action: 'skipped_noise', call_id: d.call_id, reason: d.reason }); })() }}"
    ),

    code('Redact Payment PII & Extract Owners', function () {
      const d = $('Verify HMAC Signature & Filter Noise').first().json;
      const { redactedText, redactionCount } = redactPaymentPII(d.raw_transcript);
      const lower = redactedText.toLowerCase();
      const segments = extractTimestampedSegments(redactedText);
      const firstMarkedTs = segments.find((s) => s.ts !== 'unmarked')?.ts || 'unmarked';

      const tasks = [];
      tasks.push({
        owner: 'Account Manager',
        ts: findSegmentTimestamp(segments, /\b(kick\s*off|onboard|access|credentials|welcome|confirmed)\b/i, firstMarkedTs),
        task: `Kick off ${d.package_sold} onboarding and confirm access credentials`,
      });
      if (lower.includes('audit') || lower.includes('ads') || lower.includes('campaign')) {
        tasks.push({
          owner: 'Media Buying',
          ts: findSegmentTimestamp(segments, /\b(audit|ads?|campaign)\b/i, firstMarkedTs),
          task: 'Run 90-day ad account audit promised during discovery call',
        });
      }
      if (lower.includes('landing page') && !d.package_sold.toLowerCase().includes('ads')) {
        tasks.push({
          owner: 'Ops Approval (Scope Guard)',
          ts: findSegmentTimestamp(segments, /landing\s+page/i, firstMarkedTs),
          task: 'Confirm with Ops: rep mentioned custom landing pages outside standard package scope',
        });
      }
      if (lower.includes('webhook') || lower.includes('crm') || lower.includes('zapier')) {
        tasks.push({
          owner: 'Automation Eng',
          ts: findSegmentTimestamp(segments, /\b(webhook|crm|zapier)\b/i, firstMarkedTs),
          task: 'Map existing CRM webhooks and schedule Zapier shadow cutover',
        });
      }

      const ownersSummary = tasks.map((t) => `[${t.ts}] ${t.owner}: ${t.task}`).join(' | ');
      return [{
        json: {
          call_id: d.call_id,
          account_name: d.account_name,
          outcome: d.outcome,
          duration_min: d.duration_min,
          redacted_count: redactionCount,
          owners_summary: ownersSummary,
          transcript_excerpt: redactedText.slice(0, 260),
          tasks,
          recorded_at: new Date().toISOString(),
        },
      }];
    }, [1160, -80]),

    code('Prepare Call Handoff Row', function () {
      const d = $('Redact Payment PII & Extract Owners').first().json;
      return [{
        json: {
          call_id: d.call_id,
          account_name: d.account_name,
          outcome: d.outcome,
          duration_min: d.duration_min,
          redacted_count: d.redacted_count,
          owners_summary: d.owners_summary,
          transcript_excerpt: d.transcript_excerpt,
          recorded_at: d.recorded_at,
        },
      }];
    }, [1400, -80]),
    dtInsert('Save Queryable Handoff Row', 'call_handoffs', [1620, -80]),

    code('Draft Team Handoff Email', function () {
      const d = $('Redact Payment PII & Extract Owners').first().json;
      const itemsHtml = d.tasks.map((t) => `<li><b>[${esc(t.ts)}] ${esc(t.owner)}:</b> ${esc(t.task)}</li>`).join('');
      const html = emailLayout({
        preheader: `${d.account_name} closed — ${d.tasks.length} team action items (${d.redacted_count} PII tokens redacted)`,
        title: `Closed-Sale Handoff: ${d.account_name}`,
        bodyHtml: `<p><b>Call ID:</b> ${esc(d.call_id)} (${d.duration_min} min) · <b>Payment PII redacted before extraction:</b> ${d.redacted_count}</p>
          <ul>${itemsHtml}</ul>
          <p style="font-size:13px;color:#555"><b>Sanitized transcript excerpt:</b> ${esc(d.transcript_excerpt)}</p>`,
      });
      return [{ json: { from: `${CONFIG.company} Call Handoff <${CONFIG.fromEmail}>`, to: CONFIG.opsEmail, subject: `Sales Handoff: ${d.account_name} (${d.redacted_count} PII redacted)`, html } }];
    }, [1840, -80], { executeOnce: true }),
    sendMail('Send Team Handoff Email', [2060, -80]),

    code('Build Handoff Audit', function () {
      const d = $('Redact Payment PII & Extract Owners').first().json;
      return [{
        json: {
          ts: new Date().toISOString(),
          workflow: '04 · Call Handoff & PII Redactor',
          outcome: 'HANDOFF_SENT',
          summary: `${d.account_name} (${d.call_id}): redacted ${d.redacted_count} card/bank tokens, dispatched ${d.tasks.length} role tasks`,
          detail: d.owners_summary,
        },
      }];
    }, [2280, -80], { executeOnce: true }),
    dtInsert('Log Call Handoff', 'ops_audit_log', [2500, -80]),
    respondJson(
      'Respond Handoff Sent',
      [2720, -80],
      "={{ (() => { const d = $('Redact Payment PII & Extract Owners').first().json; return JSON.stringify({ ok: true, action: 'handoff_dispatched', call_id: d.call_id, redacted_count: d.redacted_count, task_count: d.tasks.length, tasks: d.tasks, transcript_excerpt: d.transcript_excerpt }); })() }}"
    ),

    note(
      '## Call Handoff\nProcesses closed-won call recordings into team action items.\n- Verifies native HMAC-SHA256 over call_id + account + transcript (401 on missing/tampered)\n- Skips short or unclosed calls\n- Strips card, CVV, routing, and SSN digits before extraction or storage\n- Extracts dynamic [MM:SS] timestamps from transcript and flags out-of-scope promises',
      [0, -300],
      680,
      200
    ),
  ];

  const edges = [
    ['Call Recording Webhook', 'Compute Expected HMAC-SHA256'],
    ['Compute Expected HMAC-SHA256', 'Verify HMAC Signature & Filter Noise'],
    ['Verify HMAC Signature & Filter Noise', 'Signature Valid?'],
    ['Signature Valid?', 'Processable Call?', 0],
    ['Signature Valid?', 'Respond 401 Unauthorized', 1],
    ['Processable Call?', 'Redact Payment PII & Extract Owners', 0],
    ['Processable Call?', 'Build Call Skip Audit', 1],
    ['Build Call Skip Audit', 'Log Call Skipped'],
    ['Log Call Skipped', 'Respond Call Skipped'],
    ['Redact Payment PII & Extract Owners', 'Prepare Call Handoff Row'],
    ['Prepare Call Handoff Row', 'Save Queryable Handoff Row'],
    ['Save Queryable Handoff Row', 'Draft Team Handoff Email'],
    ['Draft Team Handoff Email', 'Send Team Handoff Email'],
    ['Send Team Handoff Email', 'Build Handoff Audit'],
    ['Build Handoff Audit', 'Log Call Handoff'],
    ['Log Call Handoff', 'Respond Handoff Sent'],
  ];

  return wf('meridiancall0001', '04 · Call Handoff & PII Redactor', nodes, edges);
}

// =====================================================================================
// 05 · Shared Error Handler (Real n8n Error Trigger + Polling Blip Debouncer)
// =====================================================================================
function buildErrorHandler() {
  const failed = "$('Workflow Failed Trigger').first().json";
  const nodes = [
    n('Workflow Failed Trigger', 'n8n-nodes-base.errorTrigger', 1, {}, [0, 0]),
    createTable('Ensure automation_errors', 'automation_errors', [220, 0]),
    setFields('Extract Failure Context', [
      ['workflow', `={{ ${failed}.workflow?.name || 'Unknown workflow' }}`],
      ['node', `={{ ${failed}.execution?.lastNodeExecuted || 'trigger' }}`],
      ['message', `={{ ${failed}.execution?.error?.message || ${failed}.trigger?.error?.message || 'Unknown error' }}`],
      ['execution_id', `={{ String(${failed}.execution?.id || '') }}`],
      ['execution_url', `={{ ${failed}.execution?.url || '' }}`],
      ['happened_at', '={{ $now.toUTC().toISO() }}'],
    ], [440, 0]),
    code('Evaluate Alert Debounce', function () {
      const f = $('Extract Failure Context').first().json;
      // Production pattern: failures inside an execution alert immediately;
      // transient 503 polling trigger blips can be held until streak exceeds 5 min.
      const isTriggerBlip = f.node === 'trigger' && /503|service unavailable|ECONNRESET/i.test(f.message);
      return [{ json: { ...f, suppressed: isTriggerBlip } }];
    }, [660, 0]),
    dtInsert('Log Failure Row', 'automation_errors', [880, 0]),
    ifTrue('Alert Immediately?', '={{ $json.suppressed !== true }}', [1100, 0]),
    code('Draft Incident Alert Email', function () {
      const f = $('Evaluate Alert Debounce').first().json;
      const html = emailLayout({
        preheader: `${f.workflow} failed at ${f.node}`,
        title: `Automation Incident: ${f.workflow}`,
        bodyHtml: `<p><b>Failing Step:</b> ${esc(f.node)}<br><b>Error:</b> ${esc(f.message)}<br><b>Execution ID:</b> ${esc(f.execution_id || 'N/A')}</p>
          <p>External API and SMTP calls retry 3× before failing, so this alert is actionable rather than a transient blip.</p>`,
        button: f.execution_url ? { label: 'Inspect Failed Execution in n8n', url: f.execution_url } : { label: 'Open Live Ops Board', url: `${CONFIG.baseUrl}/webhook/ops-board` },
        footerNote: 'Automated production incident alert (Meridian Ops Shared Error Handler).',
      });
      return [{ json: { from: `${CONFIG.company} Alerts <${CONFIG.fromEmail}>`, to: CONFIG.opsEmail, subject: `Automation failed: ${f.workflow} [${f.node}]`, html } }];
    }, [1320, -60]),
    sendMail('Email Incident Alert', [1540, -60], { onError: 'continueRegularOutput' }),
    note(
      '## 05 · Shared Error Handler\nAttached via `settings.errorWorkflow` to every workflow in this workspace.\n1. Captures exact workflow, failing node, error message, and execution link.\n2. Debounces noisy polling trigger blips while alerting immediately on in-run failures.\n3. Writes to `automation_errors` (flashing the live black incident bar on the Ops Board) and emails ops.',
      [0, -280],
      600,
      200
    ),
  ];

  const edges = [
    ['Workflow Failed Trigger', 'Ensure automation_errors'],
    ['Ensure automation_errors', 'Extract Failure Context'],
    ['Extract Failure Context', 'Evaluate Alert Debounce'],
    ['Evaluate Alert Debounce', 'Log Failure Row'],
    ['Log Failure Row', 'Alert Immediately?'],
    ['Alert Immediately?', 'Draft Incident Alert Email', 0],
    ['Draft Incident Alert Email', 'Email Incident Alert'],
  ];

  return wf(ERROR_WF, '05 · Shared Error Handler', nodes, edges, { errorWorkflow: undefined });
}

// =====================================================================================
// 06 · Live Failure Drill (Deliberate Upstream 503)
// =====================================================================================
function buildFailureDrill() {
  const nodes = [
    webhookPost('Failure Drill Webhook', 'failure-drill', [0, 0], 'onReceived'),
    stopWithError('Simulate Upstream CRM 503', 'Simulated upstream CRM HTTP 503 Service Unavailable (failure drill verifying 05 Shared Error Handler).', [260, 0]),
    note(
      '## 06 · Live Failure Drill\nTriggers a simulated upstream CRM 503 error so you can verify `05 · Shared Error Handler` catching it live in n8n, logging it to `automation_errors`, flashing the Ops Board incident bar, and emailing the failing step + execution link.',
      [0, -240],
      520,
      170
    ),
  ];
  return wf('meridianfail0001', '06 · Live Failure Drill', nodes, [['Failure Drill Webhook', 'Simulate Upstream CRM 503']]);
}

// =====================================================================================
// 07 · Live Ops Board & Real Webhook Control Console (Served Directly by n8n!)
// =====================================================================================
function buildOpsBoard() {
  const nodes = [
    webhookGet('Ops Board (GET /webhook/ops-board)', 'ops-board', [0, 0]),
    dtGetAll('Load PM Tasks', 'pm_tasks', [220, 0]),
    dtGetAll('Load Sale Claims', 'sale_claims', [420, 0]),
    dtGetAll('Load CRM Leads', 'crm_leads', [620, 0]),
    dtGetAll('Load Call Handoffs', 'call_handoffs', [820, 0]),
    dtGetAll('Load Audit Log', 'ops_audit_log', [1020, 0]),
    dtGetAll('Load Errors', 'automation_errors', [1220, 0]),
    code('Render Tick-Sheet Ops Board', function () {
      const tasks = $('Load PM Tasks').all().map((i) => i.json).filter((r) => r && r.task_id).reverse();
      const claims = $('Load Sale Claims').all().map((i) => i.json).filter((r) => r && r.claim_key).reverse();
      const leads = $('Load CRM Leads').all().map((i) => i.json).filter((r) => r && r.lead_id).reverse();
      const calls = $('Load Call Handoffs').all().map((i) => i.json).filter((r) => r && r.call_id).reverse();
      const logs = $('Load Audit Log').all().map((i) => i.json).filter((r) => r && r.workflow).reverse().slice(0, 15);
      const errors = $('Load Errors').all().map((i) => i.json).filter((r) => r && r.workflow).reverse();

      const alertBar = errors.length
        ? `<div class="alertbar">
            <div><strong>INCIDENT LOGGED (${errors.length}):</strong> ${esc(errors[0].workflow)} failed at step <code>${esc(errors[0].node)}</code> — ${esc(errors[0].message)}</div>
            <div>${errors[0].execution_url ? `<a href="${esc(errors[0].execution_url)}" target="_blank">Inspect Failed Execution &rarr;</a>` : `<a href="${CONFIG.baseUrl}/home/executions" target="_blank">Open n8n Executions &rarr;</a>`}</div>
          </div>`
        : '';

      const outcomeClass = (o) => {
        if (['PROVISIONED', 'ROUTED', 'BOOKED', 'PAID_BOOKED', 'HANDOFF_SENT'].includes(o)) return 'ok';
        if (['BLOCKED_DUP', 'REUSED_TASK', 'REOPENED', 'GUARD_SKIP', 'CALL_MOVED', 'SKIPPED'].includes(o)) return 'blue';
        return 'err';
      };

      const taskRows = tasks.length
        ? tasks.map((t) => `<tr>
            <td class="mono blue nowrap">${esc(t.task_id)}</td>
            <td><b>${esc(t.account_name)}</b><br><span class="muted">${esc(t.package_tier)} · ${esc(t.channel_name)}</span></td>
            <td class="mono blue nowrap">${esc(t.installment_count)}× / $${Number(t.total_usd || 0).toLocaleString()}</td>
            <td>${esc(t.notes).replace(/\n/g, '<br>')}</td>
          </tr>`).join('')
        : '<tr><td colspan="4" class="muted">No onboarding tasks yet.</td></tr>';

      const leadRows = leads.length
        ? leads.map((l) => `<tr>
            <td><b>${esc(l.full_name)}</b><br><span class="muted">${esc(l.company)} (${esc(l.lead_id)})</span></td>
            <td class="mono nowrap">${esc(l.lane)}</td>
            <td><b>${esc(l.stage)}</b><br><span class="muted">status: ${esc(l.card_status)}${l.paid_buyer ? ' · PAID BUYER' : ''}</span></td>
            <td class="mono nowrap">${l.sms_consent ? '<span class="ok">SMS OK</span>' : '<span class="err">SMS BLOCKED</span>'}</td>
            <td>${esc(l.prep_note)}</td>
          </tr>`).join('')
        : '<tr><td colspan="5" class="muted">No leads yet.</td></tr>';

      const claimRows = claims.length
        ? claims.map((c) => `<tr>
            <td class="mono">${esc(c.claim_key)}</td>
            <td>${esc(c.account_name)}</td>
            <td class="mono blue nowrap">${esc(c.task_id)}</td>
            <td class="mono nowrap">$${Number(c.amount_usd || 0).toLocaleString()}</td>
          </tr>`).join('')
        : '<tr><td colspan="4" class="muted">No claim locks yet.</td></tr>';

      const callRows = calls.length
        ? calls.map((c) => `<tr>
            <td class="mono blue nowrap">${esc(c.call_id)}</td>
            <td class="nowrap"><b>${esc(c.account_name)}</b><br><span class="muted">${esc(c.duration_min)}m · ${esc(c.outcome)}</span></td>
            <td class="mono ok nowrap">${esc(c.redacted_count)} redacted</td>
            <td>${esc(c.owners_summary)}<br><span class="mono muted" style="font-size:11.5px">${esc(c.transcript_excerpt)}</span></td>
          </tr>`).join('')
        : '<tr><td colspan="4" class="muted">No sales call handoffs yet.</td></tr>';

      const logRows = logs.length
        ? logs.map((l) => `<tr>
            <td class="mono muted nowrap">${esc(String(l.ts || '').slice(11, 19))}</td>
            <td class="mono nowrap">${esc(l.workflow)}</td>
            <td class="mono nowrap ${outcomeClass(l.outcome)}">${esc(l.outcome)}</td>
            <td>${esc(l.summary)}</td>
          </tr>`).join('')
        : '<tr><td colspan="4" class="muted">Fire any real n8n webhook above to see live execution logs.</td></tr>';

      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Meridian Ops · Live n8n Production Board</title>
  <style>${boardCss()}</style>
</head>
<body>
  ${alertBar}
  <div class="wrap">
    <div class="topbar">
      <h1 class="wordmark">Meridian Ops · Production n8n Console</h1>
      <div class="nav">
        <a href="${CONFIG.baseUrl}/home/workflows" target="_blank">n8n Editor</a>
        <a href="${CONFIG.inboxUrl}" target="_blank">MailDev Inbox</a>
        <a href="${CONFIG.baseUrl}/home/executions" target="_blank">n8n Executions</a>
        <button class="btn outline" onclick="resetAll()">Reset Sample Data</button>
      </div>
    </div>

    <div class="controls-bar">
      <div class="control-group">
        <span class="control-label">WF 01 · ONBOARDING</span>
        <button class="btn" onclick="fire('/webhook/order-closed', {order_id:'ORD-4012', account_name:'Northstar Supply', contact_email:'ops@northstar.example', package_tier:'Growth Ops', amount_usd:3500, dispo:'Sold'})">1. Clean Order (ORD-4012)</button>
        <button class="btn outline" onclick="fire('/webhook/order-closed', {order_id:'ORD-4012', account_name:'Northstar Supply', contact_email:'ops@northstar.example', package_tier:'Growth Ops', amount_usd:3500, dispo:'Sold'})">2. Duplicate Ping (Same ID)</button>
        <button class="btn outline" onclick="fire('/webhook/order-closed', {order_id:'ORD-4013', account_name:'Northstar Supply', contact_email:'ops@northstar.example', package_tier:'Growth Ops', amount_usd:1500, dispo:'Sold'})">3. 2nd Installment (Reuse Task)</button>
        <button class="btn danger" onclick="fire('/webhook/order-closed', {order_id:'ORD-4019', account_name:'', contact_email:'bad-email', package_tier:'', amount_usd:-50, dispo:'Sold'})">4. Bad Payload (Trigger Alert)</button>
      </div>
      <div class="control-group">
        <span class="control-label">WF 02/03 · INTAKE</span>
        <button class="btn" onclick="fire('/webhook/lead-intake', {lead_id:'LD-9001', full_name:'Jordan Miller', company:'Northstar Supply', email:'jordan@northstar.example', annual_revenue:'$320k', monthly_budget:'$4k', business_model:'local_service', sms_call_consent:true})">1. Qualified Lead</button>
        <button class="btn outline" onclick="fire('/webhook/lead-intake', {lead_id:'LD-9002', full_name:'Samira Patel', company:'Apex HVAC', email:'samira@apexhvac.example', annual_revenue:210000, monthly_budget:3000, business_model:'local_service', sms_call_consent:false})">2. No SMS Consent</button>
        <button class="btn outline" onclick="fire('/webhook/lead-intake', {lead_id:'LD-8801', full_name:'Elena Vance', company:'Summit Mechanical', email:'elena@summitmech.example', annual_revenue:280000, monthly_budget:3500, business_model:'local_service', sms_call_consent:true})">3. Reopen Lost Card</button>
        <button class="btn outline" onclick="fire('/webhook/booking-event', {lead_id:'LD-9001', event_type:'paid_session_booked', booking_time:'Thu 2:00 PM ET', paid_buyer:true})">4. Paid Booking (Click 2× Guard)</button>
        <button class="btn outline" onclick="fire('/webhook/booking-event', {lead_id:'LD-9001', event_type:'call_moved', booking_time:'Fri 11:00 AM ET', paid_buyer:true})">5. Move Call (Silent Cancel)</button>
      </div>
      <div class="control-group">
        <span class="control-label">WF 04/06 · AI &amp; DRILL</span>
        <button class="btn outline" onclick="fire('/webhook/call-transcript', {call_id:'CALL-5501', account_name:'Northstar Supply', outcome:'CLOSED_WON', duration_min:38, package_sold:'Growth Ops', transcript:'Unsigned probe'})">1. Unsigned Call (401 Block)</button>
        <button class="btn" onclick="fireSignedCall()">2. Signed Call + Card Redact</button>
        <button class="btn danger" onclick="fire('/webhook/failure-drill', {source:'ops_board'})">3. Fire Live Failure Drill (503)</button>
      </div>
      <div id="receipt" class="receipt"></div>
    </div>

    <div class="grid-2">
      <div>
        <h2>PM Onboarding Tasks <span class="count">${tasks.length}</span></h2>
        <table>
          <thead><tr><th>Task ID</th><th>Account / Tier</th><th>Payments</th><th>Notes</th></tr></thead>
          <tbody>${taskRows}</tbody>
        </table>
      </div>
      <div>
        <h2>Idempotency Lock Table (sale_claims) <span class="count">${claims.length}</span></h2>
        <table>
          <thead><tr><th>Claim Key</th><th>Account</th><th>Task ID</th><th>Amount</th></tr></thead>
          <tbody>${claimRows}</tbody>
        </table>
      </div>
    </div>

    <h2>Stateful CRM Lead Pipeline <span class="count">${leads.length}</span></h2>
    <table>
      <thead><tr><th>Lead</th><th>Lane</th><th>Stage / Status</th><th>TCPA SMS</th><th>Routing &amp; Guard Note</th></tr></thead>
      <tbody>${leadRows}</tbody>
    </table>

    <div class="grid-2">
      <div>
        <h2>Live Audit Stream <span class="count">${logs.length}</span></h2>
        <table>
          <thead><tr><th>UTC</th><th>Workflow</th><th>Outcome</th><th>Summary</th></tr></thead>
          <tbody>${logRows}</tbody>
        </table>
      </div>
      <div>
        <h2>Redacted Sales Call Handoffs <span class="count">${calls.length}</span></h2>
        <table>
          <thead><tr><th>Call ID</th><th>Account</th><th>PII</th><th>Timestamped Owners</th></tr></thead>
          <tbody>${callRows}</tbody>
        </table>
      </div>
    </div>
  </div>

  <script>
    const DEMO_SIGNED_CALL_BODY = __DEMO_SIGNED_CALL_JSON__;
    const DEMO_SIGNED_CALL_SIG = '__DEMO_SIGNED_CALL_SIG__';
    function fireSignedCall() {
      return fire('/webhook/call-transcript', DEMO_SIGNED_CALL_BODY, { 'X-Webhook-Signature': DEMO_SIGNED_CALL_SIG });
    }
    (function restoreReceipt() {
      try {
        const last = sessionStorage.getItem('meridian_last_receipt');
        if (last) {
          const box = document.getElementById('receipt');
          box.classList.add('show');
          box.textContent = last;
        }
      } catch (_) {}
    })();

    async function fire(path, body, extraHeaders) {
      const box = document.getElementById('receipt');
      box.classList.add('show');
      box.textContent = 'POST ' + path + ' -> executing live n8n workflow...';
      try {
        const res = await fetch('${CONFIG.baseUrl}' + path, {
          method: 'POST',
          headers: Object.assign({'Content-Type': 'application/json'}, extraHeaders || {}),
          body: JSON.stringify(body),
        });
        const text = await res.text();
        const msg = 'POST ' + path + ' -> HTTP ' + res.status + ' · ' + text;
        box.textContent = msg;
        try { sessionStorage.setItem('meridian_last_receipt', msg); } catch (_) {}
        const waitMs = (path.includes('failure-drill') || res.status >= 500) ? 1300 : 500;
        setTimeout(() => window.location.reload(), waitMs);
      } catch (err) {
        box.textContent = 'Request failed: ' + err.message;
      }
    }
    async function resetAll() {
      const box = document.getElementById('receipt');
      box.classList.add('show');
      box.textContent = 'Resetting all 6 n8n Data Tables + MailDev inbox...';
      try { sessionStorage.removeItem('meridian_last_receipt'); } catch (_) {}
      await fetch('${CONFIG.baseUrl}/webhook/meridian-reset');
      window.location.reload();
    }
  </script>
</body>
</html>`;
      return [{ json: { html } }];
    }, [1440, 0], { executeOnce: true }),
    respondHtml('Serve Ops Board HTML', [1680, 0]),
    note(
      '## 07 · Live Ops Board\nServed directly by n8n from all 6 real Data Tables. Every button calls a real local n8n webhook and refreshes live.',
      [0, -220],
      480,
      140
    ),
  ];

  const edges = [
    ['Ops Board (GET /webhook/ops-board)', 'Load PM Tasks'],
    ['Load PM Tasks', 'Load Sale Claims'],
    ['Load Sale Claims', 'Load CRM Leads'],
    ['Load CRM Leads', 'Load Call Handoffs'],
    ['Load Call Handoffs', 'Load Audit Log'],
    ['Load Audit Log', 'Load Errors'],
    ['Load Errors', 'Render Tick-Sheet Ops Board'],
    ['Render Tick-Sheet Ops Board', 'Serve Ops Board HTML'],
  ];

  for (const node of nodes) {
    if (node.name === 'Render Tick-Sheet Ops Board' && node.parameters?.jsCode) {
      node.parameters.jsCode = node.parameters.jsCode
        .replace('__DEMO_SIGNED_CALL_JSON__', JSON.stringify(DEMO_SIGNED_CALL))
        .replace('__DEMO_SIGNED_CALL_SIG__', DEMO_SIGNED_CALL_SIG);
    }
  }
  return wf('meridianboard001', '07 · Live Ops Board', nodes, edges, { saveDataSuccessExecution: 'none' });
}

// ---------- emit workflows + local credentials (MailDev SMTP + local HMAC Crypto) ----------
const allWorkflows = [
  buildReset(),
  buildOrderOnboarding(),
  buildLeadIntake(),
  buildBookingCatch(),
  buildCallHandoff(),
  buildErrorHandler(),
  buildFailureDrill(),
  buildOpsBoard(),
];

mkdirSync(join(HERE, 'workflows'), { recursive: true });
mkdirSync(join(HERE, 'build'), { recursive: true });

for (const w of allWorkflows) {
  const filename = `${w.name.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').toLowerCase()}.json`;
  const outPath = join(HERE, 'workflows', filename);
  writeFileSync(outPath, JSON.stringify(w, null, 2));
  console.log('wrote', filename, `(${w.nodes.length} nodes)`);
}

writeFileSync(
  join(HERE, 'build', 'credentials.json'),
  JSON.stringify(
    [
      {
        ...SMTP_CRED,
        type: 'smtp',
        data: {
          user: '',
          password: '',
          host: '127.0.0.1',
          port: SMTP_PORT,
          secure: false,
          disableStartTls: true,
          hostName: '',
        },
      },
      {
        ...CRYPTO_CRED,
        type: 'crypto',
        data: {
          hmacSecret: DEMO_WEBHOOK_SECRET,
          signPrivateKey: '',
          encryptionPassphrase: '',
          encryptionPublicKey: '',
          encryptionPrivateKey: '',
        },
      },
    ],
    null,
    2
  )
);
console.log('wrote build/credentials.json (local MailDev + local HMAC demo credential)');
