import { Module } from '@nestjs/common';
import { AnalyticsServiceController } from './analytics-service.controller';
import { AnalyticsServiceService } from './analytics-service.service';
import {
  AppLogger,
  CorrelationContextService,
  RedisModule,
  SharedModule,
} from '@ai/shared';
import { AnalyticsInternalController } from './analytics-internal.controller';
import { WalReplicationService } from './cdc-change-data-capture/write-ahead-log-replication.service';

@Module({
  imports: [SharedModule, RedisModule],
  controllers: [AnalyticsServiceController, AnalyticsInternalController],
  providers: [
    AnalyticsServiceService,
    AppLogger,
    CorrelationContextService,
    WalReplicationService,
  ],
})
export class AnalyticsServiceModule {}
