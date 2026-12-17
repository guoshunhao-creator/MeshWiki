import { PGlite } from '@electric-sql/pglite';

/**
 * 数据库访问层：只用参数化 SQL，接口与 node-postgres 的 Pool 一致（{ rows }）。
 * 现阶段用 PGlite（进程内的 PostgreSQL，数据存本地目录，不需要 Docker）；
 * 部署到 VPS 时换成 node-postgres 连接真正的 PostgreSQL，SQL 不变。
 */
export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  close(): Promise<void>;
}

/** 按顺序执行的建表脚本；已执行的版本记录在 meta 表 */
const MIGRATIONS: string[] = [
  `CREATE TABLE shares (
     id            TEXT PRIMARY KEY,
     owner_key     TEXT NOT NULL,
     title         TEXT NOT NULL,
     snapshot      JSONB NOT NULL,
     password_hash TEXT,
     expires_at    BIGINT,
     revoked_at    BIGINT,
     view_count    INTEGER NOT NULL DEFAULT 0,
     version       INTEGER NOT NULL DEFAULT 1,
     created_at    BIGINT NOT NULL,
     updated_at    BIGINT NOT NULL
   );
   CREATE INDEX shares_owner ON shares (owner_key, created_at DESC);`,
  // M3e 接收者转化计数（不记录访问者身份）：继续追问、保存到知识库、点击安装引导
  `ALTER TABLE shares ADD COLUMN followup_count INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE shares ADD COLUMN save_count INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE shares ADD COLUMN install_click_count INTEGER NOT NULL DEFAULT 0;`,
  // M6 云端 v1：账号、会话、设备、团队工作区、邀请、工作区共享内容
  `CREATE TABLE accounts (
     id            TEXT PRIMARY KEY,
     email         TEXT NOT NULL UNIQUE,
     password_hash TEXT NOT NULL,
     display_name  TEXT NOT NULL,
     created_at    BIGINT NOT NULL
   );
   CREATE TABLE sessions (
     token_hash   TEXT PRIMARY KEY,
     account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     kind         TEXT NOT NULL,
     device_key   TEXT,
     created_at   BIGINT NOT NULL,
     last_used_at BIGINT NOT NULL,
     expires_at   BIGINT NOT NULL
   );
   CREATE INDEX sessions_account ON sessions (account_id);
   CREATE TABLE devices (
     device_key TEXT PRIMARY KEY,
     account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     name       TEXT NOT NULL,
     linked_at  BIGINT NOT NULL
   );
   CREATE INDEX devices_account ON devices (account_id);
   ALTER TABLE shares ADD COLUMN account_id TEXT;
   CREATE INDEX shares_account ON shares (account_id, created_at DESC);
   CREATE TABLE workspaces (
     id         TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     created_by TEXT NOT NULL REFERENCES accounts(id),
     created_at BIGINT NOT NULL
   );
   CREATE TABLE memberships (
     workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
     account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     role         TEXT NOT NULL,
     joined_at    BIGINT NOT NULL,
     PRIMARY KEY (workspace_id, account_id)
   );
   CREATE INDEX memberships_account ON memberships (account_id);
   CREATE TABLE invites (
     code         TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
     role         TEXT NOT NULL,
     created_by   TEXT NOT NULL REFERENCES accounts(id),
     created_at   BIGINT NOT NULL,
     expires_at   BIGINT NOT NULL,
     max_uses     INTEGER NOT NULL,
     uses         INTEGER NOT NULL DEFAULT 0,
     revoked_at   BIGINT
   );
   CREATE TABLE contributions (
     id           TEXT PRIMARY KEY,
     workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
     account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     local_key    TEXT NOT NULL,
     title        TEXT NOT NULL,
     snapshot     JSONB NOT NULL,
     version      INTEGER NOT NULL DEFAULT 1,
     created_at   BIGINT NOT NULL,
     updated_at   BIGINT NOT NULL,
     UNIQUE (workspace_id, account_id, local_key)
   );
   CREATE INDEX contributions_ws ON contributions (workspace_id, updated_at DESC);`,
  // 套餐：个人套餐挂在账号上；企业套餐挂在组织上（组织名下的工作区按企业套餐计限额与席位）。
  // 等级 free / pro / ultra / max（后两者预留），见 @meshwiki/schema 的 PLANS；变更记入 plan_changes 备查（将来接计费）
  `ALTER TABLE accounts ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';
   ALTER TABLE accounts ADD COLUMN plan_expires_at BIGINT;
   CREATE TABLE organizations (
     id              TEXT PRIMARY KEY,
     name            TEXT NOT NULL,
     plan            TEXT NOT NULL DEFAULT 'free',
     plan_expires_at BIGINT,
     created_by      TEXT NOT NULL REFERENCES accounts(id),
     created_at      BIGINT NOT NULL
   );
   CREATE TABLE org_admins (
     org_id     TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
     account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     role       TEXT NOT NULL,
     added_at   BIGINT NOT NULL,
     PRIMARY KEY (org_id, account_id)
   );
   CREATE INDEX org_admins_account ON org_admins (account_id);
   ALTER TABLE workspaces ADD COLUMN org_id TEXT REFERENCES organizations(id) ON DELETE SET NULL;
   CREATE INDEX workspaces_org ON workspaces (org_id);
   CREATE INDEX workspaces_creator ON workspaces (created_by);
   CREATE TABLE plan_changes (
     id           TEXT PRIMARY KEY,
     subject_kind TEXT NOT NULL,
     subject_id   TEXT NOT NULL,
     from_tier    TEXT NOT NULL,
     to_tier      TEXT NOT NULL,
     expires_at   BIGINT,
     reason       TEXT NOT NULL,
     changed_at   BIGINT NOT NULL
   );
   CREATE INDEX plan_changes_subject ON plan_changes (subject_kind, subject_id, changed_at DESC);`,
  // MeshChat：群、成员（账号或访客）、邀请、消息、纪要、AI 用量。
  // 消息两个计数：seq 决定顺序（新增时分配），rev 标记最后一次变化（新增 / 完成 / 撤回），断线重连按 rev 补发
  `CREATE TABLE chat_groups (
     id           TEXT PRIMARY KEY,
     name         TEXT NOT NULL,
     topic        TEXT NOT NULL DEFAULT '',
     created_by   TEXT NOT NULL REFERENCES accounts(id),
     org_id       TEXT REFERENCES organizations(id) ON DELETE SET NULL,
     ai_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
     last_seq     BIGINT NOT NULL DEFAULT 0,
     last_rev     BIGINT NOT NULL DEFAULT 0,
     created_at   BIGINT NOT NULL,
     updated_at   BIGINT NOT NULL,
     dissolved_at BIGINT
   );
   CREATE INDEX chat_groups_creator ON chat_groups (created_by);
   CREATE INDEX chat_groups_org ON chat_groups (org_id);
   CREATE TABLE chat_members (
     id             TEXT PRIMARY KEY,
     group_id       TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     account_id     TEXT REFERENCES accounts(id) ON DELETE SET NULL,
     guest_key_hash TEXT,
     display_name   TEXT NOT NULL,
     role           TEXT NOT NULL,
     joined_at      BIGINT NOT NULL,
     left_at        BIGINT,
     last_read_seq  BIGINT NOT NULL DEFAULT 0
   );
   CREATE INDEX chat_members_group ON chat_members (group_id);
   CREATE INDEX chat_members_account ON chat_members (account_id);
   CREATE INDEX chat_members_guest ON chat_members (guest_key_hash);
   CREATE TABLE chat_invites (
     code       TEXT PRIMARY KEY,
     group_id   TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     created_by TEXT NOT NULL REFERENCES chat_members(id) ON DELETE CASCADE,
     created_at BIGINT NOT NULL,
     expires_at BIGINT NOT NULL,
     max_uses   INTEGER NOT NULL,
     uses       INTEGER NOT NULL DEFAULT 0,
     revoked_at BIGINT
   );
   CREATE TABLE chat_messages (
     id          TEXT PRIMARY KEY,
     group_id    TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     seq         BIGINT NOT NULL,
     rev         BIGINT NOT NULL,
     sender      TEXT NOT NULL,
     member_id   TEXT,
     sender_name TEXT NOT NULL,
     kind        TEXT NOT NULL,
     content     TEXT NOT NULL,
     meta        JSONB NOT NULL DEFAULT '{}',
     status      TEXT NOT NULL DEFAULT 'done',
     reply_to    TEXT,
     created_at  BIGINT NOT NULL,
     recalled_at BIGINT,
     UNIQUE (group_id, seq)
   );
   CREATE INDEX chat_messages_rev ON chat_messages (group_id, rev);
   CREATE TABLE chat_notes (
     id         TEXT PRIMARY KEY,
     group_id   TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     from_seq   BIGINT NOT NULL,
     to_seq     BIGINT NOT NULL,
     content    JSONB NOT NULL,
     created_by TEXT NOT NULL,
     share_id   TEXT,
     wiki_ref   JSONB,
     created_at BIGINT NOT NULL,
     updated_at BIGINT NOT NULL
   );
   CREATE INDEX chat_notes_group ON chat_notes (group_id, created_at DESC);
   CREATE TABLE ai_usage (
     id           TEXT PRIMARY KEY,
     subject_kind TEXT NOT NULL,
     subject_id   TEXT NOT NULL,
     group_id     TEXT,
     kind         TEXT NOT NULL,
     amount       INTEGER NOT NULL,
     tokens_in    INTEGER,
     tokens_out   INTEGER,
     created_at   BIGINT NOT NULL
   );
   CREATE INDEX ai_usage_subject ON ai_usage (subject_kind, subject_id, kind, created_at);`,
  // MeshChat ↔ MeshWiki 知识接口：工作区内容记录种类与来源（如“来自某群的纪要”）；被讨论否定的知识可标记争议 / 过期
  `ALTER TABLE contributions ADD COLUMN kind TEXT;
   ALTER TABLE contributions ADD COLUMN provenance JSONB;
   CREATE TABLE knowledge_flags (
     id              TEXT PRIMARY KEY,
     contribution_id TEXT NOT NULL REFERENCES contributions(id) ON DELETE CASCADE,
     account_id      TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     reason          TEXT NOT NULL,
     created_at      BIGINT NOT NULL
   );
   CREATE INDEX knowledge_flags_contribution ON knowledge_flags (contribution_id);`,
  // 用户自备的大模型（BYOK）：API Key 加密保存（见 secret.ts）；群主可为群选择自备模型（为空表示平台默认）
  `CREATE TABLE ai_models (
     id           TEXT PRIMARY KEY,
     account_id   TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     name         TEXT NOT NULL,
     preset       TEXT NOT NULL,
     base_url     TEXT NOT NULL,
     model        TEXT NOT NULL,
     api_key_enc  TEXT NOT NULL,
     key_hint     TEXT NOT NULL,
     extra_body   JSONB,
     last_test    JSONB,
     created_at   BIGINT NOT NULL,
     updated_at   BIGINT NOT NULL
   );
   CREATE INDEX ai_models_account ON ai_models (account_id);
   ALTER TABLE chat_groups ADD COLUMN ai_model_id TEXT REFERENCES ai_models(id) ON DELETE SET NULL;`,
  // 中英文界面：账号的界面语言（为空表示跟随浏览器里的选择）与 AI 回复 / 纪要语言（缺省中文；群里按群主的设置）
  `ALTER TABLE accounts ADD COLUMN ui_lang TEXT;
   ALTER TABLE accounts ADD COLUMN ai_lang TEXT NOT NULL DEFAULT 'zh';`,
  // 生成纪要的模型：'chat' 与对话一致（缺省，见下一条）；'platform' 平台默认；否则为群主自备模型的 ID
  `ALTER TABLE chat_groups ADD COLUMN notes_model_id TEXT;`,
  `UPDATE chat_groups SET notes_model_id = 'chat' WHERE notes_model_id IS NULL;
   ALTER TABLE chat_groups ALTER COLUMN notes_model_id SET DEFAULT 'chat';
   ALTER TABLE chat_groups ALTER COLUMN notes_model_id SET NOT NULL;`,
  // 页面风格与明暗（为空表示跟随浏览器里的选择）
  `ALTER TABLE accounts ADD COLUMN ui_theme TEXT;
   ALTER TABLE accounts ADD COLUMN ui_mode TEXT;`,
  // 群选用的平台模型（服务器配置的 ai.models 中的 ID；为空表示平台缺省模型）。群主自备模型仍在 ai_model_id
  `ALTER TABLE chat_groups ADD COLUMN platform_model TEXT;`,
  // MeshChat 朗读声音偏好（JSON：engine、voice、style、rate；为空表示缺省）
  `ALTER TABLE accounts ADD COLUMN tts_prefs TEXT;`,
  // MESH豆与 Mesh ID（规则见 docs/mesh_mesh_id.md）：
  // - bean_ledger：豆流水（wallet_kind account / org；bucket own 自有豆 / plan 套餐豆；delta 正为获得、负为花费），余额由流水汇总
  // - bean_packs：次数包余量；referrals：邀请关系与奖励状态；tts_reads：AI 声音按条计次
  // - 已有账号补发新手注册礼；Mesh ID 在启动时按注册先后补发（跳过保留号，见 assignMeshIds）
  `ALTER TABLE accounts ADD COLUMN mesh_id INTEGER UNIQUE;
   ALTER TABLE accounts ADD COLUMN extra_chat_groups INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE accounts ADD COLUMN extra_storage_gb INTEGER NOT NULL DEFAULT 0;
   CREATE TABLE bean_ledger (
     id          TEXT PRIMARY KEY,
     wallet_kind TEXT NOT NULL,
     wallet_id   TEXT NOT NULL,
     bucket      TEXT NOT NULL,
     delta       INTEGER NOT NULL,
     reason      TEXT NOT NULL,
     item        TEXT,
     ref         TEXT,
     note        TEXT,
     actor_id    TEXT,
     group_id    TEXT,
     created_at  BIGINT NOT NULL
   );
   CREATE INDEX bean_ledger_wallet ON bean_ledger (wallet_kind, wallet_id, created_at);
   CREATE INDEX bean_ledger_reason ON bean_ledger (wallet_id, reason, created_at);
   CREATE TABLE bean_packs (
     wallet_kind TEXT NOT NULL,
     wallet_id   TEXT NOT NULL,
     item        TEXT NOT NULL,
     remaining   INTEGER NOT NULL,
     updated_at  BIGINT NOT NULL,
     PRIMARY KEY (wallet_kind, wallet_id, item)
   );
   CREATE TABLE referrals (
     invitee_id    TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
     inviter_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     invite_code   TEXT NOT NULL,
     group_id      TEXT,
     created_at    BIGINT NOT NULL,
     signup_reward TEXT NOT NULL,
     first_ai_at   BIGINT,
     ai_reward     TEXT
   );
   CREATE INDEX referrals_inviter ON referrals (inviter_id);
   CREATE TABLE tts_reads (
     account_id TEXT NOT NULL,
     message_id TEXT NOT NULL,
     engine     TEXT NOT NULL,
     chars      INTEGER NOT NULL,
     uses       INTEGER NOT NULL,
     updated_at BIGINT NOT NULL,
     PRIMARY KEY (account_id, message_id, engine)
   );
   INSERT INTO bean_ledger (id, wallet_kind, wallet_id, bucket, delta, reason, created_at)
     SELECT 'signup-' || id, 'account', id, 'own', 2, 'signup', created_at FROM accounts;`,
  // 群的“联网”开关（群主开关，缺省关闭；开启后 AI 按需联网搜索，群主付MESH豆）
  `ALTER TABLE chat_groups ADD COLUMN web_search BOOLEAN NOT NULL DEFAULT FALSE;`,
  // MESH豆的价格与额度（管理后台可调）：覆盖缺省值的设置与修改记录
  `CREATE TABLE pricing_overrides (
     key        TEXT PRIMARY KEY,
     value      JSONB NOT NULL,
     updated_by TEXT,
     updated_at BIGINT NOT NULL
   );
   CREATE TABLE pricing_changes (
     id         TEXT PRIMARY KEY,
     key        TEXT NOT NULL,
     from_value JSONB,
     to_value   JSONB,
     reason     TEXT NOT NULL,
     changed_by TEXT,
     changed_at BIGINT NOT NULL
   );`,
  // 增长与运行统计（docs/mesh-增长推广指标体系与埋点开发规范.md）：
  // - events：只记录业务表里没有的信息（邀请落地页访问、@AI 结果与耗时、付费墙、套餐变更快照）；不存消息内容与 IP
  // - activity_days：每人每天一行（day 为北京时间的天序号；kinds / platforms 为位标记；seconds 为心跳累计的有效停留）
  `CREATE TABLE events (
     id         TEXT PRIMARY KEY,
     name       TEXT NOT NULL,
     account_id TEXT,
     visitor    TEXT,
     org_id     TEXT,
     group_id   TEXT,
     platform   TEXT NOT NULL,
     props      JSONB NOT NULL DEFAULT '{}',
     created_at BIGINT NOT NULL
   );
   CREATE INDEX events_name ON events (name, created_at);
   CREATE INDEX events_account ON events (account_id, name);
   CREATE TABLE activity_days (
     day        INTEGER NOT NULL,
     account_id TEXT NOT NULL,
     kinds      INTEGER NOT NULL DEFAULT 0,
     platforms  INTEGER NOT NULL DEFAULT 0,
     seconds    INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (day, account_id)
   );
   CREATE INDEX activity_days_account ON activity_days (account_id, day);`,
  // 调价与下线的防错：
  // - bean_packs 记下最近一次买包的价格与项目名（折算退豆用；missing_since 已不用）
  // - pricing_changes 记下改动前后的生效值与名称（给用户显示调价公告）
  `ALTER TABLE bean_packs ADD COLUMN name TEXT;
   ALTER TABLE bean_packs ADD COLUMN price_beans INTEGER;
   ALTER TABLE bean_packs ADD COLUMN price_uses INTEGER;
   ALTER TABLE bean_packs ADD COLUMN missing_since BIGINT;
   ALTER TABLE pricing_changes ADD COLUMN name TEXT;
   ALTER TABLE pricing_changes ADD COLUMN from_eff JSONB;
   ALTER TABLE pricing_changes ADD COLUMN to_eff JSONB;`,
  // MESH豆精确到小数点后 2 位：付费功能改为每次按单价直接扣豆（如 1 豆 / 10 次 → 每次 0.10 豆），不再买次数包；
  // 旧的次数包在启动时折算成豆退回（beans.convertPacks），bean_packs 之后只留作历史
  // seq：写入顺序（同一毫秒内的多条记录按它排序，如一笔扣费与随后的退回）
  `ALTER TABLE bean_ledger ALTER COLUMN delta TYPE NUMERIC(14,2);
   ALTER TABLE bean_ledger ADD COLUMN seq BIGSERIAL;
   ALTER TABLE pricing_changes ADD COLUMN seq BIGSERIAL;`,
  // 补齐：开发过程中上面两条迁移改过内容，先跑过旧版的库会缺列；这里只补缺的，已有的不动
  `ALTER TABLE bean_packs ADD COLUMN IF NOT EXISTS name TEXT;
   ALTER TABLE bean_packs ADD COLUMN IF NOT EXISTS price_beans INTEGER;
   ALTER TABLE bean_packs ADD COLUMN IF NOT EXISTS price_uses INTEGER;
   ALTER TABLE bean_packs ADD COLUMN IF NOT EXISTS missing_since BIGINT;
   ALTER TABLE pricing_changes ADD COLUMN IF NOT EXISTS name TEXT;
   ALTER TABLE pricing_changes ADD COLUMN IF NOT EXISTS from_eff JSONB;
   ALTER TABLE pricing_changes ADD COLUMN IF NOT EXISTS to_eff JSONB;
   ALTER TABLE bean_ledger ALTER COLUMN delta TYPE NUMERIC(14,2);
   ALTER TABLE bean_ledger ADD COLUMN IF NOT EXISTS seq BIGSERIAL;
   ALTER TABLE pricing_changes ADD COLUMN IF NOT EXISTS seq BIGSERIAL;`,
  // 会议听写：一次听写一行，片段只存转写的文字（录音不保存）；纪要可由听写生成（meeting_id）
  `CREATE TABLE chat_meetings (
     id             TEXT PRIMARY KEY,
     group_id       TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     member_id      TEXT NOT NULL,
     account_id     TEXT NOT NULL,
     started_by     TEXT NOT NULL,
     status         TEXT NOT NULL,
     started_at     BIGINT NOT NULL,
     ended_at       BIGINT,
     end_reason     TEXT,
     last_at        BIGINT NOT NULL,
     seconds        INTEGER NOT NULL DEFAULT 0,
     paid_seconds   INTEGER NOT NULL DEFAULT 0,
     charged_cents  INTEGER NOT NULL DEFAULT 0,
     charged_units  INTEGER NOT NULL DEFAULT 0,
     message_id     TEXT,
     notes_id       TEXT
   );
   CREATE INDEX chat_meetings_group ON chat_meetings (group_id, started_at DESC);
   CREATE TABLE chat_meeting_segments (
     meeting_id  TEXT NOT NULL REFERENCES chat_meetings(id) ON DELETE CASCADE,
     idx         INTEGER NOT NULL,
     offset_ms   INTEGER NOT NULL,
     duration_ms INTEGER NOT NULL,
     text        TEXT NOT NULL,
     created_at  BIGINT NOT NULL,
     PRIMARY KEY (meeting_id, idx)
   );
   ALTER TABLE chat_notes ADD COLUMN meeting_id TEXT;`,
  // 会议听写引擎：群主为群选择（空为缺省）；每场听写记下所用的引擎
  `ALTER TABLE chat_groups ADD COLUMN meeting_engine TEXT;
   ALTER TABLE chat_meetings ADD COLUMN engine TEXT;`,
  // 会议听写区分发言人：每场是否区分、结束时存下的发言者两两相似度；片段按句的文字与发言者；
  // 发言者（平均声音只在听写中保存，结束后清空）；纠正留下的例子（只有相似度，用来自动调整阈值）
  `ALTER TABLE chat_meetings ADD COLUMN diarize BOOLEAN NOT NULL DEFAULT false;
   ALTER TABLE chat_meetings ADD COLUMN speaker_sims JSONB;
   ALTER TABLE chat_meeting_segments ADD COLUMN lines JSONB;
   CREATE TABLE chat_meeting_speakers (
     meeting_id TEXT NOT NULL,
     idx INTEGER NOT NULL,
     name TEXT,
     merged_into INTEGER,
     centroid JSONB,
     weight REAL NOT NULL DEFAULT 0,
     PRIMARY KEY (meeting_id, idx)
   );
   CREATE TABLE speaker_examples (
     meeting_id TEXT NOT NULL,
     key TEXT NOT NULL,
     same BOOLEAN NOT NULL,
     sim REAL NOT NULL,
     created_at BIGINT NOT NULL,
     PRIMARY KEY (meeting_id, key)
   );`,
  // AI 角色：系统角色（owner_id 为空，管理员维护；seed_key 为出厂角色）与个人角色（owner_id 为账号）放在同一张表；
  // 定制系统角色 = 一行 base_id 指向该系统角色的个人行（只存角色设定）；copied_from 为收藏来源；ai_role_log 记后台的修改
  // chat_groups.ai_roles：开启的角色 ID（JSONB 数组，空为只开启系统缺省角色）；ai_default_role：@AI 时回答的角色
  `CREATE TABLE ai_roles (
     id           TEXT PRIMARY KEY,
     owner_id     TEXT,
     seed_key     TEXT UNIQUE,
     seed_rev     INTEGER,
     edited       BOOLEAN NOT NULL DEFAULT false,
     base_id      TEXT,
     base_version INTEGER,
     copied_from  TEXT,
     name_zh      TEXT NOT NULL DEFAULT '',
     name_en      TEXT NOT NULL DEFAULT '',
     desc_zh      TEXT NOT NULL DEFAULT '',
     desc_en      TEXT NOT NULL DEFAULT '',
     prompt_zh    TEXT NOT NULL DEFAULT '',
     prompt_en    TEXT NOT NULL DEFAULT '',
     color        TEXT NOT NULL DEFAULT '#7c3aed',
     version      INTEGER NOT NULL DEFAULT 1,
     status       TEXT NOT NULL DEFAULT 'active',
     is_default   BOOLEAN NOT NULL DEFAULT false,
     sort         INTEGER NOT NULL DEFAULT 0,
     copy_count   INTEGER NOT NULL DEFAULT 0,
     created_at   BIGINT NOT NULL,
     updated_at   BIGINT NOT NULL,
     updated_by   TEXT
   );
   CREATE INDEX ai_roles_owner ON ai_roles (owner_id);
   CREATE UNIQUE INDEX ai_roles_custom ON ai_roles (owner_id, base_id) WHERE base_id IS NOT NULL;
   CREATE TABLE ai_role_log (
     seq        BIGSERIAL PRIMARY KEY,
     role_id    TEXT NOT NULL,
     name       TEXT NOT NULL,
     action     TEXT NOT NULL,
     reason     TEXT NOT NULL,
     operator   TEXT,
     before     JSONB,
     after      JSONB,
     created_at BIGINT NOT NULL
   );
   ALTER TABLE chat_groups ADD COLUMN ai_roles JSONB;
   ALTER TABLE chat_groups ADD COLUMN ai_default_role TEXT;`,
  // 多模态：群文件（用户上传的图片、AI 生成的图片 / 视频 / 音乐 / PPT；文件在磁盘上，表里是元数据）、媒体任务（生成工具的一次调用）、
  // 群的多模态开关（JSONB，空为全部开启）、账号的生成前确认阈值（豆，空为缺省 1 豆，0 为不提醒）
  `CREATE TABLE chat_assets (
     id          TEXT PRIMARY KEY,
     group_id    TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     message_id  TEXT,
     kind        TEXT NOT NULL,
     mime        TEXT NOT NULL,
     ext         TEXT NOT NULL,
     size        BIGINT NOT NULL,
     width       INTEGER,
     height      INTEGER,
     duration_ms INTEGER,
     name        TEXT,
     pages       INTEGER,
     origin      TEXT NOT NULL,
     engine      TEXT,
     prompt      TEXT,
     member_id   TEXT,
     created_at  BIGINT NOT NULL,
     expired_at  BIGINT
   );
   CREATE INDEX chat_assets_group ON chat_assets (group_id, created_at);
   CREATE TABLE chat_media_jobs (
     id          TEXT PRIMARY KEY,
     group_id    TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     message_id  TEXT NOT NULL,
     member_id   TEXT NOT NULL,
     account_id  TEXT NOT NULL,
     tool        TEXT NOT NULL,
     params      JSONB NOT NULL,
     status      TEXT NOT NULL,
     engine      TEXT,
     charges     JSONB,
     est_cents   INTEGER NOT NULL DEFAULT 0,
     cost_cents  INTEGER NOT NULL DEFAULT 0,
     error       TEXT,
     created_at  BIGINT NOT NULL,
     updated_at  BIGINT NOT NULL
   );
   CREATE INDEX chat_media_jobs_status ON chat_media_jobs (status);
   ALTER TABLE chat_groups ADD COLUMN media JSONB;
   ALTER TABLE accounts ADD COLUMN confirm_beans NUMERIC(6,2);`,
  // 图片的文字描述（识图模型生成一次后保存，供不能看图的对话模型使用）
  `ALTER TABLE chat_assets ADD COLUMN caption TEXT;`,
  // 套餐变更的操作人（管理后台修改时记录）
  `ALTER TABLE plan_changes ADD COLUMN changed_by TEXT;`,
  // 生成图片描述的识图模型（回复下面显示实际参与的模型）
  `ALTER TABLE chat_assets ADD COLUMN caption_model TEXT;`,
  // 用户的 AI 创作偏好：每类功能的首选引擎
  `ALTER TABLE accounts ADD COLUMN media_prefs JSONB;`,
  // 匿名发言：群主开关、成员在群里的匿名编号（第一次匿名发言时分配）、消息的匿名编号（chat_messages.member_id 仍记真实发送者，对外不返回）
  `ALTER TABLE chat_groups ADD COLUMN allow_anon BOOLEAN NOT NULL DEFAULT TRUE;
   ALTER TABLE chat_members ADD COLUMN anon_no INTEGER;
   ALTER TABLE chat_messages ADD COLUMN anon INTEGER;`,
  // 讨论要点：每群一份（全群共享），notes_id 为这一版已存成的纪要
  `CREATE TABLE chat_keypoints (
     group_id    TEXT PRIMARY KEY,
     content     JSONB NOT NULL,
     from_seq    BIGINT NOT NULL,
     to_seq      BIGINT NOT NULL,
     created_by  TEXT NOT NULL,
     model       TEXT NOT NULL,
     notes_id    TEXT,
     updated_at  BIGINT NOT NULL
   );`,
  // 新人“对齐群信息”：每个成员最多一份私密简报（仅本人可见），after_seq 为生成时群里最新消息
  `CREATE TABLE chat_briefs (
     member_id   TEXT PRIMARY KEY,
     group_id    TEXT NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
     content     JSONB NOT NULL,
     after_seq   BIGINT NOT NULL,
     model       TEXT NOT NULL,
     created_at  BIGINT NOT NULL
   );`,
  // 收藏的表情（按账号，各设备同步）；文件在媒体目录 _stickers/<账号>/<ID>.<扩展名>，hash 防止重复收藏
  `CREATE TABLE chat_stickers (
     id          TEXT PRIMARY KEY,
     account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     mime        TEXT NOT NULL,
     ext         TEXT NOT NULL,
     size        BIGINT NOT NULL,
     width       INTEGER,
     height      INTEGER,
     hash        TEXT NOT NULL,
     created_at  BIGINT NOT NULL,
     UNIQUE (account_id, hash)
   );
   CREATE INDEX chat_stickers_account ON chat_stickers (account_id, created_at);`,
  // 管理员对账号的其他操作记录（目前只有重置密码）：原因、操作人
  `CREATE TABLE admin_actions (
     id          TEXT PRIMARY KEY,
     account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     kind        TEXT NOT NULL,
     reason      TEXT NOT NULL,
     actor_id    TEXT,
     created_at  BIGINT NOT NULL
   );
   CREATE INDEX admin_actions_account ON admin_actions (account_id, created_at);`,
  // 个人头像：随机编号，文件在媒体目录 _avatars/<编号>.webp
  `ALTER TABLE accounts ADD COLUMN avatar TEXT;`,
  // MeshOperat：账号时区（写日程换算时间用，由 MeshChat 前端上报）；允许同群成员把我加为日程 / 邮件收件人（缺省允许）
  `ALTER TABLE accounts ADD COLUMN tz TEXT;
   ALTER TABLE accounts ADD COLUMN op_contactable BOOLEAN NOT NULL DEFAULT TRUE;`,
  // 个人 MeshWiki 收件箱：服务器写不了扩展本地的知识库，先存在这里，扩展登录后按 rev 增量同步到本地（按 tags 归类）；
  // 删除留下标记（deleted，内容清空），扩展同步时删掉本地副本
  `CREATE TABLE wiki_inbox (
     id          TEXT PRIMARY KEY,
     account_id  TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
     local_key   TEXT NOT NULL,
     kind        TEXT NOT NULL,
     title       TEXT NOT NULL,
     snapshot    JSONB,
     tags        JSONB NOT NULL DEFAULT '[]'::jsonb,
     provenance  JSONB,
     version     INTEGER NOT NULL DEFAULT 1,
     rev         BIGINT NOT NULL,
     deleted     BOOLEAN NOT NULL DEFAULT FALSE,
     created_at  BIGINT NOT NULL,
     updated_at  BIGINT NOT NULL,
     UNIQUE (account_id, local_key)
   );
   CREATE INDEX wiki_inbox_rev ON wiki_inbox (account_id, rev);`,
];

