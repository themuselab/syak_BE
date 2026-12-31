import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { partnerCodeMail } from '../application/partnerCodeMail';
import { IPartnerCodeMailer, PartnerCodeMail } from '../ports/IPartnerCodeMailer';

/**
 * AWS SES 발송. 자격증명은 ECS 태스크 역할(syakTaskRole)의 ses:SendEmail 권한을 쓴다.
 * PARTNER_MAIL_FROM: 발신 주소(SES에서 인증한 도메인), PARTNER_MAIL_REPLY_TO: 답장 받을 주소.
 */
export class SesPartnerCodeMailer implements IPartnerCodeMailer {
  private client?: SESv2Client;

  async send(mail: PartnerCodeMail): Promise<void> {
    const from = process.env.PARTNER_MAIL_FROM;
    const replyTo = process.env.PARTNER_MAIL_REPLY_TO;
    if (!from) throw new Error('PARTNER_MAIL_FROM is not configured');
    this.client ??= new SESv2Client({ region: process.env.AWS_DEFAULT_REGION || 'ap-northeast-2' });
    const { subject, text, html } = partnerCodeMail(mail);
    const utf8 = (Data: string) => ({ Data, Charset: 'UTF-8' });
    await this.client.send(new SendEmailCommand({
      FromEmailAddress: from,
      ReplyToAddresses: replyTo ? [replyTo] : undefined,
      Destination: { ToAddresses: [mail.to] },
      Content: { Simple: { Subject: utf8(subject), Body: { Text: utf8(text), Html: utf8(html) } } },
    }));
  }
}
