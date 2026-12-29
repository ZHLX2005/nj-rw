# nj-rw · Next.js Review 评审台（v0.52 · 多轮次 / 图片 + 代码 + 功能对比 / 功能模块条目与按功能点评论）

nj-rw 是一个基于 Next.js 的通用本地评审工作台（nextjs-review），采用控制反转（IoC）的数据驱动方式：评审对象、轮次、条目、材料与评论都由外部 `data/<ns>/` 注入，工具本身不内置任何被评审项目的名称、业务规则或内部编码。
本工具支持按轮次组织评价材料（截图 / 代码 / 功能对比），提供左右功能清单对比、按功能点评论与「需要处理」标记导出；换一套 `data/` 即可复用于任意项目评审。
截图上的蓝框 + 数字角标由 `scripts/dom-mask-controller.js` 注入真实页面、按 DOM 现场测量生成；评审台负责「条目 → 评价材料（截图 / 代码 / 功能对比）→ 评论与标记」。

> 仓库默认不包含 `data/`（评审数据）、`out/`（导出结果）、日志与构建产物；本地运行时按下方「数据目录」放回 `data/<ns>/` 即可。

## 运行

```bash
pnpm install
pnpm dev            # next dev -p 4400  →  http://127.0.0.1:4400/
node cli/nj-rw.mjs web   # 等价启动并自动打开浏览器
```

## 规范与 CLI（给其他 Agent 用）

完整规则、数据契约与检查口径见 [`GUIDE.md`](./GUIDE.md)。CLI 不依赖第三方包（Node >= 20），内置了规则、提示词与本机路径，交给其他 Agent 时只需要给它一条 `prompt` 输出，不需要来回复制规则。

```bash
node cli/nj-rw.mjs guide        # 打印完整评审规范
node cli/nj-rw.mjs where        # 查看数据 / 导出 / 各 namespace 的绝对路径与计数
node cli/nj-rw.mjs prompt producer --ns <ns> --project <目标项目目录>
node cli/nj-rw.mjs prompt consumer --ns <ns> --project <目标项目目录>
node cli/nj-rw.mjs check        # 校验全部 namespace：结构、PNG 尺寸、行号、评论父级、待办、导出
node cli/nj-rw.mjs shim install # 在本机 ~/.local/bin 安装开发版快捷命令，之后任意目录可直接 nj-rw ...
```

安装方式（任选其一）：

```bash
# 从 GitHub Release 的 npm tarball 安装（发布到 npm registry 之前可用；发布后改成 npm i -g nj-rw）
npm i -g https://github.com/ZHLX2005/nj-rw/releases/download/v0.1.0/nj-rw-0.1.0.tgz
node cli/nj-rw.mjs shim install    # 开发版：始终指向当前仓库最新源码
```

评审数据与导出都位于**评审根目录** `<STORE>` 下（`<STORE>/data/<ns>/` 与 `<STORE>/out/<ns>/`），不再与启动命令的 cwd 绑定。解析优先级（CLI、Web 页面、API、导出共用）：`NJ_RW_HOME` 环境变量 > `~/.nj-rw/settings.json` 的 `reviewRoot` > 默认目录（仓库内开发 = `<repo>`；通过 npm / GitHub Release 安装、包位于 `node_modules` 下 = `~/.nj-rw`）。

运行 `nj-rw serve` / `nj-rw web` 后，打开页面右上角「设置」（`/settings`）可填写任意绝对路径作为评审根目录：支持只读校验、保存并即时生效（无需重启）、恢复默认与最近目录；保存时会自动创建 `<STORE>/data` 与 `<STORE>/out`。`nj-rw where` 会列出当前 `reviewRoot` 及其来源、`settings.json` 路径、`dataDir` 与 `outDir`。因此无论终端在哪个目录启动，识别的都是同一个 `<STORE>`；cwd 只影响 `add` / `prompt --project` 等命令的源文件相对路径。

发布到 npm registry（需先登录 npmjs；本机默认 registry 为 npmmirror，需显式指定）：

```bash
npm login --registry=https://registry.npmjs.org/
npm publish --access public --registry=https://registry.npmjs.org/
```

