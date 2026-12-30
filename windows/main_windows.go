package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	platform "github.com/wailsapp/wails/v2/pkg/options/windows"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/sys/windows"

	"modelsell.local/windows/internal/bridge"
	"modelsell.local/windows/internal/desktopauth"
)

//go:embed all:.build/ui
var content embed.FS

func launch(url string) error {
	address, err := windows.UTF16PtrFromString(url)
	if err != nil || windows.ShellExecute(0, windows.StringToUTF16Ptr("open"), address, nil, nil, windows.SW_SHOWNORMAL) != nil {
		return errors.New("无法打开默认浏览器，请检查 Windows 默认应用设置。")
	}
	return nil
}

func startupError(message string) {
	windows.MessageBox(0, windows.StringToUTF16Ptr(message), windows.StringToUTF16Ptr("ModelSell 启动失败"), windows.MB_ICONERROR)
	os.Exit(1)
}

func main() {
	cli, err := bridge.New()
	if err != nil {
		startupError(err.Error())
		return
	}
	assets, err := fs.Sub(content, ".build/ui")
	if err != nil {
		startupError("界面资源不可用，请重新安装。")
		return
	}
	app := &App{cli: cli, open: launch, register: desktopauth.EnsureProtocol}
	ready := make(chan struct{})
	app.exchanging = func() { runtime.EventsEmit(app.ctx, "savingLogin") }
	var cache string
	if dir := os.Getenv("LOCALAPPDATA"); filepath.IsAbs(dir) {
		cache = filepath.Join(dir, "ModelSell", "WebView2")
	}
	messages := platform.DefaultMessages()
	messages.InstallationRequired = "运行 ModelSell 需要 Microsoft Edge WebView2。按确定下载并安装。"
	messages.UpdateRequired = "请更新 Microsoft Edge WebView2。按确定开始更新。"
	messages.DownloadPage = "请安装或更新 Microsoft Edge WebView2。按确定打开微软下载页面。最低版本为 "
	messages.MissingRequirements = "需要 WebView2"
	messages.FailedToInstall = "安装失败，请检查网络或联系系统管理员。"
	err = wails.Run(&options.App{
		Title: "ModelSell", Width: 1080, Height: 734, DisableResize: true,
		BackgroundColour: options.NewRGBA(244, 245, 246, 0),
		AssetServer:      &assetserver.Options{Assets: assets},
		DragAndDrop:      &options.DragAndDrop{DisableWebViewDrop: true},
		Bind:             []interface{}{app},
		OnStartup:        func(ctx context.Context) { app.ctx = ctx; close(ready) },
		OnBeforeClose: func(ctx context.Context) bool {
			if !app.busy.Load() {
				return false
			}
			runtime.EventsEmit(ctx, "writeInProgress")
			return true
		},
		SingleInstanceLock: &options.SingleInstanceLock{
			UniqueId: "ModelSellWindows",
			OnSecondInstanceLaunch: func(data options.SecondInstanceData) {
				<-ready
				runtime.WindowUnminimise(app.ctx)
				runtime.WindowShow(app.ctx)
				app.receive(data.Args)
			},
		},
		Windows: &platform.Options{
			WebviewIsTransparent: true, WindowIsTranslucent: true, BackdropType: platform.Mica,
			DisablePinchZoom: true, WebviewUserDataPath: cache, Messages: messages,
			DLLSearchPaths: platform.DLLSearchSystem32 | platform.DLLSearchApplicationDir,
		},
	})
	if err != nil {
		startupError("无法启动 ModelSell，请检查 WebView2 运行环境和安装目录。")
	}
}
