// SPDX-License-Identifier: Apache-2.0
// Cloudflare Access: the Access proxy in front of the Worker signs each request's identity into the
// `Cf-Access-Jwt-Assertion` header. Anyone can send that header, so it is trusted only after verification against the
// team's JWKS (`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`): RS256, `iss` = the team domain, `aud`
// containing this application's AUD tag, `exp`. The `CF_Authorization` cookie is ignored (it is readable by any
// application of the team domain). Service-token assertions carry no email and are refused.
import { type Clock, systemClock } from '@mirakl-bridge/core';
import { assuranceClaims } from './assurance.ts';
import { IdentityError } from './errors.ts';
import { asRecord, type IdentityHttp } from './http.ts';
import { CLOCK_SKEW_SECONDS, type KeySource, remoteKeySource, verifyJwt } from './jwt.ts';
import {
  type AccessTimeFailure,
  canonicalEmail,
  type HeaderIdentityProvider,
  type VerifiedIdentity,
} from './types.ts';

export const CF_ACCESS_HEADER = 'cf-access-jwt-assertion';
const TEAM_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const AUD_RE = /^[A-Za-z0-9_-]{16,256}$/;

/** `myteam`, `myteam.cloudflareaccess.com` or `https://myteam.cloudflareaccess.com/` → `myteam`; null when invalid. */
export function normalizeAccessTeam(value: string): string | null {
  const v = value
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
    .replace(/\.cloudflareaccess\.com$/, '');
  return TEAM_RE.test(v) ? v : null;
}

export const isAccessAudience = (aud: string): boolean => AUD_RE.test(aud);

export interface CloudflareAccessOptions {
  /** Team name or team domain. */
  readonly team: string;
  /** The Access application's Application Audience (AUD) tag. */
  readonly audience: string;
  readonly http: IdentityHttp;
  readonly clock?: Clock;
}

export function createCloudflareAccessProvider(options: CloudflareAccessOptions): HeaderIdentityProvider {
  const team = normalizeAccessTeam(options.team);
  if (team === null) throw new TypeError('invalid Cloudflare Access team name');
  if (!isAccessAudience(options.audience)) throw new TypeError('invalid Cloudflare Access AUD tag');
  const issuer = `https://${team}.cloudflareaccess.com`;
  const clock = options.clock ?? systemClock;
  const keys: KeySource = remoteKeySource(new URL(`${issuer}/cdn-cgi/access/certs`), options.http);

  /**
   * What the team's `get-identity` endpoint says about the assertion's person (ADR-0039): when they logged in (epoch
   * ms; it documents its `iat` as "when the user logged in") and their `amr`. The assertion's `iat` cannot say when:
   * Access issues a new application token from its global session without any login. Without a login time the sign-in
   * still works, never counts as recent, and carries a reason code for the log.
   */
  async function identity(
    assertion: string,
    email: string,
  ): Promise<{ at?: number; amr?: readonly string[]; failure?: AccessTimeFailure }> {
    let body: Record<string, unknown> | null;
    try {
      const res = await options.http.fetch(`${issuer}/cdn-cgi/access/get-identity`, {
        headers: { accept: 'application/json', cookie: `CF_Authorization=${assertion}` },
      });
      if (res.status !== 200)
        return {
          failure: res.status >= 500 ? 'status_5xx' : res.status >= 400 ? 'status_4xx' : 'status_2xx',
        };
      body = asRecord(JSON.parse(await res.text()));
    } catch (error) {
      if (error instanceof IdentityError) return { failure: error.reason ?? 'unreachable' };
      if (error instanceof SyntaxError) return { failure: 'parse' };
      throw error;
    }
    if (body === null) return { failure: 'parse' };
    if (canonicalEmail(body['email']) !== email) return { failure: 'email_mismatch' };
    const { amr } = assuranceClaims(body);
    const known = amr === undefined ? {} : { amr };
    const iat = body['iat'];
    if (typeof iat !== 'number' || !Number.isFinite(iat) || iat <= 0)
      return { ...known, failure: 'iat_missing' };
    if (iat * 1000 > clock.now() + CLOCK_SKEW_SECONDS * 1000) return { ...known, failure: 'iat_future' };
    return { ...known, at: Math.round(iat * 1000) };
  }

  return {
    kind: 'header',
    id: 'cf-access',
    label: 'Cloudflare Access',
    async verify(headers: Headers): Promise<VerifiedIdentity> {
      const token = headers.get(CF_ACCESS_HEADER);
      if (token === null || token.trim() === '') {
        throw new IdentityError('missing_assertion', 'no Cloudflare Access assertion on the request');
      }
      const claims = (await verifyJwt(token.trim(), keys, {
        issuers: [issuer],
        audience: options.audience,
        algorithms: ['RS256'],
        clock,
        required: ['sub'],
        what: 'Access assertion',
      })) as Record<string, unknown>;
      if (claims['type'] !== undefined && claims['type'] !== 'app') {
        throw new IdentityError('invalid_token', 'not an application assertion');
      }
      const subject = claims['sub'];
      const email = canonicalEmail(claims['email']);
      if (email === null) {
        // Service tokens: `common_name`, empty `sub`, no email.
        throw new IdentityError(
          'email_missing',
          'the Access assertion carries no user email (service token?)',
        );
      }
      if (typeof subject !== 'string' || subject === '' || subject.length > 190) {
        throw new IdentityError('invalid_token', 'the Access assertion has no subject');
      }
      // Access issued the assertion after its own IdP login for this email: Access is the email verifier here.
      const seen = await identity(token.trim(), email);
      const stated = assuranceClaims(claims);
      return Object.freeze({
        provider: 'cf-access',
        // The team is part of the identity: another team's assertion with a colliding `sub` is another person.
        subject: `${team}|${subject}`,
        email,
        emailVerified: true,
        displayName: null,
        ...(seen.at === undefined ? {} : { authenticatedAt: seen.at }),
        ...(seen.failure === undefined ? {} : { authTimeFailure: seen.failure }),
        // The assertion's `amr` first; else the one of the identity answer, which the email check tied to this person.
        ...(seen.amr === undefined ? {} : { amr: seen.amr }),
        ...stated,
      });
    },
  };
}
