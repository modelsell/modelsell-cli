package bridge

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
	"unicode"
)

var (
	accountName = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$`)
	reserved    = regexp.MustCompile(`^(con|prn|aux|nul|com[0-9]|lpt[0-9])$`)
	slugName    = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	digest      = regexp.MustCompile(`^[a-f0-9]{64}$`)
	changeID    = regexp.MustCompile(`^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$`)
	badRequest  = errors.New("操作参数无效，请刷新后重试。")
)

// ValidProfile matches the CLI's portable, case-insensitive account names.
func ValidProfile(name string) bool {
	return accountName.MatchString(name) && !reserved.MatchString(strings.ToLower(name))
}

// ValidSlug accepts one safe client name, never a command option or URL path.
func ValidSlug(slug string) bool {
	return slugName.MatchString(slug)
}

func supportedTarget(s string) bool {
	switch s {
	case "codex", "claude", "gemini", "openclaw", "opencode", "qwen", "crush", "droid", "kimi", "workbuddy", "codebuddy":
		return true
	}
	return false
}

func automaticMCP(s string) bool {
	switch s {
	case "codex-cli", "claude-code", "workbuddy", "codex", "claude":
		return true
	}
	return false
}

func validBase(raw string) bool {
	if len(raw) > 2048 || strings.ContainsAny(raw, "?#\\") || strings.IndexFunc(raw, unicode.IsSpace) >= 0 {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil {
		return false
	}
	switch u.Hostname() {
	case "127.0.0.1", "::1", "localhost":
		return u.Scheme == "https" || u.Scheme == "http"
	default:
		return u.Scheme == "https"
	}
}

// The UI supplies data, never command text. In particular, no operation
// exposes auth token, arbitrary CLI options or a user-selected output path.
func arguments(op string, p map[string]string) ([]string, error) {
	for _, name := range []string{"confirm", "replace", "remove", "full"} {
		switch p[name] {
		case "", "false", "true":
		default:
			return nil, badRequest
		}
	}
	profile := strings.ToLower(p["profile"])
	base, model, slug := p["base"], p["model"], p["slug"]
	if model != "" && (len(model) > 1024 || strings.HasPrefix(model, "-") ||
		strings.TrimSpace(model) != model || strings.IndexFunc(model, unicode.IsControl) >= 0) {
		return nil, errors.New("请输入有效的模型 ID。")
	}

	var args []string
	pin := false
	switch op {
	case "profiles":
		args = []string{"profile", "list"}
	case "scan":
		args, pin = []string{"doctor", "--offline", "--target", "all"}, true
	case "nodes":
		args = []string{"network", "list"}
	case "testNodes":
		args = []string{"network", "test"}
	case "switchNode":
		// The CLI additionally enforces exact membership in its official list.
		if !validBase(base) || !validBase(p["from"]) {
			return nil, badRequest
		}
		args, pin = []string{"network", "use", "--base-url", base, "--from-url", p["from"], "--yes"}, true
	case "quota":
		args, pin = []string{"quota", "--timeout", "10"}, true
	case "usage":
		args, pin = []string{"usage", "--recent", "--by-model", "--timeout", "10"}, true
	case "logs":
		args, pin = []string{"logs", "--limit", "1000", "--timeout", "10"}, true
		if model != "" {
			args = append(args, "--model", model)
		}
	case "models":
		args, pin = []string{"models", "--compact", "--timeout", "15"}, true
	case "guides":
		args = []string{"agent"}
	case "guide":
		if !ValidSlug(slug) {
			return nil, badRequest
		}
		args, pin = []string{"agent", slug, "--read-only"}, profile != "" && automaticMCP(slug)
	case "configure":
		if !supportedTarget(p["target"]) || !validBase(base) {
			return nil, badRequest
		}
		args, pin = []string{"configure", "--target", p["target"], "--use-login", "--base-url", base}, true
		if model != "" {
			args = append(args, "--model", model)
		}
		if id := p["previewId"]; id == "" {
			args = append(args, "--dry-run")
		} else if digest.MatchString(id) {
			args = append(args, "--preview-id", id)
		} else {
			return nil, badRequest
		}
	case "undo":
		id := strings.ToLower(p["id"])
		if !changeID.MatchString(id) {
			return nil, errors.New("请填写有效的变更 ID。")
		}
		args = []string{"undo", id}
		if p["confirm"] != "true" {
			args = append(args, "--dry-run")
		}
	case "mcp":
		if !automaticMCP(slug) {
			return nil, badRequest
		}
		if p["remove"] == "true" {
			if !digest.MatchString(p["registrationId"]) {
				return nil, errors.New("无法确认原注册，请刷新 MCP 状态。")
			}
			args = []string{"agent", slug, "--remove", "--registration-id", p["registrationId"]}
		} else {
			args, pin = []string{"agent", slug, "--install", "--bundled"}, true
			if p["full"] != "true" {
				args = append(args, "--read-only")
			}
		}
		if p["confirm"] != "true" {
			args = append(args, "--dry-run")
		}
	case "login":
		if !validBase(base) {
			return nil, errors.New("请填写 HTTPS 接口地址。")
		}
		if key := p["key"]; key == "" || len(key) > 8192 ||
			strings.IndexFunc(key, unicode.IsControl) >= 0 || strings.IndexFunc(key, unicode.IsSpace) >= 0 {
			return nil, errors.New("请填写有效的 API Key。")
		}
		if p["replace"] == "true" {
			args, pin = []string{"login", "--from-url", base}, true
		} else {
			args = []string{"profile", "add", profile}
		}
		args = append(args, "--base-url", base, "--key-stdin", "--timeout", "20")
	case "removeProfile":
		if profile == "default" {
			args, pin = []string{"logout"}, true
		} else {
			args = []string{"profile", "remove", profile}
		}
	case "useProfile":
		args = []string{"profile", "use", profile}
	default:
		return nil, badRequest
	}

	if pin || op == "useProfile" || op == "removeProfile" || op == "login" {
		if !ValidProfile(p["profile"]) {
			return nil, errors.New("本机账户名需要以字母或数字开头，限 1 至 48 个英文字母、数字、下划线或连字符，且不能使用系统保留名。")
		}
	}
	if pin {
		args = append(args, "--profile", profile)
	}
	return append(args, "--json"), nil
}
