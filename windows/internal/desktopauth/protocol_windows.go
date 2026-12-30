package desktopauth

import (
	"errors"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows/registry"
)

const (
	ownerKey    = "ModelSellDesktop"
	owner       = "ModelSell.Windows"
	openCommand = `shell\open\command`
)

var (
	errConflict = errors.New("登录回跳协议已被其他程序注册。请检查 Windows 默认应用，或使用 API Key 登录。")
	errRegister = errors.New("无法注册登录回跳协议，请检查当前用户的注册表权限，或使用 API Key 登录。")
)

// Only update a registration we own. A moved or upgraded executable may
// have a new directory, but must still be the same application.
func checkOwner(key registry.Key, exe string) error {
	marker, _, err := key.GetStringValue(ownerKey)
	if err != nil || marker != owner {
		return errConflict
	}
	cmd, err := registry.OpenKey(key, openCommand, registry.QUERY_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		return nil // A previous registration stopped before writing the command.
	}
	if err != nil {
		return errRegister
	}
	defer cmd.Close()
	old, kind, err := cmd.GetStringValue("")
	if errors.Is(err, registry.ErrNotExist) {
		return nil
	}
	if err != nil || kind != registry.SZ || !sameApp(old, exe) {
		return errConflict
	}
	return nil
}

func sameApp(command, exe string) bool {
	path, quoted := strings.CutPrefix(command, `"`)
	path, tail := strings.CutSuffix(path, `" "%1"`)
	return quoted && tail && !strings.Contains(path, `"`) && filepath.IsAbs(path) &&
		strings.EqualFold(filepath.Base(path), filepath.Base(exe))
}

// EnsureProtocol is called on a user-initiated login, never at startup.
// Check the merged view before creating a per-user handler so as not to
// silently shadow another application's machine-wide registration.
func EnsureProtocol() error {
	exe, err := os.Executable()
	if err != nil || !filepath.IsAbs(exe) || strings.ContainsAny(exe, "\"\r\n") {
		return errRegister
	}
	existing, err := registry.OpenKey(registry.CLASSES_ROOT, clientID, registry.READ)
	if err == nil {
		err = checkOwner(existing, exe)
		existing.Close()
		if err != nil {
			return err
		}
	} else if !errors.Is(err, registry.ErrNotExist) {
		return errRegister
	}
	key, exists, err := registry.CreateKey(registry.CURRENT_USER, `Software\Classes\`+clientID, registry.READ|registry.WRITE)
	if err != nil {
		return errRegister
	}
	defer key.Close()
	if exists {
		if err := checkOwner(key, exe); err != nil {
			return err
		}
	} else if key.SetStringValue(ownerKey, owner) != nil {
		return errRegister
	}
	cmd, _, err := registry.CreateKey(key, openCommand, registry.SET_VALUE)
	if err != nil {
		return errRegister
	}
	defer cmd.Close()
	if cmd.SetStringValue("", `"`+exe+`" "%1"`) != nil ||
		key.SetStringValue("", "URL:ModelSell") != nil || key.SetStringValue("URL Protocol", "") != nil {
		return errRegister
	}
	return nil
}
