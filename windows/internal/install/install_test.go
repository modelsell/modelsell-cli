package install

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestCatalog(t *testing.T) {
	expected := map[string]string{
		"codex": "@openai/codex", "claude": "@anthropic-ai/claude-code", "workbuddy": "",
		"gemini": "@google/gemini-cli", "openclaw": "openclaw", "opencode": "",
		"qwen": "@qwen-code/qwen-code", "kimi": "", "crush": "@charmland/crush", "droid": "@factory/cli",
		"codebuddy": "@tencent-ai/codebuddy-code",
	}
	options := toolchain{node: "node.exe", allowScripts: true}.options()
	for i, o := range options {
		pkg, ok := expected[o.Target]
		link, err := url.Parse(o.URL)
		if !ok || err != nil || link.Scheme != "https" || link.Host == "" || o.Source == "" || o.Name == "" {
			t.Fatalf("invalid option %v", o)
		}
		delete(expected, o.Target)
		if o.Available != (pkg != "") || (o.Command != "") != o.Available {
			t.Fatalf("unexpected availability %v", o)
		}
		if o.Available && (!strings.HasSuffix(o.Command, " "+pkg+"@latest") ||
			!strings.Contains(o.Command, "--prefix \"$env:APPDATA\\npm\"")) {
			t.Fatal(o.Command)
		}
		if missing := (toolchain{}).options()[i]; missing.Available || (missing.Command != "") != (pkg != "") {
			t.Fatal(missing)
		}
	}
	if len(expected) != 0 {
		t.Fatalf("missing %v", expected)
	}
	b, err := json.Marshal(Options())
	if err != nil || !strings.Contains(string(b), "\"available\":") {
		t.Fatal("invalid JSON")
	}
	for _, target := range []string{"", "codex ", "codex & echo bad", "@openai/codex", "opencode", "workbuddy", "kimi"} {
		if Run(t.Context(), target) == nil {
			t.Fatalf("manual or unknown target accepted %q", target)
		}
	}
}

func write(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

// Stub files are never executed. The tests inspect the exact child process
// and its lifecycle without contacting a registry or touching the user profile.
func fixture(t *testing.T) toolchain {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	system, roaming := filepath.Join(root, "Windows"), filepath.Join(root, "账户 A & B", "Roaming")
	node := filepath.Join(root, "Program Files", "nodejs")
	m := filepath.Join(node, "node_modules", "npm")
	write(t, filepath.Join(node, "node.exe"), "")
	write(t, filepath.Join(node, "npm.cmd"), "")
	t.Setenv("PATH", node)
	if locate(system, roaming, node).node != "" {
		t.Fatal("untrusted npm shim")
	}
	write(t, filepath.Join(m, "bin", "npm-cli.js"), "")
	write(t, filepath.Join(m, "package.json"), "{\"name\":\"npm\",\"version\":\"11.16.0\"}")
	if locate(system, roaming).node != "" {
		t.Fatal("ambient PATH program")
	}
	tools := locate(system, roaming, ".", "nodejs", node)
	if tools.node != filepath.Join(node, "node.exe") || !tools.allowScripts {
		t.Fatal(tools)
	}
	return tools
}

func TestIsolatedInstall(t *testing.T) {
	tools := fixture(t)
	for _, key := range []string{"MODELSELL_API_KEY", "NPM_TOKEN", "NPM_CONFIG_REGISTRY", "NODE_OPTIONS", "HTTP_PROXY", "HTTPS_PROXY", "NPM_CONFIG_USERCONFIG"} {
		t.Setenv(key, "should-not-appear")
	}
	var temp string
	err := tools.install(t.Context(), catalog[0], func(cmd *exec.Cmd) error {
		temp = cmd.Dir
		if cmd.Path != tools.node || !slices.Equal(cmd.Args[:6], []string{tools.node, tools.npm, "install", "--global", "--prefix", tools.prefix}) {
			t.Fatalf("unexpected program or arguments %q", cmd.Args)
		}
		for _, flag := range []string{"@openai/codex@latest", "--ignore-scripts", "--registry=https://registry.npmjs.org/", "--userconfig=" + filepath.Join(temp, "user.npmrc"), "--globalconfig=" + filepath.Join(temp, "global.npmrc")} {
			if !slices.Contains(cmd.Args, flag) {
				t.Fatal("missing " + flag)
			}
		}
		if strings.Contains(strings.Join(cmd.Env, "\n"), "should-not-appear") || !slices.Contains(cmd.Env, "HOME="+temp) || cmd.Stdout != nil || cmd.Stderr != nil || cmd.Stdin != nil {
			t.Fatal("unsafe install environment")
		}
		write(t, filepath.Join(tools.prefix, "codex.cmd"), "")
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = os.Stat(temp); !os.IsNotExist(err) {
		t.Fatal("temporary directory retained")
	}
}

func TestFailureAndScriptPolicy(t *testing.T) {
	tools := fixture(t)
	claude := catalog[1]
	flag := "--allow-scripts=@anthropic-ai/claude-code"
	if !slices.Contains(claude.args("prefix", true), flag) || slices.Contains(claude.args("prefix", false), flag) {
		t.Fatal("wrong npm script policy")
	}
	if err := tools.install(t.Context(), claude, func(*exec.Cmd) error { return nil }); err == nil {
		t.Fatal("success without launcher")
	}
	if err := tools.install(t.Context(), claude, func(*exec.Cmd) error { return errors.New("private") }); err == nil || strings.Contains(err.Error(), "private") {
		t.Fatal("process errors must be private")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := tools.install(ctx, claude, func(*exec.Cmd) error { return context.Canceled }); err == nil || !strings.Contains(err.Error(), "停止") {
		t.Fatal("cancellation")
	}
}
