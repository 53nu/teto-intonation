import { Tracks, measureVoice, mergeDetections, objectName, trackLabel, trackMemory } from "./stage-analysis.js?v=25";
import { LayeredVoices, songForLine } from "./stage-voices.js?v=28";

const byId = id => document.getElementById(id);
const stage = byId("stage");
const automatic = byId("automatic"), speak = byId("speak");
const status = byId("status"), sample = byId("sample");
const volume = byId("volume"), volumeValue = byId("volume-value"), sampleChoice = byId("sample-choice");
const controls = stage.querySelector(".controls");
const input = document.createElement("canvas");
const inputCtx = input.getContext("2d", { willReadFrequently: true });
const crop = document.createElement("canvas");
const cropCtx = crop.getContext("2d");
const closeUps = [[0, 0], [.36, 0], [.36, .30], [0, .30]];
const red = "#d5214b", white = "#f8f9fc";
const boxTint = ["#ed81a2", "#68c8e2", "#efb864", "#bb97ed", "#71d0ad", "#c3d181"];
const sampleInterval = 10_000;
const videoFadeMs = 1200, voiceFadeSeconds = 1.1;
const fadeIn = Float32Array.from({ length: 33 }, (_, i) => Math.sin(i / 32 * Math.PI / 2));
const fadeOut = Float32Array.from(fadeIn).reverse();
let audioContext, output, selectedId, active, queued, transition;
let auto = true, detectorLoading, pointer, hoveredId, surface, sampleTimer, prepareTimer;

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = url;
    script.onload = resolve;
    script.onerror = () => { script.remove(); reject(new Error("객체 감지 모델을 불러올 수 없어요.")); };
    document.head.append(script);
  });
}

async function loadDetector() {
  if (!window.tf) await loadScript("https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js");
  if (!window.cocoSsd) await loadScript("https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js");
  await window.tf.ready();
  return window.cocoSsd.load({ base: "lite_mobilenet_v2" });
}

function warmDetector() {
  detectorLoading ??= loadDetector().catch(error => {
    detectorLoading = null;
    console.warn(error.message);
    return null;
  });
  return detectorLoading;
}

function clearSampleTimers() {
  clearTimeout(sampleTimer);
  clearTimeout(prepareTimer);
}

function makeScene(index) {
  const media = document.createElement("video");
  media.muted = true;
  media.playsInline = true;
  media.loop = true;
  media.preload = "auto";
  media.hidden = true;
  const gain = audioContext.createGain();
  gain.gain.value = 0;
  gain.connect(output);
  const scene = { index, media, gain, tracks: new Tracks(), frame: -1, scanCount: 0, closeUp: 0 };
  scene.voices = new LayeredVoices(audioContext, gain, prepareLayer, count => {
    if (active === scene) {
      if (count) status.textContent = "";
      if (count && transition) fadeVoices(transition);
    }
    updateVoiceLabel();
  }, error => { if (active === scene) status.textContent = error.message; });
  stage.append(media);
  media.src = sampleChoice.options[index].value;
  return scene;
}

function disposeScene(scene) {
  if (!scene) return;
  scene.loading?.abort();
  scene.voices.reset();
  scene.gain.disconnect();
  scene.media.pause();
  scene.media.removeAttribute("src");
  scene.media.load();
  scene.media.remove();
}

function updateVoiceLabel() {
  const count = (active?.voices.playing.size ?? 0) + (transition?.from.voices.playing.size ?? 0);
  surface?.setAttribute("aria-label", count ? `객체 추적, 합창 ${count}성부 재생 중` : "객체 추적 영상");
}

function stopInput() {
  clearSampleTimers();
  const scenes = [active, queued, transition?.from];
  clearTimeout(transition?.audioTimer);
  clearTimeout(transition?.endTimer);
  active = queued = transition = null;
  scenes.forEach(disposeScene);
  pointer = hoveredId = null;
  selectedId = null;
  sample.textContent = "샘플 영상";
  status.textContent = "";
  speak.disabled = true;
}

function queueSample(index) {
  if (queued?.index === index) return queued;
  const previous = queued;
  queued = makeScene(index);
  disposeScene(previous);
  return queued;
}

function scheduleSample() {
  clearSampleTimers();
  const index = (active.index + 1) % sampleChoice.options.length;
  prepareTimer = setTimeout(() => {
    const scene = queueSample(index);
    if (auto) void prepareFirstVoice(scene);
  }, 5400);
  sampleTimer = setTimeout(() => requestSample(index), sampleInterval);
}