`prompt producer` 会生成可直接发给生产 Agent 的完整提示词：包含目标项目、nj-rw 根目录、数据/导出路径、必须第一步运行的 `guide` 命令、三类材料写法、校验命令与禁止事项。`prompt consumer` 读取 `out/<ns>/selection-latest.json` 并指导修复 Agent 逐项处理。

## 页面怎么用

- **顶栏**
  - **轮次（左上角）**：切换 `data/<ns>/` 目录，每个 namespace 代表一轮评审（当前 `round-1`）；选择会记在浏览器里，新开一轮刷新后自动出现。
  - 搜索：跨当前条目的 AI 评论 + 我的直接评论（含回复正文），匹配编号 / 标题 / 问题 / 建议 / 评论与回复内容 / 代码行号。
  - **筛选**：`全部` / `未标记` / `需要处理`（按当前条目计数）。
  - **导出需要处理（N）**：POST `/api/export` → 写 `out/<ns>/selection-<时间>.json` 和 `out/<ns>/selection-latest.json`，弹窗可下载 / 复制 JSON。
  - **自动发现**：前端每 2.5s 条件轮询 `/api/needs?ns=<ns>`（带 ETag；目录未变时服务端返回 304 且命中内存缓存，不重读代码与 JSON；标签页隐藏时暂停轮询）；往 `data/<ns>/` 写文件，页面自己更新。
  - **设置**：进入 `/settings` 查看与切换评审根目录（当前根目录同时显示在左栏底部与「设置」按钮 tooltip）。
- **左：条目列表**
  - 来源 `shots.json` 的顺序；每项标 `图` / `代码` / `对比` 类型、评论总数、`需N`（已标记需要处理的数量）、搜索命中数。
  - 没有蒙版的图片标「无蒙版」；点条目切换中间材料。
- **中：评价材料**
  - **图片条目**：`DOM 蒙版` / `原图` / `对照`（左原图右蒙版，可拖图或滑杆）；灯箱。
    - 悬停右侧评论卡（AI 评论或我的评论）→ 图上橙色虚线框出对应 DOM 矩形；点卡片左上角蓝色序号固定高亮。
    - 蒙版图已裁到内容区 **1600×1000**（与 `report.json` 的 `vw/vh` 一致）；若未来截图带空白边，`report.imgW/imgH` 大于 `vw/vh` 时前端会自动把高亮限制在左上内容区。
  - **代码条目**：只读代码阅读器（行号 + 横向滚动，最高 `calc(100vh - 315px)`）。
    - 点行号选一行，`Shift` + 点行号扩展选区；`×` 取消。写评论时可带行范围（`L35–39`）。
    - 悬停右侧 AI / 我的评论 → 代码里橙色高亮对应行；点固定序号会把第一处高亮行滚进视野。
  - **功能对比条目（view 场景：左右功能清单对比）**：用于功能调研；一个「功能模块（features[].group）」就是一个独立条目。
    - `split: "group"`（默认对多分组 compare 生效）时，每个 `features[].group`（功能模块）各拆成一个独立条目，模块数量由数据决定；左栏独立显示、评论与待办也按模块隔离。
    - 每个模块条目内，每个功能项是一行「左侧本工程 × 右侧参考仓库」对照，带状态徽标（已实现 / 部分实现 / 未实现 / 未见说明 / 不适用）、实现说明、证据位置与「可借鉴」结论。
    - 顶部模块切换条（与左栏条目等价）可在各功能模块之间跳转；顶部工具栏可切换右侧参考仓库（全部参考 / 单个仓库）并勾选「只看状态有差异」；摘要卡展示当前模块两侧状态计数与单仓覆盖条。
    - **按功能点评论**：每个功能卡右上角有「评论」按钮（如 F11），点击或在右栏「评论对象」里选择 F11 后，评论与「需要处理」标记会落盘到 `featureId: "F11"`；右栏列表只显示该功能点的评论，切换「整个模块」则看模块下全部评论。评论 / 回复 / 导出逻辑与其他条目一致。
    - 右侧仓库名可点击，快速切到「VoiceChat × 该仓库」的纯左右两栏；切换模块时右侧仓库选择保持。
    - 当前案例：`data/feature-research/`（VoiceChat × AI 组 5 个参考仓库：MiniSkydive / Freefall / Opensky / DeskDive / skyphone）。
