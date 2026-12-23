<!-- SPDX-License-Identifier: Apache-2.0 -->
# mirakl-bridge

An MCP server that lets AI assistants read a Mirakl marketplace: find orders and explain why an order is stuck,
follow shipments, compare seller offers, read the operator's catalog model and find out why a product import failed.

::: warning Unofficial
mirakl-bridge is an independent open-source project. It is not affiliated with, endorsed by or supported by Mirakl.
See the [notice](https://github.com/mhidalgo-lab/mirakl-bridge/blob/main/NOTICE).
:::

This site documents version **%VERSION%**. It is built from `main`: pages of the documentation, tool pages and command
pages say when they may be newer than that release.

**Read-only by default.** It only reads: it cannot accept, ship, refund, cancel, import or change anything unless
experimental writes are switched on.

## Quick start

%QUICK_START%

## Where to go

- [Guides](./guide/index.md): connect a client, configure it, run a team server.
- [Tools](./tools/index.md): every tool, its arguments, roles and cost.
- [Command line](./cli/index.md): every command of `mirakl-bridge`.
- [Security](./security/index.md): the threat model and the security inventories.
- [Decisions](./adr/index.md): why it is built this way.
- [Source on GitHub](https://github.com/mhidalgo-lab/mirakl-bridge) and the
  [package on npm](https://www.npmjs.com/package/mirakl-bridge).

## Experimental

These are off by default and were never checked in the real products they are made for:

| Feature | Read |
|---|---|
| Writes | [Configuration](./guide/configuration.md#writes-experimental) |
| MCP Tasks | [Configuration](./guide/configuration.md#tasks-experimental) |
| MCP Apps views | [Configuration](./guide/configuration.md#views-mcp-apps) |
| Back-office links | [Configuration](./guide/configuration.md#back-office-links) |
