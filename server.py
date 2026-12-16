from __future__ import annotations

import argparse
import base64
import functools
import json
import math
import os
import re
import shutil
import signal
import subprocess
import tempfile
import threading
import time
import unicodedata
import uuid
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from pronunciation import spoken_syllables
from scene_dialogue import VisionNarrator

ROOT = Path(__file__).resolve().parent
LIBRARY = Path(os.environ.get("OPENUTAU_ASSEMBLIES", "/Applications/OpenUtau.app/Contents/MacOS"))
SINGERS = Path.home() / "Library/OpenUtau/Singers"
BUNDLE = os.environ.get("TETO_SPEECH_APP")
CONVERTER = Path(BUNDLE) / "Contents/MacOS/TetoSpeech" if BUNDLE else ROOT / "guide/.build/TetoGuide"
DOTNET = shutil.which("dotnet") or "/usr/local/share/dotnet/dotnet"
STYLES = {
    # Delivery, rate multiplier, and ending as accepted by the dialogue converter.
    "neutral": ("기본", 1, "문장대로"),
    "calm": ("차분하게", 1, "문장대로"),
    "question": ("기본", 1, "올리기 ↑"),
    "urgent": ("단호하게", 1.08, "문장대로"),
    "hesitant": ("차분하게", .84, "문장대로"),
    "firm": ("단호하게", .95, "내리기 ↓"),
    "excited": ("밝게", 1.06, "문장대로"),
}
PORTRAIT = "official_illust_teto_new.png"
BUILD_LOCK = threading.Lock()
RENDER_LOCK = threading.Lock()
VISION_DIR = Path(os.environ.get("TETO_VISION_DIR", ROOT.parent / ".vision"))


class RenderError(Exception):
    pass


def artwork() -> Path | None:
    return next(SINGERS.glob(f"*/{PORTRAIT}"), None)


def check_ready() -> str:
    if not CONVERTER.is_file():
        return "대사 변환기를 찾을 수 없어요. 저장소에서 bash setup.sh를 실행해 주세요."
    if not (LIBRARY / "OpenUtau.Core.dll").is_file():
        return "OpenUtau를 설치해 주세요."
    if not Path(DOTNET).is_file():
        return ".NET 10을 설치해 주세요."
    if not any(path.is_dir() for path in SINGERS.glob("*OU用日本語統合*")):
        return "테토 일본어 통합 음원을 설치해 주세요."
    return ""


def run(args, timeout, message, env=None):
    try:
        result = subprocess.run([str(arg) for arg in args], capture_output=True, text=True, timeout=timeout, env=env)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise RenderError(message) from error
    if result.returncode:
        print(result.stderr[-4800:] or result.stdout[-4800:], flush=True)
        raise RenderError(message)


def build_renderer(build_path):
    renderer = build_path / "out/Render.dll"
    project = ROOT / "renderer/Render.csproj"
    sources = (project, project.with_name("Program.cs"), LIBRARY / "OpenUtau.Core.dll")
    with BUILD_LOCK:
        if not renderer.is_file() or any(path.stat().st_mtime > renderer.stat().st_mtime for path in sources):
            build_path.mkdir(parents=True, exist_ok=True)
            run(
                [DOTNET, "build", project, "-c", "Release", "-o", build_path / "out",
                 f"-p:BaseIntermediateOutputPath={build_path / 'obj'}/",
                 f"-p:OpenUtau={LIBRARY}", "--nologo"], 75, "OpenUtau 렌더러 빌드에 실패했어요.",
                env={**os.environ, "DOTNET_CLI_HOME": str(build_path), "DOTNET_CLI_TELEMETRY_OPTOUT": "1",
                     "DOTNET_GENERATE_ASPNET_CERTIFICATE": "false", "DOTNET_NOLOGO": "1"}
            )
    return renderer


