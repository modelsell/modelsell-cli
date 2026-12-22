# ModelSell CLI 模型调用指南

`modelsell agent` 显示接入计划，指定 `--install` 才会注册客户端工具。单独运行 `modelsell`、`modelsell configure` 或 `modelsell config` 会进入模型供应商配置流程。

## 安装

独立程序和安装脚本见 [GitHub Releases](https://github.com/modelsell/modelsell-cli/releases/latest)。
也可用 npm 安装：

```sh
npm install -g modelsell-cli
modelsell --version
```

核对本机版本。需要切换已保存的登录地址时，请运行 `modelsell login --base-url https://api.modelsell.cc`，按提示输入密钥。

### 从源码安装

需要 Node.js 18+。从本仓库安装：

```sh
npm install
npm link
modelsell --version
```

也可直接运行 `node bin/modelsell.js`，或使用 `npm run build` 生成的独立程序。
打包文件可以通过 `npm install -g ./dist/modelsell-cli-0.6.1.tgz` 安装。
发布文件同时提供 `SHA256SUMS`，可用于核对下载完整性。

### 从一句话开始

> 请阅读 https://modelsell.com/agent.md ，给当前 Agent 接入 ModelSell，保留主模型，引导我私下登录，按任务挑选授权模型，先预览请求。

[工具接入目录](https://modelsell.com/zh/agent-tools)收录本地 MCP、按站点启用的远程 MCP、主模型配置、手动 API 和 Python SDK 接入。通过 `modelsell agent --json` 获取当前版本的完整列表，`install_supported` 表示 CLI 是否可以代为登记本地服务。以下命令适用于 0.6.0 及以上版本。先用 `modelsell --version` 核对版本。旧版可手动注册 `modelsell mcp`。

```sh
modelsell agent --json
modelsell agent claude --json
modelsell agent openai-agents-sdk --read-only --json
modelsell agent codex --install --read-only
modelsell login
modelsell status --json
modelsell models --type text --compact --json
modelsell recommend coding --input-tokens 1000 --output-tokens 300 --json
modelsell estimate MODEL_ID --input-tokens 1000 --output-tokens 300 --json
modelsell run MODEL_ID -p "Hello" --dry-run --json
```

上例只给 Codex 注册只读工具。要给 Claude Code 或 WorkBuddy 注册，请将 `codex` 改为 `claude` 或 `workbuddy`。不加 `--install` 只显示计划。首次注册时省略 `--read-only` 会开放可计费的请求工具。已有不同配置时请在客户端审阅后调整。

检查 `authenticated: true`、`scope: "api-key"`，把示例中的 `MODEL_ID` 换成该列表中的文本模型 ID。首次设置以 `submit: false` 为终点。变更默认供应商才需要 `configure`。MCP 输入里的 `@` 按文字处理，文件通过 `files` 显式指定。

## 按需选择模型

`recommend` 识别 `text`、`coding`、`image`、`image-edit`、`video`、`image-to-video`、`reference-to-video`、`speech`、`music`、`transcription`、`embeddings`、`rerank` 和 `3d`。例如 `modelsell recommend 图生视频 --modality image --limit 3 --json`。优先看任务协议用 `--priority fit`，看站内推荐用 `--priority featured`，按可比的估算上限排序用 `--priority cost`。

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

API 地址默认 `https://api.modelsell.cc`，可以通过 `MODELSELL_BASE_URL` 或
`--base-url` 指定；结尾的 `/v1` 会自动去掉。存储的密钥只用于登录时的地址。
显式设置环境变量密钥时，它用于本次指定的地址。

`models` 实时合并公开模型信息和 `/v1/models` 返回的 Key 可用列表。
使用默认地址时，CLI 从 `https://modelsell.cc/api/pricing` 匿名读取公开模型信息。
使用其他地址时，CLI 从该地址的 `/api/pricing` 读取公开模型信息。
登录后默认展示该 Key 的模型；未登录或加 `--all` 时展示公开目录。
公开目录可见不等于 Key 有权限，实际调用仍由网关执行权限与计费检查。
`--type` 支持类别、输出模态或端点类型，例如 `video`、`image`、`3d`、`anthropic`。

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
modelsell wait <返回的任务ID> --download ./videos --json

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
modelsell run <模型ID> --endpoint anthropic --input-file request.json --json

# 标准输入 JSON
cat request.json | modelsell run <模型ID> --input-file - --json

# 不提交，查看实际请求形状
modelsell run <模型ID> -p '原样保留的提示词' --dry-run --json
```

`-p` 只按协议放入 `messages`、`input`、`contents` 或 `content` 等字段；
不会改写提示词。已经传入这些字段时，不要再使用 `-p`。
Anthropic 缺省 `max_tokens` 为 4096，可显式覆盖。

`schema_source=live-endpoint-metadata` 表示参数来自在线端点元信息；
`protocol-defaults` 表示协议通用提示。当前平台并没有每个模型的完整 JSON Schema，
这些帮助可能不完整，也不保证同一协议的每个模型都支持每个可选参数。
未知 `--flag` 会报错；已核实的供应商专有字段可以用 `-i` 或 JSON 文件透传。

### 文件、音频和资源上传

JSON 参数中的显式 `@./file` 会转换成 data URI；普通路径字符串不会自动读取。
`@@text` 表示字面量 `@text`。这种方式要求模型支持 data URI，单个本地文件最多 100 MiB。
它不会自动上传到公共 CDN。

```sh
modelsell run <图片模型> -p '保留人物，替换背景' -i image=@./photo.png --json

# 图片编辑和语音识别使用 multipart 文件字段
modelsell run <图片编辑模型> --endpoint openai-image-edit \
  --file image=./photo.png -p '替换为蓝色背景' --download ./edited
modelsell run <语音识别模型> --endpoint transcription --file file=./speech.wav --json

# 语音合成返回二进制，提交前必须指定输出文件
modelsell run <语音合成模型> --endpoint speech -p '你好，世界' \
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
modelsell request /v1/videos/<视频ID>/remix --method POST --input-file remix.json --json
modelsell request /mj/submit/action --method POST --input-file mj-action.json --json
modelsell request /api/assets/<资源ID> --json
```

`request` 默认 GET，不依赖模型目录，支持 GET/POST/PUT/PATCH/DELETE/HEAD、JSON、
multipart、自定义协议头、SSE 和二进制输出。`--path` 也可以覆盖 `run` 的提交路径。
只接受配置地址上的相对路径，不向模型元数据提供的外部主机转发 Key。
未在 Modelsell 服务端实现的能力不会由 CLI 自动补齐。

`modelsell realtime <模型ID>` 连接 `/v1/realtime?model=...`，标准输入每行一个
原生 JSON 事件，标准输出每行一个服务器事件。支持会话配置、音频追加与工具事件，
不会启动麦克风采集。输入 EOF 后继续接收，直到服务器关闭、超时或 Ctrl+C；
音频编码与结束事件由调用者按协议提供。

## 异步任务与结果

CLI 适配通用视频、OpenAI Video、Seedance、Tripo、Suno、Midjourney 及异步图片的
任务形状，默认每 2 秒轮询，最长等待 600 秒。可用 `--poll-interval` / `--timeout` 调整。

```sh
modelsell show <任务ID> --json
modelsell wait <任务ID> --timeout 1200 --json
modelsell history --limit 20 --json

# 其他机器创建的任务，或自定义原生任务
modelsell wait <任务ID> --fetch-path '/v1/videos/{task_id}' --json
```

任务记录保存在配置目录的 `tasks/`，按 API 地址和任务 ID 隔离，权限为 0600；
记录包含服务器响应，可能包含生成内容。`history` 仅为本机记录，不是账户全部历史。
`logout` 清除持久登录信息，不删除任务记录；环境变量密钥仍由当前 shell 管理。

提交 POST 不自动重试。GET 轮询遇到 429/502/503/504 会在等待窗口内重试。
超时返回非零退出码和任务 ID，使用 `wait` 恢复；不要因客户端超时重复提交。
`--no-wait` 表示已提交，不能当作生成成功。

`--json` 非流式输出包含 `model`、`outputs`、`response`、`elapsed_ms`，
异步任务另有 `task_id`、`status`、`fetch_path`。`response` 保留原生响应。
`--stream --json` 和 `realtime` 输出 JSONL 事件；错误也会输出错误对象并返回非零状态。
进度信息写到 stderr，可以安全管道处理 stdout。

`--download DIR` 下载返回的媒体链接和嵌入图片。下载成功才记录本地文件；
远程 404、下载中断等会返回失败，不会把任务成功误报为文件已交付。
默认不覆盖文件，可用 `--force` 明确替换。视频等二进制采用流式写盘。
直接下载使用 `modelsell download URL --output FILE`。
外部下载地址不会收到 API Key；带认证请求不自动跟随重定向。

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

## 配额与价格

`modelsell usage --json` 查询当前 API Key 的额度，单位为服务器 quota，
不是账户现金余额。`modelsell price <模型ID> --json` 返回公开价格元信息，
不会自行执行计费表达式，也不会把公开价格当作当前用户所属分组的精确报价。
实际结算以平台记录为准。

## 验证边界

本地测试覆盖协议请求、显式零值、权限目录、SSE、WebSocket、文件上传和下载、
任务轮询/恢复、失败/超时、凭据保存与原有 Agent 配置。
用 `node scripts/check-catalog.mjs pricing.json` 离线检查 `/api/pricing` 快照里每个模型的默认入口和全部声明协议。实时模型使用 `realtime`，其余使用 `run` 或原生请求。此检查只验证请求构造和路径。供应商实际参数支持、Key 分组权限和
生成结果质量仍需使用目标账户做真实调用验证。
