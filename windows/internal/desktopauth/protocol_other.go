//go:build !windows

package desktopauth

import "errors"

func EnsureProtocol() error {
	return errors.New("请在 Windows 中启动官网登录。")
}
