// Generate Windows icon, version metadata and per-monitor DPI manifest from repository assets.
package main

import (
	"image/png"
	"os"

	"github.com/tc-hib/winres"
	"github.com/tc-hib/winres/version"
)

func must(err error) {
	if err != nil {
		panic(err)
	}
}

func main() {
	src, err := os.Open("../macOS/Sources/ModelSell/Branding/modelsell.png")
	must(err)
	img, err := png.Decode(src)
	must(err)
	must(src.Close())
	icon, err := winres.NewIconFromResizedImage(img, []int{16, 24, 32, 48, 64, 128, 256})
	must(err)
	ico, err := os.Create(".build/ModelSell.ico")
	must(err)
	must(icon.SaveICO(ico))
	must(ico.Close())
	var assets winres.ResourceSet
	// Wails loads the window icon from group 3.
	must(assets.SetIcon(winres.ID(3), icon))
	assets.SetManifest(winres.AppManifest{
		Description: "ModelSell", Compatibility: winres.Win10AndAbove,
		DPIAwareness: winres.DPIPerMonitorV2, ExecutionLevel: winres.AsInvoker, LongPathAware: true, UseCommonControlsV6: true,
	})
	meta := version.Info{Type: version.App}
	meta.SetFileVersion(os.Args[1])
	meta.SetProductVersion(os.Args[1])
	for k, v := range map[string]string{
		version.CompanyName: "ModelSell", version.ProductName: "ModelSell",
		version.FileDescription: "ModelSell for Windows", version.OriginalFilename: "ModelSell.exe",
		version.FileVersion: os.Args[1], version.ProductVersion: os.Args[1],
	} {
		must(meta.Set(version.LangDefault, k, v))
	}
	assets.SetVersionInfo(meta)
	out, err := os.Create("resources_windows_amd64.syso")
	must(err)
	must(assets.WriteObject(out, winres.ArchAMD64))
	must(out.Close())
}
