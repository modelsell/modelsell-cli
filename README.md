# ModelSell CLI

在终端调用 ModelSell 的文本、图片、视频、音频和 3D 模型，也可以一键配置
Codex、Claude Code、Gemini CLI、OpenClaw、OpenCode、Qwen Code、Crush、Factory Droid、Kimi CLI、WorkBuddy 和 CodeBuddy。

Run ModelSell text, image, video, audio, and 3D models from your terminal, and
configure your coding agents with the same CLI.

[中文说明](#中文说明) · [English](#english) ·
[模型调用指南](docs/model-api.md) ·
[GitHub Releases](https://github.com/modelsell/modelsell-cli/releases/latest)

桌面应用提供 [Windows 10 / 11 x64 版（本地构建）](windows/README.md) 和 [Mac 版](macOS/README.md)。两者均内置 CLI，支持查看用量、配置 Agent、管理 MCP 和切换接口节点。

**v0.8.0** 可用 `modelsell discover` 或 MCP 工具 `modelsell_discover` 匿名查找模型、阅读接口说明并查看哪些操作可能计费。

**v0.7.1** 新增 [Mac 原生应用](macOS/README.md)、MCP 安装与删除、官方接口列表、本机网络测速和按账号切换接口。切换时会自动同步该账号已配置的 Agent，并保留所选模型。

**v0.7.0** 新增多账号、结构化决策、本机接入诊断、配置预览和撤销、请求日志、多参考素材与 MCP 精简结果。

**v0.6.1** 默认模型请求改用 `https://api.modelsell.cc`，公开模型目录和价格改从 `https://modelsell.cc` 获取。已保存的登录地址保持不变。

**v0.6.0** 新增工具接入计划、MCP 只读模式、授权模型推荐、基础价格估算和 Key 额度查询。

**v0.5.0** 新增腾讯 WorkBuddy、CodeBuddy 一键配置。
**v0.4.0** 修复 Codex 配置不发送 Key 的问题，适配 Claude Code、OpenClaw 等最新的第三方模型配置方式，
新增 OpenCode、Qwen Code、Crush、Factory Droid、Kimi CLI 一键配置，默认模型跟随实时目录。
**v0.3.0** 新增 `modelsell mcp` 服务和 Codex 插件，Codex、Claude Code、Gemini CLI 等 Agent
可直接调用 当前 Key 授权的 ModelSell 模型；调用时使用每个模型自带的端点配置和文档链接；`models --compact`
输出适合 Agent 阅读的精简目录。v0.2.0 起提供模型发现与调用、流式输出、异步任务恢复、文件输入与下载、
项目别名和 Agent Skill，原有编程工具配置功能继续保留。

下载独立程序无需安装 Node.js；通过 npm 安装需要 Node.js 18+：

```sh
npm install -g modelsell-cli
```

```sh
modelsell login
modelsell models --type image
modelsell run gpt-image-2 -p '海边的小屋，水彩风格' --json
modelsell skill install
```

Open source under the [MIT License](LICENSE).

Default API base URL: `https://api.modelsell.cc`

## 中文说明

### 0.8.0 匿名查模型，再用自己的 Key 验证

`modelsell discover` 默认显示站点概览。即使已登录，它也不会发送 Key 或提交模型请求。下面的示例查找接受文本输入的图片模型。把 `MODEL_ID` 换成结果中的完整 ID，包括原有斜线。

```sh
modelsell discover --json
modelsell discover models --type image --modality text --limit 5 --json
modelsell discover schema MODEL_ID --json
modelsell discover guide MODEL_ID
modelsell discover actions generate_image --json
```

用 `modelsell discover capabilities --json` 查看可选能力，`modelsell discover openapi --json` 读取常用模型 API 的定义。
`discover models` 默认最多显示 20 条。可组合 `--type`、`--modality`、`--capability` 和 `--endpoint`，用 `--limit` 指定 1 到 100 条，用 `--offset` 跳过前面的匹配项。站点声明 `model_search` 时在服务端筛选和分页，旧站保留本地筛选。`models` 支持相同筛选，登录后默认限定在当前 Key 的授权范围内。

检查 `source`。旧站可从 `/api/pricing` 提供模型信息。官方站暂未开放操作目录或 OpenAPI 时，CLI 会标明使用随包参考副本。第三方站点不会套用官方副本。更多用法见[匿名发现指南](docs/model-api.md#匿名发现)。

需要验证调用时，确认 API 地址后，在自己的终端运行 `modelsell login`。预览文本请求时，请从 `scope: "api-key"` 的结果中选取 `TEXT_MODEL_ID`。

```sh
modelsell models --type text --compact --json
modelsell schema TEXT_MODEL_ID --json
modelsell run TEXT_MODEL_ID -p "Hello" --dry-run --json
```

看到 `submit: false` 即可结束接入验证。实际生成可能计费，请另行确认。

### Agent 设备授权与离线模拟

先用 `modelsell sandbox --json` 查看离线示例。它只返回模拟结果，不联网、不收费。要访问自己的模型，请确认使用 `modelsell auth --help` 中包含设备授权的新版本，且官网已启用这项功能。

```sh
modelsell auth register --agent --name "My Agent" --json
# 用户在 https://modelsell.com/activate 输入本机显示的验证码并确认工作区
modelsell auth login --device --wait --json
modelsell auth permissions --json
modelsell budget --json
modelsell device models --type text --limit 5 --json
modelsell device describe MODEL_ID --json
modelsell device estimate MODEL_ID --input-tokens 100 --output-tokens 32 --json
modelsell device preview MODEL_ID --endpoint ENDPOINT -p "Hello" --max-tokens 32 --json
```

使用多个配置时，每一步都带上同一个配置名，例如 `--profile robot`。等待确认时，`next` 给出的登录命令会保留该配置名。撤销时也要指定配置，例如 `modelsell auth revoke --profile robot`。

设备授权默认只读。用完整 ID 和 `remote_endpoints` 中的值替换占位符。登录省略 `--wait` 时只检查一次，`pending_claim` 表示仍待用户确认。授权只用于 `https://modelsell.com` 的远程工具，与普通 API Key 登录及本地 stdio MCP 相互独立。不要公开验证码或读取凭据文件。

如需付费，在首次注册时加 `--allow-run`，由用户在官网勾选并设置额度。预览后保留 `submission_id`。取得用户确认后，按原参数执行 `modelsell device run MODEL_ID --endpoint ENDPOINT -p "Hello" --max-tokens 32 --preview-id PREVIEW_ID --confirm --json`。超时或中断先用 `modelsell receipt SUBMISSION_ID --json` 核对，避免重复提交。用 `modelsell device task TASK_ID --endpoint ENDPOINT --json` 查询异步任务。结束时用 `modelsell auth revoke --json` 撤销。详见[设备授权指南](docs/model-api.md#设备授权)。

### 官方接口与本机网络测试

```sh
modelsell network list
modelsell network test --json
modelsell network use --profile default --base-url https://api-cn2.modelsell.cc --yes
```

`list` 离线列出官方接口。美西节点为默认，另有大陆地区加速、香港节点、无界面版本和备用地址。
`test` 无需登录，从本机并行测试每个地址，分别匿名请求三次 `GET /v1/models`，不跟随跳转、不提交模型任务。
每次请求默认等待 4 秒，可用 `--timeout 6` 调整。返回的 `latency_ms` 是成功请求的延迟中位数，
`succeeded` / `attempts` 表示成功次数和总次数。全部失败时仍输出结果，延迟为 `null`。
测试仅反映本机到接口的连通性和延迟，不能预测模型生成速度。

`use` 仅在明确指定账号、官方地址和 `--yes` 后，使用该账号保存的 Key 验证新节点。
原地址也必须是官方节点。加 `--from-url https://api.modelsell.cc` 可在原地址不符时停止。
验证失败或验证期间登录信息有变化时不会覆盖已有配置。自定义地址请通过 `login` 重新登录。
切换时会同步使用原地址且绑定当前账号的 Agent，无需再运行 `configure`。CLI 按凭据命令中的账号名或配置中的原密钥识别绑定，只改接口地址和对应的取密钥命令，保留模型选择、其他供应商和 MCP 注册。不会添加尚未配置的 Agent。
`updated_agents` 列出更新的工具。同步了 Agent 时，输出还包含 `change_id`，可用 `modelsell undo CHANGE_ID --dry-run` 预览并用 `modelsell undo CHANGE_ID` 一起恢复账号和 Agent。若文件在切换后又被修改，撤销会停止。备份与原文件同目录，可能包含密钥。已运行的 Agent 如缓存了旧地址，请重启该 Agent。本机任务历史仍按地址隔离。

### 0.7.0 接入与验证

```sh
modelsell profile add team
modelsell profile list
modelsell profile use team
modelsell doctor --target codex --profile team --json
modelsell agent detect
modelsell agent codex --install --read-only --profile team --dry-run
modelsell configure --target codex --profile team --dry-run --json
```

- 原登录保留为 `default`。`profile add` 使用隐藏输入，验证后才保存，可加 `--base-url https://your-gateway.example`。一次性指定 `--profile` 优先于 `MODELSELL_PROFILE` 和 `profile use`。显式指定账号或使用非默认账号时，忽略环境中的 `MODELSELL_API_KEY` 和 `MODELSELL_BASE_URL`。`profile remove NAME` 只删除未选中的命名登录，保留本机历史。
- `doctor --offline` 只检查本地文件、PATH 和当前版本的只读 MCP 握手。联网检查增加目录、授权、协议与 Key 额度，不提交模型请求。客户端是否已经重载连接，仍需在客户端里确认。`upgrade --check` 单独查询 npm 最新版本并给出升级方式，不会安装。
- `agent` 添加工具，保留主模型。`agent --installed --install --dry-run` 批量预览已检测到的客户端，实际安装只添加缺失的只读注册，跳过冲突。自动注册支持 Codex、Claude Code 和 WorkBuddy。`configure` 会修改主模型，应用前校验全部目标。对准备执行的命令去掉 `--dry-run` 后再运行。用 `undo CHANGE_ID --dry-run` 预览恢复，`undo CHANGE_ID` 执行恢复。受管字段被再次编辑时会停止，原生客户端无法验证安装时请按 `manual_undo` 操作。

```sh
modelsell recommend decision --modality text
modelsell decide MODEL_ID --input "已付款但未到账" --question "是否需要转交账务团队？" --dry-run --json
modelsell run dola-seedream-5-5-261028 --ref-image a.png --ref-image b.png -p "组合主图" --dry-run
modelsell run doubao-seedance-2-6-flash-261215 --ref-image a.png --ref-video https://example.org/motion.mp4 -p "参考镜头运动" --dry-run
modelsell logs --request-id REQUEST_ID
modelsell usage --recent --by-model --json
```

使用当前账号授权的完整模型 ID。`decide` 支持多题判断、分类和评分。Seedance 的参考视频需要托管的 HTTP(S) 地址或可用的 `asset://` ID。`--download ./out --compact --json` 返回文件、类型、字节数和可用的用量，MCP 默认精简已保存的媒体，未下载的内联结果可从 `raw_file` 取回。

任务记录按账号、地址和 Key 隔离，旧记录通过本机 `history --profile default --legacy` 查看，`show` 和 `wait` 也支持 `--legacy`。`logs` 与 `usage --recent` 只统计当前 Key 最近窗口中的匹配记录，默认网关最多返回 1,000 条，消费、退款和净额保留服务器额度单位。详见[调用指南](docs/model-api.md)。

### 项目功能

`modelsell` 同时提供模型 API 调用和编程工具配置。主要能力如下：

| 能力 | 命令与用途 |
| --- | --- |
| 登录管理 | `login` 验证并保存 API Key，`status` 查看配置，`logout` 清除已保存的登录信息 |
| 实时模型目录 | `models` 搜索模型，按图片、视频、3D 或协议筛选；登录后默认展示当前 Key 可用的模型 |
| 参数与协议发现 | `schema`、`run MODEL --help` 查看参数，`endpoints` 查看内置适配器和在线端点 |
| 多模态调用 | `run` 调用文本、图片、视频、音频、3D、向量、重排等能力，按模型选择协议 |
| 流式与实时会话 | `--stream` 输出文本流，`realtime` 通过 WebSocket 收发原生 JSONL 事件 |
| 异步任务管理 | `--no-wait` 提交后返回，`show` 查询，`wait` 恢复等待，`history` 查看本机任务记录 |
| 文件与结果 | `--file` 传入本地文件，`--download` 下载媒体，`--output` 保存原始响应或二进制音频 |
| 原生 API 与自动化 | `request` 调用原生路径，支持 JSON、multipart 和协议头；`--json` 便于脚本处理 |
| 项目默认值与别名 | `init` 创建 `modelsell.json`，`aliases` 查看可复用的模型和参数配置 |
| Agent Skill | `skill install` 为当前项目的 Codex / Claude Code 安装模型调用说明 |
| MCP 与 Codex 插件 | `mcp` 为 Agent 提供模型调用工具；Codex 插件内置该服务（v0.3.0） |
| 配额与价格 | `usage` 查询当前 Key 的 quota，`price` 查询公开价格元信息 |

编程工具配置支持 Codex、Claude Code、Gemini CLI、OpenClaw、OpenCode、Qwen Code、Crush、Factory Droid、Kimi CLI、WorkBuddy、CodeBuddy：

- 交互式配置：运行 `modelsell` 后按提示选择要配置的工具。
- 非交互式配置：适合脚本、自动化部署或快速初始化环境。
- 多工具统一配置：可以一次性配置全部支持的工具，也可以只配置其中一个。
- 默认模型跟随实时目录：按当前 Key 可用的模型自动推荐最新的 GPT（Responses）、
  Claude（Sonnet/Opus/Haiku/Fable）和 Gemini 模型；目录不可用时使用内置默认值。
- Codex：通过 `modelsell auth token` 命令鉴权，Key 不写入 `config.toml`，也不会覆盖
  `~/.codex/auth.json` 里的 ChatGPT 登录。
- Claude Code：写入网关凭据、各模型档位（Sonnet/Opus/Haiku/Fable）和
  `/model` 网关模型发现。应用配置时会移除设置文件中的 `env.ANTHROPIC_MODEL`，让所选模型生效。可用 `undo` 恢复。
- OpenClaw：GPT 走 Responses、Claude 走 Anthropic Messages、其余模型走 Chat
  Completions，并写入真实的上下文长度。
- OpenCode：写入 `modelsell` 自定义 provider 和推荐模型。
- Qwen Code：在 `modelProviders` 中加入 ModelSell 路由（GPT 用 Responses、Claude 用
  Anthropic、其余用 Chat Completions）。重新配置会替换 ModelSell 生成的旧路由。
  若其他 provider 也使用 `MODELSELL_API_KEY`，请先为它指定独立的 `envKey`，避免切换账户时共用新密钥。
- Crush：在 `crushrc` 中写入一段可重复替换的 ModelSell 配置，Key 通过
  `modelsell auth token` 读取，不写入文件。
- Factory Droid：写入 `customModels`，通过 `apiKeyHelper` 读取 Key。
- Kimi CLI：写入 ModelSell provider 与模型，默认使用最新的 Kimi 模型。
- WorkBuddy / CodeBuddy（腾讯）：写入 `models.json` 自定义模型，保留你已有的模型，保存后自动生效。
- 安全备份：写入前会自动备份已有配置文件，备份后缀为 `.bak.<change_id>`。

### 一键安装

macOS 和 Linux 可以使用安装脚本：

```sh
curl -fsSL https://raw.githubusercontent.com/modelsell/modelsell-cli/main/install.sh | sh
```

如果无法访问 GitHub，可以使用备用安装地址：

```sh
curl -fsSL https://static.modelsell.com/modelsell-cli/install.sh | sh
```

Windows PowerShell 可以使用安装脚本：

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/modelsell/modelsell-cli/main/install.ps1 | iex"
```

如果无法访问 GitHub，可以使用备用安装地址：

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://static.modelsell.com/modelsell-cli/install.ps1 | iex"
```

macOS/Linux 安装脚本默认会把 `modelsell` 安装到：

```text
~/.local/bin/modelsell
```

Windows 安装脚本默认会把 `modelsell.exe` 安装到：

```text
%USERPROFILE%\.local\bin\modelsell.exe
```

安装完成后，请在终端输入 `modelsell` 进入配置界面。

如果输入 `modelsell` 后提示“找不到命令”或“无法识别”，可以直接使用安装器显示的完整路径。默认路径如下：

macOS / Linux：

```sh
~/.local/bin/modelsell
```

Windows PowerShell：

```powershell
& "$HOME\.local\bin\modelsell.exe"
```

Windows 安装器也会尝试把安装目录加入用户 `PATH`；重新打开 PowerShell 后即可直接输入 `modelsell`。

### 手动下载

也可以从 GitHub Releases 下载对应平台的二进制文件：

- macOS Apple Silicon: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-darwin-arm64
- macOS Intel: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-darwin-x64
- Linux ARM64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-linux-arm64
- Linux x64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-linux-x64
- Windows x64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-win-x64.exe

macOS / Linux 下载后执行：

```sh
chmod +x modelsell-darwin-arm64
./modelsell-darwin-arm64
```

Windows PowerShell 下载后执行：

```powershell
.\modelsell-win-x64.exe
```

### 模型调用快速上手

```sh
# 登录时隐藏密钥输入
modelsell login
modelsell status

# 查找当前 Key 可用的模型，查看调用参数
modelsell models
modelsell models seedance --type video
modelsell schema gpt-image-2 --json
modelsell run gpt-image-2 --help

# 文本流与图片下载
modelsell run gpt-6-sol -p '用中文解释一下什么是向量数据库' --stream
modelsell run gpt-image-2 -p '清晨海边的小屋，水彩风格' --download ./images
```

模型 ID 以 `modelsell models` 的结果和当前 Key 权限为准。未登录或加 `--all`
时展示公开目录；公开可见不代表当前 Key 有调用权限。

登录信息默认保存在 `~/.config/modelsell/credentials.json`。自动化环境可注入
`MODELSELL_API_KEY`，或通过标准输入使用 `modelsell login --key-stdin`。
API 地址默认为 `https://api.modelsell.cc`，可用 `MODELSELL_BASE_URL` 或
`--base-url` 指定。已保存的 Key 只用于登录时的 API 地址。
使用任一官方接口时，CLI 从 `https://modelsell.cc/api/pricing` 匿名读取公开模型目录和价格。

### 视频、音频、3D 与向量

```sh
# 视频：提交任务后返回 task_id
modelsell run grok-imagine-video -p '镜头缓慢越过海面' --no-wait --json

# 将 TASK_ID 替换为返回的 task_id，恢复等待并下载视频
modelsell wait TASK_ID --download ./videos --json

# Seedance：显式选择原生协议，传入原生参数
modelsell run doubao-seedance-2-0-260128 \
  --endpoint seedance2-native-video -p '镜头缓慢越过海面' \
  -i duration=4 -i watermark=false --json

# 音乐、3D、向量
modelsell run suno_music -p '轻快的夏日纯音乐' -i make_instrumental=true --json
modelsell run Tripo/Tripo-H3.1 -p 'a small red robot' --json
modelsell run text-embedding-v4 --endpoint embeddings \
  -i 'input=["第一段文字","第二段文字"]' --json
```

语音识别和语音合成可使用文件输入与二进制输出。将下面的 `AUDIO_MODEL`
替换为支持相应协议的模型 ID：

```sh
modelsell run AUDIO_MODEL --endpoint transcription --file file=./speech.wav --json
modelsell run AUDIO_MODEL --endpoint speech -p '你好，世界' \
  -i voice=alloy --output ./speech.mp3 --json
```

### 原生参数、文件与脚本

`-p` 将提示词放入对应协议的输入字段；`-i key=value` 可重复使用，支持数组、
对象、嵌套字段，并保留显式 `0` 和 `false`。多轮消息、工具调用和多模态内容
可通过 JSON 文件完整传入；已有 `messages` 等输入字段时不要再叠加 `-p`。

```sh
modelsell run gpt-6-sol --input-file request.json --json
cat request.json | modelsell run gpt-6-sol --input-file - --json
modelsell run gpt-image-2 -p '水彩小屋' --dry-run --json

# 图片编辑使用 multipart 文件输入
modelsell run gpt-image-2 --endpoint openai-image-edit \
  --file image=./photo.png -p '替换为蓝色背景' --download ./edited

# 原生 API：示例文件包含该端点要求的完整 JSON 请求
modelsell request /v1/responses/compact --method POST --input-file compact.json --json
modelsell upload --input-file asset.json
```

JSON 参数中的显式 `@./file` 会读取文件并转为 data URI，要求目标模型支持此格式；
普通路径字符串不会自动读取。`upload` 对应平台 `/api/assets/upload`，接受供应商
定义的 JSON 资源参数，不是通用文件托管服务。

`--json` 将结果写入 stdout，进度写入 stderr；原生响应保留在 `response` 字段。
`--stream --json` 输出 JSONL 事件，调用失败返回非零退出码。
`modelsell realtime MODEL_ID` 以 JSONL 收发实时协议事件，音频编码和输入由调用者提供。

### 任务恢复与下载

```sh
modelsell show TASK_ID --json
modelsell wait TASK_ID --timeout 1200 --json
modelsell history --limit 20 --json

# 查询其他机器提交的任务时，指定对应的查询路径
modelsell wait TASK_ID --fetch-path '/v1/videos/{task_id}' --json
```

异步任务默认每 2 秒查询一次，最长等待 600 秒，可通过 `--poll-interval` 和
`--timeout` 调整。客户端超时后使用 `wait` 恢复等待，无需重复提交。
`history` 只包含本机保存的任务；`--no-wait` 返回表示提交成功，不代表生成完成。

`--download DIR` 保存生成的媒体文件，`download URL --output FILE` 下载指定结果。
下载失败会返回错误，默认不覆盖已有文件；确认替换时使用 `--force`。

### 项目别名与 Agent Skill

运行 `modelsell init` 创建当前目录的 `modelsell.json`，然后设置默认模型或别名：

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
modelsell run hero -p '适合官网的水彩插画' --download ./images
modelsell aliases --json
modelsell skill install
```

Skill 默认安装到当前项目的 `.agents/skills/modelsell/SKILL.md` 和
`.claude/skills/modelsell/SKILL.md`；可通过 `--target codex` 或 `--target claude`
选择目标。项目配置用于共享模型和参数，不存放 API Key。

### Codex 插件

本仓库同时是一个 Codex 插件市场，`plugins/modelsell` 提供 `modelsell`（模型调用）
和 `modelsell-setup`（安装与登录）两个技能，在所有项目中可用，无需逐个项目运行
`skill install`：

```sh
codex plugin marketplace add modelsell/modelsell-cli
codex plugin add modelsell@modelsell
```

插件自带 `modelsell mcp` 服务，需要先安装 CLI。0.8.0 的 `modelsell_discover` 无需登录。查询授权或调用模型前，请使用 `modelsell login` 或私下设置 `MODELSELL_API_KEY`。网络权限和确认提示由客户端决定。只需发现和预览时，可以单独注册 `modelsell mcp --read-only`，避免重复加载插件和服务。

### 从一句话开始

> 请阅读 https://modelsell.com/agent.md ，给当前 Agent 接入 ModelSell，保留主模型，引导我私下登录，按任务挑选授权模型，先预览请求。

[工具接入目录](https://modelsell.com/zh/agent-tools)收录本地 MCP、按站点启用的远程 MCP、主模型配置、手动 API 和 Python SDK 接入。通过 `modelsell agent --json` 获取当前版本的完整列表，`install_supported` 表示 CLI 是否可以代为登记本地服务。以下命令适用于 0.6.0 及以上版本。先用 `modelsell --version` 核对版本。旧版仍可用下方手动 MCP 命令。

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

使用 `modelsell agent codex --remove --dry-run --json` 预览删除范围。确认后执行 `modelsell agent codex --remove --registration-id ID`，将 ID 替换为预览返回的 `registration_id`。如果注册已变化，CLI 会停止删除。此操作只移除选中的本机 ModelSell MCP 服务，保留主模型和其他服务，可通过 `modelsell undo CHANGE_ID` 撤销。打包的独立 CLI 支持在安装时添加 `--bundled`，以自身的绝对路径进行用户级注册。

检查 `authenticated: true`、`scope: "api-key"`，把示例中的 `MODEL_ID` 换成该列表中的文本模型 ID。首次设置以 `submit: false` 为终点。变更默认供应商才需要 `configure`。MCP 输入里的 `@` 按文字处理，文件通过 `files` 显式指定。

### 在 Agent 中使用（MCP）

`modelsell mcp` 是一个 stdio MCP 服务，让 Codex、Claude Code、Gemini CLI 等 Agent
直接调用 当前 Key 授权的 ModelSell 模型：

| 工具 | 用途 |
| --- | --- |
| `modelsell_decide` | 多题决策，支持判断、分类与评分。只读模式仅允许预览 |
| `modelsell_logs` | 最近的 Key 日志或按模型汇总，仅完整模式可用 |
| `modelsell_discover` | 匿名读取公开模型、能力、Schema、指南、操作目录和 OpenAPI，支持只读模式 |
| `modelsell_list_models` | 搜索并筛选模型，登录后默认返回当前 Key 授权的模型 |
| `modelsell_describe_model` | 查看模型的协议、路径、参数和 `docs_url` |
| `modelsell_run_model` | 调用模型，支持 prompt、原生参数、文件上传、下载和 dry-run |
| `modelsell_get_task` | 查询或继续等待异步任务，不会重复提交 |
| `modelsell_list_tasks` | 查看本机记录的任务 |
| `modelsell_api_request` | 调用原生 API 路径 |
| `modelsell_recommend_model` | 根据任务、模态、协议和可比的价格筛选授权模型 |
| `modelsell_estimate_cost` | 估算公开基础费率，动态计费或信息不足时返回空值 |
| `modelsell_get_balance` | 查看当前 Key 额度，单位为服务器 quota |
| `modelsell_status` | 查看登录状态（不返回 Key） |

```sh
claude mcp add modelsell -- modelsell mcp
codex mcp add modelsell -- modelsell mcp
gemini mcp add modelsell modelsell mcp
```

视频等长任务可能超过客户端的工具超时：可以调大超时（Codex 插件已设为 900 秒），
或用 `wait: false` 提交后再用 `modelsell_get_task` 继续等待。命令行里也可以用
`modelsell models --compact --json` 获取适合 Agent 阅读的精简目录。

### 配额、价格与能力范围

```sh
modelsell usage --json
modelsell price gpt-image-2 --json
modelsell endpoints --json
```

`usage` 返回当前 Key 的服务器 quota，不是账户现金余额；`price` 返回公开元信息，
不是当前用户分组的精确报价。参数帮助来自在线端点元信息和协议默认值，可能不完整；
供应商专有参数可用 `-i` 或 `--input-file` 传入。

CLI 提供 Modelsell 已接入能力的协议入口，具体可用性取决于服务端支持和 Key 权限。
目录和协议覆盖不代表每个模型均已完成真实生成验证。完整行为、协议列表及边界见
[模型调用指南](docs/model-api.md)；设计参考见 [WaveSpeed CLI 调研记录](docs/wavespeed-cli-research.md)。

### 编程工具配置

交互式配置：

```sh
modelsell
```

配置全部支持的工具：

```sh
modelsell login
modelsell configure --target all --use-login --yes
```

只配置一个工具：

```sh
modelsell configure --target codex --use-login --yes
```

支持的 `--target` 值：

```text
all, codex, claude, gemini, openclaw, opencode, qwen, crush, droid, kimi, workbuddy, codebuddy
```

可以用 `--<target>-model` 为单个工具指定模型，例如 `--qwen-model qwen3.7-plus`。

也可以通过环境变量传入 API Key：

```sh
modelsell configure --target codex --yes  # MODELSELL_API_KEY supplied by the environment
```

### 写入的配置文件

- Codex: `~/.codex/config.toml`、`~/.config/modelsell/credentials.json`
- Claude Code: `~/.claude/settings.json`
- Gemini CLI: `~/.gemini/settings.json`、`~/.gemini/.env`（Gemini CLI 只在受信任的目录加载 `.env`）
- OpenClaw: `~/.openclaw/openclaw.json`、`~/.openclaw/.env`
- OpenCode: `~/.config/opencode/opencode.json`（已有 `opencode.jsonc` 时更新该文件）
- Qwen Code: `~/.qwen/settings.json`
- Crush: `~/.config/crush/crushrc`、`~/.config/modelsell/credentials.json`
- Factory Droid: `~/.factory/settings.json`、`~/.config/modelsell/credentials.json`
- Kimi CLI: `~/.kimi/config.toml`
- WorkBuddy: `~/.workbuddy/models.json`
- CodeBuddy: `~/.codebuddy/models.json`

## English

### 0.8.0 Browse public models and check access

`modelsell discover` defaults to the site overview. It never sends an API key or submits a model request, even when signed in. Find image models that accept text, then replace `MODEL_ID` with an exact ID from the results, including any slashes.

```sh
modelsell discover --json
modelsell discover models --type image --modality text --limit 5 --json
modelsell discover schema MODEL_ID --json
modelsell discover guide MODEL_ID
modelsell discover actions generate_image --json
```

Use `modelsell discover capabilities --json` for available filters and `modelsell discover openapi --json` for common model API definitions.
`discover models` returns up to 20 matches by default. Combine `--type`, `--modality`, `--capability` and `--endpoint` to narrow the search. Set `--limit` from 1 to 100 and `--offset` to skip earlier matches. Sites advertising `model_search` filter and paginate server-side. Older catalogs are filtered locally. The same filters work with `models`, which defaults to the current key’s authorized scope when signed in.

Check `source`. Older sites can supply model metadata through `/api/pricing`. If the official site lacks the action directory or OpenAPI document, the CLI labels the bundled reference it uses. Third-party sites never inherit those references.

To verify access, confirm your API origin and run `modelsell login` in your private terminal. For this text preview, choose `TEXT_MODEL_ID` from results with `scope: "api-key"`.

```sh
modelsell models --type text --compact --json
modelsell schema TEXT_MODEL_ID --json
modelsell run TEXT_MODEL_ID -p "Hello" --dry-run --json
```

Stop at `submit: false` for setup. Obtain separate approval for billable generation.

### Scoped device grants and offline simulation

Use `modelsell sandbox --json` to simulate a request locally. No model is called. For the steps below, check `modelsell auth --help` for device support. The official site must enable remote MCP.

```sh
modelsell auth register --agent --name "My Agent" --json
# Open https://modelsell.com/activate privately and confirm the code and workspace
modelsell auth login --device --wait --json
modelsell auth permissions --json
modelsell budget --json
modelsell device models --type text --limit 5 --json
modelsell device describe MODEL_ID --json
modelsell device estimate MODEL_ID --input-tokens 100 --output-tokens 32 --json
modelsell device preview MODEL_ID --endpoint ENDPOINT -p "Hello" --max-tokens 32 --json
```

With multiple profiles, use the same flag at every step, for example `--profile robot`. While approval is pending, the login command in `next` keeps that profile selected. Specify it when revoking access too, for example `modelsell auth revoke --profile robot`.

Access defaults to read-only. Choose an exact ID and one of its `remote_endpoints`. Omit `--wait` to poll once and check `authenticated` before continuing. Device grants only apply to remote tools at `https://modelsell.com`. They are kept separate from your ordinary API key and local stdio MCP. Keep the verification code private.

For paid access, add `--allow-run` to the initial registration, then choose a spending allowance on the website. Retain the preview's `submission_id`. After user approval, use exactly the same inputs with `modelsell device run MODEL_ID --endpoint ENDPOINT -p "Hello" --max-tokens 32 --preview-id PREVIEW_ID --confirm --json`. On interruption, check `modelsell receipt SUBMISSION_ID --json` before considering another submission. Resume an async query with `modelsell device task TASK_ID --endpoint ENDPOINT --json`. Revoke with `modelsell auth revoke --json`.

### Official API addresses and local network testing

```sh
modelsell network list
modelsell network test --json
modelsell network use --profile default --base-url https://api-cn2.modelsell.cc --yes
```

`list` shows the built-in official addresses offline. From this computer, `test` checks
the nodes in parallel with three anonymous `GET /v1/models` requests per node.
It skips redirects and submits no model jobs. Each request times out after four
seconds by default. Use `--timeout 6` to allow six seconds per request. Check
`succeeded` and `attempts` alongside the median successful latency in `latency_ms`.
Even when all nodes fail, the CLI returns results with null latency. These measurements
cover network reachability and do not predict model generation speed.

`use` requires a named profile (including `default`), an official address and `--yes`.
It validates the saved key at the new node before saving, and stops if the login
changes during validation. Add `--from-url https://api.modelsell.cc` to require a
specific starting address. For custom gateways, use `login` again. Task history stays
separate by address. The switch automatically updates configured agents that use the
old address and match the profile in their credential helper or the saved key in
their settings. It preserves model choices, other providers and MCP registrations.
Restart an agent if it caches the old address.

The JSON result lists `updated_agents`. When agents were updated, use the returned
`change_id` with `modelsell undo CHANGE_ID --dry-run` to preview restoring the
profile and all affected agents together. Remove `--dry-run` to apply. Undo stops
if any affected file has changed. Private backups next to these files may contain keys.

### Getting started with 0.7.0

```sh
modelsell profile add team
modelsell profile use team
modelsell doctor --target codex --profile team --json
modelsell agent detect
modelsell agent --installed --install --profile team --dry-run
modelsell configure --target codex --profile team --dry-run --json
modelsell recommend decision --modality text
modelsell decide MODEL_ID --input "Payment missing" --question "Send to billing?" --dry-run
modelsell run dola-seedream-5-5-261028 --ref-image a.png --ref-image b.png -p "Combine" --dry-run
modelsell logs --request-id REQUEST_ID
modelsell usage --recent --by-model --json
```

- Existing credentials stay under `default`. Add a profile with an optional `--base-url`. `--profile` takes precedence over `MODELSELL_PROFILE` and the active login. Explicit and non-default profiles ignore ambient key and base URL overrides. `profile remove NAME` clears an inactive named login and preserves history. Tasks are isolated by profile, origin and key. Use `--profile default --legacy` with local `history`, `show` or `wait` for pre-0.7 records.
- `doctor --offline` checks local paths, registrations and a read-only MCP handshake with the current CLI. Confirm the connection in your client after restarting it. Online checks also verify model access and key quota. `upgrade --check` contacts npm for the latest stable version and prints instructions without installing anything.
- Batch MCP setup adds missing read-only registrations in detected supported clients. `configure` changes the main provider. Remove `--dry-run` on the desired command to apply it. Preview reversal with `undo CHANGE_ID --dry-run` and apply with `undo CHANGE_ID`. Conflicting edits stop recovery. If native registration cannot be verified, follow `manual_undo`.
- Use an authorized ID and repeat `--question` for predicates, choices or scoring. Repeat `--ref-image`, `--ref-video` and `--ref-audio` where supported. Seedance reference videos require a hosted HTTP(S) URL or an accepted `asset://` ID. Add `--download ./out --compact --json` for file summaries. MCP automatically summarizes saved media and returns `raw_file` for inline media without a download target.
- Recent usage covers matching rows in the current key’s recent window (normally up to 1,000). Charges, refunds and net consumption use server quota units. Keep the submission `request_id` for follow-up. Async results may also include `query_request_id`.

### What It Does

`modelsell` provides direct model API access alongside coding agent setup.
Main features:

| Feature | Commands and behavior |
| --- | --- |
| Authentication | `login` validates and stores a key; `status` inspects settings; `logout` clears stored credentials |
| Live model discovery | `models` searches and filters the catalog; authenticated listings default to models available to your key |
| Parameter discovery | `schema`, `run MODEL --help`, and `endpoints` expose model metadata and protocol information |
| Multimodal requests | `run` supports text, images, video, audio, 3D, embeddings, reranking, and model-specific protocols |
| Streaming and realtime | `--stream` streams text; `realtime` exchanges native JSONL events over WebSocket |
| Async tasks | `--no-wait` returns after submission; `show`, `wait`, and `history` retrieve and resume locally recorded tasks |
| Files and outputs | `--file` supplies local files; `--download` saves media; `--output` saves raw responses or binary audio |
| Native APIs and scripting | `request` supports native paths, JSON, multipart, and protocol headers; `--json` provides structured output |
| Project aliases | `init` creates `modelsell.json`; `aliases` lists reusable model and parameter settings |
| Agent skills | `skill install` adds model invocation guidance for Codex and Claude Code in the current project |
| MCP and Codex plugin | `mcp` gives agents model invocation tools; the Codex plugin bundles it (v0.3.0) |
| Quota and pricing | `usage` retrieves key quota; `price` retrieves public pricing metadata |

Agent setup supports Codex, Claude Code, Gemini CLI, OpenClaw, OpenCode, Qwen Code, Crush, Factory Droid, Kimi CLI, WorkBuddy, and CodeBuddy:

- Interactive setup: run `modelsell` and follow the prompts.
- Non-interactive setup: useful for scripts, automation, and environment
  bootstrap.
- Multi-tool configuration: configure every supported tool at once, or choose a
  single target.
- Live default models: the newest GPT (Responses), Claude (Sonnet/Opus/Haiku/
  Fable) and Gemini models available to your key are suggested from the live
  catalog, with built-in defaults when it is unreachable.
- Codex: authenticates through `modelsell auth token`, so the key stays out of
  `config.toml` and a ChatGPT login in `~/.codex/auth.json` is left alone.
- Claude Code: gateway credential, per-tier models (Sonnet/Opus/Haiku/Fable)
  and gateway model discovery for `/model`.
- OpenClaw: GPT via Responses, Claude via Anthropic Messages, other models via
  Chat Completions, with real context windows.
- OpenCode: a `modelsell` custom provider with recommended models.
- Qwen Code: ModelSell routes in `modelProviders` (GPT via Responses, Claude via
  Anthropic, others via Chat Completions), leaving other providers untouched.
- Crush: a replaceable ModelSell block in `crushrc`; the key is read through
  `modelsell auth token` and never written to the file.
- Factory Droid: `customModels` entries that read the key with `apiKeyHelper`.
- Kimi CLI: ModelSell providers and models, defaulting to the newest Kimi model.
- WorkBuddy / CodeBuddy (Tencent): custom models in `models.json`, keeping your existing models; changes apply without a restart.
- Safe backups: existing config files are backed up before writes with a
  `.bak.<change_id>` suffix.

### One-Line Install

On macOS and Linux, install with:

```sh
curl -fsSL https://raw.githubusercontent.com/modelsell/modelsell-cli/main/install.sh | sh
```

If GitHub is not accessible, use the fallback installer:

```sh
curl -fsSL https://static.modelsell.com/modelsell-cli/install.sh | sh
```

On Windows PowerShell, install with:

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://raw.githubusercontent.com/modelsell/modelsell-cli/main/install.ps1 | iex"
```

If GitHub is not accessible, use the fallback installer:

```powershell
powershell -ExecutionPolicy Bypass -c "irm https://static.modelsell.com/modelsell-cli/install.ps1 | iex"
```

The macOS/Linux installer writes the binary to:

```text
~/.local/bin/modelsell
```

The Windows installer writes the binary to:

```text
%USERPROFILE%\.local\bin\modelsell.exe
```

After installation, type `modelsell` in your terminal to open the setup UI.

If `modelsell` is not found or recognized, use the full path printed by the
installer. The default paths are:

macOS / Linux:

```sh
~/.local/bin/modelsell
```

Windows PowerShell:

```powershell
& "$HOME\.local\bin\modelsell.exe"
```

The Windows installer also attempts to add the install directory to your user
`PATH`. Open a new PowerShell window before trying `modelsell` again.

### Manual Download

You can also download a binary from GitHub Releases:

- macOS Apple Silicon: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-darwin-arm64
- macOS Intel: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-darwin-x64
- Linux ARM64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-linux-arm64
- Linux x64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-linux-x64
- Windows x64: https://github.com/modelsell/modelsell-cli/releases/latest/download/modelsell-win-x64.exe

After downloading on macOS / Linux:

```sh
chmod +x modelsell-darwin-arm64
./modelsell-darwin-arm64
```

After downloading on Windows PowerShell:

```powershell
.\modelsell-win-x64.exe
```

### Model Quick Start

```sh
# Enter your key without displaying it
modelsell login
modelsell status

# Discover available models and inspect parameters
modelsell models
modelsell models seedance --type video
modelsell schema gpt-image-2 --json
modelsell run gpt-image-2 --help

# Stream text and download an image
modelsell run gpt-6-sol -p 'Explain vector databases' --stream
modelsell run gpt-image-2 -p 'A seaside cottage in watercolor' --download ./images
```

Choose model IDs from `modelsell models` according to your key's permissions.
Without a key, or with `--all`, the command shows the public catalog; visibility
does not grant access.

Credentials default to `~/.config/modelsell/credentials.json`. For automation,
inject `MODELSELL_API_KEY` or use `modelsell login --key-stdin`.
The API defaults to `https://api.modelsell.cc`. Override it with
`MODELSELL_BASE_URL` or `--base-url`. Stored keys are only used with the API
address they were saved for. For all official API addresses, the CLI fetches the
public catalog and pricing from `https://modelsell.cc/api/pricing` without an API key.

### Video, Audio, 3D, and Embeddings

```sh
# Submit a video task, then replace TASK_ID with the returned task_id
modelsell run grok-imagine-video -p 'A slow flight over the ocean' --no-wait --json
modelsell wait TASK_ID --download ./videos --json

# Select a native protocol and supply native parameters
modelsell run doubao-seedance-2-0-260128 \
  --endpoint seedance2-native-video -p 'A slow flight over the ocean' \
  -i duration=4 -i watermark=false --json

modelsell run suno_music -p 'An upbeat summer instrumental' -i make_instrumental=true --json
modelsell run Tripo/Tripo-H3.1 -p 'a small red robot' --json
modelsell run text-embedding-v4 --endpoint embeddings \
  -i 'input=["First passage","Second passage"]' --json
```

For transcription or speech synthesis, replace `AUDIO_MODEL` with a model that
supports the corresponding protocol:

```sh
modelsell run AUDIO_MODEL --endpoint transcription --file file=./speech.wav --json
modelsell run AUDIO_MODEL --endpoint speech -p 'Hello, world' \
  -i voice=alloy --output ./speech.mp3 --json
```

### Native Parameters, Files, and Automation

`-p` places a prompt in the selected protocol's input field. Repeatable
`-i key=value` parameters support arrays, objects, nested fields, and explicit
`0` and `false` values. Use a JSON file for conversations, tool calls, or
multimodal inputs. Do not combine `-p` with existing input fields such as `messages`.

```sh
modelsell run gpt-6-sol --input-file request.json --json
cat request.json | modelsell run gpt-6-sol --input-file - --json
modelsell run gpt-image-2 -p 'A watercolor cottage' --dry-run --json

modelsell run gpt-image-2 --endpoint openai-image-edit \
  --file image=./photo.png -p 'Replace the background with blue' --download ./edited

# Supply complete, endpoint-specific JSON request files
modelsell request /v1/responses/compact --method POST --input-file compact.json --json
modelsell upload --input-file asset.json
```

An explicit `@./file` in JSON parameters reads a local file as a data URI when
the model supports that format. Plain path strings are passed unchanged.
`upload` calls `/api/assets/upload` with provider-specific JSON resource fields;
it is not a general file hosting service.

`--json` writes results to stdout and progress to stderr, preserving the native
response in `response`. `--stream --json` emits JSONL events. Failures return
nonzero exit codes. `modelsell realtime MODEL_ID` exchanges JSONL realtime
events; callers supply encoded audio and input events.

### Resume Tasks and Save Results

```sh
modelsell show TASK_ID --json
modelsell wait TASK_ID --timeout 1200 --json
modelsell history --limit 20 --json

# Supply a polling path for tasks created on another machine
modelsell wait TASK_ID --fetch-path '/v1/videos/{task_id}' --json
```

Async tasks are polled every 2 seconds for up to 600 seconds by default; adjust
with `--poll-interval` and `--timeout`. After a client timeout, use `wait` to
resume without resubmitting. `history` only covers local records. A successful
`--no-wait` submission does not mean generation has finished.

Use `--download DIR` to save generated media or `download URL --output FILE`
to download a specific result. Download failures return errors. Existing files
are preserved unless `--force` is supplied.

### Project Aliases and Agent Skills

Run `modelsell init`, then edit `modelsell.json` in your current directory:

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
modelsell run hero -p 'A watercolor illustration for a website' --download ./images
modelsell aliases --json
modelsell skill install
```

Skills are installed into `.agents/skills/modelsell/SKILL.md` and
`.claude/skills/modelsell/SKILL.md` in the current project. Use `--target codex`
or `--target claude` to select one. Project configuration shares models and
parameters, not API keys.

### Codex Plugin

This repository is also a Codex plugin marketplace. `plugins/modelsell` ships
the `modelsell` (model invocation) and `modelsell-setup` (install and sign-in)
skills for every project, without running `skill install` per project:

```sh
codex plugin marketplace add modelsell/modelsell-cli
codex plugin add modelsell@modelsell
```

Install the CLI to use the plugin’s bundled `modelsell mcp` server. In 0.8.0, `modelsell_discover` works without a login. Sign in privately with `modelsell login` or `MODELSELL_API_KEY` to check access or run models. Client policy controls network access and approval prompts. For discovery only, register `modelsell mcp --read-only` separately and avoid loading two servers.

On deployments supporting `agent-v1`, inspect `protocol_scope` and `catalog_only` when choosing an endpoint. With `basis: eligible-group-rates`, estimates report the scenario range in `estimated_range_usd`. Budget filters compare the upper end. Older gateways use public base prices. For clients that cannot run a local process, see [remote MCP availability and browser authorization](https://modelsell.com/docs/apps/modelsell-cli/remote-mcp).

### Connect an agent in one message

> Read https://modelsell.com/agent.md and connect ModelSell to this agent. Keep my main model, help me sign in privately, and select authorized models for each task. Preview the request first.

Find your client in the [setup directory](https://modelsell.com/agent-tools). It covers local tools, optional remote MCP, provider setup, manual API and Python SDK integrations. Run `modelsell agent --json` for the installed version’s list. Check `install_supported` before requesting automatic registration. Check `modelsell --version` first. These commands require v0.6.0 or later. Earlier versions support the manual MCP registrations below.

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

This example registers a read-only server in Codex. Choose `claude` or `workbuddy` instead for Claude Code or WorkBuddy. Without `--install` you only get a plan. Omitting `--read-only` on first registration enables billable tools. Review conflicting registrations in the client before changing them.

Preview removal with `modelsell agent codex --remove --dry-run --json`. Pass the returned `registration_id` to `modelsell agent codex --remove --registration-id ID` to remove that exact local registration. A changed entry blocks removal. Other servers and the primary model are preserved. Use `modelsell undo CHANGE_ID` to restore the entry. Standalone builds also accept `--bundled` during installation to register the executable by absolute path at user scope.

Verify `authenticated: true` and `scope: "api-key"`. Replace `MODEL_ID` with an authorized text model ID. Finish setup at `submit: false`. Use `configure` only for a provider change. MCP treats @ as literal text. Use `files` for explicit uploads.

### Use From Agents (MCP)

`modelsell mcp` is a stdio MCP server that lets Codex, Claude Code, Gemini CLI
and other agents call the ModelSell models available to the current key.

| Tool | Purpose |
| --- | --- |
| `modelsell_decide` | Predicates, choices and scores. Preview only in read-only mode |
| `modelsell_logs` | Recent key logs or per-model totals in full mode |
| `modelsell_discover` | Read public models, capabilities, schemas, guides, actions and OpenAPI anonymously, including in read-only mode |
| `modelsell_list_models` | Search and filter models, scoped to your key by default when signed in |
| `modelsell_describe_model` | Protocol, path, parameters and `docs_url` for a model |
| `modelsell_run_model` | Run a model with a prompt, native input, uploads, downloads or dry-run |
| `modelsell_get_task` | Check or resume an async task without resubmitting |
| `modelsell_list_tasks` | Tasks recorded on this machine |
| `modelsell_api_request` | Native API paths |
| `modelsell_recommend_model` | Filter authorized models by task, modality, protocol and comparable costs |
| `modelsell_estimate_cost` | Estimate published base rates, returning null for unsupported pricing |
| `modelsell_get_balance` | Inspect the current key’s quota in server units |
| `modelsell_status` | Login state (never returns the key) |

```sh
claude mcp add modelsell -- modelsell mcp
codex mcp add modelsell -- modelsell mcp
gemini mcp add modelsell modelsell mcp
```

Video and other long jobs can exceed a client's tool timeout. Raise it (the
Codex plugin uses 900 seconds) or submit with `wait: false` and resume with
`modelsell_get_task`. On the command line, `modelsell models --compact --json`
returns a token-light catalog for agents.

### Quota, Pricing, and Coverage

```sh
modelsell usage --json
modelsell price gpt-image-2 --json
modelsell endpoints --json
```

`usage` returns the current key's quota in server units, not an account cash
balance. `price` returns public metadata, not an exact quote for your pricing
group. Parameter help combines live endpoint metadata with protocol defaults
and may be incomplete; pass provider-specific fields with `-i` or `--input-file`.

The CLI exposes capabilities implemented by Modelsell; availability depends on
server support and key permissions. Catalog and protocol coverage does not mean
every model has been verified with a real generation request. See the
[model invocation guide](docs/model-api.md) and
[WaveSpeed CLI research notes](docs/wavespeed-cli-research.md) for details (Chinese).

### Coding Agent Setup

Interactive setup:

```sh
modelsell
```

Configure all supported tools:

```sh
modelsell login
modelsell configure --target all --use-login --yes
```

Configure one target:

```sh
modelsell configure --target codex --use-login --yes
```

Supported `--target` values:

```text
all, codex, claude, gemini, openclaw, opencode, qwen, crush, droid, kimi, workbuddy, codebuddy
```

Use `--<target>-model` to choose a model for one tool, for example `--qwen-model qwen3.7-plus`.

You can also pass the API key through an environment variable:

```sh
modelsell configure --target codex --yes  # MODELSELL_API_KEY supplied by the environment
```

### Written Files

- Codex: `~/.codex/config.toml`, `~/.config/modelsell/credentials.json`
- Claude Code: `~/.claude/settings.json`
- Gemini CLI: `~/.gemini/settings.json`, `~/.gemini/.env` (Gemini CLI loads `.env` only in trusted folders)
- OpenClaw: `~/.openclaw/openclaw.json`, `~/.openclaw/.env`
- OpenCode: `~/.config/opencode/opencode.json` (or an existing `opencode.jsonc`)
- Qwen Code: `~/.qwen/settings.json`
- Crush: `~/.config/crush/crushrc`, `~/.config/modelsell/credentials.json`
- Factory Droid: `~/.factory/settings.json`, `~/.config/modelsell/credentials.json`
- Kimi CLI: `~/.kimi/config.toml`
- WorkBuddy: `~/.workbuddy/models.json`
- CodeBuddy: `~/.codebuddy/models.json`

## Local Development

```sh
npm install
npm link
```

Build release binaries locally:

```sh
npm run build
```
