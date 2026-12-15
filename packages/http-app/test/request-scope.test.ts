// SPDX-License-Identifier: Apache-2.0
// P3-13: each request builds only what its one JSON-RPC method can reach. A caller must not be able to tell: errors
// keep their protocol code and message, and lists stay whole.

import { CORE_TOOLS, requestScopeOf } from '@mirakl-bridge/core';
import { describe, expect, it } from 'vitest';
import { harness } from './helpers.ts';

const rpc = async (
  text: string,
): Promise<{ result?: unknown; error?: { code: number; message: string } }> => {
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  return JSON.parse(data === undefined ? text : data.slice('data: '.length));
};

describe('request scope', () => {
  it('reads the method and, for tools/call, the tool name', () => {
    expect(
      requestScopeOf({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'whoami' } }),
    ).toEqual({
      method: 'tools/call',
      tool: 'whoami',
    });
    expect(requestScopeOf({ method: 'tools/call', params: { name: 7 } })).toEqual({ method: 'tools/call' });
    expect(requestScopeOf({ method: 'prompts/get', params: { name: 'x' } })).toEqual({
      method: 'prompts/get',
    });
    for (const body of [undefined, null, 'tools/call', [], [{ method: 'tools/list' }], { method: 3 }, {}])
      expect(requestScopeOf(body)).toBeUndefined();
  });

  it('answers what is not offered exactly as a full server would', async () => {
    const h = await harness({});
    const s = await h.seed();
    const call = async (method: string, params: unknown) =>
      rpc(await (await h.mcp(`/w/${s.slug}/mcp`, s.token, { jsonrpc: '2.0', id: 1, method, params })).text());

    expect((await call('tools/call', { name: 'nope', arguments: {} })).error).toEqual({
      code: -32602,
      message: 'Tool nope not found',
    });
    expect((await call('prompts/get', { name: 'nope' })).error).toMatchObject({
      code: -32602,
      message: 'Prompt nope not found',
    });
    expect((await call('resources/read', { uri: 'mirakl-bridge://nope' })).error).toMatchObject({
      code: -32602,
    });
    expect(
      (
        await call('completion/complete', {
          ref: { type: 'ref/prompt', name: 'nope' },
          argument: { name: 'x', value: '' },
        })
      ).error,
    ).toMatchObject({ code: -32602, message: 'Prompt nope not found' });

    const tools = (await call('tools/list', {})).result as { tools: Array<{ name: string }> };
    expect(tools.tools.length).toBeGreaterThan(1);
    expect(tools.tools.map((t) => t.name)).toContain('whoami');
    expect(CORE_TOOLS.length).toBeGreaterThanOrEqual(tools.tools.length);
    const prompts = (await call('prompts/list', {})).result as { prompts: unknown[] };
    expect(prompts.prompts.length).toBeGreaterThan(0);
    const resources = (await call('resources/list', {})).result as { resources: unknown[] };
    expect(resources.resources.length).toBeGreaterThan(0);

    const ok = (await call('tools/call', { name: 'whoami', arguments: { probe: false } })).result as {
      isError?: boolean;
    };
    expect(ok.isError).not.toBe(true);
  });
});