@functools.lru_cache(maxsize=40)
def guide_project(text, style, rate):
    delivery, speed_multiplier, ending = STYLES[style]
    speed = round(min(1.5, max(.65, rate * speed_multiplier)), 3)
    draft = {"id": str(uuid.uuid4()), "tracks": [{
        "id": str(uuid.uuid4()), "name": "테토", "dialogue": text, "duration": "자동",
        "customSeconds": "4", "speechRate": speed, "delivery": delivery,
        "intonation": {"range": 100, "ending": ending}
    }]}
    with tempfile.TemporaryDirectory(prefix="teto-guide-") as directory:
        path = Path(directory)
        (path / "draft.json").write_text(json.dumps(draft, ensure_ascii=False), encoding="utf-8")
        run([CONVERTER, "--export", path / "draft.json", path / "speech.ustx"], 30,
            "대사를 분석하지 못했어요. macOS 한국어 음성 Yuna를 확인해 주세요.")
        return (path / "speech.ustx").read_bytes()


def render(build_path, text, style, pitch, rate, song, details=False):
    issue = check_ready()
    if issue:
        raise RenderError(issue)
    if not RENDER_LOCK.acquire(timeout=25):
        raise RenderError("음성 생성이 진행 중이에요. 잠시 후 다시 눌러 주세요.")
    try:
        renderer = build_renderer(build_path)
        guide = guide_project("라", "neutral", 1) if song is not None else guide_project(text, style, rate)
        with tempfile.TemporaryDirectory(prefix="teto-render-") as directory:
            path = Path(directory)
            (path / "speech.ustx").write_bytes(guide)
            (path / "options.json").write_text(json.dumps({
                "pitch": pitch, "syllables": spoken_syllables(text), "song": song,
                "lyrics": re.findall("[가-힣]", text) if song is not None else None
            }), encoding="utf-8")
            args = [DOTNET, renderer, LIBRARY, SINGERS, build_path / "resampler-cache", path / "speech.ustx",
                    path / "speech.wav", path / "options.json"]
            metadata = path / "timing.json"
            if details:
                args.append(metadata)
            began = time.perf_counter()
            run(args, 45, "테토 음성 합성에 실패했어요.")
            render_ms = round((time.perf_counter() - began) * 1000)
            wave = (path / "speech.wav").read_bytes()
            if details:
                timing = json.loads(metadata.read_text(encoding="utf-8"))
                return {"audio": base64.b64encode(wave).decode("ascii"), "renderMs": render_ms, **timing}
            return wave
    finally:
        RENDER_LOCK.release()


def prepare_song(build_path):
    if check_ready():
        return
    try:
        build_renderer(build_path)
        guide_project("라", "neutral", 1)
    except (RenderError, OSError) as error:
        print(f"song warmup: {error}", flush=True)


