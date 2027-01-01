# ADR-0041: Output schemas are declared and tested, and not sent to clients

- Status: accepted
- Date: 2027-01-01
- Amends: ADR-0035 (how result fields are recorded)
- Amended by: ADR-0042 (a setting sends the schemas)

## Context

ADR-0035 freezes the field names of `structuredContent`, but its snapshot read them from fixture calls. Fields those
calls never produce were not guarded, nor were the results of write tools. `ToolDefinition` had an `outputSchema` that
no tool set.

MCP lets a server send an `outputSchema` with each tool. Clients receive `tools/list` in every session, and many put it
in the model's context, so its size is a budget that only the owner raises (40,000 bytes for the read tools).
Measured with every schema in it, the list grew from under 40,000 to 68,040 bytes. A client that checks results against
an advertised schema also turns any gap in that schema into a failed call.

## Decision

- Every tool declares its `outputSchema` in `packages/core/src/tools/output-schemas.ts`. The seven write tools share one.
- Schemas are **open**: other fields are allowed, so adding one never breaks a client. A field is required only when
  every result has it. What Mirakl may leave out is optional. States, codes and statuses are text, not enumerations.
- `shop_name` can match several shops. The result then has `ambiguous` and the shops to choose from, and nothing else
  was read. So for a tool with that argument only `connection` is required.
- The public contract lists result fields from these schemas: one line per field and type, with `optional` where a
  client must expect its absence. A field that goes, loses a type or becomes optional shows as a removed line. Write
  tools are listed as experimental, as before.
- The test harness compares every successful result of the core tests, the fuzzing and the write tests with the
  *closed* form of the schema: a field that is missing from the schema fails a test.
- Schemas are **not** sent in `tools/list`, and a result is not checked against them at run time. Sending them needs a
  larger budget, which is the owner's decision ([phase 9 decisions](../pending-decisions/phase-9.md)).

## Consequences

A new result field needs a line in the schema, and the contract file changes with it. Programs that read results find
the fields in `docs/reference/contract.txt`. The shape of results did not change. What the schemas do not cover is
unchanged: errors, and the content of `_meta`.
