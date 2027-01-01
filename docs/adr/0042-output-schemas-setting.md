# ADR-0042: A setting sends the output schemas to clients

- Status: accepted
- Date: 2027-01-01
- Amends: ADR-0041

## Context

ADR-0041 declares an output schema for every tool and keeps it out of `tools/list`, because of the size of the list.
Some clients and programs do use these schemas: to generate types, or to check results. The owner decided on 2027-01-01
to offer them behind a setting.

## Decision

- `MB_OUTPUT_SCHEMAS` (default `false`) on stdio, `serve` and the Worker. It is one switch for the deployment: no
  workspace, grant or token setting. With it on, every tool in `tools/list` has its `outputSchema`, write tools included
  where they are served. Off, the list is what it was.
- The list with the schemas has its own size budget, in a test: 75,000 bytes for the read tools.
- The server still does not check its results against the schemas: a gap must not turn a good answer into an error. A
  client may check them. A test runs every read tool through the SDK client, which does.
- The public catalogue (ADR-0032) never carries them: its answer is the same for every deployment.

## Consequences

One more name in the public contract. Someone who turns it on pays with context in clients that show the whole list to the
model. A client that checks results will refuse one that a schema describes wrongly, which off it would have accepted.
