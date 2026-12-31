import {
  context,
  isSpanContextValid,
  propagation,
  ROOT_CONTEXT,
  trace,
  type Context,
  type SpanContext,
} from '@opentelemetry/api';
import {
  TRACE_CONTEXT_PAYLOAD_KEY,
  TRACEPARENT_HEADER,
  TRACESTATE_HEADER,
} from './tracing.constants.js';

export type DurableTraceContext = {
  traceparent: string;
  tracestate?: string;
};

const TRACEPARENT_PATTERN = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = '0'.repeat(32);
const ZERO_SPAN_ID = '0'.repeat(16);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidTraceparent(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = TRACEPARENT_PATTERN.exec(value.trim().toLowerCase());
  if (!match) return false;
  const [, traceId, spanId] = match;
  return traceId !== ZERO_TRACE_ID && spanId !== ZERO_SPAN_ID;
}

export function isValidTracestate(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\r\n]/.test(value);
}

export function parseDurableTraceContext(value: unknown): DurableTraceContext | undefined {
  if (!isRecord(value)) return undefined;
  if (!isValidTraceparent(value.traceparent)) return undefined;
  const parsed: DurableTraceContext = { traceparent: value.traceparent.trim().toLowerCase() };
  if (value.tracestate !== undefined) {
    if (!isValidTracestate(value.tracestate)) return undefined;
    parsed.tracestate = value.tracestate;
  }
  return parsed;
}

export function captureCurrentTraceContext(): DurableTraceContext | undefined {
  const span = trace.getSpan(context.active());
  const spanContext = span?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return undefined;

  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  return parseDurableTraceContext(carrier);
}

export function contextFromDurableTrace(value: unknown): Context | undefined {
  const parsed = parseDurableTraceContext(value);
  if (!parsed) return undefined;
  const extracted = propagation.extract(ROOT_CONTEXT, parsed);
  const spanContext = trace.getSpanContext(extracted);
  if (!spanContext || !isSpanContextValid(spanContext)) return undefined;
  return extracted;
}

export function readTraceContextFromPayload(payload: unknown): DurableTraceContext | undefined {
  if (!isRecord(payload)) return undefined;
  return parseDurableTraceContext(payload[TRACE_CONTEXT_PAYLOAD_KEY]);
}

export function attachTraceContextToPayload(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  const captured = captureCurrentTraceContext();
  if (!captured) return payload;
  return { ...payload, [TRACE_CONTEXT_PAYLOAD_KEY]: captured };
}

export function stripTraceContextFromPayload(payload: unknown): unknown {
  if (!isRecord(payload)) return payload;
  const record = { ...payload };
  delete record[TRACE_CONTEXT_PAYLOAD_KEY];
  return record;
}

export function headerValue(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  if (Buffer.isBuffer(value)) return value.toString('utf8');
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
  return undefined;
}

export function extractContextFromHeaders(headers: unknown): Context {
  if (!isRecord(headers)) return ROOT_CONTEXT;
  const carrier: Record<string, string> = {};
  const traceparent = headerValue(headers[TRACEPARENT_HEADER] ?? headers.Traceparent);
  const tracestate = headerValue(headers[TRACESTATE_HEADER] ?? headers.Tracestate);
  if (traceparent && isValidTraceparent(traceparent)) {
    carrier[TRACEPARENT_HEADER] = traceparent.trim().toLowerCase();
    if (tracestate && isValidTracestate(tracestate)) carrier[TRACESTATE_HEADER] = tracestate;
  }
  if (!carrier[TRACEPARENT_HEADER]) return ROOT_CONTEXT;
  return propagation.extract(ROOT_CONTEXT, carrier);
}

export function injectTraceContextIntoHeaders(headers: unknown): Record<string, unknown> {
  const next: Record<string, unknown> = isRecord(headers) ? { ...headers } : {};
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);
  if (carrier[TRACEPARENT_HEADER] && isValidTraceparent(carrier[TRACEPARENT_HEADER])) {
    next[TRACEPARENT_HEADER] = carrier[TRACEPARENT_HEADER];
    if (carrier[TRACESTATE_HEADER] && isValidTracestate(carrier[TRACESTATE_HEADER])) {
      next[TRACESTATE_HEADER] = carrier[TRACESTATE_HEADER];
    }
  }
  delete next.baggage;
  delete next.Baggage;
  return next;
}

export function spanContextFromDurable(value: unknown): SpanContext | undefined {
  const extracted = contextFromDurableTrace(value);
  if (!extracted) return undefined;
  return trace.getSpanContext(extracted);
}

export function currentTraceIds(): { trace_id: string; span_id: string } | undefined {
  const span = trace.getSpan(context.active());
  const spanContext = span?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return undefined;
  return { trace_id: spanContext.traceId, span_id: spanContext.spanId };
}
