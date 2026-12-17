CREATE TABLE IF NOT EXISTS search_banners (
 id uuid PRIMARY KEY,
 title varchar(50) NOT NULL,
 subtitle varchar(80) NOT NULL DEFAULT '',
 category text NOT NULL CHECK (category IN ('네일','헤어','반영구')),
 position integer NOT NULL CHECK (position BETWEEN 0 AND 9999),
 enabled boolean NOT NULL DEFAULT false,
 artwork bytea,
 revision uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
