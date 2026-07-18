import type { Business, PersonalizedEmail } from "../types.ts";

/**
 * Serialize a personalized email to an RFC 5322-ish .eml file (CRLF, UTF-8)
 * sufficient for double-click open in Outlook.
 */

function sanitizeHeader(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export interface EmlOptions {
  date?: Date;
  to?: string;
}

export function toEml(email: PersonalizedEmail, business: Business, opts: EmlOptions = {}): string {
  const date = opts.date ?? new Date();
  const lines: string[] = [
    `Subject: ${sanitizeHeader(email.subject)}`,
    `Date: ${date.toUTCString()}`,
  ];
  if (opts.to) lines.push(`To: ${sanitizeHeader(opts.to)}`);
  lines.push(
    `X-Pi-Outreach-Business: ${sanitizeHeader(business.name)}`,
    `X-Pi-Outreach-Personalized: ${email.personalized ? "yes" : "no"}`,
    "X-Unsent: 1",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    ...email.bodyText.split(/\r?\n/),
  );
  return `${lines.join("\r\n")}\r\n`;
}
