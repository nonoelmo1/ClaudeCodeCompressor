#!/usr/bin/env python3
"""Local compression helper for the "Claude Auto-Compress" browser extension.

Listens on 127.0.0.1 only and shrinks video/audio files below a target size with
ffmpeg. It auto-detects the best working H.264 encoder on this machine
(VideoToolbox / NVENC / QuickSync / AMF / VAAPI, else libx264 2-pass).
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

PORT = int(os.environ.get("CCC_PORT", "47615"))
VERSION = "1.1.0"


def cache_dir():
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local")) / "claude-compress"
    if sys.platform == "darwin":
        return Path.home() / "Library/Caches/claude-compress"
    return Path(os.environ.get("XDG_CACHE_HOME", Path.home() / ".cache")) / "claude-compress"


JOBS_DIR = cache_dir() / "jobs"
ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
JOBS = {}
LOCK = threading.Lock()
_ENCODERS = None
CORES = os.cpu_count() or 4


# ───────────────────────── helpers ─────────────────────────
def sh(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


HW_ORDER = ["h264_videotoolbox", "h264_nvenc", "h264_qsv", "h264_amf", "h264_vaapi"]


def vaapi_device():
    import glob
    devs = sorted(glob.glob("/dev/dri/renderD*"))
    return devs[0] if devs else None


def spec(enc, vbr):
    """(input args, filter tail, encoder args) for one encoder at a target bitrate."""
    b, mx = str(vbr), str(int(vbr * 1.25))
    pre, tail = [], ["format=yuv420p"]
    if enc == "h264_nvenc":
        v = ["-c:v", enc, "-preset", "p7", "-tune", "hq", "-rc", "vbr", "-multipass", "fullres", "-spatial-aq", "1",
             "-temporal-aq", "1", "-rc-lookahead", "24", "-profile:v", "high", "-b:v", b, "-maxrate", mx, "-bufsize", str(vbr * 2)]
    elif enc == "h264_videotoolbox":
        v = ["-c:v", enc, "-b:v", b, "-maxrate", mx, "-profile:v", "high"]
    elif enc == "h264_qsv":
        v = ["-c:v", enc, "-preset", "slow", "-b:v", b, "-maxrate", mx]
    elif enc == "h264_amf":
        v = ["-c:v", enc, "-quality", "quality", "-rc", "vbr_peak", "-b:v", b, "-maxrate", mx]
    elif enc == "h264_vaapi":
        dev = vaapi_device()
        if not dev:
            return None
        pre, tail = ["-vaapi_device", dev], ["format=nv12", "hwupload"]
        v = ["-c:v", enc, "-b:v", b, "-maxrate", mx, "-profile:v", "high"]
    else:
        v = ["-c:v", "libx264", "-preset", "medium" if CORES >= 8 else "fast", "-profile:v", "high", "-b:v", b]
    return pre, tail, v


def detect_encoders():
    """Ordered list of H.264 encoders that really work here (each is test-encoded once)."""
    global _ENCODERS
    if _ENCODERS is not None:
        return _ENCODERS
    try:
        listing = sh(["ffmpeg", "-hide_banner", "-encoders"]).stdout
    except FileNotFoundError:
        _ENCODERS = []
        return _ENCODERS
    found = []
    for enc in HW_ORDER:
        sp = spec(enc, 1_000_000) if enc in listing else None
        if not sp:
            continue
        pre, tail, v = sp
        r = sh(["ffmpeg", "-v", "error", "-nostdin", *pre, "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=0.5",
                "-vf", ",".join(tail), *v, "-f", "null", "-"])
        if r.returncode == 0:
            found.append(enc)
    if "libx264" in listing:
        found.append("libx264")
    _ENCODERS = found
    return found


def has_encoder(name):
    return name in sh(["ffmpeg", "-hide_banner", "-encoders"]).stdout


def probe(path):
    r = sh(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)])
    if r.returncode != 0:
        raise RuntimeError("ffprobe failed: " + r.stderr.strip()[-300:])
    info = json.loads(r.stdout)
    streams = info.get("streams", [])
    v = next((s for s in streams if s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic")), None)
    a = next((s for s in streams if s.get("codec_type") == "audio"), None)
    dur = None
    try:
        dur = float(info.get("format", {}).get("duration"))
    except (TypeError, ValueError):
        pass
    if not dur or dur <= 0:  # e.g. MediaRecorder .webm without duration → decode-count it
        r = sh(["ffmpeg", "-hide_banner", "-nostdin", "-i", str(path), "-c", "copy", "-f", "null", "-"])
        m = re.findall(r"time=(\d+):(\d+):(\d+\.\d+)", r.stderr)
        if m:
            h, mi, s = m[-1]
            dur = int(h) * 3600 + int(mi) * 60 + float(s)
    if not dur or dur <= 0:
        raise RuntimeError("could not determine duration")
    return v, a, dur


def fraction(s, default=30.0):
    try:
        n, d = s.split("/")
        return float(n) / float(d) if float(d) else default
    except Exception:
        return default


def run_ffmpeg(job, args, dur, lo, hi):
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-v", "error", "-progress", "pipe:1", "-nostats"] + args
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    err = []
    t = threading.Thread(target=lambda: err.append(p.stderr.read()), daemon=True)
    t.start()
    for line in p.stdout:
        if line.startswith("out_time_us="):
            try:
                frac = min(1.0, int(line.split("=")[1]) / 1e6 / dur)
                job["progress"] = lo + (hi - lo) * frac
            except ValueError:
                pass
    p.wait()
    t.join(timeout=2)
    return p.returncode, "".join(err)


# ───────────────────────── video ─────────────────────────
def compress_video(job, src, target):
    v, a, dur = probe(src)
    if not v:
        raise RuntimeError("no video stream")
    work = Path(job["dir"])
    sw, sh_ = int(v["width"]), int(v["height"])
    rot = 0
    for sd in v.get("side_data_list", []) or []:
        if "rotation" in sd:
            rot = int(float(sd["rotation"]))
    if abs(rot) % 180 == 90 or str(v.get("tags", {}).get("rotate", "0")) in ("90", "270"):
        sw, sh_ = sh_, sw
    fps = fraction(v.get("avg_frame_rate") or v.get("r_frame_rate") or "30/1")
    out_fps = min(fps, 30.0) if fps > 1 else 30.0
    out_fps = round(out_fps, 3)

    total_bps = target * 8 * 0.965 / dur  # leave room for container overhead
    abr = 0
    if a:
        abr = 96000 if total_bps > 2.5e6 else 64000 if total_bps > 1.0e6 else 48000 if total_bps > 400e3 else 32000
        try:
            src_abr = int(a.get("bit_rate") or 0)
            if src_abr and src_abr < abr:
                abr = max(32000, src_abr)
        except ValueError:
            pass
    vbr0 = max(40000, total_bps - abr)

    # pick the biggest resolution that still gets a sane bits-per-pixel budget
    ladder = sorted({min(sh_, 1080)} | {h for h in (1080, 720, 540, 480, 360, 240, 180) if h < sh_}, reverse=True)
    height = ladder[-1]
    for h in ladder:
        w = sw * h / sh_
        if vbr0 / (w * h * out_fps) >= 0.045:
            height = h
            break
    width = int(round(sw * height / sh_ / 2) * 2)

    vf = []
    if height != sh_:
        vf.append(f"scale=-2:{height}:flags=lanczos")
    vf.append(f"fps={out_fps}")
    audio_args = ["-an"] if not a else ["-map", "0:a:0", "-c:a", "aac", "-b:a", str(abr), "-ac", "1" if abr <= 48000 else "2"]

    out = work / "out.mp4"
    chain = list(detect_encoders())
    if not chain:
        raise RuntimeError("no usable H.264 encoder (is ffmpeg installed?)")
    factor = 1.0 if chain[0] == "libx264" else 0.9  # hardware VBR tends to overshoot
    for attempt in range(1, 5):
        vbr = int(vbr0 * factor)
        lo, hi = (attempt - 1) / 4, attempt / 4
        rc, err = 1, "no encoder"
        while chain:
            enc = chain[0]
            job["message"] = f"{enc} {width}x{height} {vbr // 1000}kb/s try {attempt}"
            pre, tail, v = spec(enc, vbr)
            base = pre + ["-i", str(src), "-map", "0:v:0", "-vf", ",".join(vf + tail), "-sn", "-dn", "-map_metadata", "-1"]
            end = audio_args + ["-movflags", "+faststart", str(out)]
            if enc == "libx264":  # 2-pass for accurate size
                log = str(work / "x264")
                mid = lo + (hi - lo) * 0.4
                rc, err = run_ffmpeg(job, base + v + ["-pass", "1", "-passlogfile", log, "-an", "-f", "null", os.devnull], dur, lo, mid)
                if rc == 0:
                    rc, err = run_ffmpeg(job, base + v + ["-pass", "2", "-passlogfile", log] + end, dur, mid, hi)
            else:
                rc, err = run_ffmpeg(job, base + v + end, dur, lo, hi)
            if rc == 0:
                break
            chain.pop(0)  # this encoder failed on this input → try the next one
        if rc != 0:
            raise RuntimeError("ffmpeg failed: " + err.strip()[-400:])
        size = out.stat().st_size
        if size <= target:
            return out, Path(job["name"]).stem + ".mp4", "video/mp4"
        factor *= (target / size) * 0.94
    raise RuntimeError(f"could not reach target size (got {out.stat().st_size} bytes)")


# ───────────────────────── audio ─────────────────────────
def compress_audio(job, src, target):
    v, a, dur = probe(src)
    budget = target * 8 * 0.97 / dur
    steps = [192000, 160000, 128000, 96000, 64000, 48000, 32000, 24000, 16000]
    br = next((s for s in steps if s <= budget), None)
    if br is None:
        raise RuntimeError("audio too long for target size")
    mp3 = has_encoder("libmp3lame")
    ch = "2" if br >= 96000 else "1"
    ar = "44100" if br >= 48000 else "22050" if br >= 24000 else "16000"
    ext = "mp3" if mp3 else "m4a"
    out = Path(job["dir"]) / f"out.{ext}"
    codec = ["-c:a", "libmp3lame"] if mp3 else ["-c:a", "aac"]
    job["message"] = f"{br // 1000} kb/s"
    rc, err = run_ffmpeg(job, ["-i", str(src), "-vn", "-map", "0:a:0", "-map_metadata", "-1"] + codec +
                         ["-b:a", str(br), "-ac", ch, "-ar", ar, str(out)], dur, 0, 1)
    if rc != 0:
        raise RuntimeError("ffmpeg failed: " + err.strip()[-400:])
    if out.stat().st_size > target:
        raise RuntimeError("audio still too large")
    return out, Path(job["name"]).stem + "." + ext, "audio/mpeg" if mp3 else "audio/mp4"


# ───────────────────────── job plumbing ─────────────────────────
def out_name_for(job):
    return job.get("out_name", "?")


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


def run_job(job):
    src0 = Path(job["dir"]) / "in.bin"
    log(f"job start: {job['name']} ({src0.stat().st_size / 1e6:.0f} MB, {job['kind']})")
    t0 = time.time()
    try:
        src = Path(job["dir"]) / "in.bin"
        fn = compress_video if job["kind"] == "video" else compress_audio
        out, name, mime = fn(job, src, job["target"])
        job.update(out=str(out), out_name=name, out_type=mime, out_size=out.stat().st_size, progress=1.0, state="done")
        src.unlink(missing_ok=True)
        log(f"job done: {out_name_for(job)} {job['out_size'] / 1e6:.1f} MB in {time.time() - t0:.0f}s ({job.get('message', '')})")
    except Exception as e:  # noqa: BLE001
        job.update(state="error", message=str(e))
        log("job FAILED:", job["name"], e)


def reaper():
    while True:
        time.sleep(300)
        now = time.time()
        with LOCK:
            old = [k for k, j in JOBS.items() if now - j["touched"] > 3600]
            for k in old:
                shutil.rmtree(JOBS[k]["dir"], ignore_errors=True)
                del JOBS[k]


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def _send(self, code, body=b"", ctype="application/json", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def _auth(self):
        # Host check blocks DNS rebinding; the custom header forces a CORS preflight for
        # web pages (which we never answer), so only extensions/local tools get through.
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        if (host not in (f"127.0.0.1:{PORT}", f"localhost:{PORT}") or self.headers.get("X-CCC") != "1"
                or (origin and not origin.startswith(("chrome-extension://", "moz-extension://")))):
            self._send(403, {"error": "forbidden"})
            return None
        u = urlparse(self.path)
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        jid = q.get("id")
        if jid is not None and not ID_RE.match(jid):
            self._send(400, {"error": "bad id"})
            return None
        return u.path, q

    def _job(self, jid):
        j = JOBS.get(jid)
        if not j:
            self._send(404, {"error": "unknown job"})
            return None
        j["touched"] = time.time()
        return j

    def do_OPTIONS(self):
        self._send(403, {"error": "forbidden"})

    def do_GET(self):
        r = self._auth()
        if not r:
            return
        path, q = r
        if path == "/ping":
            return self._send(200, {"ok": True, "version": VERSION, "encoders": detect_encoders(), "cores": CORES,
                                    "ffmpeg": shutil.which("ffmpeg") is not None})
        j = self._job(q.get("id", ""))
        if not j:
            return
        if path == "/status":
            return self._send(200, {k: j.get(k) for k in ("state", "progress", "message", "out_name", "out_type", "out_size")})
        if path == "/get" and j["state"] == "done":
            off, ln = int(q.get("offset", 0)), int(q.get("len", 0))
            with open(j["out"], "rb") as f:
                f.seek(off)
                return self._send(200, f.read(ln), "application/octet-stream")
        self._send(404, {"error": "not found"})

    def do_POST(self):
        r = self._auth()
        if not r:
            return
        path, q = r
        n = int(self.headers.get("Content-Length", 0))
        if path == "/put":
            jid = q["id"]
            with LOCK:
                j = JOBS.get(jid)
                if not j:
                    d = JOBS_DIR / jid
                    shutil.rmtree(d, ignore_errors=True)
                    d.mkdir(parents=True)
                    j = JOBS[jid] = {"dir": str(d), "state": "uploading", "progress": 0.0, "message": "", "touched": time.time()}
            j["touched"] = time.time()
            with open(Path(j["dir"]) / "in.bin", "ab") as f:
                left = n
                while left:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        break
                    f.write(chunk)
                    left -= len(chunk)
            return self._send(200, {"ok": True})
        body = json.loads(self.rfile.read(n) or b"{}")
        if path == "/run":
            j = self._job(body.get("id", ""))
            if not j:
                return
            if body.get("kind") not in ("video", "audio"):
                return self._send(400, {"error": "bad kind"})
            j.update(kind=body["kind"], name=os.path.basename(str(body.get("name", "file"))) or "file",
                     target=int(body["target"]), state="running", progress=0.0)
            threading.Thread(target=run_job, args=(j,), daemon=True).start()
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})

    def do_DELETE(self):
        r = self._auth()
        if not r:
            return
        with LOCK:
            j = JOBS.pop(r[1].get("id", ""), None)
        if j:
            shutil.rmtree(j["dir"], ignore_errors=True)
        self._send(200, {"ok": True})


if __name__ == "__main__":
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    for d in JOBS_DIR.iterdir():
        shutil.rmtree(d, ignore_errors=True)
    threading.Thread(target=reaper, daemon=True).start()
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    srv.daemon_threads = True
    print(f"claude-compress {VERSION} on 127.0.0.1:{PORT}, encoders={detect_encoders()}", flush=True)
    srv.serve_forever()
