package main

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"modelsell.local/windows/internal/bridge"
	"modelsell.local/windows/internal/desktopauth"
	"modelsell.local/windows/internal/install"
)

type caller interface {
	Call(context.Context, string, map[string]string) (json.RawMessage, error)
}

type App struct {
	ctx        context.Context
	cli        caller
	open       func(string) error
	register   func() error
	exchanging func()
	busy       atomic.Bool
	write      sync.Mutex
	mu         sync.Mutex
	pending    *signIn
}

type signIn struct {
	profile, base, replace string
	callbacks              chan string
	attempt                string
	cancel                 context.CancelFunc
	key                    string
}

var working = errors.New("正在处理上一项操作，请稍候。")

// Only named operations and known destinations cross the webview boundary.
func (a *App) Call(op string, p map[string]string) (string, error) {
	switch op {
	case "installOptions":
		data, err := json.Marshal(install.Options())
		return string(data), err
	case "open":
		url := ""
		switch p["page"] {
		case "keys":
			url = "https://modelsell.com/keys"
		case "guide":
			if bridge.ValidSlug(p["slug"]) {
				url = "https://modelsell.com/agent-tools/" + p["slug"]
			}
		case "installer":
			for _, item := range install.Options() {
				if item.Target == p["target"] {
					url = item.URL
				}
			}
		}
		if !strings.HasPrefix(url, "https://") {
			return "", errors.New("此链接不可用。")
		}
		return "{}", a.open(url)
	case "cancelLogin":
		a.mu.Lock()
		defer a.mu.Unlock()
		if a.pending != nil && a.pending.attempt == p["attempt"] {
			if a.busy.Load() {
				return "", working
			}
			a.pending.cancel()
			a.pending = nil
		}
		return "{}", nil
	case "websiteLogin", "retryLogin", "install", "configure", "undo", "mcp", "switchNode", "login", "removeProfile", "useProfile":
		// The bridge always adds --dry-run for these previews. A stale
		// preview must not block a new selection or hold the write lock.
		if ((op == "mcp" || op == "undo") && p["confirm"] != "true") ||
			(op == "configure" && p["previewId"] == "") {
			break
		}
		if !a.write.TryLock() {
			return "", working
		}
		defer a.write.Unlock()
		if op == "websiteLogin" {
			return a.signIn(p)
		}
		a.busy.Store(true)
		defer a.busy.Store(false)
		if op == "retryLogin" {
			a.mu.Lock()
			s := a.pending
			a.mu.Unlock()
			if s == nil || s.attempt != p["attempt"] || s.key == "" {
				return "", errors.New("请重新登录。")
			}
			return a.save(s)
		}
		if op == "install" {
			ctx, cancel := context.WithTimeout(a.ctx, 8*time.Minute)
			defer cancel()
			return "{}", install.Run(ctx, p["target"])
		}
	}
	data, err := a.cli.Call(a.ctx, op, p)
	return string(data), err
}

func (a *App) receive(args []string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if s := a.pending; s != nil && len(args) == 1 && len(args[0]) <= 1024 {
		select {
		case s.callbacks <- args[0]:
		default:
		}
	}
}

func (a *App) loginTarget(ctx context.Context, s *signIn) error {
	name := s.profile
	if !bridge.ValidProfile(name) {
		return errors.New("请使用有效的本机账户名称。")
	}
	// Never let a user-defined URL receive a key issued by the website.
	data, err := a.cli.Call(ctx, "nodes", nil)
	if err != nil {
		return err
	}
	var routes struct{ Nodes []struct{ URL string } }
	allowed := false
	if json.Unmarshal(data, &routes) == nil {
		for _, n := range routes.Nodes {
			if n.URL == s.base && strings.HasPrefix(n.URL, "https://") {
				allowed = true
			}
		}
	}
	if !allowed {
		return errors.New("官网登录仅支持官方节点。")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	data, err = a.cli.Call(ctx, "profiles", nil)
	if err != nil {
		return err
	}
	var list struct {
		Profiles []struct {
			Profile    string
			Configured bool
			Base       string `json:"base_url"`
		}
	}
	if json.Unmarshal(data, &list) != nil {
		return errors.New("无法核对本地账户。")
	}
	found := false
	for _, v := range list.Profiles {
		if v.Profile == name && v.Configured {
			found = true
			if v.Base != s.base || s.replace != "true" {
				return errors.New("已有同名账户，请从账户管理更新登录。")
			}
		}
	}
	if !found && s.replace == "true" {
		return errors.New("本机登录已变化，请刷新。")
	}
	return nil
}

// The browser owns the website session. The UI never receives the verifier,
// authorization code or generated key, including when a local save needs retry.
func (a *App) signIn(p map[string]string) (string, error) {
	// Publish the attempt before calling the CLI. A quick cancellation during
	// account discovery must also prevent the browser launch.
	ctx, cancel := context.WithCancel(a.ctx)
	defer cancel()
	s := &signIn{
		profile: strings.ToLower(strings.TrimSpace(p["profile"])), base: p["base"], replace: p["replace"],
		callbacks: make(chan string, 4), attempt: p["attempt"], cancel: cancel,
	}
	a.mu.Lock()
	a.pending = s
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		if a.pending == s && s.key == "" {
			a.pending = nil
		}
		a.mu.Unlock()
		a.busy.Store(false)
	}()
	checkErr := a.loginTarget(ctx, s)
	if ctx.Err() != nil {
		return `{"cancelled":true}`, nil
	}
	if checkErr != nil {
		return "", checkErr
	}
	attempt, err := desktopauth.Start()
	if err != nil {
		return "", err
	}
	if err = a.register(); err != nil {
		return "", err
	}
	if ctx.Err() != nil {
		return `{"cancelled":true}`, nil
	}
	if err = a.open(attempt.URL()); err != nil {
		return "", err
	}
	timer := time.NewTimer(10 * time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return `{"cancelled":true}`, nil
		case <-timer.C:
			return "", errors.New("登录已超时，请重新发起。")
		case raw := <-s.callbacks:
			a.mu.Lock()
			if a.pending != s {
				a.mu.Unlock()
				return `{"cancelled":true}`, nil
			}
			a.busy.Store(true)
			a.mu.Unlock()
			key, err := attempt.Exchange(a.ctx, raw)
			if errors.Is(err, desktopauth.ErrIgnored) {
				a.busy.Store(false)
				continue
			}
			if err != nil {
				return "", err
			}
			a.exchanging()
			s.key = key
			return a.save(s)
		}
	}
}

func (a *App) save(s *signIn) (string, error) {
	data, err := a.cli.Call(a.ctx, "login", map[string]string{
		"profile": s.profile, "base": s.base, "replace": s.replace, "key": s.key,
	})
	if err != nil {
		return `{"retry":true}`, nil
	}
	s.key = ""
	a.mu.Lock()
	a.pending = nil
	a.mu.Unlock()
	return string(data), nil
}
