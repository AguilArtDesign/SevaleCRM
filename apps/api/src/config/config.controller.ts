import { Controller, Get } from '@nestjs/common';
import { commentsDeletionEnabled } from '../common/comments-deletion.js';

/**
 * Banderas operativas que el panel necesita conocer antes de pintar acciones. No son secretos: el
 * servidor sigue siendo quien las aplica, y la interfaz solo deja de ofrecer lo que rechazaría.
 */
@Controller('config')
export class ConfigController {
  @Get()
  getConfig() {
    return { commentsDeletionEnabled: commentsDeletionEnabled() };
  }
}