async function prepareFirstVoice(scene) {
  const { media } = scene;
  const loading = new AbortController();
  scene.loading = loading;
  const ready = media.readyState >= 2 ? true : new Promise(resolve => {
    const options = { once: true, signal: loading.signal };
    media.addEventListener("loadeddata", () => resolve(true), options);
    media.addEventListener("error", () => resolve(false), options);
    loading.signal.addEventListener("abort", () => resolve(false), { once: true });
  });
  try {
    const [loaded, detector] = await Promise.all([ready, warmDetector()]);
    if (!loaded || !detector || !auto || queued !== scene) return;
    const frame = document.createElement("canvas");
    const items = await detectFrame(detector, media, frame, frame.getContext("2d"));
    if (!auto || queued !== scene) return;
    scene.tracks.update(items, performance.now());
    const track = scene.tracks.items.find(track => track.score >= .58);
    if (track) void scene.voices.request(track, true);
  } catch (error) {
    console.warn(`샘플 준비 오류 · ${error.message}`);
  } finally {
    loading.abort();
    scene.loading = null;
  }
}

function fadeVoices(fade) {
  if (fade.fading) return;
  fade.fading = true;
  clearTimeout(fade.audioTimer);
  const now = audioContext.currentTime;
  fade.from.gain.gain.setValueCurveAtTime(fadeOut, now, voiceFadeSeconds);
  active.gain.gain.setValueCurveAtTime(fadeIn, now, voiceFadeSeconds);
  const remainingVideoMs = videoFadeMs - (performance.now() - fade.startedAt);
  fade.endTimer = setTimeout(() => {
    transition = null;
    disposeScene(fade.from);
    if (queued?.requested) void activateSample(queued);
  }, Math.max(remainingVideoMs, voiceFadeSeconds * 1000) + 40);
}

function requestSample(index) {
  clearSampleTimers();
  if (index === active?.index) {
    const previous = queued;
    queued = null;
    disposeScene(previous);
    scheduleSample();
    return;
  }
  const scene = queueSample(index);
  scene.requested = true;
  if (!transition) void activateSample(scene);
}

async function activateSample(scene) {
  if (scene.starting) return;
  scene.starting = true;
  try {
    await scene.media.play();
    if (scene !== queued) return;
    const previous = active;
    active = scene;
    queued = null;
    sampleChoice.selectedIndex = scene.index;
    const now = performance.now();
    for (const track of scene.tracks.items) {
      track.seen = now;
      track.history[0][0] = now;
    }
    selectedId = hoveredId = null;
    sample.textContent = "샘플 정지";
    status.textContent = "";
    speak.disabled = false;
    if (previous) {
      const fade = { from: previous, startedAt: performance.now() };
      transition = fade;
      previous.voices.cancelPreparation();
      if (!previous.voices.playing.size) fadeVoices(fade);
      else fade.audioTimer = setTimeout(() => fadeVoices(fade), videoFadeMs);
    } else scene.gain.gain.value = 1;
    scheduleSample();
    void warmDetector().then(detector => { if (detector) void detect(scene, detector); });
    continueReading(scene);
  } catch (error) {
    if (scene !== queued) return;
    queued = null;
    disposeScene(scene);
    if (active) {
      sampleChoice.selectedIndex = active.index;
      scheduleSample();
    } else stopInput();
    status.textContent = error.message;
  }
}

function startInput() {
  audioContext ??= new AudioContext();
  if (!output) {
    output = audioContext.createGain();
    output.gain.value = volumeLevel();
    output.connect(audioContext.destination);
  }
  void audioContext.resume().catch(error => { status.textContent = error.message; });
  sample.textContent = "샘플 정지";
  status.textContent = "샘플 영상 로딩 중";
  requestSample(sampleChoice.selectedIndex);
}

void warmDetector();
function detectionBoxes(objects, width, height, x = 0, y = 0, scaleX = 1, scaleY = 1) {
  return objects.map(({ bbox: [bx, by, bw, bh], class: kind, score }) => ({
    kind, score, box: [x + bx / width * scaleX, y + by / height * scaleY, bw / width * scaleX, bh / height * scaleY]
  }));
}

