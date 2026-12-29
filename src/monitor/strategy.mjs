import { readConfig } from "./sync.mjs";
import { normalizeError, RULE_VERSION } from "./findings.mjs";

const DAY = 86400000;

const BUCKET_DEFS = [
  { key: "short", label: "短会话", desc: "无压缩 · 用户提示 ≤ 2 轮" },
  { key: "multi", label: "多轮无压缩", desc: "无压缩 · 用户提示 ≥ 3 轮" },
  { key: "light", label: "轻度压缩", desc: "压缩 1–3 次" },
  { key: "heavy", label: "重度压缩", desc: "压缩 ≥ 4 次" },
];

function pct(part, total) {
  return total > 0 ? (part / total) * 100 : 0;
}

function round(n, digits = 4) {
  if (n == null || !Number.isFinite(n)) return null;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function modelKey(provider, model, variant) {
  const p = provider || "—";
  const m = model || "—";
  if (variant == null || variant === "") return `${p}/${m}`;
  return `${p}/${m}:${variant}`;
}

function parseModelRef(ref) {
  if (!ref || typeof ref !== "string") return null;
  const slash = ref.indexOf("/");
  if (slash < 0) return null;
  const provider = ref.slice(0, slash);
  let rest = ref.slice(slash + 1);
  let variant = null;
  const hash = rest.indexOf("#");
  if (hash >= 0) {
    variant = rest.slice(hash + 1) || null;
    rest = rest.slice(0, hash);
  }
  return { provider, model: rest, variant };
}

function classifyTask(session, tools) {
  const byName = tools?.byName || {};
  const total = tools?.total || 0;
  const read = (byName.read || 0) + (byName.grep || 0) + (byName.glob || 0)
    + (byName.webfetch || 0) + (byName.websearch || 0) + (byName.skill || 0);
  const edit = (byName.patch || 0) + (byName.edit || 0) + (byName.write || 0);
  const shell = (byName.shell || 0) + (byName.execute || 0);
  const title = session.title || "";
  const agent = session.agent || "";
  if (session.agent === "explore") return "代码探索/检索";
  if (/qa|test|verify|eval/i.test(agent)
    || /验收|测试|QA|回归|evaluation|verify|test/i.test(title)) return "QA/验收";
  if (session.agent === "plan"
    || /规划|计划|方案|设计|文档|整理|说明|调研|评估|分析|研究|review/i.test(title)) return "规划/文档/分析";
  if (edit >= 3 || (total > 0 && shell / total > 0.45)) return "编码/实现";
  if (total > 0 && read / total > 0.5) return "代码探索/检索";
  if (session.agent === "general") return "子任务执行";
  return "其他/混合";
}

function finalize(list) {
  const n = list.length;
  const acc = {
    sessions: n, prompts: 0, steps: 0, cost: 0, fresh: 0, cache_read: 0, output: 0,
    errors: 0, comps: 0, comp_cost: 0, tool_calls: 0, tool_errors: 0,
  };
  for (const r of list) {
    acc.prompts += r.prompts; acc.steps += r.steps; acc.cost += r.cost;
    acc.fresh += r.fresh; acc.cache_read += r.cache_read; acc.output += r.output;
    acc.errors += r.errors; acc.comps += r.comps; acc.comp_cost += r.comp_cost;
    acc.tool_calls += r.toolCalls; acc.tool_errors += r.toolErrors;
  }
  const hit = pct(acc.cache_read, acc.cache_read + acc.fresh);
  return {
    ...acc,
    cost: round(acc.cost, 4), comp_cost: round(acc.comp_cost, 4),
    hit: round(hit, 1),
    cost_per_prompt: acc.prompts ? round(acc.cost / acc.prompts, 4) : null,
    cost_per_step: acc.steps ? round(acc.cost / acc.steps, 5) : null,
    fresh_per_step: acc.steps ? Math.round(acc.fresh / acc.steps) : null,
    output_per_step: acc.steps ? Math.round(acc.output / acc.steps) : null,
    error_pct: round(pct(acc.errors, acc.steps), 2),
    tool_error_pct: round(pct(acc.tool_errors, acc.tool_calls), 2),
    median_session_cost: n ? round(percentile(list.map((r) => r.cost).sort((a, b) => a - b), 50), 4) : null,
    median_steps: n ? percentile(list.map((r) => r.steps).sort((a, b) => a - b), 50) : null,
    cost_share: null,
  };
}

function bucketKey(r) {
  if (r.comps === 0) return r.prompts <= 2 ? "short" : "multi";
  return r.comps <= 3 ? "light" : "heavy";
}

function buildContextGroup(key, label, roots) {
  const total = finalize(roots);
  const buckets = BUCKET_DEFS.map((def) => {
    const list = roots.filter((r) => bucketKey(r) === def.key);
    const s = finalize(list);
    s.key = def.key; s.label = def.label; s.desc = def.desc;
    s.cost_share = round(pct(s.cost, total.cost), 1);
    s.session_share = round(pct(s.sessions, total.sessions), 1);
    return s;
  });
  const noComp = finalize(roots.filter((r) => r.comps === 0));
  const withComp = finalize(roots.filter((r) => r.comps >= 1));
  const heavy = buckets.find((b) => b.key === "heavy");
  return {
    key, label, sessions: total.sessions, total,
    buckets,
    compare: {
      no_comp: { ...noComp, cost_share: round(pct(noComp.cost, total.cost), 1), session_share: round(pct(noComp.sessions, total.sessions), 1) },
      with_comp: { ...withComp, cost_share: round(pct(withComp.cost, total.cost), 1), session_share: round(pct(withComp.sessions, total.sessions), 1) },
      heavy: heavy ? {
        sessions: heavy.sessions, cost: heavy.cost, cost_share: heavy.cost_share,
        session_share: heavy.session_share, cost_per_prompt: heavy.cost_per_prompt,
        median_steps: heavy.median_steps,
      } : null,
    },
  };
}

function fitNote(m) {
  const zero = m.zero_cost;
  const out = [];
  if (m.provider.includes("subagent") && m.cost > 1) {
    out.push("观察到子代理渠道成本/缓存指标；这不是能力或质量证据，需按同类任务实测后再决定路由。");
  } else if (m.cost >= 20) {
    out.push("观察到较高累计成本；不能仅凭成本推断能力，任务适配需用同类任务验证。");
  } else if (zero && m.steps >= 1000 && m.hit >= 90 && m.fresh_per_step <= 10000) {
    out.push("观察到零记录成本、高缓存复用和低 fresh/步；这些是使用指标，不是质量证据，需用同类任务试用验证。");
  } else if (zero && m.steps >= 1000) {
    out.push("观察到零记录成本的历史样本；不能据此判断规划、文档或 QA 能力，切换前需复测。");
  } else if (zero) {
    out.push("观察到零记录成本但样本较少；不构成路由依据，若试用需先定义同类任务验收标准。");
  } else if (m.cost >= 0.1) {
    out.push("少量付费记录：样本有限，按需保留，不构成迁移依据。");
  } else {
    out.push("样本很少：仅作记录，不建议据此决定路由。");
  }
  if (m.hit < 55 && m.steps >= 200) out.push("缓存命中低于 55%，注意每次调用都重复支付大量 fresh 上下文。");
  if (m.p90_ms != null && m.p90_ms > 50000) out.push("P90 延迟偏高，适合非阻塞的批处理/备用任务。");
  return out.join(" ");
}

/* ------------------------ model detail: cache + errors ------------------------ */

function localDay(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shiftDay(day, delta) {
  const [y, m, d] = day.split("-").map(Number);
  return localDay(new Date(y, m - 1, d + delta, 12).getTime());
}

function clipMsg(msg, max = 180) {
  const s = String(msg || "").replace(/\s+/g, " ").trim();
  if (!s) return "（无错误消息）";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * Heuristic root-cause reading of an OpenCode error_type + message sample.
 * `verified` only lists what is directly visible in the recorded message/aggregates;
 * `unverified` lists hypotheses that need gateway logs, request-level traces or A/B runs.
 */
function errorRootCause(type, messages) {
  const joined = messages.map((m) => m.msg).join(" | ");
  const sample = messages[0]?.msg || "（无错误消息）";
  const has = (re) => re.test(joined);
  const normalized = normalizeError(type, joined);
  switch (normalized.rawType) {
    case "provider.invalid-output":
      return {
        level: "unverified",
        status: "根因未验证（仅错误分类与消息）",
        conclusion: "流式响应在给出 finish_reason 之前结束，被 OpenCode 归类为 provider.invalid-output。数据能确认「流未正常收尾」，无法确认是上游、网关还是本机链路切断。",
        verified: [
          "错误消息直接显示流在 finish_reason 之前结束（OpenAI Chat stream ended without finish_reason）。",
          "属于响应收尾异常，不是额度、鉴权或请求格式类错误。",
        ],
        unverified: [
          "上游推理中途失败或主动断开（长输出、高负载时更易出现）。",
          "中间网关 / CDN / 反向代理的空闲或缓冲超时提前切断 SSE 流。",
          "OpenAI 兼容端点对流式 tool-call 增量或长上下文的处理不一致。",
          "与具体 key 或渠道有关（同模型其他渠道也出现同类错误时，单 key 归因更弱；仍需按 key 对照验证）。",
        ],
        next_steps: [
          "取失败时间点与网关 request-id，对照 OpenNave 侧日志确认上游是否记录完成。",
          "对同一提示在不同渠道（或直连 / 经网关）复跑，记录是否稳定复现及最后一条 SSE 事件。",
          "临时降低单步 max output 或拆分长任务，观察同类错误是否减少。",
        ],
      };
    case "provider.transport": {
      let conclusion, unverified;
      if (has(/ECONNRESET|socket connection was closed|socket hang up/i)) {
        conclusion = "读取响应时连接被重置（ECONNRESET），数据能确认传输连接异常中断，但无法确认是网络链路、代理还是上游/网关主动断开。";
        unverified = ["本机网络、代理 / VPN 抖动或 DNS 切换。", "上游网关重启、过载或负载均衡主动断开长连接。", "中间层（代理 / CDN）空闲超时短于流式响应等待时间。", "特定 key 被限流/封禁后连接被切（当前数据无请求级证据）。"];
      } else if (has(/ECONNREFUSED/i)) {
        conclusion = "连接被拒绝（ECONNREFUSED），数据只能确认目标端口连不上，无法确认是上游、代理还是本地配置问题。";
        unverified = ["本地 / 系统代理未运行或端口变化。", "上游或网关暂时不可用、拒绝新连接。", "Base URL 的协议 / 端口配置不匹配（若持续复现更可疑）。"];
      } else if (has(/ENOTFOUND|EAI_AGAIN|getaddrinfo/i)) {
        conclusion = "域名解析失败（ENOTFOUND），数据只能确认 DNS 未解析成功。";
        unverified = ["本地 DNS / 代理 / VPN 临时故障。", "目标域名拼写或解析记录变化。"];
      } else if (has(/Timed out|timeout/i)) {
        conclusion = "等待响应数据超时，数据只能确认在超时窗口内未收到数据。";
        unverified = ["上游处理慢于客户端超时设置。", "链路 / 代理丢包或拥塞。", "长输出在流式开始前已超过等待阈值。"];
      } else {
        conclusion = "客户端传输层异常，连接未能正常完成；具体断点未定。";
        unverified = ["本机网络、代理或 DNS 问题。", "上游 / 网关临时不可用。"];
      }
      return {
        level: "unverified",
        status: "根因未验证（客户端传输层异常）",
        conclusion,
        verified: [`消息样本：${sample}`, "错误在客户端传输层抛出，请求未拿到完整响应。"],
        unverified,
        next_steps: [
          "按发生时间对照网络 / 代理与 OpenCode 日志，看是否集中在同一时段。",
          "同一时间点用 curl 直连 Base URL 复现，并核对 DNS / 代理配置。",
          "若集中在某一渠道，再按 key 做 A/B；仅凭本机统计不能归因到 key。",
        ],
      };
    }
    case "aborted":
      return {
        level: "partial",
        status: "部分已验证（步骤被中断，原因未定）",
        conclusion: "步骤在完成前被中断（Step interrupted），归类为 aborted；通常不是上游报错，但数据无法区分手动停止、切换会话 / 模型或客户端超时中断。",
        verified: ["消息为 Step interrupted，finish=error 且 error_type=aborted。"],
        unverified: ["用户主动停止、切换会话 / 模型或关闭窗口。", "客户端、插件或进程重启导致在途请求被取消。", "超时或取消信号由上游异常间接触发（若由上游引起，通常伴随其他错误类型）。"],
        next_steps: [
          "对照发生时间点的操作记录与 OpenCode 日志；若与手动停止重合可排除故障。",
          "若数量升高且无对应操作，再排查客户端超时或插件取消逻辑。",
        ],
      };
    case "provider.free-limit":
      return {
        level: "verified",
        status: "已验证（额度 / 限流响应直接可见）",
        conclusion: "免费模型额度已用尽，上游返回 free-limit 拒绝继续请求；属于配额触发的预期错误，不是链路或代码故障。",
        verified: ["错误消息明确为免费额度用尽（Free usage limit reached…）。"],
        unverified: ["额度重置周期、重试是否带来额外成本或延迟（数据源未提供）。"],
        next_steps: ["无需重试；额度耗尽时切换到其他模型或等待额度重置。", "若需持续使用该模型，评估付费渠道或提高额度。"],
      };
    case "provider.auth": {
      const quota = has(/额度|余额|quota|balance|billing|credit/i);
      return {
        level: "verified",
        status: quota ? "已验证（额度 / 鉴权消息直接可见）" : "部分已验证（鉴权被拒）",
        conclusion: quota ? "上游以额度 / 鉴权不足拒绝请求；消息直接显示余额或额度问题，非本地网络问题。" : "上游拒绝鉴权（provider.auth）；可确认凭证或权限被拒，具体原因需看完整消息与账户状态。",
        verified: [`消息样本：${sample}`],
        unverified: ["余额 / 配额显示是否实时准确，是否还有其他可用 key 或账户。"],
        next_steps: ["核对 OpenNave 账户余额，充值或切换可用 key / 渠道后复测。"],
      };
    }
    case "provider.rate-limit": {
      const routed = has(/All routed providers rejected|attempt trail/i);
      return {
        level: routed ? "partial" : "unverified",
        status: routed ? "部分已验证（网关路由层全部候选被拒）" : "根因未验证（上游限流）",
        conclusion: routed
          ? "网关把请求路由到多个候选后全部被拒（消息含 attempt trail / provider_bad_request）；更像上游路由或模型可用性问题，而非本机频率超限，仍需网关侧确认。"
          : "上游返回限流（provider.rate-limit）；无法区分是本机请求频率过高还是上游配额 / 并发限制。",
        verified: [`消息样本：${sample}`],
        unverified: ["本机并发 / 请求频率超过上游限制。", "上游路由池中没有可用 provider 或额度耗尽。", "与特定 key 的配额有关（未按 key 拆分的统计无法验证）。"],
        next_steps: ["核对消息中的 attempt trail 与发生时间，降低并发或换模型复测。", "若仅某一 key 出现，再考虑双 key 分摊或切换。"],
      };
    }
    case "provider.internal": {
      const none = has(/无可用渠道|no available|distributor/i);
      return {
        level: "partial",
        status: "部分已验证（上游内部错误 / 无可用渠道）",
        conclusion: none
          ? "上游返回内部错误，消息显示「无可用渠道（distributor）」；更像网关对该模型暂时没有可用下游渠道，需网关侧确认。"
          : "上游返回 5xx / 内部错误（消息见样本）；能确认上游处理失败，无法确认是服务故障还是路由 / 模型配置问题。",
        verified: [`消息样本：${sample}`],
        unverified: ["上游服务短暂故障、过载，或模型下架 / 渠道不可用。", "分组 / 模型名与网关路由配置不匹配。"],
        next_steps: ["按时间点核对网关状态与 request id；稍后重试或切换渠道做 A/B 对照。"],
      };
    }
    case "provider.invalid-request": {
      if (has(/max length|context length|too long|exceeds/i)) {
        return {
          level: "verified",
          status: "已验证（请求超长被拒）",
          conclusion: "请求超过模型 / 端点的最大上下文或提示长度，被上游拒绝；属于上下文长度问题，与网络和 key 无关。",
          verified: [`消息样本：${sample}`],
          unverified: ["触发超长的具体消息段（工具输出 / 历史上下文 / 附件）尚未定位。"],
          next_steps: ["压缩或截断上下文、拆分任务后重试；检查压缩策略是否及时触发。"],
        };
      }
      if (has(/Invalid URL/i)) {
        return {
          level: "partial",
          status: "部分已验证（请求路径与网关不匹配）",
          conclusion: "请求被发到网关不支持的路径（样本为 POST /v1/responses/chat/completions）；可确认路径不匹配，但无法确认是 Base URL 拼接、协议端点选择（responses vs chat/completions）还是网关未支持该端点。",
          verified: [`消息样本：${sample}`],
          unverified: ["Base URL 已带 /v1 时驱动又拼了一层 /v1 或选择了 responses 端点。", "网关仅支持 /v1/chat/completions，不支持驱动所选的端点。"],
          next_steps: ["核对 provider Base URL 与模型驱动选择的端点；用同一路径 curl 对照验证。"],
        };
      }
      return {
        level: "unverified",
        status: "根因未验证（请求被拒）",
        conclusion: "请求被上游判为无效（provider.invalid-request）；具体是参数、模型名还是请求格式问题需看完整消息与请求体。",
        verified: [`消息样本：${sample}`],
        unverified: ["请求参数 / 模型名 / 路由与上游要求不一致。", "上下文超长或附件格式不被支持。"],
        next_steps: ["用完整错误消息与同参数 curl 复现，定位具体被拒字段。"],
      };
    }
    case "provider.unknown":
      return {
        level: "unverified",
        status: "根因未验证（上游未分类错误）",
        conclusion: "上游 / 网关返回的错误未被 OpenCode 归入具体类型（如 upstream unavailable、HTTP/2 stream failed、stream interrupted）；可确认请求在上游侧失败，根因未定。",
        verified: [`消息样本：${sample}`],
        unverified: ["上游临时不可用或 HTTP/2 链路不稳定。", "中转网关的流式转发中断。", "模型 / 分组配置与上游路由不匹配。"],
        next_steps: ["结合消息关键词与发生时间查网关状态；对比其他渠道同一时段是否也报错。"],
      };
    case "provider.timeout":
      return {
        level: "unverified",
        status: "根因未验证（超时）",
        conclusion: "上游或链路超时（provider.timeout）；无法区分上游处理慢、网关排队还是本机超时阈值偏低。",
        verified: [`消息样本：${sample}`],
        unverified: ["上游长响应超过客户端 / 网关超时阈值。", "链路拥塞或代理缓冲导致等待超时。"],
        next_steps: ["核对超时阈值与发生时段；对同一提示在低负载时复跑对照。"],
      };
    default:
      return {
        level: "unverified",
        status: "根因未验证（数据不足）",
        conclusion: `已记录为 ${type}，样本或消息不足以归因，仅作观察。`,
        verified: [`消息样本：${sample}`],
        unverified: ["需补充日志或请求级证据后才能给出根因判断。"],
        next_steps: ["保留样本并补充 OpenCode / 网关日志后再分析。"],
      };
  }
}

function buildModelDetails({ stepRows, sessionMap, models, cfg, now }) {
  const REGISTRY = new Map();
  const ensureModel = (name) => {
    let d = REGISTRY.get(name);
    if (!d) { d = { model: name, channels: new Map() }; REGISTRY.set(name, d); }
    return d;
  };
  const ensureChannel = (d, provider) => {
    let c = d.channels.get(provider);
    if (!c) {
      c = {
        provider, steps: 0, sessions: new Set(), cost: 0, fresh: 0, cache_read: 0, cache_write: 0,
        output: 0, zero_cost_steps: 0, errors: 0, retries: 0, first: null, last: null,
        durations: [], ttfts: [], variants: new Map(), daily: new Map(), errTypes: new Map(),
      };
      d.channels.set(provider, c);
    }
    return c;
  };
  for (const st of stepRows) {
    if (!st.model || !st.provider) continue;
    const c = ensureChannel(ensureModel(st.model), st.provider);
    const cost = st.cost || 0;
    const ts = st.ts;
    c.steps++; c.sessions.add(st.session_id); c.cost += cost;
    c.fresh += st.input || 0; c.cache_read += st.cache_read || 0; c.cache_write += st.cache_write || 0;
    c.output += st.output || 0;
    if (cost === 0) c.zero_cost_steps++;
    if (st.finish === "error") c.errors++;
    c.retries += st.retry_count || 0;
    if (st.duration_ms != null) c.durations.push(st.duration_ms);
    if (st.ttft_ms != null) c.ttfts.push(st.ttft_ms);
    if (ts != null) { if (c.first == null || ts < c.first) c.first = ts; if (c.last == null || ts > c.last) c.last = ts; }

    const vk = st.variant || "";
    let v = c.variants.get(vk);
    if (!v) {
      v = { variant: vk, steps: 0, sessions: new Set(), cost: 0, fresh: 0, cache_read: 0, cache_write: 0, output: 0, zero_cost_steps: 0, errors: 0, retries: 0, durations: [], first: null, last: null };
      c.variants.set(vk, v);
    }
    v.steps++; v.sessions.add(st.session_id); v.cost += cost;
    v.fresh += st.input || 0; v.cache_read += st.cache_read || 0; v.cache_write += st.cache_write || 0;
    v.output += st.output || 0;
    if (cost === 0) v.zero_cost_steps++;
    if (st.finish === "error") v.errors++;
    v.retries += st.retry_count || 0;
    if (st.duration_ms != null) v.durations.push(st.duration_ms);
    if (ts != null) { if (v.first == null || ts < v.first) v.first = ts; if (v.last == null || ts > v.last) v.last = ts; }

    if (ts != null) {
      const day = localDay(ts);
      let x = c.daily.get(day);
      if (!x) { x = { steps: 0, cost: 0, fresh: 0, cache_read: 0, cache_write: 0, output: 0, errors: 0 }; c.daily.set(day, x); }
      x.steps++; x.cost += cost; x.fresh += st.input || 0; x.cache_read += st.cache_read || 0;
      x.cache_write += st.cache_write || 0; x.output += st.output || 0;
      if (st.finish === "error") x.errors++;
    }

    if (st.finish === "error") {
      const type = st.error_type || "unknown";
      let e = c.errTypes.get(type);
      if (!e) { e = { type, count: 0, sessions: new Set(), recent7: 0, first: null, last: null, messages: new Map(), bySession: new Map() }; c.errTypes.set(type, e); }
      e.count++; e.sessions.add(st.session_id);
      if (ts != null) {
        if (e.first == null || ts < e.first) e.first = ts;
        if (e.last == null || ts > e.last) e.last = ts;
        if (ts >= now - 7 * DAY) e.recent7++;
      }
      const msg = clipMsg(st.error_msg);
      e.messages.set(msg, (e.messages.get(msg) || 0) + 1);
      e.bySession.set(st.session_id, (e.bySession.get(st.session_id) || 0) + 1);
    }
  }

  // Configured providers that declare an observed model but have no calls yet.
  for (const [pid, prov] of Object.entries(cfg.providers || {})) {
    for (const mname of Object.keys(prov?.models || {})) {
      const d = REGISTRY.get(mname);
      if (!d) continue;
      if (!d.channels.has(pid)) { const c = ensureChannel(d, pid); c.configuredOnly = true; }
    }
  }

  // Cross-channel error matrix per model (fact: same error type also seen on other channels).
  const errAcross = new Map();
  for (const d of REGISTRY.values()) {
    const m = new Map();
    for (const c of d.channels.values()) {
      for (const e of c.errTypes.values()) {
        if (!m.has(e.type)) m.set(e.type, []);
        m.get(e.type).push({ provider: c.provider, count: e.count });
      }
    }
    errAcross.set(d.model, m);
  }

  const finalizeChannel = (d, c) => {
    const provCfg = cfg.providers?.[c.provider];
    const steps = c.steps;
    const hit = pct(c.cache_read, c.cache_read + c.fresh);
    const durations = [...c.durations].sort((a, b) => a - b);
    const ttfts = [...c.ttfts].sort((a, b) => a - b);
    const zeroCost = steps > 0 && c.cost === 0;
    const errTypes = [...c.errTypes.values()].sort((a, b) => b.count - a.count).map((e) => {
      const msgs = [...e.messages.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([msg, count]) => ({ msg, count }));
      const top = [...e.bySession.entries()].sort((a, b) => b[1] - a[1])[0];
      const sInfo = top ? sessionMap.get(top[0]) : null;
      const topSession = top ? {
        id: top[0], title: sInfo?.title || "（无标题会话）", agent: sInfo?.agent || null,
        count: top[1], share_pct: round(pct(top[1], e.count), 1),
      } : null;
      const rc = errorRootCause(e.type, msgs);
      const verified = [
        `本渠道 ${steps} 步中出现 ${e.count} 次：占该渠道错误 ${round(pct(e.count, c.errors), 1)}%、占全部步骤 ${round(pct(e.count, steps), 2)}%；涉及 ${e.sessions.size} 个会话，最近 7 天 ${e.recent7} 次。`,
        ...(topSession && (topSession.count >= 5 || topSession.share_pct >= 30)
          ? [`单会话集中度：最近高频会话「${topSession.title}」占 ${topSession.count} 次（${topSession.share_pct}%）。`]
          : []),
      ];
      const others = (errAcross.get(d.model)?.get(e.type) || []).filter((x) => x.provider !== c.provider);
      if (others.length) verified.push(`同模型其他渠道也出现该错误：${others.map((x) => `${x.provider} ${x.count} 次`).join("、")}。`);
      return {
        type: e.type, count: e.count,
        share_pct: round(pct(e.count, c.errors), 1),
        step_pct: round(pct(e.count, steps), 2),
        sessions: e.sessions.size, recent7: e.recent7,
        first_ts: e.first, last_ts: e.last,
        messages: msgs, top_session: topSession,
        root_cause_level: rc.level, root_cause_status: rc.status, conclusion: rc.conclusion,
        verified: [...verified, ...rc.verified],
        unverified: rc.unverified, next_steps: rc.next_steps,
      };
    });

    let daily = [];
    if (c.last != null) {
      const endDay = localDay(c.last);
      const startDay = shiftDay(endDay, -13);
      for (let day = startDay; day <= endDay; day = shiftDay(day, 1)) {
        const x = c.daily.get(day) || { steps: 0, cost: 0, fresh: 0, cache_read: 0, cache_write: 0, output: 0, errors: 0 };
        daily.push({
          day, steps: x.steps,
          hit: x.steps ? round(pct(x.cache_read, x.cache_read + x.fresh), 1) : null,
          fresh_per_step: x.steps ? Math.round(x.fresh / x.steps) : null,
          cache_read_per_step: x.steps ? Math.round(x.cache_read / x.steps) : null,
          cost: round(x.cost, 4), errors: x.errors,
        });
      }
    }

    const variants = [...c.variants.values()].sort((a, b) => b.steps - a.steps).map((v) => {
      const vd = [...v.durations].sort((a, b) => a - b);
      const vhit = pct(v.cache_read, v.cache_read + v.fresh);
      return {
        variant: v.variant || null, label: v.variant || "（未标注）",
        steps: v.steps, sessions: v.sessions.size, cost: round(v.cost, 4),
        hit: round(vhit, 1), fresh_per_step: Math.round(v.fresh / v.steps),
        cache_read_per_step: Math.round(v.cache_read / v.steps),
        output_per_step: Math.round(v.output / v.steps),
        errors: v.errors, error_pct: round(pct(v.errors, v.steps), 2),
        retries: v.retries, retry_pct: round(pct(v.retries, v.steps), 2),
        zero_cost_steps: v.zero_cost_steps, zero_cost: v.cost === 0,
        p50_ms: percentile(vd, 50), first_ts: v.first, last_ts: v.last,
      };
    });

    return {
      provider: c.provider,
      name: provCfg?.name || c.provider,
      configured: !!provCfg,
      base_url: provCfg?.settings?.baseURL || provCfg?.baseURL || null,
      configured_only: !!c.configuredOnly || steps === 0,
      steps, sessions: c.sessions.size,
      cost: round(c.cost, 4), cost_per_step: steps ? round(c.cost / steps, 5) : null,
      zero_cost: zeroCost, zero_cost_steps: c.zero_cost_steps,
      zero_cost_step_pct: round(pct(c.zero_cost_steps, steps), 1),
      hit: round(hit, 1), fresh: c.fresh, cache_read: c.cache_read, cache_write: c.cache_write, output: c.output,
      fresh_per_step: steps ? Math.round(c.fresh / steps) : null,
      cache_read_per_step: steps ? Math.round(c.cache_read / steps) : null,
      cache_write_per_step: steps ? Math.round(c.cache_write / steps) : null,
      output_per_step: steps ? Math.round(c.output / steps) : null,
      errors: c.errors, error_pct: round(pct(c.errors, steps), 2),
      retries: c.retries, retry_pct: round(pct(c.retries, steps), 2),
      p50_ms: percentile(durations, 50), p90_ms: percentile(durations, 90), ttft_p50_ms: percentile(ttfts, 50),
      first_ts: c.first, last_ts: c.last,
      sample_note: steps === 0
        ? "当前配置声明了该渠道 / 模型，但本次统计范围内无调用记录。"
        : steps < 10 ? `极小样本（${steps} 步 / ${c.sessions.size} 会话）：仅作记录，不用于渠道对比结论。` : null,
      variants, daily, errors_analysis: { total: c.errors, error_pct: round(pct(c.errors, steps), 2), types: errTypes },
    };
  };

  const out = {};
  for (const d of REGISTRY.values()) {
    const chans = [...d.channels.values()].map((c) => finalizeChannel(d, c));
    const observed = chans.filter((c) => !c.configured_only).sort((a, b) => b.steps - a.steps || a.provider.localeCompare(b.provider));
    const configuredOnly = chans.filter((c) => c.configured_only).sort((a, b) => a.provider.localeCompare(b.provider));
    const ordered = [...observed, ...configuredOnly];
    if (!ordered.length) continue;
    const totalSteps = ordered.reduce((a, c) => a + c.steps, 0);
    const totalFresh = ordered.reduce((a, c) => a + c.fresh, 0);
    const totalCr = ordered.reduce((a, c) => a + c.cache_read, 0);
    const channelObj = {};
    for (const c of ordered) channelObj[c.provider] = c;
    out[d.model] = {
      model: d.model,
      providers: ordered.map((c) => c.provider),
      totals: {
        channels: ordered.length, observed_channels: observed.length, steps: totalSteps,
        cost: round(ordered.reduce((a, c) => a + c.cost, 0), 4),
        errors: ordered.reduce((a, c) => a + c.errors, 0),
        hit: round(pct(totalCr, totalCr + totalFresh), 1),
      },
      channels: channelObj,
    };
  }
  // Only keep models that are present in the profile table (clickable rows).
  const keep = new Set(models.map((m) => m.model));
  for (const key of Object.keys(out)) if (!keep.has(key)) delete out[key];
  return out;
}

export function buildStrategy(db, { now = Date.now(), since = now - 30 * DAY, configDir } = {}) {
  const cfg = readConfig(configDir);
  const sessions = db.prepare(`
    SELECT id, parent_id, project_id, agent, model, cost, created_at, updated_at, title
    FROM sessions WHERE EXISTS (SELECT 1 FROM steps st WHERE st.session_id=sessions.id AND st.ts >= ? AND st.ts < ?)
  `).all(since, now);
  const promptRows = db.prepare("SELECT session_id, COUNT(*) c FROM prompts WHERE ts >= ? AND ts < ? GROUP BY session_id").all(since, now);
  const compRows = db.prepare(`
    SELECT session_id, COUNT(*) c, COALESCE(SUM(cost),0) cost
    FROM steps WHERE kind='compaction' AND ts >= ? AND ts < ? GROUP BY session_id
  `).all(since, now);
  const stepRows = db.prepare(`
    SELECT session_id, ts, agent, provider, model, variant, input, output, cache_read, cache_write,
           cost, finish, error_type, error_msg, retry_count, duration_ms, ttft_ms
    FROM steps WHERE kind='assistant' AND ts >= ? AND ts < ?
  `).all(since, now);
  const toolRows = db.prepare("SELECT session_id, tool, status FROM tool_calls WHERE ts >= ? AND ts < ?").all(since, now);

  const prompts = new Map(promptRows.map((r) => [r.session_id, r.c]));
  const comps = new Map(compRows.map((r) => [r.session_id, r]));
  const toolsBySession = new Map();
  for (const t of toolRows) {
    let m = toolsBySession.get(t.session_id);
    if (!m) { m = { total: 0, errors: 0, byName: {} }; toolsBySession.set(t.session_id, m); }
    m.total++;
    if (t.status === "error") m.errors++;
    m.byName[t.tool] = (m.byName[t.tool] || 0) + 1;
  }
  const stepsBySession = new Map();
  for (const st of stepRows) {
    let arr = stepsBySession.get(st.session_id);
    if (!arr) { arr = []; stepsBySession.set(st.session_id, arr); }
    arr.push(st);
  }
  const sessionMap = new Map(sessions.map((s) => [s.id, s]));

  // ---- step-level model aggregation (clean cost attribution) ----
  const modelMap = new Map();
  const agentModelMap = new Map(); // agent -> Map(modelKey -> {steps, cost})
  const modelForStep = (st) => {
    const key = modelKey(st.provider, st.model, st.variant);
    let m = modelMap.get(key);
    if (!m) {
      m = {
        key, provider: st.provider || "—", model: st.model || "—", variant: st.variant || "",
        steps: 0, cost: 0, fresh: 0, cache_read: 0, output: 0, errors: 0, retries: 0,
        durations: [], ttfts: [], first: null, last: null, sessions: new Set(), agents: new Map(),
      };
      modelMap.set(key, m);
    }
    return m;
  };
  let minTs = null, maxTs = null;
  for (const st of stepRows) {
    const m = modelForStep(st);
    m.steps++;
    m.cost += st.cost || 0;
    m.fresh += st.input || 0;
    m.cache_read += st.cache_read || 0;
    m.output += st.output || 0;
    if (st.finish === "error") m.errors++;
    m.retries += st.retry_count || 0;
    if (st.duration_ms != null) m.durations.push(st.duration_ms);
    if (st.ttft_ms != null) m.ttfts.push(st.ttft_ms);
    if (st.ts != null) {
      if (m.first == null || st.ts < m.first) m.first = st.ts;
      if (m.last == null || st.ts > m.last) m.last = st.ts;
      if (minTs == null || st.ts < minTs) minTs = st.ts;
      if (maxTs == null || st.ts > maxTs) maxTs = st.ts;
    }
    m.sessions.add(st.session_id);
    const agent = st.agent || "—";
    const a = m.agents.get(agent) || { agent, steps: 0, cost: 0 };
    a.steps++; a.cost += st.cost || 0;
    m.agents.set(agent, a);
    let byAgent = agentModelMap.get(agent);
    if (!byAgent) { byAgent = new Map(); agentModelMap.set(agent, byAgent); }
    const am = byAgent.get(m.key) || { key: m.key, provider: m.provider, model: m.model, variant: m.variant, steps: 0, cost: 0 };
    am.steps++; am.cost += st.cost || 0;
    byAgent.set(m.key, am);
  }

  // ---- session-level facts + heuristic task ----
  const sessAgg = [];
  const sessionTask = new Map();
  const domCount = new Map();
  for (const s of sessions) {
    const sts = stepsBySession.get(s.id) || [];
    if (!sts.length) continue;
    const counts = new Map();
    let cost = 0, fresh = 0, cr = 0, out = 0, errors = 0;
    for (const st of sts) {
      const key = modelKey(st.provider, st.model, st.variant);
      counts.set(key, (counts.get(key) || 0) + 1);
      cost += st.cost || 0; fresh += st.input || 0; cr += st.cache_read || 0;
      out += st.output || 0; if (st.finish === "error") errors++;
    }
    let dominant = null, best = -1;
    for (const [k, c] of counts) if (c > best) { best = c; dominant = k; }
    const tools = toolsBySession.get(s.id) || { total: 0, errors: 0, byName: {} };
    const task = classifyTask(s, tools);
    const comp = comps.get(s.id);
    const row = {
      id: s.id, parent_id: s.parent_id || null, isSub: !!s.parent_id,
      agent: s.agent || "—", project_id: s.project_id || null, dominant,
      task, steps: sts.length, cost, fresh, cache_read: cr, output: out, errors,
      prompts: prompts.get(s.id) || 0, comps: comp?.c || 0, comp_cost: comp?.cost || 0,
      toolCalls: tools.total, toolErrors: tools.errors,
      created_at: s.created_at || null, updated_at: s.updated_at || null,
    };
    sessAgg.push(row);
    sessionTask.set(s.id, task);
    domCount.set(dominant, (domCount.get(dominant) || 0) + 1);
  }

  // ---- task x actual model credit ----
  const taskModel = new Map();
  for (const st of stepRows) {
    const task = sessionTask.get(st.session_id);
    if (!task) continue;
    const key = modelKey(st.provider, st.model, st.variant);
    let tm = taskModel.get(task);
    if (!tm) { tm = new Map(); taskModel.set(task, tm); }
    let cell = tm.get(key);
    if (!cell) {
      cell = {
        key, provider: st.provider || "—", model: st.model || "—", variant: st.variant || "",
        steps: 0, cost: 0, fresh: 0, cache_read: 0, output: 0, errors: 0, sessions: new Set(),
      };
      tm.set(key, cell);
    }
    cell.steps++; cell.cost += st.cost || 0; cell.fresh += st.input || 0;
    cell.cache_read += st.cache_read || 0; cell.output += st.output || 0;
    if (st.finish === "error") cell.errors++;
    cell.sessions.add(st.session_id);
  }

  const taskNames = new Set(sessAgg.map((r) => r.task));
  const tasks = [...taskNames].map((task) => {
    const sess = sessAgg.filter((r) => r.task === task);
    const base = finalize(sess);
    const cells = [...(taskModel.get(task)?.values() || [])]
      .filter((c) => c.steps >= 5)
      .map((c) => ({
        key: c.key, provider: c.provider, model: c.model, variant: c.variant,
        sessions: c.sessions.size, steps: c.steps, cost: round(c.cost, 4),
        hit: round(pct(c.cache_read, c.cache_read + c.fresh), 1),
        fresh_per_step: c.steps ? Math.round(c.fresh / c.steps) : 0,
        error_pct: round(pct(c.errors, c.steps), 2),
      }))
      .sort((a, b) => b.steps - a.steps || b.cost - a.cost);
    return {
      task, sessions: base.sessions, steps: base.steps, cost: base.cost,
      cost_per_prompt: base.cost_per_prompt, hit: base.hit,
      fresh_per_step: base.fresh_per_step, comps: base.comps, models: cells,
    };
  }).sort((a, b) => b.cost - a.cost || b.steps - a.steps);

  // ---- model profiles ----
  const totalCost = [...modelMap.values()].reduce((a, m) => a + m.cost, 0);
  const totalSteps = [...modelMap.values()].reduce((a, m) => a + m.steps, 0);
  const zeroSteps = stepRows.filter((step) => (step.cost || 0) === 0).length;
  const taskCreditByModel = new Map(); // key -> Map(task -> {steps, cost})
  for (const [task, tm] of taskModel) {
    for (const [key, c] of tm) {
      let map = taskCreditByModel.get(key);
      if (!map) { map = new Map(); taskCreditByModel.set(key, map); }
      const cur = map.get(task) || { task, steps: 0, cost: 0 };
      cur.steps += c.steps; cur.cost += c.cost;
      map.set(task, cur);
    }
  }
  const models = [...modelMap.values()]
    .filter((m) => m.steps > 0)
    .map((m) => {
      const durations = m.durations.sort((a, b) => a - b);
      const ttfts = m.ttfts.sort((a, b) => a - b);
      const hit = pct(m.cache_read, m.cache_read + m.fresh);
      const profile = {
        key: m.key, provider: m.provider, model: m.model, variant: m.variant || null,
        steps: m.steps, sessions_any: m.sessions.size, sessions_dominant: domCount.get(m.key) || 0,
        cost: round(m.cost, 4), cost_share: round(pct(m.cost, totalCost), 1),
        cost_per_step: round(m.cost / m.steps, 5),
        fresh: m.fresh, cache_read: m.cache_read, output: m.output,
        fresh_per_step: Math.round(m.fresh / m.steps),
        output_per_step: Math.round(m.output / m.steps),
        hit: round(hit, 1),
        errors: m.errors, error_pct: round(pct(m.errors, m.steps), 2),
        retries: m.retries, retry_pct: round(pct(m.retries, m.steps), 2),
        p50_ms: percentile(durations, 50), p90_ms: percentile(durations, 90),
        ttft_p50_ms: percentile(ttfts, 50),
        first_ts: m.first, last_ts: m.last,
        agents: [...m.agents.values()].map((a) => ({ agent: a.agent, steps: a.steps, cost: round(a.cost, 4) })).sort((a, b) => b.steps - a.steps),
        tasks: [...(taskCreditByModel.get(m.key)?.values() || [])].map((t) => ({ task: t.task, steps: t.steps, cost: round(t.cost, 4) })).sort((a, b) => b.steps - a.steps),
      };
      profile.zero_cost = m.cost === 0;
      profile.fit = fitNote(profile);
      return profile;
    })
    .sort((a, b) => b.cost - a.cost || b.steps - a.steps);

  // ---- zero-cost alternatives observed recently / historically ----
  const recentCut = maxTs != null ? maxTs - 14 * DAY : null;
  const alternatives = models
    .filter((m) => m.zero_cost && m.steps >= 300)
    .map((m) => ({
      key: m.key, provider: m.provider, model: m.model, variant: m.variant,
      steps: m.steps, hit: m.hit, fresh_per_step: m.fresh_per_step,
      error_pct: m.error_pct, p50_ms: m.p50_ms, last_ts: m.last_ts,
      recent: recentCut != null && m.last_ts != null && m.last_ts >= recentCut,
    }))
    .sort((a, b) => Number(b.recent) - Number(a.recent) || b.steps - a.steps);

  // ---- context strategy: root sessions ----
  const roots = sessAgg.filter((r) => !r.isSub);
  const paidTop = [...modelMap.values()].filter((m) => m.cost > 0).sort((a, b) => b.cost - a.cost)[0];
  const paidKey = paidTop ? modelKey(paidTop.provider, paidTop.model, paidTop.variant) : null;
  const contextGroups = [buildContextGroup("all", "全部根会话", roots)];
  if (paidKey) {
    const paidRoots = roots.filter((r) => r.dominant === paidKey);
    if (paidRoots.length) contextGroups.push(buildContextGroup("paid", `主力付费模型：${paidKey}（按会话主导模型）`, paidRoots));
  }
  let compactionSteps = 0, compactionCost = 0;
  for (const c of compRows) { compactionSteps += c.c; compactionCost += c.cost || 0; }

  // ---- config + recommendations ----
  const agentsCfg = cfg.agents || cfg.agent || {};
  const defaultModel = cfg.model || null;
  const statsForRef = (ref) => {
    const parsed = parseModelRef(ref);
    if (!parsed) return null;
    const variants = [...modelMap.values()].filter((m) => m.provider === parsed.provider
      && m.model === parsed.model && (!parsed.variant || m.variant === parsed.variant));
    if (!variants.length) return { ...parsed, steps: 0, cost: 0, hit: 0, fresh_per_step: 0, error_pct: 0, p50_ms: null, variants: [] };
    let steps = 0, cost = 0, fresh = 0, cr = 0, errors = 0;
    const durations = [];
    for (const m of variants) {
      steps += m.steps; cost += m.cost; fresh += m.fresh; cr += m.cache_read; errors += m.errors;
      durations.push(...m.durations);
    }
    durations.sort((a, b) => a - b);
    return {
      ...parsed, steps, cost: round(cost, 4),
      hit: round(pct(cr, cr + fresh), 1),
      fresh_per_step: steps ? Math.round(fresh / steps) : 0,
      error_pct: round(pct(errors, steps), 2),
      p50_ms: percentile(durations, 50),
      variants: variants.map((m) => modelKey(m.provider, m.model, m.variant)),
    };
  };
  const agentUsage = (agent) => {
    const rows = [...(agentModelMap.get(agent)?.values() || [])]
      .map((r) => ({ ...r, cost: round(r.cost, 4) }))
      .sort((a, b) => b.steps - a.steps);
    return rows;
  };
  const agentRoles = [{
    key: "default", name: "主代理（默认模型）", agent: "build", mode: "primary",
    model: defaultModel, explicit: true, inherits: false,
  }];
  for (const [name, a] of Object.entries(agentsCfg)) {
    if (!a || typeof a !== "object") continue;
    agentRoles.push({
      key: `agent:${name}`, name, agent: name, mode: a.mode || "subagent",
      model: a.model || defaultModel, explicit: !!a.model, inherits: !a.model,
    });
  }
  for (const role of agentRoles) {
    role.target_stats = role.model ? statsForRef(role.model) : null;
    role.observed = agentUsage(role.agent);
  }

  // configured providers/models with zero observed steps
  const configuredUnused = [];
  const configuredAll = [];
  for (const [pid, prov] of Object.entries(cfg.providers || {})) {
    for (const mname of Object.keys(prov?.models || {})) {
      const steps = [...modelMap.values()].filter((m) => m.provider === pid && m.model === mname)
        .reduce((a, m) => a + m.steps, 0);
      const item = { provider: pid, model: mname, base_url: prov?.settings?.baseURL || null, steps, name: prov?.name || pid };
      configuredAll.push(item);
      if (!steps) configuredUnused.push(item);
    }
  }

  const findings = [];
  findings.push(`当前窗口（${new Date(since).toISOString()} 至 ${new Date(now).toISOString()}）共 ${totalSteps} 个 assistant 步，记录成本 $${round(totalCost, 2)}；零成本模型步占 ${round(pct(zeroSteps, totalSteps), 1)}%，压缩步 ${compactionSteps} 次、成本 $${round(compactionCost, 2)}。`);
  if (paidKey) {
    const g = contextGroups.find((x) => x.key === "paid");
    const all = contextGroups[0];
    if (g) {
      const h = g.compare.heavy, nc = g.compare.no_comp, wc = g.compare.with_comp;
      findings.push(`${g.label}：压缩 ≥4 次的根会话占该组 ${h ? h.session_share : 0}% 的会话数、${h ? h.cost_share : 0}% 的成本；无压缩会话每轮提示 $${nc.cost_per_prompt ?? "—"}（命中 ${nc.hit}%），有压缩会话 $${wc.cost_per_prompt ?? "—"}（命中 ${wc.hit}%），其中重度压缩 $${h?.cost_per_prompt ?? "—"}。相关而非因果：长会话本身承载更复杂的任务。`);
    }
    const ah = all.compare.heavy;
    findings.push(`全部根会话中，${all.compare.with_comp.sessions} 个发生过压缩的会话占根会话助手成本 ${all.compare.with_comp.cost_share}%；重度压缩 ${ah.sessions} 个占 ${ah.cost_share}%。压缩调用成本单列，不能据此断言压缩便宜或拆分会话更省。`);
  }
  const subModel = models.find((m) => m.provider.includes("subagent") && m.cost > 1);
  if (subModel) {
    findings.push(`子代理渠道 ${subModel.provider}/${subModel.model}：${subModel.steps} 步花费 $${subModel.cost.toFixed(2)}（占全量成本 ${subModel.cost_share}%），命中 ${subModel.hit}%、fresh/步 ${subModel.fresh_per_step}、错误率 ${subModel.error_pct}%。`);
  }

  const recommendations = [];
  const promptCost = (value) => value == null ? "暂无提示样本" : `$${value}`;
  if (paidTop) {
    const mainModels = models.filter((m) => m.provider === paidTop.provider && m.model === paidTop.model);
    const mainSteps = mainModels.reduce((a, m) => a + m.steps, 0);
    const mainCost = mainModels.reduce((a, m) => a + m.cost, 0);
    const g = contextGroups.find((x) => x.key === "paid") || contextGroups[0];
    recommendations.push({
      id: "main-default", priority: "核对成本来源",
      title: "核对主要成本模型与长会话，先建立同类任务基线",
      target: "opencode.jsonc → model（主代理默认模型）",
      current: defaultModel || "当前配置未显式指定默认模型",
      proposal: `先核对 ${defaultModel || `${paidTop.provider || "未知渠道"}/${paidTop.model || "未知模型"}`} 与实际任务的对应关系；对高成本会话设置观察边界。没有质量评分，不据此判断模型能力或建议直接切换。`,
      evidence: [
        `${paidTop.provider}/${paidTop.model} 各变体共 ${mainSteps} 步、$${mainCost.toFixed(2)}，占全量步成本 ${round(pct(mainCost, totalCost), 1)}%；错误率 ${round(pct(mainModels.reduce((a, m) => a + m.errors, 0), mainSteps), 2)}%。`,
        g ? `根会话样本中，有压缩会话每轮提示成本 ${promptCost(g.compare.with_comp.cost_per_prompt)}，无压缩 ${promptCost(g.compare.no_comp.cost_per_prompt)}；重度压缩会话（${g.compare.heavy?.sessions ?? 0} 个）占该组成本 ${g.compare.heavy?.cost_share ?? 0}%。` : "",
      ].filter(Boolean),
      verification: "按周对比该模型成本、会话数、错误率；挑 2–3 个超长会话把独立子任务拆到新会话或子代理，核对总成本与返工情况（质量未在数据中度量）。",
      confidence: "中：成本与缓存数据直接；拆分后的产出质量未验证",
    });
  }
  if (subModel) {
    const mainPeer = models.find((m) => m.key === paidKey);
    recommendations.push({
      id: "subagent-channel", priority: "优先排查",
      title: "子代理渠道成本效率偏低：先分流只读/轻量任务，保留高价值强推理子任务",
      target: "opencode.jsonc → agents.general / agents.explore 的模型选择",
      current: agentRoles.filter((r) => ["general", "explore"].includes(r.agent)).map((r) => `${r.agent}: ${r.model}${r.inherits ? "（继承默认）" : ""}`).join("；") || "未单独配置",
      proposal: "保留强模型处理复杂评审/实现；把检索、只读核对、资料整理等子任务试用零成本模型，观察成本与返工。",
      evidence: [
        `${subModel.key}：${subModel.steps} 步 / $${subModel.cost.toFixed(2)}，占全量成本 ${subModel.cost_share}%、步数 ${round(pct(subModel.steps, totalSteps), 1)}%；每步 $${subModel.cost_per_step}、命中 ${subModel.hit}%、fresh/步 ${subModel.fresh_per_step}。`,
        mainPeer ? `同模型主渠道 ${mainPeer.key}：每步 $${mainPeer.cost_per_step}、命中 ${mainPeer.hit}%、fresh/步 ${mainPeer.fresh_per_step}；子代理渠道每步成本约为其 ${(subModel.cost_per_step / mainPeer.cost_per_step).toFixed(2)} 倍。差异可能同时来自渠道计价与子会话独立上下文，数据无法单独拆分。` : "",
        `零成本候选（全量观察）：${alternatives.slice(0, 3).map((a) => `${a.key} ${a.steps} 步、命中 ${a.hit}%、fresh/步 ${a.fresh_per_step}、错误率 ${a.error_pct}%`).join("；")}。`,
      ].filter(Boolean),
      verification: "先挑 10 个只读/检索子任务做 A/B：同一提示、同一验收标准，比较完成率、主代理返工次数、工具错误率与成本；数据中没有质量评分，不能仅凭成本替换。",
      confidence: "中：成本/缓存证据明确；替代模型在 explore 任务上的质量未验证",
    });
  }
  const exploreRole = agentRoles.find((r) => r.agent === "explore");
  const generalRole = agentRoles.find((r) => r.agent === "general");
  if (exploreRole || generalRole) {
    const alt = alternatives.find((a) => a.recent) || alternatives[0];
    const exploreObs = exploreRole?.observed || [];
    const generalObs = generalRole?.observed || [];
    const obsText = (rows) => rows.slice(0, 2).map((r) => `${r.provider}/${r.model}${r.variant ? ":" + r.variant : ""} ${r.steps} 步/$${r.cost.toFixed(2)}`).join("、") || "无记录";
    if (alt) {
      recommendations.push({
        id: "agent-models", priority: "小范围试用",
        title: "先只调整 explore 的模型，验证零成本模型在检索类任务上的可用性",
        target: "opencode.jsonc → agents.explore（以及后续 agents.general）",
        current: `explore: ${exploreRole?.model || "—"}${exploreRole?.inherits ? "（继承默认）" : ""}；general: ${generalRole?.model || "—"}${generalRole?.inherits ? "（继承默认）" : ""}`,
        proposal: `将 agents.explore 试用 ${alt.key}；general 暂保留 ${generalRole?.model || "当前配置"}，仅把只读/检索类委派改用零成本模型。`,
        evidence: [
          `explore 已观察：${obsText(exploreObs)}；general 已观察：${obsText(generalObs)}。`,
          `候选 ${alt.key}：${alt.steps} 步、记录成本 $0、命中 ${alt.hit}%、fresh/步 ${alt.fresh_per_step}、错误率 ${alt.error_pct}%、P50 ${alt.p50_ms != null ? (alt.p50_ms / 1000).toFixed(1) + "s" : "—"}。该模型主要在 build 会话中被观察，用于 explore 属于外推。`,
        ],
        verification: "先只改 explore 跑 3–5 个真实只读检索任务，对比结果完整性、引用文件准确性与主代理返工次数；无异常再推广到 general 的只读子任务。保留回滚：改回当前模型即可。",
        confidence: "低-中：替代模型指标好但任务类型不同，需实测质量",
      });
    }
  }

  const modelDetails = buildModelDetails({ stepRows, sessionMap, models, cfg, now });

  const caveats = [
    `样本窗口：${new Date(since).toISOString()} ~ ${new Date(now).toISOString()}；仅代表本机当前用户这段时期的使用。`,
    "没有任务类型标签，也没有人工质量评分：任务归类按 agent、标题关键词与工具调用占比启发式推断；模型结论基于成本、缓存、错误、延迟与任务分布等代理指标，不等于质量结论。",
    "根会话对比是相关性而非因果：压缩次数与任务规模高度相关，长会话成本/轮更高不能证明是压缩造成，也不能直接推断把同一任务拆成多个新会话就能保持同等产出。",
    "成本口径：模型画像与任务×模型按实际执行步骤归属模型；上下文对比按会话统计 assistant 步成本（压缩成本单列）；个别会话混用模型，会话级主导模型仅用于分桶。",
    "缓存命中率 = cache.read / (cache.read + fresh input)；当前渠道基本不报 cache.write。",
    "模型详情的报错根因分两栏：已验证只列数据/错误消息直接可见的事实；未验证假设需网关日志、请求级追踪或 A/B 实测才能确认，不能把相关性当因果。",
    "模型详情按逻辑模型名分组、按渠道（provider）分 tab；同一模型不同渠道的缓存与错误不混算，极小样本（<10 步）不用于渠道优劣结论。",
    "切换模型/配置前先做小范围 A/B，记录完成质量、返工次数与总成本；本页建议均未经过变更后实测。",
  ];

  return {
    generated_at: now,
    window: { since, asOf: now },
    period: {
      from: minTs, to: maxTs,
      days: minTs && maxTs ? Math.max(1, Math.round((maxTs - minTs) / DAY)) : 0,
    },
    totals: {
      sessions: sessions.length, scored_sessions: sessAgg.length,
      root_sessions: roots.length, sub_sessions: sessAgg.length - roots.length,
      steps: totalSteps, cost: round(totalCost, 4),
      zero_cost_steps: zeroSteps, zero_cost_step_pct: round(pct(zeroSteps, totalSteps), 1),
      compaction_steps: compactionSteps, compaction_cost: round(compactionCost, 4),
      compaction_cost_share: round(pct(compactionCost, totalCost + compactionCost), 2),
    },
    models,
    modelDetails,
    tasks,
    alternatives,
    context: {
      main_paid_model: paidKey,
      bucket_defs: BUCKET_DEFS,
      groups: contextGroups,
    },
    config: {
      default_model: defaultModel,
      roles: agentRoles,
      unused_configured: configuredUnused,
      configured_count: configuredAll.length,
    },
    findings,
    recommendations: recommendations.map((r) => ({ ...r, ruleVersion: RULE_VERSION, trigger: true, source: r.evidence || [], hypothesis: r.hypothesis || r.verification, responsibility: "unknown" })),
    caveats,
  };
}
