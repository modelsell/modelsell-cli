// Package bridge limits the desktop UI to the bundled CLI's configuration,
// account and read-only reporting operations.
package bridge

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

type Client struct {
	helper string
	home   string
	env    []string
}

func New() (*Client, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, errors.New("无法确定应用位置。")
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return nil, errors.New("无法确定本机用户目录。")
	}
	return newClient(filepath.Dir(exe), home)
}

func newClient(dir, home string) (*Client, error) {
	helpers := filepath.Join(dir, "helpers")
	helper := filepath.Join(helpers, "modelsell.exe")
	folder, errDir := os.Lstat(helpers)
	file, errFile := os.Lstat(helper)
	if !filepath.IsAbs(dir) || errDir != nil || !folder.IsDir() || errFile != nil || !file.Mode().IsRegular() {
		return nil, errors.New("找不到内置 ModelSell CLI，请解压完整的应用目录后重试。")
	}
	env, err := environment(home)
	if err != nil {
		return nil, err
	}
	return &Client{helper: helper, home: home, env: env}, nil
}

// Never pass through MODELSELL_API_KEY, MODELSELL_PROFILE, NODE_OPTIONS,
// PKG_EXECPATH or a terminal's working directory. Include user-level package
// locations so a just-installed Agent is visible before the next sign-in.
func environment(home string) ([]string, error) {
	env := []string{"USERPROFILE=" + home, "HOME=" + home}
	for _, name := range []string{"SystemRoot", "SystemDrive", "TEMP", "TMP", "TMPDIR", "APPDATA", "LOCALAPPDATA", "LANG", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "ALL_PROXY"} {
		if value := os.Getenv(name); value != "" {
			env = append(env, name+"="+value)
		}
	}
	for _, name := range []string{"XDG_CONFIG_HOME", "MODELSELL_CONFIG_DIR", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "WORKBUDDY_CONFIG_DIR", "CODEBUDDY_CONFIG_DIR"} {
		if value := os.Getenv(name); value != "" {
			if !filepath.IsAbs(value) {
				return nil, fmt.Errorf("%s 需要使用绝对路径，请修改后重启应用。", name)
			}
			env = append(env, name+"="+filepath.Clean(value))
		}
	}
	var paths []string
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if filepath.IsAbs(dir) {
			paths = append(paths, dir)
		}
	}
	for _, child := range []string{".local/bin", ".bun/bin", ".opencode/bin", "scoop/shims"} {
		paths = append(paths, filepath.Join(home, child))
	}
	for name, children := range map[string][]string{
		"APPDATA":      {"npm"},
		"ProgramFiles": {"nodejs", "WorkBuddy", "CodeBuddy"},
		"LOCALAPPDATA": {"Programs/nodejs", "Programs/WorkBuddy", "Programs/CodeBuddy", "Microsoft/WinGet/Links", "Microsoft/WindowsApps"},
	} {
		if dir := os.Getenv(name); filepath.IsAbs(dir) {
			for _, child := range children {
				paths = append(paths, filepath.Join(dir, child))
			}
		}
	}
	return append(env, "PATH="+strings.Join(paths, string(os.PathListSeparator))), nil
}

const maxOutput = 64 << 20

type output struct {
	data     bytes.Buffer
	overflow bool
}

func (o *output) Write(p []byte) (int, error) {
	if len(p) > maxOutput-o.data.Len() {
		o.overflow = true
		return 0, errors.New("CLI 响应过大。")
	}
	return o.data.Write(p)
}

func (c *Client) Call(ctx context.Context, op string, p map[string]string) (json.RawMessage, error) {
	args, err := arguments(op, p)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 35*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, c.helper, args...)
	hideConsole(cmd)
	cmd.WaitDelay = 2 * time.Second
	cmd.Env = c.env
	switch op {
	case "scan", "mcp", "configure", "undo":
		cmd.Dir = c.home
	default:
		dir, err := os.MkdirTemp("", "modelsell-")
		if err != nil {
			return nil, errors.New("无法创建临时工作目录。")
		}
		defer os.RemoveAll(dir)
		cmd.Dir = dir
	}
	if op == "login" {
		cmd.Stdin = strings.NewReader(p["key"])
	}
	var out output
	cmd.Stdout = &out
	err = cmd.Run()
	if ctx.Err() != nil {
		return nil, errors.New("操作已取消或超时，请刷新本机状态。")
	}
	if out.overflow {
		return nil, errors.New("CLI 响应超过 64 MB。")
	}
	if cmd.ProcessState == nil {
		return nil, errors.New("无法启动内置 CLI，请检查应用目录。")
	}
	return reply(op, out.data.Bytes(), err)
}

