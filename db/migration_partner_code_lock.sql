-- 인증코드 입력 실패 횟수와 잠금 시각 (5회 실패 시 10분 잠금). 서버 기동 시에도 같은 내용을 실행한다.
ALTER TABLE owner_accounts
  ADD COLUMN IF NOT EXISTS code_fail_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS code_locked_until TIMESTAMPTZ;
