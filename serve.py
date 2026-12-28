"""本機伺服器：python serve.py [--no-browser] [--port N]"""
import argparse
import functools
import http.server
import pathlib
import webbrowser


class Handler(http.server.SimpleHTTPRequestHandler):
    # 明確指定，避免 Windows 登錄檔把 .js 對應成 text/plain
    extensions_map = {
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".webmanifest": "application/manifest+json",
        ".png": "image/png",
        ".svg": "image/svg+xml",
        ".wasm": "application/wasm",
        "": "application/octet-stream",
    }

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


class Server(http.server.ThreadingHTTPServer):
    allow_reuse_address = False  # Windows 上設為 True 會讓兩個程式同時佔用同一個埠
    request_queue_size = 128  # 網頁一次會載入幾十個檔案，預設的 5 可能拒絕連線


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--no-browser", action="store_true")
    args = ap.parse_args()
    url = f"http://127.0.0.1:{args.port}/"
    root = str(pathlib.Path(__file__).resolve().parent)
    try:
        server = Server(("127.0.0.1", args.port), functools.partial(Handler, directory=root))
    except OSError as e:
        print(f"無法使用連接埠 {args.port}（{e}）。可能已經在執行，請開啟 {url} 或改用 --port。")
        if not args.no_browser:
            webbrowser.open(url)
        return
    print(f"殘局訓練器：{url}  （關閉此視窗或按 Ctrl+C 結束）")
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
