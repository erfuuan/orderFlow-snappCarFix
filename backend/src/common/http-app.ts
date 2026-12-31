import { ValidationPipe, VersioningType } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { apiReference } from '@scalar/nestjs-api-reference';
import compression from 'compression';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

const SWAGGER_PATH = 'api/v1/docs-swagger';
const SCALAR_PATH = '/api/v1/docs-scalar';
const DOCS_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "font-src 'self' https: data:",
  "form-action 'self'",
  "frame-ancestors 'self'",
  "img-src 'self' data: https:",
  "object-src 'none'",
  "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "script-src-attr 'none'",
  "style-src 'self' https: 'unsafe-inline'",
  "connect-src 'self' https://cdn.jsdelivr.net",
  "worker-src 'self' blob:",
  'upgrade-insecure-requests',
].join('; ');

export function configureHttpApp(app: NestExpressApplication): void {
  const config = app.get(ConfigService);

  // JSON.stringify throws on bigint; serialize money values as decimal strings.
  app.getHttpAdapter().getInstance().set('json replacer', (_key: string, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );

  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  app.use(helmet());
  // Swagger UI and Scalar need a looser CSP than the rest of the API.
  app.use([`/${SWAGGER_PATH}`, SCALAR_PATH], (_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Content-Security-Policy', DOCS_CSP);
    next();
  });
  app.use(compression());
  app.enableCors({ origin: config.getOrThrow<string[]>('corsOrigins') });
  app.useBodyParser('json', { limit: '5mb' });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));

  const document = new DocumentBuilder()
    .setTitle('OrderFlow API')
    .setDescription(
      'Distributed Order Processing System. Authenticated customers share dashboard access in this MVP; this is authentication only, not customer-level authorization.',
    )
    .setVersion('1.0')
    .addBearerAuth({ type: 'http', scheme: 'bearer', bearerFormat: 'JWT' }, 'bearer')
    .addSecurityRequirements('bearer')
    .build();
  SwaggerModule.setup(SWAGGER_PATH, app, () => SwaggerModule.createDocument(app, document));
  app.use(
    SCALAR_PATH,
    apiReference({
      url: `/${SWAGGER_PATH}-json`,
      pageTitle: 'OrderFlow API',
      showDeveloperTools: 'never',
    }),
  );
}
