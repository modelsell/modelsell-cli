package install

import (
	"os/exec"
	"path/filepath"
	"syscall"

	"golang.org/x/sys/windows"
)

func discover() toolchain {
	system, err := windows.GetWindowsDirectory()
	if err != nil {
		return toolchain{}
	}
	roaming, err := windows.KnownFolderPath(windows.FOLDERID_RoamingAppData, 0)
	if err != nil {
		return toolchain{}
	}
	programs, _ := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	local, _ := windows.KnownFolderPath(windows.FOLDERID_LocalAppData, 0)
	return locate(system, roaming, filepath.Join(programs, "nodejs"), filepath.Join(local, "Programs", "nodejs"))
}

func hideConsole(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
}
