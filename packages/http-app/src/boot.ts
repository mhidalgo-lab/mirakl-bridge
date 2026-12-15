// SPDX-License-Identifier: Apache-2.0
// The boot check of the instance URL policy (P2-15): every stored instance is checked again against the policy of this
// server, because the policy (allowed domains, private addresses, test mode) may have changed since it was stored.
import { type ServerUrlPolicy, serverInstanceProblems, serverTokenUrlProblems } from '@mirakl-bridge/core';
import type { InstanceRecord } from '@mirakl-bridge/storage';
import type { AppDeps } from './deps.ts';

/** Instance policy of one app: the sync part of the rules, from configuration. */
export function instancePolicy(deps: AppDeps): ServerUrlPolicy {
  return {
    allowedDomains: deps.config.allowedInstanceDomains,
    allowPrivateAddresses: deps.config.allowPrivateAddresses,
    testMode: deps.config.testMode,
  };
}

/** The rules that need no lookup (checked on every request too). Messages never echo the URL. Empty: fine. */
export function instancePolicyProblems(deps: AppDeps, instance: InstanceRecord): string[] {
  const problems = serverInstanceProblems(instance.apiBase, instancePolicy(deps));
  if (instance.tokenUrl !== undefined) problems.push(...serverTokenUrlProblems(instance.tokenUrl));
  return problems;
}

/** Problems with one stored instance, in our words, including the host's address lookup when it has one. */
export async function instanceProblems(deps: AppDeps, instance: InstanceRecord): Promise<string[]> {
  const problems = instancePolicyProblems(deps, instance);
  if (problems.length === 0 && deps.resolvesToPrivate !== undefined && !deps.config.allowPrivateAddresses) {
    let host = '';
    try {
      host = new URL(instance.apiBase).hostname;
    } catch {
      problems.push('the instance URL is not a valid URL');
    }
    if (host !== '') {
      // A resolver failure (DNS down, unknown name) is a problem of its own, never a stack trace. It blocks boot on
      // purpose: an address nobody could check is not known to be public (fail closed); restart once DNS answers.
      try {
        if (await deps.resolvesToPrivate(host))
          problems.push('the instance host resolves to a private address');
      } catch {
        problems.push('the host could not be resolved');
      }
    }
  }
  return problems;
}

/**
 * Problems of every stored instance under this server's policy, one line each (`instance "<name>": <problem>`).
 * The `serve` command refuses to start when the list is not empty.
 */
export async function checkInstances(deps: AppDeps): Promise<string[]> {
  const out: string[] = [];
  let after: string | undefined;
  for (;;) {
    const page = await deps.storage.instances.list({ limit: 100, ...(after === undefined ? {} : { after }) });
    for (const instance of page.items)
      for (const problem of await instanceProblems(deps, instance))
        out.push(`instance "${instance.name}": ${problem}`);
    if (page.next === undefined) return out;
    after = page.next;
  }
}
