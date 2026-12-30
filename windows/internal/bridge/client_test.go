package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

type params = map[string]string

func TestOperations(t *testing.T) {
	const url = "https://api.modelsell.cc"
	const id = "612ed66d-0c53-4de0-aa8e-9f1d088424d2"
	hash := strings.Repeat("b", 64)
	for _, tc := range []struct {
		op   string
		p    params
		want string
	}{
		{"profiles", nil, "profile list"},
		{"scan", params{"profile": "Work"}, "doctor --offline --target all --profile work"},
		{"nodes", nil, "network list"},
		{"testNodes", nil, "network test"},
		{"switchNode", params{"profile": "work", "from": url, "base": "https://api-hk.modelsell.cc"}, "network use --base-url https://api-hk.modelsell.cc --from-url " + url + " --yes --profile work"},
		{"quota", params{"profile": "default"}, "quota --timeout 10 --profile default"},
		{"usage", params{"profile": "work"}, "usage --recent --by-model --timeout 10 --profile work"},
		{"logs", params{"profile": "work", "model": "a/b-c"}, "logs --limit 1000 --timeout 10 --model a/b-c --profile work"},
		{"models", params{"profile": "work"}, "models --compact --timeout 15 --profile work"},
		{"guides", nil, "agent"},
		{"guide", params{"profile": "work", "slug": "gemini-cli"}, "agent gemini-cli --read-only"},
		{"guide", params{"profile": "work", "slug": "codex-cli"}, "agent codex-cli --read-only --profile work"},
		{"configure", params{"profile": "work", "base": url, "target": "claude"}, "configure --target claude --use-login --base-url " + url + " --dry-run --profile work"},
		{"configure", params{"profile": "work", "base": url, "target": "codex", "previewId": hash, "model": "gpt-5.5"}, "configure --target codex --use-login --base-url " + url + " --model gpt-5.5 --preview-id " + hash + " --profile work"},
		{"undo", params{"id": id}, "undo " + id + " --dry-run"},
		{"undo", params{"id": id, "confirm": "true"}, "undo " + id},
		{"mcp", params{"profile": "work", "slug": "codex-cli"}, "agent codex-cli --install --bundled --read-only --dry-run --profile work"},
		{"mcp", params{"profile": "work", "slug": "workbuddy", "full": "true", "confirm": "true"}, "agent workbuddy --install --bundled --profile work"},
		{"mcp", params{"slug": "claude-code", "remove": "true", "registrationId": hash}, "agent claude-code --remove --registration-id " + hash + " --dry-run"},
		{"mcp", params{"slug": "claude-code", "remove": "true", "registrationId": hash, "confirm": "true"}, "agent claude-code --remove --registration-id " + hash},
		{"login", params{"profile": "work", "base": url, "key": "private"}, "profile add work --base-url " + url + " --key-stdin --timeout 20"},
		{"login", params{"profile": "work", "base": url, "key": "private", "replace": "true"}, "login --from-url " + url + " --base-url " + url + " --key-stdin --timeout 20 --profile work"},
		{"removeProfile", params{"profile": "default"}, "logout --profile default"},
		{"removeProfile", params{"profile": "work"}, "profile remove work"},
		{"useProfile", params{"profile": "default"}, "profile use default"},
	} {
		t.Run(tc.op, func(t *testing.T) {
			args, err := arguments(tc.op, tc.p)
			if err != nil || !slices.Equal(args, strings.Fields(tc.want+" --json")) {
				t.Fatalf("%v %v", args, err)
			}
		})
	}
}

