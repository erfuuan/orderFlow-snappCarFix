import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { argon2id, hash } from 'argon2';
import request from 'supertest';
import { loadAppModule } from './load-app-module.js';
import { authRateLimitKey } from '../src/modules/auth/auth.controller.js';
import { uniquePhone } from './e2e-auth.js';

describe('Customer authentication (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let redis: import('../src/infrastructure/redis/redis.service.js').RedisService;
  let jwt: JwtService;
  let passwordResetOtpKey: typeof import('../src/modules/auth/auth.service.js').passwordResetOtpKey;
  let readSimulatedPasswordResetOtp: typeof import('../src/modules/auth/auth.service.js').readSimulatedPasswordResetOtp;

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const { RedisService } = await import('../src/infrastructure/redis/redis.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    jwt = app.get(JwtService);
    ({ passwordResetOtpKey, readSimulatedPasswordResetOtp } = await import('../src/modules/auth/auth.service.js'));
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  const http = () => request(app.getHttpServer());

  function signupPayload(phone = uniquePhone()) {
    return { firstName: 'Erfan', lastName: 'Auth', phone, password: 'StrongPassword123' };
  }

  it('signs up, logs in, and returns the current customer without passwordHash', async () => {
    const payload = signupPayload(`  ${uniquePhone()} `);
    const signedUp = await http().post('/api/v1/auth/signup').send(payload).expect(201);
    expect(signedUp.body.accessToken).toEqual(expect.any(String));
    expect(signedUp.body.customer.phone).toBe(payload.phone.trim());
    expect(signedUp.body.customer).not.toHaveProperty('passwordHash');
    expect(JSON.stringify(signedUp.body)).not.toContain('passwordHash');

    const stored = await prisma.customer.findUniqueOrThrow({ where: { id: signedUp.body.customer.id } });
    expect(stored.passwordHash?.startsWith('$argon2id$')).toBe(true);
    expect(stored.passwordHash).not.toContain(payload.password);

    const loggedIn = await http()
      .post('/api/v1/auth/login')
      .send({ phone: payload.phone, password: payload.password })
      .expect(200);
    expect(loggedIn.body.customer.id).toBe(signedUp.body.customer.id);

    const me = await http()
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${loggedIn.body.accessToken}`)
      .expect(200);
    expect(me.body).toEqual(signedUp.body.customer);
    expect(me.body).not.toHaveProperty('passwordHash');
  });

  it('rejects duplicate and concurrent duplicate signup', async () => {
    const payload = signupPayload();
    await http().post('/api/v1/auth/signup').send(payload).expect(201);
    await http().post('/api/v1/auth/signup').send(payload).expect(409);

    const concurrent = signupPayload();
    const [first, second] = await Promise.all([
      http().post('/api/v1/auth/signup').send(concurrent),
      http().post('/api/v1/auth/signup').send(concurrent),
    ]);
    const statuses = [first.status, second.status].toSorted((left, right) => left - right);
    expect(statuses).toEqual([201, 409]);
  });

  it('does not assign a password to an existing customer through signup', async () => {
    const phone = uniquePhone();
    await prisma.customer.create({ data: { firstName: 'مشتری', lastName: 'بدون رمز', phone } });
    await http()
      .post('/api/v1/auth/signup')
      .send({ firstName: 'Hijack', lastName: 'Attempt', phone, password: 'StrongPassword123' })
      .expect(409);
    const stored = await prisma.customer.findUniqueOrThrow({ where: { phone } });
    expect(stored.passwordHash).toBeNull();
    await http().post('/api/v1/auth/login').send({ phone, password: 'StrongPassword123' }).expect(401);
  });

  it('rejects invalid credentials, unknown customers, and customers without a password hash', async () => {
    const payload = signupPayload();
    await http().post('/api/v1/auth/signup').send(payload).expect(201);

    const invalidPassword = await http()
      .post('/api/v1/auth/login')
      .send({ phone: payload.phone, password: 'WrongPassword' })
      .expect(401);
    const unknown = await http()
      .post('/api/v1/auth/login')
      .send({ phone: uniquePhone(), password: 'StrongPassword123' })
      .expect(401);
    expect(invalidPassword.body.message).toBe('Invalid phone or password');
    expect(unknown.body.message).toBe(invalidPassword.body.message);

    const phone = uniquePhone();
    await prisma.customer.create({
      data: { firstName: 'بدون', lastName: 'رمز', phone, passwordHash: null },
    });
    const noHash = await http().post('/api/v1/auth/login').send({ phone, password: 'StrongPassword123' }).expect(401);
    expect(noHash.body.message).toBe('Invalid phone or password');
  });

  it('protects business APIs and keeps health endpoints public', async () => {
    await http().get('/api/v1/health/live').expect(200);
    await http().get('/api/v1/health/ready').expect(200);
    await http().get('/api/v1/customers').expect(401);
    await http().get('/api/v1/auth/me').expect(401);
    await http().get('/api/v1/auth/me').set('Authorization', 'Bearer not-a-jwt').expect(401);

    const signedUp = await http().post('/api/v1/auth/signup').send(signupPayload()).expect(201);
    await http()
      .get('/api/v1/customers')
      .set('Authorization', `Bearer ${signedUp.body.accessToken}`)
      .expect(200);

    const expired = await jwt.signAsync({ sub: signedUp.body.customer.id }, { expiresIn: -1 });
    await http().get('/api/v1/auth/me').set('Authorization', `Bearer ${expired}`).expect(401);
  });

  it('never returns passwordHash from customer, order, subscription, or entitlement APIs', async () => {
    const signedUp = await http().post('/api/v1/auth/signup').send(signupPayload()).expect(201);
    const token = signedUp.body.accessToken as string;
    const auth = { Authorization: `Bearer ${token}` };

    const listed = await http().get('/api/v1/customers').set(auth).expect(200);
    expect(JSON.stringify(listed.body)).not.toContain('passwordHash');

    const created = await http()
      .post('/api/v1/customers')
      .set(auth)
      .send({ firstName: 'مشتری', lastName: 'داشبورد' })
      .expect(201);
    expect(created.body).not.toHaveProperty('passwordHash');

    const details = await http().get(`/api/v1/customers/${created.body.id}`).set(auth).expect(200);
    expect(details.body).not.toHaveProperty('passwordHash');

    const product = await http()
      .post('/api/v1/products')
      .set(auth)
      .send({ name: `دیجیتال ${randomUUID()}`, type: 'DIGITAL', price: '100000' })
      .expect(201);
    const order = await http()
      .post('/api/v1/orders')
      .set(auth)
      .set('Idempotency-Key', randomUUID())
      .send({ customerId: created.body.id, items: [{ productId: product.body.id, quantity: 1 }] })
      .expect(201);
    const orderDetails = await http().get(`/api/v1/orders/${order.body.id}`).set(auth).expect(200);
    expect(JSON.stringify(orderDetails.body)).not.toContain('passwordHash');

    const entitlements = await http().get('/api/v1/digital-entitlements').set(auth).expect(200);
    const subscriptions = await http().get('/api/v1/subscriptions').set(auth).expect(200);
    const dashboard = await http().get('/api/v1/dashboard/overview').set(auth).expect(200);
    expect(JSON.stringify(entitlements.body)).not.toContain('passwordHash');
    expect(JSON.stringify(subscriptions.body)).not.toContain('passwordHash');
    expect(JSON.stringify(dashboard.body)).not.toContain('passwordHash');
  });

  it('rate limits login and signup using Redis', async () => {
    const config = app.get(ConfigService);
    const loginLimit = config.getOrThrow<number>('authLoginRateLimit.limit');
    const signupLimit = config.getOrThrow<number>('authSignupRateLimit.limit');
    const windowMs = config.getOrThrow<number>('authRateLimit.windowMs');
    const addresses = ['127.0.0.1', '::ffff:127.0.0.1', '::1', 'unknown'];

    try {
      for (const address of addresses) {
        for (let hit = 0; hit < loginLimit; hit += 1) {
          await redis.consumeRateLimit(authRateLimitKey('login', address), loginLimit, windowMs);
        }
        for (let hit = 0; hit < signupLimit; hit += 1) {
          await redis.consumeRateLimit(authRateLimitKey('signup', address), signupLimit, windowMs);
        }
      }

      await http()
        .post('/api/v1/auth/login')
        .send({ phone: uniquePhone(), password: 'StrongPassword123' })
        .expect(429);
      await http().post('/api/v1/auth/signup').send(signupPayload()).expect(429);
    } finally {
      await Promise.all(
        addresses.flatMap((address) => [
          redis.client.del(`ratelimit:${authRateLimitKey('login', address)}`),
          redis.client.del(`ratelimit:${authRateLimitKey('signup', address)}`),
        ]),
      );
    }
  });

  it('hashes passwords with Argon2id independently of the API', async () => {
    const digest = await hash('StrongPassword123', { type: argon2id });
    expect(digest.startsWith('$argon2id$')).toBe(true);
  });

  it('returns the same forgot-password response for unknown phones', async () => {
    const payload = signupPayload();
    await http().post('/api/v1/auth/signup').send(payload).expect(201);

    const known = await http().post('/api/v1/auth/forgot-password').send({ phone: payload.phone }).expect(200);
    const unknown = await http().post('/api/v1/auth/forgot-password').send({ phone: uniquePhone() }).expect(200);
    expect(known.body).toEqual({ message: 'If this phone is registered, a reset code was sent' });
    expect(unknown.body).toEqual(known.body);
    expect(JSON.stringify(known.body)).not.toContain('otp');
  });

  it('resets a password, rejects the previous token, and allows login with the new password', async () => {
    const payload = signupPayload();
    const signedUp = await http().post('/api/v1/auth/signup').send(payload).expect(201);
    await http().post('/api/v1/auth/forgot-password').send({ phone: payload.phone }).expect(200);
    const otp = readSimulatedPasswordResetOtp(payload.phone);
    expect(otp).toMatch(/^\d{6}$/);

    await http()
      .post('/api/v1/auth/reset-password')
      .send({ phone: payload.phone, otp, password: 'NewPassword123' })
      .expect(200);

    await http().get('/api/v1/auth/me').set('Authorization', `Bearer ${signedUp.body.accessToken}`).expect(401);
    await http().post('/api/v1/auth/login').send({ phone: payload.phone, password: payload.password }).expect(401);

    const loggedIn = await http()
      .post('/api/v1/auth/login')
      .send({ phone: payload.phone, password: 'NewPassword123' })
      .expect(200);
    await http().get('/api/v1/auth/me').set('Authorization', `Bearer ${loggedIn.body.accessToken}`).expect(200);

    const stored = await prisma.customer.findUniqueOrThrow({ where: { id: signedUp.body.customer.id } });
    expect(stored.passwordHash?.startsWith('$argon2id$')).toBe(true);
    expect(stored.passwordHash).not.toContain('NewPassword123');
  });

  it('rejects invalid, expired, and reused password reset OTPs', async () => {
    const payload = signupPayload();
    await http().post('/api/v1/auth/signup').send(payload).expect(201);
    await http().post('/api/v1/auth/forgot-password').send({ phone: payload.phone }).expect(200);
    const otp = readSimulatedPasswordResetOtp(payload.phone)!;

    const invalid = await http()
      .post('/api/v1/auth/reset-password')
      .send({ phone: payload.phone, otp: otp === '000000' ? '000001' : '000000', password: 'NewPassword123' })
      .expect(401);
    expect(invalid.body.message).toBe('Invalid or expired OTP');

    await redis.client.del(passwordResetOtpKey(payload.phone));
    const expired = await http()
      .post('/api/v1/auth/reset-password')
      .send({ phone: payload.phone, otp, password: 'NewPassword123' })
      .expect(401);
    expect(expired.body.message).toBe(invalid.body.message);

    await http().post('/api/v1/auth/forgot-password').send({ phone: payload.phone }).expect(200);
    const freshOtp = readSimulatedPasswordResetOtp(payload.phone)!;
    await http()
      .post('/api/v1/auth/reset-password')
      .send({ phone: payload.phone, otp: freshOtp, password: 'NewPassword123' })
      .expect(200);
    const reused = await http()
      .post('/api/v1/auth/reset-password')
      .send({ phone: payload.phone, otp: freshOtp, password: 'AnotherPassword123' })
      .expect(401);
    expect(reused.body.message).toBe(invalid.body.message);
  });
});
