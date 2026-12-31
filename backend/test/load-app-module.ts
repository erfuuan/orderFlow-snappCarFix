import type { TestingModuleBuilder } from '@nestjs/testing';

/** Reloads the Nest module graph after CLI flags are set. Static imports evaluate process mode too early. */
export async function loadAppModule(flag: string) {
  process.argv = ['node', 'main.js', flag];
  vi.resetModules();
  return import('../src/app.module.js');
}

/** Keeps HTTP/worker e2e from consuming shared digital or subscription fulfillment queues. */
export async function withoutSharedDigitalConsumer(builder: TestingModuleBuilder): Promise<TestingModuleBuilder> {
  return withoutSharedFulfillmentConsumers(builder);
}

export async function withoutSharedFulfillmentConsumers(builder: TestingModuleBuilder): Promise<TestingModuleBuilder> {
  const { DigitalConsumer } = await import('../src/modules/digital/digital-consumer.js');
  const { SubscriptionConsumer } = await import('../src/modules/subscriptions/subscription-consumer.js');
  return builder
    .overrideProvider(DigitalConsumer)
    .useValue({
      onModuleInit() {},
      async onModuleDestroy() {},
    })
    .overrideProvider(SubscriptionConsumer)
    .useValue({
      onModuleInit() {},
      async onModuleDestroy() {},
    });
}
