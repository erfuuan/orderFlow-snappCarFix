import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

export function uniquePhone(): string {
  const digits = BigInt(`0x${randomUUID().replace(/-/g, '')}`).toString().slice(0, 9).padStart(9, '0');
  return `09${digits}`;
}

export async function signupAccessToken(app: INestApplication): Promise<string> {
  const response = await request(app.getHttpServer())
    .post('/api/v1/auth/signup')
    .send({
      firstName: 'E2E',
      lastName: 'Auth',
      phone: uniquePhone(),
      password: 'StrongPassword123',
    })
    .expect(201);
  return response.body.accessToken as string;
}

export function authedRequest(app: INestApplication, token: string) {
  const server = app.getHttpServer();
  const authorize = (req: request.Test) => req.set('Authorization', `Bearer ${token}`);
  return {
    get: (url: string) => authorize(request(server).get(url)),
    post: (url: string) => authorize(request(server).post(url)),
    patch: (url: string) => authorize(request(server).patch(url)),
  };
}
