// SPDX-License-Identifier: Apache-2.0
// whoami explains the write pipeline to the person (ADR-0024) without any upstream request of its own.
import { describe, expect, it } from 'vitest';
import { setup } from './write-helpers.ts';

describe('whoami: writes', () => {
  it('says nothing about approvals while writes are off', async () => {
    const s = await setup({ writes: false });
    const r = await s.call({ probe: false }, 'whoami');
    expect(r.isError, r.text).toBe(false);
    expect(r.text).not.toContain('Writes are on');
    expect(r.structured).not.toHaveProperty('writes');
    expect(r.text).toContain('Read-only.');
  });

  it('tells a client that can elicit that it will be asked, with the allowance left', async () => {
    const s = await setup({ dailyLimit: 7 });
    const r = await s.call({ probe: false }, 'whoami');
    expect(r.text).toContain('experimental and unverified');
    expect(r.text).toContain('This client can ask you to confirm');
    expect(r.text).toContain('7 for you');
    expect(r.structured?.['writes']).toEqual({
      on: true,
      experimental: true,
      approvalPolicy: 'client',
      approval: 'client',
      remainingToday: 7,
    });
    expect(s.fake.requests).toHaveLength(0);
  });

  it('warns a client that cannot elicit when there is no approval page', async () => {
    const s = await setup({ elicitation: false });
    const r = await s.call({ probe: false }, 'whoami');
    expect(r.text).toContain('write tools will refuse');
    expect(r.text).toContain('supports MCP elicitation');
    expect(r.structured?.['writes']).toMatchObject({ approval: 'unavailable' });
  });

  it('points a client that cannot elicit at the panel page when there is one', async () => {
    const s = await setup({ elicitation: false, panel: true });
    const r = await s.call({ probe: false }, 'whoami');
    expect(r.text).toContain('panel page');
    expect(r.structured?.['writes']).toMatchObject({ approval: 'panel' });
  });

  it('sends approvals to the panel under the panel policy', async () => {
    const s = await setup({ policy: 'panel', panel: true });
    const r = await s.call({ probe: false }, 'whoami');
    expect(r.structured?.['writes']).toMatchObject({ approval: 'panel' });
  });
});
