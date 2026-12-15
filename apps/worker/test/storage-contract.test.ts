// SPDX-License-Identifier: Apache-2.0
// The shared storage contract (P2-01) on D1 under workerd (P3-02): the same suite the SQLite driver passes.
import { createSqlStorage } from '@mirakl-bridge/storage';
import { describeStorageContract } from '../../../packages/storage/test/contract.ts';
import { freshD1Driver } from './d1-shim.ts';

describeStorageContract('d1', async () => ({ storage: createSqlStorage(freshD1Driver()) }));
