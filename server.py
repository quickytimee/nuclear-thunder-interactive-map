from concurrent.futures import ThreadPoolExecutor
import http.server
import json
import os
import socketserver
import urllib.error
import urllib.parse
import urllib.request

PORT = 8000
WT_HOST = "http://127.0.0.1:8111"
GEMINI_MODEL = "gemini-3.5-flash-lite"


def load_env_key():
  # Baca GEMINI_API_KEY dari file .env di folder yang sama
  env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
  if os.path.exists(env_path):
    with open(env_path, "r", encoding="utf-8") as f:
      for line in f:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
          continue
        k, v = line.split("=", 1)
        if k.strip() == "GEMINI_API_KEY":
          return v.strip().strip('"').strip("'")
  return os.environ.get("GEMINI_API_KEY", "").strip()


def fetch_wt_json(endpoint, timeout=0.6):
  try:
    with urllib.request.urlopen(f"{WT_HOST}{endpoint}", timeout=timeout) as resp:
      return json.loads(resp.read().decode("utf-8", errors="ignore"))
  except Exception:
    return None


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
  daemon_threads = True
  allow_reuse_address = True


class NuclearMapHandler(http.server.SimpleHTTPRequestHandler):
  def end_headers(self):
    if not self.path.startswith("/wt-api/") and self.path != "/ai-wso":
      self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
    super().end_headers()

  def _send_json(self, code, payload):
    body = json.dumps(payload).encode("utf-8")
    self.send_response(code)
    self.send_header("Content-Type", "application/json; charset=utf-8")
    self.send_header("Cache-Control", "no-store")
    self.send_header("Content-Length", str(len(body)))
    self.end_headers()
    self.wfile.write(body)

  def do_GET(self):
    # Endpoint gabungan: 1 request dapat semua telemetri + hudmsg (kill feed)
    if self.path.startswith("/wt-api/live"):
      parsed = urllib.parse.urlparse(self.path)
      qs = urllib.parse.parse_qs(parsed.query)
      last_evt = qs.get("lastEvt", ["0"])[0]
      last_dmg = qs.get("lastDmg", ["0"])[0]

      map_info = fetch_wt_json("/map_info.json", timeout=0.5)
      if map_info is None:
        self._send_json(200, {"connected": False, "inMatch": False})
        return

      in_match = bool(isinstance(map_info, dict) and map_info.get("valid"))
      if not in_match:
        self._send_json(200, {
            "connected": True,
            "inMatch": False,
            "mapInfo": map_info,
            "mapObj": [],
            "state": {},
            "indicators": {},
            "hudmsg": {"events": [], "damage": []},
        })
        return

      with ThreadPoolExecutor(max_workers=4) as pool:
        f_obj = pool.submit(fetch_wt_json, "/map_obj.json")
        f_state = pool.submit(fetch_wt_json, "/state")
        f_ind = pool.submit(fetch_wt_json, "/indicators")
        f_hud = pool.submit(
            fetch_wt_json, f"/hudmsg?lastEvt={last_evt}&lastDmg={last_dmg}"
        )
        map_obj = f_obj.result() or []
        state = f_state.result() or {}
        indicators = f_ind.result() or {}
        hudmsg = f_hud.result() or {"events": [], "damage": []}

      self._send_json(200, {
          "connected": True,
          "inMatch": True,
          "mapInfo": map_info,
          "mapObj": map_obj,
          "state": state,
          "indicators": indicators,
          "hudmsg": hudmsg,
      })
      return

    # Proxy langsung data real-time dari War Thunder (port 8111)
    if self.path.startswith("/wt-api/"):
      wt_endpoint = self.path[len("/wt-api") :]
      target_url = f"{WT_HOST}{wt_endpoint}"
      try:
        with urllib.request.urlopen(target_url, timeout=0.8) as resp:
          data = resp.read()
          self.send_response(200)
          self.send_header("Content-Type", "application/json")
          self.send_header("Cache-Control", "no-store")
          self.end_headers()
          self.wfile.write(data)
      except (urllib.error.URLError, TimeoutError, ConnectionError):
        self._send_json(200, {"connected": False})
      return

    super().do_GET()

  def do_POST(self):
    if self.path != "/ai-wso":
      self._send_json(404, {"error": "Endpoint tidak ditemukan"})
      return

    api_key = load_env_key()
    if not api_key:
      self._send_json(
          500, {"error": "GEMINI_API_KEY belum diisi di file .env!"}
      )
      return

    try:
      length = int(self.headers.get("Content-Length", 0))
      raw = self.rfile.read(length)
      route_data = json.loads(raw.decode("utf-8"))
    except Exception as e:
      self._send_json(400, {"error": f"Data rute tidak valid: {e}"})
      return

    system_prompt = (
        "Kamu adalah WSO (Weapon Systems Officer) / AWACS taktis untuk pemain War Thunder "
        "mode Nuclear Escalation. Jawab dalam Bahasa Indonesia yang singkat, tegas, taktis, "
        "langsung ke poin (maksimal 4-5 poin pendek). Gunakan istilah relevan (SEAD, terrain masking, "
        "AGL, Shrike/Maverick/bom, radar pelacak, egress). Jangan bertele-tele."
    )
    user_prompt = (
        "Analisis rute serangan berikut dan berikan briefing taktis singkat "
        "(ancaman utama, cara masuk/SEAD, ketinggian aman, dan cara kabur/egress):\n"
        f"{json.dumps(route_data, ensure_ascii=False, indent=2)}"
    )

    gemini_url = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{GEMINI_MODEL}:generateContent"
    )
    payload = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
        "generationConfig": {"temperature": 0.4, "maxOutputTokens": 450},
    }

    req = urllib.request.Request(
        gemini_url,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        method="POST",
    )

    try:
      with urllib.request.urlopen(req, timeout=20) as resp:
        res_json = json.loads(resp.read().decode("utf-8"))
      text = res_json["candidates"][0]["content"]["parts"][0]["text"]
      self._send_json(200, {"briefing": text})
    except urllib.error.HTTPError as e:
      err_body = e.read().decode("utf-8", errors="ignore")
      self._send_json(
          e.code, {"error": f"Gemini API error ({e.code}): {err_body[:200]}"}
      )
    except Exception as e:
      self._send_json(500, {"error": f"Gagal menghubungi Gemini: {e}"})

  def log_message(self, format, *args):
    if not self.path.startswith("/wt-api/"):
      super().log_message(format, *args)


if __name__ == "__main__":
  key_status = "TERDETEKSI" if load_env_key() else "BELUM DIISI (.env)"
  with ThreadingHTTPServer(("", PORT), NuclearMapHandler) as httpd:
    print(f"Map lokal jalan di   : http://localhost:{PORT}")
    print(f"Proxy Live WT di     : http://localhost:{PORT}/wt-api/live")
    print(f"Status Gemini Key    : {key_status}")
    print("Tekan Ctrl+C untuk matiin server.")
    try:
      httpd.serve_forever()
    except KeyboardInterrupt:
      print("\nServer dimatikan.")