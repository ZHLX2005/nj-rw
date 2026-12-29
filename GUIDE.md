# nj-rw 评审规范与数据手册（GUIDE）

> 适用版本：nj-rw v0.52（Next.js 15.1.6，纯本地评审台，无数据库）
> 本文件是 nj-rw 的**规则单一来源**：面向准备评审其他项目的 Agent、脚本和人工操作者。
> 读取方式：`nj-rw guide`（或 `node cli/nj-rw.mjs guide`）；机器可读校验：`nj-rw check --json`。

---

## 0. 一分钟版

1. **nj-rw 是一个本地评审工作台，不是被评审项目的一部分。** 工具代码不内置任何被评审项目的名称、规则或数据；换一套 `data/<ns>/` 就能评审另一个项目。
2. **一个 namespace = 一轮评审。** 全部数据在 `<STORE>/data/<ns>/`，导出在 `<STORE>/out/<ns>/`；`<STORE>` 是生效的**评审根目录**（默认 `<nj-rw>`，可在评审台设置页 `/settings` 指定任意绝对路径，与启动命令所在目录无关）。
3. **条目有三类**：图片（截图 + DOM 蒙版）、代码（只读节选）、功能对比（左右功能清单；**一个功能模块 group = 一个独立条目**，每个功能点用 `featureId` 单独评论）。
4. **AI 评审**写入 `needs/<id>.json`：`id` 必须等于文件名，`shot` 必须指向有效条目 id；图片标注靠 `masked/report.json` 定位，代码标注靠行号。
5. **评论与待办**写入 `comments.json` / `state.json`；人工在界面操作，或由 CLI 规范写入。
6. **正确性门槛**：`nj-rw check` 返回 `errors=0`；warning 逐条确认。导出前 CLI 会再做一次校验。
7. **给其他 Agent 不用再复制规则**：运行 `nj-rw prompt producer --ns <ns> --project <目标目录>`（或 `consumer`），输出里已自动带上完整规则、真实路径、CLI 命令和 `nj-rw guide` 的强制第一步。

---

## 1. 规则总览：控制反转（IoC）

| 层 | 是什么 | 存在哪里 |
| --- | --- | --- |
| 工具层 | Next.js 页面、API、DOM 蒙版控制器、CLI | `app/`、`components/`、`lib/`、`scripts/`、`cli/`（只读工具代码，评审其他项目时不要改） |
| 评审数据层 | 轮次、条目、AI 评审、评论、待办 | `<STORE>/data/<ns>/`（每个 namespace 目录独立；`<STORE>` 默认为 `<nj-rw>`，可在 `/settings` 指定） |
| 产出层 | 「需要处理」导出包 | `<STORE>/out/<ns>/selection-*.json`、`selection-latest.json` |
| 目标项目 | 被评审的代码/页面 | nj-rw 之外；nj-rw 只读引用材料，不修改目标项目 |

设计原则：

- **目录即数据库**：服务端每次请求都重新扫描 `data/<ns>/`，没有缓存、没有数据库；新增/删除文件，页面轮询（约 2.5 秒）后自动变化。
- **登记表 + 自动发现**：`shots.json` 控制顺序、标题和分类；未登记的 `shots/*.png`、`masked/*.png`、`code/*`、`compare/*.json` 也会自动成为条目，但顺序和标题不稳定，正式评审建议登记。
- **先校验再交付**：任何数据写入后运行 `nj-rw check`；`errors` 是硬错误（阻断规范导出），`warnings` 是质量问题（需逐条判断）。
- **不编造证据**：行号必须落在代码长度内，DOM 选择器必须实际命中，功能对比的 `done/partial` 应给出 `evidence`。

---

## 2. 数据存储在哪里、怎么定位

### 2.1 路径

评审数据与导出都放在**评审根目录 `<STORE>`** 下，不再与启动 `nj-rw serve` / `nj-rw web` 时所在的终端 cwd 绑定：

```
<STORE>/                         评审根目录（设置页 /settings 指定）
  data/
    <ns>/                       一个 namespace = 一轮评审
      meta.json                 { "title": "...", "createdAt": "ISO 时间" }
      shots.json                条目登记表 { "shots": [ ... ] }
      shots/<id>.png            图片条目原图（建议 1600x1000）
      masked/<id>.png           图片条目 DOM 蒙版图（建议 1600x1000）
      masked/report.json        DOM 矩形映射（每个 shot 的 vw/vh/imgW/imgH + items）
      code/<file>               代码条目材料（单文件 <= 400000 字节）
      compare/<file>.json       功能对比材料
      needs/<id>.json           AI 评审条目（每个文件一条）
      comments.json             { "comments": [ ... ] } 用户直接评论与回复
      state.json                { "updatedAt": "...", "statuses": { "<id>": "todo" } }
  out/
    <ns>/
      selection-<时间戳>.json    每次导出的存档
      selection-latest.json      最新一次导出（供修复 Agent 读取）
```

`<STORE>` 的解析优先级（CLI、Web 页面、Web API、导出共用同一套规则，见 `lib/paths.js`）：

1. 环境变量 `NJ_RW_HOME`（显式覆盖 / 测试隔离，优先级最高）。
2. `~/.nj-rw/settings.json` 的 `reviewRoot`：在 Web 设置页 `/settings` 保存的目录（位于主界面右上角「设置」）。
3. 默认目录：仓库内开发运行 = 仓库根 `<NJ_RW>`；通过 npm / GitHub Release 安装运行（包路径含 `node_modules`）= `~/.nj-rw`。

- 设置页支持填写绝对路径、校验可写性、保存并立即生效（无需重启服务）、恢复默认和最近使用目录；保存时会自动创建 `<STORE>/data` 与 `<STORE>/out`。当前生效位置会显示在主界面左栏底部、顶栏「设置」的 tooltip 与设置页中。
- **cwd 只影响源文件路径**：目标项目不在 `<STORE>` 里面也没关系；`add image/code/compare`、`prompt --project` 的源文件路径相对你**执行命令时的目录**解析，CLI 自动把材料拷进 `<STORE>/data/<ns>/`。
- 查看当前真实位置与来源：`nj-rw where`（或 `nj-rw where --json`，含 `reviewRoot`、`storageSource`、`settingsFile`、`dataDir`、`outDir` 与每个 namespace 的路径和计数）。
- 设置文件只存放在用户配置目录 `~/.nj-rw/settings.json`（可用 `NJ_RW_CONFIG_HOME` 覆盖），不会随评审数据目录一起移动；`nj-rw --root <nj-rw目录>` 或 `NJ_RW_ROOT` 只指定**工具代码仓库根目录**，不再决定数据目录。

