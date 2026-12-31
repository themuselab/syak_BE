/**
 * 인증코드 입력 실패 횟수와 잠금 시각, 코드 수신 이메일과 발송 결과. server.ts 기동 시 멱등 실행한다.
 * db/migration_partner_code_lock.sql, db/migration_partner_code_mail.sql 과 같은 내용이므로 함께 고친다.
 */
export const PARTNER_CODE_MIGRATION_SQL = `
ALTER TABLE owner_accounts
  ADD COLUMN IF NOT EXISTS code_fail_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS code_locked_until TIMESTAMPTZ;
ALTER TABLE partner_codes
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS mail_status TEXT;
`;
