Subject: Quick idea for {{businessName}}

<!--
This is the default pi-outreach email template.

How to customize:
  - The first line starting with "Subject:" becomes the draft subject.
  - Everything after it is the email body.
  - Available placeholders: {{businessName}}, {{senderName}}, {{offerSummary}}.
  - Placeholders that cannot be resolved are left visible in the draft so you
    can spot and fill them in during review.
  - Point the OUTREACH_TEMPLATE env var at your own file, drop an
    outreach-template.md into your working directory, or pass template_path
    to the outreach_draft tool.
  - HTML comments like this one are stripped before the template is used.
-->

Hi {{businessName}} team,

I came across your business and was impressed by what you do. I work with
local businesses like yours and believe there is a real opportunity to help.

{{offerSummary}}

If this sounds interesting, I'd love to hear back — happy to share more
details whenever suits you.

Best regards,
{{senderName}}