### 2.2 namespace 规则

- 正则：`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`，不能含 `..`。
- 一个目录算有效 namespace 的条件：含有 `shots.json`、`needs/`、`shots/`、`masked/`、`code/`、`compare/` 中任意一个。
- 默认打开哪个：按 `meta.json.createdAt` 最新；没有则退回目录 mtime；浏览器还会记住上次切换的轮次。
- 新开一轮：`nj-rw init <ns> --title "标题"`，或复制上一轮目录改 `meta.json`；不要删除/重命名正在使用的目录。

---

## 3. 条目（materials / entries）规则

### 3.1 通用规则

- 条目 id：建议统一 `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$`（字母、数字、下划线、连字符；**图片路由只接受这些字符**，因此 `check` 对全部条目统一强制）。示例：`00-home`、`C01-peek-head`、`CMP-voicechat-refs`。
- `shots.json` 的 `shots[]` 顺序就是页面左栏顺序；重复 id 会被服务端自动加后缀改名（`foo-2`），导致 needs 指向错位，`check` 会报 `ENTRY_DUPLICATE_ID`。
- 条目通用字段：`id`（必填）、`kind`（`image` 可省略 / `code` / `compare`）、`area`（分组标签）、`title`、`note`。
- 自动发现的优先级/顺序：登记的 `shots.json` 顺序 → 未登记的 `compare/`（按路径排序）→ 未登记的 `code/` → 未登记的 png（shots + masked 去重，自然排序）。
- 自动发现不是错误，但正式评审应登记以固定顺序、标题和 `area`；`check` 会对自动条目给出 `ENTRY_AUTO` 警告。

### 3.2 图片条目

```json
{
  "id": "04-peek-quick",
  "area": "次层 · peek",
  "title": "次层 · 整页 peek",
  "note": "说明"
}
```

- 材料：`data/<ns>/shots/<id>.png`（原图）、`data/<ns>/masked/<id>.png`（带 DOM 蓝框+角标的蒙版图）、`masked/report.json`（映射）。
- `kind` 省略或 `"image"`。图片路由 `GET /shots/<id>?ns=<ns>` 与 `/masked/<id>` 只接受 `[a-zA-Z0-9_-]+` 的 id。
- 只有原图没有蒙版也可以登记（页面标「无蒙版」），但无法显示蓝框/角标；有 AI 评审时 `check` 会警告 `IMAGE_NO_MASK`。既无原图也无蒙版是错误 `IMAGE_NO_FILE`。
- CLI 登记并拷贝图片：

```bash
nj-rw add image <ns> <id> --title "标题" --area "区域" --shot <原图.png> --masked <蒙版图.png>
```

### 3.3 代码条目

```json
{
  "id": "C01-peek-head",
  "kind": "code",
  "area": "代码 · Peek 头部",
  "title": "关键代码 · Peek 头部功能栏",
  "note": "来源：src/... L323–384（节选）",
  "file": "code/peek-header.tsx",
  "language": "tsx"
}
```

- `file` 相对 `data/<ns>/`（推荐统一 `code/...`），或只写相对 `code/` 的文件名；也可用 `code` 字段内联代码文本。
- `language` 省略时按扩展名推断；常见映射：js/jsx/mjs→js、ts/tsx、json、css、scss、html、vue、svelte、md、py、go、rs、java、kt、swift、sh、yml/yaml、sql 等。
- 限制：`code/` 下超过 400000 字节的文件、隐藏文件（`.` 开头）、图片/压缩包/媒体/字体/二进制扩展会被服务端忽略；不要用代码条目存放图片。
- 未登记的 `code/` 文件自动成为 `code-<路径>` 条目；推荐用 CLI 登记：

```bash
nj-rw add code <ns> <id> <源文件> --title "标题" --area "区域" --note "来源与行号说明"
```

### 3.4 功能对比条目（compare）

```json
{
  "id": "CMP-voicechat-refs",
  "kind": "compare",
  "area": "功能调研 · 左右功能清单对比",
  "title": "功能调研 · VoiceChat × 参考仓库",
  "note": "…",
  "file": "compare/voicechat-vs-refs.json",
  "split": "group",
  "overview": false
}
```

**拆分规则（重要）**：

- 一个 `features[].group`（功能模块）= 一个独立条目。`split: "group"`（默认对多分组生效；单分组也可显式写 `"group"`）时，第 i 个 group（按 `features` 中首次出现的顺序）生成条目 id：`<根id>__G01`、`<根id>__G02`…；条目的 `moduleGroup` 是组名，`features` 只包含该组功能点。
- 关闭拆分：`split: "none"` / `split: false` / `single: true` → 整份对比是一个条目。
- `overview: true` 时保留一个额外总览条目（根 id）。
- **评论 / need 指向的是实际条目 id**：拆分成 5 个模块时，should 写 `CMP-xxx__G01` … `CMP-xxx__G05`，不要写根 id；每个模块内的功能点用 `featureId`（如 `F11`）定位。
- 条目下的功能点评论与待办按 `featureId` 隔离：`entry` 相同但 `featureId` 不同互不混淆。

**compare JSON 契约**：

```json
{
  "title": "功能调研 · …",
  "left": { "name": "本工程", "subtitle": "说明", "meta": ["…"] },
  "right": { "name": "参考仓库", "subtitle": "说明" },
  "repos": [
    { "id": "repo-a", "name": "Repo A", "tag": "一句话定位", "url": "…", "ref": "ref_…" }
  ],
  "insights": ["调研结论摘要 1"],
  "features": [
    {
      "id": "F01",
      "group": "语音与交互",
      "name": "免提常听",
      "question": "不喊唤醒词也能持续监听？",
      "left": { "status": "done", "detail": "…", "evidence": ["src/…", "docs/…"] },
      "right": {
        "repo-a": { "status": "partial", "detail": "…", "evidence": "README.md" }
      },
      "takeaway": "可借鉴的点"
    }
  ]
}
```

