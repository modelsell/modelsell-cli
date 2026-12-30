//go:build !windows

package bridge

import "os/exec"

func hideConsole(cmd *exec.Cmd) {}
