export interface PartnerCodeMail {
  to: string;
  shopName: string;
  code: string;
  expiresAt: Date;
}

export interface IPartnerCodeMailer {
  send(mail: PartnerCodeMail): Promise<void>;
}
