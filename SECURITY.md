# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's **Report a vulnerability** button on the repository's
Security tab (private vulnerability reporting). Do not open a public issue.

Include what you found, how to reproduce it and what an attacker could do with it. You will get an answer within
7 days. Fixes for confirmed issues are released as soon as they are ready, with credit if you want it.

## Supported versions

Only the latest released version receives security fixes while the project is below 1.0.

## Scope

In scope: the `mirakl-bridge` npm package and everything in this repository, in particular:

- leaking a configured API key, token or OAuth client secret (logs, tool output, errors, client snippets);
- marketplace text (orders, offers, shops, import reports) escaping the `<untrusted-data>` envelope or forging its
  markers;
- requests to hosts other than the configured instance and the Mirakl authentication server (SSRF), or following
  redirects;
- any tool call that writes to the marketplace (every v1 tool is read-only);
- unbounded upstream requests, memory or output from one tool call.
- the team server (`mirakl-bridge serve`): reading a stored Mirakl secret or the master key, using one person's or
  workspace's token, grant or data for another, getting past a shop list or the customer-data and accounting switches,
  authentication or role bypass in the admin API, token guessing or replay beyond what the
  [threat model](docs/THREAT_MODEL.md) records, Host or Origin check bypass, and instance URLs that make the server call
  an address it should not.

Out of scope: Mirakl's services themselves (report those to Mirakl), and findings that need control of the user's
MCP client configuration or machine.

The threat model is in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
