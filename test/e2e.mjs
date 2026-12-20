// HTTP E2E test suite for Meridian Ops local n8n 2.45.5 workflows.
// Runs against live local n8n (127.0.0.1:5678) + MailDev (127.0.0.1:8025).
// Usage: node test/e2e.mjs

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HERE, BASE_URL, INBOX_URL, DEMO_WEBHOOK_SECRET } from '../config.mjs';

// Standard RFC 2104 HMAC-SHA256 over call_id:account_name:transcript matching n8n Crypto node.
function signCall(callId, accountName, transcript) {
  return createHmac('sha256', DEMO_WEBHOOK_SECRET)
    .update(`${callId}:${accountName}:${transcript}`)
    .digest('hex');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function reqJson(path, body, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? headers : { 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch (_) {}
  return { status: res.status, text, json };
}

async function getBoardHtml() {
  const res = await fetch(`${BASE_URL}/webhook/ops-board`);
  assert.equal(res.status, 200, 'Ops Board must return HTTP 200');
  return await res.text();
}

async function getInbox() {
  const res = await fetch(`${INBOX_URL}/email`);
  assert.equal(res.status, 200, 'MailDev /email must return HTTP 200');
  return await res.json();
}

async function waitFor(fn, label, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (e) {
      lastErr = e;
    }
    await sleep(250);
  }
  throw lastErr || new Error(`Timed out waiting for: ${label}`);
}

let passed = 0;
async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name} (${Date.now() - t0}ms)`);
  } catch (err) {
    console.error(`  FAIL  ${name}`);
    console.error(err);
    process.exit(1);
  }
}

console.log(`\nMeridian Ops Real n8n E2E Suite -> ${BASE_URL}\n`);

// 0. Reset + baseline Ops Board sanity
await test('00 · Reset clears all 6 Data Tables + MailDev inbox and seeds clean baselines', async () => {
  const r = await reqJson('/webhook/meridian-reset');
  assert.equal(r.status, 200, `Expected 200, got ${r.status}: ${r.text}`);
  assert.equal(r.json?.ok, true);
  assert.equal(r.json?.status, 'reset_complete');

  const inbox = await getInbox();
  assert.equal(inbox.length, 0, `Expected 0 emails after reset, found ${inbox.length}`);

  const html = await getBoardHtml();
  assert.match(html, /Kestrel Logistics/, 'Seeded Kestrel Logistics task should appear on Ops Board');
  assert.match(html, /Summit Mechanical/, 'Seeded Summit Mechanical lost card should appear on Ops Board');
  assert.doesNotMatch(html, /class="alertbar"/, 'Clean reset must have zero active incident bar');
});

// 1. Clean Order Onboarding
await test('01a · Clean Sold order provisions PM task, claim lock, and welcome email', async () => {
  const r = await reqJson('/webhook/order-closed', {
    order_id: 'ORD-4012',
    account_name: 'Northstar Supply',
    contact_email: 'ops@northstar.example',
    package_tier: 'Growth Ops',
    amount_usd: 3500,
    dispo: 'Sold',
  });
  assert.equal(r.status, 200, `Unexpected status ${r.status}: ${r.text}`);
  assert.equal(r.json?.ok, true);
  assert.equal(r.json?.action, 'provisioned');
  assert.equal(r.json?.task_id, 'PM-ORD-4012');
  assert.equal(r.json?.channel_name, '#client-northstar-supply');

  const inbox = await waitFor(async () => {
    const msgs = await getInbox();
    return msgs.length >= 1 ? msgs : null;
  }, 'welcome email in MailDev');
  assert.equal(inbox.length, 1);
  assert.match(inbox[0].subject, /Northstar Supply/);
  assert.match(inbox[0].html, /PM-ORD-4012/);
  assert.doesNotMatch(inbox[0].html, /ops-board/i, 'Customer welcome email must not expose internal Ops Board link');

  const html = await getBoardHtml();
  assert.match(html, /PM-ORD-4012/);
  assert.match(html, /1× \/ \$3,500/);
});

// 2. Duplicate Ping Blocked
await test('01b · Duplicate order webhook blocked by sale_claims lock (zero extra task/email)', async () => {
  const r = await reqJson('/webhook/order-closed', {
    order_id: 'ORD-4012',
    account_name: 'Northstar Supply',
    contact_email: 'ops@northstar.example',
    package_tier: 'Growth Ops',
    amount_usd: 3500,
    dispo: 'Sold',
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json?.action, 'duplicate_blocked');
  assert.equal(r.json?.task_id, 'PM-ORD-4012');

  await sleep(300);
  const inbox = await getInbox();
  assert.equal(inbox.length, 1, 'Duplicate ping must NOT send a second welcome email');
});

// 3. 30-Day Installment Reuse
await test('01c · 2nd installment merges into open PM task within 30 days (no duplicate task/email)', async () => {
  const r = await reqJson('/webhook/order-closed', {
    order_id: 'ORD-4013',
    account_name: 'Northstar Supply',
    contact_email: 'ops@northstar.example',
    package_tier: 'Growth Ops',
    amount_usd: 1500,
    dispo: 'Sold',
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json?.action, 'installment_reused');
  assert.equal(r.json?.task_id, 'PM-ORD-4012');
  assert.equal(r.json?.installment_count, 2);
  assert.equal(r.json?.total_usd, 5000);

  const inbox = await getInbox();
  assert.equal(inbox.length, 1, 'Installment merge must NOT send another welcome email');

  const html = await getBoardHtml();
  assert.match(html, /2× \/ \$5,000/);
  assert.match(html, /Installment #2 \(ORD-4013/);
});

// 4. Clean Skips (Declined + Pre-Cutoff)
await test('01d · Declined disposition and pre-cutoff historical edits skip cleanly without incident alerts', async () => {
  const declined = await reqJson('/webhook/order-closed', {
    order_id: 'ORD-4014',
    account_name: 'Northstar Supply',
    contact_email: 'ops@northstar.example',
    package_tier: 'Growth Ops',
    amount_usd: 3500,
    dispo: 'Declined',
  });
  assert.equal(declined.status, 200, declined.text);
  assert.equal(declined.json?.action, 'skipped');

  const preCutoff = await reqJson('/webhook/order-closed', {
    order_id: 'ORD-4015',
    account_name: 'Legacy Co',
    contact_email: 'old@legacy.example',
    package_tier: 'Core Ops',
    amount_usd: 2000,
    dispo: 'Sold',
    created_at: '2026-10-01T00:00:00Z',
  });
  assert.equal(preCutoff.status, 200, preCutoff.text);
  assert.equal(preCutoff.json?.action, 'skipped');
  assert.match(preCutoff.json?.reason || '', /Pre-cutoff/);

  const html = await getBoardHtml();
  assert.doesNotMatch(html, /class="alertbar"/, 'Clean skips must not create incident alerts');
});

// 5. Invalid Order Triggers Shared Error Handler
await test('01e · Broken Sold order schema fails loudly and triggers 05 · Shared Error Handler', async () => {
  const beforeCount = (await getInbox()).length;
  const r = await reqJson('/webhook/order-closed', {
    order_id: 'ORD-4019',
    account_name: '',
    contact_email: 'bad-email',
    package_tier: '',
    amount_usd: -50,
    dispo: 'Sold',
  });
  assert.ok(r.status >= 400, `Expected error HTTP status (>=400), got ${r.status}`);

  const alertEmail = await waitFor(async () => {
    const msgs = await getInbox();
    if (msgs.length <= beforeCount) return null;
    return msgs.find((m) => /Automation failed: 01 · Order Onboarding/i.test(m.subject));
  }, 'validation incident alert email');
  assert.match(alertEmail.html, /Throw Validation Error/);

  const html = await waitFor(async () => {
    const h = await getBoardHtml();
    return /class="alertbar"/.test(h) ? h : null;
  }, 'incident alert bar on Ops Board');
  assert.match(html, /Throw Validation Error/);
});

// 6. Stateful Lead Intake: Dirty Input + Qualified Lead
await test('02a · Qualified lead parses "$320k" / "$4k" and permits email + SMS when TCPA consent=true', async () => {
  const r = await reqJson('/webhook/lead-intake', {
    lead_id: 'LD-9001',
    full_name: 'Jordan Miller',
    company: 'Northstar Supply',
    email: 'jordan@northstar.example',
    annual_revenue: '$320k',
    monthly_budget: '$4k',
    business_model: 'local_service',
    sms_call_consent: true,
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json?.action, 'routed');
  assert.equal(r.json?.lane, 'priority_calendar');
  assert.deepEqual(r.json?.channels_sent, ['email', 'sms']);
});

// 7. A2P/TCPA SMS Block
await test('02b · Lead with sms_call_consent=false blocks SMS and sends email only', async () => {
  const r = await reqJson('/webhook/lead-intake', {
    lead_id: 'LD-9002',
    full_name: 'Samira Patel',
    company: 'Apex HVAC',
    email: 'samira@apexhvac.example',
    annual_revenue: 210000,
    monthly_budget: 3000,
    business_model: 'local_service',
    sms_call_consent: false,
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json?.lane, 'priority_calendar');
  assert.deepEqual(r.json?.channels_sent, ['email']);

  const html = await getBoardHtml();
  assert.match(html, /SMS BLOCKED/);
});

// 8. Safe Ambiguous Fallback
await test('02c · Ambiguous revenue/model falls back safely to Needs Review -> ops email', async () => {
  const r = await reqJson('/webhook/lead-intake', {
    lead_id: 'LD-9003',
    full_name: 'Chris Mercer',
    company: 'Beacon Plumbing',
    email: 'chris@beaconplumbing.example',
    annual_revenue: 'not sure yet',
    monthly_budget: 'tbd',
    business_model: 'hybrid',
    sms_call_consent: true,
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json?.action, 'manual_fallback');
  assert.equal(r.json?.lane, 'needs_review');
  assert.equal(r.json?.stage, 'Needs Review');

  const inbox = await getInbox();
  const notice = inbox.find((m) => /Manual Review Needed: Chris Mercer/i.test(m.subject));
  assert.ok(notice, 'Manual review email should route to ops inbox');
});

// 9. Lost-Card Reopen
await test('02d · Seeded Lost card (LD-8801) reopens to open when lead re-submits', async () => {
  const r = await reqJson('/webhook/lead-intake', {
    lead_id: 'LD-8801',
    full_name: 'Elena Vance',
    company: 'Summit Mechanical',
    email: 'elena@summitmech.example',
    annual_revenue: 280000,
    monthly_budget: 3500,
    business_model: 'local_service',
    sms_call_consent: true,
  });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json?.action, 'reopened');
  assert.equal(r.json?.reopened_from_lost, true);
  assert.equal(r.json?.card_status, 'open');

  const inbox = await getInbox();
  const reopenMail = inbox.find((m) => /Welcome back, Elena Vance/i.test(m.subject));
  assert.ok(reopenMail, 'Reopened lead should receive welcome-back confirmation');
  assert.doesNotMatch(reopenMail.html, /ops-board/i, 'Customer routing email must not expose internal Ops Board link');
  assert.doesNotMatch(reopenMail.html, /A2P\/TCPA/i, 'Customer routing email must not expose internal compliance debug strings');
});

// 10. Paid Buyer Booking + Repeat Guard + Stage Guard + Call-Moved
await test('03 · Paid booking strips auto-cancel threat, blocks repeat ping, protects Booked stage, and handles call_moved silently', async () => {
  const booked = await reqJson('/webhook/booking-event', {
    lead_id: 'LD-9001',
    event_type: 'paid_session_booked',
    booking_time: 'Thu 2:00 PM ET',
    paid_buyer: true,
  });
  assert.equal(booked.status, 200, booked.text);
  assert.equal(booked.json?.action, 'paid_booked');
  assert.equal(booked.json?.paid_buyer, true);

  const inboxAfterBook = await getInbox();
  const paidMail = inboxAfterBook.find((m) => /Confirmed paid strategy session/i.test(m.subject));
  assert.ok(paidMail, 'Paid buyer booking confirmation email expected');
  assert.match(paidMail.html, /never be auto-cancelled/i);
  assert.doesNotMatch(paidMail.html, /Unanswered spots are released/i);
  assert.doesNotMatch(paidMail.html, /Scheduled chase timeline/i, 'Customer booking email must not expose internal chase schedule');

  // Repeat booking on identical slot must be blocked with zero extra email
  const repeat = await reqJson('/webhook/booking-event', {
    lead_id: 'LD-9001',
    event_type: 'paid_session_booked',
    booking_time: 'Thu 2:00 PM ET',
    paid_buyer: true,
  });
  assert.equal(repeat.status, 200, repeat.text);
  assert.equal(repeat.json?.action, 'repeat_booking_blocked');
  assert.equal((await getInbox()).length, inboxAfterBook.length, 'Repeat booking must not send extra email');

  // Late form replay must NOT pull Booked card backwards
  const replay = await reqJson('/webhook/lead-intake', {
    lead_id: 'LD-9001',
    full_name: 'Jordan Miller',
    company: 'Northstar Supply',
    email: 'jordan@northstar.example',
    annual_revenue: '$320k',
    monthly_budget: '$4k',
    business_model: 'local_service',
    sms_call_consent: true,
  });
  assert.equal(replay.status, 200, replay.text);
  assert.equal(replay.json?.action, 'stage_protected');
  assert.equal(replay.json?.stage, 'Booked');

  // Call Moved reschedules cleanly and notes toNotify: false
  const moved = await reqJson('/webhook/booking-event', {
    lead_id: 'LD-9001',
    event_type: 'call_moved',
    booking_time: 'Fri 11:00 AM ET',
    paid_buyer: true,
  });
  assert.equal(moved.status, 200, moved.text);
  assert.equal(moved.json?.action, 'call_moved');
  assert.equal(moved.json?.prior_slot, 'Thu 2:00 PM ET');

  const inboxAfterMove = await getInbox();
  const moveMail = inboxAfterMove.find((m) => /Call rescheduled: Fri 11:00 AM ET/i.test(m.subject));
  assert.ok(moveMail, 'Reschedule confirmation email expected');
  assert.match(moveMail.html, /Thu 2:00 PM ET/);
  assert.doesNotMatch(moveMail.html, /toNotify/i, 'Customer reschedule email must not expose internal API parameter names');
  assert.doesNotMatch(moveMail.html, /Scheduled chase timeline/i, 'Customer reschedule email must not expose internal chase schedule');

  const boardAfterMove = await getBoardHtml();
  assert.match(boardAfterMove, /toNotify=false/, 'Internal Ops Board note should still record toNotify=false');
});

// 11. Signed Call Handoff + Tamper 401 + Adversarial PII Redaction + Dynamic Timestamps
await test('04 · Call handoff blocks unsigned & tampered transcripts (401), redacts conversational CVV/routing/card/SSN, and extracts dynamic timestamps', async () => {
  const unsigned = await reqJson('/webhook/call-transcript', {
    call_id: 'CALL-5501',
    account_name: 'Northstar Supply',
    outcome: 'CLOSED_WON',
    duration_min: 38,
    transcript: 'Unauthorized probe',
  });
  assert.equal(unsigned.status, 401, `Unsigned call must return 401, got ${unsigned.status}`);
  assert.equal(unsigned.json?.action, 'unauthorized');

  // Tampered transcript attack: signature covers transcript, so altering 1 word must fail with 401
  const origTranscript = '[01:00] Original signed call text.';
  const tampered = await reqJson(
    '/webhook/call-transcript',
    {
      call_id: 'CALL-5501',
      account_name: 'Northstar Supply',
      outcome: 'CLOSED_WON',
      duration_min: 38,
      transcript: '[01:00] Tampered transcript text.',
    },
    { 'X-Webhook-Signature': signCall('CALL-5501', 'Northstar Supply', origTranscript) }
  );
  assert.equal(tampered.status, 401, `Tampered transcript must return 401, got ${tampered.status}`);
  assert.equal(tampered.json?.action, 'unauthorized');

  const shortTranscript = 'Short sync call.';
  const shortCall = await reqJson(
    '/webhook/call-transcript',
    {
      call_id: 'CALL-5500',
      account_name: 'Quick Check',
      outcome: 'NOT_CLOSED',
      duration_min: 3,
      transcript: shortTranscript,
    },
    { 'X-Webhook-Signature': signCall('CALL-5500', 'Quick Check', shortTranscript) }
  );
  assert.equal(shortCall.status, 200, shortCall.text);
  assert.equal(shortCall.json?.action, 'skipped_noise');

  const transcript1 =
    '[02:15] Confirmed Growth Ops kickoff and admin access. [09:40] Client read card 5411 7723 8840 1198. My CVV is 123 and routing number 021000021 and SSN 123-45-6789. [14:20] Promised 90-day ads audit. [19:05] Rep mentioned custom landing pages. [24:30] Need CRM webhook migration.';
  const signed = await reqJson(
    '/webhook/call-transcript',
    {
      call_id: 'CALL-5501',
      account_name: 'Northstar Supply',
      outcome: 'CLOSED_WON',
      duration_min: 38,
      package_sold: 'Growth Ops',
      transcript: transcript1,
    },
    { 'X-Webhook-Signature': signCall('CALL-5501', 'Northstar Supply', transcript1) }
  );
  assert.equal(signed.status, 200, signed.text);
  assert.equal(signed.json?.action, 'handoff_dispatched');
  assert.ok(signed.json?.redacted_count >= 4, `Expected >=4 redactions (card, CVV, routing, SSN), got ${signed.json?.redacted_count}`);

  // Verify dynamic timestamps extracted directly from transcript1
  const tsMap1 = Object.fromEntries((signed.json?.tasks || []).map((t) => [t.owner, t.ts]));
  assert.equal(tsMap1['Account Manager'], '02:15');
  assert.equal(tsMap1['Media Buying'], '14:20');
  assert.equal(tsMap1['Ops Approval (Scope Guard)'], '19:05');
  assert.equal(tsMap1['Automation Eng'], '24:30');

  // Verify a second call with completely different timestamps produces those exact timestamps (zero hardcoding!)
  const transcript2 = '[01:05] Kickoff access confirmed. [08:30] Need ad account audit. [16:50] Zapier webhook cutover.';
  const signed2 = await reqJson(
    '/webhook/call-transcript',
    {
      call_id: 'CALL-5502',
      account_name: 'Redwood Dental',
      outcome: 'CLOSED_WON',
      duration_min: 22,
      package_sold: 'Core Ops',
      transcript: transcript2,
    },
    { 'X-Webhook-Signature': signCall('CALL-5502', 'Redwood Dental', transcript2) }
  );
  assert.equal(signed2.status, 200, signed2.text);
  const tsMap2 = Object.fromEntries((signed2.json?.tasks || []).map((t) => [t.owner, t.ts]));
  assert.equal(tsMap2['Account Manager'], '01:05');
  assert.equal(tsMap2['Media Buying'], '08:30');
  assert.equal(tsMap2['Automation Eng'], '16:50');

  const inbox = await getInbox();
  const handoffMail = inbox.find((m) => /Sales Handoff: Northstar Supply/i.test(m.subject));
  assert.ok(handoffMail, 'Team handoff email expected');

  const boardHtml = await getBoardHtml();
  const visibleBoardHtml = boardHtml.replace(/<script[\s\S]*?<\/script>/gi, '');
  const combined = `${signed.text}\n${handoffMail.html}\n${visibleBoardHtml}`;
  for (const secretDigits of ['5411', '7723', '8840', '1198', '123-45-6789', 'CVV is 123', '021000021']) {
    assert.ok(!combined.includes(secretDigits), `Raw payment PII "${secretDigits}" leaked into output!`);
  }
  assert.doesNotMatch(combined, /\b123\b/, 'CVV digits "123" leaked into output!');
  assert.match(handoffMail.html, /\[REDACTED-CARD\]/);
  assert.match(handoffMail.html, /\[REDACTED-BANK\]/);
  assert.match(handoffMail.html, /\[REDACTED-SSN\]/);
  assert.match(visibleBoardHtml, /\[REDACTED-CARD\]/);
  assert.match(visibleBoardHtml, /\[REDACTED-BANK\]/);
  assert.match(handoffMail.html, /Media Buying/);
  assert.match(handoffMail.html, /Ops Approval \(Scope Guard\)/);

  // Also prove the Ops Board "2. Signed Call + Card Redact" button payload + HMAC signature works live end-to-end
  const bodyMatch = /const DEMO_SIGNED_CALL_BODY = (\{[\s\S]*?\});/.exec(boardHtml);
  const sigMatch = /const DEMO_SIGNED_CALL_SIG = '([a-f0-9]{64})';/.exec(boardHtml);
  assert.ok(bodyMatch && sigMatch, 'Ops Board must embed valid 64-hex SHA-256 HMAC demo payload');
  const btnRes = await reqJson('/webhook/call-transcript', JSON.parse(bodyMatch[1]), { 'X-Webhook-Signature': sigMatch[1] });
  assert.equal(btnRes.status, 200, `Ops Board signed button failed: ${btnRes.text}`);
  assert.equal(btnRes.json?.action, 'handoff_dispatched');
  assert.ok(btnRes.json?.redacted_count >= 3, 'Ops Board signed call must redact card, CVV, and routing number');
  for (const raw of ['4532', '8910', '2234', '9912', '441', '021000021']) {
    assert.ok(!btnRes.text.includes(raw), `Ops Board button leaked raw digits "${raw}"`);
  }
});

// 12. Live Failure Drill -> Shared Error Handler -> Ops Board Incident Bar + Email
await test('05/06 · Live failure drill triggers real n8n Error Trigger -> incident bar + ops email', async () => {
  await reqJson('/webhook/meridian-reset');
  assert.doesNotMatch(await getBoardHtml(), /class="alertbar"/);

  const drill = await reqJson('/webhook/failure-drill', { source: 'e2e_test' });
  assert.equal(drill.status, 200, 'onReceived failure drill returns 200 immediately before failing async');

  const alertHtml = await waitFor(async () => {
    const h = await getBoardHtml();
    return /class="alertbar"/.test(h) && /Simulate Upstream CRM 503/.test(h) ? h : null;
  }, 'Ops Board alertbar after failure drill');
  assert.match(alertHtml, /06 · Live Failure Drill/);

  const incidentEmail = await waitFor(async () => {
    const msgs = await getInbox();
    return msgs.find((m) => /06 · Live Failure Drill/i.test(m.subject));
  }, 'incident alert email after failure drill');
  assert.match(incidentEmail.html, /Simulate Upstream CRM 503/);
  assert.match(incidentEmail.html, /Inspect Failed Execution in n8n/);
  assert.match(incidentEmail.html, /\/workflow\/meridianfail0001\/executions\/\d+/);
});

// 13. Secret & Synthetic-Data Hygiene Audit across all repository files
await test('Hygiene · Zero real secrets, live tokens, or non-.example email addresses in repo files', async () => {
  const secretPatterns = [
    /\bsk-[A-Za-z0-9]{20,}/,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}/,
    /\bghp_[A-Za-z0-9]{20,}/,
    /Authorization:\s*Bearer\s+[A-Za-z0-9._-]{20,}/i,
  ];
  const emailPattern = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
  const filesToScan = [
    join(HERE, 'build.mjs'),
    join(HERE, 'config.mjs'),
    join(HERE, 'run.mjs'),
    join(HERE, 'src/shared.js'),
    join(HERE, 'package.json'),
  ];
  if (existsSync(join(HERE, 'README.md'))) filesToScan.push(join(HERE, 'README.md'));
  for (const wfFile of readdirSync(join(HERE, 'workflows')).filter((f) => f.endsWith('.json'))) {
    filesToScan.push(join(HERE, 'workflows', wfFile));
  }

  for (const file of filesToScan) {
    const content = readFileSync(file, 'utf8');
    for (const pat of secretPatterns) {
      assert.doesNotMatch(content, pat, `Potential secret pattern ${pat} found in ${file}`);
    }
    for (const m of content.matchAll(emailPattern)) {
      const addr = m[0].toLowerCase();
      assert.ok(
        addr.endsWith('.example') || addr.endsWith('@example.com') || addr.endsWith('@example.net'),
        `Non-synthetic email "${addr}" found in ${file}`
      );
    }
    if (file.includes('workflows')) {
      assert.ok(!content.includes(DEMO_WEBHOOK_SECRET), `Webhook secret leaked into workflow JSON ${file}`);
    }
  }
});

// Final clean reset so the demo starts spotless for recording
await test('Cleanup · Final reset restores clean demo baseline for recording', async () => {
  const r = await reqJson('/webhook/meridian-reset');
  assert.equal(r.status, 200);
  assert.equal((await getInbox()).length, 0);
  assert.doesNotMatch(await getBoardHtml(), /class="alertbar"/);
});

console.log(`\nALL ${passed} E2E TESTS PASSED AGAINST LIVE n8n 2.45.5.\n`);
