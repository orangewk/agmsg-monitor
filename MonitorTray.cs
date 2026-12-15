using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class MonitorTray : ApplicationContext
{
    const string Local = "http://127.0.0.1:19580/";
    readonly string root, node;
    readonly NotifyIcon tray = new NotifyIcon();
    readonly ContextMenuStrip menu = new ContextMenuStrip();
    readonly ToolStripItem status, open, copy, start;
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
    readonly Icon green = Badge(Color.FromArgb(25, 201, 151));
    readonly Icon amber = Badge(Color.FromArgb(255, 183, 48));
    readonly Icon red = Badge(Color.FromArgb(255, 93, 100));
    string mobile, last;
    bool checking, closed, announced, showWhenReady;

    [DllImport("user32.dll")]
    static extern bool DestroyIcon(IntPtr handle);

    static Icon Badge(Color color)
    {
        using (var bmp = new Bitmap(32, 32))
        using (var g = Graphics.FromImage(bmp))
        using (var bg = new SolidBrush(Color.FromArgb(16, 36, 62)))
        using (var dot = new SolidBrush(color))
        using (var line = new Pen(Color.White, 2.5f))
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.FillEllipse(bg, 0, 0, 32, 32);
            g.DrawLines(line, new [] { new Point(8, 19), new Point(15, 9), new Point(23, 20) });
            g.FillEllipse(Brushes.White, 5, 16, 7, 7);
            g.FillEllipse(Brushes.White, 11, 5, 8, 8);
            g.FillEllipse(dot, 16, 14, 14, 14);
            var handle = bmp.GetHicon();
            try { return (Icon)Icon.FromHandle(handle).Clone(); }
            finally { DestroyIcon(handle); }
        }
    }

    string MobileUrl()
    {
        try {
            var json = File.ReadAllText(Path.Combine(root, "monitor.local.json"));
            var cfg = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(json);
            IPAddress ip;
            if (!IPAddress.TryParse(cfg["tailHost"] as string, out ip)) return null;
            var b = ip.GetAddressBytes();
            if (b.Length == 4 && b[0] == 100 && b[1] >= 64 && b[1] < 128)
                return "http://" + ip + ":19580/";
        } catch (Exception) { }
        return null;
    }

    static bool ServesDashboard(string url)
    {
        try {
            var req = (HttpWebRequest)WebRequest.Create(url);
            req.Proxy = null;
            req.AllowAutoRedirect = false;
            req.Timeout = req.ReadWriteTimeout = 1800;
            using (var res = (HttpWebResponse)req.GetResponse())
            using (var reader = new StreamReader(res.GetResponseStream())) {
                var buf = new char[512];
                return res.StatusCode == HttpStatusCode.OK &&
                    new string(buf, 0, reader.ReadBlock(buf, 0, buf.Length)).Contains("<title>agmsg");
            }
        } catch (Exception) { return false; }
    }

    void State(string text, Icon icon)
    {
        if (last == text) return;
        last = text;
        status.Text = "agmsg Monitor  •  " + text;
        tray.Text = "agmsg Monitor  |  " + text;
        tray.Icon = icon;
    }

    async void Refresh(bool launch)
    {
        if (checking || closed) return;
        checking = true;
        start.Enabled = false;
        try {
            bool local = await Task.Run(() => ServesDashboard(Local));
            if (!local && launch && !closed) {
                State("起動中", amber);
                using (Process.Start(new ProcessStartInfo(node, "monitor.mts") {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true
                })) { }
                for (int i = 0; i < 5 && !local && !closed; i++) {
                    await Task.Delay(750);
                    local = await Task.Run(() => ServesDashboard(Local));
                }
            }
            if (closed) return;
            mobile = MobileUrl();
            bool tail = local && mobile != null && await Task.Run(() => ServesDashboard(mobile));
            if (closed) return;
            copy.Enabled = mobile != null;
            open.Enabled = local;
            start.Enabled = !local;
            State(!local ? "PC 配信を確認できません" : mobile == null ? "PC 配信中" :
                tail ? "PC・Tailscale 配信中" : "PC 配信中・Tailscale 待機中",
                !local ? red : mobile != null && !tail ? amber : green);
        } catch (Exception) {
            if (closed) return;
            start.Enabled = true;
            State("起動失敗・設定を確認してください", red);
        } finally { checking = false; }
        if (!announced && !closed) {
            announced = true;
            if (showWhenReady && open.Enabled) { Dashboard(); return; }
            tray.ShowBalloonTip(5000, "agmsg Monitor", last + "。右クリックでメニューを表示します。", ToolTipIcon.Info);
        }
    }

    static void Dashboard() {
        Process.Start(new ProcessStartInfo(Local) { UseShellExecute = true });
    }

    MonitorTray(string directory, string runtime)
    {
        root = directory; node = runtime;
        status = menu.Items.Add("agmsg Monitor");
        status.Enabled = false;
        menu.Items.Add(new ToolStripSeparator());
        open = menu.Items.Add("モニターを開く", null, delegate { Dashboard(); });
        copy = menu.Items.Add("iPhone 用 URL をコピー", null, delegate {
            try { Clipboard.SetText(mobile); }
            catch (ExternalException) { MessageBox.Show(mobile, "agmsg Monitor"); }
        });
        open.Enabled = copy.Enabled = false;
        start = menu.Items.Add("配信を開始", null, delegate { Refresh(true); });
        menu.Items.Add("状態を更新", null, delegate { Refresh(false); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("通知アイコンを終了（配信は継続）", null, delegate { ExitThread(); });
        tray.ContextMenuStrip = menu;
        tray.DoubleClick += delegate { if (open.Enabled) Dashboard(); else Refresh(true); };
        State("確認中", amber);
        tray.Visible = true;
        timer.Interval = 30000;
        timer.Tick += delegate { Refresh(false); };
        timer.Start();
        EventHandler initial = null;
        initial = delegate { Application.Idle -= initial; Refresh(true); };
        Application.Idle += initial;
    }

    protected override void ExitThreadCore()
    {
        closed = true;
        timer.Dispose();
        tray.Visible = false;
        tray.Dispose(); menu.Dispose();
        green.Dispose(); amber.Dispose(); red.Dispose();
        base.ExitThreadCore();
    }

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length < 2) return;
        bool first;
        using (var instance = new Mutex(false, @"Local\AgmsgMonitorTray-19580", out first)) {
            bool show = args.Length == 3 && args[2] == "--open";
            if (!first) { if (show) Dashboard(); return; }
            Application.EnableVisualStyles();
            var app = new MonitorTray(args[0], args[1]);
            app.showWhenReady = show;
            app.tray.BalloonTipClicked += delegate { if (app.open.Enabled) Dashboard(); };
            Application.Run(app);
        }
    }
}
