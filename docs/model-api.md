# ModelSell CLI 模型调用指南

本文适用于 0.8.0。请将 `MODEL_ID`、`TASK_ID`、`REQUEST_ID` 等占位符替换为实际值。
调用模型时，`run` 和 `decide` 省略 `--dry-run` 会提交请求，可能产生费用。预览可以读取目录、授权信息和指定的 JSON 输入文件，返回 `submit: false` 时不会提交生成或决策。

`modelsell agent` 显示接入计划，指定 `--install` 才会注册客户端工具。单独运行 `modelsell`、`modelsell configure` 或 `modelsell config` 会进入模型供应商配置流程。

## 安装

独立程序和安装脚本见 [GitHub Releases](https://github.com/modelsell/modelsell-cli/releases/latest)。
也可用 npm 安装：

```sh
npm install -g modelsell-cli
modelsell --version
```

`modelsell upgrade --check --json` 匿名查询 npm 的稳定版本，列出当前安装、PATH 中的候选路径和更新建议。它只做检查，不会替换程序。

### 从源码安装

需要 Node.js 18+。从本仓库安装：

```sh
npm install
npm link
modelsell --version
```

也可直接运行 `node bin/modelsell.js`，或使用 `npm run build` 生成的独立程序。
生成独立程序后，运行 `npm run package:release` 可在 `dist/` 中生成发布包。打包文件可以通过 `npm install -g ./dist/modelsell-cli-0.8.0.tgz` 安装。
发布文件同时提供 `SHA256SUMS`，可用于核对下载完整性。

## 匿名发现

`modelsell discover` 的所有子命令都只读公开资料，不发送 API Key，也不会登录、授予权限或提交模型任务。已登录时同样如此。追加 `--json` 可让 Agent 读取结构化结果。用 `modelsell --version` 确认版本为 0.8.0 或更高。

| 命令 | 用途 |
| --- | --- |
| `modelsell discover` 或 `modelsell discover overview` | 查看站点概览与可用入口 |
| `modelsell discover capabilities` | 查看分类、输入输出模态与能力，选择筛选值 |
| `modelsell discover models [关键词]` | 搜索公开模型，默认最多返回 20 条 |
| `modelsell discover schema MODEL_ID [--endpoint TYPE]` | 查看指定模型的公开协议与已知请求字段 |
| `modelsell discover guide [MODEL_ID]` | 省略 ID 时读取入门指南，提供 ID 时读取该模型的说明 |
| `modelsell discover actions [操作ID]` | 浏览操作目录，或用 `generate_image` 等 ID 查看单个操作的鉴权、计费提示与后续步骤 |
| `modelsell discover openapi` | 读取常用模型 API 的 OpenAPI 文档 |

先查接受文字输入的图片模型，再用返回的完整 ID 替换 `MODEL_ID`。ID 中的 `/` 原样传入，不要预先写成 `%2F`。方括号表示可选参数。

```sh
modelsell discover models --type image --modality text --endpoint image-generation --limit 5 --json
modelsell discover schema MODEL_ID --endpoint image-generation --json
modelsell discover guide MODEL_ID
modelsell discover actions generate_image --json
```

多个条件取交集。`--type` 匹配类别、输出模态或协议，`--modality` 指定输入模态，`--capability` 指定目录中的能力，`--endpoint` 指定协议。`--limit` 可设为 1 到 100，`--offset` 从 0 开始。使用 `has_more` 判断公开列表是否还有下一页，下一页的偏移量为当前 `offset` 加实际返回条数。声明 `model_search` 的站点按条件返回单页数据，旧站在本地分页。`modelsell models` 支持相同筛选，原来的登录范围和 `--all` 规则保持不变。

**核对资料来源。** CLI 优先读取站点的 Agent 发现接口。旧站可从 `/api/pricing` 获取模型元数据。若官方站尚未提供操作目录或 OpenAPI，CLI 会明确标注随包参考副本。第三方站点不会套用官方副本。检查 `source`。未列出的参数仍需查阅模型文档，价格缺失时不能按免费处理。`scope: "public"` 只表示公开可见，无法确认当前 Key 能否调用。

**验证授权并预览。** 确认 API 地址和账号后，按需在自己的终端执行 `modelsell login`。从下列第一条命令返回的 `scope: "api-key"` 列表中选择完整 ID，并确认所需协议可用。

```sh
modelsell models --type image --endpoint image-generation --compact --json
modelsell schema MODEL_ID --endpoint image-generation --json
modelsell run MODEL_ID --endpoint image-generation -p "水彩小屋" --dry-run --json
```

核对方法、路径和请求体。`submit: false` 表示没有提交生成请求。实际费用和上游是否能完成任务需要在另行授权后验证。

## 设备授权

`modelsell sandbox [MODEL_ID] --endpoint ENDPOINT -p "示例" --json` 在本地展示模拟请求。它不会读取 Key、调用服务端或验证真实模型与价格。授权功能以 `modelsell auth --help` 和官网实际开放情况为准。

1. `modelsell auth register --agent --name "My Agent" --json` 发起只读申请。要申请付费权限，在注册时加 `--allow-run`。申请不会创建可扣费的用户账户。用户在自己的浏览器打开 `https://modelsell.com/activate`，登录或注册后输入终端上的验证码，核对客户端、工作区、权限、时效和总额度。
2. `modelsell auth login --device --json` 在轮询间隔内返回 `pending_claim`，到达间隔后检查一次。加 `--wait` 可自动等待。没有待处理申请时该命令会发起一次只读申请。检查 `authenticated`、`scope` 和 `expires_at`。需要实时确认时用 `modelsell auth permissions --json`，余额用 `modelsell budget --json`。这里只展示本次授权的额度。
3. `modelsell device models [关键词] --limit 5 --offset 0 --json` 列出授权范围。用 `modelsell device describe MODEL_ID --json` 查看 `remote_endpoints`。远程工具仅接受明确支持的文字提示词协议，文件和原生请求仍需普通 API Key。用 `modelsell device estimate MODEL_ID --quantity 1 --json` 估价。按 Token 计费时提供 `--input-tokens` 和 `--output-tokens`。未知价格不能推断为免费。
4. `modelsell device preview MODEL_ID --endpoint ENDPOINT -p "Hello" --json` 检查提交参数。文字、图片和视频可视协议加 `--max-tokens`、`--size` 或 `--duration`。若已获付费授权，请保存 `submission_id` 和单次 `preview_id`。明确获得用户确认后，才将 `preview` 改为 `run` 并增加 `--preview-id PREVIEW_ID --confirm`，原参数保持不变。
5. 若提交中断，用 `modelsell receipt SUBMISSION_ID --json` 查询提交状态。已获请求编号也可用 `modelsell receipt REQUEST_ID --json`。异步结果用 `modelsell device task TASK_ID --endpoint ENDPOINT --json` 查询。没有确认结果时不要自动重试。普通 Key 的近期记录通过 `modelsell logs --request-id REQUEST_ID --json` 查询。
6. `modelsell auth revoke --json` 撤销已领取的令牌。尚未领取时，只清除本机的待确认申请。已在网站批准但未成功领取的授权，请到控制台核对并撤销。一次流程中始终选择相同的 `--profile NAME`。每个配置独立保存一份设备授权，令牌只发往 `https://modelsell.com` 的 MCP 及撤销端点。普通 `modelsell login`、`logout`、`auth token` 和本地 MCP 继续使用自己的 API Key。

## 从一句话开始

> 请阅读 https://modelsell.com/agent.md ，给当前 Agent 接入 ModelSell，保留主模型，引导我私下登录，按任务挑选授权模型，先预览请求。

[工具接入目录](https://modelsell.com/zh/agent-tools)收录本地 MCP、按站点启用的远程 MCP、主模型配置、手动 API 和 Python SDK 接入。通过 `modelsell agent --json` 获取当前版本的完整列表，`install_supported` 表示 CLI 是否可以代为登记本地服务。旧版可手动注册 `modelsell mcp`。

```sh
modelsell agent --json
modelsell agent claude --json
modelsell agent openai-agents-sdk --read-only --json
modelsell agent codex --install --read-only --dry-run --json
modelsell agent codex --install --read-only --json
modelsell login
modelsell status --json
modelsell models --type text --compact --json
modelsell recommend coding --input-tokens 1000 --output-tokens 300 --json
modelsell estimate MODEL_ID --input-tokens 1000 --output-tokens 300 --json
modelsell run MODEL_ID -p "Hello" --dry-run --json
```

上例只给 Codex 注册只读工具。要给 Claude Code 或 WorkBuddy 注册，请将 `codex` 改为 `claude` 或 `workbuddy`。不加 `--install` 只显示计划。首次注册时省略 `--read-only` 会开放可计费的请求工具。已有不同配置时请在客户端审阅后调整。

检查 `authenticated: true`、`scope: "api-key"`，把示例中的 `MODEL_ID` 换成该列表中的文本模型 ID。首次设置以 `submit: false` 为终点。变更默认供应商才需要 `configure`。

### 检测客户端、预览和撤销配置

`agent detect` 根据本地可执行文件、配置和 MCP 注册信息识别客户端。`doctor --offline` 还会检查 PATH 中的重复安装、凭据来源、配置冲突和本机 MCP 握手。握手成功只说明当前 CLI 能响应，重启客户端后还需在客户端里确认连接。

```sh
modelsell agent detect --json
modelsell doctor --offline --json
modelsell models --type openai-response --compact --json
modelsell doctor --target codex --model CODEX_MODEL_ID --json
modelsell agent --installed --install --dry-run --json
modelsell configure --target codex --use-login --yes --dry-run --json
```

- 联网诊断会查询模型目录、当前 Key 授权和额度。指定 `--target` 和 `--model` 可以检查协议兼容性。上例的 `CODEX_MODEL_ID` 需要选用支持 `openai-response` 和工具调用的授权文本模型。诊断不会调用模型。请检查 `ok`、`warnings` 和 `errors`，发现错误时退出码非零。
- `agent --installed --install` 只为检测到且可自动注册的客户端补装**只读 MCP**。已有注册或冲突会跳过，其他客户端按 `manual` 提示手动接入。可以用 `--target codex` 限定范围。
- `configure` 会改供应商配置。`--use-login` 复用同一 API 地址上的登录，`--yes` 接受默认选项。去掉 `--dry-run` 前核对目标、模型和 `files`，特别留意 `writes_credentials`。部分客户端需要将 Key 写入配置，备份也可能含有密钥。
- `configure --dry-run --json` 返回 `preview_id`。实际写入时可加 `--preview-id ID`，仅在配置路径、输入文件和计划写入的内容均与预览一致时生效。Mac 应用会自动核对。

实际写入后请保存返回的 `change_id`。批量安装时每个客户端分别返回结果。用同一配置目录预览撤销，确认后再执行。

```sh
modelsell undo CHANGE_ID --dry-run --json
modelsell undo CHANGE_ID --json
```

撤销会检查受管字段，遇到后续修改导致的冲突会停止。若客户端自行注册后 CLI 无法验证写入位置，结果会给出 `verified: false` 和 `manual_undo`，请按提示在原客户端手动移除。

## 按需选择模型

`recommend` 识别 `text`、`coding`、`image`、`image-edit`、`video`、`image-to-video`、`reference-to-video`、`speech`、`music`、`transcription`、`embeddings`、`rerank`、`decision` 和 `3d`。例如 `modelsell recommend 图生视频 --modality image --limit 3 --json`。优先看任务协议用 `--priority fit`，看站内推荐用 `--priority featured`，按可比的估算上限排序用 `--priority cost`。

按量模型要提供每次的 `--input-tokens`、`--output-tokens`，按次或按图模型用 `--quantity`。动态计费、缺少费率或参数时，`estimated_usd` 为 `null`。设置 `--budget-usd` 会移除价格未知和超出估算预算的候选。它只用于筛选，实际费用仍取决于分组、供应商、缓存和用量。需要硬性限额时，在控制台配置专用 Key 额度。用 `modelsell quota --json` 核对 Key 的服务器额度。

支持 `agent-v1` 的网关会返回符合工作区和 Key 规则的接口与分组估价。请核对 `protocol_scope` 和 `catalog_only`。仅在目录里出现的原生协议需要再查实际文档。`basis: eligible-group-rates` 会给出 `estimated_range_usd`，预算筛选用上限。旧网关返回的 `public-base-rate` 只用于公开基础价参考。无法估算时应保留未知状态。

远程客户端可以参考[浏览器授权](https://modelsell.com/zh/docs/apps/modelsell-cli/remote-mcp)，先核对站点的服务发现结果。MCP 远程服务与本地命令独立，客户端无需传递本机 Key。

## 登录与发现模型

```sh
modelsell login
modelsell models
modelsell models seedance --type video
modelsell run gpt-image-2 --help
modelsell schema gpt-image-2 --json
```

`login` 隐藏输入密钥，先用 `/v1/models` 验证，再存储到
`~/.config/modelsell/credentials.json`。文件权限为 0600。
自动化环境使用 `MODELSELL_API_KEY`，也可把密钥通过标准输入传给
`modelsell login --key-stdin`。不要把真实密钥写进项目文件。

API 地址默认 `https://api.modelsell.cc`，结尾的 `/v1` 会自动去掉。要更新已保存的地址，可运行 `modelsell login --profile default --base-url https://api.modelsell.cc` 并重新输入密钥。单次使用 `--base-url` 切换地址时，CLI 不会把已保存的密钥带到新地址。

### 官方地址与本机测速

```sh
modelsell network list
modelsell network test --json
modelsell network use --profile work --base-url https://api-hk.modelsell.cc --yes
```

`list` 离线显示五个官方地址。`test` 从当前设备匿名访问各节点的 `/v1/models`，每条线路测三次，不调用模型。结果包含成功次数和成功请求的响应时间中位数。网关返回预期的未授权响应时，说明接口可达，密钥权限仍需单独验证。

`use` 仅支持两个官方地址之间的切换。确认后会使用指定账号已保存的密钥验证新地址，验证成功后更新本机账号。可用 `--from-url` 指定预期的原地址。切换会自动同步使用原地址和该账号的 Agent，保留模型与其他设置。无需再次运行 `configure`。只读 MCP 已通过账号获取当前地址，无需重写注册信息。

`--json` 返回的 `updated_agents` 列出本次同步的工具。同步过 Agent 时，可用返回的 `change_id` 执行 `modelsell undo CHANGE_ID --dry-run` 预览恢复范围。确认后去掉 `--dry-run` 即可一起恢复账号和 Agent。为避免覆盖后续修改，任一相关文件发生变化或新增了绑定该地址的 Agent 时，整组撤销会停止。此时可用 `network use` 切回原地址，同步当前的 Agent。

如果进程在写入途中被强制结束，下次修改同一登录或切换节点时，CLI 会检查本机变更记录。若仅有部分文件写入且内容与记录相符，会自动恢复切换前的配置，提示刷新后重试。如果发现额外编辑，请先检查本地文件和备份。

### 多账号和临时切换

```sh
modelsell profile add work --base-url https://api.modelsell.cc
modelsell profile list --json
modelsell status --profile work --json
modelsell profile use work
modelsell profile current --json
modelsell models --profile default --compact --json
modelsell profile use default
```

`profile add` 会验证并保存 Key，保留原先选中的账号。自动化可加 `--key-stdin`。要更新已有账号，用 `modelsell login --profile work`。附加 `--from-url URL` 可限制为只更新仍绑定该地址的已有登录。换节点请使用 `network use`，以便同步 Agent。账号名使用 1 到 48 个英文字母、数字、下划线或短横线，以字母或数字开头，统一转为小写。`default` 沿用原凭据文件，其余账号保存在配置目录的 `profiles/NAME/` 下。配置根目录可用 `MODELSELL_CONFIG_DIR` 指定。

调用时依次采用 `--profile NAME`、`MODELSELL_PROFILE`、`profile use` 保存的选择、`default`。`profile current` 中的 `active` 是保存的选择，`effective` 包含环境变量的影响。显式指定账号（包括 `default`）或选中非默认账号时，CLI 忽略 `MODELSELL_API_KEY` 和 `MODELSELL_BASE_URL`。只有未指定账号且当前为 `default` 时才采用这两个环境变量，环境密钥会用于本次指定的地址。

`modelsell logout --profile work` 清除该账号的本地登录。移除非默认账号也可用 `modelsell profile remove work`，须先切到其他账号，并取消指向它的环境覆盖。两种操作都保留任务历史，也不会撤销平台上的 Key。

### 确认授权范围

`models` 实时合并公开模型信息和 `/v1/models` 返回的 Key 可用列表。
使用任一官方地址时，CLI 从 `https://modelsell.cc/api/pricing` 匿名读取公开模型信息。
使用自定义地址时，CLI 从该地址的 `/api/pricing` 读取公开模型信息。
登录后默认展示该 Key 的模型；未登录或加 `--all` 时展示公开目录。
公开目录可见不等于 Key 有权限，实际调用仍由网关执行权限与计费检查。
`--type` 支持类别、输出模态或端点类型，例如 `video`、`image`、`3d`、`anthropic`。

## 结构化决策

同一份输入可以同时做判断、分类和评分。先用 `recommend decision`（也可用 `recommend 决策`）查看当前 Key 的候选模型，再用 `decide` 预览。对于同时支持聊天和决策的模型，使用 `decide` 可以明确选择决策接口。

```sh
modelsell recommend decision --json
modelsell decide gpt-6-luna --input '已付款但订单仍显示未支付' \
  --question '是否涉及付款？' \
  --question '{"name":"team","instructions":"转交哪个团队？","choices":["billing","support"]}' \
  --dry-run --json
```

`--input` 在这里接收一份文本，也可改用 `-p`。重复 `--question` 添加题目。纯文本表示判断题，未命名时按位置生成 `q1`、`q2` 等名字。对象用 `instructions` 描述问题，`choices` 给出互斥分类，`levels` 按从低到高列出评分等级。分类和评分至少各需两个不同的选项。输入中的 `@` 按字面量处理。

CLI 根据模型列出的协议和输入选择一个兼容接口，排除 `catalog_only` 中的协议。也可以用 `--endpoint` 固定协议。下表列出默认路径，实际请求请核对预览中的 `path`。

| 协议 | POST 路径 | 请求结构 |
| --- | --- | --- |
| `openai-decisions` | `/v1/decisions` | `input` 与有序 `questions` 数组，判断题类型为 `predicate` |
| `typesafe-systemone` | `/v1/systemone` | `state` 与按名称索引的 `questions` 对象，判断题类型为 `noul` |
| `gemini-decisions` | `/v1beta/decisions` | `input` 与按名称索引的 `questions` 对象，判断题类型为 `noul` |

`--input-file FILE` 或 `--input-file -` 接受完整 JSON。`questions` 可用数组或以题名为键的对象。题名必须唯一。输入和题目各提供一次，避免同时在文件和命令行重复指定。

```sh
modelsell decide typesafe/jev-1.16 --endpoint typesafe-systemone \
  --input-file - --dry-run --json <<'JSON'
{
  "state": {"paid": true, "hours_waiting": 24},
  "questions": {
    "urgent": "是否需要优先处理？",
    "priority": {"instructions": "评估紧急程度", "levels": ["低", "中", "高"]}
  }
}
JSON

modelsell decide gemini-decision-1 --endpoint gemini-decisions \
  --input '登录后页面空白' --question '是否涉及技术故障？' --dry-run --json
```

确认模型和费用后去掉 `--dry-run`。`--json` 返回 `endpoint`、按题名标识的 `answers`、原始 `response` 以及服务端提供的 `usage`。判断题保留 `probability`，阈值由业务决定。分类和评分分别返回 `choice` 和 `score`，有概率分布时还会返回 `probabilities`。拒答保留为 `type: "refusal"`，缺少答案会报错。`--output FILE` 只保存原始响应。

`decide` 使用同步请求，需要有效登录才能提交。它不支持 `--stream`、`--no-wait`、`--path` 或媒体文件快捷参数。要预览带其他原生字段的请求，可用 `modelsell run MODEL_ID --endpoint openai-decisions --input-file request.json --dry-run --json`，并按对应协议提供请求体。

## 运行模型

```sh
# 文本与流式文本
modelsell run gpt-6-sol -p '用中文解释一下什么是向量数据库'
modelsell run gpt-6-sol -p '写一首短诗' --stream

# 图片：返回结果链接，或保存实际文件
modelsell run gpt-image-2 -p '清晨海边的小屋，水彩风格' --json
modelsell run gpt-image-2 -p '清晨海边的小屋，水彩风格' --download ./images

# 视频：默认等待任务完成，也可以只提交
modelsell run grok-imagine-video -p '镜头缓慢越过海面' --no-wait --json
modelsell wait TASK_ID --download ./videos --json

# Seedance 原生协议与复杂参数
modelsell run doubao-seedance-2-0-260128 \
  --endpoint seedance2-native-video -p '镜头缓慢越过海面' \
  --duration 4 --watermark false --json

# 3D：保留 Tripo 的原生 input / parameters 结构
modelsell run Tripo/Tripo-H3.1 -p 'a small red robot' --json

# 向量
modelsell run text-embedding-v4 --endpoint embeddings \
  -i 'input=["第一段文字","第二段文字"]' --json

# Suno / Midjourney
modelsell run suno_music -p '轻快的夏日纯音乐' -i make_instrumental=true --json
modelsell run mj_imagine -p 'a watercolor village' --json
```

示例模型以当前 Key 的 `models` 结果为准。Modelsell 模型 ID 可以包含 `/`，
也可以不包含 `/`；不存在的别名会作为模型 ID 解析。

### 原生参数与不同协议

`--endpoint` 可选 `openai`、`openai-response`、`anthropic`、`gemini`、
`image-generation`、`openai-image-edit`、`openai-video`、`videos`、
`seedance2-native-video`、`speech`、`transcription`、`translation`、
`embeddings`、`gemini-embedding`、`jina-rerank`、`moderations` 等。
`modelsell endpoints --json` 同时展示内置适配器和服务器声明的端点。
服务器新增有路径配置的端点时，CLI 可直接使用，无需先加入静态模型名单。

参数合并优先级为：别名默认输入 → JSON 文件 → `-i` → 动态参数 → `-p`。
`-i` 的值按 JSON 解析，无法解析时保留为字符串；需要字符串 `0` 时使用
`-i 'field="0"'`。显式 `0`、`false`、空字符串、数组和对象均保留。
支持 `-i metadata.example=false` 形式的嵌套字段。

```sh
# tools / 多轮消息 / 多模态内容可以完整透传
modelsell run MODEL_ID --endpoint anthropic --input-file request.json --json

# 标准输入 JSON
cat request.json | modelsell run MODEL_ID --input-file - --json

# 不提交，查看实际请求形状
modelsell run MODEL_ID -p '原样保留的提示词' --dry-run --json
```

`-p` 只按协议放入 `messages`、`input`、`contents` 或 `content` 等字段；
不会改写提示词。已经传入这些字段时，不要再使用 `-p`。
Anthropic 缺省 `max_tokens` 为 4096，可显式覆盖。

`schema_source=live-endpoint-metadata` 表示参数来自在线端点元信息；
`protocol-defaults` 表示协议通用提示。当前平台并没有每个模型的完整 JSON Schema，
这些帮助可能不完整，也不保证同一协议的每个模型都支持每个可选参数。
未知 `--flag` 会报错；已核实的供应商专有字段可以用 `-i` 或 JSON 文件透传。

### 多张图片、参考视频和音频

在 `run` 中重复 `--ref-image`、`--ref-video`、`--ref-audio`，同类素材按传入顺序排列。先查看 `schema` 返回的输入模态和协议，再预览映射后的字段。不要对同一组素材同时指定快捷参数和原生字段。

```sh
# Seedream 5.5 多图输入
modelsell run dola-seedream-5-5-261028 -p '把第一张图的杯子放到第二张图的桌面上' \
  --ref-image ./cup.png --ref-image ./desk.jpg --dry-run --json

# Seedance 原生协议，视频需换成当前账号可访问的素材
modelsell run doubao-seedance-2-6-flash-261215 --endpoint seedance2-native-video \
  -p '沿参考视频的镜头轨迹拍摄图片中的展品，保留环境声' \
  --ref-image ./display.png --ref-video asset://VIDEO_ID \
  --ref-audio ./ambient.wav --dry-run --json

# 仅用于支持 openai-image-edit 的授权图片编辑模型
modelsell run EDIT_MODEL --endpoint openai-image-edit -p '把两件商品放在同一张桌子上' \
  --file 'image[]=./a.png' --file 'image[]=./b.png' --dry-run --json
```

- Seedream 5.5 普通模式最多 10 张图片，图层分解模式限一张。
- Seedance 参考视频须用已托管的 HTTP(S) URL 或 `asset://` 资源 ID。支持的图片和音频还可以用本地文件。CLI 不会自动把本地视频上传成可访问的链接。
- OpenAI 图片编辑可重复 `--ref-image`，也可传原生 JSON `images` 数组，每项使用 `image_url` 或 `file_id`。最多 16 张，不能同时使用 `mask` 和 `markup`。不要混用 JSON 图片和 multipart 上传。
- Gemini 的 `inlineData.data` 需要纯 Base64。对支持的 `generateContent` 接口，CLI 会把本地参考文件或 data URI 转换为相应的 `inlineData`。

`--dry-run` 会保留本地参考文件的路径，不读取这些文件的内容。正式提交前要自行核对文件、素材使用权限和供应商限制。

### 文件、音频和资源上传

`run` 的普通 JSON 参数中的显式 `@./file` 会转换成 data URI；普通路径字符串不会自动读取。
`@@text` 表示字面量 `@text`。这种方式要求模型支持 data URI，单个本地文件最多 100 MiB。
它不会自动上传到公共 CDN。

```sh
modelsell run IMAGE_MODEL -p '保留人物，替换背景' -i image=@./photo.png --json

# 图片编辑和语音识别使用 multipart 文件字段
modelsell run EDIT_MODEL --endpoint openai-image-edit \
  --file image=./photo.png -p '替换为蓝色背景' --download ./edited
modelsell run ASR_MODEL --endpoint transcription --file file=./speech.wav --json

# 语音合成返回二进制，提交前必须指定输出文件
modelsell run SPEECH_MODEL --endpoint speech -p '你好，世界' \
  -i voice=alloy --output ./speech.mp3 --json
```

MiMo 音频模型使用 Chat Completions；请根据其文档通过 JSON 文件提供音频输入、
`audio` 和 `modalities`，不要强制改成 OpenAI `/audio/speech`。

`modelsell upload --input-file asset.json` 是平台 `/api/assets/upload` 的原生入口。
当前 Seedance 资源接口使用 `url`、`asset_type` 等 JSON 字段；具体路由选择字段与
返回格式以对应模型文档为准。它不是任意文件都能上传的通用存储服务。
其他资源协议使用 `modelsell request /原生路径`。

### 特殊操作的完整入口

```sh
modelsell request /v1/responses/compact --method POST --input-file compact.json --json
modelsell request /v1/videos/VIDEO_ID/remix --method POST --input-file remix.json --json
modelsell request /mj/submit/action --method POST --input-file mj-action.json --json
modelsell request /api/assets/ASSET_ID --json
```

`request` 默认 GET，不依赖模型目录，支持 GET/POST/PUT/PATCH/DELETE/HEAD、JSON、
multipart、自定义协议头、SSE 和二进制输出。`--path` 也可以覆盖 `run` 的提交路径。
只接受配置地址上的相对路径，不向模型元数据提供的外部主机转发 Key。
未在 Modelsell 服务端实现的能力不会由 CLI 自动补齐。

`modelsell realtime MODEL_ID` 连接 `/v1/realtime?model=...`，标准输入每行一个
原生 JSON 事件，标准输出每行一个服务器事件。支持会话配置、音频追加与工具事件，
不会启动麦克风采集。输入 EOF 后继续接收，直到服务器关闭、超时或 Ctrl+C；
音频编码与结束事件由调用者按协议提供。

## 异步任务与结果

CLI 适配通用视频、OpenAI Video、Seedance、Tripo、TokenHub 3D、火山方舟 3D、Suno、Midjourney 及异步图片的
任务形状，默认每 2 秒轮询，最长等待 600 秒。可用 `--poll-interval` / `--timeout` 调整。

```sh
modelsell show TASK_ID --json
modelsell wait TASK_ID --timeout 1200 --json
modelsell history --limit 20 --json

# 其他机器创建的任务，或自定义原生任务
modelsell wait TASK_ID --fetch-path '/v1/videos/{task_id}' --json
```

`history` 列出本机保存的任务。0.7.0 起，记录在所选账号的 `tasks/` 下按 API 地址和 Key 的组合指纹隔离。更换 Key 后，旧记录不会出现在新 Key 的列表中。恢复任务请使用原账号、原 API 地址和原 Key。记录权限为 0600，可能包含生成内容和临时下载链接。

升级前的记录没有按 Key 隔离。仅本地 CLI 的 `default` 账号可显式使用 `--legacy`，请先确认记录归属。`history` 读取本地记录，`show` 和 `wait` 会用当前凭据向网关查询。

```sh
modelsell history --profile default --legacy --json
modelsell show TASK_ID --profile default --legacy --json
modelsell wait TASK_ID --profile default --legacy --json
```

提交 POST 不自动重试。GET 轮询遇到 429/502/503/504 会在等待窗口内重试。
超时返回非零退出码和任务 ID，使用 `wait` 恢复；不要因客户端超时重复提交。
`--no-wait` 表示已提交，不能当作生成成功。

### 3D 和 Suno 的查询方式

```sh
modelsell run hy-3d-3.6 -p '一张木椅' -i generate_type=Geometry --dry-run --json
modelsell schema suno_stem_all --json
modelsell run suno_stem_all --continue-clip-id CLIP_ID --dry-run --json
```

- TokenHub 3D 使用 `POST /v1/api/3d/query` 查询。自动轮询、`show` 和 `wait` 从本机记录取出原始 `model` 和 `id`，不会再次提交生成。`--fetch-path` 会改用 GET，请为这类任务保留原记录。
- Suno 的路由和参数随操作变化。`suno_stem` 和 `suno_stem_all` 分别请求两轨和十二轨分离，`--continue-clip-id` 填入已完成作品的片段 ID，不能用任务 ID 替代。请只处理有权使用的音频。
- 如果 Suno 返回多个子任务，`task_ids` 包含各子任务 ID。用顶层 `task_id` 配合 `wait` 恢复整组查询。`status: "partial"` 表示部分成功，`outputs` 只列出已完成的结果，失败详情见 `response`。

### 保存和下载

非流式模型调用的 `--json` 输出默认包含 `model`、`outputs`、`response`、`elapsed_ms`，
异步任务另有 `task_id`、`status`、`fetch_path`。`response` 保留原生响应。
`--stream --json` 和 `realtime` 输出 JSONL 事件；错误也会输出错误对象并返回非零状态。
进度信息写到 stderr，可以安全管道处理 stdout。

`--download DIR` 下载返回的媒体链接和嵌入图片。下载成功才记录本地文件；
远程 404、下载中断等会返回失败，不会把任务成功误报为文件已交付。
默认不覆盖文件，可用 `--force` 明确替换。视频等二进制采用流式写盘。
直接下载使用 `modelsell download URL --output FILE`。
外部下载地址不会收到 API Key；带认证请求不自动跟随重定向。

媒体结果较大时可以用 `--compact --json` 省略内嵌响应。例如 `modelsell wait TASK_ID --download ./media --compact --json`。下载成功后 `artifacts` 给出文件路径、字节数和媒体类型。若原始结果包含内嵌媒体且没有另存文件，CLI 将响应保存在当前账号配置目录的 `results/`，并返回 `raw_file`。请妥善保存这些文件。

## 本地 MCP

用 `modelsell mcp --read-only --profile work` 启动绑定到 `work` 的 stdio 服务。自动注册时也可指定 `modelsell agent codex --install --read-only --profile work`。切换当前账号不会改变已显式绑定的服务。

`mcp` 和 `auth token` 在指定 `--profile` 后可加 `--config-dir 绝对路径` 固定登录目录。Mac 应用新安装的 MCP 和新生成的 Agent 凭据助手会同时固定账户名与目录，即使 Agent 使用不同的环境变量也能读取指定登录。

Mac 应用使用独立构建支持的 `--install --bundled`，将当前 CLI 的绝对路径写入 Codex CLI、Claude Code 或 WorkBuddy 的用户配置。应用默认选择只读模式，安装或删除均不会修改 Agent 的主模型。安装状态由配置文件确定，重启 Agent 后可在工具列表中检查连接。

`modelsell agent detect --target codex --json` 中的 `registration` 会返回作用域、模式和是否可删除。先用 `modelsell agent codex --remove --dry-run --json` 核对目标。若 `removable` 为真，可将返回的 `registration_id` 传给 `modelsell agent codex --remove --registration-id ID`。该 ID 限定了配置位置、作用域及条目内容。与预览不一致时会停止删除。项目共享配置与无法安全辨认的条目请在客户端自行管理。

只读服务提供 `modelsell_discover`。例如参数 `{"section":"models","type":"image","modality":"text","limit":5}` 用于匿名查找图片模型，`{"section":"schema","model":"MODEL_ID"}` 用于查看公开协议。需要核对当前 Key 时，用 `modelsell_list_models` 检查 `scope: "api-key"`，再用 `modelsell_describe_model` 查看授权模型。

只读服务开放状态、模型发现、参数、推荐、估价和 Key 额度查询。`modelsell_run_model` 和 `modelsell_decide` 只接受 `dry_run: true` 的预览。日志、任务查询、历史和原生请求工具不对只读服务开放。以下是 `modelsell_decide` 的工具参数示例。

```json
{
  "model": "gpt-6-luna",
  "input": "已付款但订单仍显示未支付",
  "questions": {"billing": "是否涉及付款？"},
  "dry_run": true
}
```

完整服务可提交计费请求和访问显式指定的文件。请先确认费用和文件授权。

- `modelsell_run_model` 的 `input` 中 `@` 按文字处理。明确提供 `ref_image`、`ref_video`、`ref_audio` 数组，或通过 `files` 指定 multipart 字段，如 `{"image[]":["./a.png","./b.png"]}`。
- 长任务可用 `wait: false` 先取得 `task_id`，然后用 `modelsell_get_task` 和 `wait: true` 恢复轮询。`modelsell_logs` 可按 `request_id` 查询近期记录，`by_model: true` 只返回汇总。
- `modelsell_run_model` 和 `modelsell_get_task` 在下载文件或返回内嵌媒体时默认精简结果。`download_dir` 指定下载目录，`output_file` 可用于 `modelsell_run_model` 的原始输出。设置 `compact: false` 可保留完整 JSON 响应，普通文本默认完整返回。

## 团队别名与 Agent

`modelsell init` 创建当前目录的 `modelsell.json`，已有文件默认不覆盖。

```json
{
  "defaultModel": "hero",
  "aliases": {
    "hero": {
      "model": "gpt-image-2",
      "endpoint": "image-generation",
      "input": { "size": "1024x1024" }
    }
  }
}
```

```sh
modelsell run hero -p '适合官网的水彩插画' --json
modelsell aliases --json
modelsell skill install
```

Skill 默认写入当前项目的 `.agents/skills/modelsell/SKILL.md` 和
`.claude/skills/modelsell/SKILL.md`，可用 `--target codex|claude` 限定目标。
已编辑的 Skill 默认不覆盖；相同内容重复安装是幂等的。
项目配置不能提供密钥或改变 API 地址，避免把 Key 发往项目指定的外部主机。

## 请求 ID、近期用量和配额

网关返回 `X-Oneapi-Request-Id` 时，CLI 会在模型调用的 JSON 结果或错误中附带请求 ID。异步任务请区分以下字段。

| 字段 | 用途 |
| --- | --- |
| `request_id` | 提交请求的网关 ID，可用于查询近期记录 |
| `query_request_id` | 后续任务状态查询的网关 ID |
| `task_id` | 用于 `show` 和 `wait` 的任务 ID |

服务端原始响应中的 `response.request_id` 可能另有含义。`--stream --json` 的 SSE 输出收到网关 ID 时会先发一行 `{"type":"modelsell.request","request_id":"…"}`，再输出模型事件。

```sh
modelsell logs --request-id REQUEST_ID --json
modelsell logs --model MODEL_ID --type error --limit 20 --json
modelsell usage --recent --by-model --json
modelsell quota --json
modelsell usage --json
modelsell price MODEL_ID --json
```

`logs` 和 `usage --recent` 只读取当前 Key 的 `/api/log/token` 近期记录。CLI 在服务端返回的这一批数据中按请求 ID、模型和类型（`consume`、`refund`、`error`、`other`）筛选，再应用 `--limit`（1 到 1000）。普通 `logs` 默认 20 条，按请求 ID 查询或汇总默认 1000 条。

`window` 描述网关返回的数据范围，`matched` 是筛选后的条数，`limited` 表示结果被客户端截断。`totals` 和 `by_model` 只汇总截取后的记录，按服务器 quota 统计消费、退款和净额，缺失的用量可能显示为 `null`。退款可能对应更早的消费。记录可能延迟或超出窗口，**查不到请求不能证明没有扣费**。完整账单和结算以平台记录为准。

`quota` 输出当前 Key 的额度摘要，未加筛选参数的 `usage` 返回原始额度信息。两者的单位都是服务器 quota，账户现金余额请在控制台查看。`price` 返回公开价格元信息，不会自行执行计费表达式。分组估算见 `estimate`。

## 验证边界

本地测试覆盖协议请求、显式零值、权限目录、SSE、WebSocket、文件上传和下载、
任务轮询与恢复、失败和超时、账号隔离、决策响应、近期用量、MCP 只读限制、配置预览与撤销。
用 `node scripts/check-catalog.mjs pricing.json` 离线检查 `/api/pricing` 快照里每个模型的默认入口和全部声明协议。实时模型使用 `realtime`，决策模型可用 `decide`，其余使用 `run` 或原生请求。此检查只验证请求构造和路径。供应商实际参数支持、Key 分组权限和
生成结果质量仍需使用目标账户做真实调用验证。
