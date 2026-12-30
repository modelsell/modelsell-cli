package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"
)

type testCLI func(string, map[string]string) (json.RawMessage, error)

func (f testCLI) Call(_ context.Context, op string, p map[string]string) (json.RawMessage, error) {
	return f(op, p)
}

const official = "https://api.modelsell.cc"

func discover(op string, _ map[string]string) (json.RawMessage, error) {
	switch op {
	case "nodes":
		return json.RawMessage("{\"nodes\":[{\"url\":\"" + official + "\"}]}"), nil
	case "profiles":
		return json.RawMessage("{\"profiles\":[{\"profile\":\"work\",\"base_url\":\"" + official + "\",\"configured\":true}]}"), nil
	}
	return nil, errors.New("unexpected CLI operation")
}

func TestCancelBeforeBrowser(t *testing.T) {
	started, release, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	a := &App{ctx: t.Context(), cli: testCLI(func(op string, p map[string]string) (json.RawMessage, error) {
		if op == "nodes" {
			close(started)
			<-release
		}
		return discover(op, p)
	})}
	go func() {
		defer close(done)
		got, err := a.Call("websiteLogin", map[string]string{"profile": "default", "base": official})
		if err != nil || got != "{\"cancelled\":true}" {
			t.Errorf("login: %v, %v", got, err)
		}
	}()
	<-started
	if _, err := a.Call("login", nil); !errors.Is(err, working) {
		t.Error("concurrent mutation allowed")
	}
	if _, err := a.Call("cancelLogin", nil); err != nil {
		t.Error(err)
	}
	close(release)
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("cancellation did not finish")
	}
	if a.pending != nil || a.busy.Load() {
		t.Fatal("attempt still pending")
	}
}

func TestRejectedDestinations(t *testing.T) {
	a := &App{ctx: t.Context(), cli: testCLI(discover)}
	for _, p := range []map[string]string{
		{"profile": "default", "base": "https://example.org"},
		{"profile": "con", "base": official},
		{"profile": "work", "base": official},
		{"profile": "other", "base": official, "replace": "true"},
	} {
		if _, err := a.Call("websiteLogin", p); err == nil || a.pending != nil {
			t.Fatal("wrong account accepted")
		}
	}
	for _, p := range []map[string]string{
		{"page": "https://example.org"}, {"page": "guide", "slug": "../redirect"}, {"page": "installer", "target": "invalid"},
	} {
		if _, err := a.Call("open", p); err == nil {
			t.Fatal("unexpected browser target accepted")
		}
	}
}

type blockedCLI struct{ started chan context.Context }

func (c blockedCLI) Call(ctx context.Context, _ string, _ map[string]string) (json.RawMessage, error) {
	c.started <- ctx
	<-ctx.Done()
	return nil, ctx.Err()
}

func TestCancelLoginStopsDiscoveryAndAllowsImmediateRetry(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Second)
	defer cancel()
	cli := blockedCLI{make(chan context.Context)}
	a := &App{ctx: ctx, cli: cli}
	for _, id := range []string{"first", "second"} {
		p := map[string]string{"attempt": id, "profile": "default", "base": official}
		done := make(chan error, 1)
		go func() {
			got, err := a.Call("websiteLogin", p)
			if got != `{"cancelled":true}` && err == nil {
				err = errors.New("login not cancelled")
			}
			done <- err
		}()
		select {
		case discovery := <-cli.started:
			if id == "second" {
				_, err := a.Call("cancelLogin", map[string]string{"attempt": "first"})
				if err != nil || discovery.Err() != nil {
					t.Fatal("previous page cancelled the new login")
				}
			}
		case err := <-done:
			t.Fatalf("discovery did not start: %v", err)
		case <-ctx.Done():
			t.Fatal("discovery timed out")
		}
		if _, err := a.Call("cancelLogin", p); err != nil {
			t.Fatal(err)
		}
		select {
		case err := <-done:
			if err != nil || ctx.Err() != nil {
				t.Fatal("discovery did not stop on cancellation", err)
			}
		case <-ctx.Done():
			t.Fatal("discovery remained blocked")
		}
	}
}

func TestPreviewsDoNotBlockEachOther(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	a := &App{ctx: t.Context(), cli: testCLI(func(op string, p map[string]string) (json.RawMessage, error) {
		if op == "mcp" && p["full"] == "false" {
			close(started)
			<-release
		}
		return json.RawMessage(`{"dry_run":true}`), nil
	})}
	done := make(chan error, 1)
	go func() {
		_, err := a.Call("mcp", map[string]string{"full": "false"})
		done <- err
	}()
	<-started
	_, err := a.Call("mcp", map[string]string{"full": "true"})
	close(release)
	if first := <-done; first != nil || err != nil {
		t.Fatal("preview blocked", first, err)
	}
	a.write.Lock()
	defer a.write.Unlock()
	for _, op := range []string{"mcp", "configure", "undo"} {
		if _, err := a.Call(op, map[string]string{"confirm": "true", "previewId": "plan"}); !errors.Is(err, working) {
			t.Errorf("%s was allowed to write concurrently", op)
		}
	}
}

func TestDeniedCallback(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	registered := false
	a := &App{ctx: ctx, cli: testCLI(discover), register: func() error { registered = true; return nil }}
	a.open = func(raw string) error {
		site, err := url.Parse(raw)
		if err != nil || site.Host != "modelsell.com" || !registered {
			t.Fatal("wrong browser launch")
		}
		path, err := url.Parse(site.Query().Get("redirect"))
		if err != nil {
			t.Fatal(err)
		}
		state := path.Query().Get("state")
		if state == "" {
			t.Fatal("missing state")
		}
		base := path.Query().Get("redirect_uri") + "?iss=https%3A%2F%2Fmodelsell.com&error=access_denied&state="
		a.receive([]string{base + "unrelated"})
		a.receive([]string{base + state})
		return nil
	}
	_, err := a.Call("websiteLogin", map[string]string{"profile": " Work ", "base": official, "replace": "true"})
	if err == nil || !strings.Contains(err.Error(), "已取消授权") || a.pending != nil || a.busy.Load() {
		t.Fatal("denial ignored", err)
	}
}

func TestRetryPinnedToOriginalAccount(t *testing.T) {
	count := 0
	s := &signIn{profile: "work", base: official, key: "fixture", cancel: func() {}}
	a := &App{ctx: t.Context(), pending: s, cli: testCLI(func(op string, p map[string]string) (json.RawMessage, error) {
		count++
		if op != "login" || p["key"] != "fixture" || p["profile"] != "work" || p["base"] != official {
			t.Fatal("credentials sent to wrong account")
		}
		if count == 1 {
			return nil, errors.New("save failed")
		}
		return json.RawMessage("{\"authenticated\":true,\"profile\":\"work\"}"), nil
	})}
	p := map[string]string{"base": "https://example.org", "profile": "other"}
	if got, err := a.Call("retryLogin", p); err != nil || got != "{\"retry\":true}" {
		t.Fatal("missing retry", err)
	}
	if got, err := a.Call("retryLogin", p); err != nil || strings.Contains(got, "fixture") || s.key != "" || a.pending != nil {
		t.Fatal("retry did not finish safely", err)
	}
	if _, err := a.Call("retryLogin", p); err == nil || count != 2 {
		t.Fatal("credential was reused")
	}
	a.pending = &signIn{key: "fixture", cancel: func() {}}
	if _, err := a.Call("cancelLogin", nil); err != nil || a.pending != nil {
		t.Fatal("key retained after cancellation")
	}
}
