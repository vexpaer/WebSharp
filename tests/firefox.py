"""Optional Firefox smoke test. Only a temporary, standalone profile is used."""
import json
import pathlib
import socket
import subprocess
import sys
import tempfile
import time

with tempfile.TemporaryDirectory(prefix="websharp-firefox-") as profile:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    pathlib.Path(profile, "user.js").write_text(f'user_pref("marionette.port", {port});\n')
    proc = subprocess.Popen([sys.argv[1], "-no-remote", "-profile", profile,
                             "-headless", "-marionette", "about:blank"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(100):
            try:
                sock = socket.create_connection(("127.0.0.1", port), 10)
                break
            except ConnectionRefusedError:
                time.sleep(.1)
        else:
            raise TimeoutError("Marionette did not start")
        with sock, sock.makefile("rb") as f:
            def receive():
                n = b""
                while True:
                    b = f.read(1)
                    if b == b":":
                        break
                    if not b:
                        raise EOFError()
                    n += b
                return json.loads(f.read(int(n)))

            def call(name, args):
                data = json.dumps([0, 1, name, args]).encode()
                sock.sendall(str(len(data)).encode() + b":" + data)
                reply = receive()
                assert not reply[2], reply[2]
                return reply[3]

            assert receive()["applicationType"] == "gecko"
            print(call("WebDriver:NewSession", {})["capabilities"]["browserVersion"])
            result = call("Addon:Install", {"path": str(pathlib.Path("dist/firefox").resolve()), "temporary": True})
            ids = json.loads(pathlib.Path("dist/extension-ids.json").read_text(encoding="utf8"))
            assert result["value"] == ids["firefox"]["addonId"], result
            print("PASS Firefox temporary extension", result)
            call("Marionette:Quit", {"flags": ["eForceQuit"]})
    finally:
        try:
            proc.wait(timeout=6)
        except subprocess.TimeoutExpired:
            proc.terminate()
            proc.wait()