async function detectFrame(detector, media, frame, ctx) {
  const width = Math.min(640, media.videoWidth);
  const height = Math.max(1, Math.round(width * media.videoHeight / media.videoWidth));
  if (frame.width !== width || frame.height !== height) { frame.width = width; frame.height = height; }
  ctx.drawImage(media, 0, 0, width, height);
  return detectionBoxes(await detector.detect(frame, 26, .32), width, height);
}

async function findObjects(scene, detector) {
  const began = performance.now();
  const full = await detectFrame(detector, scene.media, input, inputCtx);
  if (scene !== active || ++scene.scanCount % 4 || performance.now() - began > 100) return full;
  const { width, height } = input;
  const [x, y] = closeUps[scene.closeUp++ % closeUps.length];
  const sx = .64, sy = .70;
  if (crop.width !== width || crop.height !== height) { crop.width = width; crop.height = height; }
  cropCtx.drawImage(input, x * width, y * height, sx * width, sy * height, 0, 0, width, height);
  const details = detectionBoxes(await detector.detect(crop, 18, .37), width, height, x, y, sx, sy)
    .filter(({ box: [bx, by, bw, bh] }) => bw * bh < .23 &&
      !(x > 0 && bx - x < .006 || y > 0 && by - y < .006 ||
        x + sx < .99 && x + sx - bx - bw < .006 || y + sy < .99 && y + sy - by - bh < .006));
  return mergeDetections(full, details);
}

function visibleTracks(scene) {
  const now = performance.now();
  return scene.tracks.items.filter(track => !track.gap && now - track.seen <= 850 &&
    (track.score >= .58 || track.hits >= (track.score >= .49 ? 2 : 3)));
}

async function detect(scene, detector) {
  if (scene !== active) return;
  const { media } = scene;
  try {
    if (media.readyState >= 2 && media.videoWidth && scene.frame !== media.currentTime) {
      scene.frame = media.currentTime;
      const items = await findObjects(scene, detector);
      if (scene !== active) return;
      scene.tracks.update(items, performance.now());
    }
    setTimeout(() => void detect(scene, detector), 125);
  } catch (error) {
    if (scene !== active) return;
    console.warn(`객체 감지 오류 · ${error.message}`);
    setTimeout(() => void detect(scene, detector), 1800);
  }
}

function continueReading(scene) {
  if (scene !== active) return;
  scene.voices.update(visibleTracks(scene), auto, selectedId, hoveredId);
  setTimeout(() => continueReading(scene), 45);
}

function currentTrack() {
  if (!active) return;
  const visible = visibleTracks(active);
  return visible.find(track => track.id === (hoveredId ?? selectedId)) ||
    visible.sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3])[0];
}

function describeTrack(track) {
  const center = track.target[0] + track.target[2] / 2;
  const place = center < .35 ? "왼쪽" : center > .65 ? "오른쪽" : "가운데";
  return { id: track.id, name: objectName(track.kind), place,
    neighbor: track.overlap?.kind ? objectName(track.overlap.kind) : undefined };
}

async function post(path, payload, signal) {
  const response = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "대사를 처리할 수 없어요.");
  return result;
}

async function prepareLayer(track, score, previous, signal, quick, { event, turn, perception, observation }, reserve) {
  const subject = { ...describeTrack(track), motion: score.motion, speed: score.speed };
  if (observation) {
    subject.place = observation.place;
    if (event === "멈춤") subject.motion = undefined;
    if (observation.to) subject.motion = observation.to;
    if (event === "겹침" || event === "분리") {
      subject.neighbor = observation.neighborKind ? objectName(observation.neighborKind) : undefined;
    }
  }
  const payload = {
    visible: [subject], focus: track.id, sing: true, gaze: true, brief: true, quick,
    event, turn, perception, from: observation?.from, to: observation?.to
  };
  let line;
  for (let attempt = 0; attempt < 3; attempt++) {
    line = await post("/api/dialogue", { ...payload, recent: previous, turn: turn + attempt, quick: quick || attempt > 0 }, signal);
    if (line.focus !== track.id) throw new Error("추적 대상의 가사를 확인할 수 없어요.");
    if (reserve(line.text)) break;
  }
  const response = await fetch("/api/render", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ text: line.text, style: "neutral", pitch: [], song: songForLine(score, line.text) })
  });
  if (!response.ok) {
    const result = await response.json();
    throw new Error(result.error || "테토 음성을 합성할 수 없어요.");
  }
  const buffer = await audioContext.decodeAudioData(await response.arrayBuffer());
  const clip = { buffer, ...measureVoice(buffer) };
  return { ...clip, id: track.id, text: line.text };
}

