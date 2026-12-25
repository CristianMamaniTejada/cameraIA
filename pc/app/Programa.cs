// cameraIA.exe: arranca el servidor, abre el panel en su propia ventana y pone a Claude al costado.
// Se compila con el csc.exe que trae Windows (C# 5): ver compilar.ps1.
//
//   cameraIA.exe            abre el programa; al cerrar la ventana se apaga el servidor que él mismo encendió.
//   cameraIA.exe --claude   coloca el panel a la izquierda y Claude a la derecha (lo usa el botón del panel).
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("cameraIA")]
[assembly: AssemblyProduct("cameraIA")]
[assembly: AssemblyVersion("0.1.0.0")]

static class Programa
{
    // Códigos de salida de --claude; los traduce pc/server/claude.js.
    const int Listo = 0, SinClaude = 2, ClaudeNoAbrio = 3;
    const string AppDeClaude = "Claude_pzs8sxrjxfjjc!Claude";

    [STAThread]
    static int Main(string[] args)
    {
        Win.SetProcessDPIAware();
        if (args.Length == 1 && args[0] == "--claude") return Costado();
        bool primero;
        using (var unico = new Mutex(true, "Local\\cameraIA.programa", out primero))
        {
            if (!primero)
            {
                IntPtr abierta = VentanaPanel();
                if (abierta != IntPtr.Zero) Win.Traer(abierta);
                return 0;
            }
            try
            {
                Abrir();
                return 0;
            }
            catch (Exception e)
            {
                MessageBox.Show(e.Message, "cameraIA", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }
    }

    // ---------- Programa ----------

    static void Abrir()
    {
        string raiz = AppDomain.CurrentDomain.BaseDirectory;
        string puerto = Environment.GetEnvironmentVariable("CAMERAIA_PANEL_PORT");
        string url = "http://127.0.0.1:" + (string.IsNullOrEmpty(puerto) ? "8080" : puerto) + "/";
        Process servidor = EsPanel(url) ? null : Encender(raiz, url);
        try
        {
            string navegador = Navegador();
            // Con un perfil normal, Edge inicia sesión solo y copia contraseñas e historial dentro del proyecto. Hacen falta las
            // tres opciones: en privado, sin sincronizar y sin inicio de sesión implícito.
            string privado = navegador.EndsWith("msedge.exe", StringComparison.OrdinalIgnoreCase) ? "--inprivate" : "--incognito";
            var info = new ProcessStartInfo(navegador, privado + " --disable-sync --disable-features=msImplicitSignin,msEdgeImplicitSignin --app=" + url + "#/conexion --user-data-dir=\"" +
                Path.Combine(raiz, "pc", ".app") + "\" --no-first-run --no-default-browser-check --disable-extensions" +
                " --disable-background-mode --start-maximized");
            info.UseShellExecute = true;
            using (Process ventana = Process.Start(info))
            {
                if (Esperar(VentanaPanel, 30) == IntPtr.Zero) throw new Exception("No se pudo abrir la ventana del panel.");
                // Una recarga puede cambiar el título un instante: se da por cerrada si falta dos veces seguidas.
                for (int faltas = 0; faltas < 2; Thread.Sleep(400)) faltas = VentanaPanel() == IntPtr.Zero ? faltas + 1 : 0;
            }
        }
        finally
        {
            if (servidor != null) Apagar(servidor);
        }
    }

    static Process Encender(string raiz, string url)
    {
        string guion = Path.Combine(raiz, "pc", "server", "index.js");
        if (!File.Exists(guion)) throw new Exception("No encuentro " + guion + ".\nDeja cameraIA.exe dentro de la carpeta del proyecto.");
        var info = new ProcessStartInfo("node", "\"" + guion + "\"");
        info.WorkingDirectory = raiz;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardInput = info.RedirectStandardOutput = info.RedirectStandardError = true;
        info.StandardErrorEncoding = Encoding.UTF8;
        info.EnvironmentVariables["CAMERAIA_ATTACHED"] = "1"; // el servidor termina cuando se cierra su entrada
        Process p;
        try
        {
            p = Process.Start(info);
        }
        catch (Win32Exception)
        {
            throw new Exception("Falta Node.js. Instálalo desde https://nodejs.org y vuelve a abrir cameraIA.");
        }
        var errores = new StringBuilder();
        p.OutputDataReceived += delegate { };
        p.ErrorDataReceived += (o, e) => { if (e.Data != null) lock (errores) { if (errores.Length < 1500) errores.AppendLine(e.Data); } };
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();
        for (var reloj = Stopwatch.StartNew(); reloj.Elapsed.TotalSeconds < 30; Thread.Sleep(150))
        {
            if (p.HasExited)
            {
                p.WaitForExit(); // termina de leer los mensajes
                lock (errores) throw new Exception("El servidor no arrancó.\n\n" + errores);
            }
            if (EsPanel(url)) return p;
        }
        Apagar(p);
        throw new Exception("El servidor no respondió en 30 segundos.");
    }

    static void Apagar(Process servidor)
    {
        try
        {
            servidor.StandardInput.Close();
            if (!servidor.WaitForExit(5000)) servidor.Kill();
        }
        catch (InvalidOperationException) { }
        catch (IOException) { }
        servidor.Dispose();
    }

    /** Distingue nuestro servidor de otro programa que use el mismo puerto. */
    static bool EsPanel(string url)
    {
        try
        {
            var pedido = (HttpWebRequest)WebRequest.Create(url);
            pedido.Proxy = null;
            pedido.Timeout = pedido.ReadWriteTimeout = 1500;
            using (var r = pedido.GetResponse())
            using (var lector = new StreamReader(r.GetResponseStream()))
                return lector.ReadToEnd().Contains("<title>cameraIA</title>");
        }
        catch (WebException) { return false; }
        catch (IOException) { return false; }
    }

    static string Navegador()
    {
        foreach (string exe in new[] { "msedge.exe", "chrome.exe" })
            foreach (string zona in new[] { "HKEY_LOCAL_MACHINE", "HKEY_CURRENT_USER" })
            {
                var ruta = Registry.GetValue(zona + "\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\" + exe, "", null) as string;
                if (ruta != null && File.Exists(ruta.Trim('"'))) return ruta.Trim('"');
            }
        throw new Exception("Hace falta Microsoft Edge o Google Chrome para mostrar el panel.");
    }

    // ---------- Claude al costado ----------

    static int Costado()
    {
        IntPtr claude = VentanaClaude();
        if (claude == IntPtr.Zero)
        {
            if (Registry.ClassesRoot.OpenSubKey("claude") == null) return SinClaude;
            Process.Start("explorer.exe", "shell:AppsFolder\\" + AppDeClaude);
            claude = Esperar(VentanaClaude, 25);
            if (claude == IntPtr.Zero) return ClaudeNoAbrio;
            Thread.Sleep(600); // al abrir, la app recoloca su ventana una vez
        }
        IntPtr panel = VentanaPanel();
        var zona = Screen.FromHandle(panel != IntPtr.Zero ? panel : claude).WorkingArea;
        int mitad = zona.Width / 2;
        // Claude tiene un ancho mínimo: primero se coloca él y el panel ocupa lo que queda.
        Win.Colocar(claude, zona.Right - mitad, zona.Top, mitad, zona.Height);
        int ancho = Math.Min(Win.Marco(claude).Ancho, zona.Width);
        if (ancho > mitad + 2) Win.Colocar(claude, zona.Right - ancho, zona.Top, ancho, zona.Height);
        else ancho = mitad;
        if (panel != IntPtr.Zero && zona.Width - ancho >= 320) Win.Colocar(panel, zona.Left, zona.Top, zona.Width - ancho, zona.Height);
        return Listo;
    }

    static IntPtr VentanaPanel()
    {
        // En modo aplicación el título es el de la página, más "[InPrivate]" o "(Incógnito)"; una pestaña normal añade otra cosa.
        return Win.Buscar((titulo, proceso) => (titulo == "cameraIA" || titulo.StartsWith("cameraIA - [") || titulo.StartsWith("cameraIA (")) && (proceso == "msedge" || proceso == "chrome"));
    }

    static IntPtr VentanaClaude()
    {
        return Win.Buscar((titulo, proceso) => proceso == "claude");
    }

    static IntPtr Esperar(Func<IntPtr> buscar, int segundos)
    {
        for (var reloj = Stopwatch.StartNew(); reloj.Elapsed.TotalSeconds < segundos; Thread.Sleep(200))
        {
            IntPtr v = buscar();
            if (v != IntPtr.Zero) return v;
        }
        return IntPtr.Zero;
    }
}

/** Lo mínimo de la API de ventanas de Windows. */
static class Win
{
    [StructLayout(LayoutKind.Sequential)]
    public struct Rect
    {
        public int Izq, Arr, Der, Aba;
        public int Ancho { get { return Der - Izq; } }
        public int Alto { get { return Aba - Arr; } }
    }

    delegate bool CadaVentana(IntPtr v, IntPtr dato);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] static extern bool EnumWindows(CadaVentana f, IntPtr dato);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr v);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr v);
    [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr v);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr v, StringBuilder t, int max);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr v, out uint pid);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr v, out Rect r);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr v, int modo);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr v);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr v, IntPtr tras, int x, int y, int w, int h, uint banderas);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr v, int cual, out Rect r, int bytes);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr v, int cual, out int valor, int bytes);

    const int Restaurar = 9, MarcoVisible = 9, Oculta = 14;
    const uint SinTamano = 1, SinMover = 2, SinActivar = 0x10;
    static readonly IntPtr Encima = new IntPtr(-1), NoEncima = new IntPtr(-2);

    /** La primera ventana visible, de delante hacia atrás, que cumple la condición. */
    public static IntPtr Buscar(Func<string, string, bool> sirve)
    {
        IntPtr hallada = IntPtr.Zero;
        EnumWindows((v, d) =>
        {
            int oculta;
            if (!IsWindowVisible(v) || (DwmGetWindowAttribute(v, Oculta, out oculta, 4) == 0 && oculta != 0)) return true;
            var titulo = new StringBuilder(300);
            GetWindowText(v, titulo, titulo.Capacity);
            Rect r;
            GetWindowRect(v, out r);
            // Fuera avisos y ventanas auxiliares.
            if (titulo.Length == 0 || (!IsIconic(v) && (r.Ancho < 300 || r.Alto < 200))) return true;
            uint pid;
            GetWindowThreadProcessId(v, out pid);
            string proceso;
            try
            {
                using (var p = Process.GetProcessById((int)pid)) proceso = p.ProcessName.ToLowerInvariant();
            }
            catch (ArgumentException) { return true; }
            catch (InvalidOperationException) { return true; }
            if (!sirve(titulo.ToString(), proceso)) return true;
            hallada = v;
            return false;
        }, IntPtr.Zero);
        return hallada;
    }

    /** Borde que se ve, sin la sombra invisible que Windows suma a cada lado. */
    public static Rect Marco(IntPtr v)
    {
        Rect r;
        if (DwmGetWindowAttribute(v, MarcoVisible, out r, Marshal.SizeOf(typeof(Rect))) != 0) GetWindowRect(v, out r);
        return r;
    }

    public static void Colocar(IntPtr v, int x, int y, int ancho, int alto)
    {
        if (IsIconic(v) || IsZoomed(v))
        {
            ShowWindow(v, Restaurar);
            if (IsZoomed(v)) ShowWindow(v, Restaurar); // estaba minimizada desde pantalla completa
            Thread.Sleep(250);
        }
        Rect fuera;
        GetWindowRect(v, out fuera);
        Rect visible = Marco(v);
        int izq = visible.Izq - fuera.Izq, arr = visible.Arr - fuera.Arr;
        // Subir y soltar la deja delante sin robar el teclado.
        SetWindowPos(v, Encima, x - izq, y - arr, ancho + izq + fuera.Der - visible.Der, alto + arr + fuera.Aba - visible.Aba, SinActivar);
        SetWindowPos(v, NoEncima, 0, 0, 0, 0, SinMover | SinTamano | SinActivar);
        Thread.Sleep(120);
    }

    public static void Traer(IntPtr v)
    {
        if (IsIconic(v)) ShowWindow(v, Restaurar);
        SetForegroundWindow(v);
    }
}
