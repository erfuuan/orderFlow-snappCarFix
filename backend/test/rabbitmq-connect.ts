import { connect, type Channel, type ChannelModel, type Options } from 'amqplib';
import type { AppEnv } from '../src/config/env.validation.js';
import { loadEnv } from '../src/config/env.validation.js';

export function rabbitConnectOptions(env: AppEnv): Options.Connect {
  return {
    hostname: env.RABBITMQ_HOST,
    port: env.RABBITMQ_PORT,
    username: env.RABBITMQ_USER,
    password: env.RABBITMQ_PASSWORD,
    vhost: '/',
  };
}

export async function connectRabbit(env: AppEnv): Promise<ChannelModel> {
  return connect(rabbitConnectOptions(env));
}

export async function withRabbitConnection<T>(run: (connection: ChannelModel, channel: Channel) => Promise<T>): Promise<T> {
  const connection = await connectRabbit(loadEnv());
  const channel = await connection.createChannel();
  try {
    return await run(connection, channel);
  } finally {
    await channel.close().catch(() => undefined);
    await connection.close().catch(() => undefined);
  }
}

export async function withRabbitChannel<T>(run: (channel: Channel) => Promise<T>): Promise<T> {
  return withRabbitConnection((_connection, channel) => run(channel));
}

export async function waitForMessage(channel: Channel, queue: string, messageId: string, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const message = await channel.get(queue, { noAck: true });
    if (!message) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      continue;
    }
    if (message.properties.messageId === messageId) return message;
  }
  throw new Error(`Timed out waiting for message ${messageId}`);
}
