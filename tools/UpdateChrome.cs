using System;
using System.IO;
using System.Threading;

// Use the same installer, origin checks and busy-session guard as Setup.
internal static class UpdateChrome {
    static int Main() {
        try {
            bool first;
            using (var mutex = new Mutex(true, @"Local\WebSharpSetup", out first)) {
                if (!first) throw new IOException("另一个安装程序正在更新 WebSharp。");
                var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WebSharp");
                var runtime = new Runtime(root, false);
                runtime.Install(new[] { "Chrome" });
                runtime.Start();
            }
            return 0;
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
            return 1;
        }
    }
}
