import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { loadAppModule } from './load-app-module.js';
import { uniquePhone } from './e2e-auth.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitFor(promise: Promise<void>, label: string, timeoutMs = 8000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

describe('Auth login and password-reset concurrency (e2e)', () => {
  const originalArgv = process.argv;
  let app: NestExpressApplication;
  let prisma: import('../src/database/prisma.service.js').PrismaService;
  let redis: import('../src/infrastructure/redis/redis.service.js').RedisService;
  let authTestHooks: typeof import('../src/modules/auth/auth-test.constants.js').authTestHooks;
  let readSimulatedPasswordResetOtp: typeof import('../src/modules/auth/auth.service.js').readSimulatedPasswordResetOtp;
  let baseUrl = '';
  const pendingReleases: Array<() => void> = [];

  beforeAll(async () => {
    const { AppModule } = await loadAppModule('--backend');
    const { configureHttpApp } = await import('../src/common/http-app.js');
    const { PrismaService } = await import('../src/database/prisma.service.js');
    const { RedisService } = await import('../src/infrastructure/redis/redis.service.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot()] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureHttpApp(app);
    await app.listen(0, '127.0.0.1');
    const address = app.getHttpServer().address();
    if (!address || typeof address === 'string') throw new Error('expected TCP address');
    baseUrl = `http://127.0.0.1:${address.port}`;
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    ({ authTestHooks, readSimulatedPasswordResetOtp } = await import('../src/modules/auth/auth.service.js'));
  });

  afterEach(() => {
    while (pendingReleases.length > 0) pendingReleases.pop()?.();
    authTestHooks.afterPasswordVerified = undefined;
    authTestHooks.afterOtpConsumed = undefined;
    authTestHooks.afterPasswordHashUpdate = undefined;
    authTestHooks.afterSessionsInvalidated = undefined;
    authTestHooks.beforePasswordHashUpdate = undefined;
  });

  afterAll(async () => {
    await app?.close();
    process.argv = originalArgv;
  });

  async function post(path: string, body: unknown, token?: string) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  async function get(path: string, token: string) {
    const response = await fetch(`${baseUrl}${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  }

  async function createAccount() {
    const payload = {
      firstName: 'Race',
      lastName: 'Auth',
      phone: uniquePhone(),
      password: 'StrongPassword123',
    };
    const signedUp = await post('/api/v1/auth/signup', payload);
    expect(signedUp.status).toBe(201);
    return {
      payload,
      customerId: (signedUp.body.customer as { id: string }).id,
      accessToken: signedUp.body.accessToken as string,
    };
  }

  async function requestOtp(phone: string) {
    const forgot = await post('/api/v1/auth/forgot-password', { phone });
    expect(forgot.status).toBe(200);
    const otp = readSimulatedPasswordResetOtp(phone);
    expect(otp).toMatch(/^\d{6}$/);
    return otp!;
  }

  it('does not leave an old-password JWT valid when login overlaps reset after the password hash is committed', async () => {
    const account = await createAccount();
    const otp = await requestOtp(account.payload.phone);
    const resetPaused = deferred();
    const resetRelease = deferred();
    pendingReleases.push(resetRelease.resolve);

    authTestHooks.afterPasswordHashUpdate = async () => {
      resetPaused.resolve();
      await resetRelease.promise;
    };

    const resetPromise = post('/api/v1/auth/reset-password', {
      phone: account.payload.phone,
      otp,
      password: 'NewPassword123',
    });
    await waitFor(resetPaused.promise, 'reset password hash update');

    const oldLogin = await post('/api/v1/auth/login', {
      phone: account.payload.phone,
      password: account.payload.password,
    });
    expect(oldLogin.status).toBe(401);

    const newLogin = await post('/api/v1/auth/login', {
      phone: account.payload.phone,
      password: 'NewPassword123',
    });
    resetRelease.resolve();
    expect((await resetPromise).status).toBe(200);

    if (newLogin.status === 200) {
      const me = await get('/api/v1/auth/me', newLogin.body.accessToken as string);
      expect([200, 401]).toContain(me.status);
      if (me.status === 200) {
        expect((await get('/api/v1/auth/me', account.accessToken)).status).toBe(401);
      }
    } else {
      expect(newLogin.status).toBe(401);
    }
    expect((await post('/api/v1/auth/login', { phone: account.payload.phone, password: 'NewPassword123' })).status).toBe(200);
  }, 60_000);

  it('rejects a login that started before reset and finished after reset', async () => {
    const account = await createAccount();
    const otp = await requestOtp(account.payload.phone);
    const loginPaused = deferred();
    const loginRelease = deferred();
    pendingReleases.push(loginRelease.resolve);

    authTestHooks.afterPasswordVerified = async () => {
      loginPaused.resolve();
      await loginRelease.promise;
    };

    const loginPromise = post('/api/v1/auth/login', {
      phone: account.payload.phone,
      password: account.payload.password,
    });
    await waitFor(loginPaused.promise, 'login password verification');

    const resetResponse = await post('/api/v1/auth/reset-password', {
      phone: account.payload.phone,
      otp,
      password: 'NewPassword123',
    });
    expect(resetResponse.status).toBe(200);

    loginRelease.resolve();
    const loginResponse = await loginPromise;
    if (loginResponse.status === 200) {
      const me = await get('/api/v1/auth/me', loginResponse.body.accessToken as string);
      expect(me.status).toBe(401);
    } else {
      expect(loginResponse.status).toBe(401);
    }

    const previous = await get('/api/v1/auth/me', account.accessToken);
    expect(previous.status).toBe(401);
  }, 60_000);

  it('does not issue a surviving old-password session from concurrent logins during reset', async () => {
    const account = await createAccount();
    const otp = await requestOtp(account.payload.phone);
    const resetPaused = deferred();
    const resetRelease = deferred();
    pendingReleases.push(resetRelease.resolve);
    authTestHooks.afterPasswordHashUpdate = async () => {
      resetPaused.resolve();
      await resetRelease.promise;
    };

    const resetPromise = post('/api/v1/auth/reset-password', {
      phone: account.payload.phone,
      otp,
      password: 'NewPassword123',
    });
    await waitFor(resetPaused.promise, 'reset password hash update');

    const logins = await Promise.all(
      Array.from({ length: 5 }, () =>
        post('/api/v1/auth/login', { phone: account.payload.phone, password: account.payload.password }),
      ),
    );
    resetRelease.resolve();
    expect((await resetPromise).status).toBe(200);

    for (const login of logins) {
      if (login.status === 200) {
        const me = await get('/api/v1/auth/me', login.body.accessToken as string);
        expect(me.status).toBe(401);
      } else {
        expect(login.status).toBe(401);
      }
    }
  }, 60_000);

  it('allows only one concurrent password reset to consume the OTP', async () => {
    const account = await createAccount();
    const otp = await requestOtp(account.payload.phone);
    const [first, second] = await Promise.all([
      post('/api/v1/auth/reset-password', { phone: account.payload.phone, otp, password: 'NewPassword123' }),
      post('/api/v1/auth/reset-password', { phone: account.payload.phone, otp, password: 'OtherPassword123' }),
    ]);
    const statuses = [first.status, second.status].toSorted((left, right) => left - right);
    expect(statuses).toEqual([200, 401]);

    const winner = first.status === 200 ? 'NewPassword123' : 'OtherPassword123';
    const loser = first.status === 200 ? 'OtherPassword123' : 'NewPassword123';
    expect((await post('/api/v1/auth/login', { phone: account.payload.phone, password: winner })).status).toBe(200);
    expect((await post('/api/v1/auth/login', { phone: account.payload.phone, password: loser })).status).toBe(401);
  }, 60_000);

  it('keeps the previous password when the hash update fails after session invalidation', async () => {
    const account = await createAccount();
    const otp = await requestOtp(account.payload.phone);
    authTestHooks.beforePasswordHashUpdate = async () => {
      throw new Error('simulated password update failure');
    };

    const failed = await post('/api/v1/auth/reset-password', {
      phone: account.payload.phone,
      otp,
      password: 'NewPassword123',
    });
    expect(failed.status).toBe(500);

    const stored = await prisma.customer.findUniqueOrThrow({ where: { id: account.customerId } });
    expect(stored.passwordHash).toBeTruthy();
    expect((await post('/api/v1/auth/login', { phone: account.payload.phone, password: 'NewPassword123' })).status).toBe(401);
    expect((await post('/api/v1/auth/login', { phone: account.payload.phone, password: account.payload.password })).status).toBe(
      200,
    );
    expect((await get('/api/v1/auth/me', account.accessToken)).status).toBe(200);
    expect(
      (
        await post('/api/v1/auth/reset-password', {
          phone: account.payload.phone,
          otp,
          password: 'NewPassword123',
        })
      ).status,
    ).toBe(401);
    expect(await redis.client.get(`auth:tokenver:${account.customerId}`)).toBeNull();
  }, 60_000);
});
