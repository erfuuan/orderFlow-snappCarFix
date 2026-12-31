import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { isBackendEnabled } from '../../common/app-mode.js';
import { CustomersModule } from '../customers/customers.module.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';

@Module({
  imports: [
    CustomersModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('jwt.secret'),
        signOptions: {
          algorithm: 'HS256',
          expiresIn: config.getOrThrow<`${number}${'s' | 'm' | 'h' | 'd'}`>('jwt.expiresIn'),
        },
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: isBackendEnabled() ? [AuthController] : [],
  providers: [
    AuthService,
    JwtAuthGuard,
    ...(isBackendEnabled() ? [{ provide: APP_GUARD, useClass: JwtAuthGuard }] : []),
  ],
  exports: [AuthService],
})
export class AuthModule {}
