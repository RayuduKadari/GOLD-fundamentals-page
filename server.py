"""Local HTTP server for the Gold Fundamental Dashboard."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from fundamentals import DashboardDataManager


BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"


class GoldDashboardHandler(BaseHTTPRequestHandler):
    """HTTP request handler serving static UI assets and JSON API endpoints."""

    data_manager: DashboardDataManager = DashboardDataManager(ttl_seconds=55)

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        # Keep console output clean and readable
        print(f"[{self.log_date_time_string()}] {self.address_string()} - {format % args}")

    def _write_body(self, body: bytes) -> None:
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _send_json(self, status: int, payload: dict[str, Any], head_only: bool = False) -> None:
        body = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
        self.end_headers()
        if not head_only:
            self._write_body(body)

    def _send_file(self, file_path: Path, head_only: bool = False) -> None:
        if not file_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        mime, _ = mimetypes.guess_type(str(file_path))
        if file_path.suffix == ".css":
            mime = "text/css"
        elif file_path.suffix == ".js":
            mime = "application/javascript"
        elif file_path.suffix == ".html":
            mime = "text/html"
        elif file_path.suffix == ".webmanifest":
            mime = "application/manifest+json"
        elif file_path.suffix == ".svg":
            mime = "image/svg+xml"
        content = file_path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        if not head_only:
            self._write_body(content)

    def _handle_read(self, head_only: bool = False) -> None:
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)

        if path == "/api/health":
            self._send_json(HTTPStatus.OK, {"status": "ok", "service": "gold-fundamental-dashboard"}, head_only=head_only)
            return

        if path == "/api/dashboard":
            force = query.get("force", ["0"])[0] in {"1", "true", "yes"}
            try:
                data = self.data_manager.get_dashboard_data(force_refresh=force)
                self._send_json(HTTPStatus.OK, data, head_only=head_only)
            except Exception as exc:  # noqa: BLE001
                self._send_json(
                    HTTPStatus.INTERNAL_SERVER_ERROR,
                    {"error": f"Failed to collect dashboard data: {exc}"},
                    head_only=head_only,
                )
            return

        if path in {"/", "/index.html"}:
            self._send_file(STATIC_DIR / "index.html", head_only=head_only)
            return

        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            target = (STATIC_DIR / rel).resolve()
            if STATIC_DIR.resolve() not in target.parents and target != STATIC_DIR.resolve():
                self.send_error(HTTPStatus.FORBIDDEN, "Forbidden")
                return
            self._send_file(target, head_only=head_only)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def do_GET(self) -> None:  # noqa: N802
        self._handle_read(head_only=False)

    def do_HEAD(self) -> None:  # noqa: N802
        self._handle_read(head_only=True)


def create_server(host: str = "127.0.0.1", port: int = 8787) -> ThreadingHTTPServer:
    GoldDashboardHandler.data_manager = DashboardDataManager(ttl_seconds=55)
    return ThreadingHTTPServer((host, port), GoldDashboardHandler)


def resolve_bind_config(environ: dict[str, str] | None = None) -> tuple[str, int]:
    """Resolve bind host and port from environment variables for local or cloud PaaS use."""
    env = os.environ if environ is None else environ
    cloud_port = env.get("PORT")
    port_raw = cloud_port or env.get("GOLD_DASH_PORT") or "8787"
    default_host = "0.0.0.0" if cloud_port else "127.0.0.1"
    host = env.get("GOLD_DASH_HOST") or default_host
    return host, int(port_raw)


def main() -> None:
    default_host, default_port = resolve_bind_config()
    parser = argparse.ArgumentParser(description="Run the Gold Fundamental Dashboard server.")
    parser.add_argument("--host", default=default_host)
    parser.add_argument("--port", type=int, default=default_port)
    args = parser.parse_args()

    server = create_server(host=args.host, port=args.port)
    print(f"Gold Fundamental Dashboard running at http://{args.host}:{args.port}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Gold Fundamental Dashboard...")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