func TestRejectsUnsafeActions(t *testing.T) {
	for _, tc := range []struct {
		op string
		p  params
	}{
		{"auth", params{"command": "token"}},
		{"login", params{"base": "https://example.com", "profile": "work", "key": "in\nvalid"}},
		{"guide", params{"slug": "--install"}},
		{"mcp", params{"profile": "work", "slug": "other"}},
		{"mcp", params{"profile": "work", "slug": "claude-code", "remove": "true"}},
		{"mcp", params{"profile": "work", "slug": "codex-cli", "confirm": "yes"}},
		{"configure", params{"target": "all", "profile": "work", "base": "https://example.com"}},
		{"configure", params{"target": "codex", "profile": "work", "base": "https://example.com", "previewId": "untrusted"}},
		{"configure", params{"target": "codex", "profile": "work", "base": "https://example.com", "model": "--api-key"}},
		{"logs", params{"profile": "work", "model": "--base-url"}},
		{"undo", params{"id": "../credentials.json"}},
		{"switchNode", params{"profile": "work", "base": "https://example.com"}},
	} {
		if _, err := arguments(tc.op, tc.p); err == nil {
			t.Errorf("accepted invalid operation %s", tc.op)
		}
	}
	for _, name := range []string{"", "--profile", "../x", "NUL", "lPt1", "Aux", "a b", strings.Repeat("a", 49)} {
		if _, err := arguments("quota", params{"profile": name}); err == nil {
			t.Errorf("accepted name %q", name)
		}
	}
	for _, base := range []string{"", "https://", "file:///C:/temp", "http://example.com", "https://host?key=x", "https://a:b@host", "https://host/#", "https://example.com\\x"} {
		if _, err := arguments("login", params{"profile": "work", "base": base, "key": "private"}); err == nil {
			t.Errorf("accepted base %q", base)
		}
	}
}

func TestEnvironmentAndHelperIsolation(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"MODELSELL_CONFIG_DIR", "XDG_CONFIG_HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "WORKBUDDY_CONFIG_DIR", "CODEBUDDY_CONFIG_DIR"} {
		t.Setenv(name, "")
	}
	for _, name := range []string{"MODELSELL_API_KEY", "MODELSELL_PROFILE", "MODELSELL_BASE_URL", "NODE_OPTIONS", "NODE_PATH", "PKG_EXECPATH"} {
		t.Setenv(name, "sensitive")
	}
	t.Setenv("APPDATA", home)
	t.Setenv("PATH", "."+string(os.PathListSeparator)+home)
	env, err := environment(home)
	if err != nil {
		t.Fatal(err)
	}
	seen := strings.Join(env, "\n")
	if strings.Contains(seen, "sensitive") || !strings.Contains(seen, filepath.Join(home, "npm")) || strings.Contains(seen, "PATH=.") {
		t.Fatal("untrusted environment or missing package directory")
	}
	t.Setenv("MODELSELL_CONFIG_DIR", "relative")
	if _, err := environment(home); err == nil {
		t.Fatal("accepted a relative config root")
	}
	if _, err := newClient(home, home); err == nil {
		t.Fatal("selected a CLI from PATH")
	}
}

func TestReply(t *testing.T) {
	failed := errors.New("private")
	for _, data := range []string{"private", "null", "[]", `{"error":{"message":"private","request_id":"private"}}`, `{"authenticated":false,"api_key":"private"}`} {
		got, err := reply("login", []byte(data), nil)
		if got != nil || err == nil || strings.Contains(err.Error(), "private") {
			t.Fatal("unsafe error response")
		}
	}
	got, err := reply("login", []byte(`{"authenticated":true,"profile":"work","base_url":"https://example.com","token":"private"}`), nil)
	if err != nil || strings.Contains(string(got), "private") {
		t.Fatal("unexpected response fields")
	}
	report := []byte(`{"ok":false,"clients":[]}`)
	if got, err := reply("scan", report, failed); err != nil || !json.Valid(got) {
		t.Fatal("diagnostics lost", err)
	}
	if got, err := reply("configure", report, failed); err == nil || got != nil {
		t.Fatal("failure treated as successful write")
	}
	if got, err := reply("scan", []byte(`{"clients":null}`), failed); err == nil || got != nil {
		t.Fatal("malformed diagnostic response")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	c := Client{helper: filepath.Join(t.TempDir(), "missing.exe")}
	if _, err := c.Call(ctx, "nodes", nil); err == nil || !strings.Contains(err.Error(), "取消") {
		t.Fatal("cancellation ignored", err)
	}
}
