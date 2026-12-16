# A Machine’s View of the City

An audiovisual work for Creative Algorithms (2026). A browser watches street footage and turns short-lived object tracks into a Korean chorus. It sings guesses about what is moving, what stopped, and what briefly crossed another track.

## How the performance works

1. p5.js draws the footage and overlays. TensorFlow.js runs a pretrained COCO-SSD detector with the Lite MobileNet V2 backbone. Each detection contains a class, a confidence score, and a bounding box.
2. A geometric tracker matches detections between frames. Changes in speed, direction, and overlap become events. Track numbers refer to temporary observations within a clip.
3. A rule-based lyric generator turns track events into short observations and questions. An optional local Qwen3-VL model generates some lines from the structured context. Recent lines help suppress repetition.
4. The score maps direction to melodic contour, speed to note duration, and horizontal position to stereo placement. OpenUtau synthesizes the Korean syllables through the Japanese Kasane Teto UTAU voicebank. Web Audio layers up to three voices in a scene. Detection confidence and audio level affect the opacity of the boxes.
5. Every ten seconds, the next scene enters with a crossfade. The browser loads the next clip and prepares its first line in advance.

## Run on a Mac

- Install Python 3.10+, Xcode Command Line Tools, the [.NET 10 SDK](https://dotnet.microsoft.com/download/dotnet/10.0), and [OpenUtau](https://github.com/openutau/OpenUtau/releases). The server expects OpenUtau in Applications and accepts an alternate binary directory through `OPENUTAU_ASSEMBLIES`.
- Install [Kasane Teto's OpenUtau Japanese combined library](https://kasaneteto.jp/utau/) in OpenUtau. The local Swift guide uses the macOS Yuna voice. Install this voice in system settings and check `say -v Yuna '안녕'`.
- Run `bash setup.sh` to fetch p5.js and build the Swift guide. Prepare the street clips below.
- Run `python3 server.py` and open [the performance page](http://127.0.0.1:8787/stage.html). Click **샘플 영상** to start. The object detection model loads into the browser on first use.
- You can turn off **자동 재생** and trigger an individual track by clicking its box. Hovering a box brings that track forward in the mix.

For optional local language generation, use a [llama.cpp](https://github.com/ggml-org/llama.cpp) build with `llama-server` at `.vision/bin/llama-server`, plus [Qwen3-VL-2B-Instruct GGUF](https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF) files `Qwen3VL-2B-Instruct-Q4_K_M.gguf` and `mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf` at the top of that directory. Point `TETO_VISION_DIR` to the absolute model directory. The rule-based path works without those downloads.

## Street clips

Download the clips from their official pages and put muted MP4 copies in the `public` folder under the names below. The recording uses slowed copies of these same sources. For instance, with FFmpeg, `ffmpeg -i input.mp4 -an -vf 'setpts=1.4*PTS' -c:v libx264 -pix_fmt yuv420p -movflags +faststart public/stage-tokyo-walk.mp4` slows a clip and drops the sound. The project loops clips and advances after ten seconds.

| Source | Local filename |
| --- | --- |
| [Pedestrian walk in Tokyo](https://mixkit.co/free-stock-video/pedestrian-walk-in-tokyo-4231/) | `stage-tokyo-walk.mp4` |
| [Quiet Tokyo street at night](https://mixkit.co/free-stock-video/quiet-tokyo-street-at-night-4451/) | `stage-tokyo-night.mp4` |
| [Traffic on a rainy night](https://mixkit.co/free-stock-video/traffic-on-a-rainy-night-4331/) | `stage-ny-rain.mp4` |
| [A calm street in Paris](https://mixkit.co/free-stock-video/a-calm-street-in-paris-4348/) | `stage-paris-street.mp4` |
| [Crosswalk at night](https://mixkit.co/free-stock-video/crosswalk-at-night-2013/) | `stage-night-crosswalk.mp4` |
| [Two cyclists walking down the street](https://mixkit.co/free-stock-video/two-cyclists-walking-down-the-street-41890/) | `stage-walking-cyclists.mp4` |

## Rights and credits

- Project code is available under [GNU GPL v3.0](LICENSE). [p5.js has its own LGPL v2.1 license](public/vendor/p5-LICENSE.txt). [OpenUtau](https://github.com/openutau/OpenUtau/blob/master/LICENSE.txt) is installed separately.
- The repository points to the [Mixkit Stock Video Free License](https://mixkit.co/license/modal/videoFree/) and the source clips above.
- Install the voicebank from [the official Kasane Teto download page](https://kasaneteto.jp/utau/). The demonstration uses rendered vocals governed by the [official voice library terms](https://kasaneteto.jp/guideline/voice.html). The repository includes the project source and excludes copies of the voicebank and character art.