- `features[].id` 必须存在且唯一（同一文件内）。`group` 缺失会落入「未分组」并被 `check` 警告；`name/question/takeaway` 缺失为警告。
- `repos` 声明参考仓库；`right` 的推荐形式是按 `repos[].id` 的映射（每个仓库一个 `{status,detail,evidence}`）。也支持：
  - 数组 `[{ "repo": "repo-a", "status": "…", "detail": "…" }]`；
  - 单仓库对象 `{ "status": "…", "detail": "…" }`（仅声明 0 或 1 个仓库时合法；多仓库时 `check` 报 `COMPARE_RIGHT_SHAPE`）。
- `status` 标准值：`done`（已实现）、`partial`（部分实现）、`none`（未实现）、`unknown`（未见说明）、`na`（不适用）；也接受别名 `yes/full/implemented/supported`、`part/limited`、`no/missing/absent`、`n/a`、`unseen`。未知文本会原样灰显并被 `check` 警告。
- `evidence` 可以是字符串或字符串数组，页面以等宽标签展示；`done/partial` 没有 evidence 会警告 `COMPARE_EVIDENCE_MISSING`。
- 嵌套/对象层级：`group` 只决定条目拆分；功能点行由 `feature.id` 决定。一个功能点只写一行，参考仓库的差异写进各 repo 的 cell，不要把同一功能拆成多个 feature 来绕过。
- CLI 登记（会自动校验 compare JSON 错误并拒绝）：

```bash
nj-rw add compare <ns> <id> <compare.json> --title "标题" --split group
```

---

## 4. AI 评审条目（needs）规则

每个 AI 评审是一个独立 JSON 文件：`data/<ns>/needs/<id>.json`。

```json
{
  "id": "N19",
  "shot": "04-peek-quick",
  "featureId": "F11",
  "area": "次层 · Peek",
  "kind": "redesign",
  "priority": "P0",
  "effort": "M",
  "title": "一句话结论",
  "problem": "问题与证据",
  "proposal": "可落地的修改建议",
  "why": "为什么值得改 / 不改的代价",
  "marks": [
    { "label": "字段名「翻译」", "sel": ".peek-head strong.nowrap" },
    { "label": "模糊文本", "text": "38 个字段", "exact": true, "scope": ".peek-head" }
  ]
}
```

### 4.1 必填与字段约定

| 字段 | 要求 | 校验级别 |
| --- | --- | --- |
| `id` | 必填；必须等于文件名（`needs/<id>.json`），正则 `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$` | 不满足为 ERROR |
| `shot` | 必填；有效条目 id（也兼容旧字段名 `entry` / `material`，服务端归一为 `shot`） | 缺失/未知为 ERROR |
| `title` / `problem` / `proposal` | 必填非空字符串 | 缺失为 ERROR |
| `why` | 强烈建议 | 缺失为 WARN |
| `area` | 建议 | 缺失为 WARN |
| `kind` | `feature` / `fix` / `polish` / `redesign` | 缺失/非法为 WARN |
| `priority` | `P0` / `P1` / `P2` | 缺失/非法为 WARN |
| `effort` | `S` / `M` / `L` | 缺失/非法为 WARN |
| `featureId` | 仅 compare 条目；必须是该条目 features 里的 id | 未知为 ERROR；非 compare 使用为 WARN |
| `marks` | 数组；图片用 `sel`/`text`，代码用行号，compare 不使用 | 结构/越界为 ERROR，缺目标为 WARN |
| `n` | **不要手写**：服务端对同一 `shot` 下的 need 按 id 中数字升序自动分配 1,2,3…（图上的角标序号） | 写了也会被覆盖 |

### 4.2 图片 marks（DOM 定位）

- 优先级 `sel` > `text`；`sel` 是 CSS 选择器，在 `scope` 内取第 `nth` 个匹配（默认 0；负索引 `-1` 表示最后一个）；`all: true` 命中所有匹配并各画一个框。
- `text`：默认包含匹配（trim 后），从面积最小的元素开始挑最贴近文字的那个；`exact: true` 表示完全相等；`closest` 表示文本命中后向上找最近的 CSS 选择器祖先（框整行）；`scope` 限定祖先范围。
- 微调：`dx,dy,dw,dh` 对最终矩形做像素修正，`pad` 四周外扩；矩形会被裁进视口，完全在视口外或宽高 < 4px 记为 `missed`。
- **这些 marks 不是给前端自己算坐标的**：必须用 `scripts/dom-mask-controller.js` 在真实页面上按 DOM 现场测量并截图，结果写入 `masked/report.json`。没有 report 映射的图片 need，页面会显示「report.json 里没有映射（需重拍）」，`check` 报 `REPORT_NEED_MISSING`（有 marks 时）。

### 4.3 代码 marks（行号定位）

- `{ "label": "…", "lines": [35, 39] }`（闭区间，1-based），也支持 `"line": 12`、`startLine` / `endLine`。
- 不写行号 = 针对整段代码（合法，不警告）。
- 行范围超出代码条目实际行数 → ERROR `CODE_LINE_OUT_OF_RANGE`；格式非法（0、负数、非数字）→ ERROR `MARK_LINES_INVALID`。

### 4.4 对比条目的 need

- `shot` 写模块条目 id（如 `CMP-voicechat-refs__G03`）；若要按某个功能点评论，加 `featureId`（如 `F11`），且该功能点必须在当前模块条目的 features 中。
- 对比条目的 `marks` 不参与高亮；`check` 会警告 `NEED_MARKS_ON_COMPARE`。用 `featureId` 定位到功能行，而不是手写坐标或行号。
- 不要把 `featureGroup` 写进 need；导出时由模块条目自动带上。

### 4.5 写入方式

```bash
# 推荐：CLI 预检后写入（支持多文件或 - 读 stdin；数组可一次导入多条）
nj-rw add need <ns> <need.json...|->
```

或直接把文件写入 `data/<ns>/needs/<id>.json`，然后运行 `nj-rw check <ns>`。无论哪种方式都以 `check` 结果为准。

---

## 5. 图片、DOM 蒙版与 report.json 约定

### 5.1 截图尺寸

- 约定视口 `1600×1000` CSS px，截图裁到内容区 `1600×1000`；`report.shots[<id>]` 记录 `vw/vh`（DOM 视口坐标系）与 `imgW/imgH`（png 实际像素）。
- 如果截图实际尺寸大于视口内容区（例如 1778×1111 带空白边），前端会把高亮 overlay 限制在左上 `vw/imgW × vh/imgH` 区域；**最佳做法是截图前裁剪/设置视口为 1600×1000，而不是依赖兜底**。
- 前端高亮定位公式：`left% = rect.x / vw * 100%`、`width% = rect.w / vw * 100%`（纵向同理用 `vh`）。因此 `vw/vh` 必须等于截图的 CSS 视口尺寸，`imgW/imgH` 必须等于 PNG 实际尺寸，否则 `check` 报 `REPORT_SIZE_MISMATCH`。