function perform(track) {
  if (!active || !track) return;
  void audioContext.resume();
  void active.voices.request(track, true);
}

function volumeLevel() {
  return (Number(volume.value) / 100) ** 1.5;
}

volume.addEventListener("input", () => {
  volumeValue.value = `${volume.value}%`;
  if (output) output.gain.setTargetAtTime(volumeLevel(), audioContext.currentTime, .06);
});
sample.addEventListener("click", () => active || queued ? stopInput() : startInput());
sampleChoice.addEventListener("change", () => {
  if (active || queued) requestSample(sampleChoice.selectedIndex);
});
automatic.addEventListener("click", () => {
  auto = !auto;
  automatic.setAttribute("aria-pressed", String(auto));
  if (!auto) {
    active?.voices.reset();
    queued?.voices.reset();
    transition?.from.voices.reset();
  }
});
speak.addEventListener("click", () => perform(currentTrack()));
byId("fullscreen").addEventListener("click", async () => {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await stage.requestFullscreen();
  } catch {
    status.textContent = "이 브라우저에서는 전체 화면을 열지 못했어요.";
  }
});
window.addEventListener("keydown", event => {
  if (event.code !== "Space" || event.repeat || event.target.closest("button, select, input, summary")) return;
  event.preventDefault();
  perform(currentTrack());
});
window.addEventListener("pagehide", stopInput);

function field(ctx, label, x, y, color = white) {
  ctx.fillStyle = color;
  ctx.fillText(label, x, y);
}

function segment(ctx, x1, y1, x2, y2) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

function videoRect(media, w, h) {
  const scale = Math.max(w / media.videoWidth, h / media.videoHeight);
  const width = media.videoWidth * scale, height = media.videoHeight * scale;
  return [(w - width) / 2, (h - height) / 2, width, height];
}

function layout(w, h) {
  const margin = w < 700 ? 12 : 20;
  const top = controls.offsetTop + controls.offsetHeight + 12;
  return { x: margin, y: top, width: Math.max(1, w - margin * 2), height: Math.max(1, h - top - 2 * margin) };
}

function boxOnScreen(track, image) {
  const [x, y, width, height] = track.box;
  return [image[0] + x * image[2], image[1] + y * image[3], width * image[2], height * image[3]];
}

function drawVision(ctx, w, h, now) {
  const media = active?.media;
  const outgoing = transition?.from;
  const visible = media?.readyState >= 2 && media.videoWidth;
  const previousVisible = outgoing?.media.readyState >= 2 && outgoing.media.videoWidth;
  const progress = outgoing ? Math.min(1, (now - transition.startedAt) / videoFadeMs) : 1;
  const blend = progress * progress * (3 - 2 * progress);
  ctx.fillStyle = "#d2d7e0";
  ctx.fillRect(0, 0, w, h);
  if (!visible && !previousVisible) {
    ctx.strokeStyle = red;
    segment(ctx, w / 2 - 12, h / 2, w / 2 + 12, h / 2);
    segment(ctx, w / 2, h / 2 - 12, w / 2, h / 2 + 12);
    return;
  }
  if (previousVisible && (blend < 1 || !visible)) drawVideo(ctx, outgoing.media, w, h, 1);
  if (visible) drawVideo(ctx, media, w, h, previousVisible ? blend : 1);
  ctx.fillStyle = "#0e142730";
  for (let y = 1; y < h; y += 4) ctx.fillRect(0, y, w, 1);
  if (previousVisible && (blend < 1 || !visible)) {
    drawSceneOverlay(ctx, w, h, outgoing, transition.startedAt, visible ? 1 - blend : 1);
  }
  if (visible) drawSceneOverlay(ctx, w, h, active, now, previousVisible ? blend : 1);
}

function drawVideo(ctx, media, w, h, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.filter = "grayscale(.92) contrast(1.05) brightness(.88)";
  ctx.drawImage(media, ...videoRect(media, w, h));
  ctx.restore();
}

