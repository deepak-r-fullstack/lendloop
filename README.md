# LendLoop

> Borrow what you need. Lend what you don't.

A neighbourhood tool-lending board. Neighbours list tools they're happy to lend, ask to borrow each other's tools for a date range, and get automatic notifications and overdue reminders through n8n.

**Stack:** Next.js 16 (App Router) · Clerk · Convex · n8n (self-hosted, Docker) · TypeScript · Tailwind CSS

---

## Contents

1. [What it does](#what-it-does)
2. [Architecture](#architecture)
3. [Run it locally](#run-it-locally)
4. [Roles and rules](#roles-and-rules)
5. [Security decisions](#security-decisions)
6. [Data minimisation](#data-minimisation)
7. [The n8n integration](#the-n8n-integration)
8. [Tests](#tests)
9. [What I'd change for production](#what-id-change-for-production)
10. [Project structure](#project-structure)

---

## What it does

**Public page (`/`).** Shows the tagline and a read-only list of tools that are available right now, with **name and category only**. There's a "Sign in to lend or borrow" button that uses Clerk.

**Signed-in users can:**

| Page | What you can do |
|---|---|
| **Browse tools** (`/tools`) | See every tool with its availability (Available / On loan until …), filter by category, and ask to borrow a tool for a date range |
| **My listings** (`/my-listings`) | List a tool (name, category, condition, short description), and edit or delete your own tools |
| **My requests** (`/my-requests`) | Follow what you asked to borrow, cancel a request that's still waiting, and see the automation history ("Owner notified · sent 2 days ago") |
| **Incoming requests** (`/incoming`) | Approve or decline requests for your tools, and mark a loan as returned |
| **Admin** (`/admin`, admins only) | Remove any listing, view all loans, mark a lender as **Trusted Lender**, and see failed automations |

**Automations (n8n):**

1. **Request notification.** When a borrow request is created or changes status, Convex calls an n8n webhook. n8n notifies the right person, using only the fields it needs.
2. **Overdue reminders.** A daily n8n workflow fetches overdue loans from a Convex HTTP endpoint, sends each borrower a reminder, and writes the reminder status back to Convex.
3. **Error workflow.** Any failure in the workflows above is reported back to LendLoop and shown to admins, so nothing fails silently.

Notifications are **logged mocks** (written to the n8n log), as the brief allows. Swapping in real email or Slack means replacing one node; see the workflow notes.

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Next.js app<br/>React + Tailwind]
  end
  Clerk[(Clerk<br/>sign-in)]
  subgraph Convex
    F[Queries & mutations<br/>RBAC in every function]
    DB[(Database<br/>users · tools · loans · automationEvents)]
    S[Scheduler<br/>deliver + retry]
    H[HTTP actions<br/>/n8n/*]
  end
  subgraph n8n [n8n - Docker]
    W1[Loan event<br/>notifications]
    W2[Overdue reminders<br/>daily 09:00]
    W3[Error handler]
  end

  UI -- sign in --> Clerk
  UI -- JWT from Clerk --> F
  F --> DB
  F -- same transaction --> S
  S -- signed POST --> W1
  W2 -- signed GET / POST --> H
  W3 -- signed POST --> H
  W1 -. fails .-> W3
  W2 -. fails .-> W3
  H --> DB
```

**Key choices**

- **Convex is the single source of truth.** n8n holds no business data. It receives what it needs for one message and reports back.
- **Notifications are queued in the same transaction as the loan change.** `queueLoanNotification()` inserts an `automationEvents` row (status `pending`) and schedules delivery inside the mutation. If the loan change is saved, the notification is guaranteed to be attempted. If it isn't saved, nothing is sent.
- **Delivery runs outside the user's request** (Convex scheduler → internal action), so a slow or down n8n never slows the app down.

---

## Run it locally

### What you need

- Node.js 22+ and npm
- Docker Desktop (for n8n)
- A free [Clerk](https://clerk.com) account and a free [Convex](https://convex.dev) account
- A tunnel so Convex's cloud can reach your local n8n, for example `npx cloudflared tunnel --url http://localhost:5678` or ngrok (not needed if you use n8n Cloud)

### 1. Install

```bash
git clone https://github.com/deepak-r-fullstack/lendloop.git
cd lendloop
npm install
```

### 2. Clerk

1. Create a Clerk application with email sign-in.
2. Turn on the **Convex integration** at <https://dashboard.clerk.com/apps/setup/convex> (it adds `aud: "convex"` to the session token), and note your **Frontend API URL**, e.g. `https://your-app.clerk.accounts.dev`. It's also encoded inside your publishable key: `pk_test_<base64 of the URL>`.
3. Add the user's name and email to the session token, because LendLoop uses them for display names, making the first admin and notifications. Go to **Configure → Sessions → Customize session token** and add:
   ```json
   {
     "name": "{{user.full_name}}",
     "email": "{{user.primary_email_address}}"
   }
   ```
4. Copy the **publishable key** and **secret key** from *API keys*.

### 3. Convex

```bash
npx convex dev          # logs in, creates the project, writes NEXT_PUBLIC_CONVEX_URL to .env.local
```

Keep it running. In a second terminal, set the deployment's variables:

```bash
npx convex env set CLERK_JWT_ISSUER_DOMAIN https://your-app.clerk.accounts.dev
npx convex env set LENDLOOP_TO_N8N_SECRET "$(openssl rand -hex 32)"
npx convex env set N8N_TO_LENDLOOP_SECRET "$(openssl rand -hex 32)"
# set after step 5, when you know your tunnel URL:
npx convex env set N8N_LOAN_EVENTS_WEBHOOK_URL https://<your-tunnel>/webhook/lendloop-loan-events
```

### 4. The app

Add the Clerk keys to `.env.local` (see [`.env.example`](.env.example)):

```bash
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...
```

```bash
npm run dev             # http://localhost:3000
```

Sign in once. Then make yourself an admin. This internal function can only be run from the CLI or the Convex dashboard, never from the browser:

```bash
npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
```

**Optional: load demo data**, so the board isn't empty. This adds three demo neighbours, six tools, a request waiting for your answer, a tool you're borrowing, and one overdue loan for the reminders workflow:

```bash
npx convex run seed:demo '{"yourEmail":"you@example.com"}'
npx convex run seed:clear        # removes only the demo data
```

### 5. n8n

```bash
cp n8n/.env.example n8n/.env
```

Fill in `n8n/.env`:

| Variable | Value |
|---|---|
| `N8N_ENCRYPTION_KEY` | `openssl rand -hex 32` |
| `N8N_WEBHOOK_URL` | your public tunnel URL, e.g. `https://abc.trycloudflare.com/` |
| `LENDLOOP_CONVEX_SITE_URL` | your Convex **`.convex.site`** URL (HTTP actions, not `.convex.cloud`) |
| `LENDLOOP_TO_N8N_SECRET` | the same value you set on Convex (`npx convex env list`) |
| `N8N_TO_LENDLOOP_SECRET` | the same value you set on Convex |

Start n8n and import the workflows:

```bash
docker compose up -d
docker compose exec n8n n8n import:workflow --separate --input=/workflows
```

Open http://localhost:5678, create the owner account, and **publish (activate)** all three `LendLoop - …` workflows. The two main workflows already name `LendLoop - Error handler` as their error workflow.

Check the n8n side on its own:

```bash
LENDLOOP_TO_N8N_SECRET=<value> npm run n8n:test-event        # 200 {"result":"sent"}
# same eventId twice -> {"result":"duplicate"}; wrong secret -> 401
```

To test the overdue reminders without waiting a day, open the workflow and run it with the **Run now (for testing)** trigger.

### Environment variables at a glance

| Where | Variable | Used for |
|---|---|---|
| `.env.local` | `NEXT_PUBLIC_CONVEX_URL` | Browser → Convex |
| `.env.local` | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Clerk |
| Convex env | `CLERK_JWT_ISSUER_DOMAIN` | Convex trusts Clerk tokens |
| Convex env | `N8N_LOAN_EVENTS_WEBHOOK_URL` | Where to send loan events |
| Convex env + n8n env | `LENDLOOP_TO_N8N_SECRET` | Signs Convex → n8n |
| Convex env + n8n env | `N8N_TO_LENDLOOP_SECRET` | Signs n8n → Convex |
| n8n env | `LENDLOOP_CONVEX_SITE_URL` | Where n8n calls Convex |

No secret is ever written in code or in the workflow JSON. The Code nodes read them from `$env`.

---

## Roles and rules

Every rule below is enforced **inside the Convex function** ([`convex/lib/auth.ts`](convex/lib/auth.ts) helpers, called first in every function). The UI hiding a button is a convenience, not the protection.

| Action | user | admin |
|---|---|---|
| Create a listing | ✅ | ✅ |
| Edit a listing | own only | own only |
| Delete / remove a listing | own only (not while lent out) | **any** |
| Request to borrow | ✅ (not own tool, not past dates, max 30 days, no overlap with an approved loan) | ✅ |
| Approve / decline a request | owner of the tool only | owner of the tool only |
| See the other person's email | only the owner and borrower of an **approved** loan | ❌ (not needed for moderation) |
| Cancel a request | the borrower, while still waiting | the borrower |
| Mark returned | owner of the tool | **any loan** |
| View all loans / all users / automation failures | ❌ | ✅ |
| Mark a Trusted Lender | ❌ | ✅ |
| Become admin | ❌ (no public function can change a role) | via CLI/dashboard only (`users:setRole` is `internalMutation`) |

More details:

- **Approving is atomic.** Convex mutations are serialisable transactions, so two approvals for overlapping dates can't both succeed. When one request is approved, the other overlapping requests are declined automatically, and those borrowers are notified.
- **Admins moderate but don't impersonate.** An admin can remove anyone's listing and close any loan, but can't approve requests or edit other people's listings.

---

## Security decisions

| Risk | What LendLoop does |
|---|---|
| Someone calls Convex functions directly, skipping the UI | Every public function checks identity and role on the server. Admin functions call `assertAdmin()`. Role changes are `internal` only. Covered by tests. |
| Forged or replayed webhook calls (either direction) | HMAC-SHA256 over `timestamp.METHOD.path.body`, with a separate secret per direction. Requests older than 5 minutes are rejected. Signatures are compared in constant time. One generic `401` for every failure, so callers can't probe what was wrong. |
| A signature reused on another endpoint | Method and path are part of what's signed. |
| n8n signature check broken by JSON re-formatting | n8n verifies against the **raw request body** (Webhook "Raw Body" option), not re-serialised JSON. |
| Duplicate notifications or reminders on retry | Convex → n8n: each event has an `eventId` and n8n skips IDs it already sent. n8n → Convex: write-backs carry an `idempotencyKey` (`reminder:<loanId>:<day>`), stored once even if the call is repeated. A key from a different loan is refused (`409`). |
| Silent failures | Convex tries delivery up to 4 times (retries after 30 s, 2 min, 10 min) and then marks the event `failed`. n8n HTTP nodes retry 3 times, and then the error workflow reports to Convex. Admins see every failure on `/admin`, and borrowers and owners see the status on each loan. |
| Secrets in the repo | Only `.env.example` files are committed. Secrets live in Convex env vars and `n8n/.env` (git-ignored). Exported workflows contain no secrets and no execution data. |
| Oversized or malformed input | Body limit of 10 KB on HTTP endpoints, shape checks on every field, loan IDs normalised with `db.normalizeId` before use, and text length limits on listings. |
| Leaking internals in error messages | The UI only shows messages from errors we wrote (`ConvexError`). Anything else becomes "Something went wrong". |
| Unauthenticated page access | Clerk middleware (`src/proxy.ts`) protects every page except `/`. That's only for user experience: the data rules live in Convex. |

---

## Data minimisation

The brief asked for "only the fields it needs", and the app applies that everywhere:

- **Public page:** tool `name` and `category` only. No owner, no description, no IDs.
- **Browse page:** owner **display name** and Trusted badge, never their email.
- **Contact details only when needed:** the owner and the borrower see each other's email **only while a loan is approved**, so they can arrange pickup. Not before approval, not after return, not to a declined borrower, and not to admins.
- **`users.me`:** no email. The UI never displays it, so it never receives it.
- **Convex → n8n payload:** the recipient's name and email, the other person's **name only**, tool name and dates. Left out on purpose: the other person's email, user IDs, roles, the tool's description and condition.
- **Overdue list for n8n:** the borrower's name and email and the owner's name. The owner's email is never sent.
- **Error reports:** workflow name, execution ID and error message. No item data.
- **Rejected webhooks are never logged with their body.**
- Display names fall back to the part of the email before `@`, never the full address.

---

## The n8n integration

### Convex → n8n: loan events

```
loans.request / decide / cancel / markReturned / tools.remove
  └─ queueLoanNotification()            (same transaction as the loan change)
       ├─ automationEvents: { status: "pending" }
       └─ scheduler.runAfter(0, automation.deliver)
            └─ POST N8N_LOAN_EVENTS_WEBHOOK_URL   (signed, Idempotency-Key: eventId)
                 ├─ 2xx  → status "sent"
                 └─ else → retry 30 s / 2 min / 10 min → status "failed"
```

| Event | Sent to |
|---|---|
| `loan.requested`, `loan.cancelled` | tool owner |
| `loan.approved`, `loan.declined`, `loan.withdrawn` (listing removed), `loan.returned` | borrower |

Workflow: **Webhook (raw body)** → **Verify signature** → valid? (no → **401**) → new event? (no → **200 duplicate**) → **Build message** → **Send (logged mock)** → **Remember event** → **200**. If any node throws, the webhook answers 500, Convex retries, and the error workflow reports it.

### n8n → Convex: overdue reminders

```
Every day 09:00 (or "Run now")
  → Sign request → GET /n8n/overdue-loans           (retry ×3)
  → one item per loan
  → Send reminder (logged mock)                      (a failure becomes status "failed", not a crash)
  → Sign write-back → POST /n8n/reminder-status     (retry ×3, idempotent)
```

A loan drops off the overdue list once today's reminder is recorded as `sent`, so running the workflow twice in one day doesn't remind anyone twice.

### Signing scheme (both directions)

```
X-LendLoop-Timestamp: <unix seconds>
X-LendLoop-Signature: hex( HMAC-SHA256( secret, "<timestamp>.<METHOD>.<path>.<raw body>" ) )
```

Implemented once in [`convex/lib/signing.ts`](convex/lib/signing.ts), and mirrored in the n8n Code nodes with Node's `crypto`.

**Verified end to end:** the exported workflows were imported into n8n 2.50 and run against a stand-in for the Convex endpoints that used the real `convex/lib/signing.ts`. Results: valid signature → 200 sent, same event again → 200 duplicate, wrong secret → 401, reminder run twice → still 2 records, failed run → error workflow called.

---

## Tests

```bash
npm test          # 25 tests: Convex functions run in memory with convex-test
npm run typecheck
npm run lint
```

- [`tests/access-control.test.ts`](tests/access-control.test.ts) calls the functions the way a hand-crafted request would. It checks that the public list has only name and category, that strangers and borrowers can't approve, that users can't edit or delete others' tools, that admin-only functions refuse users, that owner emails never leak, and the overlap and auto-decline rules.
- [`tests/automation.test.ts`](tests/automation.test.ts) covers the signature checks (tampering, wrong secret, wrong path, stale timestamp), a signed and minimal payload to n8n, retry-then-`failed`, 401 on unsigned calls, idempotent write-backs, key/loan mismatch, and failure reports stored once.

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs lint, typecheck, tests and build on every push.

---

## What I'd change for production

**Security and compliance**
- Move notification secrets and the SMTP/Slack keys into **n8n Credentials** or a secret manager (AWS Secrets Manager, Doppler), and support **two active signing secrets** during rotation.
- Put the n8n editor behind SSO or a VPN. Expose only `/webhook/*` publicly, behind a reverse proxy with TLS and rate limits.
- Require MFA for admins. Manage admin roles through Clerk organisation roles or metadata synced by a Clerk webhook, with an **audit log table** for every admin action (who removed what, and when).
- Add rate limiting on request creation (e.g. `convex-helpers` rate limiter) to stop spam requests.
- For a healthcare setting: a BAA with every vendor that touches personal data, a retention policy (e.g. delete `automationEvents` after 90 days), and access logging on admin views.

**Reliability and scale**
- n8n: Postgres instead of SQLite, queue mode with Redis and workers, external task runners, pinned versions, and backups.
- Keep the "already sent" list in a database (or check against Convex) instead of n8n static data, which is per-workflow and best-effort.
- Paginate lists (`.paginate()`) instead of `take(200)`, and store each tool's current loan on the tool row to avoid one lookup per tool.
- Let each neighbourhood set its own time zone. Dates are UTC calendar days today.

**Product and observability**
- Real email (Resend/SES) or Slack, with unsubscribe and notification preferences.
- Sentry on the frontend, a Convex log stream to Datadog, and an alert when any `automationEvents` row becomes `failed`.
- Playwright end-to-end tests of the main flows, and separate dev, staging and prod Convex deployments.

---

## Project structure

```
convex/
  schema.ts            tables, indexes, allowed values
  lib/auth.ts          getCurrentUser / requireUser / assertAdmin  <- RBAC
  lib/dates.ts         date validation and overlap rules
  lib/signing.ts       HMAC sign / verify (shared by both directions)
  users.ts             profile sync, admin: people & trusted lenders, internal setRole
  tools.ts             public list, browse, CRUD with ownership checks
  loans.ts             request / decide / cancel / markReturned + views
  automation.ts        notification queue, delivery + retries, reminder & failure records
  http.ts              signed endpoints for n8n
src/
  proxy.ts             Clerk route protection
  app/                 pages: / · /tools · /my-listings · /my-requests · /incoming · /admin
  components/          header, loan card (with automation history), UI parts
n8n/workflows/         exported workflows (import these)
docker-compose.yml     self-hosted n8n
scripts/               send a signed test event to n8n
tests/                 convex-test suites
```