func reply(op string, data []byte, runErr error) (json.RawMessage, error) {
	var result struct {
		Error   *struct{ Message string }
		Clients json.RawMessage
	}
	data = bytes.TrimSpace(data)
	if len(data) == 0 || data[0] != '{' || json.Unmarshal(data, &result) != nil {
		return nil, errors.New("内置 CLI 未返回有效的 JSON，请检查安装。")
	}
	if result.Error != nil {
		return nil, failure(op, result.Error.Message)
	}
	// doctor exits with 1 when it found a local problem. Its diagnostics
	// are needed to show conflicts, missing helpers and repair options.
	if runErr != nil && !(op == "scan" && bytes.HasPrefix(result.Clients, []byte("["))) {
		return nil, failure(op, "")
	}
	if op == "login" {
		// Only allow the three public fields of the login result across the UI
		// boundary. A proxy error or extra response field may contain key data.
		var login struct {
			Authenticated bool   `json:"authenticated"`
			Profile       string `json:"profile"`
			BaseURL       string `json:"base_url"`
		}
		if json.Unmarshal(data, &login) != nil || !login.Authenticated || !ValidProfile(login.Profile) || !validBase(login.BaseURL) {
			return nil, failure(op, "")
		}
		return json.Marshal(login)
	}
	return data, nil
}

// Never forward raw stderr or server-controlled text to the renderer.
func failure(op, message string) error {
	switch {
	case strings.HasPrefix(message, "Profile already exists"):
		return errors.New("同名账户已存在，请改用更新登录。")
	case strings.HasPrefix(message, "Switch to another profile"):
		return errors.New("请先更改 CLI 默认账户，再移除此登录。")
	case strings.HasPrefix(message, "登录信息已变更"), strings.HasPrefix(message, "登录或节点已变更"), strings.HasPrefix(message, "当前接口地址已变更"):
		return errors.New("账户或节点已变化，请刷新后重试。")
	case strings.HasPrefix(message, "配置或账户已变化"), strings.Contains(message, "configuration changed"):
		return errors.New("配置已变化，请刷新并重新预览。")
	case strings.HasPrefix(message, "Unknown change ID"):
		return errors.New("找不到该变更，或已完成撤销。")
	case strings.HasPrefix(message, "切换后新增了 Agent"):
		return errors.New("切换后新增了 Agent，请在节点页切回原地址。")
	case strings.HasPrefix(message, "已恢复中断的节点切换"):
		return errors.New("已恢复中断的节点切换，请刷新后重试。")
	case strings.HasPrefix(message, "No compatible"):
		return errors.New("未找到兼容的授权模型，请检查密钥权限和所选模型。")
	case strings.HasPrefix(message, "Qwen provider already uses"):
		return errors.New("其他 Qwen 路由正在使用 MODELSELL_API_KEY，请先为该路由更换 envKey。")
	case strings.HasPrefix(message, "Unsafe character in a Windows Droid"):
		return errors.New("Droid 凭据助手路径或接口地址包含命令行无法安全处理的字符，请检查路径和地址。")
	}
	switch op {
	case "login":
		return errors.New("登录验证失败，请检查密钥与接口地址。")
	case "mcp":
		return errors.New("MCP 注册未完成，请刷新并检查同名配置或文件权限。")
	case "switchNode":
		return errors.New("无法完成节点切换，请检查登录、网络与 Agent 配置。")
	case "quota", "logs", "usage", "models":
		return errors.New("读取失败，请检查登录、接口地址和网络。")
	case "undo":
		return errors.New("无法安全撤销，请检查变更记录、原文件和备份。")
	case "configure":
		return errors.New("无法完成配置，请检查模型授权、网络和目标文件。")
	}
	return errors.New("操作未完成，请刷新并检查本机配置。")
}
