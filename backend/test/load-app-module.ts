import type { TestingModuleBuilder } from '@nestjs/testing';

/** Reloads the Nest module graph after CLI flags are set. Static imports evaluate process mode too early. */
export async function loadAppModule(flag: string) {
  process.argv = ['node', 'main.js', flag];
  vi.resetModules();
  return import('../src/app.module.js');
}

/** Keeps HTTP/worker e2e from consuming shared digital, subscription or physical fulfillment queues. */
export async function withoutSharedDigitalConsumer(builder: TestingModuleBuilder): Promise<TestingModuleBuilder> {
  return withoutSharedFulfillmentConsumers(builder);
}

export async function withoutSharedFulfillmentConsumers(builder: TestingModuleBuilder): Promise<TestingModuleBuilder> {
  const { DigitalConsumer } = await import('../src/modules/digital/digital-consumer.js');
  const { SubscriptionConsumer } = await import('../src/modules/subscriptions/subscription-consumer.js');
  const { PhysicalConsumer } = await import('../src/modules/physical/physical-consumer.js');
  const stub = {
    onModuleInit() {},
    async onModuleDestroy() {},
  };
  return builder
    .overrideProvider(DigitalConsumer)
    .useValue(stub)
    .overrideProvider(SubscriptionConsumer)
    .useValue(stub)
    .overrideProvider(PhysicalConsumer)
    .useValue(stub);
}
