// SPDX-License-Identifier: Apache-2.0
export { TtlCache } from './cache.ts';
export {
  CATALOGUE_INSTRUCTIONS,
  CATALOGUE_METHODS,
  catalogueTools,
  createCatalogueServerFactory,
} from './catalogue-server.ts';
export * from './context.ts';
export * from './errors.ts';
export {
  budgetCeiling,
  type CompositeGap,
  type CompositeGrant,
  compositeGaps,
  type ToolGrants,
} from './grants.ts';
export {
  createSemaphoreLimiter,
  DEFAULT_CONCURRENCY,
  LimiterPool,
  MAX_CONCURRENCY,
  UNQUEUED_LIMITERS,
} from './http/limiter.ts';
export { readCapped } from './http/read.ts';
// Team-server support (Phase 2): shared upstream gate (P2-07), credential probe (P2-13), URL policy (P2-15).
export {
  createUpstreamGate,
  DEFAULT_GATE_BACKOFF_MS,
  DEFAULT_GATE_WAIT_MS,
  DEFAULT_LEASE_TTL_MS,
  DEFAULT_PACING,
  type GateLease,
  type GatePolicy,
  type GateStore,
  type GateWindowHit,
  MAX_GATE_WAIT_MS,
  memoryGateStore,
  type OperationPacing,
} from './http/upstream-gate.ts';
export {
  createLogger,
  type Logger,
  type LogLevel,
  type LogSink,
  silentLogger,
  stderrSink,
} from './logger.ts';
export { authorization, forgetToken, TOKEN_EXPIRY_MARGIN_MS, tokenEndpoint } from './mirakl/auth.ts';
export {
  type BackofficeLinks,
  backofficeUrl,
  LINK_KINDS,
  type LinkKind,
  linkTemplateProblem,
  parseBackofficeLinks,
  parseRoleBackofficeLinks,
  type RoleBackofficeLinks,
} from './mirakl/backoffice.ts';
export {
  apiBaseFor,
  buildUrl,
  type CallInput,
  type CallResult,
  type ClientOptions,
  callMirakl,
  DEFAULT_MAX_ATTEMPTS,
  encodePathValue,
  type QueryValue,
  sanitizeErrorBody,
  type UpstreamMessage,
} from './mirakl/client.ts';
export * from './mirakl/connection.ts';
export { type ParsedCsv, parseCsv } from './mirakl/csv.ts';
export * from './mirakl/endpoints.ts';
export { FINAL_STATES, ORDER_STATES, SHIPMENT_STATES, STATE_MEANING } from './mirakl/normalize.ts';
export * as operations from './mirakl/operations.ts';
export { definedOperations, defineOperation, type Operation, OperationError } from './mirakl/operations.ts';
export { type CredentialProbe, PROBE_COST, probeCredential } from './mirakl/probe.ts';
export { type FetchLike, noRedirects, outboundFetch } from './outbound.ts';
export { envelope, newEnvelopeId, UNTRUSTED_NOTICE } from './output/envelope.ts';
export { DEFAULT_OUTPUT_CAPS, formatRows, MAX_OUTPUT_CAPS, type OutputFormat } from './output/format.ts';
export { markHidden, stripHidden } from './output/hidden.ts';
export { cleanStructured, RESULT_META_KEY, shapeResult } from './output/result.ts';
export { cleanText, htmlToText } from './output/text.ts';
export { bindingHash, decodeCursor, encodeCursor } from './paging.ts';
export { availablePrompts, PROMPT_MANIFEST, type PromptDefinition } from './prompts.ts';
export {
  type CallCache,
  createCallCache,
  MAX_CACHE_TTL_MS,
  QUERY_CACHE_LIMITS,
  QueryCache,
  type SharedCacheTier,
} from './query-cache.ts';
export { redact, redactValue } from './redact.ts';
export {
  collectPropertyNames,
  inputJsonSchema,
  RegistryError,
  SECRET_FIELD_RE,
  type SelectOptions,
  ToolRegistry,
} from './registry.ts';
export {
  IMPORT_STATUS_MEANING,
  OPERATION_MEANING,
  RESOURCES,
  resourcesFor,
  TOOL_OPERATIONS,
  UNUSED_OPERATIONS,
} from './resources.ts';
export { Secret } from './secret.ts';
export {
  buildMcpServer,
  DEFAULT_SERVER_INFO,
  type ProtocolCallEvent,
  type RequestScope,
  requestScopeOf,
  SERVER_INSTRUCTIONS,
  type ToolCallEvent,
  toCallToolResult,
  writeRoundOf,
} from './server.ts';
// MCP Tasks (ADR-0030).
export {
  capError,
  capTaskResult,
  isTaskCapable,
  progressStatus,
  STATUS_ACCESS_ENDED,
  STATUS_CANCELLED,
  STATUS_DONE,
  STATUS_DONE_ERROR,
  STATUS_LOST,
  STATUS_SHUTDOWN,
  STATUS_STARTED,
  STATUS_TIME_LIMIT,
  STATUS_UNREADABLE,
  TASK_LIMITS,
  TASK_TOOLS,
  type TaskControl,
  type TaskHosting,
  type TaskLimits,
  type TaskWork,
  timedSignal,
} from './tasks/common.ts';
export { createMemoryTaskHosting, type MemoryTaskHosting } from './tasks/memory.ts';
// Self-monitoring (ADR-0029).
export {
  BATCH_ITEMS,
  createOtlpExporter,
  MAX_EXPORT_BYTES,
  MAX_QUEUED_LOGS,
  MAX_QUEUED_SPANS,
  MAX_SERIES,
  newTelemetryTally,
  type OtlpExporter,
  type OtlpExporterOptions,
  type TelemetryHostKind,
  type TelemetryTally,
} from './telemetry/exporter.ts';
export {
  parseTelemetrySettings,
  TELEMETRY_ENV_KEYS,
  TELEMETRY_SIGNALS,
  TelemetryConfigError,
  type TelemetrySettings,
  type TelemetrySignal,
} from './telemetry/settings.ts';
export type * from './telemetry/types.ts';
export {
  annotationsFor,
  DEFAULT_GROUPS,
  defineTool,
  defineWriteTool,
  SHOP_SCOPES,
  type ShopScope,
  TOOL_GROUPS,
  type ToolDefinition,
  type ToolGroup,
  type ToolKind,
  type ToolOutput,
} from './tool.ts';
export {
  ARGUMENT_VOCABULARY,
  assertShopGranted,
  keepGrantedRows,
  MAX_FILTER_SHOPS,
  narrowShops,
  narrowSingleShop,
  refuseWhenShopScoped,
  shopAllowlist,
} from './tools/common.ts';
export { checkOrder } from './tools/diagnostics/diagnose-order.ts';
export { CORE_TOOLS, READ_TOOLS, WRITE_TOOLS } from './tools/index.ts';
export { USER_AGENT, VERSION } from './version.ts';
export { VIEW_MIME_TYPE, VIEWS, type View } from './views/documents.ts';
export { declaresViews, UI_EXTENSION_ID } from './views/serve.ts';
export { CARRIER_DOMAINS_VARIABLE, parseCarrierDomains } from './writes/carrier-domains.ts';
// Writes (ADR-0024).
export { APPROVAL_SENTENCE, approvalIdArg, EXPERIMENTAL_PREFIX } from './writes/common.ts';
export { canonicalJson, canonicalRequest, fingerprint } from './writes/fingerprint.ts';
export {
  DEFAULT_PRICE_CHANGE_PCT,
  DEFAULT_WRITE_LIMIT,
  MAX_OPEN_PROPOSALS,
  type MemoryApprovalsOptions,
  MemoryWriteApprovals,
  PENDING_TTL_MS,
} from './writes/memory.ts';
export {
  approvalMessage,
  EXPERIMENTAL_LINE,
  quoteValue,
  renderChange,
  verbatimBlock,
} from './writes/render.ts';
export { APPROVAL_INPUT_KEY, PENDING_ID_RE, runWrite } from './writes/runner.ts';
export type * from './writes/types.ts';
