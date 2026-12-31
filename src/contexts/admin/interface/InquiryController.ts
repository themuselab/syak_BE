import { Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { Errors } from '../../../shared/errors/AppError';

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** @아이디, 아이디, 프로필 주소를 모두 아이디로 맞춘다 */
export function instagramId(value: unknown): string | null {
  const raw = text(value, 300);
  if (!raw) return null;
  const id = raw.replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, '').replace(/^@/, '').split(/[/?#\s]/)[0];
  return id ? id.toLowerCase().slice(0, 100) : null;
}

export class InquiryController {
  constructor(private readonly rds: Pool) {}

  // SO-000a: 공개 도입 문의. 구글폼 스크립트는 instagram(필수)과 contact(선택)만 보낸다.
  submit = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const instagram = instagramId(body.instagram);
      const [shopName, gu, category] = [text(body.shopName, 100), text(body.gu, 50), text(body.category, 50)];
      const contact = text(body.contact, 200) ?? (instagram && `@${instagram}`);
      if (!instagram && (!shopName || !contact || !gu || !category)) {
        return next(Errors.validation({ required: 'instagram 또는 shopName, contact, gu, category가 필요합니다' }));
      }
      // 폼 스크립트가 같은 제출을 다시 보내도 한 건만 남긴다
      await this.rds.query(
        `INSERT INTO shop_inquiries (shop_name, contact, gu, category, note, instagram)
         SELECT $1::text, $2::text, $3::text, $4::text, $5::text, $6::text
          WHERE $6::text IS NULL OR NOT EXISTS (
            SELECT 1 FROM shop_inquiries
             WHERE instagram = $6 AND contact = $2 AND status = 'pending' AND created_at > now() - interval '10 minutes')`,
        [shopName, contact, gu, category, text(body.note, 1000), instagram],
      );
      res.status(201).json({ ok: true });
    } catch (err) { next(err); }
  };
}
