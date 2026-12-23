// SPDX-License-Identifier: Apache-2.0
// Headers of the answers the Worker gives itself, before or without the app (which sets its own on everything else):
// the same closed set, so that every response carries them (ASVS 3.4.1, 3.4.4, 3.4.6). Browsers ignore HSTS over
// plain http, so it is sent unconditionally.

export const OWN_ANSWER_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'content-security-policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-frame-options': 'DENY',
} as const;
