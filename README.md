# Meridian Ops (Local n8n Suite)

Runnable local n8n (`2.45.5`) workspace with 8 version-controlled workflows covering order onboarding, stateful CRM lead intake, booking guards, signed call handoffs with PII redaction, and shared error alerting.

All accounts, `.example` email addresses, orders, and call transcripts in this repo are synthetic.

## Architecture

```mermaid
flowchart LR
  W1["POST /webhook/order-closed"] --> WF1["01 Order Onboarding"]
  W2["POST /webhook/lead-intake"] --> WF2["02 Stateful Lead Intake"]
  W3["POST /webhook/booking-event"] --> WF3["03 Booking Catch & Chase"]
  W4["POST /webhook/call-transcript"] --> WF4["04 Call Handoff & PII Redactor"]
  W6["POST /webhook/failure-drill"] --> WF6["06 Live Failure Drill"]

  WF1 --> DT[("6 n8n Data Tables<br/>sale_claims, pm_tasks, crm_leads<br/>call_handoffs, ops_audit_log, automation_errors")]
  WF2 --> DT
  WF3 --> DT
  WF4 --> DT

  WF1 --> SMTP["Local SMTP (MailDev :8025)"]
  WF2 --> SMTP
  WF3 --> SMTP
  WF4 --> SMTP

  WF1 -. "on failure" .-> WF5["05 Shared Error Handler"]
  WF2 -. "on failure" .-> WF5
  WF3 -. "on failure" .-> WF5
  WF4 -. "on failure" .-> WF5
  WF6 -. "503 drill" .-> WF5
  WF5 --> DT
  WF5 --> SMTP

  DT --> WF7["07 Live Ops Board<br/>GET /webhook/ops-board"]
```

## Workflows

| Workflow | Endpoint | Nodes | What it handles |
|---|---|---:|---|
| `00 · Reset & Seed Sample Data` | `GET /webhook/meridian-reset` | 24 | Clears all 6 Data Tables and MailDev inbox, then seeds baseline accounts and 1 closed-lost CRM lead. |
| `01 · Order Onboarding Pipeline` | `POST /webhook/order-closed` | 33 | Cutover date guard, non-Sold skip, `sale_claims` duplicate lock, 30-day open-task installment merge, 3x SMTP retry. |
| `02 · Stateful Lead Intake Router` | `POST /webhook/lead-intake` | 20 | Dirty currency/model parsing (`$320k`, ambiguous -> `Needs Review`), SMS consent gate, `Booked` stage protection, automatic reopen of `status=lost` leads. |
| `03 · Booking Catch & Prep Chase` | `POST /webhook/booking-event` | 20 | Repeat booking dedupe, paid-buyer confirmation wording (no auto-cancel threat), reschedule handling (`toNotify: false` on prior slot). |
| `04 · Call Handoff & PII Redactor` | `POST /webhook/call-transcript` | 18 | n8n `Crypto` v2 HMAC-SHA256 signature check over `call_id:account:transcript` (`401` on invalid/tampered), short/unclosed filter, card/CVV/routing/SSN redaction, `[MM:SS]` timestamp extraction and scope flags. |
| `05 · Shared Error Handler` | `Error Trigger` | 9 | Attached via `settings.errorWorkflow` on the other workflows; debounces polling 503 blips, writes `automation_errors`, updates the Ops Board alert bar, and emails the failed execution link. |
| `06 · Live Failure Drill` | `POST /webhook/failure-drill` | 3 | Throws a simulated upstream 503 error to test `05 · Shared Error Handler` end-to-end. |
| `07 · Live Ops Board` | `GET /webhook/ops-board` | 10 | Live status board served by n8n directly from the 6 Data Tables, with webhook trigger buttons and HTTP responses. |

## How it's built

- **Deterministic JSON build (`build.mjs` + `src/shared.js`):** Code node logic lives as standard JavaScript checked by Node. `build.mjs` bundles only the referenced helpers from `src/shared.js` and hashes node IDs and `versionId` via SHA-1 so unchanged rebuilds produce identical git diffs.
- **Error routing:** Outbound SMTP nodes retry 3x. Invalid `Sold` payloads and upstream 503 errors trigger `05 · Shared Error Handler` with workflow name, failing node, message, and execution link. Bad webhook signatures on `04` return `401` directly without alert noise.
- **Live HTTP tests (`test/e2e.mjs`):** Runs 15 assertions against local n8n, Data Tables, and MailDev SMTP. Covers onboarding happy paths, duplicate replays, 30-day installment merges, pre-cutover skips, SMS consent blocks, ambiguous fallbacks, lost-card reopening, stage protection, customer email isolation, HMAC tamper `401` rejection, PII redaction, dynamic timestamp parsing, 503 alerting, and secret hygiene.

## Run locally

Requires Node.js >= 20.19 with `n8n` (`2.45.x`) and `maildev` installed locally (`npm install n8n maildev`) or pointed to via `MERIDIAN_MODULES`.

```bash
# 1. Build workflow JSONs, import into isolated .n8n-data/, and publish all 8 workflows
npm run setup

# 2. Start MailDev (:8025), local font server (:8027), and n8n (:5678)
npm run start

# 3. In a second terminal, run all 15 HTTP E2E tests against live n8n
npm test
```

Local URLs:
- n8n Editor: `http://127.0.0.1:5678`
- Ops Board: `http://127.0.0.1:5678/webhook/ops-board`
- MailDev Inbox: `http://127.0.0.1:8025`
- Reset Data: `http://127.0.0.1:5678/webhook/meridian-reset`

## Limits and production swaps

Everything runs locally with no external API keys. In production, these parts swap out:

1. **Storage and concurrency locking:** n8n Data Tables work for local state and low-to-medium volume, but read-decide-write across two Data Table nodes is not strictly atomic under simultaneous pings. High-concurrency setups swap `sale_claims` to Postgres (`UNIQUE(claim_key)` + `ON CONFLICT DO NOTHING`) or Redis `SET NX EX`.
2. **Webhook signatures:** `04` verifies `X-Webhook-Signature` via n8n's `Crypto` v2 node (`HMAC-SHA256` backed by a stored `crypto` credential, no secrets in workflow JSONs) over `call_id:account_name:transcript` with constant-time comparison. In production, rotate the credential per environment and sign the raw request body plus a timestamp header to block replays.
3. **Email and CRM:** Local MailDev swaps to Postmark, Resend, SendGrid, or Google Workspace SMTP, and CRM/PM table writes swap to GoHighLevel, HubSpot, ClickUp, or Quickbase API nodes with the same 3x retry settings.
4. **LLM step placement:** `04` uses rule-based extraction with `[MM:SS]` transcript parsing so the suite runs without API keys. In production, an OpenAI or Anthropic structured-output node sits downstream of `Redact Payment PII` so raw card or bank numbers never leave n8n.
5. **Local iframe setting:** `N8N_INSECURE_DISABLE_WEBHOOK_IFRAME_SANDBOX=true` in `run.mjs` is only for local `127.0.0.1` viewing and should not be set on public n8n instances.
