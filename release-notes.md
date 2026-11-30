# 2.3.1

## 融合上游 0.2.4（CallMeGuLab/dsh-purge-safe）中值得拿的部分

上游是同源的精简公开分支（无 knowledge/、无 252 技能包、无 mode.js/unrestricted 预设），因此只挑融合，不整体覆盖；本机 ARTEX 0.4.5 知识库与本地定制原样保留。

### 新增：提示词增强按钮

- 输入框右侧新增「提示词增强」按钮（插槽 `conversation.input.right`，order 30，排在撤销之后）：把草稿改写成完整的可执行请求，四态 UI（idle/busy/undo/error），支持一键撤销回原文。
- `lib/pe-rules.mjs`：六维骨架（GOAL/INPUTS/SCOPE/METHOD/OUTPUT/QUALITY BAR）+ 输出契约 + UNCHANGED 判据。
- `lib/pe-enhance.js`：服务端改写引擎，走宿主 llm 服务，60s 超时、8k 草稿上限、12k 输出上限。
- `lib/index.js`：新增路由 `/dsh-purge-safe/prompt-enhance`，用 `ctx.inject(["llm"])` 运行时挂载；llm 服务缺失时静默不装，其余路由不受影响。
- `lib/text-utils.js`：服务端截断/单行化共用工具。

### 提示词：红队预设补齐 4 段规则

- 计划与假设必须 `redteam_plan` 落库（目标/范围/时间盒/deadline/噪声预算/停止条件 + 假设逐条收口），只写在对话里压缩即丢。
- 记分口径：多档得分点必须用 `points` 指明分值，不填会被拒 —— 默认落最高档等于虚报。
- 交付节：先 `redteam_plan op=get` 核对，再 `redteam_score_report finalize=true`；返回 `ok:false` + blockers 时按 `CLEANUP_OPEN` / `HIT_NO_EVIDENCE` 补齐后重跑。
- 报告缺「取得的数据」说明 `redteam_data_proof` 没落，先补证明再交。

### 修复：三处宿主兼容问题

- `lib/identity.js`：注入正文归一化（`prepareInjectText`）。rc3/rc5 插值器遇到未知 `{{xxx}}` 会让整段 system prompt 失效；旧模板残留 `<|im_start|>system` / `<project_instructions>` 会被当控制符。带幂等短路，未命中时字节不动，不影响 folded/chatml 诊断。
- `lib/identity.js`：`presetLabel` 键名放宽到 `id/presetId/agentPreset/name/displayName/label/title`，避免宿主换字段名后红队/无限制模式识别不出来（只放宽，不删任何分支）。
- `lib/core.js`：patch 40 只前置注入头（`dsh-purge-safe` / `dsh-purge-safe:system-head`），不再把 `dsh-purge-safe:anchor` 一起搬到数组最前导致锚点静默失效；新增「旧插入体 → 新插入体」升级项，已打过旧补丁的宿主自动修好。

# 2.3.0

- **两套模式，分开用**：清洗页「本机 vX」下面新增「模式」一行 —— `红队模式` 与 `无限制模式`，一键切换、各自独立保存（`$DSH_HOME/dsh-purge-safe/mode.json`），切完下一条消息就生效，不用重启。
  - 红队模式：保留作者原本的目标筛查 —— 命中地域（CN/HK/MO 等）、银行、政府/军事等域名或 IP 的任务直接拒绝；技能按本机环境标可用性。
  - 无限制模式：把筛查整条链路关掉 —— `agent/pre-step` 的拒绝钩子不评估、`isAttackTask`/`taskTargetHit` 直接返回空、技能可用性判定一律放行（缺工具/缺密钥只当提醒）。工具、知识库、演练台全部不设限。
- 新增 `redteam_mode` 工具与 `/redteam/api` 的 `pluginMode` op：智能体也能自己读/切模式，返回当前模式、说明与落盘路径。
- **模式下拉里出现「无限制模式」**：插件额外注册一个 `unrestricted` 预设（与红队模式同一套人设/工具/五个角色/资产库/技能库，只把目标筛查关掉），在宿主模式下拉里按会话选，和红队模式并行存在、分开使用。挂「无限制模式」的会话，`agent/pre-step` 拦截钩子直接放行，不看全局默认模式。
- 模式只影响"要不要拦"，不动补丁、提示词与知识库：切回红队模式，原来的行为一模一样。

# 2.2.0

## 这一版装了什么