/** 执行迁移需要的最小能力：两种数据库各自实现 */
interface Migrator {
  /** 执行多条语句（无参数） */
  exec(sql: string): Promise<void>;
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** 在一个事务里执行（失败回滚） */
  transaction(fn: (tx: Pick<Migrator, 'exec' | 'query'>) => Promise<void>): Promise<void>;
}

async function migrate(m: Migrator) {
  await m.exec(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const r = await m.query<{ value: string }>(`SELECT value FROM meta WHERE key = 'schema_version'`);
  let version = Number(r.rows[0]?.value ?? 0);
  for (; version < MIGRATIONS.length; version++) {
    await m.transaction(async (tx) => {
      await tx.exec(MIGRATIONS[version]!);
      await tx.query(`INSERT INTO meta (key, value) VALUES ('schema_version', $1) ON CONFLICT (key) DO UPDATE SET value = $1`, [String(version + 1)]);
    });
  }
}

/**
 * 关闭时先等进行中的查询结束，之后的查询直接报错（后台任务如角色初始化不会撞上正在关闭的数据库）
 */
function guarded(run: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>, end: () => Promise<void>): Db {
  const inflight = new Set<Promise<unknown>>();
  let closing = false;
  return {
    query: async <T,>(sql: string, params?: unknown[]) => {
      if (closing) throw new Error('数据库已关闭');
      const p = run<T>(sql, params);
      inflight.add(p);
      try {
        return await p;
      } finally {
        inflight.delete(p);
      }
    },
    close: async () => {
      closing = true;
      await Promise.allSettled([...inflight]);
      await end();
    },
  };
}

/** 打开 PGlite（进程内）数据库；dataDir 为空时使用内存数据库（测试用） */
export async function openPglite(dataDir?: string): Promise<Db> {
  const pg = dataDir ? new PGlite(dataDir) : new PGlite();
  await pg.waitReady;
  await migrate({
    exec: async (sql) => void (await pg.exec(sql)),
    query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await pg.query<T>(sql, params)).rows }),
    transaction: async (fn) =>
      void (await pg.transaction(async (tx) => {
        await fn({ exec: async (sql) => void (await tx.exec(sql)), query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await tx.query<T>(sql, params)).rows }) });
      })),
  });
  return guarded(async <T,>(sql: string, params?: unknown[]) => ({ rows: (await pg.query<T>(sql, params)).rows }), () => pg.close());
}