### 5.2 DOM 蒙版控制器用法

把 `<ROOT>/scripts/dom-mask-controller.js` 注入被评审页面（浏览器自动化/Playwright/Puppeteer 均可）：

```js
// 1) 注入脚本
await page.addScriptTag({ path: "<ROOT>/scripts/dom-mask-controller.js" });

// 2) 按需应用：每条对应一个 need，id 与 need id 一致，n 与该 need 在当前条目的序号一致
const report = await page.evaluate(() =>
  window.__rwMask.apply([
    { id: "N06", n: 1, items: [{ sel: ".target-list" }, { text: "保存", exact: true, closest: "button" }] },
    { id: "N07", n: 2, items: [{ sel: ".toast" }] }
  ])
);
// report 结构：{ count, boxes, missed: [{id,n,spec,reason}], items: [{id,n,label,rects:[{x,y,w,h,el}],missed}] }

// 3) 截图（1600x1000）；保存为 data/<ns>/masked/<id>.png
await page.screenshot({ path: "masked/<id>.png" });

// 4) 清除蒙版
await page.evaluate(() => window.__rwMask.clear());
```

`apply()` 的 `marks` 每项：`{ id, n?, label?, items: [spec...] }`，`items` 每个 spec 支持 `sel`、`text`、`exact`、`scope`、`closest`、`nth`、`all`、`dx`、`dy`、`dw`、`dh`、`pad`；可选第二参数 `{ color, fill, badgeSize, maxBoxes }`。控制器按 `getBoundingClientRect()` 取视口坐标、裁剪到视口，输出 `missed` 列表。

### 5.3 masked/report.json 结构

```json
{
  "generatedAt": "2026-12-26T10:00:00.000Z",
  "viewport": { "w": 1600, "h": 1000 },
  "shots": {
    "04-peek-quick": {
      "vw": 1600,
      "vh": 1000,
      "imgW": 1600,
      "imgH": 1000,
      "count": 2,
      "boxes": 3,
      "missed": [],
      "items": [
        {
          "id": "N19",
          "n": 1,
          "label": "字段名",
          "rects": [{ "x": 236, "y": 8, "w": 48, "h": 19, "el": "strong.nowrap | 翻译" }],
          "missed": 0
        }
      ]
    }
  }
}
```

- `shots` 按条目 id 索引；`items[].id` 必须等于该条目下的 need id，`n` 等于该 need 的自动序号（同 shot 下按 id 数字升序），`rects` 为视口坐标的整数矩形。
- `missed` 可以是数组（控制器 `report.missed`）或数字；每个 item 的 `missed` 是未命中数量。
- 隐藏/不参与显示的条目不会出现在 report 里；已删除的 need 在 report 里残留会被 `check` 警告 `REPORT_STALE_ITEM`。
- 建议每轮/每张图重新执行 `apply` 并保存整个 `report.shots`，不要手工拼坐标。`generatedAt` 用于页面显示 report 时间。

---

## 6. 评论、回复与「需要处理」

### 6.1 评论数据（`comments.json`）

```json
{
  "comments": [
    {
      "id": "U-mabc123-xyz12",
      "entry": "C01-peek-head",
      "featureId": "F11",
      "body": "这里需要处理",
      "lines": [35, 39],
      "createdAt": "2026-12-26T10:00:00.000Z",
      "source": "user"
    },
    {
      "id": "R-mabc456-abcd1",
      "entry": "C01-peek-head",
      "featureId": "F11",
      "parentId": "U-mabc123-xyz12",
      "body": "补充要求",
      "createdAt": "2026-12-26T10:01:00.000Z",
      "source": "user"
    }
  ]
}
```

规则：

- 顶层直接评论 id 约定以 `U-` 开头；回复 id 约定以 `R-` 开头；必须唯一。
- `entry` 必须是有效条目 id；`body` 非空且不超过 8000 字；`lines` 只对 code 条目生效（`[start,end]`，须在行数内）；`featureId` 只对 compare 条目生效（须属于该条目 features）。
- 回复：`parentId` 指向**顶层用户评论**或 **AI need id**；只允许一层（回复的回复会被服务端拒绝）。回复可沿用父评论的 `featureId`；回复的 `entry` 应与父评论一致。
- 删除顶层用户评论会级联删除其全部回复；回复可单独删除。AI need 不在 `comments.json` 里，不可通过评论接口删除（改 `needs/<id>.json` 或删文件）。
- 直接评论可带 `marks`（图片/代码 mark）；回复不带 `lines`（服务端 `addComment` 对回复忽略 lines）。

### 6.2 待办状态（`state.json`）

```json
{
  "updatedAt": "2026-12-26T10:02:00.000Z",
  "statuses": { "N01": "todo", "U-mabc123-xyz12": "todo" }
}
```

- 只认值 `"todo"`；键只能是 AI need id 或顶层用户评论 id。回复的待办标在父评论上（回复时加 `--todo` 即标父评论）。
- 在评论/回复时勾选「同时标记需要处理」会自动写入；直接评论标记在自己，回复标记在父评论。
- 不能把 `state.json` 的键指向回复 id（`check` 报 `STATE_ON_REPLY`）；旧残留键会警告 `STATE_STALE`。

### 6.3 界面与 CLI 等价操作

| 操作 | 界面 | CLI |
| --- | --- | --- |
| 直接评论 | 右栏「直接评论」输入框，Enter 发表 | `nj-rw comment <ns> --entry <id> --body "..." [--feature F11] [--lines 35-39] [--todo]` |
| 回复评论/need | 卡片底部「回复」 | `nj-rw reply <ns> <父id> --body "..." [--todo]` |
| 删除评论/回复 | 评论卡删除 | `nj-rw rm-comment <ns> <评论id>` |
| 标记/取消需要处理 | 卡片「标记需要处理」 | `nj-rw todo <ns> <id> [on|off]` |
| 查看评论 | 右栏 | `nj-rw comments <ns> [--json]` |
| 导出需要处理 | 顶栏「导出需要处理（N）」 | `nj-rw export <ns>` |

