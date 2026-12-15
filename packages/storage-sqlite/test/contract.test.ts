// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeStorageContract } from '../../storage/test/contract.ts';
import { openSqliteStorage } from '../src/index.ts';

describeStorageContract('sqlite in memory', async () => ({ storage: openSqliteStorage(':memory:') }));

describeStorageContract('sqlite file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mb-storage-'));
  return {
    storage: openSqliteStorage(join(dir, 'team.db')),
    cleanup: async () => rmSync(dir, { recursive: true, force: true }),
  };
});
