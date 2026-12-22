---
id: P8-02
title: Deep links to the Mirakl back office
status: doing
priority: medium
depends: [P6-20]
adr: [0026]
---

## Scope

Links to the order, offer, shop and import in the operator or seller back office, built from the instance URL.

## Acceptance

- [ ] Link patterns verified on a real instance; kept under the output cap

## Result

Built (ADR-0026): configured path templates for order, offer, shop and product or offer import, off by default, in
single-record answers only, so lists lose no row. **Open:** no pattern is verified. None is built in, because no public
source states the back-office paths and no instance was available. The acceptance item stays unticked until someone
with a real operator and seller instance records working templates.
