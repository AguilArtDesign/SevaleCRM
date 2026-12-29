import { BadRequestException, Body, Controller, Get, Post, Query } from '@nestjs/common';
import { smsPreviewSchema, smsRecipientListQuerySchema, smsSendSchema } from '@sevale/validation';
import type { ZodType } from 'zod';
import { RequirePermissions } from '../permissions/require-permissions.decorator.js';
import { SmsRecipientsService } from './sms-recipients.service.js';
import { SmsService } from './sms.service.js';

function parseInput<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  throw new BadRequestException({
    success: false,
    error: {
      code: 'VALIDATION_ERROR',
      message: result.error.issues[0]?.message || 'Los datos enviados no son válidos.',
    },
  });
}

/**
 * Panel de SMS de Marketing. La lectura exige `marketing.read` y el envío `marketing.send`; hoy
 * ambos son exclusivos de `ADMIN` mientras la funcionalidad está en desarrollo. El envío no expone
 * la clave ni llama al proveedor si faltan las credenciales.
 */
@Controller('marketing/sms')
@RequirePermissions('marketing.read')
export class MarketingSmsController {
  constructor(
    private readonly sms: SmsService,
    private readonly recipients: SmsRecipientsService,
  ) {}

  @Get('status')
  status() {
    return {
      configured: Boolean(
        process.env.SMS_SERVICE_API_URL?.trim() && process.env.SMS_SERVICE_API_KEY?.trim(),
      ),
    };
  }

  @Get('recipients')
  listRecipients(@Query() query: unknown) {
    return this.recipients.list(parseInput(smsRecipientListQuerySchema, query));
  }

  @Post('preview')
  preview(@Body() body: unknown) {
    return this.sms.previewMessage(parseInput(smsPreviewSchema, body).text);
  }

  @Post('messages')
  @RequirePermissions('marketing.send')
  send(@Body() body: unknown) {
    return this.sms.sendMessage(parseInput(smsSendSchema, body));
  }
}
