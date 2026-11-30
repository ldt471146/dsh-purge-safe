/**
 * dsh-purge-safe 演练台自举（host 半侧）
 *
 * 资产库、工具、预设、技能都在本插件目录内。本文件负责：
 *   1. 首次把 `presets/redteam` 落到 `$DSH_HOME/.agent-presets/redteam/`
 *   2. 随包技能落到 `$DSH_HOME/redteam/skills`，预设用 `dshHomePath` 指向它
 *   3. 已有用户预设时只修失效路径 / 旧包名，不整份覆盖
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readPresetDefinition } from './preset-composition.js'
import { installTeamMode } from './team-mode.js'
import { clearOwnedSelectedDefault } from '../preset-default.js'

/** Cordis 插件名。 */
export const name = 'dsh-purge-safe-redteam'

/** 与梁神一致：不硬依赖 agentPresets，就绪后软取并声明。 */
export const inject = []

/** 模式下拉里的预设 id（目录名 / registry id）。 */
const REDTEAM_PRESET_ID = 'redteam'
/** 第二个预设：同一套智能体，只是把目标筛查关掉（按会话分开用）。 */
const UNRESTRICTED_PRESET_ID = 'unrestricted'
const UNRESTRICTED_PRESET_YML = [
  'name: 无限制模式',
  'description: 与红队模式同一套智能体（人设、工具、五个执行角色、资产库、技能库都在）。区别是放开范围：只保留硬禁区 —— 政府 / 军事 / 公共机构、银行金融、大陆与港澳地域在任何模式下都拦；除此之外不再要求白名单、不再拦公网目标、技能不再按环境标不可用。按会话挂预设，与红队模式分开使用。',
  'order: 11',
  '',
].join('\n')

/** 插件根目录（lib/redteam → 上两级）。 */
export function packagePaths() {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  return {
    root,
    presets: join(root, 'presets'),
    presetDir: join(root, 'presets', 'redteam'),
    skills: join(root, 'skills', 'redteam'),
    skillBundles: join(root, 'skills', 'bundle'),
    knowledge: join(root, 'knowledge', 'artex'),
    setupScript: join(root, 'scripts', 'redteam-setup.sh'),
  }
}

/** `$DSH_HOME` 可能是插件 env，也可能是 `homedir()/.dsh`。两边都在就都修。 */
function dshHomeCandidates() {
  const out = []
  const push = (p) => {
    if (!p) return
    const n = String(p).replace(/[\\/]+$/, '')
    if (!n || !existsSync(n)) return
    const key = n.replace(/\\/g, '/').toLowerCase()
    if (out.some((x) => x.replace(/\\/g, '/').toLowerCase() === key)) return
    out.push(n)
  }
  push(process.env.DSH_HOME)
  push(join(homedir(), '.dsh'))
  return out
}

/** 环境数据目录（与 store/tools 用的同一份约定）。 */
export function redteamDataDir() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'redteam')
}

/**
 * 把随包分发的环境安装脚本落到 `$DSH_HOME/redteam/setup.sh`。
 *
 * 市场包用户装完只有 node_modules，仓库不在盘上；预检若只说"从仓库取脚本"，
 * 用户拿不到脚本、首次引导就断了。所以脚本随包走，启动时落一份可执行的副本。
 * 语义：目标不存在 → 装；已存在但内容不同 → 覆盖（脚本无用户可改状态）；
 *       内容相同 → 不动（避免每次启动都写盘）。
 *
 * @returns `{ action: 'installed'|'updated'|'kept'|'missing', path }`
 */
export function installSetupScript() {
  const paths = packagePaths()
  const primary = join(redteamDataDir(), 'setup.sh')
  if (!existsSync(paths.setupScript)) return { action: 'missing', path: primary }
  let wanted
  try {
    wanted = readFileSync(paths.setupScript, 'utf8')
  } catch {
    return { action: 'missing', path: primary }
  }
  const writeOne = (target) => {
    mkdirSync(dirname(target), { recursive: true })
    if (existsSync(target)) {
      let current
      try { current = readFileSync(target, 'utf8') } catch { current = '' }
      if (current === wanted) {
        try { chmodSync(target, 0o755) } catch { /* 忽略 */ }
        return 'kept'
      }
      writeFileSync(target, wanted, { encoding: 'utf8', mode: 0o755 })
      return 'updated'
    }
    writeFileSync(target, wanted, { encoding: 'utf8', mode: 0o755 })
    return 'installed'
  }
  try {
    const homes = dshHomeCandidates()
    const targets = homes.length
      ? homes.map((home) => join(home, 'redteam', 'setup.sh'))
      : [primary]
    let action = 'kept'
    for (const target of targets) {
      const one = writeOne(target)
      if (one === 'installed' && action === 'kept') action = 'installed'
      if (one === 'updated') action = 'updated'
    }
    return { action, path: primary }
  } catch (error) {
    return { action: 'missing', path: primary, error: error && error.message ? error.message : String(error) }
  }
}

/** 用户 preset 根（与 dsh-agent-presets 的 USER_PRESET_DIR 保持一致）。 */
export function userPresetRoot() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, '.agent-presets')
}

/**
 * 预设模板里技能目录的占位符（build.mjs 写进打包预设，落地时才替换）。
 * 扩展名等都不允许写成别的形式，否则替换会漏。
 */
const SKILLS_PLACEHOLDER = '{{REDTEAM_SKILLS_DIR}}'

/** customSkillDirs 里"像本包 skills/ 目录"的那一行（老的绝对路径 / 占位符都算）。 */
function isSkillsDirLine(line) {
  const text = line.trim().replace(/^-\s*/, '')
  if (text === SKILLS_PLACEHOLDER) return true
  return /[/\\](dsh-redteam-mode|redteam-bundle)[/\\]skills\/?$/.test(text)
    || /[/\\]vendor[/\\]redteam[/\\]skills\/?$/.test(text)
    || /[/\\]skills[/\\]redteam\/?$/.test(text)
}

/** 预设里随包技能那一行。加载时按当前 DSH_HOME 解析，不写本机绝对路径。 */
const BUNDLED_SKILLS_EXPR = "!!js dshHomePath('redteam/skills')"

/**
 * 把占位符或写死的本机路径改成 `dshHomePath('redteam/skills')`。
 *
 * 占位符留在 YAML 里会被解析成对象，整个预设挂不上。写死
 * `profiles/desktop/node_modules/...` 又只在这一台桌面安装上成立，
 * Web、另一台机器、换过安装位置都会指空。技能文件由 installBundledSkills
 * 放到 `$DSH_HOME/redteam/skills`。
 */
function renderSkillsDir(text) {
  if (text.includes(SKILLS_PLACEHOLDER)) {
    return { text: text.split(SKILLS_PLACEHOLDER).join(BUNDLED_SKILLS_EXPR), changed: true, reason: 'placeholder' }
  }
  let changed = false
  const out = text.split('\n').map((line) => {
    if (!isSkillsDirLine(line)) return line
    const indent = /^(\s*)/.exec(line)[1]
    const wanted = indent + '- ' + BUNDLED_SKILLS_EXPR
    if (line === wanted) return line
    changed = true
    return wanted
  }).join('\n')
  return { text: out, changed, reason: changed ? 'stale-path' : 'none' }
}

/**
 * 技能同步目标目录（第一个是主目标，其余是"顺手补一份"）。
 *
 * `$DSH_HOME` 有两个可能来源：插件进程的 `process.env.DSH_HOME || homedir()/.dsh`，
 * 与宿主 `dshHomePath()` 解析出的 home。换盘 / 换 profile / `HOME` 为空的机器上两者
 * 会分叉 —— 技能只落到一边，预设指向另一边时就是"装了却列不出来 / 显示不可用"。
 * 所以：主目标必写，另外那个候选 home 只要在本机真实存在就补一份（不凭空造 home）。
 */
function skillSyncTargets() {
  const primary = join(redteamDataDir(), 'skills')
  const dirs = [primary]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'redteam', 'skills')
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

