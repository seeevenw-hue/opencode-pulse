import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { providerBaseUrls } from "./sync.mjs";

const execFileAsync = promisify(execFile);
const DAY = 86400000;

const PLAN_STATUS = new Set(["todo", "doing", "blocked", "done"]);
const PLAN_PRIORITY = new Set(["P0", "P1", "P2"]);

const SOURCE_EXT = /\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|sh|bash|sql|html|css|scss|less)$/i;
const TEST_RE = /(^|\/)(__tests__|tests?|spec)(\/|$)|\.(test|spec)\.(js|jsx|ts|tsx|mjs|cjs|vue|svelte)$|_test\.(go|py|rb|rs)$|^test_.*\.py$/i;
const CHECKBOX_RE = /^\s*[-*+]\s+\[([ xX])\]\s+(.+?)\s*$/;

function pct(part, total) {
  return total > 0 ? (part / total) * 100 : 0;
}

function clamp(n, lo = 0, hi = 100) {
  return Math.max(lo, Math.min(hi, n));
}

function projectLabel(row) {
  if (row.name) return row.name;
  const base = row.worktree ? path.basename(row.worktree) : "";
  return base || row.id.slice(0, 8);
}

async function git(dir, args, { timeout = 8000, maxBuffer = 16 * 1024 * 1024 } = {}) {
  const { stdout } = await execFileAsync("git", ["-C", dir, ...args], {
    timeout, maxBuffer, encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  return stdout;
}

function parseBranchHeader(line) {
  let rest = String(line || "").replace(/^##\s*/, "").trim();
  const noCommits = rest.match(/^No commits yet on (.+)$/i);
  if (noCommits) return noCommits[1];
  if (rest.startsWith("HEAD (no branch)")) return "HEAD (detached)";
  rest = rest.replace(/\s+\(no branch\)$/, "");
  const branch = rest.split("...")[0].split(" ")[0];
  return branch || null;
}

function parsePorcelain(text) {
  let branch = null;
  let staged = 0, modified = 0, untracked = 0, dirtyTotal = 0;
  const records = String(text || "").split("\0");
  for (let i = 0; i < records.length; i++) {
    const line = records[i];
    if (!line) continue;
    if (line.startsWith("##")) { branch = parseBranchHeader(line); continue; }
    if (line.length < 4) continue;
    const x = line[0], y = line[1];
    const file = line.slice(3);
    if (path.posix.basename(file) === ".DS_Store") {
      if (x === "R" || y === "R" || x === "C" || y === "C") i++;
      continue;
    }
    dirtyTotal++;
    if (x === "?" && y === "?") { untracked++; continue; }
    if (x !== " " && x !== "?") staged++;
    if (y !== " " && y !== "?") modified++;
    if (x === "R" || y === "R" || x === "C" || y === "C") i++;
  }
  return { branch, staged, modified, untracked, dirtyTotal };
}

function parseGitLog(stdout) {
  const commits = [];
  for (const chunk of String(stdout || "").split("\x1e")) {
    if (!chunk.trim()) continue;
    const lines = chunk.replace(/^\n+/, "").split("\n");
    const head = lines.shift().split("\x1f");
    const [hash, date, author, subject] = head;
    if (!hash) continue;
    let files = 0, insertions = 0, deletions = 0;
    for (const line of lines) {
      const m = line.match(/^(\d+|-)\t(\d+|-)\t/);
      if (!m) continue;
      files++;
      if (m[1] !== "-") insertions += Number(m[1]);
      if (m[2] !== "-") deletions += Number(m[2]);
    }
    commits.push({
      hash,
      ts: Date.parse(date) || null,
      author: (author || "").slice(0, 80),
      subject: (subject || "").slice(0, 240),
      files,
      insertions,
      deletions,
    });
  }
  return commits;
}

function rankDoc(rel) {
  const lower = rel.toLowerCase();
  let score = 5;
  if (lower.startsWith("docs/") || lower.startsWith("qa/")) score = 2;
  if (/(readme|agents?|plan|todo|roadmap|spec|checklist|requirement|任务|计划|验收|设计|milestone)/.test(lower)) score = 1;
  return score;
}

function readChecklists(dir, files) {
  const docs = files
    .filter((f) => /\.(md|mdx)$/i.test(f) && !f.startsWith("node_modules/") && !f.startsWith(".git/"))
    .sort((a, b) => rankDoc(a) - rankDoc(b) || a.length - b.length)
    .slice(0, 80);
  let done = 0, total = 0;
  const open = [];
  for (const rel of docs) {
    const abs = path.join(dir, rel);
    let st;
    try { st = fs.lstatSync(abs); } catch { continue; }
    if (!st.isFile() || st.size > 300 * 1024) continue;
    let text;
    try { text = fs.readFileSync(abs, "utf8"); } catch { continue; }
    for (const raw of text.split(/\r?\n/)) {
      const m = raw.match(CHECKBOX_RE);
      if (!m) continue;
      total++;
      if (m[1].toLowerCase() === "x") done++;
      else if (open.length < 30) open.push({ text: m[2].slice(0, 180), file: rel });
    }
  }
  return { done, total, open };
}

export async function scanProject(row, now) {
  const dir = row.worktree;
  const base = {
    path_exists: 0, is_git: 0, branch: null, head_hash: null, head_subject: null, head_time: null,
    dirty_total: null, staged: null, modified: null, untracked: null, commits_total: null, commits_30d: null,
    last_commit_time: null, tracked_files: null, source_files: null, test_files: null, doc_files: null,
    has_readme: null, has_agents: null, checklist_done: null, checklist_total: null, checklist_open: "[]",
    repo_error: null, scan_status: "unknown", unknown_fields: [], scanned_at: now,
  };
  if (!dir) return { ...base, repo_error: "缺少工作目录", unknown_fields: ["repository"], scan_status: "unknown" };
  let exists = false;
  try { exists = fs.statSync(dir).isDirectory(); } catch { exists = false; }
  if (!exists) return { ...base, repo_error: "目录不存在", unknown_fields: ["repository"], scan_status: "unknown" };

  base.path_exists = 1;
  let isGit = false;
  try {
    const top = (await git(dir, ["rev-parse", "--show-toplevel"])).trim();
    const realTop = fs.realpathSync(top);
    const realDir = fs.realpathSync(dir);
    isGit = realTop === realDir;
  } catch { isGit = false; }

  if (!isGit) {
    return { ...base, is_git: 0, repo_error: row.vcs === "git" ? "不是 Git 仓库根目录" : null,
      unknown_fields: row.vcs === "git" ? ["repository"] : [], scan_status: row.vcs === "git" ? "unknown" : "ok" };
  }

  const failures = [];
  const command = async (args) => {
    try { return await git(dir, args); }
    catch (err) {
      failures.push(`${args[0]}: ${err.killed ? "timeout" : `exit ${err.code ?? "unknown"}`} ${String(err.stderr || err.message).trim().slice(0, 160)}`);
      return null;
    }
  };
  const results = await Promise.all([
    command(["status", "--porcelain=v1", "-z", "-b", "--untracked-files=all"]),
    command(["log", "-1", "--format=%H%x1f%cI%x1f%s"]),
    command(["rev-list", "--count", "HEAD"]),
    command(["rev-list", "--count", "--since=" + new Date(now - 30 * DAY).toISOString(), "HEAD"]),
    command(["log", "-n", "200", "--pretty=format:%x1e%H%x1f%cI%x1f%an%x1f%s", "--numstat"]),
    command(["ls-files", "-z"]),
  ]);
  const [statusOut, headOut, totalOut, c30Out, logOut, filesOut] = results;
  const unknown = [];
  if (statusOut == null) unknown.push("dirty_total", "staged", "modified", "untracked", "branch");
  if (headOut == null) unknown.push("head_hash", "head_subject", "head_time");
  if (totalOut == null) unknown.push("commits_total");
  if (c30Out == null) unknown.push("commits_30d");
  if (logOut == null) unknown.push("commits", "last_commit_time");
  if (filesOut == null) unknown.push("tracked_files", "source_files", "test_files", "doc_files", "has_agents", "checklist_done", "checklist_total", "checklist_open");

  const st = parsePorcelain(statusOut || "");
  let headHash = null, headTime = null, headSubject = null;
  if (headOut) {
    const [h, d, s] = headOut.trim().split("\x1f");
    headHash = h || null;
    headTime = Date.parse(d) || null;
    headSubject = (s || "").slice(0, 240) || null;
  }
  const files = filesOut == null ? [] : filesOut.split("\0").filter(Boolean);
  let sourceFiles = 0, testFiles = 0, docFiles = 0, hasReadme = 0, hasAgents = 0;
  for (const f of files) {
    if (!/\.(md|mdx|rst|txt)$/i.test(f)) {
      if (SOURCE_EXT.test(f)) sourceFiles++;
      if (TEST_RE.test(f)) testFiles++;
    }
    if (/\.(md|mdx|rst)$/i.test(f)) docFiles++;
    if (/(^|\/)agents\.md$/i.test(f)) hasAgents = 1;
  }
  // README is an entry-point document in the current worktree, not an index entry.
  try {
    hasReadme = Number(fs.readdirSync(dir, { withFileTypes: true }).some((entry) =>
      entry.isFile() && /^readme(\.(md|mdx|rst|txt))?$/i.test(entry.name)));
  } catch (err) {
    hasReadme = null;
    unknown.push("has_readme");
    failures.push(`README: ${err.code || err.message}`);
  }
  const checklists = filesOut == null ? { done: null, total: null, open: [] } : readChecklists(dir, files);
  const commits = parseGitLog(logOut || "");
  const lastCommit = commits[0]?.ts || headTime || null;

  return {
    ...base,
    is_git: 1,
    branch: st.branch,
    head_hash: headHash,
    head_subject: headSubject,
    head_time: headTime,
    dirty_total: statusOut == null ? null : st.dirtyTotal,
    staged: statusOut == null ? null : st.staged,
    modified: statusOut == null ? null : st.modified,
    untracked: statusOut == null ? null : st.untracked,
    commits_total: totalOut == null ? null : Number(totalOut.trim()) || 0,
    commits_30d: c30Out == null ? null : Number(c30Out.trim()) || 0,
    last_commit_time: lastCommit,
    tracked_files: filesOut == null ? null : files.length,
    source_files: filesOut == null ? null : sourceFiles,
    test_files: filesOut == null ? null : testFiles,
    doc_files: filesOut == null ? null : docFiles,
    has_readme: hasReadme,
    has_agents: filesOut == null ? null : hasAgents,
    checklist_done: checklists.done,
    checklist_total: checklists.total,
    checklist_open: JSON.stringify(checklists.open),
    repo_error: unknown.length ? `仓库扫描部分失败：${failures.join("; ")}` : null,
    scan_status: unknown.length ? "unknown" : "ok",
    unknown_fields: unknown,
    commits,
  };
}

/**
 * Read-only repository scan. Runs local `git` against each project directory
 * (never writes to the source repo or OpenCode DB) and stores the snapshot +
 * commit iteration history in usage.db.
 */
export async function scanRepositories(db, { now = Date.now() } = {}) {
  const started = Date.now();
  const rows = db.prepare("SELECT id, worktree, vcs FROM projects").all();
  const update = db.prepare(`
    UPDATE projects SET
      path_exists=?, is_git=?, branch=?, head_hash=?, head_subject=?, head_time=?,
      dirty_total=?, staged=?, modified=?, untracked=?, commits_total=?, commits_30d=?,
      last_commit_time=?, tracked_files=?, source_files=?, test_files=?, doc_files=?,
      has_readme=?, has_agents=?, checklist_done=?, checklist_total=?, checklist_open=?,
      repo_error=?, scanned_at=?
    WHERE id=?
  `);
  const insertIter = db.prepare(`
    INSERT INTO project_iterations (project_id, hash, ts, author, subject, files, insertions, deletions, recorded_at)
    VALUES (?,?,?,?,?,?,?,?,?)
    ON CONFLICT(project_id, hash) DO UPDATE SET
      ts=excluded.ts, author=excluded.author, subject=excluded.subject,
      files=excluded.files, insertions=excluded.insertions, deletions=excluded.deletions
  `);
  let scanned = 0, gitProjects = 0, errors = 0, iterations = 0;
  for (const row of rows) {
    let result;
    try {
      result = await scanProject(row, now);
    } catch (err) {
      result = {
        path_exists: null, is_git: null, branch: null, head_hash: null, head_subject: null, head_time: null,
        dirty_total: null, staged: null, modified: null, untracked: null, commits_total: null, commits_30d: null,
        last_commit_time: null, tracked_files: null, source_files: null, test_files: null, doc_files: null,
        has_readme: null, has_agents: null, checklist_done: null, checklist_total: null, checklist_open: "[]",
        repo_error: String(err?.message || err).slice(0, 200), scan_status: "unknown", unknown_fields: ["repository"], scanned_at: now,
      };
    }
    update.run(
      result.path_exists ?? null, result.is_git ?? null, result.branch ?? null, result.head_hash ?? null,
      result.head_subject ?? null, result.head_time ?? null, result.dirty_total ?? null, result.staged ?? null,
      result.modified ?? null, result.untracked ?? null, result.commits_total ?? null, result.commits_30d ?? null,
      result.last_commit_time ?? null, result.tracked_files ?? null, result.source_files ?? null,
      result.test_files ?? null, result.doc_files ?? null, result.has_readme ?? null, result.has_agents ?? null,
      result.checklist_done ?? null, result.checklist_total ?? null, result.checklist_open ?? "[]",
      result.repo_error ?? null, result.scanned_at || now, row.id
    );
    for (const c of result.commits || []) {
      insertIter.run(
        row.id, c.hash, c.ts ?? null, c.author ?? null, c.subject ?? null,
        c.files || 0, c.insertions || 0, c.deletions || 0, now
      );
      iterations++;
    }
    scanned++;
    if (result.is_git) gitProjects++;
    if (result.repo_error) errors++;
  }
  return { scanned, gitProjects, errors, iterations, ms: Date.now() - started, at: now };
}

/* ------------------------------ assessment ------------------------------ */

export function assessProject(p, { d30 = {}, tools30 = {}, plans = {} } = {}) {
  const dim = (key, label, weight, score, detail) => ({
    key, label, weight, score: score == null ? null : Math.round(clamp(score)), detail,
  });
  const dims = [];

  const plansTotal = plans.total || 0;
  dims.push(dim("plans", "后续计划", 0.2, plansTotal ? ((plans.done || 0) / plansTotal) * 100 : null,
    plansTotal ? `${plans.done || 0}/${plansTotal} 项已完成` : "尚未登记后续计划"));

  const clTotal = p.checklist_total || 0;
  dims.push(dim("checklist", "文档清单", 0.2, clTotal ? ((p.checklist_done || 0) / clTotal) * 100 : null,
    clTotal ? `${p.checklist_done || 0}/${clTotal} 项已勾选` : "未发现 Markdown 勾选清单"));

  let repoScore = 0;
  const repoBits = [];
  const repoUnknown = p.repo_error || p.path_exists == null || p.is_git == null || (p.is_git && (p.dirty_total == null || p.head_hash == null));
  if (repoUnknown) repoBits.push("仓库扫描未知");
  else if (p.path_exists) { repoScore += 30; repoBits.push("目录存在"); } else repoBits.push("目录缺失");
  if (!repoUnknown && p.is_git) { repoScore += 30; repoBits.push("Git"); } else if (!repoUnknown && p.path_exists) repoBits.push("非 Git");
  if (!repoUnknown && p.head_hash) { repoScore += 20; repoBits.push(`HEAD ${String(p.head_hash).slice(0, 7)}`); }
  if (!repoUnknown && p.is_git) {
    if ((p.dirty_total || 0) === 0 && p.head_hash) { repoScore += 20; repoBits.push("工作区干净"); }
    else repoBits.push(`${p.dirty_total || 0} 处未提交`);
  }
  dims.push(dim("repo", "仓库就绪", 0.15, repoUnknown ? null : repoScore, repoBits.join(" · ")));

  if (p.is_git) {
    const tf = p.test_files || 0, sf = p.source_files || 0;
    dims.push(dim("tests", "测试信号", 0.1, tf > 0 ? 100 : 0,
      tf > 0 ? `${tf} 个测试文件 / ${sf} 个源文件（未执行测试）` : "未发现测试文件（未执行测试）"));
    let docScore = 0; const docBits = [];
    if (p.has_readme == null || p.has_agents == null) {
      dims.push(dim("docs", "文档就绪", 0.1, null, "文档扫描未知"));
    } else {
      if (p.has_readme) { docScore += 50; docBits.push("README"); }
      if (p.has_agents) { docScore += 50; docBits.push("AGENTS.md"); }
      dims.push(dim("docs", "文档就绪", 0.1, docScore, docBits.length ? docBits.join(" + ") : "未发现 README / AGENTS.md"));
    }
  } else {
    dims.push(dim("tests", "测试信号", 0.1, null, "非 Git 仓库，未扫描文件"));
    dims.push(dim("docs", "文档就绪", 0.1, null, "非 Git 仓库，未扫描文件"));
  }

  let act = 0; const actBits = [];
  const nS = d30.sessions || 0, nC = p.commits_30d || 0;
  if (nS > 0) { act += 50; actBits.push(`近 30 天 ${nS} 个会话`); } else actBits.push("近 30 天无会话");
  if (nC > 0) { act += 50; actBits.push(`${nC} 次提交`); } else actBits.push("无近期提交");
  if (p.archived_at) { act = Math.min(act, 40); actBits.push("已归档"); }
  dims.push(dim("activity", "近期推进", 0.15, act, actBits.join(" · ")));

  const ms = d30.steps || 0, me = d30.errors || 0, tc = tools30.calls || 0, te = tools30.errors || 0;
  let stab = null, stabDetail = "近 30 天无调用数据";
  if (ms + tc > 0) {
    const mRate = ms ? (me / ms) * 100 : 0;
    const tRate = tc ? (te / tc) * 100 : 0;
    stab = clamp(100 - mRate * 8 - tRate * 4, 0, 100);
    stabDetail = `模型错误 ${me}/${ms} (${mRate.toFixed(1)}%) · 工具错误 ${te}/${tc} (${tRate.toFixed(1)}%)`;
  }
  dims.push(dim("stability", "运行稳定", 0.1, stab, stabDetail));

  const active = dims.filter((d) => d.score != null);
  const wsum = active.reduce((a, d) => a + d.weight, 0);
  const score = wsum ? Math.round(active.reduce((a, d) => a + d.score * d.weight, 0) / wsum) : null;
  const level = score == null ? "数据不足" : score >= 80 ? "较完整" : score >= 60 ? "推进中" : score >= 40 ? "早期" : "待建设";
  return {
    score, level, dimensions: dims,
    note: "启发式信号：来自文档勾选清单、已登记计划、当前仓库扫描与近 30 天运行数据；未解析需求语义，不等同验收结论。",
  };
}

/* ------------------------------- merges -------------------------------- */

function placeholders(n) {
  return Array.from({ length: n }, () => "?").join(",");
}

/**
 * Aliases let several OpenCode project_id rows (same folder re-created, or a
 * renamed project) be counted as one canonical project. Stored only in usage.db.
 */
function mergeIndex(db) {
  const rows = db.prepare("SELECT * FROM projects").all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const links = db.prepare("SELECT source_id, canonical_id, reason, created_at FROM project_merges ORDER BY created_at").all();
  const linkBySource = new Map(links.map((l) => [l.source_id, l]));
  const terminal = (id) => {
    let cur = id;
    const seen = new Set();
    while (linkBySource.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      const next = linkBySource.get(cur)?.canonical_id;
      if (!next || next === cur) break;
      cur = next;
    }
    return cur;
  };
  const canonicalOf = (id) => {
    const end = terminal(id);
    return byId.has(end) ? end : (byId.has(id) ? id : end);
  };
  const memberMap = new Map();
  for (const p of rows) {
    const c = canonicalOf(p.id);
    if (!memberMap.has(c)) memberMap.set(c, []);
    memberMap.get(c).push(p.id);
  }
  return {
    rows, byId, links, linkBySource, canonicalOf,
    membersOf: (id) => memberMap.get(canonicalOf(id)) || [id],
    isCanonical: (id) => canonicalOf(id) === id,
  };
}

export function canonicalProject(db, id) {
  if (!id) return null;
  const idx = mergeIndex(db);
  const row = idx.byId.get(idx.canonicalOf(id));
  return row ? { id: row.id, name: row.name, worktree: row.worktree, label: projectLabel(row) } : null;
}

export function mergeProject(db, targetId, sourceId, { reason = "手动合并", now = Date.now() } = {}) {
  if (!targetId || !sourceId) throw new Error("缺少 target 或 source 项目 ID");
  if (targetId === sourceId) throw new Error("不能合并到自身");
  const idx = mergeIndex(db);
  if (!idx.byId.has(targetId)) throw new Error("目标项目不存在");
  if (!idx.byId.has(sourceId)) throw new Error("来源项目不存在");
  const canonicalId = idx.canonicalOf(targetId);
  if (idx.canonicalOf(sourceId) === canonicalId) throw new Error("这两个项目已经属于同一项目组");
  const src = idx.byId.get(sourceId);
  const label = src.name || (src.worktree ? path.basename(src.worktree) : sourceId.slice(0, 8));
  db.prepare(`
    INSERT INTO project_merges(source_id, canonical_id, reason, created_at)
    VALUES (?,?,?,?)
    ON CONFLICT(source_id) DO UPDATE SET
      canonical_id=excluded.canonical_id, reason=excluded.reason, created_at=excluded.created_at
  `).run(sourceId, canonicalId, String(reason || "").slice(0, 300) || null, now);
  db.prepare("DELETE FROM project_merge_skips WHERE source_id=? AND canonical_id=?").run(sourceId, canonicalId);
  return { canonical_id: canonicalId, source_id: sourceId, source_label: projectLabel(src), merged_at: now };
}

export function unmergeProject(db, canonicalId, sourceId) {
  if (!canonicalId || !sourceId) throw new Error("缺少 canonical 或 source 项目 ID");
  const idx = mergeIndex(db);
  if (!idx.byId.has(sourceId)) throw new Error("来源项目不存在");
  const cid = idx.canonicalOf(canonicalId);
  if (idx.canonicalOf(sourceId) !== cid) throw new Error("该来源不属于当前项目");
  if (sourceId === cid) throw new Error("不能拆分主记录");
  const r = db.prepare("DELETE FROM project_merges WHERE source_id=?").run(sourceId);
  if (r.changes > 0) {
    db.prepare(`
      INSERT INTO project_merge_skips(source_id, canonical_id, reason, created_at)
      VALUES (?,?,?,?)
      ON CONFLICT(source_id, canonical_id) DO UPDATE SET
        reason=excluded.reason, created_at=excluded.created_at
    `).run(sourceId, cid, "用户手动拆分，禁止自动合并", Date.now());
  }
  return { canonical_id: cid, source_id: sourceId, removed: r.changes > 0 };
}

function normPath(p) {
  if (!p) return "";
  let s = path.resolve(String(p));
  try { s = fs.realpathSync(s); } catch { /* path may be missing on disk */ }
  return s.replace(/\/+$/, "") || "/";
}

/**
 * Detect likely duplicates that share a worktree path (renamed projects are an
 * explicit mapping instead). Returns suggestions; never merges on its own.
 */
export function mergeCandidates(db) {
  const idx = mergeIndex(db);
  const stats = new Map();
  for (const r of db.prepare(`
    SELECT project_id, COUNT(*) sessions, COALESCE(SUM(cost),0) cost, MAX(COALESCE(updated_at, created_at)) last_at
    FROM sessions WHERE project_id IS NOT NULL GROUP BY project_id
  `).all()) stats.set(r.project_id, r);

  const groupByPath = new Map();
  for (const p of idx.rows) {
    const cid = idx.canonicalOf(p.id);
    const key = normPath(p.worktree);
    if (!key) continue;
    if (!groupByPath.has(key)) groupByPath.set(key, { worktree: p.worktree || key, canonicals: new Set() });
    groupByPath.get(key).canonicals.add(cid);
  }

  const canonicalStats = (cid) => {
    let sessions = 0, cost = 0, last_at = null;
    for (const mid of idx.membersOf(cid)) {
      const s = stats.get(mid);
      if (!s) continue;
      sessions += s.sessions; cost += s.cost;
      if (s.last_at && (!last_at || s.last_at > last_at)) last_at = s.last_at;
    }
    return { sessions, cost, last_at };
  };
  const score = (p, st) => (p.archived_at ? 0 : 1000) + (p.path_exists ? 100 : 0) + (p.is_git ? 50 : 0)
    + Math.min(st.sessions || 0, 500) + (st.cost > 0 ? 10 : 0) + (p.updated_at || 0) / 1e15;

  const out = [];
  for (const [key, g] of groupByPath) {
    if (g.canonicals.size < 2) continue;
    const projects = [...g.canonicals].map((cid) => {
      const p = idx.byId.get(cid);
      const st = canonicalStats(cid);
      return {
        id: cid, label: projectLabel(p), name: p.name || null, worktree: p.worktree,
        path_exists: p.path_exists || 0, is_git: p.is_git || 0, archived_at: p.archived_at || null,
        member_count: idx.membersOf(cid).length,
        sessions: st.sessions, cost: st.cost, last_at: st.last_at,
        _score: score(p, st),
      };
    }).sort((a, b) => b._score - a._score || b.sessions - a.sessions);
    const target = projects[0];
    const sources = projects.slice(1);
    for (const x of projects) delete x._score;
    out.push({
      worktree: g.worktree, path_key: key, reason: "同一 worktree 路径",
      target, sources, sessions: projects.reduce((a, x) => a + x.sessions, 0),
    });
  }
  return out.sort((a, b) => b.sessions - a.sessions || a.worktree.localeCompare(b.worktree));
}

/**
 * Auto-merge duplicate project rows that point at the same normalized worktree.
 * Targets use the same ranking as manual suggestions. A pair explicitly split
 * via unmergeProject is recorded in project_merge_skips and left alone.
 */
export function autoMergeSameWorktree(db, { now = Date.now() } = {}) {
  const merged = [];
  for (let pass = 0; pass < 5; pass++) {
    const groups = mergeCandidates(db);
    if (!groups.length) break;
    let progressed = false;
    for (const g of groups) {
      for (const src of g.sources) {
        const skipped = db.prepare("SELECT 1 FROM project_merge_skips WHERE source_id=? AND canonical_id=?").get(src.id, g.target.id);
        if (skipped) continue;
        merged.push(mergeProject(db, g.target.id, src.id, { reason: "自动合并：同一 worktree 路径", now }));
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return merged;
}

/* ------------------------------- queries -------------------------------- */

function planCounts(db, idx = null) {
  const map = new Map();
  for (const r of db.prepare(`
    SELECT project_id, COUNT(*) total, SUM(CASE WHEN status='done' THEN 1 ELSE 0 END) done
    FROM project_plans GROUP BY project_id
  `).all()) {
    const cid = idx ? idx.canonicalOf(r.project_id) : r.project_id;
    const cur = map.get(cid) || { total: 0, done: 0 };
    cur.total += r.total; cur.done += r.done || 0;
    map.set(cid, cur);
  }
  return map;
}

function assessContext(db, now, projectId = null) {
  const since30 = now - 30 * DAY;
  const whereProject = projectId ? " AND s.project_id=?" : "";
  const args30 = projectId ? [since30, now, projectId] : [since30, now];
  const d30Rows = db.prepare(`
    SELECT s.project_id, COUNT(DISTINCT st.session_id) sessions, COUNT(*) steps,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.kind='assistant' AND st.ts>=? AND st.ts<? AND s.project_id IS NOT NULL${whereProject}
    GROUP BY s.project_id
  `).all(...args30);
  const tool30Rows = db.prepare(`
    SELECT s.project_id, COUNT(*) calls, COALESCE(SUM(CASE WHEN tc.status='error' THEN 1 ELSE 0 END),0) errors
    FROM tool_calls tc JOIN sessions s ON s.id=tc.session_id
    WHERE tc.ts>=? AND tc.ts<? AND s.project_id IS NOT NULL${whereProject}
    GROUP BY s.project_id
  `).all(...args30);
  const d30 = new Map(d30Rows.map((r) => [r.project_id, r]));
  const tool30 = new Map(tool30Rows.map((r) => [r.project_id, r]));
  const plans = planCounts(db);
  return { d30, tool30, plans };
}

function contextForMembers(ctx, memberIds) {
  const d30 = { sessions: 0, steps: 0, errors: 0 };
  const tool30 = { calls: 0, errors: 0 };
  for (const id of memberIds) {
    const a = ctx.d30.get(id);
    if (a) { d30.sessions += a.sessions || 0; d30.steps += a.steps || 0; d30.errors += a.errors || 0; }
    const b = ctx.tool30.get(id);
    if (b) { tool30.calls += b.calls || 0; tool30.errors += b.errors || 0; }
  }
  return { d30, tool30 };
}

export function projectList(db, since, now) {
  const idx = mergeIndex(db);
  const winRows = db.prepare(`
    SELECT s.project_id, COUNT(DISTINCT st.session_id) sessions, COUNT(*) steps,
           COALESCE(SUM(st.cost),0) cost, COALESCE(SUM(st.input),0) input,
           COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors,
           MAX(st.ts) last
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.kind='assistant' AND st.ts>=? AND st.ts<? AND s.project_id IS NOT NULL
    GROUP BY s.project_id
  `).all(since, now);
  const lifeRows = db.prepare(`
    SELECT project_id, COUNT(*) sessions, MIN(created_at) first_at, MAX(COALESCE(updated_at, created_at)) last_at
    FROM sessions WHERE project_id IS NOT NULL GROUP BY project_id
  `).all();
  const win = new Map(winRows.map((r) => [r.project_id, r]));
  const life = new Map(lifeRows.map((r) => [r.project_id, r]));
  const ctx = assessContext(db, now);
  const plans = planCounts(db, idx);
  return idx.rows.filter((p) => idx.isCanonical(p.id)).map((p) => {
    const memberIds = idx.membersOf(p.id);
    const w = { sessions: 0, steps: 0, cost: 0, input: 0, cache_read: 0, errors: 0, last: null };
    const l = { sessions: 0, first_at: null, last_at: null };
    for (const mid of memberIds) {
      const x = win.get(mid);
      if (x) {
        w.sessions += x.sessions || 0; w.steps += x.steps || 0; w.cost += x.cost || 0;
        w.input += x.input || 0; w.cache_read += x.cache_read || 0; w.errors += x.errors || 0;
        if (x.last && (!w.last || x.last > w.last)) w.last = x.last;
      }
      const y = life.get(mid);
      if (y) {
        l.sessions += y.sessions || 0;
        if (y.first_at && (!l.first_at || y.first_at < l.first_at)) l.first_at = y.first_at;
        if (y.last_at && (!l.last_at || y.last_at > l.last_at)) l.last_at = y.last_at;
      }
    }
    w.last = w.last || null;
    const plan = plans.get(p.id) || { total: 0, done: 0 };
    const ac = contextForMembers(ctx, memberIds);
    const assessment = assessProject(p, {
      d30: ac.d30, tools30: ac.tool30, plans: plan,
    });
    return {
      id: p.id, name: p.name, label: projectLabel(p), worktree: p.worktree, vcs: p.vcs,
      source: "opencode.project",
      source_detail: "OpenCode 数据库 project 表；会话通过 project_id 关联，不等同于用户自主创建清单",
      archived_at: p.archived_at, path_exists: p.path_exists, is_git: p.is_git,
      branch: p.branch, head_hash: p.head_hash, dirty_total: p.dirty_total,
      commits_total: p.commits_total, commits_30d: p.commits_30d,
      has_readme: p.has_readme, has_agents: p.has_agents,
      scanStatus: p.repo_error ? "unknown" : p.scanned_at ? "ok" : "unknown",
      unknownFields: p.repo_error ? [
        ...(p.path_exists == null ? ["path_exists"] : []),
        ...(p.is_git == null ? ["is_git"] : []),
        ...(p.branch == null ? ["branch"] : []),
        ...(p.head_hash == null ? ["head_hash"] : []),
        ...(p.dirty_total == null ? ["dirty_total"] : []),
        ...(p.has_readme == null ? ["has_readme"] : []),
        "repository",
      ] : [],
      checklist_done: p.checklist_done, checklist_total: p.checklist_total,
      repo_error: p.repo_error, scanned_at: p.scanned_at,
      lifetime_sessions: l.sessions, first_session: l.first_at, last_session: l.last_at,
      sessions: w.sessions, steps: w.steps, cost: w.cost, errors: w.errors, last: w.last,
      hit: +pct(w.cache_read, w.cache_read + w.input).toFixed(1),
      plans_total: plan.total, plans_done: plan.done,
      completion: assessment.score, completion_level: assessment.level,
      member_count: memberIds.length,
      merged_ids: memberIds.filter((x) => x !== p.id),
    };
  }).sort((a, b) => (b.cost - a.cost) || (b.lifetime_sessions - a.lifetime_sessions)
    || ((b.last_session || 0) - (a.last_session || 0)) || a.label.localeCompare(b.label));
}

export function repositoryHealth(projects = []) {
  const list = projects || [];
  const suggestions = [];
  const missing = list.filter((p) => p.scanned_at && p.path_exists === 0);
  const dirty = list.filter((p) => p.is_git && p.dirty_total > 0);
  const nonGit = list.filter((p) => p.path_exists === 1 && p.is_git === 0);
  const inactive = list.filter((p) => !p.sessions && !p.lifetime_sessions && !p.archived_at);
  const unknown = list.filter((p) => p.scanned_at && (p.repo_error || p.is_git == null || p.has_readme == null));
  const noDocs = list.filter((p) => p.is_git === 1 && p.has_readme === 0);
  if (unknown.length) suggestions.push({ level: "warn", title: "重试未知仓库扫描", detail: `${unknown.length} 个项目的仓库信号未知，不计为干净或健康；检查路径与命令错误后重新扫描。`, count: unknown.length, project_ids: unknown.map((p) => p.id) });
  if (missing.length) suggestions.push({ level: "bad", title: "清理失效项目记录", detail: `${missing.length} 个项目的工作目录已不存在。先确认是否为迁移/改名，再归档或移除对应历史记录。`, count: missing.length, project_ids: missing.map((p) => p.id) });
  if (dirty.length) suggestions.push({ level: "warn", title: "处理未提交工作区", detail: `${dirty.length} 个 Git 项目有未提交变更。按项目逐个确认：提交、暂存、忽略生成物，或明确保留实验改动。`, count: dirty.length, project_ids: dirty.map((p) => p.id) });
  if (nonGit.length) suggestions.push({ level: "warn", title: "区分目录与仓库", detail: `${nonGit.length} 个路径存在但不是 Git 根仓库。它们可能是临时工作目录或父目录，不应直接当作可维护仓库。`, count: nonGit.length, project_ids: nonGit.map((p) => p.id) });
  if (inactive.length) suggestions.push({ level: "info", title: "复核未使用项目", detail: `${inactive.length} 个项目没有历史会话。列表来源是 OpenCode 历史 project 记录，不代表这些都是你主动创建的项目；建议先按路径确认归属。`, count: inactive.length, project_ids: inactive.map((p) => p.id) });
  if (noDocs.length) suggestions.push({ level: "info", title: "补齐仓库入口文档", detail: `${noDocs.length} 个 Git 项目没有 README。为需要长期维护的仓库补充用途、启动方式、验证命令和维护边界。`, count: noDocs.length, project_ids: noDocs.map((p) => p.id) });
  return {
    source: "OpenCode 数据库 project 表 + 会话 project_id + 本地 Git 只读扫描",
    confidence: "路径和 Git 状态可验证；是否由用户自主创建无法从 OpenCode 记录可靠推断",
    totals: { projects: list.length, missing: missing.length, dirty: dirty.length, nonGit: nonGit.length, inactive: inactive.length, noDocs: noDocs.length, unknown: unknown.length },
    suggestions,
  };
}

function dayKey(ts) {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}
function hourKey(ts) {
  const d = new Date(ts);
  return `${dayKey(ts)}T${String(d.getHours()).padStart(2, "0")}:00`;
}
function bucketKeys(since, now, bucket) {
  const out = [];
  if (bucket === "hour") {
    const start = new Date(since);
    start.setMinutes(0, 0, 0);
    for (let t = start.getTime(); t <= now && out.length < 400; t += 3600000) out.push(hourKey(t));
    return out;
  }
  const start = new Date(since);
  start.setHours(0, 0, 0, 0);
  for (let t = start.getTime(); t <= now && out.length < 400; t += DAY) out.push(dayKey(t));
  return out;
}

function percentile(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function projectDetail(db, id, { since, now, bucket = "day", rangeKey = "30d", pageSize = 10, sessionPage = 1, iterationPage = 1 }) {
  const limit = Math.max(1, Math.min(100, Math.trunc(Number(pageSize)) || 10));
  const idx = mergeIndex(db);
  const canonicalId = idx.canonicalOf(id);
  const p = idx.byId.get(canonicalId);
  if (!p) return null;
  const memberIds = idx.membersOf(canonicalId);
  const ph = placeholders(memberIds.length);
  const baseUrls = providerBaseUrls();

  const win = db.prepare(`
    SELECT COUNT(DISTINCT st.session_id) sessions, COUNT(*) steps,
           COALESCE(SUM(st.cost),0) cost, COALESCE(SUM(st.input),0) input,
           COALESCE(SUM(st.cache_read),0) cache_read, COALESCE(SUM(st.output),0) output,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.kind='assistant' AND st.ts>=? AND st.ts<? AND s.project_id IN (${ph})
  `).get(since, now, ...memberIds);
  const comp = db.prepare(`
    SELECT COUNT(*) c, COALESCE(SUM(st.cost),0) cost
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.kind='compaction' AND st.ts>=? AND st.ts<? AND s.project_id IN (${ph})
  `).get(since, now, ...memberIds);
  const life = db.prepare(`
    SELECT COUNT(*) sessions, MIN(created_at) first_at, MAX(COALESCE(updated_at, created_at)) last_at,
           COALESCE(SUM(cost),0) cost
    FROM sessions WHERE project_id IN (${ph})
  `).get(...memberIds);

  const models = db.prepare(`
    SELECT COALESCE(st.provider,'—') provider, COALESCE(st.model,'—') model, COALESCE(st.variant,'') variant,
           CASE WHEN s.parent_id IS NULL THEN 0 ELSE 1 END is_sub,
           COUNT(*) steps, COALESCE(SUM(st.cost),0) cost,
           COALESCE(SUM(st.input),0) input, COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(st.output),0) output,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.kind='assistant' AND st.ts>=? AND st.ts<? AND s.project_id IN (${ph})
    GROUP BY 1,2,3,4 ORDER BY cost DESC
  `).all(since, now, ...memberIds).map((r) => ({
    ...r,
    hit: +pct(r.cache_read, r.cache_read + r.input).toFixed(1),
    fresh_per_step: r.steps ? Math.round(r.input / r.steps) : 0,
    base_url: baseUrls[r.provider] || null,
  }));

  const toolRows = db.prepare(`
    SELECT tc.tool, tc.status, tc.duration_ms
    FROM tool_calls tc JOIN sessions s ON s.id=tc.session_id
    WHERE tc.ts>=? AND tc.ts<? AND s.project_id IN (${ph}) LIMIT 30000
  `).all(since, now, ...memberIds);
  const toolMap = new Map();
  for (const r of toolRows) {
    if (!toolMap.has(r.tool)) toolMap.set(r.tool, { tool: r.tool, calls: 0, errors: 0, durations: [] });
    const t = toolMap.get(r.tool);
    t.calls++;
    if (r.status === "error") t.errors++;
    if (r.duration_ms != null && r.tool !== "question") t.durations.push(r.duration_ms);
  }
  const tools = [...toolMap.values()].map((t) => {
    t.durations.sort((a, b) => a - b);
    return {
      tool: t.tool, calls: t.calls, errors: t.errors,
      errorPct: +pct(t.errors, t.calls).toFixed(1),
      p50: percentile(t.durations, 50), p95: percentile(t.durations, 95),
      max: t.durations.length ? t.durations[t.durations.length - 1] : null,
    };
  }).sort((a, b) => b.calls - a.calls);

  const sessionsTotal = win.sessions || 0;
  const sessionPages = Math.max(1, Math.ceil(sessionsTotal / limit));
  const sessionCurrent = Math.min(Math.max(1, Math.trunc(Number(sessionPage)) || 1), sessionPages);
  const sessions = db.prepare(`
    SELECT st.session_id id, COALESCE(s.title,'') title, COALESCE(s.agent,'—') agent, s.parent_id parent,
           COALESCE((SELECT st2.provider || '/' || st2.model FROM steps st2
                     WHERE st2.session_id = st.session_id AND st2.kind='assistant'
                     ORDER BY st2.ts DESC LIMIT 1), '') model,
           COUNT(*) steps, COALESCE(SUM(st.cost),0) cost,
           COALESCE(SUM(st.input),0) input, COALESCE(SUM(st.cache_read),0) cache_read,
           COALESCE(SUM(CASE WHEN st.finish='error' THEN 1 ELSE 0 END),0) errors,
           MAX(st.ts) last
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.kind='assistant' AND st.ts>=? AND st.ts<? AND s.project_id IN (${ph})
    GROUP BY st.session_id ORDER BY cost DESC LIMIT ? OFFSET ?
  `).all(since, now, ...memberIds, limit, (sessionCurrent - 1) * limit).map((r) => ({
    ...r, hit: +pct(r.cache_read, r.cache_read + r.input).toFixed(1),
  }));

  const iterationsTotal = db.prepare(`
    SELECT COUNT(DISTINCT hash) c FROM project_iterations WHERE project_id IN (${ph})
  `).get(...memberIds).c;
  const iterationPages = Math.max(1, Math.ceil(iterationsTotal / limit));
  const iterationCurrent = Math.min(Math.max(1, Math.trunc(Number(iterationPage)) || 1), iterationPages);
  const iterations = db.prepare(`
    SELECT hash, MAX(ts) ts, MAX(author) author, MAX(subject) subject, MAX(files) files,
           MAX(insertions) insertions, MAX(deletions) deletions, MAX(recorded_at) recorded_at
    FROM project_iterations WHERE project_id IN (${ph})
    GROUP BY hash ORDER BY ts DESC LIMIT ? OFFSET ?
  `).all(...memberIds, limit, (iterationCurrent - 1) * limit);

  const plans = listPlans(db, memberIds);

  // trend series for the selected window
  const expr = bucket === "hour"
    ? "strftime('%Y-%m-%dT%H:00', st.ts/1000, 'unixepoch', 'localtime')"
    : "strftime('%Y-%m-%d', st.ts/1000, 'unixepoch', 'localtime')";
  const trendRows = db.prepare(`
    SELECT ${expr} b, COALESCE(SUM(st.cost),0) cost, COUNT(DISTINCT st.session_id) sessions
    FROM steps st JOIN sessions s ON s.id=st.session_id
    WHERE st.kind='assistant' AND st.ts>=? AND st.ts<? AND s.project_id IN (${ph})
    GROUP BY b ORDER BY b
  `).all(since, now, ...memberIds);
  const trendMap = new Map(trendRows.map((r) => [r.b, r]));
  const labels = bucketKeys(since, now, bucket);
  const trend = {
    labels,
    cost: labels.map((k) => +(trendMap.get(k)?.cost || 0).toFixed(4)),
    sessions: labels.map((k) => trendMap.get(k)?.sessions || 0),
  };

  const ctx = assessContext(db, now);
  const ac = contextForMembers(ctx, memberIds);
  const assessment = assessProject(p, {
    d30: ac.d30, tools30: ac.tool30,
    plans: { total: plans.length, done: plans.filter((x) => x.status === "done").length },
  });

  let openChecklist = [];
  try { openChecklist = JSON.parse(p.checklist_open || "[]"); } catch { openChecklist = []; }

  const memberStats = db.prepare(`
    SELECT project_id, COUNT(*) sessions, COALESCE(SUM(cost),0) cost,
           MIN(created_at) first_at, MAX(COALESCE(updated_at, created_at)) last_at
    FROM sessions WHERE project_id IN (${ph}) GROUP BY project_id
  `).all(...memberIds);
  const msMap = new Map(memberStats.map((r) => [r.project_id, r]));
  const members = memberIds.map((mid) => {
    const row = idx.byId.get(mid);
    const st = msMap.get(mid) || {};
    const link = idx.linkBySource.get(mid);
    return {
      id: mid, label: projectLabel(row), name: row.name || null, worktree: row.worktree, vcs: row.vcs || null,
      path_exists: row.path_exists || 0, is_git: row.is_git || 0, archived_at: row.archived_at || null,
      is_canonical: mid === canonicalId, reason: link?.reason || null, merged_at: link?.created_at || null,
      lifetime_sessions: st.sessions || 0, lifetime_cost: st.cost || 0,
      first_at: st.first_at || null, last_at: st.last_at || null,
    };
  }).sort((a, b) => (b.is_canonical ? 1 : 0) - (a.is_canonical ? 1 : 0) || (a.merged_at || 0) - (b.merged_at || 0));

  return {
    project: {
      ...p, label: projectLabel(p), checklist_open: openChecklist,
    },
    canonical_id: canonicalId,
    members,
    range: rangeKey,
    window: {
      ...win,
      cost: win.cost, hit: +pct(win.cache_read, win.cache_read + win.input).toFixed(1),
      fresh_per_step: win.steps ? Math.round(win.input / win.steps) : 0,
      compactions: comp.c, compaction_cost: comp.cost,
    },
    lifetime: life,
    models, tools, sessions, iterations,
    sessions_total: sessionsTotal, session_page: sessionCurrent, session_pages: sessionPages, session_page_size: limit,
    iterations_total: iterationsTotal, iteration_page: iterationCurrent, iteration_pages: iterationPages, iteration_page_size: limit,
    plans, assessment, trend,
  };
}

/* -------------------------------- plans --------------------------------- */

function normalizePlanInput(body = {}) {
  const out = {};
  if ("title" in body) {
    const title = String(body.title ?? "").trim();
    if (!title) throw new Error("计划标题不能为空");
    out.title = title.slice(0, 200);
  }
  if ("note" in body) out.note = body.note == null || body.note === "" ? null : String(body.note).trim().slice(0, 2000);
  if ("status" in body) {
    if (!PLAN_STATUS.has(body.status)) throw new Error("无效状态（todo/doing/blocked/done）");
    out.status = body.status;
  }
  if ("priority" in body) {
    if (!PLAN_PRIORITY.has(body.priority)) throw new Error("无效优先级（P0/P1/P2）");
    out.priority = body.priority;
  }
  if ("due_date" in body) {
    const v = body.due_date == null || body.due_date === "" ? null : String(body.due_date);
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error("日期格式应为 YYYY-MM-DD");
    out.due_date = v;
  }
  return out;
}

export function listPlans(db, projectId) {
  const ids = Array.isArray(projectId) ? projectId : [projectId];
  if (!ids.length) return [];
  return db.prepare(`
    SELECT id, project_id, title, note, status, priority, due_date, created_at, updated_at, completed_at
    FROM project_plans WHERE project_id IN (${placeholders(ids.length)})
    ORDER BY CASE status WHEN 'doing' THEN 0 WHEN 'todo' THEN 1 WHEN 'blocked' THEN 2 ELSE 3 END,
             priority, due_date IS NULL, due_date, id DESC
  `).all(...ids);
}

export function createPlan(db, projectId, body = {}) {
  const idx = mergeIndex(db);
  const project = idx.byId.get(idx.canonicalOf(projectId));
  if (!project) throw new Error("项目不存在");
  const input = normalizePlanInput({ status: "todo", priority: "P2", ...body });
  if (!input.title) throw new Error("计划标题不能为空");
  const now = Date.now();
  const r = db.prepare(`
    INSERT INTO project_plans (project_id, title, note, status, priority, due_date, created_at, updated_at, completed_at)
    VALUES (?,?,?,?,?,?,?,?,?)
  `).run(project.id, input.title, input.note ?? null, input.status, input.priority, input.due_date ?? null,
    now, now, input.status === "done" ? now : null);
  return db.prepare("SELECT * FROM project_plans WHERE id=?").get(r.lastInsertRowid);
}

export function updatePlan(db, id, body = {}) {
  const existing = db.prepare("SELECT * FROM project_plans WHERE id=?").get(Number(id));
  if (!existing) throw new Error("计划不存在");
  const patch = normalizePlanInput(body);
  const next = {
    title: patch.title ?? existing.title,
    note: "note" in patch ? patch.note : existing.note,
    status: patch.status ?? existing.status,
    priority: patch.priority ?? existing.priority,
    due_date: "due_date" in patch ? patch.due_date : existing.due_date,
  };
  const now = Date.now();
  let completedAt = existing.completed_at;
  if (next.status === "done") { if (existing.status !== "done" || !completedAt) completedAt = now; }
  else completedAt = null;
  db.prepare(`
    UPDATE project_plans SET title=?, note=?, status=?, priority=?, due_date=?, updated_at=?, completed_at=? WHERE id=?
  `).run(next.title, next.note, next.status, next.priority, next.due_date, now, completedAt, existing.id);
  return db.prepare("SELECT * FROM project_plans WHERE id=?").get(existing.id);
}

export function deletePlan(db, id) {
  const r = db.prepare("DELETE FROM project_plans WHERE id=?").run(Number(id));
  return r.changes > 0;
}
