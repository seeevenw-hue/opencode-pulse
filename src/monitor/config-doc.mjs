import { readConfigDetailed } from "../adapters/config.mjs";

const CATALOG = [
  { key: "model", group: "模型与上下文", title: "默认模型", type: "string | { providerID, model, variant? }", values: "provider/model 或模型对象", defaultValue: "无固定值：由当前 Provider/会话模型选择", defaultSource: "OpenCode runtime / public schema", impact: "决定未单独指定模型的主会话默认使用哪个模型；会影响能力、延迟、成本和缓存池。" },
  { key: "default_agent", group: "模型与上下文", title: "默认 Agent", type: "string", values: "已配置的 agent 名称", defaultValue: "build（未配置专用默认 Agent 时）", defaultSource: "OpenCode runtime / public schema", impact: "决定新会话默认采用的 Agent 角色和工具/模型覆盖。" },
  { key: "compaction.auto", group: "模型与上下文", title: "自动压缩", type: "boolean", values: "true / false", defaultValue: "true", defaultSource: "OpenCode public schema", impact: "上下文接近上限时是否自动压缩；影响长会话连续性、输入 token 和缓存结构。" },
  { key: "compaction.buffer", group: "模型与上下文", title: "压缩缓冲", type: "integer | percent string", values: "例如 10 或 10%", defaultValue: "由运行时按上下文窗口计算（公开 schema 未声明固定数值）", defaultSource: "unknown: runtime-dependent", impact: "为压缩预留的上下文空间；过大更早压缩，过小更接近窗口上限。" },
  { key: "compaction.keep.tokens", group: "模型与上下文", title: "压缩后保留 token", type: "integer", values: "≥ 0", defaultValue: "由运行时按上下文窗口计算", defaultSource: "unknown: runtime-dependent", impact: "压缩后保留多少上下文 token；越大保留近期细节越多，但输入成本可能上升。" },
  { key: "providers.*.settings.cache", group: "缓存与 Provider", title: "Provider 缓存策略", type: "object", values: "ttl、warming", defaultValue: "未配置：由 Provider/网关决定", impact: "控制 Provider 侧缓存的 TTL 和预热；这是影响缓存复用时效的重要配置。" },
  { key: "providers.*.compatibility.supportsPromptCacheKey", group: "缓存与 Provider", title: "支持缓存键", type: "boolean", values: "true / false", defaultValue: "false（未声明支持）", impact: "声明 Provider 是否支持 prompt cache key。仅声明兼容性不会自动创造命中；缓存键必须稳定且由请求链路实际发送。" },
  { key: "providers.*.settings.baseURL", group: "缓存与 Provider", title: "Base URL", type: "string", values: "HTTP(S) URL", defaultValue: "Provider 内置地址", impact: "决定请求发送到哪个网关/Provider；改变它通常会切换缓存命名空间和路由。" },
  { key: "providers.*.settings.timeout", group: "缓存与 Provider", title: "请求超时", type: "number | false", values: "毫秒或 false", defaultValue: "Provider/SDK 默认超时", impact: "控制请求整体等待时间；过低会增加失败和重试，过高会放大卡顿。" },
  { key: "tool_output.max_bytes", group: "工具与上下文", title: "工具输出字节上限", type: "integer", values: "> 0", defaultValue: "51200（50 KiB）", impact: "工具输出超过上限时截断并保存到磁盘；影响上下文体积、工具可读性和后续缓存稳定性。" },
  { key: "tool_output.max_lines", group: "工具与上下文", title: "工具输出行数上限", type: "integer", values: "> 0", defaultValue: "2000", impact: "限制单次工具输出进入上下文的行数；过小可能丢失关键信息，过大增加上下文压力。" },
  { key: "permissions", group: "安全与工具", title: "工具权限", type: "ruleset", values: "allow / ask / deny 规则", defaultValue: "默认权限规则（未配置项按运行时安全策略处理）", impact: "控制 Agent 是否能执行 shell、文件、网络和其他工具；直接影响自动化范围与安全边界。" },
  { key: "mcp.servers.*", group: "扩展与 MCP", title: "MCP 服务", type: "local | remote object", values: "type、command 或 url、disabled、timeout、codemode", defaultValue: "空：不启用额外 MCP 服务", impact: "增加外部工具和数据源；会影响工具目录大小、启动时间、可用能力和失败噪声。" },
  { key: "mcp.timeout", group: "扩展与 MCP", title: "MCP 超时", type: "object", values: "startup / catalog / execution 毫秒", defaultValue: "由 MCP 客户端运行时决定", impact: "分别控制 MCP 启动、目录加载和调用执行等待时间。" },
  { key: "agents.*", group: "Agent 与协作", title: "Agent 覆盖", type: "object", values: "model、mode、permission 等", defaultValue: "空：继承全局/默认 Agent 设置", impact: "为特定 Agent 覆盖模型、角色和工具权限；会影响子会话成本、速度和行为。" },
  { key: "plugins", group: "扩展与 MCP", title: "插件", type: "array", values: "包名或 { package, options }", defaultValue: "[]：不加载额外插件", impact: "加载插件并注册钩子、工具或界面；插件可能改变同步、权限和运行时行为。" },
  { key: "warming", group: "缓存与 Provider", title: "会话预热", type: "boolean | object", values: "false、true 或 prompt/interval/duration", defaultValue: "false", impact: "用短请求保持近期会话/模型链路温热；可能改善首请求延迟，但会产生额外请求与成本。" },
  { key: "update", group: "应用行为", title: "更新策略", type: "enum", values: "disable / notify / auto", defaultValue: "notify（检查更新并提示）", impact: "控制 OpenCode 更新检查和自动安装行为。" },
  { key: "snapshot", group: "项目与恢复", title: "文件快照", type: "boolean", values: "true / false", defaultValue: "true", impact: "控制 undo/revert 是否记录文件快照；关闭后恢复能力下降。" },
  { key: "watcher.ignore", group: "项目与恢复", title: "文件监听忽略", type: "string[]", values: "glob/path 模式", defaultValue: "[]：不额外忽略路径", impact: "减少不需要监听的目录变更；可降低噪声和资源占用，但可能错过变更。" },
  { key: "experimental.*", group: "实验功能", title: "实验开关", type: "boolean / object", values: "以当前版本 schema 为准", defaultValue: "false / 关闭", impact: "启用尚未稳定的功能；应单独验证兼容性，避免作为生产默认依赖。" },
];

