import { Module } from '@nestjs/common';
import { HealthController } from './health.controller.js';
import { HealthService } from './health.service.js';
import { ConfigController } from './config/config.controller.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './auth/auth.module.js';
import { UsersModule } from './users/users.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { IntegrationsModule } from './integrations/integrations.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { CustomersModule } from './customers/customers.module.js';
import { OrdersModule } from './orders/orders.module.js';
import { ShipmentsModule } from './shipments/shipments.module.js';
import { CouponsModule } from './coupons/coupons.module.js';
import { AgreementsModule } from './agreements/agreements.module.js';
import { ProspectsModule } from './prospects/prospects.module.js';
import { LogsModule } from './integration-logs/logs.module.js';
import { LoyaltyModule } from './loyalty/loyalty.module.js';
import { MarketingModule } from './marketing/marketing.module.js';

@Module({
  imports: [
    DatabaseModule,
    AuthModule,
    RealtimeModule,
    NotificationsModule,
    UsersModule,
    InventoryModule,
    IntegrationsModule,
    CustomersModule,
    OrdersModule,
    ShipmentsModule,
    CouponsModule,
    AgreementsModule,
    ProspectsModule,
    LogsModule,
    LoyaltyModule,
    MarketingModule,
  ],
  controllers: [HealthController, ConfigController],
  providers: [HealthService],
})
export class AppModule {}
