package desktopauth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// No request in this file reaches the internet or the local credential store.
type transportFunc func(*http.Request) (*http.Response, error)

func (f transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func response(status int, body string) *http.Response {
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": {"application/json; charset=utf-8"}},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

var (
	testKey  = "sk-" + strings.Repeat("B", 48)
	testCode = strings.Repeat("Z", 43)
)

func begin(t *testing.T) (*Attempt, string) {
	t.Helper()
	a, err := Start()
	if err != nil {
		t.Fatal(err)
	}
	params := url.Values{"state": {a.state}, "iss": {issuer}, "code": {testCode}}
	return a, callback + "?" + params.Encode()
}

func TestLoginAndExchange(t *testing.T) {
	a, valid := begin(t)
	b, unrelated := begin(t)
	if a.state == a.verifier || b.state == a.state || b.verifier == a.verifier {
		t.Fatal("expected independent random state and verifier for every attempt")
	}
	site, err := url.Parse(a.URL())
	if err != nil || site.Scheme != "https" || site.Host != "modelsell.com" || site.Path != "/sign-in" || len(site.Query()) != 1 {
		t.Fatal("unexpected sign-in destination")
	}
	auth, err := url.Parse(site.Query().Get("redirect"))
	if err != nil || auth.IsAbs() || auth.Host != "" || auth.Path != "/api/integrations/desktop/authorize" {
		t.Fatal("incorrect login redirect")
	}
	q := auth.Query()
	if len(q) != 6 || q.Get("client_id") != "com.modelsell.cli.mac" ||
		q.Get("redirect_uri") != "com.modelsell.cli.mac://auth/callback" || q.Get("response_type") != "code" ||
		q.Get("code_challenge_method") != "S256" || q.Get("state") != a.state ||
		!codePattern.MatchString(a.state) || !codePattern.MatchString(a.verifier) || strings.Contains(a.URL(), a.verifier) {
		t.Fatal("incorrect desktop authorization parameters")
	}
	calls := 0
	transport := transportFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		if r.URL.String() != "https://modelsell.com/api/integrations/desktop/token" || r.Method != http.MethodPost ||
			r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("Accept") != "application/json" ||
			r.Header.Get("Content-Type") != "application/x-www-form-urlencoded" {
			t.Fatal("unexpected exchange request")
		}
		if err := r.ParseForm(); err != nil {
			t.Fatal(err)
		}
		f := r.PostForm
		h := sha256.Sum256([]byte(f.Get("code_verifier")))
		if len(f) != 5 || f.Get("grant_type") != "authorization_code" || f.Get("code") != testCode ||
			f.Get("redirect_uri") != callback || f.Get("client_id") != clientID ||
			base64.RawURLEncoding.EncodeToString(h[:]) != q.Get("code_challenge") {
			t.Fatal("the token request did not match the original authorization")
		}
		return response(200, `{"api_key":"`+testKey+`","name":"fixture"}`), nil
	})
	for _, raw := range []string{
		unrelated, "", valid + "#", valid + "#fragment", valid + "&", valid + "&state=" + a.state,
		valid + "&redirect_uri=other", valid + "&extra=" + strings.Repeat("x", 1024),
		strings.Replace(valid, callback, callback+".other", 1),
		strings.Replace(valid, "modelsell.com", "modelsell.com.example", 1),
		strings.Replace(valid, testCode, "short", 1), strings.Replace(valid, testCode, "%zz", 1),
	} {
		if key, err := a.exchange(t.Context(), raw, transport); key != "" || !errors.Is(err, ErrIgnored) || calls != 0 {
			t.Fatal("unrelated callback was not ignored")
		}
	}
	if key, err := a.exchange(t.Context(), valid, transport); err != nil || key != testKey || calls != 1 {
		t.Fatal("valid code exchange failed", err)
	}
	if key, err := a.exchange(t.Context(), valid, transport); key != "" || !errors.Is(err, ErrIgnored) || calls != 1 {
		t.Fatal("second callback was accepted")
	}
}

func TestDeniedAndExpiredAreTerminal(t *testing.T) {
	for _, denied := range []bool{true, false} {
		a, valid := begin(t)
		raw := valid
		if denied {
			raw = strings.Replace(valid, "code="+testCode, "error=access_denied", 1)
		} else {
			a.expires = time.Now().Add(-time.Minute)
		}
		rt := transportFunc(func(*http.Request) (*http.Response, error) {
			t.Fatal("expired or denied attempt sent a request")
			return nil, nil
		})
		key, err := a.exchange(t.Context(), raw, rt)
		if key != "" || err == nil || errors.Is(err, ErrIgnored) || errors.Is(err, ErrUncertain) {
			t.Fatal("expected terminal rejection")
		}
		if _, err := a.exchange(t.Context(), valid, rt); !errors.Is(err, ErrIgnored) {
			t.Fatal("terminal attempt allowed replay")
		}
	}
}

func TestErrorsNeverFollowRedirectsOrExposeSecrets(t *testing.T) {
	body := `{"api_key":"` + testKey + `"}`
	for _, tc := range []struct {
		name   string
		status int
		body   string
		want   error
	}{
		{"redirect", 307, body, ErrUncertain},
		{"html", 200, body, ErrUncertain},
		{"server", 500, body, ErrUncertain},
		{"malformed", 200, body + "{}", ErrUncertain},
		{"large", 200, body + strings.Repeat(" ", 8192), ErrUncertain},
		{"bad key", 200, `{"api_key":"sk-invalid"}`, ErrUncertain},
		{"invalid grant", 400, body, errInvalid},
		{"refused", 200, `{"success":false,"api_key":"` + testKey + `"}`, errInvalid},
		{"network", 0, "", ErrUncertain},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, valid := begin(t)
			calls := 0
			rt := transportFunc(func(*http.Request) (*http.Response, error) {
				calls++
				if tc.status == 0 {
					return nil, errors.New(testKey + a.verifier)
				}
				r := response(tc.status, tc.body)
				if tc.status == 307 {
					r.Header.Set("Location", "https://unrelated.invalid/")
				}
				if tc.name == "html" {
					r.Header.Set("Content-Type", "text/html")
				}
				return r, nil
			})
			key, err := a.exchange(t.Context(), valid, rt)
			if key != "" || !errors.Is(err, tc.want) || strings.Contains(err.Error(), testKey) || strings.Contains(err.Error(), a.verifier) {
				t.Fatal("unexpected error or sensitive data in response")
			}
			if _, err := a.exchange(t.Context(), valid, rt); !errors.Is(err, ErrIgnored) || calls != 1 {
				t.Fatal("unexpected retry or redirect")
			}
		})
	}
}

func TestConcurrentCallbacksOnlyExchangeOnce(t *testing.T) {
	a, valid := begin(t)
	var wg sync.WaitGroup
	var calls, successes atomic.Int32
	rt := transportFunc(func(*http.Request) (*http.Response, error) {
		calls.Add(1)
		return response(200, `{"api_key":"`+testKey+`"}`), nil
	})
	for range 10 {
		wg.Go(func() {
			key, err := a.exchange(context.Background(), valid, rt)
			if key == testKey && err == nil {
				successes.Add(1)
			} else if key != "" || !errors.Is(err, ErrIgnored) {
				t.Error("unexpected concurrent exchange error")
			}
		})
	}
	wg.Wait()
	if calls.Load() != 1 || successes.Load() != 1 {
		t.Fatal("concurrent callbacks reused one attempt")
	}
}
