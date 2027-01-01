# Changelog

## 0.1.4 - 2027-01-01

- 重做 Web 面板的导航、浅色界面和窄屏排版；统一时间选择器，在适用页面和详情之间保留所选范围。
- 优化会话查询的搜索、排序、筛选和导出布局；时间戳统一显示到秒，CSV 格式保持兼容。
- 项目、会话和模型渠道使用独立详情页，改进返回定位、缺值提示、错误证据与操作确认。
- 洞察保留固定 30 天口径，模型策略默认全历史，可切换到当前窗口；统计口径在界面中明确说明。

## 0.1.3 - 2026-12-30

- 项目详情页改为模块 Tab 切换：完成度、仓库、计划、迭代、会话、模型渠道、工具，顶部概览与指标保持常驻。
- 项目详情各模块默认每页 10 条分页；会话与迭代改为服务端分页，支持完整翻页和页码钳制，不再截断在前 40 条。
- 项目计划增删改、状态切换与文档待办转计划在新布局下保留；兼容旧版后端响应降级。
- 导航栏将“项目”调整到“总览”后第二位。

## 0.1.2 - 2026-12-29

- 统一成本、压缩占比及空数据口径；比率差值使用简洁百分号显示，保持原差值计算。
- 修复模型策略“全历史”实际仅查询30天的问题，并防止旧响应覆盖新窗口；低额付费不再误标为零记录成本。
- 会话支持全量排序、跨模型搜索、筛选恢复与当前页CSV导出，导出包含USD单位及公式注入防护。
- 助手成本与压缩费用分列；长会话明确最近600步展示限制，保留窗口内全量错误。
- 改善窄屏指标与图表布局，增加项目定位筛选恢复和键盘操作。
- 修复计划删除请求被本地写保护拒绝的问题，保留安全校验；修正生命周期测试夹具就绪竞态。

### 兼容性说明

- 会话列表的成本、步数、Token及错误仅计助手调用，压缩费用单列；模型优先显示窗口内最近执行值。
- 无输入时的缓存命中率返回`null`表示未知；比率差值仍为当前值减前值，并非相对增长率。
- 不修改数据库schema；历史洞察快照不自动重算。CSV仅导出当前页。
- 尚未发布npm包；Desktop GUI仍为实验性，Linux/Windows真实宿主验收尚未完成。

## 0.1.1 - 2026-12-27

- 文档与包元数据新增可选服务 OpenNave 说明及推荐链接披露。
- 新增 `docs/providers.md` 并随发布包分发。
- 补充 npm 包的项目主页、仓库与问题反馈链接。

## 0.1.0

- Prepared the package for public distribution: excluded test fixtures and evidence from the npm tarball.
- Added complete installation, configuration, privacy, troubleshooting, and uninstall documentation.
- Added `release:check` / `prepublishOnly` checks for syntax, tests, package surface, and release blockers.
- Added the MIT license.
- Removed host-specific provider and agent assumptions from model labels and task classification.
- Defaulted soak and browser evidence output to temporary or ignored paths instead of repository files.
- Initial OpenCode V2 server plugin, RPC contract, local derived store, Web dashboard, and experimental GUI manifest.
