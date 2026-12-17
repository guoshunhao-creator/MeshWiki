/**
 * Operat 自己的表（前缀 op_），不读 chat_* 等其他模块的表。
 * 迁移按顺序执行、版本记在 meta 表的 operat_schema_version（与宿主服务器的迁移互不影响）；每条只能是一句 SQL。
 */
export interface OpDb {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

const MIGRATIONS: string[] = [
  // 动作：params 含收件人邮箱（只在服务器内用，发给前端前去掉）；同一发起人的 idempotency_key 唯一
  `CREATE TABLE IF NOT EXISTS op_actions (
     id               TEXT PRIMARY KEY,
     kind             TEXT NOT NULL,
     actor_id         TEXT NOT NULL,
     actor            JSONB NOT NULL,
     source           JSONB NOT NULL,
     params           JSONB NOT NULL,
     target           TEXT NOT NULL,
     status           TEXT NOT NULL,
     missing          JSONB NOT NULL DEFAULT '[]'::jsonb,
     warnings         JSONB NOT NULL DEFAULT '[]'::jsonb,
     result           JSONB,
     error            TEXT,
     idempotency_key  TEXT NOT NULL,
     run_at           BIGINT,
     created_at       BIGINT NOT NULL,
     updated_at       BIGINT NOT NULL,
     UNIQUE (actor_id, idempotency_key)
   )`,
  `CREATE INDEX IF NOT EXISTS op_actions_actor ON op_actions (actor_id, created_at)`,
  `CREATE INDEX IF NOT EXISTS op_actions_queued ON op_actions (status, run_at)`,
  // 审计：谁、何时、对哪个落点、结果摘要（不含正文和凭据）
  `CREATE TABLE IF NOT EXISTS op_audit (
     id         TEXT PRIMARY KEY,
     action_id  TEXT NOT NULL,
     actor_id   TEXT NOT NULL,
     kind       TEXT NOT NULL,
     event      TEXT NOT NULL,
     target     TEXT,
     summary    TEXT NOT NULL,
     at         BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS op_audit_actor ON op_audit (actor_id, at)`,
  // 外部连接（L2 / L3：SMTP、CalDAV、Google…）：owner 为 account:<ID> 或 group:<ID>；凭据加密保存
  `CREATE TABLE IF NOT EXISTS op_connections (
     id            TEXT PRIMARY KEY,
     owner         TEXT NOT NULL,
     provider      TEXT NOT NULL,
     capabilities  JSONB NOT NULL,
     label         TEXT NOT NULL,
     config        JSONB NOT NULL DEFAULT '{}'::jsonb,
     secret        TEXT,
     status        TEXT NOT NULL DEFAULT 'ok',
     created_at    BIGINT NOT NULL,
     updated_at    BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS op_connections_owner ON op_connections (owner)`,
  // 缺省落点：owner + 动作类型 → 落点 ID（本人上次确认时用的）
  `CREATE TABLE IF NOT EXISTS op_defaults (
     owner   TEXT NOT NULL,
     kind    TEXT NOT NULL,
     target  TEXT NOT NULL,
     PRIMARY KEY (owner, kind)
   )`,
  // 本群的纪要位置（owner 为 group:<ID>）：account_id 为设置它的群主（用他的连接写入）
  `ALTER TABLE op_defaults ADD COLUMN IF NOT EXISTS account_id TEXT`,
];

export async function migrateOperat(db: OpDb): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const r = await db.query<{ value: string }>(`SELECT value FROM meta WHERE key = 'operat_schema_version'`);
  for (let v = Number(r.rows[0]?.value ?? 0); v < MIGRATIONS.length; v++) {
    await db.query(MIGRATIONS[v]!);
    await db.query(`INSERT INTO meta (key, value) VALUES ('operat_schema_version', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [String(v + 1)]);
  }
}
