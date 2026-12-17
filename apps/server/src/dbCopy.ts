import { openDb, type Db } from './db';

/**
 * 把一个数据库的全部数据复制到 PostgreSQL（如本机的 PGlite → 云端的 PostgreSQL）。
 * 目标库先按同一套迁移建好表；要求目标库为空（没有账号），避免覆盖已有数据。
 * 按建表顺序逐表复制（外键依赖在前的先复制），整个过程在一个事务里，失败则目标库不变；最后校正自增序号。
 */
export async function copyDatabase(source: Db, targetUrl: string, log: (s: string) => void = console.log): Promise<{ tables: number; rows: number }> {
  // 先让目标库迁移到最新结构
  await (await openDb(undefined, targetUrl)).close();

  const tables = (
    await source.query<{ name: string }>(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = current_schema() AND c.relkind = 'r' AND c.relname <> 'meta' ORDER BY c.oid`,
    )
  ).rows.map((r) => r.name);

  const { default: pg } = await import('pg');
  const target = new pg.Client({ connectionString: targetUrl });
  await target.connect();
  let total = 0;
  try {
    const used = await target.query<{ n: string }>(`SELECT count(*) AS n FROM accounts`).catch(() => ({ rows: [{ n: '0' }] }));
    if (Number(used.rows[0]?.n) > 0) throw new Error('目标数据库已有数据（accounts 不为空），为避免覆盖已停止');
    await target.query('BEGIN');
    // 有权限时暂停外键检查（同一张表里互相引用的行不必排序）；没有权限时按建表顺序复制也能满足外键
    await target.query(`SET LOCAL session_replication_role = replica`).catch(async () => {
      await target.query('ROLLBACK');
      await target.query('BEGIN');
    });
    const targetTables = new Set((await target.query<{ name: string }>(`SELECT tablename AS name FROM pg_tables WHERE schemaname = current_schema()`)).rows.map((r) => r.name));
    for (const table of tables) {
      if (!targetTables.has(table)) {
        log(`跳过 ${table}（目标库没有这张表）`);
        continue;
      }
      const cols = (
        await source.query<{ name: string; type: string }>(
          `SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`,
          [table],
        )
      ).rows;
      const json = new Set(cols.filter((c) => c.type === 'json' || c.type === 'jsonb').map((c) => c.name));
      const names = cols.map((c) => `"${c.name}"`).join(', ');
      let copied = 0;
      const BATCH = 200;
      for (let offset = 0; ; offset += BATCH) {
        const rows = (await source.query<Record<string, unknown>>(`SELECT * FROM "${table}" ORDER BY ctid LIMIT ${BATCH} OFFSET ${offset}`)).rows;
        if (!rows.length) break;
        const params: unknown[] = [];
        const values = rows.map((r) => `(${cols.map((c) => {
          const v = r[c.name];
          params.push(v !== null && v !== undefined && json.has(c.name) ? JSON.stringify(v) : v);
          return `$${params.length}`;
        }).join(', ')})`);
        await target.query(`INSERT INTO "${table}" (${names}) VALUES ${values.join(', ')}`, params);
        copied += rows.length;
        if (rows.length < BATCH) break;
      }
      total += copied;
      if (copied) log(`${table}：${copied} 行`);
    }
    // 自增序号接着最大值往后
    const serials = (
      await target.query<{ t: string; c: string }>(
        `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND column_default LIKE 'nextval(%'`,
      )
    ).rows;
    for (const s of serials)
      await target.query(`SELECT setval(pg_get_serial_sequence($1, $2), GREATEST(COALESCE((SELECT max("${s.c}") FROM "${s.t}"), 0), 1), (SELECT max("${s.c}") FROM "${s.t}") IS NOT NULL)`, [s.t, s.c]);
    await target.query('COMMIT');
  } catch (e) {
    await target.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    await target.end();
  }
  return { tables: tables.length, rows: total };
}
