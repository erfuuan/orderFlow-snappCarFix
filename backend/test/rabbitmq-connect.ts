import { connect, type ChannelModel, type Options } from 'amqplib';
import type { AppEnv } from '../src/config/env.validation.js';

export function rabbitConnectOptions(env: AppEnv): Options.Connect {
  return {
    hostname: env.RABBITMQ_HOST,
    port: env.RABBITMQ_PORT,
    username: env.RABBITMQ_USER,
    password: env.RABBITMQ_PASSWORD,
    vhost: env.RABBITMQ_VHOST,
  };
}

export async function connectRabbit(env: AppEnv): Promise<ChannelModel> {
  return connect(rabbitConnectOptions(env));
}
