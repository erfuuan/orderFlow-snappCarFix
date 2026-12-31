import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { authedRequest, signupAccessToken } from './e2e-auth.js';
import { loadAppModule } from './load-app-module.js';

describe('Inventory and shipment APIs (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let accessToken = '';
  const cleanup: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    accessToken = await signupAccessToken(app);
  });

  afterEach(async () => {
    while (cleanup.length > 0) await cleanup.pop()?.();
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => authedRequest(app, accessToken);

  it('lists inventories, returns details and restocks available quantity', async () => {
    const product = await prisma.product.create({
      data: { name: `فیزیکی ${randomUUID()}`, type: 'PHYSICAL', price: 1000n },
    });
    const inventory = await prisma.inventory.create({
      data: { productId: product.id, availableQuantity: 2, reservedQuantity: 1 },
    });
    cleanup.push(async () => {
      await prisma.inventory.deleteMany({ where: { id: inventory.id } });
      await prisma.product.deleteMany({ where: { id: product.id } });
    });

    const list = await http().get('/api/v1/inventories').query({ page: 1, limit: 20, productId: product.id });
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ id: inventory.id, availableQuantity: 2 })]));

    const detail = await http().get(`/api/v1/inventories/${inventory.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.reservedQuantity).toBe(1);

    const restock = await http().post(`/api/v1/inventories/${inventory.id}/restock`).send({ quantity: 5 });
    expect(restock.status).toBe(201);
    expect(restock.body.availableQuantity).toBe(7);
    expect(restock.body.reservedQuantity).toBe(1);

    const invalid = await http().post(`/api/v1/inventories/${inventory.id}/restock`).send({ quantity: 0 });
    expect(invalid.status).toBe(400);
  });

  it('lists shipments and returns 404 for a missing shipment', async () => {
    const list = await http().get('/api/v1/shipments').query({ page: 1, limit: 20 });
    expect(list.status).toBe(200);
    expect(list.body).toEqual(expect.objectContaining({ data: expect.any(Array), meta: expect.any(Object) }));
    const missing = await http().get('/api/v1/shipments/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(missing.status).toBe(404);
  });
});
