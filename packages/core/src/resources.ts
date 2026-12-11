// SPDX-License-Identifier: Apache-2.0
// Static reference resources: our own text, the same for every caller, no upstream data.
import { STATE_MEANING } from './mirakl/normalize.ts';

export interface StaticResource {
  readonly id: string;
  readonly uri: string;
  readonly title: string;
  readonly description: string;
  readonly mimeType: 'text/markdown';
  readonly text: string;
}

const stateTable = Object.entries(STATE_MEANING)
  .map(([state, meaning]) => `| \`${state}\` | ${meaning} |`)
  .join('\n');

const ORDER_GUIDE = `# Mirakl orders: ids, states and roles

## Ids

- A **commercial id** is the customer's purchase. Mirakl splits it into one **order** per seller (shop).
- An **order id** is one seller's part, usually the commercial id with a suffix (\`ORD-1001-A\`, \`ORD-1001-B\`).
- Each order has **lines** (one per offer bought). Line states can differ from the order state.

## Order and line states

| State | Meaning |
|---|---|
${stateTable}

The usual path is \`STAGING\` → \`WAITING_ACCEPTANCE\` → \`WAITING_DEBIT\` → \`WAITING_DEBIT_PAYMENT\` → \`SHIPPING\` → \`SHIPPED\` → \`RECEIVED\` → \`CLOSED\`. Instances skip steps they do not use (for example staging, or debit when payment is captured elsewhere).

## Who acts when

- **Seller**: accepts or refuses lines, ships, answers incidents.
- **Operator system**: validates staged orders, requests and confirms the customer debit, refunds.
- **Customer**: receives, opens incidents.

## Roles

An **operator** credential sees every shop's orders and can filter by commercial id, shop and product SKU. A **seller** credential only sees its own shop. \`whoami\` shows which one a connection uses.
`;

export const RESOURCES: readonly StaticResource[] = Object.freeze([
  {
    id: 'orders-reference',
    uri: 'mirakl-bridge://reference/orders',
    title: 'Orders reference',
    description: 'Order ids versus commercial ids, order and line states, and who acts in each state.',
    mimeType: 'text/markdown',
    text: ORDER_GUIDE,
  },
]);