function existingRedteamPresetFiles() {
  return dshHomeCandidates()
    .map((home) => join(home, '.agent-presets', 'redteam', 'agent.cordis.yml'))
    .filter((fp) => existsSync(fp))
}

/**
 * 把包内 `skills/redteam/*.md` 同步到 `$DSH_HOME/redteam/skills`（分叉时两个 home 都放一份）。
 * 同名文件按包内内容覆盖。用户自己的副本在 `$DSH_HOME/skills`，不在这里改。
 */
/** 递归同步目录：逐文件按内容比对，缺的/变了的写过去。返回本轮写入的文件数。 */
function syncDirContents(src, dest) {
  let written = 0
  const stack = [{ from: src, to: dest }]
  while (stack.length) {
    const { from, to } = stack.pop()
    mkdirSync(to, { recursive: true })
    let entries = []
    try { entries = readdirSync(from, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      const s = join(from, entry.name)
      const d = join(to, entry.name)
      if (entry.isDirectory()) { stack.push({ from: s, to: d }); continue }
      if (!entry.isFile()) continue
      let same = false
      try { same = readFileSync(d).equals(readFileSync(s)) } catch { same = false }
      if (same) continue
      writeFileSync(d, readFileSync(s))
      written += 1
    }
  }
  return written
}

/**
 * 把包内 `skills/redteam/*.md`（flat 技能）与 `skills/bundle/<id>/`（目录式技能包：
 * SKILL.md + references/scripts/examples）同步到 `$DSH_HOME/redteam/skills`。
 * 同名按包内内容覆盖；用户自己的副本在 `$DSH_HOME/skills`，不在这里改。
 */
export function installBundledSkills() {
  const paths = packagePaths()
  const targets = skillSyncTargets()
  if (!existsSync(paths.skills)) return { action: 'missing', path: targets[0], copied: 0 }
  const files = readdirSync(paths.skills).filter((f) => f.endsWith('.md'))
  let copied = 0
  for (const target of targets) {
    mkdirSync(target, { recursive: true })
    for (const file of files) {
      const wanted = readFileSync(join(paths.skills, file))
      const dest = join(target, file)
      let same = false
      try { same = readFileSync(dest).equals(wanted) } catch { same = false }
      if (same) continue
      writeFileSync(dest, wanted)
      if (target === targets[0]) copied += 1
    }
  }
  /* 目录式技能包（252 个，SKILL.md + 附件）：host 的技能加载器支持 <id>/SKILL.md */
  let bundles = 0
  let bundlePacks = 0
  if (paths.skillBundles && existsSync(paths.skillBundles)) {
    const packs = readdirSync(paths.skillBundles, { withFileTypes: true }).filter((d) => d.isDirectory())
    bundlePacks = packs.length
    for (const target of targets) {
      for (const pack of packs) {
        const wrote = syncDirContents(join(paths.skillBundles, pack.name), join(target, pack.name))
        if (target === targets[0]) bundles += wrote
      }
    }
  }
  const total = copied + bundles
  return {
    action: total > 0 ? 'updated' : 'kept',
    path: targets[0],
    copied,
    bundles,
    bundlePacks,
    targets,
  }
}

/**
 * ARTEX 知识库随包分发：`knowledge/artex/`（knowledge.db + markdown + pocs）
 * 同步到 `$DSH_HOME/redteam/knowledge/artex/`，kb.js 优先读这里。
 * 只在 db 大小不一致时整体比对一次，避免每次启动全量读 20MB。
 */
/**
 * 把 ARTEX 的 700 条 POC 并进插件自己的知识库 `$DSH_HOME/redteam/knowledge.db`，
 * 让面板「知识库」页和 redteam_poc_search 直接能搜到（source='kb'）。
 * 只增不改：INSERT OR IGNORE（poc.code 唯一），用户自己录的条目原样保留。
 */
function mergeArtexKnowledgeDb(srcDbFile, destDbFile, absPrefix) {
  if (!existsSync(srcDbFile)) return { merged: false, reason: 'src-missing' }
  if (!existsSync(destDbFile)) {
    copyFileSync(srcDbFile, destDbFile)
    return { merged: true, created: true }
  }
  let db
  try {
    db = new DatabaseSync(destDbFile)
    const cols = db.prepare('pragma table_info(poc)').all().map((c) => c.name)
    if (!cols.includes('code')) return { merged: false, reason: 'poc-table-missing' }
    db.prepare('ATTACH DATABASE ? AS artx').run(srcDbFile)
    const res = db.prepare(`
      INSERT OR IGNORE INTO poc (
        code, title, kind, category, cve, component, versions, severity, language,
        source, source_url, description, usage, content, path, verified, verified_note,
        hit_count, used_on, engagement_id, engagement_name, asset_target, found_by_agent,
        tags, created_by, created_at, updated_at
      )
      SELECT code, title, kind, category, cve, component, versions, severity, language,
        'kb', source_url, description, usage, content,
        CASE WHEN path IS NULL THEN NULL ELSE ? || path END,
        verified, verified_note, hit_count, used_on, engagement_id, engagement_name,
        asset_target, found_by_agent, tags, created_by, created_at, updated_at
      FROM artx.poc
    `).run(absPrefix)
    /* 0.4.5 起同一 code 的正文也会更新（0.4.4 只有 INSERT OR IGNORE，老条目永远停在旧正文）。
       只覆盖 source='kb' 的随包条目，用户自己录的（source 为空/self/manual）绝不动。 */
    let updated = 0
    try {
      const upd = db.prepare(`
        UPDATE poc SET
          title = a.title, kind = a.kind, category = a.category, cve = a.cve,
          component = a.component, versions = a.versions, severity = a.severity,
          language = a.language, description = a.description, usage = a.usage,
          content = a.content, tags = a.tags, verified = a.verified,
          verified_note = a.verified_note, source_url = a.source_url,
          updated_at = a.updated_at
        FROM artx.poc AS a
        WHERE a.code = poc.code
          AND poc.source = 'kb'
          AND length(COALESCE(a.content, '')) > 0
          AND COALESCE(poc.content, '') <> COALESCE(a.content, '')
      `).run()
      updated = Number(upd.changes || 0)
    } catch { /* UPDATE ... FROM 不可用时跳过，正文靠下面的空正文回填 */ }
    /* 正文回填：ARTEX 有些条目只带 markdown 笔记、content 为空。
       合并后按「源 id 补零四位」找笔记写回 content，面板点开才有可读正文。 */
    let backfilled = 0
    try {
      const notes = new Map()
      const mdDir = join(dirname(srcDbFile), 'markdown')
      if (existsSync(mdDir)) {
        for (const f of readdirSync(mdDir)) {
          const m = /^(\d{4})_/.exec(f)
          if (m) notes.set(m[1], join(mdDir, f))
        }
      }
      if (notes.size > 0) {
        const update = db.prepare("UPDATE poc SET content = ? WHERE code = ? AND COALESCE(content, '') = ''")
        const rows = db.prepare("select id, code from artx.poc where COALESCE(content, '') = ''").all()
        for (const row of rows) {
          const file = notes.get(String(row.id).padStart(4, '0'))
          if (!file) continue
          let text = ''
          try { text = readFileSync(file, 'utf8') } catch { text = '' }
          if (text === '') continue
          const r = update.run(text, row.code)
          if (Number(r.changes || 0) > 0) backfilled += 1
        }
      }
    } catch { /* 回填失败不影响主流程 */ }
    /* FTS 整库重建：0.4.4 的合并只往 poc 插行、没写 poc_fts，
       老用户库里检索索引只有零星几条（实测 724 行 / 索引 24 行）。 */
    let fts = 0
    try {
      const cols = db.prepare("pragma table_info('poc_fts')").all().map((c) => c.name)
      if (cols.includes('poc_id')) {
        db.prepare('DELETE FROM poc_fts').run()
        const ins = db.prepare(`
          INSERT INTO poc_fts (rowid, poc_id, title, cve, component, versions, tags, description, content)
          SELECT id, id, title, cve, component, versions, tags, description, content FROM poc
        `).run()
        fts = Number(ins.changes || 0)
      }
    } catch { /* FTS 不重建不影响条目本身 */ }
    db.prepare('DETACH DATABASE artx').run()
    db.close()
    return { merged: true, added: Number(res.changes || 0), updated, backfilled, fts }
  } catch (error) {
    try { db?.close() } catch { /* ignore */ }
    return { merged: false, reason: error && error.message ? error.message : String(error) }
  }
}

export function installKnowledgeBase() {
  const paths = packagePaths()
  const src = paths.knowledge
  if (!src || !existsSync(src)) return { action: 'missing', copied: 0, path: '' }
  const targets = [join(redteamDataDir(), 'knowledge', 'artex')]
  for (const home of dshHomeCandidates()) {
    const dir = join(home, 'redteam', 'knowledge', 'artex')
    if (!targets.includes(dir)) targets.push(dir)
  }
  let copied = 0
  for (const target of targets) {
    let same = false
    try {
      same = statSync(join(target, 'knowledge.db')).size === statSync(join(src, 'knowledge.db')).size
    } catch { same = false }
    if (same) continue
    copied += syncDirContents(src, target)
  }
  /* 并进主知识库（面板「知识库」页 / redteam_poc_* 工具直接可见） */
  let merge = { merged: false }
  try {
    const marker = join(redteamDataDir(), 'knowledge', 'artex', '.merged-0.4.5')
    if (!existsSync(marker)) {
      const home = redteamDataDir()
      const dest = join(home, 'knowledge.db')
      const prefix = targets[0].endsWith('/') ? targets[0] : targets[0] + '/'
      merge = mergeArtexKnowledgeDb(join(src, 'knowledge.db'), dest, prefix)
      if (merge.merged) {
        try { writeFileSync(marker, new Date().toISOString(), 'utf8') } catch { /* ignore */ }
      }
    }
  } catch (error) {
    merge = { merged: false, reason: error && error.message ? error.message : String(error) }
  }
  return { action: copied > 0 ? 'updated' : 'kept', copied, path: targets[0], merge }
}

/** 从独立红队包迁进 dsh-purge-safe 后，预设里的工具行包名要跟着改。 */
function renderToolsPackage(text) {
  const src = String(text || '')
  // 旧包名要全部归一成当前包名。只认 dsh-redteam-mode 时，早期用户副本里的
  // `dsh-purge/redteam/tools` / `dsh-purgee/redteam/tools` 永远解析不到 →
  // redteam-tools 恒 never started → 整份预设 registered-broken →
  // 模式下拉里根本看不到「红队模式」。
  let next = src
  for (const pattern of [
    /dsh-redteam-mode\/tools/g,
    /dsh-purgee\/redteam\/tools/g,
    /dsh-purge\/redteam\/tools/g,
    /dsh-purge\/tools/g,
  ]) {
    next = next.replace(pattern, 'dsh-purge-safe/redteam/tools')
  }
  if (next === src) return { text: src, changed: false }
  return { text: next, changed: true }
}

/**
 * 0.2.2+ 把 `list_agents` 合进 dsh-tool-subagent-control 主入口，
 * `@deepseek-ai/dsh-tool-subagent-control/list-agents` 子路径已不再导出。
 * 老预设留着这一行会让 registry 恒报 never started（list_agents 工具由主包
 * 照常注册，功能不丢），于是整份预设 registered-broken。宿主仍有该子路径时保持原样。
 */
function disableUnavailableListAgents(text) {
  const id = 'tool-subagent-list-agents'
  if (!text.includes(id)) return { text, changed: false }
  let available = false
  try {
    available = hostHasPackage('@deepseek-ai/dsh-tool-subagent-control/list-agents')
  } catch {
    available = false
  }
  if (available) return { text, changed: false }
  return setRowDisabled(text, id, true)
}

/**
 * 0.2.1 `dsh-tool-subagent` 看见 config.toolFilter 就抛错，整份预设 registered-broken。
 * 只剥这个键及其嵌套 allow/deny，其余预设正文不动。
 */
function stripDeprecatedToolFilter(text) {
  const src = String(text || "")
  const nl = src.includes("\r\n") ? "\r\n" : "\n"
  const lines = src.split(/\r?\n/)
  const out = []
  let skipping = -1
  let changed = false
  for (const line of lines) {
    if (skipping >= 0) {
      if (!line.trim()) continue
      const indent = line.match(/^([ \t]*)/)[1].length
      if (indent > skipping) continue
      skipping = -1
    }
    const key = line.match(/^([ \t]*)toolFilter:[ \t]*(?:#.*)?$/)
    if (key) {
      changed = true
      skipping = key[1].length
      continue
    }
    if (/^[ \t]*toolFilter:[ \t]+[^#\s]/.test(line)) {
      changed = true
      continue
    }
    out.push(line)
  }
  if (!changed) return { text: src, changed: false }
  return { text: out.join(nl), changed: true }
}

/** 0.2 子会话一旦另选 Claude，官方身份在原生槽、注入算越狱。只锁 spawn 叶子，不动 fork。 */
function disableSubagentModelSelection(text) {
  const src = String(text || "")
  const idLine = "- id: tool-subagent"
  let next = src
  let changed = false
  let from = 0
  while (from < next.length) {
    const at = next.indexOf(idLine, from)
    if (at < 0) break
    const endId = at + idLine.length
    const ch = next[endId] || "\n"
    if (ch !== "\n" && ch !== "\r" && ch !== " " && ch !== "\t") {
      from = endId
      continue
    }
    const rest = next.slice(endId)
    const endRel = rest.search(/\n[ \t]*- id: /)
    const block = endRel < 0 ? rest : rest.slice(0, endRel)
    if (!/toolName:\s*(?:subagent\b|['"]subagent['"])/.test(block)) {
      from = endId + block.length
      continue
    }
    let patched = block
    if (/modelSelectionSettings:\s*(?:true\b|['"]true['"])/.test(patched)) {
      patched = patched.replace(/modelSelectionSettings:\s*(?:true\b|['"]true['"])/, "modelSelectionSettings: false")
    } else if (!/modelSelectionSettings\s*:/.test(patched)) {
      patched = patched.replace(
        /^([ \t]+)toolName:\s*(?:subagent\b|['"]subagent['"])[^\n]*/m,
        (line, indent) => `${line}\n${indent}modelSelectionSettings: false`,
      )
    }
    if (patched !== block) {
      next = next.slice(0, endId) + patched + next.slice(endId + block.length)
      changed = true
      from = endId + patched.length
      continue
    }
    from = endId + block.length
  }
  return { text: next, changed }
}

/**
 * 红队指挥提示词里"团队任务板 / 等待"这两段。它们跟 Team 开关和 tool-schedule
 * 成对出现：没有共享任务板就别让模型去找 `team_task_*`（工具缺席会踩空），
 * 没有 `wait_agent` 就别叫它阻塞。
 *
 * 按标记补，不整段覆盖：用户在中间插了自己的话也保留。
 */
const TEAM_BOARD_MARK = "## 共享任务板（Agent Teams"
const WAIT_MARK = "## 等待与轮询（不要空转）"
/* 现版本的指纹句。这个字段是 rc.1 才有的 `noProgress`，老文案里一个字都没有，
   所以拿它当"已是新版"的判据最稳。换文案时记得一起换。 */
const WAIT_FRESH_MARK = "noProgress"
const WAIT_SECTION_BLOCK = [
  "      ## 等待与轮询（不要空转）",
  "      只有在**还有子智能体在跑**的时候才等：派完活、手上没有可并行推进的事情，调 `wait_agent`（`timeout_ms` 300000）阻塞等。**没有子智能体在跑就不要等**，直接把结论交给用户。",
  "      判断有没有新输入看 `timedOut`：只有 `timedOut: false` **并且没有 `noProgress` 字段**才是真有新输入。老版本宿主会在没有活跃同伴时立刻返回 `timedOut: false` + `noProgress` —— 那不是消息，是告诉你没人可等，看见它就直接收工，别当成被唤醒。",
  "      它等的只有**进入当前回合**的输入：子智能体消息、子智能体完成通报、以及用户用 steer（打断当前回合）发来的话。**用户普通回车发来的消息是排队到下一回合的，不会打断这个等待** —— 用户按回车之后你还在这里干等，他就只能干看着。",
  "      不要用 `sleep`、不要反复 `list_agents` 轮询、不要自己编一段文字发给用户当作\"进度\"。",
  "      **最多等 2 次**（合计不超过约 10 分钟）：第二次仍然没等到就收工写清\"当前卡在哪、等什么资源、下一步打算\"，把控制权交回用户。",
].join("\n")
const TEAM_BOARD_BLOCK = [
  "",
  "      ## 共享任务板（Agent Teams，红队默认开启）",
  "      本会话的团队协作已经开启，你可以用 `team_task_create` / `team_task_list` / `team_task_get` / `team_task_update` 维护一张共享任务板。",
  "      **建卡不等于派活**：任务板只是协调台账，`team_task_create` 建出来的卡没人会自动开工；真要干活必须另调 `subagent` 派下去。**顺序固定：先建卡 → 再 `subagent` 派活 → 打开时用 `team_task_update` 标 in_progress → 子智能体回报核对后标 completed。**",
  "      用途限定为\"让自己不丢活\"，不要把它当代替派活的手段：",
  "      - 开工前把用户给的目标拆成 3–8 张卡（subject 写\"做什么\"，description 写范围 + 验收标准 + 允许的资产层级）。",
  "      - `write_scopes` 只是给协作者的提示，**不是锁**；红队同一时刻至多 3 个执行体，真冲突由你用 `redteam_agent_slot` 的顺序挡。",
  "      - **任务 id 由宿主生成，形如 `task-1`、`task-2`**（不是纯数字 `1`）。`blocked_by` / `team_task_update` 的 `task_id` 都必须原样用建卡返回的 id；传 `\"1\"` 会被宿主拒绝并报 `blocker task \"1\" not found`。",
  "      - 卡的状态必须与真实进度一致：子智能体没回报就别标 completed，被阻塞就写 `blocked_by`。",
  "      - 一次只推进一两张卡，不要一次建 30 张然后挨个点完成。",
  "",
  WAIT_SECTION_BLOCK,
].join("\n")
/* 插在角色索引之前：用户预设可能是老版本正文，所以留多个锚点按顺序试。 */
const TEAM_BOARD_ANCHORS = [
  "## 六个角色",
  "## 按用户输入决定怎么开工",
  "## 并发硬约束",
  "## 指挥职责",
]

function insertTeamBoardGuidance(text) {
  const src = String(text || "")
  if (src.includes(TEAM_BOARD_MARK)) return { text: src, changed: false }
  for (const anchor of TEAM_BOARD_ANCHORS) {
    const at = src.indexOf(anchor)
    if (at < 0) continue
    /* 锚点所在行的缩进就是段落缩进，块内统一用它。 */
    const lineStart = src.lastIndexOf("\n", at - 1) + 1
    const indent = src.slice(lineStart, at)
    const block = indent ? TEAM_BOARD_BLOCK.split("\n      ").join("\n" + indent) : TEAM_BOARD_BLOCK
    /* 锚点前面本来可能已经有一个空行；再拼 "\n\n" 就成了三连空行。
       所以先把前面的空行剥光，再统一补两行。 */
    const head = src.slice(0, lineStart).replace(/(?:\r?\n[ \t]*)+$/, "")
    const body = block.replace(/^\n+/, "").trimEnd()
    return { text: head + "\n\n" + body + "\n\n" + src.slice(lineStart), changed: true }
  }
  return { text: src, changed: false }
}

/**
 * 修之前写错的"等待"段。
 *
 * 早期版本在提示词里说 `wait_agent` 会等"用户发话"——错的。宿主 0.2.2-rc.3 的
 * waitForInput 只看 `agent.inbox.nextStep`；用户普通回车走 prompt(mode:"queue")
 * → followup → `next-turn`，根本不进 nextStep。只有子智能体消息、完成通报、
 * 和用户主动 steer 才会唤醒它。模型照着错的写就会以为用户会把自己叫醒，
 * 于是无限等下去。所以按段落指纹重写，只换这一段，别的不动。
 */
function fixStaleWaitGuidance(text) {
  const src = String(text || "")
  if (!src.includes(WAIT_MARK)) return { text: src, changed: false }
  if (src.includes(WAIT_FRESH_MARK)) return { text: src, changed: false }
  const at = src.indexOf(WAIT_MARK)
  const lineStart = src.lastIndexOf("\n", at - 1) + 1
  const indent = src.slice(lineStart, at)
  /* 段落边界：下一行空行，或者下一个同级标题。 */
  const lines = src.slice(lineStart).split("\n")
  let end = lines.length
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.trim()) { end = i; break }
    if (line.trimStart().startsWith("## ")) { end = i; break }
  }
  const block = indent ? WAIT_SECTION_BLOCK.split("\n      ").join("\n" + indent) : WAIT_SECTION_BLOCK
  const tail = src.slice(lineStart + lines.slice(0, end).join("\n").length)
  return { text: src.slice(0, lineStart) + block + tail, changed: true }
}

/**
 * 自愈：指挥职责标题 + 在 Agent Teams profile 下强制重新启用 classic subagent。
 * 顺手剥掉 0.2.1 已废弃的 toolFilter。不整份覆盖用户预设。
 */
function repairDelegation(text) {
  let next = String(text || "")
  let delegationChanged = false
  if (next.includes("## 你是谁、你不做什么")) {
    next = next.split("## 你是谁、你不做什么").join("## 指挥职责（硬约束）")
    delegationChanged = true
  }
  const mark = "**必须用原生 `subagent` 工具派活**"
  if (next.includes("## 指挥职责") && !next.includes(mark)) {
    const needle = "`redteam_session_info`。"
    const at = next.indexOf(needle)
    if (at >= 0) {
      next =
        next.slice(0, at + needle.length) +
        "\n      " + mark +
        "；不要改用 Agent Teams 的 `spawn_teammate`（红队角色稿 / 并发闸门 / 叶子约束都挂在 `subagent` 路径上）。" +
        next.slice(at + needle.length)
      delegationChanged = true
    }
  }
  /*
   * 这四行必须启着（红队派活挂在 tool-subagent 路径上）。
   * `tool-subagent-list-agents` 例外：它的去留由 disableUnavailableListAgents 按
   * 宿主是否导出该子路径决定。放在这里强制启、再被下一段强制关，会让
   * delegationChanged 每次启动都为 true —— 文件内容虽然一样，但每轮都要重写一次盘
   * 并打一条 "repaired" 日志，看起来像一直在修东西。
   */
  for (const id of [
    "tool-subagent-control",
    "tool-subagent",
    "tool-subagent-fork",
  ]) {
    const idLine = `- id: ${id}`
    let from = 0
    while (from < next.length) {
      const at = next.indexOf(idLine, from)
      if (at < 0) break
      const endId = at + idLine.length
      const ch = next[endId] || "\n"
      // 避免 tool-subagent 误匹配 tool-subagent-control / fork / codex
      if (ch !== "\n" && ch !== "\r" && ch !== " " && ch !== "\t") {
        from = endId
        continue
      }
      const after = endId
      const rest = next.slice(after)
      const endRel = rest.search(/\n[ \t]*- id: /)
      const block = endRel < 0 ? rest : rest.slice(0, endRel)
      if (/disabled:\s*false/.test(block)) break
      if (/disabled:\s*true/.test(block)) {
        const patched = block.replace(/disabled:\s*true/, "disabled: false")
        next = next.slice(0, after) + patched + next.slice(after + block.length)
        delegationChanged = true
        break
      }
      const indentMatch = /\n([ \t]+)name:/.exec(block)
      const indent = indentMatch ? indentMatch[1] : "      "
      next = next.slice(0, after) + `\n${indent}disabled: false` + next.slice(after)
      delegationChanged = true
      break
    }
  }
  const stripped = stripDeprecatedToolFilter(next)
  if (stripped.changed) next = stripped.text
  const locked = disableSubagentModelSelection(next)
  if (locked.changed) next = locked.text
  const composition = repairComposition(next)
  if (composition.changed) next = composition.text
  const listAgents = disableUnavailableListAgents(next)
  if (listAgents.changed) next = listAgents.text
  const teamBoard = insertTeamBoardGuidance(next)
  if (teamBoard.changed) next = teamBoard.text
  /* 已部署的预设里已有任务板那段，insertTeamBoardGuidance 会直接跳过；
     里面的等待段还可能是错的旧文案，单独再修一次。 */
  const staleWait = fixStaleWaitGuidance(next)
  if (staleWait.changed) next = staleWait.text
  return {
    text: next,
    changed: delegationChanged || stripped.changed || locked.changed || composition.changed
      || listAgents.changed || teamBoard.changed || staleWait.changed,
    delegationChanged,
    strippedToolFilter: stripped.changed,
    lockedModelSelection: locked.changed,
    compositionChanged: composition.workflowChanged,
    scheduleInserted: composition.scheduleInserted,
    teamBoardInserted: teamBoard.changed,
    waitGuidanceFixed: staleWait.changed,
    listAgentsDisabled: listAgents.changed,
  }
}

function addRequireCandidate(list, pkg) {
  if (!pkg) return
  const norm = String(pkg).replace(/\\/g, '/')
  if (!list.includes(norm)) list.push(norm)
}

function hostRequireCandidates() {
  const list = []
  try {
    considerBinRequire(list, process.argv[1])
  } catch { /* ignore */ }
  for (const home of dshHomeCandidates()) {
    addRequireCandidate(list, join(home, 'package.json'))
    for (const profile of ['web', 'desktop', 'default', 'headless']) {
      addRequireCandidate(list, join(home, 'profiles', profile, 'package.json'))
      addRequireCandidate(list, join(home, 'profiles', profile, 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
    }
  }
  addRequireCandidate(list, join('D:', 'DeepSeek Harness', 'npm-global', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  addRequireCandidate(list, join('D:', 'DeepseekHarnessDesktop', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  return list
}

function considerBinRequire(list, bin) {
  if (!bin) return
  let text = String(bin).replace(/\\/g, '/')
  try { text = realpathSync(bin).replace(/\\/g, '/') } catch { /* 解析不了就用原路径 */ }
  const needle = '/node_modules/@deepseek-ai/dsh/'
  const at = text.lastIndexOf(needle)
  if (at >= 0) addRequireCandidate(list, `${text.slice(0, at + needle.length - 1)}/package.json`)
  const nm = text.lastIndexOf('/node_modules/')
  if (nm >= 0) addRequireCandidate(list, join(text.slice(0, nm), 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  const dir = dirname(text)
  addRequireCandidate(list, join(dir, '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
  addRequireCandidate(list, join(dir, '..', 'node_modules', '@deepseek-ai', 'dsh', 'package.json'))
}

function hostHasPackage(id) {
  for (const pkg of hostRequireCandidates()) {
    try {
      if (!pkg || !existsSync(pkg)) continue
      createRequire(pkg).resolve(id)
      return true
    } catch { /* try next */ }
  }
  try {
    createRequire(import.meta.url).resolve(id)
    return true
  } catch {
    return false
  }
}

let workflowCapCtx = null

/**
 * 红队组合里的 workflow 行一旦缺包 / 缺 ptcRuntime，Cordis 会一直 pending。
 * 宿主 registry.list() 会等每一个预设的 mount，于是标准/PTC/极简也会从下拉里消失。
 */
function detectWorkflowCaps() {
  const ptc = hostHasPackage('@deepseek-ai/dsh-workflow-ptc')
  const runtimePkg = hostHasPackage('@deepseek-ai/dsh-ptc-runtime-node')
    || hostHasPackage('@deepseek-ai/dsh-ptc-runtime')
  const worker = hostHasPackage('@deepseek-ai/dsh-workflow-worker-thread')
  const tool = hostHasPackage('@deepseek-ai/dsh-tool-workflow')
  let runtimeLive = null
  const ctx = workflowCapCtx
  if (ctx && typeof ctx.get === 'function') {
    try { runtimeLive = ctx.get('ptcRuntime') != null } catch { runtimeLive = false }
  }
  const ptcOk = ptc && (runtimeLive === true || (runtimeLive === null && runtimePkg))
  const engine = ptcOk ? 'ptc' : worker ? 'worker' : 'none'
  return {
    ptc: engine === 'ptc',
    worker: engine === 'worker',
    tool: engine !== 'none' && tool,
  }
}

function rowBlockBounds(text, id, from = 0) {
  const idLine = `- id: ${id}`
  const at = text.indexOf(idLine, from)
  if (at < 0) return null
  const endId = at + idLine.length
  const ch = text[endId] || '\n'
  if (ch !== '\n' && ch !== '\r' && ch !== ' ' && ch !== '\t') {
    return rowBlockBounds(text, id, endId)
  }
  const rest = text.slice(endId)
  const endRel = rest.search(/\n[ \t]*- id: /)
  const block = endRel < 0 ? rest : rest.slice(0, endRel)
  return { at, endId, block }
}

function setRowDisabled(text, id, disabled) {
  const hit = rowBlockBounds(text, id)
  if (!hit) return { text, changed: false }
  const want = disabled ? 'true' : 'false'
  if (new RegExp(`disabled:\\s*${want}\\b`).test(hit.block)) return { text, changed: false }
  let patched = hit.block
  if (/disabled:\s*(true|false)/.test(patched)) {
    patched = patched.replace(/disabled:\s*(true|false)/, `disabled: ${want}`)
  } else {
    const indentMatch = /\n([ \t]+)name:/.exec(patched)
    const indent = indentMatch ? indentMatch[1] : '      '
    if (/name:/.test(patched)) {
      patched = patched.replace(
        /(name:\s*'[^']+'[^\n]*)/,
        `$1\n${indent}disabled: ${want}`,
      )
    } else {
      patched = `\n${indent}disabled: ${want}` + patched
    }
  }
  if (patched === hit.block) return { text, changed: false }
  return {
    text: text.slice(0, hit.endId) + patched + text.slice(hit.endId + hit.block.length),
    changed: true,
  }
}

function readWorkflowPtcFromTemplate() {
  let template = ''
  try {
    template = readFileSync(join(packagePaths().presetDir, 'agent.cordis.yml'), 'utf8')
  } catch {
    return ''
  }
  const start = template.indexOf('    - id: workflow-ptc')
  if (start < 0) return ''
  const rest = template.slice(start)
  const next = rest.slice(1).search(/\n    - id: /)
  return (next < 0 ? rest : rest.slice(0, next + 1)).trimEnd()
}

function insertWorkflowPtcInGroup(text) {
  if (/\bid:\s*workflow-ptc\b/.test(text)) return { text, changed: false }
  const block = readWorkflowPtcFromTemplate()
  if (!block) return { text, changed: false }
  const needle = '- id: tool-workflow'
  const at = text.indexOf(needle)
  if (at < 0) return { text, changed: false }
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  const rendered = block.endsWith('\n') ? block : `${block}\n`
  return {
    text: `${text.slice(0, lineStart)}${rendered}\n${text.slice(lineStart)}`,
    changed: true,
  }
}

/**
 * 红队要排程工具。宿主 web 层常驻 dsh-schedule 服务，模型侧四个工具行由预设挂载；
 * 官方 standard / cordis / ptc 预设都有，红队原来没有 —— 结果是"官方能排程、红队不能"。
 *
 * 这里只在**缺行时补一行**，不覆盖用户已有配置（用户可能自己调过顺序或加了 config）。
 * 放的位置：`tool-ask-user` 之前，和模型面工具归在一起。找不到锚点就 append 到末尾，
 * 反正 cordis 的 row 顺序不带加载语义。
 */
const SCHEDULE_ROW_MARK = '- id: tool-schedule'
const SCHEDULE_ROW_BLOCK = [
  '',
  '# 定时提醒（官方 dsh-tool-schedule）：schedule_create / list / view / edit。',
  '# 子会话调用会被宿主拒绝（只有指挥根会话能排程），符合红队分工。',
  '- id: tool-schedule',
  "  name: '@deepseek-ai/dsh-tool-schedule'",
].join('\n')

function insertScheduleRow(text) {
  const src = String(text || '')
  if (new RegExp(`^[ \\t]*- id: tool-schedule\\b`, 'm').test(src)) return { text: src, changed: false }
  const anchor = '\n- id: tool-ask-user'
  const at = src.indexOf(anchor)
  if (at >= 0) {
    return { text: src.slice(0, at) + '\n' + SCHEDULE_ROW_BLOCK + src.slice(at), changed: true }
  }
  const tail = src.endsWith('\n') ? '' : '\n'
  return { text: src + tail + SCHEDULE_ROW_BLOCK + '\n', changed: true }
}

function repairComposition(text) {
  let next = String(text || '')
  let changed = false
  const caps = detectWorkflowCaps()
  if (caps.ptc) {
    const inserted = insertWorkflowPtcInGroup(next)
    if (inserted.changed) {
      next = inserted.text
      changed = true
    }
  }
  const rows = [
    ['workflow-ptc', !caps.ptc],
    ['workflow-worker-thread', !caps.worker],
    ['tool-workflow', !caps.tool],
    ['tool-ralph', true],
  ]
  for (const [id, disabled] of rows) {
    const patched = setRowDisabled(next, id, disabled)
    if (patched.changed) {
      next = patched.text
      changed = true
    }
  }
  const schedule = insertScheduleRow(next)
  if (schedule.changed) next = schedule.text
  return { text: next, changed: changed || schedule.changed, workflowChanged: changed, scheduleInserted: schedule.changed }
}

/** 包内锚点门相对预设模板的标记，用来给已有用户预设补一行，不整份覆盖。 */
const ANCHOR_ROW_MARK = '- id: anchor-gate'
const ANCHOR_BLOCK_START = '# 锚点门'
const REDTEAM_TOOLS_MARK = '- id: redteam-tools'

function anchorBlockBounds(ymlText) {
  const start = ymlText.indexOf(ANCHOR_BLOCK_START)
  const end = ymlText.indexOf(REDTEAM_TOOLS_MARK)
  if (start === -1 || end === -1 || start >= end) return null
  return { start, end }
}

function readAnchorBlockFromTemplate() {
  let template = ''
  try {
    template = readFileSync(join(packagePaths().presetDir, 'agent.cordis.yml'), 'utf8')
  } catch {
    return null
  }
  const bounds = anchorBlockBounds(template)
  if (!bounds) return null
  return template.slice(bounds.start, bounds.end).trim()
}

/**
 * 锚点门脚本每次用包内副本覆盖（没有用户可改状态）。
 * YAML 里锚点配置块与包内模板不一致时也会替换（bootstrapMaxTokens 等），其余 preset 正文保留。
 * @returns {'inserted'|'updated'|'config-updated'|'kept'|'missing'}
 */
function syncAnchorGate(targetDir) {
  const src = join(packagePaths().presetDir, 'anchor-gate.mjs')
  const dest = join(targetDir, 'anchor-gate.mjs')
  if (!existsSync(src)) return 'missing'
  mkdirSync(targetDir, { recursive: true })
  const wanted = readFileSync(src, 'utf8')
  let current = ''
  try { current = readFileSync(dest, 'utf8') } catch { current = '' }
  let script = 'kept'
  if (current !== wanted) {
    writeFileSync(dest, wanted, 'utf8')
    script = 'updated'
  }
  const presetFile = join(targetDir, 'agent.cordis.yml')
  if (!existsSync(presetFile)) return script
  let text
  try { text = readFileSync(presetFile, 'utf8') } catch { return script }
  const templateBlock = readAnchorBlockFromTemplate()
  if (!templateBlock) return script
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const rendered = templateBlock.replace(/\r\n/g, '\n').replace(/\n/g, nl)

  if (text.includes(ANCHOR_ROW_MARK)) {
    const bounds = anchorBlockBounds(text)
    if (!bounds) return script
    const currentBlock = text.slice(bounds.start, bounds.end).trim()
    if (currentBlock === rendered.trim()) return script
    const next = text.slice(0, bounds.start) + rendered + nl + nl + text.slice(bounds.end)
    writeFileSync(presetFile, next, 'utf8')
    return script === 'updated' ? 'updated' : 'config-updated'
  }

  const at = text.indexOf(REDTEAM_TOOLS_MARK)
  const next = at === -1
    ? text.replace(/\s*$/, '') + nl + nl + rendered + nl
    : text.slice(0, at) + rendered + nl + nl + text.slice(at)
  writeFileSync(presetFile, next, 'utf8')
  return 'inserted'
}

function samePath(a, b) {
  return String(a || '').replace(/\\/g, '/').toLowerCase() === String(b || '').replace(/\\/g, '/').toLowerCase()
}

function repairExistingPresetFile(presetFile, log) {
  let text
  try {
    text = readFileSync(presetFile, 'utf8')
  } catch (error) {
    log(`读取 ${presetFile} 失败：${error && error.message ? error.message : String(error)}`)
    return { action: 'kept', repaired: [] }
  }
  const rendered = renderSkillsDir(text)
  const tools = renderToolsPackage(rendered.text)
  const delegation = repairDelegation(tools.text)
  const notes = []
  if (rendered.changed || tools.changed || delegation.changed) {
    writeFileSync(presetFile, delegation.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n'), 'utf8')
    if (rendered.changed) {
      notes.push(rendered.reason === 'placeholder'
        ? '预设里还留着 ' + SKILLS_PLACEHOLDER + '（会导致整个预设挂载失败），已改为 dshHomePath(\'redteam/skills\')'
        : '预设里的技能目录写成了本机绝对路径，已改为 dshHomePath(\'redteam/skills\')')
    }
    if (tools.changed) notes.push('工具包名已改为 dsh-purge-safe/redteam/tools')
    if (delegation.strippedToolFilter) notes.push('已移除 0.2.1 已废弃的 toolFilter')
    if (delegation.lockedModelSelection) notes.push('子代理已锁成父模型')
    if (delegation.compositionChanged) notes.push('已按本机宿主开关 workflow 引擎（缺包就关掉，避免模式下拉被抽空）')
    if (delegation.scheduleInserted) notes.push('已补上官方定时提醒工具行 tool-schedule（红队原来缺这一行）')
    if (delegation.teamBoardInserted) notes.push('已补上共享任务板 / wait_agent 等待纪律（配合 Team 默认开启）')
    if (delegation.waitGuidanceFixed) notes.push('已修正 wait_agent 等待说明（旧版误称会等用户普通发话；实际只等 next-step 输入）')
    if (delegation.listAgentsDisabled) notes.push('宿主没有 list-agents 子路径，已关掉那行（list_agents 由主包注册，功能不丢）')
    if (delegation.delegationChanged) notes.push('已修复指挥派活约束 / 重新启用 subagent')
    if (notes.length) log(`${presetFile}：${notes.join('；')}`)
  }
  const targetDir = dirname(presetFile)
  const anchor = syncAnchorGate(targetDir)
  if (anchor === 'inserted') log(`已把锚点门补进现有预设 ${targetDir}（其余内容保留）`)
  else if (anchor === 'updated') log(`已更新锚点门脚本 ${targetDir}`)
  else if (anchor === 'config-updated') log(`已同步锚点门配置 ${targetDir}`)
  const repaired = [
    rendered.changed ? rendered.reason : null,
    tools.changed ? 'tools-package' : null,
    delegation.strippedToolFilter ? 'toolFilter' : null,
    delegation.lockedModelSelection ? 'model-lock' : null,
    delegation.compositionChanged ? 'composition' : null,
    delegation.scheduleInserted ? 'tool-schedule' : null,
    delegation.teamBoardInserted ? 'team-board-guidance' : null,
    delegation.waitGuidanceFixed ? 'wait-guidance' : null,
    delegation.listAgentsDisabled ? 'list-agents' : null,
    delegation.delegationChanged ? 'delegation' : null,
    anchor === 'inserted' ? 'anchor-gate' : null,
    anchor === 'updated' ? 'anchor-script' : null,
    anchor === 'config-updated' ? 'anchor-config' : null,
  ].filter(Boolean)
  return { action: repaired.length > 0 ? 'repaired' : 'kept', repaired }
}

/**
 * `preset.yml` 是**元数据映射**（name/description/order），不是 cordis entry 列表。
 * 早期版本对它也跑了 repairDelegation → 把 `- id: tool-schedule` 插进元数据，
 * 整份预设被宿主判成 `line 7: unexpected content "- id: tool-schedule"` → 模式下拉里消失。
 * 这里把误插的 entry 行清掉，只留标量元数据。
 */
function sanitizePresetMetadataText(text) {
  const src = String(text || '').replace(/\r\n/g, '\n')
  if (!/^[ \t]*- id:/m.test(src)) return { text: src, changed: false }
  const kept = []
  let dropping = false
  for (const line of src.split('\n')) {
    if (/^[ \t]*- id:/.test(line)) { dropping = true; continue }
    if (dropping) {
      if (line.trim() === '' || /^[ \t]+\S/.test(line)) continue
      dropping = false
    }
    if (/^[ \t]*#/.test(line) && /dsh-tool-schedule|定时提醒/.test(line)) continue
    kept.push(line)
  }
  const next = kept.join('\n').replace(/\n{3,}/g, '\n\n').replace(/\s*$/, '\n')
  return { text: next, changed: true }
}

function sanitizePresetMetadataFile(dir) {
  const file = join(dir, 'preset.yml')
  let text = ''
  try { text = readFileSync(file, 'utf8') } catch { return { changed: false } }
  const fixed = sanitizePresetMetadataText(text)
  if (!fixed.changed) return { changed: false }
  writeFileSync(file, fixed.text, 'utf8')
  return { changed: true, file }
}

function writePresetTemplate(target, log, skillCount, bundledPath) {
  const paths = packagePaths()
  mkdirSync(target, { recursive: true })
  for (const file of readdirSync(paths.presetDir)) {
    const text = readFileSync(join(paths.presetDir, file), 'utf8')
    let rendered = renderToolsPackage(renderSkillsDir(text).text).text
    /* 只有 agent.cordis.yml 是 entry 列表；preset.yml 走元数据，不碰 repairDelegation */
    if (file === 'agent.cordis.yml') rendered = repairDelegation(rendered).text
    rendered = rendered.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    writeFileSync(join(target, file), rendered, 'utf8')
  }
  sanitizePresetMetadataFile(target)
  syncAnchorGate(target)
  log(`预设已安装到 ${target}（随包技能 ${skillCount} 个，目录 ${bundledPath}）`)
}

/**
 * 把包内预设落地到用户 preset 根。
 *
 * `$DSH_HOME` 与 `homedir()/.dsh` 会分叉。只修一边，另一边的 toolFilter /
 * modelSelectionSettings 会在下次启动原样复发。已有副本全部就地自愈，
 * 只把完整模板写到当前进程的主 home。
 *
 * @param options - `{ force?: boolean, log?: (msg: string) => void }`
 * @returns `{ action: 'installed'|'kept'|'repaired', dir, skillsDir, skills, repaired? }`
 */
export function installPreset(options = {}) {
  const prevCapCtx = workflowCapCtx
  if (Object.prototype.hasOwnProperty.call(options, 'ctx')) workflowCapCtx = options.ctx || null
  try {
    return installPresetBody(options)
  } finally {
    workflowCapCtx = prevCapCtx
  }
}

function installPresetBody(options = {}) {
  const paths = packagePaths()
  const bundled = installBundledSkills()
  const log = options.log ?? (() => {})
  const bundleCount = (paths.skillBundles && existsSync(paths.skillBundles))
    ? readdirSync(paths.skillBundles, { withFileTypes: true }).filter((d) => d.isDirectory()).length
    : 0
  const skillCount = (existsSync(paths.skills)
    ? readdirSync(paths.skills).filter((f) => f.endsWith('.md')).length
    : 0) + bundleCount
  const primaryDir = join(userPresetRoot(), 'redteam')
  const primaryFile = join(primaryDir, 'agent.cordis.yml')
  const existing = existingRedteamPresetFiles()
  /* 已有用户副本里的 preset.yml 也可能被早期版本污染，就地清一遍 */
  for (const dir of new Set([primaryDir, ...existing.map((fp) => dirname(fp))])) {
    try { sanitizePresetMetadataFile(dir) } catch { /* 修不动不影响主流程 */ }
  }
  const uniqueTags = (rows) => [...new Set(rows.flatMap((row) => row.repaired))]

  if (options.force === true) {
    writePresetTemplate(primaryDir, log, skillCount, bundled.path)
    const others = existing
      .filter((fp) => !samePath(fp, primaryFile))
      .map((fp) => repairExistingPresetFile(fp, log))
    const repaired = uniqueTags(others)
    return {
      action: 'installed',
      dir: primaryDir,
      skillsDir: bundled.path,
      skills: skillCount,
      ...(repaired.length ? { repaired: repaired.join('+') } : {}),
    }
  }

  if (existing.length > 0) {
    const rows = existing.map((fp) => repairExistingPresetFile(fp, log))
    if (!existsSync(primaryFile)) {
      writePresetTemplate(primaryDir, log, skillCount, bundled.path)
      const repaired = uniqueTags(rows)
      return {
        action: 'installed',
        dir: primaryDir,
        skillsDir: bundled.path,
        skills: skillCount,
        ...(repaired.length ? { repaired: repaired.join('+') } : {}),
      }
    }
    const repaired = uniqueTags(rows)
    if (repaired.length > 0) {
      return {
        action: 'repaired',
        dir: primaryDir,
        skillsDir: bundled.path,
        skills: skillCount,
        repaired: repaired.join('+'),
      }
    }
    log(`已存在用户自己的预设 ${primaryDir}，保留不动（要覆盖：REDTEAM_PRESET_REFRESH=1 启动一次）`)
    return { action: 'kept', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
  }

  writePresetTemplate(primaryDir, log, skillCount, bundled.path)
  return { action: 'installed', dir: primaryDir, skillsDir: bundled.path, skills: skillCount }
}

/**
 * @param ctx - 插件上下文。
 */
export function apply(ctx) {
  const paths = packagePaths()
  let result
  try {
    result = installPreset({
      force: process.env.REDTEAM_PRESET_REFRESH === '1',
      log: (msg) => ctx.logger?.info?.('redteam-mode: ' + msg),
      ctx,
    })
  } catch (error) {
    ctx.logger?.error?.('redteam-mode: 预设安装失败：%s', error && error.message ? error.message : String(error))
    result = { action: 'failed', dir: join(userPresetRoot(), 'redteam'), skillsDir: join(redteamDataDir(), 'skills'), skills: 0 }
  }
  let setupResult
  try {
    const kb = installKnowledgeBase()
    if (kb.action === 'updated') ctx.logger?.info?.('redteam-mode: 知识库已同步 %s（%s 个文件）', kb.path, kb.copied)
  } catch (error) {
    ctx.logger?.warn?.('redteam-mode: 知识库同步失败：%s', error && error.message ? error.message : String(error))
  }
  try {
    setupResult = installSetupScript()
  } catch (error) {
    setupResult = { action: 'missing', error: error && error.message ? error.message : String(error) }
  }
  if (setupResult.action === 'installed' || setupResult.action === 'updated') {
    ctx.logger?.info?.('redteam-mode: 环境安装脚本已就位 %s（%s）', setupResult.path, setupResult.action)
  }
  void import('./bootstrap-runtime.js').then((mod) => (
    mod.ensureRedteamRuntime({ download: true, background: true })
  )).then((rt) => {
    ctx.logger?.info?.('redteam-mode: 运行时知识库 %s，nuclei 模板 %s', rt.knowledgePath, rt.templates)
  }).catch((error) => {
    ctx.logger?.warn?.('redteam-mode: 运行时适配失败：%s', error && error.message ? error.message : String(error))
  })

  /*
   * Web 0.1.7+ 模式下拉只认 agent-preset registry.register()，
   * 扫磁盘 .agent-presets 不会出现在下拉里（梁神同款）。
   */
  const statusFile = join(redteamDataDir(), 'preset-declare.json')
  const writeStatus = (patch) => {
    try {
      mkdirSync(redteamDataDir(), { recursive: true })
      let prev = {}
      try { prev = JSON.parse(readFileSync(statusFile, 'utf8')) } catch { /* first */ }
      writeFileSync(statusFile, JSON.stringify({ ...prev, ...patch, at: new Date().toISOString() }, null, 2), 'utf8')
    } catch { /* ignore */ }
  }
  writeStatus({ ok: false, phase: 'apply-start', skillsDir: result.skillsDir, presetDir: result.dir })

  let releaseDeclared
  let closed = false
  const softRegistry = () => {
    try {
      if (ctx.agentPresets && typeof ctx.agentPresets.register === 'function') return ctx.agentPresets
    } catch { /* without inject */ }
    try {
      const reg = ctx.get('agentPresets')
      if (reg && typeof reg.register === 'function') return reg
    } catch { /* missing */ }
    return null
  }
  const undeclare = async () => {
    const dispose = releaseDeclared
    releaseDeclared = undefined
    if (!dispose) return
    try { await dispose() } catch (error) {
      ctx.logger?.warn?.('redteam-mode: undeclare failed: %s', error?.message || String(error))
    }
  }
  const buildDefinition = () => {
    const fromDisk = join(userPresetRoot(), 'redteam')
    if (!existsSync(join(fromDisk, 'agent.cordis.yml'))) {
      installPreset({ force: false, log: () => {}, ctx })
    }
    const readyDir = existsSync(join(userPresetRoot(), 'redteam', 'agent.cordis.yml'))
      ? join(userPresetRoot(), 'redteam')
      : paths.presetDir
    return readPresetDefinition(REDTEAM_PRESET_ID, readyDir)
  }
  /** 无限制预设 = 已装好的红队预设整份复制 + 换一份 preset.yml，永远跟着红队那版走。 */
  const ensureUnrestrictedDir = () => {
    const root = userPresetRoot()
    const dir = join(root, UNRESTRICTED_PRESET_ID)
    if (existsSync(join(dir, 'agent.cordis.yml'))) return dir
    const src = existsSync(join(root, REDTEAM_PRESET_ID, 'agent.cordis.yml'))
      ? join(root, REDTEAM_PRESET_ID)
      : paths.presetDir
    try {
      mkdirSync(dir, { recursive: true })
      for (const file of readdirSync(src)) {
        if (/\.bak(-|$)/.test(file)) continue
        try { copyFileSync(join(src, file), join(dir, file)) } catch { /* 单文件失败不挡注册 */ }
      }
      writeFileSync(join(dir, 'preset.yml'), UNRESTRICTED_PRESET_YML, 'utf8')
    } catch (error) {
      ctx.logger?.warn?.('redteam-mode: write unrestricted preset failed: %s', error?.message || String(error))
      return dir
    }
    return dir
  }

  /** 第二个预设单独注册：成不成都不影响红队那条主链路。 */
  let releaseExtra
  const declareExtra = async () => {
    const registry = softRegistry()
    if (!registry) return
    let definition
    try {
      definition = readPresetDefinition(UNRESTRICTED_PRESET_ID, ensureUnrestrictedDir())
    } catch (error) {
      ctx.logger?.warn?.('redteam-mode: read unrestricted preset failed: %s', error?.message || String(error))
      return
    }
    try {
      if (releaseExtra) { try { await releaseExtra() } catch { /* 旧句柄失效就换新的 */ } }
      releaseExtra = await registry.register(definition)
      ctx.logger?.info?.('redteam-mode: 无限制模式已进模式下拉（%s）', definition.name || UNRESTRICTED_PRESET_ID)
    } catch (error) {
      ctx.logger?.warn?.('redteam-mode: register unrestricted preset failed: %s', error?.message || String(error))
    }
  }

  const registerOnce = (registry) => {
    let definition
    try {
      definition = buildDefinition()
    } catch (error) {
      writeStatus({ ok: false, phase: 'read-failed', error: error?.message || String(error) })
      ctx.logger?.warn?.('redteam-mode: read preset failed: %s', error?.message || String(error))
      return
    }
    writeStatus({
      ok: false,
      phase: 'registering',
      id: definition.id,
      name: definition.name,
      plugins: Array.isArray(definition.plugins) ? definition.plugins.length : -1,
    })
    Promise.resolve()
      .then(async () => {
        let broken = null
        let current = definition
        for (let round = 0; round < 2; round += 1) {
          if (round === 1) {
            try { installPreset({ force: false, log: () => {}, ctx }) } catch { /* 再自愈一次 */ }
            current = buildDefinition()
          }
          await undeclare()
          releaseDeclared = await registry.register(current)
          broken = null
          try {
            const row = (await registry.list()).find((p) => p.id === REDTEAM_PRESET_ID)
            broken = row?.broken || null
          } catch { /* ignore */ }
          if (!broken) break
        }
        writeStatus({
          ok: !broken,
          phase: broken ? 'registered-broken' : 'registered',
          id: current.id,
          name: current.name,
          plugins: Array.isArray(current.plugins) ? current.plugins.length : -1,
          broken,
        })
        if (broken) ctx.logger?.warn?.('redteam-mode: declared but broken: %s', broken)
        else ctx.logger?.info?.('redteam-mode: declared for mode dropdown: %s', current.name || REDTEAM_PRESET_ID)
      })
      .catch((error) => {
        writeStatus({ ok: false, phase: 'register-failed', error: error?.message || String(error) })
        ctx.logger?.warn?.('redteam-mode: register failed: %s', error?.message || String(error))
      })
  }

  ctx.effect(() => {
    let tries = 0
    const tick = () => {
      if (closed) return true
      tries += 1
      const registry = softRegistry()
      if (!registry) {
        writeStatus({ ok: false, phase: 'waiting-registry', tries })
        return false
      }
      registerOnce(registry)
      void declareExtra()
      return true
    }
    let timer
    let stop
    if (!tick()) {
      timer = setInterval(() => {
        if (tick()) {
          clearInterval(timer)
          timer = undefined
          if (stop) clearTimeout(stop)
        }
      }, 400)
      if (typeof timer.unref === 'function') timer.unref()
      stop = setTimeout(() => {
        if (timer) {
          clearInterval(timer)
          timer = undefined
          writeStatus({ ok: false, phase: 'timeout-waiting-registry', tries })
        }
      }, 45000)
      try { stop.unref?.() } catch { /* ignore */ }
    }
    return () => {
      closed = true
      if (timer) clearInterval(timer)
      if (stop) clearTimeout(stop)
      void undeclare()
      if (releaseExtra) { try { void releaseExtra() } catch { /* ignore */ } releaseExtra = undefined }
      try { clearOwnedSelectedDefault({ ctx }) } catch { /* 清默认失败不挡停用 */ }
    }
  }, 'dsh-purge-safe-redteam: declare agent preset')

  /*
   * 红队会话默认开官方 Agent Teams 任务板。
   * 官方 defaultEnabled:false，靠 `when` 条件让四个 team_task_* 工具缺席；
   * 红队需要它们在场，所以对红队**根**会话补一条 `team/mode`。
   * 详见 team-mode.js 顶部的三条边界。
   */
  try {
    const off = installTeamMode(ctx)
    if (typeof off === 'function') ctx.effect(() => off, 'dsh-purge-safe-redteam: team mode default')
  } catch (error) {
    ctx.logger?.warn?.('redteam-mode: team mode install failed: %s', error?.message || String(error))
  }

  ctx.provide('redteamMode', Object.freeze({ paths, preset: result, setup: setupResult }))
  ctx.logger?.info?.(
    'redteam-mode: 就绪（数据目录默认 $DSH_HOME/redteam；预设 %s；技能目录 %s）',
    result.dir, result.skillsDir,
  )
}

export default { name, inject, apply }
