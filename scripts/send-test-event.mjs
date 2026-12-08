// Sends one signed, fake "loan.requested" event to your n8n webhook, the
// same way Convex does. Lets you test the n8n side without the app.
//
//   LENDLOOP_TO_N8N_SECRET=... node scripts/send-test-event.mjs [webhookUrl] [eventId]
//
// Run it twice with the same eventId: the second answer is "duplicate".
import { createHmac } from "node:crypto";

const url = process.argv[2] ?? "http://localhost:5678/webhook/lendloop-loan-events";
const eventId = process.argv[3] ?? `test-${Date.now()}`;
const secret = process.env.LENDLOOP_TO_N8N_SECRET;
if (!secret) {
  console.error("Set LENDLOOP_TO_N8N_SECRET first (same value as in n8n/.env).");
  process.exit(1);
}

const body = JSON.stringify({
  eventId,
  eventType: "loan.requested",
  occurredAt: new Date().toISOString(),
  loanId: "test-loan",
  toolName: "Cordless drill",
  startDate: "2026-12-20",
  endDate: "2026-12-22",
  recipient: { name: "Test Owner", email: "owner@example.com" },
  otherPersonName: "Test Borrower",
});

const timestamp = String(Math.floor(Date.now() / 1000));
const path = new URL(url).pathname;
const signature = createHmac("sha256", secret).update(`${timestamp}.POST.${path}.${body}`).digest("hex");

const response = await fetch(url, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-LendLoop-Timestamp": timestamp,
    "X-LendLoop-Signature": signature,
  },
  body,
});
console.log(response.status, await response.text());
