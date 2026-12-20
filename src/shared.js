// Shared pure helpers injected selectively into n8n Code nodes by build.mjs.
// Every function/const top-level declaration is extracted automatically by dependency graph.

const CONFIG = {
  baseUrl: '__BASE_URL__',
  inboxUrl: '__INBOX_URL__',
  assetsUrl: '__ASSETS_URL__',
  company: 'Meridian Ops',
  fromEmail: 'automations@meridianops.example',
  opsEmail: 'ops-team@meridianops.example',
  cutoffIso: '__CUTOFF_ISO__',
};

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[ch]));
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'account';
}

function parseFirstValidEmail(raw) {
  const parts = String(raw || '').split(/[\/,;\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  for (const part of parts) {
    if (re.test(part)) return part;
  }
  return '';
}

function parseCurrency(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const s = String(raw || '').trim().toLowerCase().replace(/[$,\s]/g, '');
  if (!s) return NaN;
  const match = /^(-?\d+(?:\.\d+)?)(k|m)?$/.exec(s);
  if (!match) return NaN;
  const base = Number(match[1]);
  const mult = match[2] === 'm' ? 1_000_000 : match[2] === 'k' ? 1_000 : 1;
  return base * mult;
}

function normalizeModel(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (['local', 'local_service', 'home_service', 'trades', 'clinic', 'brick_and_mortar'].includes(s)) return 'local_service';
  if (['online', 'saas', 'ecommerce', 'agency', 'b2b_online', 'coaching'].includes(s)) return 'online';
  return 'unknown';
}

function daysBetween(isoA, isoB) {
  const a = Date.parse(isoA || '');
  const b = Date.parse(isoB || '');
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 9999;
  return Math.abs(b - a) / 86_400_000;
}

function redactPaymentPII(text) {
  let out = String(text || '');
  let count = 0;
  // Credit/debit card sequences (13-19 digits with optional single spaces/hyphens)
  out = out.replace(/\b(?:\d[ -]?){12,18}\d\b/g, () => { count++; return '[REDACTED-CARD]'; });
  // Explicit CVV / CVC / security code / routing / ABA / account numbers (including conversational connectors like "My CVV is 123" or "routing number 021000021")
  out = out.replace(
    /\b(cvv|cvc|security\s+code|routing|aba|bank\s+account|account|acct)(?:\s+(?:number|num|no\.?))?(?:\s+(?:is|was))?\s*[:#-]?\s*\d{3,12}\b/gi,
    (_, label) => {
      count++;
      return `${label}: [REDACTED-BANK]`;
    }
  );
  // SSN pattern
  out = out.replace(/\b\d{3}-\d{2}-\d{4}\b/g, () => { count++; return '[REDACTED-SSN]'; });
  return { redactedText: out, redactionCount: count };
}

function timingSafeEqualHex(a, b) {
  const left = String(a || '').trim().toLowerCase();
  const right = String(b || '').trim().toLowerCase();
  if (!left || !right) return false;
  const maxLen = Math.max(left.length, right.length);
  let diff = left.length ^ right.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (left.charCodeAt(i) || 0) ^ (right.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function extractTimestampedSegments(text) {
  const src = String(text || '');
  const re = /\[(\d{1,2}:\d{2})\]/g;
  const matches = [];
  let m;
  while ((m = re.exec(src)) !== null) {
    matches.push({ ts: m[1], idx: m.index, end: re.lastIndex });
  }
  if (!matches.length) {
    return [{ ts: 'unmarked', text: src }];
  }
  const segs = [];
  if (matches[0].idx > 0) {
    segs.push({ ts: 'unmarked', text: src.slice(0, matches[0].idx).trim() });
  }
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].end;
    const end = i + 1 < matches.length ? matches[i + 1].idx : src.length;
    segs.push({ ts: matches[i].ts, text: src.slice(start, end).trim() });
  }
  return segs;
}

function findSegmentTimestamp(segments, pattern, fallback = 'unmarked') {
  for (const seg of segments) {
    if (pattern.test(seg.text)) return seg.ts;
  }
  return fallback;
}

function emailLayout({ preheader, title, bodyHtml, button, footerNote }) {
  const btn = button
    ? `<p style="margin:22px 0 8px"><a href="${esc(button.url)}" style="display:inline-block;background:#1F3FD0;color:#FFFFFF;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:3px">${esc(button.label)}</a></p>`
    : '';
  return `<!doctype html>
<html>
<head><meta charset="utf-8"><title>${esc(title || CONFIG.company)}</title></head>
<body style="margin:0;padding:24px;background:#FFFFFF;color:#111111;font-family:'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.5">
  <div style="display:none;max-height:0;overflow:hidden">${esc(preheader || '')}</div>
  <div style="max-width:600px;margin:0 auto;border-top:3px solid #111111;padding-top:16px">
    <div style="font-size:12px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#1F3FD0;margin-bottom:6px">${esc(CONFIG.company)}</div>
    ${title ? `<h1 style="margin:0 0 14px;font-size:22px;line-height:1.2;color:#111111">${esc(title)}</h1>` : ''}
    ${bodyHtml}
    ${btn}
    <p style="margin:24px 0 0;padding-top:12px;border-top:1px solid #D4D4D4;font-size:12px;color:#5A5A5A">${esc(footerNote || 'Local production showcase — synthetic data only.')}</p>
  </div>
</body>
</html>`;
}

function boardCss() {
  return `
@font-face {
  font-family: 'Archivo';
  src: url('${CONFIG.assetsUrl}/Archivo-latin.woff2') format('woff2');
  font-weight: 400 800;
  font-stretch: 80% 100%;
}
:root {
  --bg: #FFFFFF;
  --ink: #111111;
  --muted: #555555;
  --rule: #D4D4D4;
  --blue: #1F3FD0;
  --red: #B91C1C;
  --green: #15803D;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: Archivo, 'Segoe UI', Helvetica, Arial, sans-serif;
  font-size: 14.5px;
  line-height: 1.45;
  -webkit-font-smoothing: antialiased;
}
.alertbar {
  background: #111111;
  color: #FFFFFF;
  padding: 12px 24px;
  font-size: 13.5px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 20px;
}
.alertbar a { color: #FFFFFF; font-weight: 700; white-space: nowrap; flex-shrink: 0; text-decoration: underline; text-underline-offset: 3px; }
.wrap { max-width: 1220px; margin: 0 auto; padding: 24px 24px 56px; }
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  border-bottom: 3px solid var(--ink);
  padding-bottom: 12px;
  margin-bottom: 20px;
  gap: 16px;
  flex-wrap: wrap;
}
.wordmark { font-size: 24px; font-weight: 800; letter-spacing: -0.025em; margin: 0; }
.nav { display: flex; gap: 18px; align-items: center; font-size: 13.5px; font-weight: 600; }
.nav a { color: var(--blue); text-decoration: none; }
.nav a:hover { text-decoration: underline; }
.controls-bar {
  border-bottom: 1px solid var(--ink);
  padding-bottom: 16px;
  margin-bottom: 24px;
}
.control-group { margin-bottom: 10px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.control-label {
  font-family: Consolas, 'IBM Plex Mono', monospace;
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
  min-width: 148px;
}
button.btn {
  background: var(--blue);
  color: #FFFFFF;
  border: 1px solid var(--blue);
  padding: 7px 12px;
  font-family: inherit;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  border-radius: 2px;
}
button.btn.outline {
  background: #FFFFFF;
  color: var(--ink);
  border: 1.5px solid var(--ink);
}
button.btn.danger {
  background: #FFFFFF;
  color: var(--red);
  border: 1.5px solid var(--red);
}
button.btn:disabled { opacity: 0.5; cursor: wait; }
.receipt {
  margin-top: 10px;
  padding: 10px 12px;
  border-left: 3px solid var(--blue);
  background: #F8FAFC;
  font-family: Consolas, 'IBM Plex Mono', monospace;
  font-size: 12.5px;
  display: none;
  white-space: pre-wrap;
}
.receipt.show { display: block; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-bottom: 28px; }
@media (max-width: 960px) { .grid-2 { grid-template-columns: 1fr; } }
h2 {
  font-size: 16px;
  font-weight: 800;
  margin: 0 0 8px;
  padding-bottom: 6px;
  border-bottom: 2px solid var(--ink);
  display: flex;
  justify-content: space-between;
  align-items: baseline;
}
h2 .count { font-family: Consolas, 'IBM Plex Mono', monospace; font-size: 13px; color: var(--blue); }
table { width: 100%; border-collapse: collapse; margin-bottom: 24px; font-size: 13px; }
th, td { text-align: left; padding: 7px 6px; border-bottom: 1px solid var(--rule); vertical-align: top; }
th { font-family: Consolas, 'IBM Plex Mono', monospace; font-size: 11.5px; color: var(--muted); font-weight: 700; white-space: nowrap; }
.mono { font-family: Consolas, 'IBM Plex Mono', monospace; font-size: 12px; }
.nowrap { white-space: nowrap; }
.blue { color: var(--blue); font-weight: 700; }
.ok { color: var(--green); font-weight: 700; }
.err { color: var(--red); font-weight: 700; }
.muted { color: var(--muted); }
`;
}
