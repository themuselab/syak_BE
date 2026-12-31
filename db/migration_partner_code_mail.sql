-- 파트너 코드 수신 이메일과 발송 결과(sent | failed). 서버 기동 시에도 같은 내용을 실행한다.
ALTER TABLE partner_codes
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS mail_status TEXT;
