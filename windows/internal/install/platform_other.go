//go:build !windows

package install

import "os/exec"

func discover() toolchain   { return toolchain{} }
func hideConsole(*exec.Cmd) {}
