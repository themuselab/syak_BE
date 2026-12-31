-- 구글폼 도입 문의(인스타그램 아이디·연락 수단)와 코드 발송 기록. 서버 기동 시 자동 실행된다(inquiryMigration.ts).
ALTER TABLE shop_inquiries
  ALTER COLUMN shop_name DROP NOT NULL,
  ALTER COLUMN gu DROP NOT NULL,
  ALTER COLUMN category DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS instagram TEXT,
  ADD COLUMN IF NOT EXISTS email TEXT,
  ADD COLUMN IF NOT EXISTS shop_id TEXT,
  ADD COLUMN IF NOT EXISTS code_sent_at TIMESTAMPTZ;
