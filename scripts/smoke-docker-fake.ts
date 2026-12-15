// SPDX-License-Identifier: Apache-2.0
// Runs inside a container of the image (see smoke-docker.ts): the fake Mirakl instance on loopback of that container's
// network namespace, so `serve` and `admin` containers that share it can use MB_TEST_ENDPOINT. Prints the endpoint.
import { serveFake } from '../apps/cli/test/fake-server.ts';
import { FakeMirakl } from '../packages/core/test/harness/index.ts';

const fake = await serveFake(new FakeMirakl());
console.log(`endpoint ${fake.endpoint}`);
process.on('SIGTERM', () => {
  void fake.close().then(() => process.exit(0));
});
