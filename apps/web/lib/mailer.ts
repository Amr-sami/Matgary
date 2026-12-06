import nodemailer, { type Transporter } from "nodemailer";
import { bump } from "@/lib/it/telemetry";
import { logger } from "./logger";

// Tiny SMTP wrapper. Production points SMTP_* at any provider (Resend SMTP,
// Mailgun, AWS SES, Brevo — all work). In dev with no SMTP_HOST configured
// we fall back to logging the email so flows are testable without an inbox.
//
// We never throw inside send() — a failed welcome email shouldn't tank a
// signup. Callers that DO need delivery (password reset) should check the
// boolean return.

interface SendInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Where "Reply" goes (e.g. the customer, for support messages). */
  replyTo?: string;
  /** Files to attach (e.g. a report PDF). */
  attachments?: Array<{ filename: string; content: Uint8Array | Buffer; contentType?: string }>;
}

let cachedTransport: Transporter | null | undefined;

function getTransport(): Transporter | null {
  if (cachedTransport !== undefined) return cachedTransport;
  const host = process.env.SMTP_HOST;
  if (!host) {
    cachedTransport = null;
    return null;
  }
  cachedTransport = nodemailer.createTransport({
    host,
    port: Number(process.env.SMTP_PORT ?? 587),
    // Most providers require explicit TLS on port 465; STARTTLS on 587.
    secure: process.env.SMTP_SECURE === "1",
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" }
      : undefined,
    // Explicit ceilings (audit 2026-12, P1-6). nodemailer's defaults (2 min to
    // connect, 10 min of socket idle) let a stuck SMTP server hold a password
    // reset or support request open for minutes. Failures already surface
    // through each caller's existing error path.
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
  return cachedTransport;
}

export interface MailerSendResult {
  delivered: boolean;
  /** Reason the message wasn't actually delivered, when delivered=false. */
  reason?: "no_smtp_configured" | "send_failed";
  error?: string;
}

export async function sendMail(input: SendInput): Promise<MailerSendResult> {
  const transport = getTransport();
  const from =
    process.env.MAIL_FROM ?? "TheStoro <no-reply@thestoro.com>";

  if (!transport) {
    // Dev path — show the body in the server console so the operator can
    // copy/paste links during local testing without an SMTP server.
    console.log(
      `\n[mailer] (no SMTP_HOST set, logging instead)\nTo:      ${input.to}\nSubject: ${input.subject}\n${input.text}\n`,
    );
    return { delivered: false, reason: "no_smtp_configured" };
  }

  try {
    await transport.sendMail({
      from,
      to: input.to,
      subject: input.subject,
      text: input.text,
      html: input.html,
      replyTo: input.replyTo,
      attachments: input.attachments?.map((f) => ({
        filename: f.filename,
        content: Buffer.from(f.content),
        contentType: f.contentType,
      })),
    });
    void bump("mail.ok");
    return { delivered: true };
  } catch (err) {
    void bump("mail.err");
    logger.error({
      event: "mailer.send_failed",
      to: input.to,
      subject: input.subject,
      reason: err instanceof Error ? err.message : String(err),
    });
    return {
      delivered: false,
      reason: "send_failed",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