function redact(value, key = "") {
  if (value == null) return null;
  if (/key|secret|token|password|credential/i.test(key) && typeof value === "string") return "已配置（已隐藏）";
  if (Array.isArray(value)) return value.map((x) => redact(x, key));
  if (typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v, `${key}.${k}`)]));
  if (typeof value === "string" && /^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      if (url.username || url.password) { url.username = "已隐藏"; url.password = "已隐藏"; }
      for (const name of [...url.searchParams.keys()]) url.searchParams.set(name, "已隐藏");
      return url.toString();
    } catch { return "已配置（格式未识别，已隐藏）"; }
  }
  return value;
}

function getPath(obj, path) {
  if (path.endsWith(".*")) {
    const parent = getPath(obj, path.slice(0, -2));
    return parent && typeof parent === "object" ? Object.keys(parent) : [];
  }
  return path.split(".").reduce((cur, key) => cur == null ? undefined : cur[key], obj);
}

export function configDocumentation(configDir, projectDir = null) {
  const details = readConfigDetailed({ configDir, projectDir });
  const config = details.config;
  return {
    schema: "https://opencode.ai/config.json",
    configDir,
    projectDir,
    errors: details.errors,
    layers: details.layers.map(({ scope, state, path }) => ({ scope, state, path })),
    generatedAt: Date.now(),
    configured: CATALOG.map((item) => {
      const value = getPath(config, item.key);
      return { ...item, defaultSource: item.defaultSource || "unknown: source not verified", current: value === undefined ? null : redact(value, item.key), configured: value !== undefined };
    }),
    groups: [...new Set(CATALOG.map((x) => x.group))],
    note: "说明基于当前公开 schema 和本机配置读取结果；Provider 自定义 body/settings 与 experimental 字段可能随版本或插件扩展。",
  };
}
