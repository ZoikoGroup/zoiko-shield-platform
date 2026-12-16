import { Test, TestingModule } from '@nestjs/testing';
import { SlackChannelService } from './slack-channel.service';

describe('SlackChannelService', () => {
  let service: SlackChannelService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SlackChannelService],
    }).compile();

    service = module.get<SlackChannelService>(SlackChannelService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
    expect(service.channelType).toBe('SLACK');
  });

  it('should fail closed with SLACK_NOT_CONFIGURED when webhook URL is unset (R08)', async () => {
    delete process.env.SLACK_NOTIFICATION_WEBHOOK_URL;
    const res = await service.send({
      recipientPrincipalId: 'p-1',
      subject: 'Critical Alert',
      body: 'Suspicious login detected',
    });

    expect(res.delivered).toBe(false);
    expect(res.errorCode).toBe('SLACK_NOT_CONFIGURED');
  });
});
