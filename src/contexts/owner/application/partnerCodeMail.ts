import { PartnerCodeMail } from '../ports/IPartnerCodeMailer';

const LINK = 'https://owner.themuselab.kr/link';

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** 매장 인증 코드 메일의 제목과 본문 */
export function partnerCodeMail({ shopName, code, expiresAt }: PartnerCodeMail): {
  subject: string; text: string; html: string;
} {
  const name = shopName.replace(/\s+/g, ' ').trim();
  const until = new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'long', hour: 'numeric', minute: '2-digit',
  }).format(expiresAt);

  const text = [
    `${name} 매장 인증 코드예요.`, '', code, '',
    `1. ${LINK} 에서 로그인해 주세요.`,
    '2. 위 코드 8자리를 입력하면 매장이 연동돼요.', '',
    `${until}까지 한 번만 쓸 수 있어요. 다른 사람에게 알려주지 마세요.`,
    '신청한 적이 없다면 이 메일을 무시해 주세요. 궁금한 점은 이 메일에 답장해 주세요.',
  ].join('\n');

  const html = `<!doctype html><html lang="ko"><body style="margin:0;background:#f1f3f5;padding:32px 16px;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#212529">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:12px"><tr><td style="padding:32px 28px">
<p style="margin:0 0 24px;font-size:20px;font-weight:800;color:#d23e6a">syak</p>
<h1 style="margin:0 0 8px;font-size:20px;line-height:1.4">매장 인증 코드예요</h1>
<p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#495057">${escapeHtml(name)}</p>
<p style="margin:0 0 24px;padding:20px 8px;background:#f8f9fa;border-radius:8px;text-align:center;font-family:Menlo,Consolas,monospace;font-size:28px;font-weight:700;letter-spacing:4px">${escapeHtml(code)}</p>
<p style="margin:0 0 20px;font-size:15px;line-height:1.6">사장님 웹에 로그인한 뒤 코드 8자리를 입력하면 매장이 연동돼요.</p>
<a href="${LINK}" style="display:block;padding:14px;background:#d23e6a;border-radius:8px;color:#ffffff;font-size:15px;font-weight:700;text-align:center;text-decoration:none">코드 입력하러 가기</a>
<p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#6c757d">${until}까지 한 번만 쓸 수 있어요. 다른 사람에게 알려주지 마세요.<br>신청한 적이 없다면 이 메일을 무시해 주세요. 궁금한 점은 이 메일에 답장해 주세요.</p>
</td></tr></table></td></tr></table></body></html>`;

  return { subject: `[샥] ${name} 매장 인증 코드`, text, html };
}
