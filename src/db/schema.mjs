export const schema = `
CREATE TABLE IF NOT EXISTS settings (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  site TEXT NOT NULL, clock INTEGER NOT NULL, secret TEXT NOT NULL, signing TEXT NOT NULL, public TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS staff (
  id TEXT PRIMARY KEY, role TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS issuers (
  id TEXT PRIMARY KEY, generation INTEGER NOT NULL UNIQUE,
  public TEXT NOT NULL, private TEXT NOT NULL, fingerprint TEXT NOT NULL UNIQUE,
  created INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 0,
  retired INTEGER, retire_reason TEXT, retire_by TEXT REFERENCES staff
) STRICT;
CREATE TABLE IF NOT EXISTS successions (
  id TEXT PRIMARY KEY, generation INTEGER NOT NULL UNIQUE,
  old_issuer TEXT NOT NULL REFERENCES issuers(id),
  new_issuer TEXT NOT NULL REFERENCES issuers(id),
  starts INTEGER NOT NULL, window_end INTEGER NOT NULL,
  checkpoint_seq INTEGER NOT NULL, checkpoint_head TEXT NOT NULL,
  instrument TEXT, signature TEXT,
  proposed_by TEXT NOT NULL REFERENCES staff, proposed_at INTEGER NOT NULL,
  approved_by TEXT REFERENCES staff, approved_at INTEGER, approval_note TEXT,
  status TEXT NOT NULL, cancelled_at INTEGER, cancel_note TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS issuer_retirements (
  id TEXT PRIMARY KEY, issuer TEXT NOT NULL REFERENCES issuers(id),
  retired_at INTEGER NOT NULL, reason TEXT NOT NULL,
  instrument TEXT NOT NULL, signature TEXT NOT NULL,
  decided_by TEXT NOT NULL REFERENCES staff
) STRICT;
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, starts INTEGER NOT NULL, ends INTEGER NOT NULL, ttl INTEGER NOT NULL,
  title TEXT NOT NULL, closed INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS room_staff (
  room TEXT NOT NULL REFERENCES rooms, staff TEXT NOT NULL REFERENCES staff,
  PRIMARY KEY(room,staff)
) STRICT;
CREATE TABLE IF NOT EXISTS seats (
  id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms, label TEXT NOT NULL, disabled INTEGER
) STRICT;
CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY, label TEXT NOT NULL, enrolled_by TEXT NOT NULL REFERENCES staff,
  epoch INTEGER NOT NULL DEFAULT 1, suspended INTEGER, reason TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS memberships (
  person TEXT NOT NULL REFERENCES people, room TEXT NOT NULL REFERENCES rooms,
  admitted INTEGER NOT NULL, removed INTEGER, PRIMARY KEY(person,room)
) STRICT;
CREATE TABLE IF NOT EXISTS credentials (
  id TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people, pub TEXT NOT NULL,
  fingerprint TEXT NOT NULL UNIQUE, epoch INTEGER NOT NULL,
  starts INTEGER NOT NULL, ends INTEGER NOT NULL, revoked INTEGER
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS active_credential ON credentials(person) WHERE revoked IS NULL;
CREATE TABLE IF NOT EXISTS challenges (
  id TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people, room TEXT NOT NULL REFERENCES rooms,
  seat TEXT NOT NULL REFERENCES seats, credential TEXT NOT NULL REFERENCES credentials,
  epoch INTEGER NOT NULL, nonce TEXT NOT NULL UNIQUE, created INTEGER NOT NULL,
  expires INTEGER NOT NULL, proved INTEGER, proof TEXT, closed INTEGER, reason TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS live_challenges ON challenges(seat,person,expires) WHERE closed IS NULL;
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, challenge TEXT NOT NULL UNIQUE REFERENCES challenges,
  person TEXT NOT NULL REFERENCES people, room TEXT NOT NULL REFERENCES rooms, seat TEXT NOT NULL REFERENCES seats,
  credential TEXT NOT NULL REFERENCES credentials, epoch INTEGER NOT NULL,
  witness TEXT NOT NULL REFERENCES staff, opened INTEGER NOT NULL, expires INTEGER NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0, ended INTEGER, reason TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS in_room ON sessions(room,seat,person,expires) WHERE ended IS NULL;
CREATE TABLE IF NOT EXISTS recoveries (
  id TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people, epoch INTEGER NOT NULL,
  opener TEXT NOT NULL REFERENCES staff, opened INTEGER NOT NULL, expires INTEGER NOT NULL,
  pub TEXT NOT NULL, fingerprint TEXT NOT NULL, nonce TEXT NOT NULL UNIQUE,
  proof TEXT, confirmed_by TEXT REFERENCES staff, ended INTEGER, reason TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS declarations (
  id TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES people, room TEXT NOT NULL REFERENCES rooms,
  session TEXT NOT NULL REFERENCES sessions, topic TEXT NOT NULL, revision INTEGER NOT NULL,
  previous TEXT REFERENCES declarations, material TEXT NOT NULL, assistance TEXT NOT NULL,
  author_signature TEXT NOT NULL, counter INTEGER NOT NULL, submitted INTEGER NOT NULL,
  reviewer TEXT REFERENCES staff, decision TEXT, decided INTEGER, note TEXT,
  UNIQUE(person,room,topic,revision)
) STRICT;
CREATE TABLE IF NOT EXISTS certificates (
  id TEXT PRIMARY KEY, declaration TEXT NOT NULL UNIQUE REFERENCES declarations,
  audience TEXT NOT NULL, pseudonym TEXT NOT NULL, issued INTEGER NOT NULL,
  expires INTEGER NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL,
  reviewed_by TEXT NOT NULL REFERENCES staff, issuer TEXT NOT NULL REFERENCES issuers(id),
  revoked INTEGER, reason TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS verifications (
  id TEXT PRIMARY KEY, certificate TEXT NOT NULL REFERENCES certificates,
  verifier TEXT NOT NULL REFERENCES staff, audience TEXT NOT NULL,
  slot TEXT NOT NULL, checked INTEGER NOT NULL, UNIQUE(certificate,slot)
) STRICT;
CREATE TABLE IF NOT EXISTS exhibits (
  id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms, label TEXT NOT NULL,
  starts INTEGER NOT NULL, ends INTEGER NOT NULL, capacity INTEGER NOT NULL,
  owner TEXT NOT NULL REFERENCES staff, approved_by TEXT REFERENCES staff, approval_note TEXT,
  closed INTEGER, close_note TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS exhibit_desks (
  exhibit TEXT NOT NULL REFERENCES exhibits, desk TEXT NOT NULL, PRIMARY KEY(exhibit,desk)
) STRICT;
CREATE TABLE IF NOT EXISTS exhibit_arrivals (
  id TEXT PRIMARY KEY, exhibit TEXT NOT NULL REFERENCES exhibits, desk TEXT NOT NULL,
  certificate TEXT NOT NULL REFERENCES certificates, alias TEXT NOT NULL,
  verifier TEXT NOT NULL REFERENCES staff, checked INTEGER NOT NULL,
  UNIQUE(exhibit,alias), FOREIGN KEY(exhibit,desk) REFERENCES exhibit_desks(exhibit,desk)
) STRICT;
CREATE TABLE IF NOT EXISTS seat_repairs (
  id TEXT PRIMARY KEY, seat TEXT NOT NULL REFERENCES seats, hindered INTEGER NOT NULL,
  opened INTEGER NOT NULL, proposer TEXT NOT NULL REFERENCES staff,
  proof TEXT NOT NULL UNIQUE, note TEXT NOT NULL, decision TEXT, decided INTEGER,
  reviewer TEXT REFERENCES staff, review_note TEXT
) STRICT;
CREATE TABLE IF NOT EXISTS status_editions (
  id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms, audience TEXT NOT NULL,
  issued INTEGER NOT NULL, expires INTEGER NOT NULL, body TEXT NOT NULL, signature TEXT NOT NULL,
  issuer TEXT NOT NULL REFERENCES issuers(id)
) STRICT;
CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY, request TEXT NOT NULL UNIQUE, actor TEXT NOT NULL, at INTEGER NOT NULL,
  kind TEXT NOT NULL, payload TEXT NOT NULL, result TEXT NOT NULL, previous TEXT NOT NULL, hash TEXT NOT NULL UNIQUE
) STRICT;
`;
