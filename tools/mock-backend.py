#!/usr/bin/env python3
"""Local stand-in for the Apps Script web app, for testing the front end.

Mimics the real behaviour that matters to the browser:
  POST /exec  -> 302 redirect to /echo?id=N (like script.google.com -> script.googleusercontent.com)
  GET  /echo  -> the JSON (or HTML for no-JS posts) with Access-Control-Allow-Origin: *
  GET  /exec?v=1&src=... -> 302 -> "ok" (visit ping)
Like Google, both the 302 and the echo carry Access-Control-Allow-Origin: * (browsers check CORS on
every redirect hop). OPTIONS is refused, as Apps Script can't answer preflights, so a front end that
triggered a preflight would fail here too. Mode "nocors" drops the header to simulate a broken deploy.

Control: GET /__mode?set=ok|invalid|busy|error|nocors|slow  ·  GET /__log -> JSON of requests
Usage:   python3 tools/mock-backend.py [port]   (default 8001)
"""
import json
import sys
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STATE = {"mode": "ok", "log": [], "echo": {}, "n": 0}


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body=b"", ctype="text/plain", cors=False, headers=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if cors:
            self.send_header("Access-Control-Allow-Origin", "*")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _redirect(self, payload, ctype):
        STATE["n"] += 1
        STATE["echo"][str(STATE["n"])] = (payload, ctype)
        self._send(302, b"", cors=(STATE["mode"] != "nocors"), headers={"Location": f"/echo?id={STATE['n']}"})

    def do_OPTIONS(self):  # Apps Script can't answer preflights; neither do we.
        STATE["log"].append({"method": "OPTIONS", "path": self.path})
        self._send(405, b"preflight not supported")

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        if u.path == "/__mode":
            STATE["mode"] = q.get("set", "ok")
            return self._send(200, b"mode=" + STATE["mode"].encode(), cors=True)
        if u.path == "/__log":
            return self._send(200, json.dumps(STATE["log"]).encode(), "application/json", cors=True)
        if u.path == "/__reset":
            STATE["log"].clear()
            return self._send(200, b"reset", cors=True)
        if u.path == "/exec":
            STATE["log"].append({"method": "GET", "path": self.path, "query": q,
                                 "cookie": self.headers.get("Cookie"), "referer": self.headers.get("Referer")})
            return self._redirect(b"ok", "text/plain")
        if u.path == "/echo":
            item = STATE["echo"].pop(q.get("id", ""), None)
            if not item:
                return self._send(404, b"gone")
            body, ctype = item
            return self._send(200, body, ctype, cors=(STATE["mode"] != "nocors"))
        self._send(404, b"not found")

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n).decode("utf-8")
        p = dict(urllib.parse.parse_qsl(raw, keep_blank_values=True))
        STATE["log"].append({"method": "POST", "path": self.path, "ctype": self.headers.get("Content-Type"),
                             "params": p, "cookie": self.headers.get("Cookie")})
        mode = STATE["mode"]
        if mode == "slow":
            time.sleep(4)
        if mode == "error":
            return self._send(500, b"<html>Internal error</html>", "text/html")
        result = {"ok": True}
        if mode == "invalid":
            result = {"ok": False, "code": "invalid", "fields": {"email": "Enter an email like name@company.com."}}
        elif mode == "busy":
            result = {"ok": False, "code": "busy"}
        if p.get("mode") == "json":
            return self._redirect(json.dumps(result).encode(), "application/json")
        page = (b"<!doctype html><title>Sent | Andrew Kresses</title><h1>Sent \xe2\x80\x94 check your inbox</h1>"
                b"<p>(mock no-JS thank-you page)</p>")
        self._send(200, page, "text/html; charset=utf-8")


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8001
    print(f"mock Apps Script on http://127.0.0.1:{port}/exec")
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