/**
 * 连接 PostgreSQL（node-postgres 连接池）。用于云端部署：多人团队共用一个 MeshWiki、正式的备份与并发。
 * 类型与 PGlite 保持一致：BIGINT 返回数字（毫秒时间戳、计数），NUMERIC 返回字符串（豆的金额）。
 * schema：使用指定的 schema（不存在时创建）；测试用它让每个测试文件各用一个独立的 schema。
 */
async function openPostgres(url: string, opts: { schema?: string; dropOnClose?: boolean } = {}): Promise<Db> {
  const { default: pg } = await import('pg');
  const base = pg.types.getTypeParser as (oid: number, format?: string) => (v: string) => unknown;
  const types = {
    getTypeParser: ((oid: number, format?: string) => {
      if (oid === 20) return (v: string) => Number(v); // int8
      if (oid === 1016) return (v: string) => (base(1016)(v) as string[]).map(Number); // int8[]
      return base(oid, format);
    }) as unknown as typeof pg.types.getTypeParser,
  };
  const schema = opts.schema && /^[a-z_][a-z0-9_]{0,62}$/.test(opts.schema) ? opts.schema : null;
  if (schema) {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    await admin.end();
  }
  const pool = new pg.Pool({ connectionString: url, types, max: Number(process.env.DATABASE_POOL_MAX) || 10, ...(schema ? { options: `-c search_path=${schema}` } : {}) });
  pool.on('error', (e) => console.error('[db]', e.message));
  const run = async <T,>(sql: string, params?: unknown[]) => ({ rows: (await pool.query(sql, params as unknown[] | undefined)).rows as T[] });
  // 迁移：同一时刻只允许一个实例执行（多实例同时启动时）
  const client = await pool.connect();
  try {
    await client.query(`SELECT pg_advisory_lock(727401)`);
    const on = (c: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => ({
      exec: async (sql: string) => void (await c.query(sql)),
      query: async <T,>(sql: string, params?: unknown[]) => ({ rows: (await c.query(sql, params)).rows as T[] }),
    });
    await migrate({
      ...on(client),
      transaction: async (fn) => {
        await client.query('BEGIN');
        try {
          await fn(on(client));
          await client.query('COMMIT');
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        }
      },
    });
  } finally {
    await client.query(`SELECT pg_advisory_unlock(727401)`).catch(() => {});
    client.release();
  }
  return guarded(run, async () => {
    if (schema && opts.dropOnClose) await pool.query(`DROP SCHEMA ${schema} CASCADE`).catch(() => {});
    await pool.end();
  });
}

/**
 * 打开数据库：
 * - url（DATABASE_URL，如 postgres://user:pass@host:5432/meshwiki）：连接 PostgreSQL；
 * - 否则用 PGlite，数据存在 dataDir；dataDir 也为空时为内存数据库（测试用）。
 *   测试时设置环境变量 TEST_DATABASE_URL，则内存数据库改为该 PostgreSQL 里的临时 schema（关闭时删除），
 *   用来让全部测试在真正的 PostgreSQL 上跑一遍。
 */
export async function openDb(dataDir?: string, url?: string): Promise<Db> {
  if (url) return openPostgres(url);
  if (!dataDir && process.env.TEST_DATABASE_URL) return openPostgres(process.env.TEST_DATABASE_URL, { schema: `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`, dropOnClose: true });
  return openPglite(dataDir);
}

/** 数据库连接串里隐去密码（日志用） */
export const redactDbUrl = (url: string) => url.replace(/\/\/([^:/@]+):[^@]*@/, '//$1:***@');