function drawSceneOverlay(ctx, w, h, scene, now, alpha) {
  const { tracks, voices, media } = scene;
  const image = videoRect(media, w, h);
  tracks.animate(now);
  const bounds = tracks.items.filter(track => now - track.seen <= 850 &&
    intersectsFrame(boxOnScreen(track, image), w, h));
  const target = scene === active && pointer && trackAt(pointer[0], pointer[1], image, bounds);
  const hovered = target?.id ?? null;
  if (scene === active) hoveredId = hovered;
  ctx.save();
  ctx.globalAlpha = alpha;
  drawTraces(ctx, image, now, tracks.traces);
  const hasVoice = track => Boolean(voices.playing.has(track.id));
  bounds.sort((a, b) => Number(hasVoice(a)) - Number(hasVoice(b)) || Number(a.id === hovered) - Number(b.id === hovered));
  for (const track of bounds) {
    const voice = voices.playing.get(track.id);
    const isFeatured = Boolean(voice);
    const isHovered = track.id === hovered;
    const rectangle = boxOnScreen(track, image);
    ctx.save();
    ctx.globalAlpha *= isHovered ? 1 : Math.max(.32, 1 - (now - track.seen) / 1160) * (isFeatured ? 1 : .76);
    const tint = voice?.color || boxTint[(track.id - 1) % boxTint.length];
    const pulse = voice ? voiceOpacity(voice, audioContext.currentTime) : 0;
    const opacity = Math.round(255 * (.125 + track.score * .19 + pulse * .23 + Number(isHovered) * .045));
    ctx.fillStyle = tint + opacity.toString(16).padStart(2, "0");
    ctx.fillRect(...rectangle);
    ctx.restore();
  }
  const occupied = drawChorusOverlay(ctx, w, h, image, voices);
  bounds.sort((a, b) => a.id - b.id);
  for (const track of bounds) {
    const [x, y] = boxOnScreen(track, image);
    const selected = track.id === hovered;
    captionFont(ctx, w < 550 ? 9 : 10);
    const label = trackLabel(track);
    const labelWidth = ctx.measureText(label).width + 8;
    const { left, top } = labelSlot(x, y - 14, labelWidth, 14, w, h, occupied);
    ctx.fillStyle = selected ? "#861f41" : "#252936cb";
    ctx.fillRect(left, top, labelWidth, 14);
    field(ctx, label, left + 4, top + 10, selected ? white : "#edf0f5");
  }
  ctx.restore();
}

function labelSlot(x, y, width, height, w, h, occupied) {
  const anchorX = Math.max(2, Math.min(w - width - 2, x));
  const anchorY = Math.max(2, Math.min(h - height - 2, y));
  let best = { left: anchorX, top: anchorY, width, height };
  let bestCost = Infinity;
  for (const dy of [0, -1, 1, -2, 2, 3, 4, 5]) {
    for (const dx of [0, -.55, .55, -1.1, 1.1]) {
      const left = Math.max(2, Math.min(w - width - 2, anchorX + dx * width));
      const top = Math.max(2, Math.min(h - height - 2, anchorY + dy * (height + 2)));
      const overlap = occupied.reduce((total, other) => total +
        Math.max(0, Math.min(left + width + 1, other.left + other.width + 1) - Math.max(left, other.left)) *
        Math.max(0, Math.min(top + height + 1, other.top + other.height + 1) - Math.max(top, other.top)), 0);
      const cost = overlap * 100 + Math.abs(left - anchorX) + Math.abs(top - anchorY) * 1.15;
      if (cost < bestCost) {
        best = { left, top, width, height };
        bestCost = cost;
      }
      if (!cost) break;
    }
    if (!bestCost) break;
  }
  occupied.push(best);
  return best;
}

function intersectsFrame([x, y, width, height], w, h) {
  return x < w && x + width > 0 && y < h && y + height > 0;
}

function trackAt(x, y, image, bounds) {
  let best, smallest = Infinity;
  for (const track of bounds) {
    const [bx, by, width, height] = boxOnScreen(track, image);
    if (width * height < smallest && x >= bx && x <= bx + width && y >= by && y <= by + height) {
      best = track;
      smallest = width * height;
    }
  }
  return best;
}

function voiceOpacity(voice, time) {
  const { start, end, clip } = voice;
  if (time <= start || time >= end) return 0;
  const index = (time - start) / clip.buffer.duration * (clip.envelope.length - 1);
  const before = Math.floor(index);
  const fraction = index - before;
  return clip.envelope[before] * (1 - fraction) + clip.envelope[Math.ceil(index)] * fraction;
}

