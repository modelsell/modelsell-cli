// Package desktopauth exchanges one browser authorization for a ModelSell API key.
// The caller owns the browser launch, local account selection and credential store.
package desktopauth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync/atomic"
	"time"
)

// The site currently registers one desktop client. The historical ".mac"
// suffix is part of both fixed wire identifiers, including on Windows.
const (
	clientID = "com.modelsell.cli.mac"
	callback = clientID + "://auth/callback"
	issuer   = "https://modelsell.com"
	endpoint = "/api/integrations/desktop"
)

var (
	// ErrIgnored leaves an unrelated or already processed callback without effect.
	ErrIgnored = errors.New("已忽略无关或重复的登录回调。")
	// ErrUncertain means the exchange may have created a key. Never replay it.
	ErrUncertain = errors.New("无法确认密钥是否已创建。请先在官网检查最近新增的密钥，避免重复创建。")
	errInvalid   = errors.New("授权已失效或密钥创建失败，请检查账户权限和额度后重新登录。")
	codePattern  = regexp.MustCompile("^[a-zA-Z0-9_-]{43}$")
	keyPattern   = regexp.MustCompile("^sk-[a-zA-Z0-9]{48}$")
)

type Attempt struct {
	state, verifier string
	expires         time.Time
	used            atomic.Bool
}

func Start() (*Attempt, error) {
	var b [64]byte
	if _, err := rand.Read(b[:]); err != nil {
		return nil, errors.New("无法启动登录，请重试。")
	}
	return &Attempt{
		state:    base64.RawURLEncoding.EncodeToString(b[:32]),
		verifier: base64.RawURLEncoding.EncodeToString(b[32:]),
		expires:  time.Now().Add(10 * time.Minute),
	}, nil
}

func (a *Attempt) URL() string {
	challenge := sha256.Sum256([]byte(a.verifier))
	params := url.Values{
		"response_type": {"code"}, "client_id": {clientID}, "redirect_uri": {callback},
		"state": {a.state}, "code_challenge_method": {"S256"},
		"code_challenge": {base64.RawURLEncoding.EncodeToString(challenge[:])},
	}
	return issuer + "/sign-in?redirect=" + url.QueryEscape(endpoint+"/authorize?"+params.Encode())
}

// Exchange accepts only a callback for this attempt. Even a transport error
// consumes the code, since the server may have issued a key before disconnecting.
func (a *Attempt) Exchange(ctx context.Context, rawCallback string) (string, error) {
	return a.exchange(ctx, rawCallback, nil)
}

func (a *Attempt) exchange(ctx context.Context, raw string, transport http.RoundTripper) (string, error) {
	query, ok := strings.CutPrefix(raw, callback+"?")
	if !ok || len(raw) > 1024 || strings.ContainsAny(query, "#\r\n") || strings.Count(query, "&") != 2 {
		return "", ErrIgnored
	}
	fields, err := url.ParseQuery(query)
	if err != nil || len(fields) != 3 || fields.Get("iss") != issuer || fields.Get("state") != a.state {
		return "", ErrIgnored
	}
	denied := fields.Get("error") == "access_denied"
	code := fields.Get("code")
	if (!denied && !codePattern.MatchString(code)) || !a.used.CompareAndSwap(false, true) {
		return "", ErrIgnored
	}
	if !time.Now().Before(a.expires) {
		return "", errors.New("登录已超时，请重新发起。")
	}
	if denied {
		return "", errors.New("已取消授权，未创建密钥。")
	}
	form := url.Values{
		"grant_type": {"authorization_code"}, "client_id": {clientID}, "redirect_uri": {callback},
		"code": {code}, "code_verifier": {a.verifier},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, issuer+endpoint+"/token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", errInvalid
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	client := http.Client{
		Transport:     transport,
		Timeout:       30 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", ErrUncertain
	}
	defer resp.Body.Close()
	mediaType, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		return "", ErrUncertain
	}
	if resp.StatusCode == http.StatusBadRequest {
		return "", errInvalid
	}
	if resp.StatusCode != http.StatusOK {
		return "", ErrUncertain
	}
	const maxSize = 8192
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxSize+1))
	var result struct {
		Key     string `json:"api_key"`
		Success *bool  `json:"success"`
		Error   string `json:"error"`
	}
	if err != nil || len(data) > maxSize || json.Unmarshal(data, &result) != nil {
		return "", ErrUncertain
	}
	if result.Error != "" || (result.Success != nil && !*result.Success) {
		return "", errInvalid
	}
	if !keyPattern.MatchString(result.Key) {
		return "", ErrUncertain
	}
	return result.Key, nil
}
