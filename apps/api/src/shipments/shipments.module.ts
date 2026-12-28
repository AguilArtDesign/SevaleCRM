import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../integrations/integrations.module.js';
import { ShipmentsController } from './shipments.controller.js';
import { ShipmentsRepository } from './shipments.repository.js';
import { ShipmentsService } from './shipments.service.js';

/**
 * Solo lectura: el panel lista lo que ya está listo para despachar. Asignar la guía y la
 * transportadora sigue pasando por el endpoint de Pedidos, que es donde vive la regla de qué
 * operación puede llevar envío. El rastreo de novedades consulta la API de la transportadora
 * (Coordinadora o FedEx) a través de Integraciones.
 */
@Module({
  imports: [IntegrationsModule],
  controllers: [ShipmentsController],
  providers: [ShipmentsRepository, ShipmentsService],
})
export class ShipmentsModule {}
