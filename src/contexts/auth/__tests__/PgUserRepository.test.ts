import { PGlite } from '@electric-sql/pglite';
import type { Pool } from 'pg';
import { PgUserRepository } from '../infrastructure/PgUserRepository';

const db = new PGlite();
const repo = new PgUserRepository({ query: (sql: string, params: unknown[]) => db.query(sql, params) } as unknown as Pool);
beforeAll(() => db.exec('CREATE TABLE users(id text PRIMARY KEY, nickname text, profile_image text)'), 30_000);
afterAll(() => db.close());

it('소셜 로그인은 사용자가 정한 닉네임을 덮지 않고, 비어 있을 때만 채운다', async () => {
  await db.exec("INSERT INTO users VALUES('set','내가정한이름','old'),('null',NULL,'old'),('blank',' ','old')");
  for (const id of ['set', 'null', 'blank']) await repo.syncSocialProfile(id, '소셜이름', 'new');
  await repo.syncSocialProfile('set', null, null);
  expect((await db.query('SELECT * FROM users ORDER BY id')).rows).toEqual([
    { id: 'blank', nickname: '소셜이름', profile_image: 'new' },
    { id: 'null', nickname: '소셜이름', profile_image: 'new' },
    { id: 'set', nickname: '내가정한이름', profile_image: 'new' },
  ]);
});