def validate(payload):
    if not isinstance(payload, dict):
        raise ValueError("요청을 읽을 수 없어요.")
    text, style, pitch = (payload.get(name) for name in ("text", "style", "pitch"))
    if not isinstance(text, str) or not 1 <= len(text) <= 140:
        raise ValueError("한글 대사를 140자 이내로 적어 주세요.")
    text = unicodedata.normalize("NFC", text).strip()
    # A typed wrap in the display is equivalent to a space unless punctuation adds a pause.
    text = " ".join(text.split())
    if not re.search("[가-힣]", text) or any(
        not ("가" <= ch <= "힣" or ch == " " or unicodedata.category(ch).startswith("P")) for ch in text
    ) or sum("가" <= ch <= "힣" for ch in text) > 100:
        raise ValueError("한글 100음절 이내로 적고 숫자는 한글 발음으로 써 주세요.")
    if not isinstance(style, str) or style not in STYLES or not isinstance(pitch, list) or len(pitch) not in (0, 48):
        raise ValueError("억양선을 읽지 못했어요.")
    if not all(type(value) in (int, float) and math.isfinite(value) and -9 <= value <= 9 for value in pitch):
        raise ValueError("억양선의 높낮이를 확인해 주세요.")
    rate = payload.get("rate", 1)
    if type(rate) not in (int, float) or not math.isfinite(rate) or not .65 <= rate <= 1.5:
        raise ValueError("읽는 속도를 확인해 주세요.")
    song = payload.get("song")
    if song is not None:
        if not isinstance(song, dict):
            raise ValueError("노래 설정을 읽지 못했어요.")
        bpm, notes = song.get("bpm"), song.get("notes")
        if (type(bpm) is not int or not 88 <= bpm <= 190 or not isinstance(notes, list)
                or not 3 <= len(notes) <= 8 or not all(type(note) is int and 53 <= note <= 77 for note in notes)):
            raise ValueError("노래의 템포와 음높이를 확인해 주세요.")
        rhythm = song.get("rhythm")
        if rhythm is not None and (not isinstance(rhythm, list) or not 2 <= len(rhythm) <= 8
                                   or not all(type(beats) is int and 1 <= beats <= 4 for beats in rhythm)):
            raise ValueError("음절 길이를 확인해 주세요.")
        final_beats = song.get("finalBeats", 3)
        if type(final_beats) is not int or not 1 <= final_beats <= 4:
            raise ValueError("마지막 음절 길이를 확인해 주세요.")
        song = {"bpm": bpm, "notes": notes, "rhythm": rhythm, "finalBeats": final_beats}
    return text, style, pitch, round(rate, 2), song


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "public"), **kwargs)

    def body(self, code, content, mime):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        try:
            self.wfile.write(content)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def json(self, code, content):
        self.body(code, json.dumps(content, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/api/status":
            issue = check_ready()
            self.json(200, {"ready": not issue, "error": issue, "portrait": artwork() is not None})
        elif path == "/api/portrait":
            picture = artwork()
            if picture is None:
                self.send_error(404)
            else:
                self.body(200, picture.read_bytes(), "image/png")
        else:
            super().do_GET()

    def do_POST(self):
        route = urlsplit(self.path)
        dialogue = route.path == "/api/dialogue" and not route.query
        if not dialogue and (route.path != "/api/render" or route.query not in ("", "details=1")):
            return self.send_error(404)
        host = self.headers.get("Host")
        port = self.server.server_port
        if host not in (f"127.0.0.1:{port}", f"localhost:{port}") or self.headers.get("Origin") not in (None, f"http://{host}"):
            return self.send_error(403)
        if self.headers.get_content_type() != "application/json":
            return self.send_error(415)
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 1 <= length <= (120000 if dialogue else 16000):
                raise ValueError("요청이 너무 길어요.")
            payload = json.loads(self.rfile.read(length))
            if dialogue:
                self.json(200, self.server.narrator.generate(payload))
            else:
                params = validate(payload)
                if route.query:
                    self.json(200, render(self.server.build_path, *params, details=True))
                else:
                    self.body(200, render(self.server.build_path, *params), "audio/wav")
        except (ValueError, UnicodeError) as error:
            self.json(400, {"error": str(error)})
        except RenderError as error:
            self.json(503, {"error": str(error)})


def main():
    parser = argparse.ArgumentParser(description="테토 대사 웹 편집기")
    parser.add_argument("--port", default=8787, type=int)
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    if not (ROOT / "public/vendor/p5.min.js").is_file():
        parser.exit(1, "p5.js를 찾을 수 없어요. 저장소에서 bash setup.sh를 실행해 주세요.\n")
    url = f"http://127.0.0.1:{args.port}"
    def terminate(_signal, _frame):
        raise SystemExit(0)

    signal.signal(signal.SIGTERM, terminate)
    with tempfile.TemporaryDirectory(prefix="teto-web-build-") as workspace:
        with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as http:
            http.build_path = Path(workspace)
            http.narrator = VisionNarrator(VISION_DIR, http.build_path / "vision.log")
            threading.Thread(target=http.narrator.warm, daemon=True).start()
            threading.Thread(target=prepare_song, args=(http.build_path,), daemon=True).start()
            print(url, flush=True)
            if args.open:
                webbrowser.open(url)
            try:
                http.serve_forever()
            finally:
                http.narrator.close()


if __name__ == "__main__":
    main()
