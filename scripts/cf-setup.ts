// SPDX-License-Identifier: Apache-2.0
// pnpm cf:setup [--public-url https://host] [--name worker] [--database name] [--exact-limiter] [--key-file path]
//               [--skip-owner-link]
// See scripts/cf/setup.ts and docs/guide/cloudflare.md.
import { parseArgs } from 'node:util';
import { runSetup, SetupError } from './cf/setup.ts';
import { localWrangler } from './cf/wrangler.ts';

const USAGE = `Usage: pnpm cf:setup [options]
  --public-url URL     the address clients use (https origin); default: the workers.dev address of the first deploy
  --name NAME          Worker name (default mirakl-bridge)
  --database NAME      D1 database name (default mirakl-bridge)
  --exact-limiter      bind the exact limiter Durable Object (CredentialLimiter, binding LIMITER)
  --key-file PATH      where the generated master key is saved (default apps/worker/.mb-master-key.env)
  --skip-owner-link    do not make a first-owner link
Safe to run again: it never creates a second database and never replaces an existing master key.`;

async function main(): Promise<number> {
  let values: ReturnType<typeof parseArgs>['values'];
  try {
    ({ values } = parseArgs({
      options: {
        'public-url': { type: 'string' },
        name: { type: 'string' },
        database: { type: 'string' },
        'exact-limiter': { type: 'boolean' },
        'key-file': { type: 'string' },
        'skip-owner-link': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
      strict: true,
    }));
  } catch (error) {
    console.error(`${error instanceof Error ? error.message : 'Bad options.'}\n${USAGE}`);
    return 2;
  }
  if (values['help'] === true) {
    console.log(USAGE);
    return 0;
  }
  const str = (k: string): string | undefined =>
    typeof values[k] === 'string' ? (values[k] as string) : undefined;
  try {
    await runSetup(
      {
        ...(str('public-url') === undefined ? {} : { publicUrl: str('public-url') as string }),
        ...(str('name') === undefined ? {} : { workerName: str('name') as string }),
        ...(str('database') === undefined ? {} : { database: str('database') as string }),
        ...(str('key-file') === undefined ? {} : { keyFile: str('key-file') as string }),
        exactLimiter: values['exact-limiter'] === true,
        skipOwnerLink: values['skip-owner-link'] === true,
      },
      { wrangler: localWrangler(), out: (l) => console.log(l), err: (l) => console.error(l) },
    );
    return 0;
  } catch (error) {
    if (error instanceof SetupError) {
      console.error(`cf:setup: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

process.exitCode = await main();