HTTP API（前端使用；脚本也可直接调用，需先启动评审台）：

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/needs?ns=<ns>` | 返回 `{ns,namespaces,shots,needs,comments,statuses,reportAt}`（每次重扫目录） |
| POST | `/api/comments` | `{ns, entry, body, lines?, featureId?, parentId?, todo?}`；回复的回复返回 400 |
| DELETE | `/api/comments?ns=<ns>&id=<id>` | 删除用户评论/回复，级联并清标记 |
| POST | `/api/status` | `{ns, id, todo: true|false}` |
| POST | `/api/export` | `{ns, app, items}` → 写 `out/<ns>/selection-*.json` 与 `selection-latest.json` |
| GET | `/shots/<id>?ns=<ns>`、`/masked/<id>?ns=<ns>` | 读取 png |

---

## 7. 产出：导出包（selection）

触发方式：界面顶栏「导出需要处理（N）」或 CLI `nj-rw export <ns>`。每次导出写两份文件：

- `out/<ns>/selection-<UTC 时间戳>.json`（存档）
- `out/<ns>/selection-latest.json`（最新，给修复 Agent / 下游脚本）

顶层结构：

```json
{
  "exportedAt": "2026-12-26T10:05:00.000Z",
  "app": "nj-rw",
  "ns": "round-2",
  "total": 2,
  "items": []
}
```

`items[]` 只包含被标记为 `todo`（需要处理）的评论/AI need：

- **直接评论项**：`source:"user"`, `id`, `entry`, `shot`, `shotTitle`, `shotKind`, `featureId`（对比条目才有，否则 `null`）, `featureGroup`（对比模块条目才有，否则省略）, `kind:"comment"`, `title:"直接评论"`, `body`, `text`, `lines`, `createdAt`, `status:"todo"`, `replies:[{id, body, createdAt}]`, `marks:[{label, lines, target}]`。
- **AI 评审项**：`source:"ai"`, `id`, `n`, `entry`, `shot`, `shotTitle`, `shotKind`, `featureId`, `featureGroup`, `area`, `kind`（`feature|fix|polish|redesign`）, `priority`, `effort`, `title`, `problem`, `proposal`, `why`, `note:""`, `status:"todo"`, `replies`, `marks`。
- 顺序：按条目（`shots.json` 顺序）；每个条目内先直接评论（按 `createdAt` 升序），后 AI need（按 `n` 升序）。
- 回复只挂在被标记为 todo 的父评论/need 上；未标记父项的回复不单列。
- CLI `export` 默认先运行校验，有 errors 会拒绝写入（除非显式 `--force`）；没有任何 todo 时直接报错。
- 修复 Agent 的输入就是 `out/<ns>/selection-latest.json`；把它交给下一阶段即可，不需要手工整理。

---

## 8. 如何检查数据正确（`nj-rw check`）

### 8.1 用法与退出码

```bash
nj-rw check                 # 检查 data/ 下全部 namespace
nj-rw check <ns>            # 只检查一个
nj-rw check <ns> --json     # 机器可读：{ ok, strict, results: [{ ns, ok, counts, errors, warnings }] }
nj-rw check <ns> --strict   # warning 也视为失败（退出码 1）
```

- 退出码：`0` = 没有 error（且 `--strict` 下没有 warning）；`1` = 有 error / strict 下 warning / 操作错误。
- 每个 issue 结构：`{ level: "error"|"warn", code: "稳定错误码", where: "文件或条目定位", message: "说明" }`。
- 正确性标准：**`errors = 0`，并且每条 warning 都被人工确认或修复**。`nj-rw export` 在 errors 非零时默认拒绝写出。

### 8.2 检查项清单

| 范围 | error（硬错误） | warning（质量/完整性） |
| --- | --- | --- |
| namespace / meta | meta.json JSON 解析失败；shots.json 解析失败或形状非法 | meta 缺失、createdAt 非时间、title 非字符串 |
| 条目 / id | shots.json 重复 id；条目 id 含非法字符；图片条目无任何 png | 自动发现条目（未登记）、未知条目 kind |
| 图片 | PNG 无法解析；图片条目既无原图也无蒙版；缺少可用 report；report 缺该 shot；有报告时 PNG 尺寸与 report 声明不符；有 marks 的 need 在 report 中没有 items 映射；rect 非法 | 只有蒙版无原图；有 needs 但无蒙版；原图/蒙版尺寸不一致；非 1600×1000；report 视图尺寸不一致；item 序号 n 不符；need 的 marks 全未命中或部分 missed；report 有已不存在的 need（stale） |
| 代码 | 代码文件缺失/为空 | shots.json kind 与解析类型不一致 |
| 功能对比 | compare JSON 解析失败；`features` 为空；feature 非对象；feature 缺 id / id 重复；多仓库时 `right` 是单仓库对象 | 缺 group / name / question / takeaway；right 缺某仓库；right 引用未声明仓库；status 缺失/非标准；detail 缺失；声称 done/partial 却无 evidence；未声明 repos 时各 feature.right 键不一致 |
| AI need | need JSON 解析失败；不是对象；缺少 id；id 含非法字符；**文件名与 id 不一致**；id 重复；缺 shot / shot 未知；缺 title/problem/proposal；`featureId` 不在对应条目 features；marks 非数组/非对象；代码行号格式非法或越界 | 缺 why / area / kind / priority / effort，或枚举值不在约定集合；在非 compare 条目使用 featureId；在 compare 条目写 marks；image mark 缺 sel/text；featureGroup 被手写；mark 缺 label |
| 评论 comments.json | JSON 解析失败或形状非法；评论非对象；缺/重复 id；缺 entry 或 entry 未知；正文为空或超过 8000 字；parentId 非法/不存在；回复的回复；回复父评论不存在 | 顶层是数组（旧格式）；id 前缀不是 U-/R-；回复 entry 与父评论不一致；回复未沿用父 featureId；featureId 未知；lines 用在非代码条目；lines 格式/越界 |
| 状态 state.json | JSON 解析失败或形状非法；statuses 非对象；待办键指向回复 | 状态值不是 `"todo"`；待办键指向已不存在的 need/顶层评论（stale） |

### 8.3 常见错误码与修复

| 错误码 | 含义 | 修复 |
| --- | --- | --- |
| `SHOTS_PARSE` | shots.json 不是合法 JSON | 修复 JSON；不要留注释或尾逗号 |
| `ENTRY_DUPLICATE_ID` | 条目 id 重复 | 删除/重命名重复项，并更新 needs/comments 的引用 |
| `NEED_FILE_ID_MISMATCH` | `needs/<file>.json` 的 id 与文件名不一致 | 以 id 重命名文件（回复接口按 `needs/<id>.json` 查找） |
| `NEED_UNKNOWN_SHOT` | need.shot 不指向任何有效条目（常见于对比拆分了模块却写根 id） | 改为实际模块条目 id `ROOT__G01` 等 |
| `NEED_UNKNOWN_FEATURE` / `COMMENT_UNKNOWN_FEATURE` | featureId 不在该条目 features | 核对 compare 的 feature id 与当前模块分组 |
| `REPORT_NEED_MISSING` | 图片 need 有 marks 但 report 没有映射 | 重新注入 dom-mask-controller，用当前页面重新 `apply`、截图并更新 report |
| `REPORT_SIZE_MISMATCH` | report 的 imgW/imgH/vw/vh 与 PNG 实际尺寸不符 | 按 1600×1000 重新截图，或同步修正 report 与 PNG |
| `CODE_LINE_OUT_OF_RANGE` | need/comment 行号超出代码条目行数 | 核对代码节选实际行数，修正 marks 或代码节选 |
| `COMPARE_RIGHT_SHAPE` | 多仓库对比里 right 写成单仓库对象 | 改为按 `repos[].id` 的映射对象 |
| `COMMENT_PARENT_MISSING` | 回复的 parentId 不存在 | 先创建顶层评论/need，或修正 parentId |
| `REPLY_TO_REPLY` | 回复了回复 | 只允许一层：回复到顶层评论或 need |
| `STATE_ON_REPLY` | 待办标在回复 id 上 | 把标记移到父评论/need 上 |
| `STATE_STALE` | 待办键指向已删除对象 | 清理 state.json 中无关键 |

### 8.4 校验输出示例

```json
{
  "ok": true,
  "strict": false,
  "results": [
    {
      "ns": "round-2",
      "ok": true,
      "counts": {
        "entries": 23, "image": 0, "code": 23, "compare": 0, "compareModules": 0,
        "needs": 24, "comments": 0, "replies": 4, "todo": 4, "errors": 0, "warnings": 0
      },
      "errors": [],
      "warnings": []
    }
  ]
}
```

---

## 9. 评审一个其他项目的标准流程

### 9.1 最省事：直接拿提示词

```bash
# 在被评审项目目录或任意目录执行，<NJ_RW> 是 nj-rw 仓库路径
node <NJ_RW>/cli/nj-rw.mjs prompt producer --ns proj-a-r1 --project <目标项目目录>
```

把输出整段发给评审 Agent 即可：里面包含目标项目、nj-rw 根目录、CLI、数据目录、规范文件、强制第一步 `guide`、硬性规则、工作流与禁止事项。修复阶段用：

```bash
node <NJ_RW>/cli/nj-rw.mjs prompt consumer --ns proj-a-r1 --project <目标项目目录>
```

### 9.2 人工/脚本流程

1. **确定 root 与 ns**：`nj-rw where` 查看 data/out 位置；ns 用项目名 + 轮次，如 `proj-a-r1`。
2. **初始化**：`nj-rw init proj-a-r1 --title "proj-a 第 1 轮评审"`。
3. **准备材料**：
   - 图片：在 1600×1000 视口截图，按第 5 节注入 `scripts/dom-mask-controller.js`，保存 `masked/report.json`（按条目 id 汇总），用 `add image --shot ... --masked ...` 登记；或在登记后把 png 放到 `data/<ns>/shots/<id>.png` 与 `masked/<id>.png`。
   - 代码：`add code <ns> <id> <源文件> --title ... --note "来源：... Lx–y"`。
   - 功能对比：按第 3.4 节写 compare JSON → `add compare <ns> <id> <file> --split group`。
4. **写 AI 评审**：每条一个 `needs/Nxx.json`（字段见第 4 节）；可用 `add need <ns> <files...|->` 一次导入；图片 need 的 marks 必须与 report 对齐；代码 need 的行号不超过节选行数。
5. **校验**：`nj-rw check proj-a-r1`，修到 `errors=0`；逐条看 warning。发布前可跑 `--strict`。
6. **人工评审**：`nj-rw web`（或 `nj-rw serve` / `pnpm dev`）启动 `http://127.0.0.1:4400/`；`web` 会自动打开浏览器。切换轮次，看材料、评论/回复、标记「需要处理」。也可用 CLI 完成同样操作（第 6.3 节）。
7. **导出**：`nj-rw export proj-a-r1`（或界面按钮）；检查 `out/proj-a-r1/selection-latest.json`。
8. **修复阶段**：把 `prompt consumer` 输出或 `selection-latest.json` 交给修复 Agent；修复 Agent 只改目标项目，不改 nj-rw 数据。
9. **下一轮**：新建 `proj-a-r2`，重复以上步骤；不要复用旧 namespace 的 comments/state 来装新一轮数据。

