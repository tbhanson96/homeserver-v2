import { FileShareController } from './files/file-share.controller';
import { FileShareService } from './files/file-share.service';
import { Module, NestModule, MiddlewareConsumer, RequestMethod, Scope, Logger } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ClientMiddleware } from './middlewares/client.middleware';
import { FileService } from './files/file.service';
import { ConfigService } from './config/config.service';
import { FileController } from './files/file.controller';
import { FileValidationPipe } from './files/file-validation.pipe';
import { MulterModule } from '@nestjs/platform-express';
import { AuthController } from './auth/auth.controller';
import { EbookController } from './ebooks/ebook.controller';
import { AuthService } from './auth/auth.service';
import { PassportModule } from '@nestjs/passport';
import { JwtModule } from '@nestjs/jwt';
import { FilesMiddleware } from './middlewares/files.middleware';
import { EbookService } from './ebooks/ebook.service';
import { EbooksMiddleware } from './middlewares/ebooks.middleware';
import { BooleanPipe } from './lib/boolean-transform.pipe';
import { DatePipe } from './lib/date-transform.pipe';
import { APP_PIPE } from '@nestjs/core';
import { CalibreService, NewspaperCalibreService } from './ebooks/calibre.service';
import { RealCalibreService } from './ebooks/real-calibre.service';
import { StubCalibreService } from './ebooks/stub-calibre.service';
import { UpdateService } from './settings/update.service';
import { SettingsController } from './settings/settings.controller';
import { SettingsService } from './settings/settings.service';
import { TorrentsController } from './torrents/torrents.controller';
import { TorrentsService } from './torrents/torrents.service';
import { TransmissionService } from './torrents/transmission.service';
import { LibgenService } from './lib/libgen.service';
import { LibgenClient } from './lib/libgen-client';
import { ProxyMiddleware } from './middlewares/proxy.middleware';
import { StatusController } from './status/status.controller';
import { StatusService } from './status/status.service';
import { HealthController } from './health/health.controller';
import { ConfigModule } from './config.module';
import { DbModule } from './db.module';
import { routes } from './routes';
import { Calibre } from 'node-calibre';
import { QueuedCalibreService } from './ebooks/queued-calibre.service';
import { ApiKeyGuard } from './auth/apikey.guard';
import { JwtGuard } from './auth/jwt.guard';
import { JwtOrApiKeyGuard } from './auth/jwt-or-api-key.guard';

@Module({
  imports: [
    ConfigModule,
    DbModule.forRoot(),
    MulterModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (config: ConfigService) => ({
        dest: config.config.files.uploadDir,
      }),
      inject: [ConfigService],
    }),
    PassportModule,
    JwtModule.registerAsync({
      imports: [ConfigModule],
      useFactory: async (config: ConfigService) => ({
        secret: Buffer.from(config.config.auth.jwtSecret),
      }),
      inject: [ConfigService],
    }),
    HttpModule,
  ],
  controllers: [
    FileController,
    FileShareController,
    AuthController,
    EbookController,
    SettingsController,
    TorrentsController,
    StatusController,
    HealthController,
  ],
  providers: [
    FileService,
    FileShareService,
    {
      provide: Calibre,
      useClass: QueuedCalibreService,
    },
    {
      provide: CalibreService,
      useFactory: async (config: ConfigService, log: Logger, calibre: Calibre) => {
        if (config.config.ebooks.useCalibre) {
          return new RealCalibreService(calibre, config.config.ebooks.homeDir, log, routes.ebooks);
        } else {
          return new StubCalibreService(config, log);
        }
      },
      inject: [ConfigService, Logger, Calibre],
    },
    {
      provide: NewspaperCalibreService,
      useFactory: async (config: ConfigService, log: Logger, calibre: Calibre) => {
        if (config.config.newspapers.useCalibre) {
          return new RealCalibreService(calibre, config.config.newspapers.homeDir, log, routes.newspapers);
        } else {
          return new StubCalibreService(config, log, routes.newspapers);
        }
      },
      inject: [ConfigService, Logger, Calibre],
    },
    {
      provide: FileValidationPipe,
      useClass: FileValidationPipe,
      scope: Scope.REQUEST,
    },
    {
      provide: APP_PIPE,
      useClass: BooleanPipe,
    },
    {
      provide: APP_PIPE,
      useClass: DatePipe,
    },
    AuthService,
    EbookService,
    UpdateService,
    SettingsService,
    Logger,
    TorrentsService,
    TransmissionService,
    LibgenClient,
    LibgenService,
    StatusService,
    ApiKeyGuard,
    JwtGuard,
    JwtOrApiKeyGuard,
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(ProxyMiddleware, FilesMiddleware, EbooksMiddleware, ClientMiddleware)
    .forRoutes({
      path: '{*splat}',
      method: RequestMethod.GET,
    });
  }
}
