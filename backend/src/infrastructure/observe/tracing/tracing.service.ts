import {
  context,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
  type SpanContext,
} from '@opentelemetry/api';
import { TRACER_NAME, WORKER_ROLE_ATTRIBUTE } from './tracing.constants.js';

export type SpanOptions = {
  attributes?: Attributes;
  kind?: SpanKind;
  links?: Array<{ context: SpanContext }>;
};

function tracer() {
  return trace.getTracer(TRACER_NAME);
}

export async function withSpan<T>(name: string, fn: (span: Span) => Promise<T> | T, options: SpanOptions = {}): Promise<T> {
  return tracer().startActiveSpan(
    name,
    {
      kind: options.kind,
      attributes: options.attributes,
      links: options.links,
    },
    async (span) => {
      try {
        return await fn(span);
      } catch (error) {
        if (!isBusinessOutcomeError(error)) recordSpanException(span, error);
        throw error;
      } finally {
        span.end();
      }
    },
  );
}

export async function withContext<T>(next: ReturnType<typeof context.active>, fn: () => Promise<T> | T): Promise<T> {
  return context.with(next, fn);
}

export function setSpanAttributes(attributes: Attributes): void {
  const span = trace.getSpan(context.active());
  if (!span) return;
  span.setAttributes(attributes);
}

export function setWorkerRole(role: string): void {
  setSpanAttributes({ [WORKER_ROLE_ATTRIBUTE]: role });
}

export function recordBusinessOutcome(outcome: string, attributes: Attributes = {}): void {
  const span = trace.getSpan(context.active());
  if (!span) return;
  span.setAttributes({ ...attributes, 'operation.outcome': outcome });
  span.setStatus({ code: SpanStatusCode.OK });
}

export function recordMessagingDisposition(disposition: string): void {
  setSpanAttributes({ 'messaging.disposition': disposition });
}

export function recordSpanException(span: Span, error: unknown): void {
  if (error instanceof Error) {
    span.recordException({ name: error.name, message: error.name });
  } else {
    span.recordException('error');
  }
  span.setStatus({ code: SpanStatusCode.ERROR });
}

export function markSpanError(span: Span): void {
  span.setStatus({ code: SpanStatusCode.ERROR });
}

function isBusinessOutcomeError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error.name === 'InsufficientInventoryError' ||
      error.name === 'BadRequestException' ||
      error.name === 'NotFoundException' ||
      error.name === 'ConflictException' ||
      error.name === 'UnauthorizedException')
  );
}
