import type { Attributes } from '@opentelemetry/api';
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace';
import type { LogRecordExporter, ReadableLogRecord } from '@opentelemetry/sdk-logs';
import { builtinToolCategory } from '../../core/infrastructure/ai/tools/executors/ToolTelemetry.js';
import { maskIdentityMount } from '../api/v1/gaiaRouterMounts.js';

// Applied after batching, before OTLP serialization. The same controls protect external collectors.
const sensitive = /^(?:url\.|user_agent\.|network\.peer\.|client\.address|http\.(?:url|target|user_agent|client_ip|request\.header|response\.header)|db\.(?:name|namespace|user|connection_string|client\.connection\.pool\.name|statement|query\.text|redis\.args)|exception\.(?:message|stacktrace)|gen_ai\.(?:input\.|output\.|system_instructions|tool\.call\.)|(?:providerToolCallId|providerCallId|toolCallId|toolInvocationId)$)/i;
const toolName = /^(?:gen_ai\.tool\.name|toolName|functionName)$/i;
const privateField = /(?:token|authorization|password|secret|key|header|cookie|email|userId|conversationId|sessionId|arguments|instructions|content|prompt|stack|payload|response|request|error|url|body|query)/i;

function safeAttributes(attributes: Attributes, log = false): Attributes {
  const safe: Attributes = {};

  for (const [key, value] of Object.entries(attributes)) {
    if (sensitive.test(key)) continue;
    if (toolName.test(key) && (typeof value !== 'string' || !builtinToolCategory(value))) continue;
    if (log && (privateField.test(key) || typeof value === 'object')) continue;
    safe[key] = (key === 'http.route' || key === 'express.name') && typeof value === 'string'
      ? maskIdentityMount(value) : value;
  }

  return safe;
}

function exportedName(span: ReadableSpan): string {
  // Knex includes SQLite filenames. PG includes the database and prepared-statement names.
  const scope = span.instrumentationScope.name;
  const pgQuery = scope === '@opentelemetry/instrumentation-pg' && span.name.startsWith('pg.query');
  if (!pgQuery && scope !== '@opentelemetry/instrumentation-knex') return maskIdentityMount(span.name);

  const operation = span.attributes['db.operation.name'] ?? span.attributes['db.operation'];
  return typeof operation === 'string' && /^[a-z]{1,24}$/i.test(operation) ? 'db.' + operation : 'db.query';
}

export function privateSpan(span: ReadableSpan): ReadableSpan {
  // Read accessor-backed properties before encoding. Never mutate the original SDK span.
  return {
    name: exportedName(span), kind: span.kind, spanContext: () => span.spanContext(), parentSpanContext: span.parentSpanContext,
    resource: span.resource, instrumentationScope: span.instrumentationScope,
    startTime: span.startTime, endTime: span.endTime, duration: span.duration, ended: span.ended,
    status: { code: span.status.code },
    attributes: safeAttributes(span.attributes),
    events: span.events.map(event => ({ ...event, attributes: safeAttributes(event.attributes ?? {}) })),
    links: span.links.map(link => ({ ...link, attributes: safeAttributes(link.attributes ?? {}) })),
    droppedAttributesCount: span.droppedAttributesCount,
    droppedEventsCount: span.droppedEventsCount,
    droppedLinksCount: span.droppedLinksCount,
  };
}

function privateLog(record: ReadableLogRecord): ReadableLogRecord {
  return {
    hrTime: record.hrTime, hrTimeObserved: record.hrTimeObserved, spanContext: record.spanContext,
    severityText: record.severityText, severityNumber: record.severityNumber, eventName: record.eventName,
    resource: record.resource, instrumentationScope: record.instrumentationScope,
    droppedAttributesCount: record.droppedAttributesCount,
    body: typeof record.body === 'string' ? record.body : '[structured log]',
    attributes: safeAttributes(record.attributes, true),
  };
}

export function privateTraceExporter(exporter: SpanExporter): SpanExporter {
  return {
    export: (spans, done) => exporter.export(spans.map(privateSpan), done),
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush?.() ?? Promise.resolve(),
  };
}

export function privateLogExporter(exporter: LogRecordExporter): LogRecordExporter {
  return {
    export: (records, done) => exporter.export(records.map(privateLog), done),
    shutdown: () => exporter.shutdown(),
    forceFlush: () => exporter.forceFlush(),
  };
}
