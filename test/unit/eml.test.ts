import { test } from "node:test";
import assert from "node:assert/strict";
import { toEml } from "../../src/output/eml.ts";
import type { Business, PersonalizedEmail } from "../../src/types.ts";

const business: Business = {
  placeId: "p1",
  name: "Alpha Plumbing",
  address: "1 Test St",
  types: ["plumber"],
  reviewSnippets: [],
};

const email: PersonalizedEmail = {
  subject: "Quick idea",
  bodyText: "Line one\nLine two",
  personalized: true,
};

test("eml has Subject/Date headers, CRLF endings, and the body", () => {
  const eml = toEml(email, business, { date: new Date("2025-01-02T03:04:05Z") });
  assert.ok(eml.startsWith("Subject: Quick idea\r\n"));
  assert.ok(eml.includes("Date: Thu, 02 Jan 2025 03:04:05 GMT\r\n"));
  assert.ok(eml.includes("Content-Type: text/plain; charset=utf-8\r\n"));
  assert.ok(eml.includes("X-Pi-Outreach-Business: Alpha Plumbing\r\n"));
  assert.ok(eml.includes("X-Pi-Outreach-Personalized: yes\r\n"));
  assert.ok(eml.includes("\r\n\r\nLine one\r\nLine two\r\n"));
  // strictly CRLF: no bare \n anywhere
  assert.ok(!eml.replace(/\r\n/g, "").includes("\n"));
});

test("To header appears only when a contact address exists", () => {
  const withTo = toEml(email, business, { to: "info@alpha.example" });
  assert.ok(withTo.includes("To: info@alpha.example\r\n"));
  const withoutTo = toEml(email, business, {});
  assert.ok(!withoutTo.includes("To:"));
});

test("header values are sanitized against CRLF injection", () => {
  const sneaky: PersonalizedEmail = { ...email, subject: "Hi\r\nBcc: x@y.z" };
  const eml = toEml(sneaky, business, {});
  assert.ok(eml.startsWith("Subject: Hi Bcc: x@y.z\r\n"));
});
