import type { ConsumeMessage } from 'amqplib';

export function safeRetryCount(
  message: ConsumeMessage,
  header: string,
  read: (headers: object | undefined, name: string) => number,
): number {
  try {
    return read(message.properties.headers, header);
  } catch {
    return 0;
  }
}
