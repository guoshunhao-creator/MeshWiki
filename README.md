# MeshWiki

MeshWiki 把你和 AI（ChatGPT、Claude、Gemini 等）的对话自动采集下来，整理成可检索、可分享、可在团队里汇聚的个人知识库。

*MeshWiki captures your conversations with AI assistants and turns them into a searchable, shareable knowledge base that teams can pool together.*

## 组成

| 目录 | 说明 |
|---|---|
| `apps/extension` | Chrome 扩展：采集对话、本地知识库、检索、分享 |
| `apps/server` | 服务器（Hono + PostgreSQL / PGlite）：账号、分享页、团队工作区、套餐与 MESH豆、MeshOperat（日程 / 邮件 / 存纪要）、管理后台 |
| `apps/web` | 网页：分享页、我的知识空间、我的账号、管理后台 |
| `apps/operat` | MeshOperat 调试台 |
| `packages/*` | 共用包：数据模型、采集、存储、检索、分享、界面、执行核心 |

MeshChat（多人 AI 群聊）为非开源模块，不包含在本仓库中；界面上的 MeshChat 入口会显示说明页。

## 数据存在哪里

- **个人知识库**：浏览器扩展本地（IndexedDB），在你自己的电脑上。
- **服务器**：账号、分享、团队工作区（成员贡献的内容汇聚在这里）。缺省用 PGlite（数据在服务器的数据目录），也可以连接 PostgreSQL。
- 个人使用可以把服务器装在本机；团队使用时装在云端，成员的扩展连接同一个服务器，把各自提炼的内容贡献到团队工作区。

## 安装

### 个人使用（装在自己的电脑上，macOS / Linux）

```bash
curl -fsSL https://raw.githubusercontent.com/guoshunhao-creator/MeshWiki/main/install.sh | bash
```

脚本会自动完成：

- 准备 Node.js（只装在安装目录里，不影响系统）
- 下载最新版，启动服务器 http://localhost:8787，并设为开机自启（macOS 用 launchd，Linux 用 systemd 用户服务）
- 准备好浏览器扩展

装完后按提示操作：在 Chrome 打开 `chrome://extensions`，打开“开发者模式”，点“加载已解压的扩展程序”，选择 `~/.meshwiki/extension`。

所有文件都在 `~/.meshwiki`：数据在 `data/`，配置在 `config/`。再执行一次安装命令就会升级到最新版；卸载时加 `--uninstall`。

### 团队使用（装在 Linux 云服务器上，Ubuntu / Debian）

```bash
curl -fsSL https://raw.githubusercontent.com/guoshunhao-creator/MeshWiki/main/install.sh | sudo bash -s -- --server --host wiki.example.com --postgres
```

- `--host`：服务器的域名，需要先解析到这台服务器。不填时用 `<公网IP>.sslip.io`。
- `--postgres`：在服务器上安装 PostgreSQL 并让 MeshWiki 使用它，团队使用推荐。不加时用内置的 PGlite。
- 脚本会自动申请 HTTPS 证书，并每天备份。
- 团队成员打开 `https://<域名>/install` 下载扩展，这个扩展已经设置好团队服务器的地址。

**从个人安装换到团队服务器：** 个人知识库在扩展里，换服务器时把扩展的“分享服务器地址”改成团队地址，再登录就行。服务器上的数据（账号、分享等）可以用 `db-copy` 复制到 PostgreSQL。

## 开发

需要 Node 24 与 pnpm 10。

```bash
pnpm install
cp meshwiki.config.example.json meshwiki.config.json   # 按需填写 AI 模型等配置
pnpm serve        # 构建网页并启动服务器，http://localhost:8787
pnpm build        # 构建扩展，产物在 apps/extension/dist/chrome-mv3/
pnpm test         # 单元测试
pnpm typecheck    # 类型检查
```

## 许可

[GNU AGPL-3.0](LICENSE)。修改后通过网络向他人提供服务时，需要同样以 AGPL-3.0 公开源代码。