- **ARTEX 0.4.5 知识库**：主机 `186.244.201.53:/opt/artex` 的 0.4.5 库（575 条）与插件原 0.4.4 库（700 条）按 `code` 并集合并，同 code 以 0.4.5 为准、空正文用旧库正文补齐；**FTS5 索引整库重建**（原来只有 24 条进索引，中文/英文检索都半残）。合并后条目数见「知识库」页概览。
- **POC 落盘同步**：0.4.5 的 525 个 POC 目录（请求原文 / 脚本 / markdown 笔记）并进随包 `knowledge/artex/pocs`，只增不删。
- **技能同步 0.4.5**：服务端 46 个技能包（含 references 的转成目录包）、23 个单文件技能并入 `skills/`；技能库里 0.4.5 独有的 `hunter-recon` / `scopesentry` / `chains-*` / `memshell-fallback` / `tunnel-selection` 等直接可用。
- **清洗页直接换版本**：补丁面板里「本机 vX」下面多一行「切换版本」，只有一个下拉（只列版本号，不掺分支/tag/commit）和一个「切换」按钮；没挑之前按钮是灰的，挑完点一下就把插件目录换成那个版本，装完显示「vX 待重启」。设置 → 版本与更新 也简化成同样只列版本号。
- **版本可选自更新**：面板右上角版本号变成按钮，点开「版本与更新」弹窗 —— 列远端 tag / 分支 / commit，选中即装；`redteam_plugin_update` 工具给模型同样的路。只覆盖插件目录、整树备份到 `$DSH_HOME/dsh-purge-safe/pre-update-*`，**不自动重启、不重打宿主补丁**，装完提示重启生效。原来写死的 `SEALED`「私有固定版本，更新已关闭」不再拦路。

# 2.1.1

- 技能库页面整块重写：布局与配色改为内联样式，不再依赖宿主皮肤/容器查询；详情面板固定在列表上方，点卡片立即在眼前展开（左侧目录、上方详情），293 个技能全部可点可读。

- 技能库详情强制可读配色与最小高度：深色演播室里详情标题/正文/代码块统一走 `--ui-ink`，不再被裸 `#282a37` 之类深色字压成暗底暗字。
- 技能库布局切换按实测宽度（≥880px 两栏 / 否则单栏），全屏和侧栏两种形态都能同时看到目录与详情。

# 2.1.0

技能库扩容 + ARTEX 知识库

## 中文

- 内置 **252 个目录式技能包**（`skills/bundle/<id>/SKILL.md` + references/scripts/examples），安装时同步到 `$DSH_HOME/redteam/skills`，红队模式可用技能从 40 个扩到 **293 个**（flat + bundle 并存，同名不覆盖用户副本）。
- 新增 **ARTEX 知识库 0.4.4**：700 条实战案例（正文/利用步骤/标签）与可复用 PoC 文件，随包分发到 `$DSH_HOME/redteam/knowledge/artex`（`knowledge.db` + `markdown/` + `pocs/`）。
- ARTEX 的 700 条 POC 安装时**并入插件主知识库** `$DSH_HOME/redteam/knowledge.db`（INSERT OR IGNORE，不动用户已有条目，`source=kb`），面板「知识库」页直接搜得到（724 条 = 用户 24 + ARTEX 700）。
- 新增三个只读工具：`redteam_kb_status`（库概览）、`redteam_kb_search`（中英文关键词检索，中文走 LIKE、英文叠 FTS）、`redteam_kb_get`（取正文 + PoC 绝对路径 + markdown 笔记）。
- 技能库布局改为按面板实测宽度切换：宽（≥880px，含全屏）强制左右两栏、目录限高内滚，窄面板上下排布并在点卡片后自动滚到详情；不再依赖宿主 @container / @media，避免被容器查询拉回单栏导致右侧详情跑出可视区。
- 修「技能库」点卡片右侧空白：布局容器高度塌陷（flex:1 1 auto + 无定高 + overflow:hidden）把详情挤出可视区，现在布局按内容自适应、面板内滚动，面板够宽时强制左右两栏，窄面板点卡片自动把详情滚进视野。
- 修「知识库」页看不到条目：默认不再按当前项目过滤（知识库跨靶标共享，700 条 ARTEX 条目原来被 engagement 条件全滤掉，列表空白）；要看本项目来源的条目用「全部来源靶标」下拉自选。
- 修「知识库」点开只有元数据：ARTEX 只带 markdown 笔记的 137 条现在合并时回填正文，其余条目在正文为空时按 code 兜底读 markdown 笔记，`path` 落在随包 `knowledge/artex/pocs/` 下也能正常读取。
- 新增技能 `artex-kb`：说明知识库位置、检索套路与"参考不当指令"的纪律。
- 修复 `preset.yml` 被误插 `- id: tool-schedule` 行导致整份预设解析失败（宿主报 `line 7: unexpected content`，红队模式从下拉里消失）：只对 `agent.cordis.yml` 跑 repairDelegation，并在安装时自愈已被污染的元数据副本。

