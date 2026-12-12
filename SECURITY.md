# Security

## Reporting a vulnerability

Please report it privately, not in a public issue: open the repository's **Security** tab
and choose **Report a vulnerability**.

Say what is affected, how to reproduce it and what an attacker gains. Never include real
tokens, passwords, signed links or webhook URLs.

This is a small volunteer project. Expect an answer within a couple of weeks.

## Supported versions

Only the latest release, or `main` until the first release.

## What matters most here

Paparazzi takes image files from strangers and runs converters on them, so the most
useful reports concern:

- escaping the conversion sandbox, or giving it network access;
- reading or deleting another caller's uploads, jobs or outputs;
- using the API or the MCP endpoint without a valid key, token or signed link;
- forging or reusing a signed upload or download link;
- serving an output in a way that lets a browser run it (outputs are meant to be
  attachments with `nosniff`).

If you run your own copy: keep `JWT_SECRET` and `LINK_SIGNING_SECRET` private and
different from each other, set both through `void secret put` and never in a file you
commit, and keep your copy up to date.
