/**
 * 인증코드 입력 실패 횟수와 잠금 시각. server.ts 기동 시 멱등 실행한다.
 * db/migration_partner_code_lock.sql 과 같은 내용이므로 함께 고친다.
 */
export const PARTNER_CODE_LOCK_MIGRATION_SQL = `
ALTER TABLE owner_accounts
  ADD COLUMN IF NOT EXISTS code_fail_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS code_locked_until TIMESTAMPTZ;
`;
