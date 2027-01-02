# ModelSell for Windows

Windows 10 / 11 x64 桌面工具。应用使用 Go、Wails 和系统 WebView2，内置从同一份源码构建的 ModelSell CLI。打开应用和配置已有 Agent 无需另装 Node.js 或全局 CLI。应用跟随系统明暗模式，在支持的系统上使用 Mica 背景，品牌和 [Agent 图标](../macOS/Sources/ModelSell/Branding/Sources.md)均已打包。

## 首次使用

1. 运行 `ModelSell-Setup-<版本>-x64.exe`，安装到当前用户的 `%LOCALAPPDATA%\Programs\ModelSell`，从开始菜单启动。使用便携包时，先将整个 `ModelSell` 目录解压到固定位置，再打开 `ModelSell.exe`。请保留 `helpers` 和 `licenses`。
2. 点击“前往官网登录”，在默认浏览器中核对网站、账户、额度和有效期。确认授权后，允许浏览器打开 ModelSell。已有密钥时可选“使用 API Key”。未登录也能安装工具、配置 MCP 或测试网络。
3. 在“Agent”页选择已安装的工具，或点“添加 Agent”。选择自动推荐或指定模型，预览配置路径和凭据提示，确认后重启对应工具。WorkBuddy、CodeBuddy 和 Droid 还需在客户端选择自定义模型。
4. 在“MCP”页选择客户端和权限。安装后重启客户端，检查工具列表。主模型和 MCP 可以独立配置。

本地构建包未经代码签名。首次启动可能遇到 Windows 发布者提示。缺少 Microsoft Edge WebView2 运行环境时，请根据提示安装。

## 单窗口操作

| 页面 | 快捷键 | 常用操作 |
| --- | --- | --- |
| 首页 | Ctrl+1 | 查看当前 Key 额度、近期消费、Token 和常用 Agent，点击模型图例打开对应日志 |
| 用量 | Ctrl+2 | 按模型汇总，按模型或请求 ID 搜索最近的日志 |
| Agent | Ctrl+3 | 检测本机工具、安装软件、预览并应用模型配置，查阅接入指南 |
| MCP | Ctrl+4 | 查看 CLI 自检、客户端注册状态、安装和删除注册 |
| 节点 | Ctrl+5 | 匿名测速、复制接口地址、切换并同步当前账户的 Agent |

使用 Ctrl+N 添加工具，Ctrl+, 管理账户，Ctrl+R 或 F5 刷新。右上角的撤销按钮可以预览和恢复最近的配置，也可输入已有的变更 ID。配置被其他程序更改时，先重新检测并核对变更范围。

- 用量使用服务端额度单位，Key 限额与账户余额分开。统计覆盖最近一批记录，最多 1,000 条。图表按消费额度计算，净消耗另扣退款。
- 节点页读取 CLI 的[官方线路列表](../src/api/nodes.json)。每条线路匿名测试三次，显示成功请求的延迟中位数。测速不会自动切换线路。登录后手动切换会先验证密钥，再同步匹配该账户的 Agent 并保留模型。未绑定 Agent 时可直接切回原线路。
- MCP 支持为 Codex CLI、Claude Code 和 WorkBuddy 安装用户级注册。删除只影响预览中指定的范围。若 Claude Code 在主目录还有其他范围的注册，预览会提示删除后仍会生效的权限。默认只读，共 9 项工具。可匿名查看公开目录、模型指南和操作说明。完整模式共 13 项工具，可读写文件并发起计费请求。仅向可信客户端授予完整权限。手动接入指南中的 `modelsell` 命令需要能够在 PATH 中找到 CLI。
- Codex CLI、Claude Code、Gemini CLI、OpenClaw、Qwen Code、Crush、Factory Droid 和 CodeBuddy Code 支持 npm 安装。需要标准安装的 Node.js 及随附的 npm，具体版本由对应软件包校验。安装前可核对命令，安装位置为 `%APPDATA%\npm`。WorkBuddy、OpenCode 和 Kimi CLI 提供官方安装入口。Kimi 只支持已有旧版配置。
- 安装程序按当前用户安装，不改系统 PATH。升级前先退出应用和仍在使用内置 CLI 的 Agent。移动便携版或卸载前，请先删除指向内置 CLI 的 MCP 注册，撤销或调整引用该路径的凭据助手。卸载会保留登录、Agent 配置和备份。

## 账户与凭据

应用记住最后选择的账户，可以单独更改终端默认账户。登录与配置沿用 CLI 的 `%USERPROFILE%\.config\modelsell` 目录，也支持绝对路径的 `MODELSELL_CONFIG_DIR` 和 `XDG_CONFIG_HOME`。部分 Agent 会把密钥写入配置文件，预览时会明确标注。请妥善保护该目录、对应配置和备份。

官网目前共用桌面授权入口，授权页和新密钥可能显示 **ModelSell Mac**。仅在点击官网登录时注册当前用户的回跳协议 `com.modelsell.cli.mac://auth/callback`。若其他应用已占用协议，可直接使用 API Key。应用只接受本次登录的回调，等待时间为十分钟。密钥在 Go 进程中兑换，经标准输入交给内置 CLI，仅在所选官方节点验证成功后保存。保存失败可以直接重试。离开页面后，未保存的密钥会被丢弃。移除本机登录不会撤销官网密钥，如需停用请到[官网密钥管理](https://modelsell.com/keys)处理。

## 构建与测试

开发环境需 Node.js 22 或 24、Go 1.26、Chrome 或 Edge。构建安装程序另需 NSIS 3，确保 `makensis` 在 PATH 中，或将 `MAKENSIS` 设为编译器完整路径。可用 `CHROME_PATH` 指定本地浏览器。从仓库根目录执行以下命令。

```sh
npm ci
cd windows
npm ci
npm test
npm run package
```

`npm test` 会生成界面资源，使用隔离的浏览器和模拟数据跑交互测试，并运行 Go 测试。在 macOS 和 Linux 上还会用临时配置及本地测试接口验证真实 CLI。直接执行 Windows 目标的 Go 命令前，请先执行 `npm run ui` 生成嵌入资源。

`npm run build` 生成 `dist/ModelSell/`、便携 ZIP 和 SHA-256 校验文件。`npm run package` 还会构建安装程序和对应校验文件。支持在 macOS 上交叉编译。首次构建需要下载依赖以及打包 CLI 所需的 Node.js 运行时。

在 Windows 上构建后，从 `windows` 目录执行以下检查。集成测试通过本地模拟接口验证内置 CLI。使用 `-Launch` 时需要可交互桌面、WebView2 及没有其他 ModelSell 实例的测试环境。

```powershell
$env:MODELSELL_TEST_BUNDLE = '1'
go test -count=1 -run TestCLIIntegration -v ./internal/bridge
pwsh -NoProfile -File scripts/smoke.ps1 -Launch
```

[Windows desktop 工作流](../.github/workflows/windows.yml)按需手动运行，在干净的 Windows 环境中验证路径、启动首页、CLI、MCP、安装中断恢复、覆盖升级、卸载和校验文件。默认仅验证，勾选 `upload` 才保留未签名的构建产物。不会自动发布。真实网页登录回跳、第三方 Agent 安装及客户端加载仍需在 Windows 桌面中验证。