function drawTraces(ctx, image, now, traces) {
  ctx.save();
  const alpha = ctx.globalAlpha;
  ctx.fillStyle = "#b3c4d8";
  for (const trace of traces) {
    ctx.globalAlpha = alpha * .075 * (1 - (now - trace.lost) / trackMemory);
    ctx.fillRect(...boxOnScreen(trace, image));
  }
  ctx.restore();
}

function captionFont(ctx, size) {
  ctx.font = `300 ${size}px "Helvetica Neue", "Apple SD Gothic Neo", system-ui, sans-serif`;
}

function lyricLines(ctx, text, limit) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? line + " " + word : word;
    if (line && ctx.measureText(next).width > limit) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  return line ? [...lines, line] : lines;
}

function drawChorusOverlay(ctx, width, height, image, voices) {
  if (!voices.playing.size) return [];
  const time = audioContext.currentTime;
  const labels = [];
  const limit = Math.min(350, width - 30, Math.max(152, width * .35));
  const lyricSize = width < 550 ? 11 : 13;
  const lineHeight = lyricSize + 4;
  const sounding = [...voices.playing.values()].filter(voice => time >= voice.start)
    .map(voice => ({ ...voice, box: boxOnScreen(voice.track, image) }))
    .sort((a, b) => b.box[1] - a.box[1]);

  for (const { clip, box } of sounding) {
    const [x, y, boxWidth] = box;
    const anchorX = Math.max(10, Math.min(width - 10, x + boxWidth / 2));
    const anchorY = Math.max(8, Math.min(height - 8, y));
    captionFont(ctx, lyricSize);
    const lines = lyricLines(ctx, clip.text, limit - 20);
    const labelWidth = Math.min(limit, Math.max(92, ...lines.map(line => ctx.measureText(line).width + 20)));
    const labelHeight = 5 + lines.length * lineHeight;
    const { left, top } = labelSlot(anchorX - labelWidth / 2, anchorY - labelHeight - 18,
      labelWidth, labelHeight, width, height, labels);

    ctx.fillStyle = "#151923c9";
    ctx.fillRect(left, top, labelWidth, labelHeight);
    ctx.fillStyle = white;
    lines.forEach((line, index) => ctx.fillText(line, left + 9, top + lineHeight * (index + 1) - 2, labelWidth - 18));
  }
  return labels;
}

new window.p5(p => {
  p.setup = () => {
    p.pixelDensity(1);
    p.frameRate(30);
    surface = p.createCanvas(stage.clientWidth, stage.clientHeight).elt;
    surface.setAttribute("aria-label", "객체 추적 영상");
    const locate = event => {
      const bounds = surface.getBoundingClientRect();
      const frame = layout(p.width, p.height);
      const x = event.clientX - bounds.left - frame.x, y = event.clientY - bounds.top - frame.y;
      return x >= 0 && x < frame.width && y >= 0 && y < frame.height ? { x, y, frame } : null;
    };
    surface.addEventListener("pointermove", event => {
      const point = locate(event);
      pointer = point ? [point.x, point.y] : null;
    });
    surface.addEventListener("pointerleave", () => { pointer = hoveredId = null; });
    surface.addEventListener("pointerdown", event => {
      if (!active || active.media.readyState < 2) return;
      const point = locate(event);
      if (!point) return;
      const target = trackAt(point.x, point.y, videoRect(active.media, point.frame.width, point.frame.height),
        active.tracks.items.filter(track => performance.now() - track.seen <= 850));
      if (target) { selectedId = target.id; perform(target); }
    });
    new ResizeObserver(() => {
      p.resizeCanvas(stage.clientWidth, stage.clientHeight);
    }).observe(stage);
  };
  p.draw = () => {
    const frame = layout(p.width, p.height);
    const ctx = p.drawingContext, now = performance.now();
    status.style.setProperty("--status-top", `${frame.y + 10}px`);
    ctx.fillStyle = "#e1e4e9";
    ctx.fillRect(0, 0, p.width, p.height);
    ctx.save();
    ctx.translate(frame.x, frame.y);
    ctx.beginPath();
    ctx.rect(0, 0, frame.width, frame.height);
    ctx.clip();
    drawVision(ctx, frame.width, frame.height, now);
    ctx.restore();
  };
}, stage);