- **右：评论**
  - 顶部 **直接评论** 输入框：Enter 发表、Shift+Enter 换行；默认勾选「同时标记需要处理」，可取消；点行号选中的代码行会随评论落盘（`lines: [start, end]`）。
  - 评论流 = 我的直接评论（绿色「我」badge，最新在上）+ AI 评审条目（蓝色数字 badge，数字 = 图上角标 / 代码评论序号）。
  - 每条评论只有一个操作：`标记需要处理` / `✓ 需要处理`（再点取消）——取代原来的「真需求 / 不是」判定。
  - **针对具体评论的回复**：AI 评审卡和我的直接评论卡底部都有 `回复` 按钮（已有回复时显示 `回复 N`），点开在该卡片下方展开线程 + 行内回复框；Enter 发表、Shift+Enter 换行；默认勾选「同时标记需要处理」（标记落在父评论上，可取消）。回复仅支持一层（回复的回复由服务端拒绝），可单独删除；删除顶层评论会级联删掉它的所有回复。导出时每条需要处理项带上 `replies: [{id, body, createdAt}]`。
  - 我的评论可删除；AI 评论不可删（改 `data/<ns>/needs/*.json` 或删文件）。
  - 评论与标记落盘在 `data/<ns>/comments.json`、`data/<ns>/state.json`，回复也在同一份 `comments.json` 里（`parentId` 指向父评论），刷新 / 换浏览器都在。

## 数据目录（全部自动发现）

所有路径相对生效的**评审根目录** `<STORE>`（默认 `<repo>`；设置页 `/settings` 可改；`nj-rw where` 查看）：

```
<STORE>/data/
  round-1/                     一个 namespace = 一轮评审
    meta.json                  可选：{ "title": "第 1 轮 · …", "createdAt": "ISO" }
    shots.json                 条目登记表 {shots:[…]}（数组也可以）：图片 or 代码
    needs/N19.json             AI 评审评论（每个文件一条）；同一条目内按 id 数字升序 = 角标 1,2,3…
    shots/<id>.png             原图（1600×1000，裁到视口内容区）
    masked/<id>.png            带 DOM 蒙版的截图（1600×1000）
    masked/report.json         截图脚本写出的映射：每 shot 的 vw/vh/imgW/imgH + 每序号 rects[{x,y,w,h,el}]
    code/<file>                代码材料（由 shots.json 的 file 引用；未登记的文件也会自动成为条目）
    compare/<file>.json        功能对比材料（一个功能模块 = 一个条目；未登记也会自动按模块拆成「对比」条目）
    comments.json              评论与回复 { comments: [{ id, entry, featureId?, body, lines?, createdAt, parentId? }] }
                               · 顶层直接评论 id 以 U- 开头（source: "user"）
                               · 功能对比模块条目里的评论带 featureId（如 "F11"），右栏按功能点过滤
                               · 回复 id 以 R- 开头，parentId 指向顶层评论 id 或 AI 评审 need id（source: "reply"，仅一层）
    state.json                 「需要处理」标记 { updatedAt, statuses: { "<顶层评论 id>": "todo" } }（回复的 todo 标在父评论上）
  round-2/                     下一轮：新建目录放同样结构，顶栏左上角自动出现
<STORE>/out/
  <ns>/selection-*.json        导出的「需要处理」条目（selection-latest.json 为最新）
```

> 默认打开「最近创建」的 namespace（`meta.createdAt`，没有则看目录 mtime）；浏览器记住上次切到的轮次。

### `shots.json` 条目

```json
{
  "shots": [
    {
      "id": "04-peek-quick",
      "area": "次层 · peek",
      "title": "次层 · 整页 peek（quick 字段 翻译）",
      "note": "…"
    },
    {
      "id": "C01-peek-head",
      "kind": "code",
      "area": "代码 · Peek 头部",
      "title": "关键代码 · Peek 头部功能栏（52px 双层）",
      "note": "来源：… L323–384（节选）",
      "file": "code/peek-header.tsx",
      "language": "tsx"
    },
    {
      "id": "CMP-voicechat-refs",
      "kind": "compare",
      "area": "功能调研 · 左右功能清单对比",
      "title": "功能调研 · VoiceChat × AI 组 5 个参考仓库",
      "note": "…",
      "file": "compare/voicechat-vs-refs.json",
      "split": "group"
    }
  ]
}
```

