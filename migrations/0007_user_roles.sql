ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'free_user'
  CHECK (role IN ('free_user', 'paid_user', 'admin'));
CREATE INDEX idx_users_role_created ON users(role, created_at DESC);
CREATE INDEX idx_users_created ON users(created_at DESC);
