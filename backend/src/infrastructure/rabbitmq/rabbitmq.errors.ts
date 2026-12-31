export type RabbitmqPublishErrorCode =
  | 'UNAVAILABLE'
  | 'NACK'
  | 'TIMEOUT'
  | 'UNROUTABLE'
  | 'CLOSED'
  | 'DRAIN_TIMEOUT'
  | 'SERIALIZATION_FAILED';

export class RabbitmqPublishError extends Error {
  constructor(
    message: string,
    readonly errorCode: RabbitmqPublishErrorCode,
    readonly retryable = true,
  ) {
    super(message);
    this.name = 'RabbitmqPublishError';
  }
}
