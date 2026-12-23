// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { name: 'site', include: ['test/**/*.test.ts'] } });
