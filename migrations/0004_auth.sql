CREATE TABLE users (
  id             TEXT PRIMARY KEY NOT NULL,  -- crypto.randomUUID()
  email          TEXT,                       -- 仅保存已验证邮箱
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE oauth_accounts (
  provider         TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,             -- 提供方签发的 sub
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX idx_oauth_accounts_user ON oauth_accounts(user_id);

CREATE TABLE sessions (
  id_hash          TEXT PRIMARY KEY NOT NULL,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE auth_flows (
  state_hash          TEXT PRIMARY KEY NOT NULL,
  provider            TEXT NOT NULL,
  code_verifier       TEXT NOT NULL,         -- 仅用于向 Google 换码
  nonce               TEXT NOT NULL,
  redirect_uri        TEXT NOT NULL,
  return_to           TEXT NOT NULL DEFAULT '/',
  expires_at          INTEGER NOT NULL
);
CREATE INDEX idx_auth_flows_expiry ON auth_flows(expires_at);
