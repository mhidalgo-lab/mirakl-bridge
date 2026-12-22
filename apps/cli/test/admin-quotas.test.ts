// SPDX-License-Identifier: Apache-2.0
// The quota options of `admin` and `admin workspace usage` (ADR-0028), against a local database.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeMirakl } from '../../../packages/core/test/harness/index.ts';
import { cli, type Scratch, scratch, seed } from './cli-helpers.ts';
import { type FakeHttpServer, serveFake } from './fake-server.ts';

let upstream: FakeHttpServer;
let s: Scratch;

beforeAll(async () => {
  upstream = await serveFake(new FakeMirakl());
  s = scratch(upstream.endpoint);
  await seed(s.env);
});
afterAll(async () => {
  await upstream.close();
  s.cleanup();
});

describe('admin: quotas', () => {
  it('sets, overrides and removes quotas and lists the usage', async () => {
    const ws = await cli(
      [
        'admin',
        'workspace',
        'update',
        'harbor',
        '--calls-per-day',
        '50',
        '--upstream-per-month',
        '900',
        '--json',
      ],
      s.env,
    );
    expect(ws.code).toBe(0);
    expect(ws.json().quotas).toEqual({ callsPerDay: 50, upstreamPerMonth: 900 });
    const cleared = await cli(
      ['admin', 'workspace', 'update', 'harbor', '--upstream-per-month', 'none', '--json'],
      s.env,
    );
    expect(cleared.json().quotas).toEqual({ callsPerDay: 50 });
    const grantId = (await cli(['admin', 'grant', 'list', '--json'], s.env)).json().items[0].id;
    const grant = await cli(
      [
        'admin',
        'grant',
        'update',
        grantId,
        '--calls-per-day',
        'unlimited',
        '--calls-per-month',
        '7',
        '--json',
      ],
      s.env,
    );
    expect(grant.json().quotas).toEqual({ callsPerDay: 'unlimited', callsPerMonth: 7 });
    const usage = await cli(['admin', 'workspace', 'usage', 'harbor'], s.env);
    expect(usage.code).toBe(0);
    expect(usage.out).toContain('grace@harbor-lane.example');
    expect(usage.out).toContain('0/7');
    const inherited = await cli(
      [
        'admin',
        'grant',
        'update',
        grantId,
        '--calls-per-day',
        'inherit',
        '--calls-per-month',
        'inherit',
        '--json',
      ],
      s.env,
    );
    expect(inherited.json()).not.toHaveProperty('quotas');
  });

  it('refuses a value that is not a quota', async () => {
    for (const args of [
      ['workspace', 'update', 'harbor', '--calls-per-day', '0'],
      ['workspace', 'update', 'harbor', '--calls-per-day', 'unlimited'],
      ['workspace', 'update', 'harbor', '--calls-per-day', 'ten'],
    ]) {
      const r = await cli(['admin', ...args], s.env);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toMatch(/--calls-per-day must be a whole number/);
    }
  });
});
