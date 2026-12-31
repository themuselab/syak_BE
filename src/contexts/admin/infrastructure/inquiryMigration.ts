/**
 * 구글폼 도입 문의(인스타그램 아이디·연락 수단)와 코드 발송 기록. server.ts 기동 시 멱등 실행한다.
 * db/migration_inquiries.sql 과 같은 내용이므로 함께 고친다.
 */
export const INQUIRY_MIGRATION_SQL = `
ALTER TABLE shop_inquiries
  ALTER COLUMN shop_name DROP NOT NULL,
  ALTER COLUMN gu DROP NOT NULL,
  ALTER COLUMN category DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS instagram TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS shop_id TEXT,
  ADD COLUMN IF NOT EXISTS code_sent_at TIMESTAMPTZ;
`;
