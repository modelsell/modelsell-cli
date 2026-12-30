package desktopauth

import "testing"

func TestSameApp(t *testing.T) {
	exe := `C:\Program Files\ModelSell\ModelSell.exe`
	for _, old := range []string{
		`"C:\Program Files\ModelSell\ModelSell.exe" "%1"`,
		`"D:\用户\软件\modelsell.exe" "%1"`,
	} {
		if !sameApp(old, exe) {
			t.Fatal("existing ModelSell handler not recognized")
		}
	}
	for _, foreign := range []string{
		`"C:\Other\Other.exe" "%1"`, `"ModelSell.exe" "%1"`,
		`"C:\Other\Other.exe" "C:\Program Files\ModelSell.exe" "%1"`,
		`"C:\Other\ModelSell.exe" --extra "%1"`, `"C:\Other\ModelSell.exe" %1`,
	} {
		if sameApp(foreign, exe) {
			t.Fatal("unexpected handler accepted")
		}
	}
}
