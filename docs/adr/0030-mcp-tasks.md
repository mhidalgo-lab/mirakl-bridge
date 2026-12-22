# ADR-0030: MCP Tasks for long-running work (Phase 8, experimental)

- Status: accepted
- Date: 2026-12-22

## Context

An offer export or a composite report can take longer than a client is willing to wait for one `tools/call`. P8-10
asked for MCP Tasks "with status notifications" and a switch. The MCP TypeScript SDK 2.6.0 has the Tasks extension
(`io.modelcontextprotocol/tasks`) as an experimental API: a server answers `tools/call` with a task handle and the
client polls `tasks/get`, or calls `tasks/cancel`. It exists only on protocol revision 2026-07-28 and only for a request
that declares the extension. There is no `tasks/list`, and **the SDK does not implement status notifications**
(`notifications/tasks` over `subscriptions/listen`): the protocol offers, in practice, a `statusMessage` read by polling.

The asynchronous offer export of Mirakl (OF52, OF53) starts with a POST, which is not one of the operations of ADR-0024:
it is still not used. A task runs the same GET requests as the plain call, in the background.

## Decision

**Setting.** `MB_TASKS` (default false), on stdio and on `serve`. Experimental: the SDK API it uses may change in a
minor release. With it off, or for a client that does not declare the extension, everything is as before.

**The Worker does not offer Tasks** and refuses `MB_TASKS` with a message. After a response, a Worker may run for 30
seconds more (`ctx.waitUntil`), then the work is cancelled with no chance to record it, and no heartbeat can be relied
on. Queues or Workflows could carry the work, but they are a different design with their own bindings and costs.

**Task-capable tools**, a fixed list (`TASK_TOOLS` in core): `list_offers`, `report_import_triage`,
`report_orders_at_risk`, `report_shop_health`, `report_what_changed`. Never a write tool. For a declaring client every
call of these is a task, short ones included. Arguments that do not fit the schema are refused at once, with no task.
Status messages are fixed text and numbers ("Reading from Mirakl: 3 upstream request(s) so far, at most 20.").
A tool error is a `completed` task whose result has `isError`; `failed` means the work did not finish.

**Limits** (constants, not settings): at most 3 running tasks per person and 8 per process, 20 unexpired tasks per
person, 5 minutes of work, 15 minutes from creation until the task and its result are gone, a result of at most 1 MiB.
Polling hint 5 seconds. A cancelled task counts against the
running caps of its process until its work has stopped, and its waits for the credential's request slot and for the
shared gate end at once. Over a cap the call answers `MB_RATE_LIMITED` and nothing runs. The call budget, the output
caps, the shop scope and the upstream gate apply as for a plain call.

**stdio** uses the SDK's in-memory store. Tasks end with the process; closing the pipe stops the work.

**`serve`** keeps records in our storage (`tasks`, migration 7), so any process on the database answers `tasks/get` and
`tasks/cancel`. The work runs in the process that took the call.

- *Compare-and-swap.* Every status change is one UPDATE guarded on `status = 'working'`: terminal states are final, and
  of a cancel and a completion, or two completions, exactly one wins.
- *Lease.* A running task renews a 15 second lease every 2 seconds. A lease that lapsed means the process died: the
  next `tasks/get` records the task as failed, and a late completion is refused. Shutdown stops running tasks and
  records them as failed.
- *Binding.* A task belongs to the person, the token (for OAuth, the device), the grant, the workspace and a hash of
  what the caller could reach (role, instance, credential, shop list, data switches, tools). Each `tasks/*` request
  authenticates and resolves access as any request does, and reads only a task matching all of them. Unknown, foreign,
  expired and out-of-scope ids get the same answer ("Task not found").
- *Revocation during a run.* Each renewal checks, in the same statement, that the token is live, the user enabled, the
  grant present and the credential the task started with still in use with the same secret (a re-wrap by key rotation
  keeps it); otherwise the work is aborted and the task failed. Work outlives a revocation by at most one
  renewal (2 seconds), or 15 seconds if storage cannot be reached. A result is stored only while the access holds. A
  grant that was narrowed, not removed, does not stop running work; its result cannot be read.
- *Results at rest* are sealed with the master key (envelope encryption as for credentials, bound to the record).
  Expired rows are deleted when a task is created, every minute while `serve` runs (with `MB_TASKS` off too), and by
  the ordinary purge; a stopped server deletes nothing until it starts again. Erasing a person or deleting a workspace
  deletes their rows at once. Never exported. Key rotation does not re-wrap them: after the previous key is removed, a result sealed with it
  reads as failed, and it would have expired within 15 minutes anyway.
- *Pass-through workspaces* get no tasks: the caller's key is not kept beyond the request.

**Accounting.** One audit row when a task is created (`tasks.create.<tool>`), the ordinary row of the tool call when its
work ends, `tasks.cancel.<tool>` on a cancel, `tasks.lost.<tool>` when a lapsed lease is found. A quota (ADR-0028) is
charged once, at the call, and settled when the work ends. `tasks/*` requests are not tool calls; they count in the
per-device and per-person request limits like any other request, so polling cannot bypass them (3 tasks polled every
5 seconds are 36 of a device's 120 requests a minute).

## Consequences

- A client that declares the extension must follow the task; the SDK client and the MCP Inspector do.
- Each `serve` process with tasks writes one row update per running task every 2 seconds (at most 8).
- A process that dies loses its work; nothing retries it. The quota reservation of that call stays (ADR-0028).
- The extension advertises itself in `server/discover` when the setting is on; tools are not marked individually,
  because the protocol has no such mark.