### 9.3 文件命名约定（建议）

- 条目 id：图片 `00-home`、`04-peek-quick`；代码 `C01-<slug>`；对比 `CMP-<project>-refs`。
- AI need：`N01`、`N02`… 或按条目 `N01` 连续编号；文件名 `N01.json`。
- 代码材料：`code/<slug>.<ext>`，不超过 400 KB；只放评审点相关的节选，`note` 写清来源文件与行号。
- 对比材料：`compare/<project>-vs-refs.json`。
- 每轮在 `meta.json` 写明确标题与 `createdAt`。

---

## 10. CLI 完整参考

### 10.1 为什么不是 Next.js 的 `create-*` 组件

- Next.js 的 `create-next-app` 是**创建 Next.js 应用脚手架**的 CLI，`next dev/build/start` 是应用生命周期 CLI；它们不会为某个业务工具生成自己的业务 CLI。
- 业务 CLI 可以用 Node.js 直接写（本项目采用：Node 内置 `node:util` 风格参数解析 + ESM，**零额外依赖**，源码在 `cli/nj-rw.mjs`、`cli/validate.mjs`、`cli/prompts.mjs`）；如果以后要更复杂的命令框架，可评估 Commander.js、citty、cac、yargs、oclif 等 npm 包，但不是必需。
- 本 CLI 通过 `package.json` 的 `"bin": { "nj-rw": "./cli/nj-rw.mjs" }` 暴露；不安装也可以从任意目录用 `node <NJ_RW>/cli/nj-rw.mjs <命令>` 运行。默认自动定位 nj-rw 工具根目录；评审数据写在生效的评审根目录 `<STORE>`（默认 `<NJ_RW>/data`，设置页可改为任意绝对路径，与执行命令时的 cwd 无关）。
- 若想直接输入 `nj-rw`：在 `<NJ_RW>` 执行 `npm link`（或 `pnpm link --global`）一次即可；在 nj-rw 仓库内也可用 `pnpm nj-rw <命令>`。

