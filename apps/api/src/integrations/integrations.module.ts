import { Module } from '@nestjs/common';
import { IntegrationsController } from './integrations.controller.js';
import { SiigoTokenRepository } from './siigo/siigo-token.repository.js';
import { SiigoTokenService } from './siigo/siigo-token.service.js';
import { SiigoService } from './siigo/siigo.service.js';
import { ExchangeRateService } from './trm/trm.service.js';
import { WooCommerceService } from './woocommerce/woocommerce.service.js';
import { IntegrationTokenRepository } from './integration-token.repository.js';
import { PuntosColombiaService } from './puntos-colombia/puntos-colombia.service.js';
import { PuntosColombiaTokenService } from './puntos-colombia/puntos-colombia-token.service.js';
import { CoordinadoraTokenService } from './coordinadora/coordinadora-token.service.js';
import { CoordinadoraService } from './coordinadora/coordinadora.service.js';
import { FedexTokenService } from './fedex/fedex-token.service.js';
import { FedexService } from './fedex/fedex.service.js';
import { N8nApiKeyGuard } from './n8n/n8n-api-key.guard.js';
import { SiigoWebhookController } from './n8n/siigo-webhook.controller.js';
import { SiigoWebhookRepository } from './n8n/siigo-webhook.repository.js';
import { SiigoWebhookService } from './n8n/siigo-webhook.service.js';
import { RealtimeModule } from '../realtime/realtime.module.js';

@Module({
  imports: [RealtimeModule],
  controllers: [IntegrationsController, SiigoWebhookController],
  providers: [
    SiigoTokenRepository,
    SiigoTokenService,
    SiigoService,
    ExchangeRateService,
    WooCommerceService,
    IntegrationTokenRepository,
    PuntosColombiaTokenService,
    PuntosColombiaService,
    CoordinadoraTokenService,
    CoordinadoraService,
    FedexTokenService,
    FedexService,
    N8nApiKeyGuard,
    SiigoWebhookRepository,
    SiigoWebhookService,
  ],
  exports: [
    SiigoTokenService,
    SiigoService,
    ExchangeRateService,
    WooCommerceService,
    PuntosColombiaService,
    CoordinadoraTokenService,
    CoordinadoraService,
    FedexTokenService,
    FedexService,
  ],
})
export class IntegrationsModule {}