- 图片条目：`kind` 省略或 `"image"`，id 对应 `shots/<id>.png` / `masked/<id>.png`。
- 代码条目：`kind: "code"`，`file` 相对 `data/<ns>/`（推荐 `code/…`）或只写相对 `code/` 的文件名；也可用 `code` 内联一段文本（此时不建文件）。
- 功能对比条目：`kind: "compare"`，`file` 指向 `compare/…json`；也可在条目里直接内联 `compare: { … }`（结构同下）。`data/<ns>/compare/*.json` 里没有登记的 JSON 也会自动成为对比条目。
- **功能对比拆分粒度**：`split: "group"`（默认：`features` 有多个 `group` 时按功能模块拆成独立条目；单 group 时可显式写 `"split": "group"`）→ 每个 module 一个条目，共享同一份 compare 文件但只包含该组 features；`split: "none"` / `false` / `single: true` 保持为一个大条目；`overview: true` 可额外保留一个总览条目（默认只保留模块条目）。条目 id 形如 `CMP-voicechat-refs__G03`，`moduleGroup` 为模块名、`featureTotal` 为模块内功能数。
- 没有在 `shots.json` 登记的 `code/` 文件、`compare/` JSON、没有登记的 png，也会按名字自动成为条目。

### 功能对比 JSON（`compare/*.json`）

```json
{
  "title": "功能调研 · …",
  "left": { "name": "本工程", "subtitle": "…", "meta": ["…"] },
  "right": { "name": "参考仓库", "subtitle": "…" },
  "repos": [
    { "id": "repo-a", "name": "Repo A", "tag": "一句话定位", "url": "…", "ref": "ref_…" }
  ],
  "insights": ["调研结论摘要 1", "…"],
  "features": [
    {
      "id": "F01",
      "group": "语音与交互",
      "name": "免提常听",
      "question": "不喊唤醒词也能持续监听？",
      "left": { "status": "done", "detail": "…", "evidence": "src/…" },
      "right": {
        "repo-a": { "status": "partial", "detail": "…", "evidence": "…" },
        "repo-b": { "status": "none", "detail": "…" }
      },
      "takeaway": "可借鉴的点"
    }
  ]
}
```

- `status` 支持 `done` / `partial` / `none` / `unknown` / `na`（也兼容 `yes`、`limited`、`no`、`n/a` 等别名）；无法识别的状态文本会原样显示为灰色徽标。
- 右侧 `right` 既支持按 `repos[].id` 的映射，也支持单仓库对象 `{ status, detail, evidence }` 或数组 `[{ repo, status, detail }]`，不写 `repos` 时会自动从首条 feature 推导。
- `evidence` 可为字符串或字符串数组，页面以等宽小标签展示。
- 评论接口：`POST /api/comments` 支持额外字段 `featureId`（功能点 id，如 `"F11"`）；回复会沿用父评论的 `featureId`。同一模块条目的评论按 `featureId` 在右栏隔离显示，未带 `featureId` 的评论属于整个模块；导出时也会带上 `featureId` 与 `featureGroup`。

### AI 评审 JSON（`needs/*.json`）

```json
{
  "id": "N19",
  "shot": "04-peek-quick",        // 条目 id（代码或图片）
  "area": "次层 · Peek",
  "kind": "redesign",             // feature | fix | polish | redesign
  "priority": "P0",               // P0 | P1 | P2
  "effort": "S",                  // S | M | L
  "title": "…",
  "problem": "…",
  "proposal": "…",
  "why": "…",
  "marks": [
    { "label": "字段名「翻译」", "sel": ".peek-head strong.nowrap" },
    { "label": "模糊文本", "text": "38 个字段", "exact": true, "scope": ".peek-head" }
  ]
}
```

- 图片 marks：`sel`（CSS；`nth` 可负索引、`all:true` 取全部）或 `text`（默认包含、`exact:true` 完全相等），外加 `scope` / `closest` / `nth` / `all` / 微调 `dx/dy/dw/dh/pad`。由 `scripts/dom-mask-controller.js` 在真实页面现场测量。
- 代码 marks：用行号，例如 `{ "label": "历史按钮", "lines": [35, 39] }` 或 `{ "label": "…", "line": 12 }`（也支持 `startLine` / `endLine`）；不写行号则视为针对整段代码。
- 代码评论不参与 DOM 蒙版截图；`n` 不用写，由服务端按同一条目内 id 数字升序自动生成。