### 10.2 命令表

| 命令 | 说明 |
| --- | --- |
| `nj-rw guide [--path]` | 打印本规范；`--path` 只打印 GUIDE.md 的路径 |
| `nj-rw where [--json]` | 打印工具根、CLI、GUIDE、`reviewRoot`（及来源）、`settingsFile`、`dataDir`、`outDir`、各 namespace 路径与计数 |
| `nj-rw prompt [role] [--ns <ns>] [--project <dir>] [--json]` | 输出内置提示词；role=`producer`（默认）/`consumer`/`all`/`list` |
| `nj-rw init <ns> [--title <标题>] [--created-at <ISO>]` | 创建轮次骨架（幂等：不删除已有数据） |
| `nj-rw add image <ns> <id> [--title] [--area] [--note] [--shot png] [--masked png] [--replace]` | 登记图片条目并拷入 png（至少一张） |
| `nj-rw add code <ns> <id> <file> [--title] [--area] [--note] [--language] [--as <rel>] [--replace]` | 拷入代码并登记（<=400 KB） |
| `nj-rw add compare <ns> <id> <file.json> [--title] [--area] [--note] [--split group|none] [--overview] [--replace]` | 校验并拷入对比 JSON、登记条目 |
| `nj-rw add need <ns> <file...\|-> [--replace]` | 预检并写入 `needs/<id>.json`；支持 JSON 数组与 stdin |
| `nj-rw check [ns] [--json] [--strict]` | 校验；省略 ns 检查全部 |
| `nj-rw list [ns] [--json]` | 摘要：namespace、条目、need、评论、待办 |
| `nj-rw comments <ns> [--json]` | 列出 AI need、直接评论、回复与待办 |
| `nj-rw comment <ns> --entry <id> --body ... [--body-file <f\|->] [--feature F11] [--lines 35-39] [--todo]` | 新增直接评论（可带功能点/行范围/标记） |
| `nj-rw reply <ns> <父id> --body ... [--body-file <f\|->] [--todo]` | 回复顶层评论或 need（一层）；自动继承 entry/featureId |
| `nj-rw rm-comment <ns> <id>` | 删除用户评论/回复（顶层评论级联回复） |
| `nj-rw todo <ns> <need或顶层评论id> [on\|off]` | 标记/取消「需要处理」 |
| `nj-rw export <ns> [--force] [--json]` | 生成 selection 导出；默认校验不通过拒绝 |
| `nj-rw web [--port 4400] [--prod] [--no-open]` | 一键启动评审台（默认 `next dev`，始终当前仓库最新源码）并自动打开浏览器 |
| `nj-rw serve [--port 4400] [--prod] [--open]` | 只启动评审台，不默认打开浏览器；`--prod` 需要已有 `.next` 构建 |
| `nj-rw shim status [--json]` | 查看开发版快捷命令是否已安装、指向哪个仓库、是否在 PATH |
| `nj-rw shim install` | 在 `~/.local/bin` 写入 `nj-rw` 启动脚本（Windows 为 `nj-rw.cmd`）并确保目录在用户 PATH |
| `nj-rw shim uninstall` | 移除快捷命令（不改 PATH、不动评审数据） |

通用选项：`--root <dir>`（或环境变量 `NJ_RW_ROOT`）指定 nj-rw 仓库根；`--help` / `-h`；`--json` 仅用于支持的命令。源文件路径（`--shot`、`--masked`、`<file>`、`--body-file`、`--project`）相对**执行命令时的 cwd**；`--as` 相对 `data/<ns>/code|compare/`。

### 10.3 本机开发版快捷命令（shim）与快速启动

目标：在任意目录输入 `nj-rw ...` 就能直接运行**当前仓库里的最新代码**，不需要每次 build，也不用到 npm 全局包目录找旧版本。

```bash
node <NJ_RW>/cli/nj-rw.mjs shim install
# 之后任意目录（Windows cmd / PowerShell）：
nj-rw where
nj-rw web                         # 启动 next dev 并打开 http://127.0.0.1:4400/
nj-rw prompt producer --ns proj-a-r1 --project <目标项目>
```

