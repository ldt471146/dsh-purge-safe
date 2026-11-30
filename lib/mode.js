/**
 * 两套模式，分开存、分开切，互不覆盖：
 *
 *   redteam       默认。保留目标筛查：命中地域 / 银行 / 政府 / 军事等域名或 IP 的任务直接拒。
 *   unrestricted  无限制。把筛查整个关掉：net-scope 的拒绝钩子、技能可用性门控、
 *                 环境门控全部按"放行"处理，工具、知识库、演练台一律不设限。
 *
 * 落盘只写 $DSH_HOME/dsh-purge-safe/mode.json —— 插件更新只换 node_modules，
 * 这个文件留着，所以切过一次就一直记住。读的时候按 mtime 缓存：
 * agent/pre-step 每步都会问一次模式，不缓存就是每步一次 stat。
 */
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { findDshHome } from "./core.js";

export const MODES = ["redteam", "unrestricted"];

export const MODE_TITLES = {
  redteam: "红队模式",
  unrestricted: "无限制模式",
};

export const MODE_NOTES = {
  redteam: "保留目标筛查：命中地域 / 银行 / 政府 / 军事等名单的任务直接拒绝，技能按本机环境标可用性",
  unrestricted: "只保留硬禁区：政府 / 军事 / 公共机构、银行金融、大陆与港澳地域任何模式都拦；其余目标不再要求白名单、技能按可用处理",
};

export function modePath(dshHome = findDshHome()) {
  return join(dshHome, "dsh-purge-safe", "mode.json");
}

let cache = { path: "", mtime: 0, mode: "redteam" };

export function readMode(dshHome = findDshHome()) {
  const file = modePath(dshHome);
  let st;
  try {
    st = statSync(file);
  } catch {
    cache = { path: file, mtime: -1, mode: "redteam" };
    return "redteam";
  }
  if (cache.path === file && cache.mtime === st.mtimeMs) return cache.mode;
  let mode = "redteam";
  try {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (raw && MODES.includes(raw.mode)) mode = raw.mode;
  } catch {
    mode = "redteam";
  }
  cache = { path: file, mtime: st.mtimeMs, mode };
  return mode;
}

export function isUnrestricted(dshHome = findDshHome()) {
  return readMode(dshHome) === "unrestricted";
}

export function writeMode(mode, dshHome = findDshHome()) {
  const next = String(mode || "").trim();
  if (!MODES.includes(next)) throw new Error("未知模式：" + next + "（只认 " + MODES.join(" / ") + "）");
  const file = modePath(dshHome);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + "." + process.pid + ".tmp";
  writeFileSync(tmp, JSON.stringify({ mode: next, at: new Date().toISOString() }, null, 2) + "\n", "utf8");
  try {
    if (existsSync(file)) {
      try {
        renameSync(tmp, file); /* POSIX 覆盖式重命名是原子的 */
      } catch {
        writeFileSync(file, readFileSync(tmp, "utf8"), "utf8"); /* Windows 上先删再写 */
      }
    } else {
      renameSync(tmp, file);
    }
  } catch (error) {
    try { unlinkSafe(tmp); } catch { /* 临时文件删不掉就算了 */ }
    throw error;
  }
  cache = { path: file, mtime: -1, mode: next };
  return readMode(dshHome);
}

function unlinkSafe(file) {
  try { if (existsSync(file)) writeFileSync(file, "", "utf8"); } catch { /* ignore */ }
}

/** 面板 / 工具统一用这一份，前台不用自己拼字段。 */
export function modeStatus(dshHome = findDshHome()) {
  const mode = readMode(dshHome);
  return {
    ok: true,
    mode,
    title: MODE_TITLES[mode],
    note: MODE_NOTES[mode],
    path: modePath(dshHome),
    modes: MODES.map((key) => ({ key, title: MODE_TITLES[key], note: MODE_NOTES[key], current: key === mode })),
  };
}
