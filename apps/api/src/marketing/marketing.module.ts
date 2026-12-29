import { Module } from '@nestjs/common';
import { MarketingSmsController } from './marketing.controller.js';
import { SmsRecipientsService } from './sms-recipients.service.js';
import { SmsService } from './sms.service.js';

@Module({
  controllers: [MarketingSmsController],
  providers: [SmsService, SmsRecipientsService],
})
export class MarketingModule {}
