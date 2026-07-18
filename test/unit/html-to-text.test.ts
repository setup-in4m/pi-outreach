import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeEntities, htmlToText } from "../../src/enrich/html-to-text.ts";

test("decodes common entities", () => {
  assert.equal(
    decodeEntities("Fish &amp; Chips &lt;fresh&gt; &quot;daily&quot; &#39;yum&#39;&nbsp;here"),
    "Fish & Chips <fresh> \"daily\" 'yum' here",
  );
  assert.equal(decodeEntities("caf&#233;"), "café");
});

test("strips script/style/noscript/svg blocks and comments", () => {
  const html = `
    <html><head>
      <script>var secret = "no";</script>
      <style>.x { color: red; }</style>
    </head><body>
      <!-- hidden comment -->
      <noscript>enable js</noscript>
      <svg><path d="M0 0"/></svg>
      <p>Visible text</p>
    </body></html>`;
  const { text } = htmlToText(html);
  assert.equal(text, "Visible text");
  assert.ok(!text.includes("secret"));
  assert.ok(!text.includes("color"));
  assert.ok(!text.includes("hidden"));
  assert.ok(!text.includes("enable js"));
});

test("extracts title and meta description separately", () => {
  const html =
    '<html><head><title> Alpha Plumbing &amp; Gas </title>' +
    '<meta name="description" content="Best plumbers &amp; gasfitters"></head>' +
    "<body>Body content</body></html>";
  const result = htmlToText(html);
  assert.equal(result.title, "Alpha Plumbing & Gas");
  assert.equal(result.metaDescription, "Best plumbers & gasfitters");
  assert.equal(result.text, "Alpha Plumbing & Gas Body content");
});

test("collapses whitespace", () => {
  const { text } = htmlToText("<p>one</p>\n\n  <p>two\t\tthree</p>");
  assert.equal(text, "one two three");
});

test("caps text at 8000 chars", () => {
  const html = `<body>${"word ".repeat(5000)}</body>`;
  const { text } = htmlToText(html);
  assert.equal(text.length, 8000);
});
