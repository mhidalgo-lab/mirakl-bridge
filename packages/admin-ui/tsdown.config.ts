// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts', 'src/snippets.ts'],
  format: 'esm',
  dts: true,
  clean: true,
});
