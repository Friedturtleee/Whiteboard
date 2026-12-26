-- There are no accounts any more: a board belongs to a sync code, and everybody else comes in through a link.
ALTER TABLE share_links ADD COLUMN role TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('editor', 'viewer'));
DROP TABLE board_members;

-- New boards per network and day. The address itself is not stored, only a hash that changes every day.
CREATE TABLE board_creations (
  network_hash TEXT PRIMARY KEY NOT NULL,
  day INTEGER NOT NULL,
  count INTEGER NOT NULL
);
