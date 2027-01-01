# opencode-pulse

OpenCode Pulse 是 OpenCode V2 的本地用量监测插件。它以只读方式读取本机 OpenCode 历史数据库，把会话事实增量写入本地派生库，并通过 OpenCode RPC、实验性 Desktop GUI 面板或本地 Web 面板展示成本、缓存、会话、工具可靠性、模型策略和项目信息。

- 不调用模型，不产生额外的模型 token 成本
- 不修改 OpenCode 源数据库
- 默认不联网、不发送遥测
- 不保存 prompt 正文、工具入参/出参正文或 API key
- 派生数据默认只写入本机用户数据目录

> 发布状态：源码与安装包通过 [GitHub Releases](https://github.com/seeevenw-hue/opencode-pulse/releases) 分发，当前版本 `0.1.4`；尚未发布到 npm。许可证为 MIT，详见 [LICENSE](LICENSE)。

## 环境要求

- OpenCode V2，当前验证版本为 `@opencode/plugin@2.6.7`
- Node.js `>= 22.5`（使用内置 `node:sqlite`，启动时可能出现 `ExperimentalWarning`）
- 操作系统：目前只在 macOS 完成完整安装与运行验收；Linux/Windows 具备路径发现逻辑和单元测试，但尚未完成真实宿主安装验收

## 功能

- **总览**：成本、缓存、步数、错误率、趋势和信号，支持 `24h` / `7d` / `30d` / `90d`
- **会话**：按时间范围搜索、全量排序与分页，导出当前页CSV，并查看逐 step 时间线和工具流；助手成本与压缩费用分列
- **成本与模型**：模型/渠道成本、缓存命中、压缩成本和模型策略
- **可靠性**：工具错误、模型错误、扩展健康与 skill/MCP 使用情况
- **项目**：OpenCode 项目、本地 Git 仓库只读扫描、计划与合并记录
- **洞察**：基于本地规则的优化建议，区分已验证事实与未验证假设
- **设置与口径**：字段和指标的统计口径说明

## 安装（npm 发布后）

在 OpenCode 全局配置（通常为 `~/.config/opencode/opencode.jsonc`，Windows 为 `%APPDATA%\opencode\opencode.jsonc`）的 `plugins` 数组中加入：

```jsonc
{
  "plugins": [
    {
      "package": "opencode-pulse@0.1.4",
      "options": {
        "webDashboard": true,
        "projectInsights": true
      }
    }
  ]
}
```

重新启动或重载 OpenCode 后：

- 插件会在 OpenCode 内部以 `opencode-pulse` 加载
- 开启 `webDashboard` 后，浏览器访问 `http://127.0.0.1:4711/`
- 可通过 `GET http://127.0.0.1:4711/api/health` 查看采集状态

> npm 包尚未发布前，可以将 `package` 指向解压目录或克隆的仓库根目录的绝对路径。本地路径方式需要先在包目录执行 `npm ci --ignore-scripts` 安装运行依赖。

从 Release 下载`opencode-pulse-0.1.4.tgz`并解压后，在`package/`中运行`npm install --omit=dev --ignore-scripts`（分发包不含lockfile），再将插件`package`设为该目录的绝对路径。克隆源码仓库时使用`npm ci --ignore-scripts`。升级前备份派生数据，替换安装目录后重新加载OpenCode。

### 指标说明

- 金额为美元记录值（USD），不等于渠道账单；压缩成本占比为压缩 /（助手 + 压缩）。
- 缓存命中率无输入时显示`—`；比率变化以`+1.4%`等简写显示，计算仍为当前比率减前一窗口比率，不是相对增长率。
- 模型策略可切全历史或当前窗口；长会话轨迹显示最近600步，汇总与错误列表按窗口全量计算。

## 从源码本地运行

在包目录（独立仓库根目录，或本仓库的 `packages/opencode-pulse/`）执行：

```sh
npm ci --ignore-scripts
npm test
npm run check
node scripts/verify-package.mjs
```

本地开发时不要把 `webDashboard` 直接绑定到非 loopback 地址；当前实现只允许 loopback 主机。

## 配置选项

`plugins` 中该插件的 `options` 支持：

| 选项 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `webDashboard` | boolean / `"enabled"` | `false` | `true` 或 `"enabled"` 时启动本地 Web 面板 sidecar |
| `projectInsights` | boolean | `true` | 是否启用本地 Git 项目扫描和同项目自动合并；`false` 时跳过扫描 |
| `host` | string | `"127.0.0.1"` | Web 面板监听地址，仅允许 loopback（`127.0.0.1`、`localhost`、`::1`） |
| `port` | number | `4711` | Web 面板端口；端口冲突时会在诊断中标记错误 |
| `dataDir` | string | 见下方数据目录 | 派生数据根目录 |
| `dbFile` | string | `<dataDir>/usage.db` | 派生 SQLite 数据库路径 |
| `sourceDb` | string | 见下方路径发现 | OpenCode 源数据库路径 |
| `configDir` | string | 见下方路径发现 | OpenCode 配置目录，用于读取模型/Provider 配置 |
| `backfillDays` | number | `90` | 首次或增量回填的最大天数 |

如果配置中已有同类字段，以显式 `options` 优先；否则使用环境变量或平台默认值。

## 路径发现与数据目录

默认路径：

- Linux/macOS 源数据库：`${XDG_DATA_HOME:-~/.local/share}/opencode/opencode.db`
- Linux/macOS 配置目录：`${XDG_CONFIG_HOME:-~/.config}/opencode`
- Linux/macOS 派生数据：`${XDG_DATA_HOME:-~/.local/share}/opencode/pulse`
- Windows 源数据库/配置：使用 `LOCALAPPDATA` / `APPDATA` 下的 `opencode` 目录
- Windows 派生数据：`%LOCALAPPDATA%\opencode\pulse`

可用环境变量覆盖：

- `PULSE_DATA_DIR`：派生数据根目录
- `OPENCODE_DB`：OpenCode 源数据库路径
- `OPENCODE_CONFIG_DIR`：OpenCode 配置目录

派生目录通常包含 `usage.db`、迁移时的版本备份（如 `usage.db.v0.bak`）以及运行期间的 `.pulse-owner.json` 所有权锁。该锁用于避免同一端口被不同源数据库/派生数据库配置同时占用。

## 数据与隐私边界

- 源数据库使用只读模式打开，不写入 OpenCode 数据
- 派生库保存采集到的会话/步骤/工具元数据、成本与 token 统计、状态、错误分类、截断后的错误消息、项目映射和手工计划
- 不保存 prompt 正文、工具正文或 API key
- Web 面板默认只监听本机 loopback，并拒绝非本机 `Host` / `Origin` 请求
- 默认不发起公网请求，也不发送遥测
- 项目功能会对本机 OpenCode 项目工作树执行只读 Git 命令（如 `git status`、`git log`、`git rev-list`、`git ls-files`），不会执行 `fetch` 或写仓库

## Web 面板与健康状态

开启 `webDashboard` 后访问 `http://127.0.0.1:4711/`。

`GET /api/health` 会返回：

- `status`: `ok` / `stale` / `degraded` / `unavailable`
- `syncAgeMs`：最近一次成功同步距现在的时间
- `lastError`：最近一次同步错误（若有）
- `ownership`：本地所有权状态（通常为 `local-derived`）

如果 web 服务启动失败（例如端口被其他程序占用，或 `host` 不是 loopback），插件仍会尽量保留 RPC 和诊断能力，并在能力列表中报告错误，不会把错误状态显示成正常。

## 卸载与数据删除

1. 从 OpenCode 配置的 `plugins` 数组移除 `opencode-pulse` 配置项
2. 重启或重载 OpenCode；宿主会调用插件清理逻辑关闭 sidecar、释放所有权锁并关闭数据库
3. 如需删除全部派生数据，先停止 OpenCode，再删除数据目录：
   - macOS/Linux：`~/.local/share/opencode/pulse`
   - Windows：`%LOCALAPPDATA%\opencode\pulse`

删除派生库会丢失手工项目计划、合并关系和拆分记录；这些数据不会回写到 OpenCode 源数据库。需要保留时请先备份数据目录。

升级或迁移前，迁移逻辑会为旧派生库生成版本备份；不要在没有备份时强制覆盖手工数据。

## 兼容性限制

- 当前基于 `@opencode/plugin@2.6.7` 验证；升级 OpenCode 后需要重新验证插件契约和源库 schema
- Desktop GUI 面板属于 `gui-experimental` 契约，支持范围有限；本地 Web 面板是主要可用入口
- 采集依赖 OpenCode 源数据库表结构；遇到缺表/缺列时会报告同步错误，而不是静默伪造数据
- 请求级 HTTP 状态、重试、插件内部调用和 MCP 归因目前不能完整采集
- 模型策略和洞察建议是基于本地数据的启发式结论，不替代质量评测或 A/B 实验
- 项目功能依赖本机可访问的 Git 工作树；目录缺失或不是 Git 根目录时会显示不可用

## 故障排查

1. 打开 `http://127.0.0.1:4711/api/health` 检查 `status`、`lastError` 和 `syncAgeMs`
2. 确认源数据库路径存在，或用 `sourceDb` / `OPENCODE_DB` 显式指定
3. 如果提示端口冲突，检查是否有其他程序占用 `4711`，或修改 `port` / `dataDir`
4. 如果提示所有权冲突，确认没有另一份配置使用同一派生数据库和端口
5. 如果提示源库 schema 不兼容，保留派生库备份后再删除派生数据以重建

## 赞助与推荐

- **OpenNave**：面向 AI 应用的大模型 API 聚合网关，提供统一的 OpenAI 兼容接口，可在 OpenCode 中通过 Base URL 与 API Key 接入多家模型。通过[作者推荐链接](https://goh.opennave.top/agent-sign-up?aff=1h2E)注册，作者可能获得推广收益；不影响本项目使用。

可选服务与推荐链接说明见 [docs/providers.md](docs/providers.md)。

## 许可证

MIT，详见 [LICENSE](LICENSE)。第三方资源（Chart.js）的许可说明见 `public/CHARTJS-LICENSE.md`。

发布前检查命令：

```sh
npm run release:check
```

该命令会运行语法检查、完整测试、打包检查，并拒绝缺少许可证、缺少运行文件、包含测试文件或包含工作区耦合的发布包。
