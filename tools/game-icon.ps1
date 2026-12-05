# Достаёт иконку 256×256 из .exe игры и сохраняет в PNG (для переключателя игр в меню).
# Запуск: powershell -File tools/game-icon.ps1 <exe> <png>
param([string]$Exe, [string]$Png)
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System; using System.Runtime.InteropServices; using System.Drawing;
public static class GameIco {
  [DllImport("shell32.dll", CharSet=CharSet.Unicode)] static extern int SHDefExtractIconW(string f, int i, uint fl, out IntPtr large, out IntPtr small, uint size);
  [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr h);
  public static void Save(string exe, string png) {
    IntPtr l, s; int r = SHDefExtractIconW(exe, 0, 0, out l, out s, 256);
    if (r != 0 || l == IntPtr.Zero) throw new Exception("no icon in " + exe);
    using (var ic = Icon.FromHandle(l)) using (var b = ic.ToBitmap()) b.Save(png, System.Drawing.Imaging.ImageFormat.Png);
    DestroyIcon(l); if (s != IntPtr.Zero) DestroyIcon(s);
  }
}
'@
[GameIco]::Save($Exe, $Png)