- shim 位置：`~/.local/bin/nj-rw.cmd`（Linux/macOS 为 `~/.local/bin/nj-rw`）；内容就是 `node "<NJ_RW>/cli/nj-rw.mjs" %*`，因此每次执行都读取仓库里的最新源码（CLI 改动立即生效，Next 用 `next dev` 实时编译页面）。
- `shim install` 会检查 `~/.local/bin` 是否在用户 PATH 中，不在则追加到 Windows 用户 PATH（`HKCU\Environment\Path`）；新开终端生效。当前这台机器的用户 PATH 已包含 `C:\Users\zhlx\.local\bin`。
- `nj-rw shim status` 可确认 shim 指向的仓库是否正确；`shim uninstall` 只删跳板文件，不动 PATH 与评审数据。
- 不想装 shim 时，也可以总是用 `node <NJ_RW>/cli/nj-rw.mjs <命令>`，或直接在 `<NJ_RW>` 里 `pnpm nj-rw <命令>`。
- `nj-rw web` 默认开发模式（最新源码）；`nj-rw web --prod` 读取 `.next` 构建产物，构建前先 `pnpm build`（或直接 `pnpm start`）。启动时默认只绑定 `127.0.0.1`。
- 评审根目录（设置页 `/settings`，API `/api/settings`）：页面右上角「设置」可指定任意绝对路径作为 `<STORE>`，自动创建 `data/` 与 `out/`；点击「校验」只读检查路径/权限与发现的轮次，点击「保存并应用」写入 `~/.nj-rw/settings.json` 并立即生效（`lib/paths.js` 每次动态读取设置，不缓存旧目录）；「恢复默认」清除 `reviewRoot` 但保留最近目录，不移动/删除任何数据。生效优先级：`NJ_RW_HOME` > `settings.json` > 默认（仓库根 / 安装版 `~/.nj-rw`）。因此从 `D:\a_other\毕业论文格式工具包` 之类任意目录运行 `nj-rw serve`，识别的都是同一个 `<STORE>`，与启动 cwd 无关。
- npm 发布准备：`package.json` 已声明 `"bin": { "nj-rw": "./cli/nj-rw.mjs" }` 与 `files` 白名单（不含 `data/`、`out/`、日志）；`next.config.mjs` 已加 `transpilePackages: ["nj-rw"]` 与显式 `@` alias，保证包位于 `node_modules/nj-rw` 时 SWC 与路径别名仍可用。
- 安装版数据位置：默认仓库内开发运行是 `<NJ_RW>/data` 与 `<NJ_RW>/out`；通过 npm / Release 安装（包路径含 `node_modules`）时默认改用 `~/.nj-rw/data` 与 `~/.nj-rw/out`，不写进会被覆盖的包目录。查看 `nj-rw where` 的真实生效路径。CLI 与服务端都实时读取 `~/.nj-rw/settings.json` 的 `reviewRoot`（设置页写入）；`NJ_RW_HOME` 仅作显式覆盖，`nj-rw serve/web` 不再自动注入它。
- 发布到 npm 需要先登录 npmjs 账号：`npm login --registry=https://registry.npmjs.org/`，然后 `npm publish --access public --registry=https://registry.npmjs.org/`（本机默认 registry 是 npmmirror，不能发布，必须显式指定 npmjs）。当前这台机器的 `.npmrc` 里已有 npm token 但已失效（whoami 返回 401），重新登录前无法发布；未登录时可以从 GitHub Release 的 npm tarball 安装：`npm i -g https://github.com/ZHLX2005/nj-rw/releases/download/v0.1.0/nj-rw-0.1.0.tgz`。语言平台（npm）与本地开发 shim 是两条独立通道：开发时用 shim 始终指向本地最新代码，发布包给外部用户。

### 10.4 给其他 Agent 的最短话术

如果只能发一句话：

```
你在评审 <目标项目>。先运行 `node <NJ_RW>/cli/nj-rw.mjs prompt producer --ns <ns> --project <目标项目>`，并严格按输出执行（它会要求你先运行 `node <NJ_RW>/cli/nj-rw.mjs guide`）。
```

修复阶段：

```
请读取 `<NJ_RW>/out/<ns>/selection-latest.json`（或运行 `node <NJ_RW>/cli/nj-rw.mjs prompt consumer --ns <ns> --project <目标项目>` 获取完整指令），逐项在目标项目中落实修改。
```

---

## 11. 常见坑与边界

- **`needs/` 文件名 = id**：回复接口通过 `needs/<parentId>.json` 查找被回复的 AI 评审；两者不一致时回复失败，`check` 报 `NEED_FILE_ID_MISMATCH`。
- **对比拆分后的条目 id**：页面上一个模块一个条目；写 need 时 `shot` 用 `ROOT__G01` 这类 id，不要用根 id（根 id 只在 `split:"none"` 或 `overview:true` 时存在）。
- **featureId 只在 compare 条目有效**；在 code/image 条目的评论或 need 写 featureId 会被忽略并警告。
- **图片 needs 与 report 的 id/n 必须逐项对齐**：n 是服务端按同一条目 need id 数字排序算出来的；手工写 `n` 没用，report 里 n 要与自动序号一致（不一致是 warning，可能导致角标序号与卡片序号对不上）。
- **截图与 report 必须同一次测量**：页面改版后 DOM rect 变化，旧 report 与旧截图都需重拍；不要只更新 needs 不改 report。
- **`state.json` 只认 `"todo"`**；在 UI 里标记是点选，不是写入任意字符串。
- **不要删除 `data/` 里不认识的目录**：其他轮次的数据可能属于用户；CLI 的 `init` 与 `add` 都不会清理数据（`--replace` 只覆盖指定 id/文件）。
- **CLI 不负责自动截图与生成 DOM 蒙版**：截图与注入 `scripts/dom-mask-controller.js` 由浏览器/Agent 完成，CLI 负责登记、拷贝、校验、写入评审与导出。
- **本仓库默认忽略 `data/`、`out/`、日志**：如果要把某轮评审数据纳入版本管理，需要单独打包/备份，不要依赖 git。
- **无数据库，配置仅一份 `~/.nj-rw/settings.json`**：评审状态都在 `<STORE>/data/<ns>/` 的 JSON 文件里，可离线编辑；编辑后必须跑 `nj-rw check`。页面每 2.5s 做条件轮询（带 ETag，目录未变时服务端返回 304 且命中内存缓存，不重读代码/JSON），标签页隐藏时暂停轮询，切回时立刻刷新一次。
- **路径优先级**：`NJ_RW_HOME` 环境变量会覆盖设置页保存的目录（设置页会提示）；如果觉得设置不生效，先运行 `nj-rw where` 看 `storageSource` 是 `env` 还是 `settings`。

---

## 12. 相关源码位置（核对规则用）

- `lib/data.js`：自动发现、namespace、条目拆分、need 序号 n 计算、report 归一化；目录快照缓存 + ETag、代码/对比文件并行读取。
- `lib/model.js`：行号/行范围归一化。
- `lib/store.js`：评论/回复/待办写入与并发排队。
- `lib/paths.js`：评审根目录解析（`NJ_RW_HOME` > `settings.json` > 默认）、配置读写缓存、namespace 合法性与路径安全。
- `lib/settings.js`：设置页的目录预检、保存（自动建 `data/`、`out/`）、恢复默认与最近目录。
- `components/SettingsApp.jsx`、`app/settings/page.jsx`、`app/api/settings/route.js`：设置页及其接口。
- `components/CompareScene.jsx`：对比状态别名、仓库推导、right cell 取值、功能模块切换。
- `components/ReviewApp.jsx`：评论/回复/待办交互、`doExport` 的 selection payload 结构、图片/代码高亮、条件轮询（304 跳过重建）。
- `app/api/*/route.js`：HTTP 接口（`api/needs` 返回 ETag/cache-control）。
- `scripts/dom-mask-controller.js`：注入式 DOM 蒙版控制器（v1.1.0）。
- `cli/nj-rw.mjs`、`cli/validate.mjs`、`cli/prompts.mjs`：本规范对应的 CLI 实现与提示词模板。