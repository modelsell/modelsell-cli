package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// Use the checkout's real CLI or its packaged helper in a temporary app
// directory. All requests go to this test's server; no user settings are read.
func TestCLIIntegration(t *testing.T) {
	if testing.Short() {
		t.Skip("requires the source CLI")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	repo, err := filepath.Abs("../../..")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(repo, "node_modules/@iarna/toml")); err != nil {
		t.Skip("npm ci is required")
	}
	const secret = "fixture-private-token"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		if r.Method != http.MethodGet || (r.URL.Path == "/api/pricing" && auth != "") || (r.URL.Path != "/api/pricing" && auth != "Bearer "+secret) {
			t.Error("unexpected credentials or method")
			http.Error(w, "rejected", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/pricing":
			fmt.Fprint(w, `{"data":[]}`)
		case "/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"gpt-10"}],"agent_catalog":{"gpt-10":{"category":"text","capabilities":["tools"],"endpoints":["openai-response"],"rates":[]}}}`)
		case "/api/log/token":
			fmt.Fprint(w, `{"data":[{"type":2,"model_name":"gpt-10","quota":9}]}`)
		case "/api/usage/token/":
			fmt.Fprint(w, `{"data":{"unlimited_quota":false,"total_available":7}}`)
		default:
			t.Errorf("unexpected request %s", r.URL.Path)
			http.Error(w, "unexpected endpoint", 400)
		}
	}))
	defer srv.Close()
	home := t.TempDir()
	app := filepath.Join(home, "应用 ModelSell")
	if err := os.MkdirAll(filepath.Join(app, "helpers"), 0700); err != nil {
		t.Fatal(err)
	}
	var launcher []byte
	if runtime.GOOS == "windows" {
		if os.Getenv("MODELSELL_TEST_BUNDLE") != "1" {
			t.Skip("build the Windows package and set MODELSELL_TEST_BUNDLE=1")
		}
		launcher, err = os.ReadFile(filepath.Join(repo, "windows/dist/ModelSell/helpers/modelsell.exe"))
		if err != nil {
			t.Fatal(err)
		}
	} else {
		quote := func(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }
		launcher = []byte("#!/bin/sh\nexec " + quote(node) + " " + quote(filepath.Join(repo, "bin/modelsell.js")) + " \"$@\"\n")
	}
	if err := os.WriteFile(filepath.Join(app, "helpers/modelsell.exe"), launcher, 0700); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"MODELSELL_CONFIG_DIR", "XDG_CONFIG_HOME", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "WORKBUDDY_CONFIG_DIR", "CODEBUDDY_CONFIG_DIR", "APPDATA", "LOCALAPPDATA", "ProgramFiles"} {
		t.Setenv(name, "")
	}
	for _, name := range []string{"MODELSELL_API_KEY", "MODELSELL_PROFILE", "MODELSELL_BASE_URL", "NODE_OPTIONS", "PKG_EXECPATH"} {
		t.Setenv(name, "invalid")
	}
	t.Setenv("PATH", filepath.Dir(node))
	t.Setenv("TMPDIR", home)
	t.Setenv("TMP", home)
	t.Setenv("TEMP", home)
	client, err := newClient(app, home)
	if err != nil {
		t.Fatal(err)
	}
	call := func(op string, p params) map[string]any {
		t.Helper()
		data, err := client.Call(context.Background(), op, p)
		if err != nil {
			t.Fatalf("%s: %v", op, err)
		}
		if strings.Contains(string(data), secret) {
			t.Fatalf("%s returned the key", op)
		}
		var out map[string]any
		if err := json.Unmarshal(data, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}

	work := params{"profile": "work"}
	if out := call("profiles", nil); out["active"] != "default" {
		t.Fatal("read ambient profile")
	}
	if out := call("nodes", nil); out["nodes"] == nil {
		t.Fatal("missing node list")
	}
	if out := call("guide", params{"slug": "codex-cli", "profile": "work"}); out["profile"] != "work" {
		t.Fatal("wrong guide")
	}
	call("login", params{"base": srv.URL, "profile": "work", "key": secret})
	call("login", params{"base": srv.URL, "profile": "work", "key": secret, "replace": "true"})
	call("useProfile", work)
	if out := call("quota", work); out["remaining"] != float64(7) {
		t.Fatal("wrong quota")
	}
	if out := call("usage", work); out["by_model"] == nil {
		t.Fatal("missing breakdown")
	}
	if out := call("logs", params{"profile": "work", "model": "gpt-10"}); out["matched"] != float64(1) {
		t.Fatal("missing log entry")
	}
	if out := call("models", work); out["scope"] != "api-key" {
		t.Fatal("wrong scope")
	}
	args := params{"base": srv.URL, "profile": "work", "target": "codex"}
	plan := call("configure", args)
	file := filepath.Join(home, ".codex/config.toml")
	if _, err := os.Stat(file); !os.IsNotExist(err) || plan["dry_run"] != true {
		t.Fatal("preview wrote files")
	}
	args["previewId"] = plan["preview_id"].(string)
	args["model"] = "gpt-10"
	change := call("configure", args)
	if data, err := os.ReadFile(file); err != nil || strings.Contains(string(data), secret) {
		t.Fatal("missing or unsafe Codex configuration")
	}
	if out := call("scan", work); out["clients"] == nil {
		t.Fatal("missing clients")
	}
	id := change["change_id"].(string)
	call("undo", params{"id": id})
	call("undo", params{"id": id, "confirm": "true"})
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatal("undo did not restore the original state")
	}
	call("useProfile", params{"profile": "default"})
	call("removeProfile", work)
	if out := call("profiles", nil); len(out["profiles"].([]any)) != 1 {
		t.Fatal("profile remains")
	}
}