### 直接评论 / 回复 & 状态 API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/needs?ns=round-1` | 重扫目录返回 `{ns, namespaces, shots, needs, comments, statuses, reportAt}`；`comments` 含顶层评论与回复（回复带 `parentId`、`source:"reply"`；功能对比评论带 `featureId`）；`shots[]` 含 `kind: "image" | "code" | "compare"`，对比模块条目带 `compare`、`compareView: "module"`、`moduleGroup`、`featureTotal` |
| POST | `/api/comments` | `{ns, entry, body, lines?: [start,end], todo?: true}` → 新增直接评论；`{ns, entry, body, parentId, todo?: true}` → 回复具体评论（`parentId` = 顶层评论 id 或 AI need id；`todo:true` 标在父评论上）；回复的回复返回 400 |
| DELETE | `/api/comments?ns=…&id=…` | 删除自己的评论 / 回复并清掉标记；删除顶层评论会级联删除它的回复，返回 `{remaining, statuses, removedReplies}` |
| POST | `/api/status` | `{ns, id, todo: true/false}` → 标记 / 取消「需要处理」 |
| POST | `/api/export` | `{ns, app, items}` → 写 `out/<ns>/selection-*.json` |
| GET | `/shots/<id>?ns=…`、`/masked/<id>?ns=…` | 按 namespace 读 png |

## 截图 / 蒙版约定

- 截图必须与 `report.json` 的 `viewport` 一致：当前 `1600×1000`（CSS px）。截图脚本若导出了比视口大的画布（例如 1778×1111 带空白边），需要裁到左上 `1600×1000`，否则蓝框、橙框都会偏到空白区。
- `report.shots[<id>]` 记录：`vw/vh`（DOM 坐标系）、`imgW/imgH`（png 尺寸）、`items:[{id, n, rects:[{x,y,w,h,el}], missed}]`。
- 前端高亮规则：`rect.x / vw * 100%` 相对内容区；若 `imgW > vw` 或 `imgH > vh`，overlay 会缩到左上 `vw/imgW × vh/imgH` 内容区，作为未裁剪截图的兜底。
- 蒙版控制器用法见 `scripts/dom-mask-controller.js` 顶部注释：`window.__rwMask.apply([{id,n,items:[…]}])` → 返回 `{count,boxes,missed,items}`；`clear()` 清除。

## 关键文件

- `app/page.jsx` / `app/layout.jsx` / `app/globals.css` —— 页面骨架与样式
- `components/ReviewApp.jsx` —— 评审台全部交互（客户端组件）
- `lib/data.js` —— `loadReviewData(ns)`：扫 namespace 下 needs / shots.json / png / report / code / compare / comments / state，分配序号 n、汇总映射；目录快照缓存 + ETag/304，代码/对比文件并行读取
- `components/CompareScene.jsx` —— 功能对比场景（功能模块条目切换、右侧参考仓库切换、状态摘要、按功能点评论入口与目标高亮）
- `lib/store.js` —— 评论与状态落盘（按文件排队写，避免并发写乱）
- `lib/paths.js` / `lib/settings.js` —— 评审根目录解析（`NJ_RW_HOME` > `settings.json` > 默认）、设置预检/保存/恢复与路径安全；`lib/model.js` 行号与 mark 归一化
- `lib/runtime-fs.js` —— 运行时用户数据文件读写封装（避开 Next 构建期静态追踪对用户目录的误扫描）
- `app/settings/page.jsx` / `components/SettingsApp.jsx` / `app/api/settings/route.js` —— 设置页、设置接口（GET 可带 `?path=` 只读预检、PUT 保存、DELETE 恢复默认）
- `app/api/needs/route.js`（ETag/304）、`app/api/comments/route.js`、`app/api/status/route.js`、`app/api/export/route.js`
- `app/shots/[name]/route.js`、`app/masked/[name]/route.js`
- `scripts/dom-mask-controller.js` —— 注入式 DOM 蒙版控制器（v1.1.0）