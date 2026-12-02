import { Module } from '@nestjs/common';
import { OrdersController } from './orders.controller.js';
import { OrderCommentsController } from './order-comments.controller.js';
import { OrdersRepository } from './orders.repository.js';
import { OrdersService } from './orders.service.js';
import { N8nApiKeyGuard } from '../integrations/n8n/n8n-api-key.guard.js';
import { WooOrderInboundController } from './woo-order-inbound.controller.js';
import { WooOrderInboundRepository } from './woo-order-inbound.repository.js';
import { WooOrderInboundService } from './woo-order-inbound.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { WooOrderOutboundService } from './woo-order-outbound.service.js';
import { ShipmentSyncService } from './shipment-sync.service.js';
import { SiigoQuotationService } from './siigo-quotation.service.js';
import { OrderEventPublisher } from './order-event-publisher.service.js';
import { OrderEventsRepository } from './order-events.repository.js';
import { OrderEventsService } from './order-events.service.js';
import { LogsModule } from '../integration-logs/logs.module.js';
import { NotificationsModule } from '../notifications/notifications.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';

@Module({
  imports: [AuthModule, IntegrationsModule, NotificationsModule, RealtimeModule, LogsModule],
  controllers: [OrdersController, WooOrderInboundController, OrderCommentsController],
  providers: [
    OrdersRepository,
    OrdersService,
    N8nApiKeyGuard,
    WooOrderInboundRepository,
    WooOrderInboundService,
    WooOrderOutboundService,
    ShipmentSyncService,
    SiigoQuotationService,
    OrderEventPublisher,
    OrderEventsRepository,
    OrderEventsService,
  ],
})
export class OrdersModule {}