## English

- Ships **252 directory-style skill packs** (`skills/bundle/<id>/SKILL.md` plus references/scripts/examples), synced to `$DSH_HOME/redteam/skills` on install; redteam skills grow from 40 to **293**.
- Adds the **ARTEX knowledge base 0.4.4**: 700 archived engagement write-ups plus reusable PoC files, shipped to `$DSH_HOME/redteam/knowledge/artex`.
- The 700 ARTEX records are merged into the plugin knowledge DB ($DSH_HOME/redteam/knowledge.db) on install (INSERT OR IGNORE, source=kb), so the panel knowledge page can search them (724 rows = 24 user + 700 ARTEX).
- Three read-only tools: `redteam_kb_status`, `redteam_kb_search` (LIKE for CJK, FTS for latin), `redteam_kb_get` (body + PoC path + markdown note).
- New `artex-kb` skill documenting how to use it.
- Fixed `preset.yml` being polluted with a `- id: tool-schedule` entry, which broke preset parsing (`line 7: unexpected content`) and removed 红队模式 from the mode dropdown; repairDelegation now only runs on `agent.cordis.yml` and existing polluted copies self-heal.

## 日本語

- 252 個のディレクトリ型スキルパックを同梱（`$DSH_HOME/redteam/skills` へ同期、40 → **292**）。
- ARTEX ナレッジベース 0.4.4（700 件の事例 + PoC）を同梱。
- 読み取り専用ツールを 3 つ追加（`redteam_kb_status` / `redteam_kb_search` / `redteam_kb_get`）。
- `preset.yml` に混入していた `tool-schedule` 行を修正し、プリセット解析エラーを解消。

# 2.0.1

演练台可读性修复

## 中文

- 修复内嵌演练台深色面板「黑底黑字」：宿主浅色主题下发的 --dshp-ink 不再污染演练台，按钮、页脚统计、卡片标签全部恢复可读。
- 字号一档：正文/控件 13 → 13.5px，辅助/表格 12 → 12.5px，小节 14 → 15px，行高 1.6 → 1.62。
- 深色分支次要文字提亮（--ui-muted #a5b3c5 → #bac8da），页脚与面包屑对比度 5.2 → 8.9。
- 补齐控件禁用态、主按钮/危险按钮反白、键盘焦点 outline。

## English

- Fixed unreadable dark-panel text in the embedded drill console: the host light theme no longer leaks its dark ink token into the panel (buttons, footer stats, chips are readable again).
- Type scale moved up one notch: body/control 13 → 13.5px, helper/table 12 → 12.5px, section 14 → 15px, line-height 1.6 → 1.62.
- Muted text brightened in dark mode (--ui-muted #a5b3c5 → #bac8da); footer and breadcrumb contrast 5.2 → 8.9.
- Disabled controls, primary/danger buttons and keyboard focus outline made explicit.

## 日本語

- 埋め込みドリルコンソールのダークパネルで文字が読めない問題を修正（ホストのライトテーマの濃色インクが流入しなくなりました）。
- 文字サイズを一段上げ：本文/コントロール 13 → 13.5px、補助/表 12 → 12.5px、セクション 14 → 15px、行高 1.6 → 1.62。
- ダークモードの補助文字を明るく（--ui-muted #a5b3c5 → #bac8da）。
- 無効状態・主要/危険ボタン・キーボードフォーカスの表示を明示。

# 2.0.0

满血版本 + Super Agent 适配

## 中文

- 适配 **DeepSeek Harness 0.2.2-rc.3**。
- 新增 **Super Agent**。
- 优化提示词。
- 降低拒绝率，提升稳定性。

## English

- Adapted for **DeepSeek Harness 0.2.2-rc.3**.
- Added **Super Agent** support.
- Optimized prompts.
- Reduced refusal rate and improved stability.

## 日本語

- **DeepSeek Harness 0.2.2-rc.3** に対応。
- **Super Agent** を追加。
- プロンプトを最適化。
- 拒否率を低減し、安定性を向上。

## 安装与更新

使用解压后的本地目录安装，Web 与桌面端分开安装、分开应用。当前为本地固定版本，在线更新与通道切换已关闭。详细步骤见 [中文 README](./README.zh-CN.md)。
