/**
 * Email module — sends transactional emails via Resend.
 *
 * Gracefully skips (logs a warning) if RESEND_API_KEY or EMAIL_FROM are not
 * configured, so the rest of the application is unaffected during initial setup.
 *
 * Required env vars:
 *   RESEND_API_KEY  — Resend API key (from https://resend.com)
 *   EMAIL_FROM      — "From" address, e.g. "Harpers Preserve HOA <noreply@yourdomain.com>"
 */

import { logger } from "./logger";

const RESEND_API = "https://api.resend.com/emails";

interface SendOptions {
  to: string;
  subject: string;
  html: string;
}

async function send(opts: SendOptions): Promise<void> {
  const apiKey = process.env["RESEND_API_KEY"];
  const from = process.env["EMAIL_FROM"] ?? "Harpers Preserve HOA <noreply@harperspreservehoa.com>";

  if (!apiKey) {
    logger.warn(
      { to: opts.to, subject: opts.subject },
      "email: RESEND_API_KEY not set — skipping email send",
    );
    return;
  }

  const res = await fetch(RESEND_API, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from, to: opts.to, subject: opts.subject, html: opts.html }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Resend API error ${res.status}: ${body}`);
  }

  logger.info({ to: opts.to, subject: opts.subject }, "email: sent");
}

function baseLayout(content: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f8fafc;font-family:system-ui,-apple-system,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px">
    <tr><td align="center">
      <table width="560" cellpadding="0" cellspacing="0" style="background:#fff;border-radius:8px;border:1px solid #e2e8f0;overflow:hidden">
        <tr>
          <td style="background:#b45309;padding:20px 32px">
            <p style="margin:0;color:#fff;font-size:18px;font-weight:600">🏡 Harpers Preserve HOA</p>
          </td>
        </tr>
        <tr>
          <td style="padding:32px">
            ${content}
          </td>
        </tr>
        <tr>
          <td style="padding:16px 32px;background:#f8fafc;border-top:1px solid #e2e8f0">
            <p style="margin:0;color:#94a3b8;font-size:12px">
              Harpers Preserve HOA · Community Access Management<br>
              This is an automated message. Please do not reply to this email.
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/** 30-day pre-expiry warning */
export async function sendLeaseExpiringSoonEmail(opts: {
  to: string;
  name: string;
  expiresAt: Date;
  daysUntilExpiry: number;
  renewalUrl: string;
}): Promise<void> {
  const dateStr = opts.expiresAt.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric",
  });
  await send({
    to: opts.to,
    subject: `Action required: Your lease expires in ${opts.daysUntilExpiry} days`,
    html: baseLayout(`
      <p style="margin:0 0 16px;font-size:16px;color:#1e293b">Hi ${opts.name},</p>
      <p style="margin:0 0 16px;color:#475569">
        Your lease agreement on file with Harpers Preserve HOA is set to expire on
        <strong>${dateStr}</strong> — in approximately <strong>${opts.daysUntilExpiry} days</strong>.
      </p>
      <p style="margin:0 0 24px;color:#475569">
        To keep your community access active, please submit your renewed lease document
        before the expiry date.
      </p>
      <table cellpadding="0" cellspacing="0">
        <tr>
          <td style="background:#b45309;border-radius:6px;padding:12px 24px">
            <a href="${opts.renewalUrl}" style="color:#fff;text-decoration:none;font-weight:600;font-size:15px">
              Submit Lease Renewal
            </a>
          </td>
        </tr>
      </table>
      <p style="margin:24px 0 0;color:#94a3b8;font-size:13px">
        If you have already submitted your renewal or have questions, please contact the HOA office.
      </p>
    `),
  });
}

/** Sent immediately after access is revoked */
export async function sendLeaseRevokedEmail(opts: {
  to: string;
  name: string;
  expiredOn: Date;
  renewalUrl: string;
}): Promise<void> {
  const dateStr = opts.expiredOn.toLocaleDateString("en-US", {
    month: "long", day: "numeric", year: "numeric",
  });
  await send({
    to: opts.to,
    subject: "Your community access has been suspended — lease expired",
    html: baseLayout(`
      <p style="margin:0 0 16px;font-size:16px;color:#1e293b">Hi ${opts.name},</p>
      <p style="margin:0 0 16px;color:#475569">
        Your community access (gate entry, pool, and amenities) has been
        <strong style="color:#dc2626">suspended</strong> because your lease agreement expired on
        <strong>${dateStr}</strong>.
      </p>
      <p style="margin:0 0 24px;color:#475569">
        To restore your access, please submit your renewed lease document for staff review.
        Access will be re-enabled once your renewal is approved.
      </p>
      <table cellpadding="0" cellspacing="0">
        <tr>
          <td style="background:#b45309;border-radius:6px;padding:12px 24px">
            <a href="${opts.renewalUrl}" style="color:#fff;text-decoration:none;font-weight:600;font-size:15px">
              Submit Lease Renewal
            </a>
          </td>
        </tr>
      </table>
      <p style="margin:24px 0 0;color:#94a3b8;font-size:13px">
        If you believe this is an error or have questions, please contact the HOA office immediately.
      </p>
    `),
  });
}

/** Sent after tenant submits a renewal */
export async function sendRenewalConfirmationEmail(opts: {
  to: string;
  name: string;
}): Promise<void> {
  await send({
    to: opts.to,
    subject: "Lease renewal received — under review",
    html: baseLayout(`
      <p style="margin:0 0 16px;font-size:16px;color:#1e293b">Hi ${opts.name},</p>
      <p style="margin:0 0 16px;color:#475569">
        We've received your lease renewal submission and it is now under review by HOA staff.
      </p>
      <p style="margin:0 0 24px;color:#475569">
        You'll hear from us once the review is complete. In the meantime, your current access
        status remains unchanged during the review period.
      </p>
      <p style="margin:0;color:#94a3b8;font-size:13px">
        If you have questions, please contact the HOA office.
      </p>
    `),
  });
}
