// SPDX-License-Identifier: Apache-2.0
// `@mirakl-bridge/admin-ui`: the server-rendered panel (ADR-0022). Web runtime: depends on Hono and, for the rule on hidden characters, on core. It only
// renders: no storage, no `fetch`, no sessions (routing and operations live in `packages/http-app/src/panel/`).
//
// Rules for screen authors (the full guide, with how to add a screen, is docs/dev/admin-ui.md):
//
// 1. Escape everything. Components are Hono JSX, which escapes text and attributes. Never use `raw()`, the `html`
//    helper or `dangerouslySetInnerHTML`. Every `href` or `action` built from data goes through `localHref` (the
//    components do it for you) so `javascript:` and other origins cannot appear.
// 2. Nothing inline: no `<script>`, no `<style>`, no `style=` and no `on*=` handlers. The CSP forbids them, and a test
//    renders every page and fails if they appear. Styles go in `assets/panel.css`, behaviour in `assets/panel.js`
//    (progressive enhancement only: the page must work without it), then `pnpm ui:assets`.
// 3. Keyset paging only: `nextHref` builds the `after` link, `DataTable`/`Pager` show it. No offsets, no page numbers,
//    no "previous", no total counts.
// 4. Never render upstream Mirakl text (order, product, shop or report text) outside what the admin API already
//    returns as data; shop names from `list_shops` are shown escaped and length-capped.
// 5. Every POST form is a `Form` (or `DangerForm`), which carries the `_csrf` field. A GET never changes anything:
//    links and `QueryForm` only navigate.
// 6. Dangerous actions use `DangerForm` (a required box without JavaScript, a prompt with it); the handler must refuse
//    a request without `confirm=yes`.
// 7. After a POST, redirect (303) to `flashLocation(path, code)`; the next GET shows `flashFromQuery(query.flash)`.
//    Free text never travels in a redirect. One-time secrets (a new token) are rendered by the POST's own response with
//    `SecretOnce`, never redirected, never in a URL.

export {
  ASSET_BASE,
  ASSET_CACHE_CONTROL,
  ASSETS,
  assetHref,
  assetResponse,
  type StaticAsset,
} from './assets.ts';
export {
  type AuthPages,
  authPages,
  type PanelUser,
  type ProviderButton,
  type ProviderId,
  renderPage,
  type SignInNotice,
} from './auth-pages.tsx';
export {
  Badge,
  type BadgeTone,
  Button,
  Checkbox,
  type CheckboxProps,
  CONFIRM_FIELD,
  type Column,
  CSRF_FIELD,
  CURSOR_PARAM,
  DangerForm,
  DataTable,
  type DataTableProps,
  Document,
  EmptyState,
  Facts,
  type FieldProps,
  Flash,
  Form,
  type FormProps,
  Layout,
  type LayoutProps,
  type LayoutUser,
  LinkButton,
  NAV_ITEMS,
  Nav,
  type NavItem,
  nextHref,
  PageHeader,
  Pager,
  type PanelRole,
  QueryForm,
  ROLE_RANK,
  SecretOnce,
  SelectField,
  type SelectFieldProps,
  SignOut,
  TextField,
  Time,
} from './components.tsx';
export {
  FLASH_MESSAGES,
  FLASH_PARAM,
  type FlashCode,
  type FlashKind,
  type FlashMessage,
  flashFromQuery,
  flashLocation,
} from './flash.ts';
export { PANEL_CSP, PERMISSIONS_POLICY, panelHeaders } from './headers.ts';
export { localHref, tryLocalHref } from './href.ts';
export {
  type AccountWorkspaceItem,
  accountPages,
  type ConnectView,
  type CreatedDevice,
  type DeviceItem,
  type KeyItem,
  type SessionItem,
  type WorkspaceMode,
} from './screens/account.tsx';
export {
  APPROVAL_EXPERIMENTAL,
  type ApprovalChangeView,
  type ApprovalListItem,
  type ApprovalState,
  type ApprovalView,
  approvalPages,
  CONFIRM_PREFIX,
  DECISION_FIELD as APPROVAL_DECISION_FIELD,
  visible,
} from './screens/approvals.tsx';
export {
  AUDIT_RANGES,
  type AuditFilterErrors,
  type AuditFilterValues,
  type AuditPageProps,
  type AuditRowView,
  auditPages,
  auditQuery,
  type NamedId,
  USAGE_PERIODS,
  type UsageGroupView,
  type UsagePageProps,
  type UsageTable,
} from './screens/audit.tsx';
export {
  ConsentPage,
  type ConsentPageProps,
  consentPage,
  DECISION_FIELD,
  OAUTH_ERROR_CODES,
  OAuthAdminPage,
  type OAuthAdminProps,
  type OAuthClientRow,
  OAuthErrorPage,
  type OAuthPageError,
  type OAuthReturnLink,
  oauthAdminPage,
  oauthClientLabel,
  oauthErrorPage,
  oauthPages,
  REQUEST_FIELD,
  sanitizeClientName,
  WRITES_FIELD,
} from './screens/oauth.tsx';
export * from './screens/people.tsx';
export { type QuotaValues, quotaPages, type UsageRow } from './screens/quotas.tsx';
export * as resources from './screens/resources.tsx';
export {
  CLIENT_IDS,
  type ClientId,
  type ClientSnippet,
  clientSnippets,
  type SnippetInput,
  serverName,
  TOKEN_PLACEHOLDER,
} from './snippets.ts';
