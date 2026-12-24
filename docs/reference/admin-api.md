# Admin HTTP API

The JSON API of the team server (`mirakl-bridge serve` and the Worker), under `/admin/api/v1`. It manages people,
connections, grants and tokens. `mirakl-bridge admin --remote` uses it. The names, fields and paths are part of the
public contract from 1.0 ([support policy](support.md)). Rules that span several fields:
[input rules](input-rules.md#2-admin-api). A test compares the endpoints on this page with the routes the server
registers, and the names of body fields and query parameters with the request schemas. It does not check what a rule
says of a field, the conditions in a "Role:" line (such as "owner to create an `admin`"), the error lists or the
examples.

Paths below are relative to `/admin/api/v1`. The examples are invented (the "Harbor Lane Market" marketplace).

## 1. Authentication and roles

Every endpoint but `POST /bootstrap` needs an admin token:

```sh
curl -sS https://team.example.test/admin/api/v1/me -H "Authorization: Bearer $MB_ADMIN_TOKEN"
```

- The token starts with `mba_`, lasts 30 days unless set otherwise, and its holder must be an enabled `owner` or
  `admin`. A role or account change takes effect on the next request. A `member` has no access.
- Browser cookies and panel sessions are not accepted. There is no re-authentication step: the token is enough.
- Every authentication failure is the same `401 MB_UNAUTHENTICATED`.
- **Role: admin** below means an admin or an owner. **Role: owner** means an owner only. Some endpoints open to admins
  refuse some values to them; each says so.

## 2. Requests, limits and errors

- Bodies are one JSON object with `Content-Type: application/json`, at most 1 MiB. Unknown fields are refused.
- Query parameters are sent once each. Unknown ones are refused.
- The `Host` header must be that of `MB_PUBLIC_URL`, and an `Origin` header, when sent, must be its origin.
- A request ends after 120 seconds (`504 MB_REQUEST_TIMEOUT`).
- 120 requests per admin token per minute. After 30 failed authentications in a minute from one address, the address is
  refused for the rest of the window (`429`, with `Retry-After`). Loopback and unknown addresses are never blocked.
- Every answer has `Cache-Control: no-store`. Answers of authenticated endpoints carry `x-request-id`.
- Times are epoch milliseconds. Ids are `<prefix>_` and 26 characters.
- Lists take `limit` (1 to 100, default 50) and `after` (the `next` of the previous page), and answer
  `{"items":[...],"next":"..."}`; `next` is absent on the last page.
- Every change writes an audit row in the same transaction (the audit purge: before it deletes). A refused change
  writes a `refused` row, except after `429`.

Errors are `{"error":{"code","message","hint"}}`. Messages name fields, never the values sent.

| Status | Code | When |
|---|---|---|
| 400 | `MB_INPUT_INVALID` | the body or query is not valid: bad JSON, unknown, missing or malformed field |
| 401 | `MB_UNAUTHENTICATED` | no valid admin token |
| 403 | `MB_FORBIDDEN` | the role does not allow it |
| 403 | `MB_ORIGIN_REFUSED` | another site's `Origin` |
| 404 | `MB_NOT_FOUND` | no record with that id (a malformed id too), or no such route |
| 409 | `MB_CONFLICT` | a duplicate, a record in use, the last owner, a cap |
| 413 | `MB_PAYLOAD_TOO_LARGE` | body over the cap |
| 415 | `MB_UNSUPPORTED_MEDIA_TYPE` | a body that is not `application/json` |
| 421 | `MB_HOST_REFUSED` | wrong `Host` |
| 422 | `MB_INPUT_INVALID`, `MB_UPSTREAM_AUTH`, `MB_ROLE_UNSUPPORTED` | well-formed, but refused against stored records, or Mirakl did not accept the key |
| 429 | `MB_RATE_LIMITED` | over a limit; `Retry-After` in seconds |
| 500 | `MB_INTERNAL` | a fault of the server; quote the reference |

```json
{"error":{"code":"MB_INPUT_INVALID","message":"clientId is required for oauth2.","hint":"Fix the field \"clientId\" and send the request again."}}
```

Every authenticated endpoint can answer 401, 421 and 429. Every one with a body can answer 400, 413 and 415. The
"Errors" line of an endpoint names what it adds.

## 3. First owner

### `POST /bootstrap`

Role: none (a one-time code). Turns the code of the setup link into the first owner and a 30-day admin token. The code works once, for one hour, and only while there is no owner. Body at most 4096 characters.

| Field | Rule |
|---|---|
| `code` | the code of the link, at most 200 characters |
| `name` | 1 to 200 characters |
| `email` | an email address, at most 254 characters |

Errors: 401 for every refusal of the code (it counts as a failed authentication); 409; 429.

```http
POST /admin/api/v1/bootstrap
{"code":"<43 characters from the link>","name":"Ada Owner","email":"ada@harbor-lane.example"}

201
{"user":{"id":"usr_n3p5r7t2v4x6z3b5d7f2h4j6l3","name":"Ada Owner","email":"ada@harbor-lane.example","role":"owner"},"token":"mba_<shown once>","tokenExpiresAt":1801267200000}
```

## 4. People

### `GET /me`

Role: admin. Who the token belongs to.

```http
GET /admin/api/v1/me

200
{"user":{"id":"usr_n3p5r7t2v4x6z3b5d7f2h4j6l3","name":"Ada Owner","email":"ada@harbor-lane.example","role":"owner","createdAt":1798675200000},"token":{"id":"tok_g3j5l7n3q5s7u4w6y2a4c6e3g5","kind":"admin","userId":"usr_n3p5r7t2v4x6z3b5d7f2h4j6l3","name":"cli","writes":false,"createdAt":1798675200000,"expiresAt":1801267200000}}
```

### `GET /users`

Role: admin. Lists people, disabled and erased ones included. Query: `limit`, `after`.

### `GET /users/:id`

Role: admin. One person.

Errors: 404.

```http
GET /admin/api/v1/users/usr_b4k7m2q6t3w5y7a2c4e6g2j4l6

200
{"id":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","name":"Ana Ruiz","email":"ana@harbor-lane.example","role":"member","createdAt":1798675200000}
```

### `POST /users`

Role: admin; owner to create an `admin` or `owner`. Adds a person.

| Field | Rule |
|---|---|
| `name` | 1 to 200 characters, no control characters |
| `email` | an email address, at most 254 characters; stored in lower case; unique |
| `role` | `owner`, `admin` or `member` (default) |

Errors: 403; 409 (the email is taken).

```http
POST /admin/api/v1/users
{"name":"Ana Ruiz","email":"ana@harbor-lane.example"}

201
{"id":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","name":"Ana Ruiz","email":"ana@harbor-lane.example","role":"member","createdAt":1798675200000}
```

### `PATCH /users/:id`

Role: admin; owner to change the role of or disable an admin or owner, to make someone one, or to rename another one. Renames, changes the role, disables or enables. A demotion or a disable ends the person's panel sessions; a disabled person's tokens stop working.

| Field | Rule |
|---|---|
| `name` | as above |
| `role` | as above |
| `disabled` | `true` or `false` |

Send at least one field. The email cannot be changed.

Errors: 403; 404; 409 (the last enabled owner).

```http
PATCH /admin/api/v1/users/usr_b4k7m2q6t3w5y7a2c4e6g2j4l6
{"disabled":true}

200
{"id":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","name":"Ana Ruiz","email":"ana@harbor-lane.example","role":"member","createdAt":1798675200000,"disabledAt":1798761600000}
```

### `POST /users/:id/erase`

Role: owner. Replaces the name and email with placeholders, revokes tokens, deletes grants, sessions, identity, own keys, task results and proposed writes. A write being sent at that moment keeps its row, without its text, until the purge; its outcome is still audited. No body. It cannot be undone ([what stays](../security/data-protection.md#7-subject-access-correction-and-erasure)).

Errors: 403; 404; 409 (the last enabled owner).

### `POST /users/:id/unbind`

Role: admin; owner for an admin or owner. Removes the bound sign-in identity and ends the sessions. The next sign-in binds again by email. No body. Answers 204.

Errors: 403; 404 (no such person, or nothing bound).

### `POST /sessions/end-all`

Role: owner. Ends every browser session of everyone, the caller's own included. No body. Device tokens, admin tokens and
the apps connected with OAuth are not sessions and keep working: revoke those under Tokens. Answers `200` with the
number of sessions ended: `{"ended": 7}`.

## 5. Instances

### `GET /instances`

Role: admin. Lists instances. Query: `limit`, `after`.

### `GET /instances/:id`

Role: admin. One instance.

Errors: 404.

### `POST /instances`

Role: owner. Adds a Mirakl instance. The address must pass the server's policy (https, not private, `MB_ALLOWED_INSTANCE_DOMAINS`).

| Field | Rule |
|---|---|
| `name` | 1 to 32 lower-case letters, digits, `-` or `_`, starting with a letter; unique |
| `apiBase` | the address, at most 300 characters, without credentials, query or fragment |
| `environment` | `production`, `test`, `preprod` or `dev`: picks the OAuth server |
| `tokenUrl` | one of Mirakl's OAuth server addresses; not with `environment` |

Errors: 403; 409; 422.

```http
POST /admin/api/v1/instances
{"name":"harbor","apiBase":"https://harbor-lane.mirakl.net"}

201
{"id":"ins_c5e7g3j5l7n2q4s6u3w5y7a3c5","name":"harbor","apiBase":"https://harbor-lane.mirakl.net/api","createdAt":1798675200000}
```

### `DELETE /instances/:id`

Role: owner. Deletes an instance no credential or workspace uses. Answers 204.

Errors: 403; 404; 409 (in use).

## 6. Credentials

A secret is accepted only here and in personal keys, and is never returned. Answers show `hint`: the last four
characters of a secret of 12 or more, else `…`.

### `GET /credentials`

Role: admin. Lists shared credentials (personal keys are not listed). Query: `limit`, `after`. `instanceId`.

### `GET /credentials/:id`

Role: admin. One shared credential.

Errors: 404.

### `POST /credentials`

Role: owner. Seals the secret, checks it against the instance and stores it only if it works as declared.

| Field | Rule |
|---|---|
| `instanceId` | an instance |
| `name` | like an instance name; unique within the instance |
| `role` | `operator` or `seller` |
| `authKind` | `api-key`, `bearer` or `oauth2` (operator only) |
| `secret` | 8 to 2048 characters, no spaces |
| `clientId` | 1 to 200 characters; required for `oauth2`, refused otherwise |
| `shopId` | a whole number from 1; `seller` only, for a user with several shops |

Errors: 403; 409; 422 (`MB_UPSTREAM_AUTH`: not accepted; `MB_ROLE_UNSUPPORTED`: the key has the other role).

```http
POST /admin/api/v1/credentials
{"instanceId":"ins_c5e7g3j5l7n2q4s6u3w5y7a3c5","name":"operator","role":"operator","authKind":"bearer","secret":"<the Mirakl token>"}

201
{"id":"crd_d6f2h4k6m2p4r7t3v5x7z2b4d6","instanceId":"ins_c5e7g3j5l7n2q4s6u3w5y7a3c5","name":"operator","role":"operator","authKind":"bearer","hint":"…7f3a","validation":{"checkedAt":1798675200000,"status":"ok","detectedRole":"operator"},"createdAt":1798675200000}
```

### `PUT /credentials/:id/secret`

Role: owner. Replaces the secret after checking it like a new one.

| Field | Rule |
|---|---|
| `secret` | 8 to 2048 characters, no spaces |

Errors: 403; 404; 422.

```http
PUT /admin/api/v1/credentials/crd_d6f2h4k6m2p4r7t3v5x7z2b4d6/secret
{"secret":"<the new token>"}

200
{"id":"crd_d6f2h4k6m2p4r7t3v5x7z2b4d6","instanceId":"ins_c5e7g3j5l7n2q4s6u3w5y7a3c5","name":"operator","role":"operator","authKind":"bearer","hint":"…7f3a","validation":{"checkedAt":1798675200000,"status":"ok","detectedRole":"operator"},"createdAt":1798675200000}
```

### `POST /credentials/:id/validate`

Role: admin. Checks the stored secret against the instance again and records the result. No body.

Errors: 404; 409 (the secret changed meanwhile).

### `DELETE /credentials/:id`

Role: owner. Deletes a shared credential no workspace uses. Answers 204.

Errors: 403; 404; 409 (in use).

### `GET /key-rotation`

Role: admin. Which master key versions the server holds, how many secrets are on another one, and what the Worker's scheduled rotation last recorded.

```http
GET /admin/api/v1/key-rotation

200
{"currentVersion":2,"knownVersions":[2,1],"onOtherVersion":0,"rotation":null}
```

## 7. Workspaces

### `GET /workspaces`

Role: admin. Lists workspaces. Query: `limit`, `after`.

### `GET /workspaces/:id`

Role: admin. One workspace.

Errors: 404.

### `GET /workspaces/:id/usage`

Role: admin. The quota and use of each grant in the current UTC day and month. Query: `limit`, `after`.

Errors: 404.

```http
GET /admin/api/v1/workspaces/wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2/usage

200
{"dayResetsAt":1798761600000,"monthResetsAt":1798761600000,"items":[{"grantId":"grt_f2h4k6m2p4r6t3v5x7z4b6d2f4","userId":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","email":"ana@harbor-lane.example","quotas":{"callsPerDay":200},"usage":{"callsDay":12,"callsMonth":240,"upstreamDay":30,"upstreamMonth":610}}]}
```

### `POST /workspaces`

Role: admin; owner to turn on `customerData`, `accounting`, `writes`, `writesExperimental` or `approvalPolicy: client`. Creates a workspace.

| Field | Rule |
|---|---|
| `slug` | 1 to 40 lower-case letters, digits or `-`, not at either end; unique |
| `name` | 1 to 200 characters |
| `mode` | `stored` (default), `pass-through` or `personal` |
| `instanceId` | an instance |
| `credentialId` | required for `stored`, refused otherwise |
| `role` | `operator` or `seller`; required for `pass-through` and `personal` |
| `groups` | tool groups: `core`, `orders`, `offers`, `shops`, `catalog`, `imports`, `diagnostics`, `messages`, `reports`, `accounting`; no repeats |
| `customerData, accounting, writes, writesExperimental` | booleans, default `false` |
| `approvalPolicy` | `panel` (default) or `client` |
| `locale` | such as `en_US` |
| `quotas` | optional object: `callsPerDay`, `callsPerMonth`, `upstreamPerDay`, `upstreamPerMonth`, each 1 to 1 000 000 000 |

Errors: 403; 409; 422.

```http
POST /admin/api/v1/workspaces
{"slug":"harbor","name":"Harbor Lane","instanceId":"ins_c5e7g3j5l7n2q4s6u3w5y7a3c5","credentialId":"crd_d6f2h4k6m2p4r7t3v5x7z2b4d6","groups":["core","orders"]}

201
{"id":"wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2","slug":"harbor","name":"Harbor Lane","mode":"stored","instanceId":"ins_c5e7g3j5l7n2q4s6u3w5y7a3c5","credentialId":"crd_d6f2h4k6m2p4r7t3v5x7z2b4d6","role":"operator","groups":["core","orders"],"customerData":false,"accounting":false,"writes":false,"writesExperimental":false,"approvalPolicy":"panel","createdAt":1798675200000}
```

### `PATCH /workspaces/:id`

Role: admin; owner to turn a switch on. Changes a workspace.

| Field | Rule |
|---|---|
| `name, groups, locale` | as above |
| `customerData, accounting, writes, writesExperimental, approvalPolicy` | as above |
| `quotas` | field by field: left out is kept, `null` removes |

Send at least one field. Slug, mode, instance and credential cannot be changed.

Errors: 403; 404; 422.

```http
PATCH /admin/api/v1/workspaces/wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2
{"quotas":{"callsPerDay":500}}

200
(the workspace)
```

### `DELETE /workspaces/:id`

Role: admin. Deletes the workspace with its grants and task results, and revokes its device tokens. Answers 204.

Errors: 404.

## 8. Grants and personal keys

### `GET /grants`

Role: admin. Lists grants. Query: `limit`, `after`. `workspaceId`, `userId`.

### `GET /grants/:id`

Role: admin. One grant.

Errors: 404.

### `POST /grants`

Role: admin; owner to turn on `customerData`, `accounting` or `writes`. Lets a person use a workspace.

| Field | Rule |
|---|---|
| `workspaceId, userId` | a workspace and a person; one grant per pair |
| `groups` | tool groups: `core`, `orders`, `offers`, `shops`, `catalog`, `imports`, `diagnostics`, `messages`, `reports`, `accounting`; no repeats |
| `customerData, accounting, writes` | booleans, default `false` |
| `shopIds` | operator workspaces only: 1 to 1000 shop ids, no repeats; left out means every shop |
| `quotas` | optional object: `callsPerDay`, `callsPerMonth`, `upstreamPerDay`, `upstreamPerMonth`, each 1 to 1 000 000 000, or `"unlimited"` |

Errors: 403; 409; 422.

```http
POST /admin/api/v1/grants
{"workspaceId":"wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2","userId":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","groups":["core","orders"],"shopIds":[2001]}

201
{"id":"grt_f2h4k6m2p4r6t3v5x7z4b6d2f4","workspaceId":"wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2","userId":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","groups":["core","orders"],"customerData":false,"accounting":false,"writes":false,"shopIds":[2001],"createdAt":1798675200000}
```

### `PATCH /grants/:id`

Role: admin; owner to turn a switch on. Changes a grant.

| Field | Rule |
|---|---|
| `groups, customerData, accounting, writes` | as above |
| `shopIds` | as above; `null` clears the list |
| `quotas` | field by field: left out is kept, `null` removes |

Send at least one field.

Errors: 403; 404; 422.

```http
PATCH /admin/api/v1/grants/grt_f2h4k6m2p4r6t3v5x7z4b6d2f4
{"shopIds":null}

200
(the grant)
```

### `DELETE /grants/:id`

Role: admin. Removes the grant, its personal key and the person's device tokens for that workspace. Answers 204.

Errors: 404.

### `PUT /workspaces/:id/grants/:user/key`

Role: admin. Stores or replaces the Mirakl key of a person in a `personal` workspace. An admin can set it for any person, owners included. The key is checked against the instance first. 10 checks per person per 10 minutes, 20 keys per person.

| Field | Rule |
|---|---|
| `secret` | 8 to 2048 characters, no spaces |

Errors: 404; 409; 422; 429.

```http
PUT /admin/api/v1/workspaces/wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2/grants/usr_b4k7m2q6t3w5y7a2c4e6g2j4l6/key
{"secret":"<the person's key>"}

200
(the credential, without the secret)
```

### `DELETE /workspaces/:id/grants/:user/key`

Role: admin. Deletes that key. Answers 204.

Errors: 404; 409; 422.

## 9. Tokens

### `GET /tokens`

Role: admin. Lists tokens, never their text or hash. Query: `limit`, `after`. `userId`, `workspaceId`, `kind` (`device`, `admin`).

### `GET /tokens/:id`

Role: admin. One token.

Errors: 404.

### `POST /tokens`

Role: admin; owner for another person's token. Creates a token. Its text is in this answer only. At most 10 live tokens of each kind per person, and 20 new device tokens per person per hour.

| Field | Rule |
|---|---|
| `kind` | `device` (default) or `admin` |
| `userId` | the holder, not disabled |
| `workspaceId` | required for `device`, refused for `admin` |
| `name` | 1 to 100 characters, no control or format characters |
| `writes` | `device` only, default `false`; the grant must allow writes |
| `expiresInDays` | 1 to 365; default 90 (`device`) or 30 (`admin`) |

Errors: 403; 409; 422; 429.

```http
POST /admin/api/v1/tokens
{"userId":"usr_n3p5r7t2v4x6z3b5d7f2h4j6l3","workspaceId":"wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2","name":"laptop"}

201
{"id":"tok_g3j5l7n3q5s7u4w6y2a4c6e3g5","kind":"device","userId":"usr_n3p5r7t2v4x6z3b5d7f2h4j6l3","workspaceId":"wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2","name":"laptop","writes":false,"createdAt":1798675200000,"expiresAt":1806451200000,"token":"mbd_<shown once>"}
```

### `POST /tokens/:id/revoke`

Role: admin; owner for another person's admin token. Revokes a token from the next request on. No body.

Errors: 403; 404.

```http
POST /admin/api/v1/tokens/tok_g3j5l7n3q5s7u4w6y2a4c6e3g5/revoke

200
{"id":"tok_g3j5l7n3q5s7u4w6y2a4c6e3g5","kind":"device","userId":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","workspaceId":"wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2","name":"laptop","writes":false,"createdAt":1798675200000,"expiresAt":1806451200000,"revokedAt":1798761600000}
```

## 10. Audit

### `GET /audit`

Role: admin. The audit log ([columns](../security/logging.md#3-the-audit-log)). Query: `limit`, `after`. `workspace`, `user` (ids), `since` (epoch milliseconds).

```http
GET /admin/api/v1/audit?user=usr_b4k7m2q6t3w5y7a2c4e6g2j4l6&limit=1

200
{"items":[{"seq":42,"at":1798675200000,"kind":"tool","action":"search_orders","outcome":"ok","userId":"usr_b4k7m2q6t3w5y7a2c4e6g2j4l6","workspaceId":"wsp_e7g3j5l7n3q5s2u4w6y3a5c7e2","argNames":["states"],"upstreamRequests":1,"durationMs":180}],"next":"<cursor>"}
```

### `POST /audit/purge`

Role: owner. Deletes audit rows older than `before`, up to 100 000 in one call.

| Field | Rule |
|---|---|
| `before` | epoch milliseconds, not in the future; default: now minus `MB_AUDIT_RETENTION_DAYS` |

The body is optional. `complete: false` means more rows are left: call again.

Errors: 403; 422 (`before` is in the future).

```http
POST /admin/api/v1/audit/purge

200
{"deleted":128,"before":1790899200000,"complete":true}
```

## 11. Apps that connect with OAuth

### `GET /oauth/clients`

Role: admin. Lists the apps, never a secret or its hash. Query: `limit`, `after`.

### `POST /oauth/clients/:id/disable`

Role: admin. Disables an app and revokes its devices. No body.

Errors: 404; 409 (already disabled).

### `POST /oauth/clients/:id/enable`

Role: admin. Enables it again. Revoked devices stay revoked. No body.

Errors: 404; 409 (already enabled).

### `GET /oauth/settings`

Role: admin. Whether apps may register themselves (`dcr`), whether OAuth is served, and the allowed client hosts.

```http
GET /admin/api/v1/oauth/settings

200
{"dcr":false,"served":true,"clientHosts":[]}
```

### `PUT /oauth/settings`

Role: owner. Turns self-registration on or off.

| Field | Rule |
|---|---|
| `dcr` | boolean, required |

Errors: 403.

```http
PUT /admin/api/v1/oauth/settings
{"dcr":true}

200
{"dcr":true,"served":true,"clientHosts":[]}
```
