// Package install installs Agent software, independently of MCP registration.
// The UI supplies only a target ID. Neither package names nor executable paths
// can come from a web page, Agent configuration or the caller's working directory.
package install

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"
)

type Option struct {
	Target    string `json:"target"`
	Name      string `json:"name"`
	Source    string `json:"source"`
	Command   string `json:"command"`
	URL       string `json:"url"`
	Available bool   `json:"available"`
}

type agent struct {
	target, name, source, url, pkg string
	postinstall                    bool
}

var catalog = []agent{
	{"codex", "Codex CLI", "npm · OpenAI", "https://github.com/openai/codex#installation", "@openai/codex", false},
	{"claude", "Claude Code", "npm · Node.js 18+", "https://code.claude.com/docs/en/setup", "@anthropic-ai/claude-code", true},
	{"workbuddy", "WorkBuddy", "腾讯官网下载", "https://www.workbuddy.cn/", "", false},
	{"gemini", "Gemini CLI", "npm · Node.js 20+", "https://geminicli.com/docs/get-started/installation/", "@google/gemini-cli", false},
	{"openclaw", "OpenClaw", "npm · Node.js 24.16–24.x 或 26.1+", "https://docs.openclaw.ai/windows", "openclaw", true},
	{"opencode", "OpenCode", "官网 Windows 独立版", "https://opencode.ai/docs/", "", false},
	{"qwen", "Qwen Code", "npm · Node.js 22+", "https://github.com/QwenLM/qwen-code", "@qwen-code/qwen-code", false},
	{"kimi", "Kimi CLI", "官网安装 · 仅支持旧版配置", "https://moonshotai.github.io/kimi-code/en/", "", false},
	{"crush", "Crush", "npm · Charm", "https://crush.charm.land/installation/", "@charmland/crush", true},
	{"droid", "Factory Droid", "npm · Node.js 20+", "https://docs.factory.com/droid-cli/quickstart", "@factory/cli", true},
	{"codebuddy", "CodeBuddy Code", "npm · Node.js 18.20+", "https://www.codebuddy.cn/docs/cli/installation", "@tencent-ai/codebuddy-code", false},
}

type toolchain struct {
	node, npm, prefix, system string
	allowScripts              bool
}

func regular(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode().IsRegular()
}

// Only trust Node distributions with a bundled npm. Ignore PATH, npm.cmd,
// user shims, and redirects from the expected installation directories.
func locate(system, roaming string, roots ...string) toolchain {
	if !filepath.IsAbs(system) || !filepath.IsAbs(roaming) {
		return toolchain{}
	}
	for _, root := range roots {
		if !filepath.IsAbs(root) || strings.Contains(root, ";") {
			continue
		}
		node := filepath.Join(root, "node.exe")
		mod := filepath.Join(root, "node_modules", "npm")
		npm := filepath.Join(mod, "bin", "npm-cli.js")
		if !regular(node) || !regular(npm) || !regular(filepath.Join(mod, "package.json")) {
			continue
		}
		if resolved, err := filepath.EvalSymlinks(npm); err != nil || !strings.EqualFold(resolved, npm) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(mod, "package.json"))
		var manifest struct{ Name, Version string }
		if err != nil || json.Unmarshal(data, &manifest) != nil || manifest.Name != "npm" {
			continue
		}
		var major, minor int
		if _, err := fmt.Sscanf(manifest.Version, "%d.%d", &major, &minor); err != nil {
			continue
		}
		return toolchain{
			node: node, npm: npm, prefix: filepath.Join(roaming, "npm"), system: system,
			allowScripts: major > 11 || (major == 11 && minor >= 16),
		}
	}
	return toolchain{}
}

func (a agent) args(prefix string, allowScripts bool) []string {
	args := []string{"install", "--global", "--prefix", prefix, "--engine-strict", "--include=optional"}
	if !a.postinstall {
		args = append(args, "--ignore-scripts")
	} else if allowScripts {
		// npm 11.16+ can approve just the selected global package.
		args = append(args, "--allow-scripts="+a.pkg)
	}
	return append(args, a.pkg+"@latest")
}

func Options() []Option { return discover().options() }

func (t toolchain) options() []Option {
	options := make([]Option, 0, len(catalog))
	for _, a := range catalog {
		option := Option{Target: a.target, Name: a.name, Source: a.source, URL: a.url}
		if a.pkg != "" {
			option.Available = t.node != ""
			// This PowerShell equivalent is for display/copy only.
			option.Command = "npm.cmd " + strings.Join(a.args("\"$env:APPDATA\\npm\"", t.allowScripts), " ")
		}
		options = append(options, option)
	}
	return options
}

var installing atomic.Bool

func Run(ctx context.Context, target string) error {
	for _, a := range catalog {
		if a.target != target {
			continue
		}
		if a.pkg == "" {
			return errors.New("请通过官方安装页安装此工具。")
		}
		if !installing.CompareAndSwap(false, true) {
			return errors.New("正在安装其他工具，请稍后再试。")
		}
		defer installing.Store(false)
		return discover().install(ctx, a, (*exec.Cmd).Run)
	}
	return errors.New("不支持的 Agent。")
}

func (t toolchain) install(ctx context.Context, a agent, run func(*exec.Cmd) error) error {
	if t.node == "" {
		return errors.New("未检测到标准安装的 Node.js 和 npm，请使用官方安装页。")
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	dir, err := os.MkdirTemp("", "modelsell-npm-")
	if err != nil {
		return errors.New("无法创建安装临时目录。")
	}
	defer os.RemoveAll(dir)

	// npm will read two distinct, non-existent config files under a private
	// directory. Its project, home, logs and cache stay out of the user's cwd.
	args := append([]string{t.npm}, a.args(t.prefix, t.allowScripts)...)
	args = append(args, "--registry=https://registry.npmjs.org/", "--strict-ssl",
		"--userconfig="+filepath.Join(dir, "user.npmrc"), "--globalconfig="+filepath.Join(dir, "global.npmrc"),
		"--cache="+filepath.Join(dir, "cache"), "--no-audit", "--no-fund", "--no-update-notifier", "--logs-max=0")
	cmd := exec.CommandContext(ctx, t.node, args...)
	cmd.Dir = dir
	system32 := filepath.Join(t.system, "System32")
	cmd.Env = []string{
		"SystemRoot=" + t.system, "WINDIR=" + t.system, "ComSpec=" + filepath.Join(system32, "cmd.exe"),
		"PATH=" + strings.Join([]string{filepath.Dir(t.node), system32, t.system}, ";"),
		"PATHEXT=.COM;.EXE;.BAT;.CMD",
		"USERPROFILE=" + dir, "HOME=" + dir, "APPDATA=" + dir, "LOCALAPPDATA=" + dir, "TEMP=" + dir, "TMP=" + dir,
		"GIT_TERMINAL_PROMPT=0",
	}
	hideConsole(cmd)
	if err := run(cmd); err != nil {
		if ctx.Err() != nil {
			return errors.New("安装已停止或超时，请重新检测后再试。")
		}
		return errors.New("安装失败，请检查 Node.js 版本和网络，或按官网说明安装。")
	}
	if !regular(filepath.Join(t.prefix, a.target+".cmd")) && !regular(filepath.Join(t.prefix, a.target+".exe")) {
		return errors.New("npm 已结束，但未找到启动程序，请按官网说明检查安装。")
	}
	return nil
}
