---
id: P6-02
title: Messages: list_threads, get_thread
status: todo
priority: high
depends: [P6-01]
adr: [0008, 0013]
---

## Scope

Customer, seller and operator conversations on orders and offers. Message bodies are upstream text (envelope); customer identity follows the customer-data switch.

## Acceptance

- [ ] Hostile tests cover message bodies and attachment names
- [ ] Attachments listed, never downloaded in this phase
