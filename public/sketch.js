import { contour, classify, readExamples, strokeRate, samplePitch, STYLES, MAX_PITCH_SHIFT } from "./prosody.js";

const byId = id => document.getElementById(id);
const stage = byId("stage"), drawing = byId("drawing"), editor = byId("sentence");
const play = byId("play"), original = byId("original"), clear = byId("clear"), status = byId("status");
const playText = byId("play-text"), prediction = byId("prediction"), teach = byId("teach");
const avatar = byId("avatar"), mouth = byId("mouth"), character = byId("character");
const sampleButtons = document.querySelectorAll("button[data-sample]");
const sampleSentence = "지금 같이 갈 거야";
const hosted = document.querySelector('meta[name="teto-hosted"]') !== null;
const examples = readExamples();
let stroke = [], activePointer = null, audioContext, playback, importedRecording;
let strokeCurve = [], readingRate = 1, renderError = "", repaint = true;
let mouthOpen = 0, skin = "#f6c8aa", mouthEnabled = false;
const idle = [[.08,.47],[.16,.49],[.22,.47],[.29,.38],[.34,.37],[.40,.42],[.47,.50],[.52,.51],[.58,.42],[.63,.32],[.69,.29],[.75,.34],[.84,.43],[.94,.38]];

function drawStroke(context, points, width, height, active) {
  if (!points.length) return;
  context.save();
  context.beginPath();
  context.moveTo(points[0].x * width, points[0].y * height);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    context.quadraticCurveTo(a.x * width, a.y * height, (a.x + b.x) / 2 * width, (a.y + b.y) / 2 * height);
  }
  context.lineTo(points.at(-1).x * width, points.at(-1).y * height);
  context.lineCap = "round";
  if (active) {
    context.shadowColor = "#f72568";
    context.shadowBlur = 23;
    context.lineWidth = 7;
    context.strokeStyle = "#ef216e6f";
    context.stroke();
    context.shadowBlur = 6;
    context.lineWidth = 2.7;
    context.strokeStyle = "#e42658";
    context.stroke();
    context.shadowBlur = 0;
    context.lineWidth = .85;
    context.strokeStyle = "#fff0f6";
    context.stroke();
  } else {
    const guide = context.createLinearGradient(0, 0, width, 0);
    guide.addColorStop(0, "#d5214b00");
    guide.addColorStop(.27, "#de587b7c");
    guide.addColorStop(.63, "#de587b8c");
    guide.addColorStop(1, "#d5214b00");
    context.strokeStyle = guide;
    context.setLineDash([3, 6]);
    context.lineWidth = 1.4;
    context.stroke();
  }
  context.restore();
}

new window.p5(p => {
  p.setup = () => {
    p.pixelDensity(Math.min(2, devicePixelRatio));
    p.createCanvas(drawing.clientWidth, drawing.clientHeight).elt.setAttribute("aria-hidden", "true");
    p.frameRate(30);
    new ResizeObserver(() => {
      p.resizeCanvas(drawing.clientWidth, drawing.clientHeight);
      repaint = true;
    }).observe(stage);
  };
  p.draw = () => {
    if (repaint) {
      p.clear();
      drawStroke(p.drawingContext, stroke.length ? stroke : idle.map(([x,y]) => ({x,y})), p.width, p.height, stroke.length > 0);
      repaint = false;
    }
    drawMouth();
  };
}, drawing);

function updatePrediction() {
  strokeCurve = contour(stroke);
  readingRate = strokeCurve.length ? strokeRate(stroke) : 1;
  const resultStyle = strokeCurve.length ? classify(strokeCurve, examples) : "";
  prediction.textContent = STYLES[resultStyle] || "";
  prediction.hidden = teach.hidden = !resultStyle;
  original.hidden = !strokeCurve.length;
  clear.disabled = !stroke.length;
  if (teach.hidden) teach.open = false;
  showControl();
}

function addPoint(event) {
  const r = drawing.getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (event.clientX - r.left) / r.width));
  const y = Math.max(0, Math.min(1, (event.clientY - r.top) / r.height));
  const previous = stroke.at(-1);
  if (previous && Math.hypot((x-previous.x)*r.width, (y-previous.y)*r.height) < 2.5) return;
  stroke.push({x, y, time: event.timeStamp});
  repaint = true;
}
drawing.addEventListener("pointerdown", event => {
  if (activePointer !== null || event.button !== 0) return;
  activePointer = event.pointerId;
  drawing.setPointerCapture(event.pointerId);
  importedRecording = null;
  stroke = [];
  addPoint(event);
  updatePrediction();
});
drawing.addEventListener("pointermove", event => {
  if (event.pointerId !== activePointer) return;
  const batch = event.getCoalescedEvents?.();
  for (const point of batch?.length ? batch : [event]) addPoint(point);
});
function finishStroke(event) {
  if (event.pointerId !== activePointer) return;
  if (event.type === "pointerup") addPoint(event);
  activePointer = null;
  if (stroke.length < 2) { stroke = []; repaint = true; }
  updatePrediction();
}
for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
  drawing.addEventListener(type, finishStroke);
clear.addEventListener("click", () => {
  importedRecording = null;
  stroke = [];
  repaint = true;
  updatePrediction();
});
teach.addEventListener("click", event => {
  const style = event.target.closest("button[data-style]")?.dataset.style;
  if (!style || !strokeCurve.length) return;
  examples.push([style, strokeCurve]);
  if (examples.length > 120) examples.shift();
  try { localStorage.setItem("teto-prosody-examples", JSON.stringify(examples)); } catch {}
  teach.open = false;
  updatePrediction();
  status.textContent = "학습됨";
});

function drawMouth() {
  if (!mouthEnabled) return;
  let opening = 0;
  if (playback?.source) {
    const { analyser, levels } = playback;
    analyser.getFloatTimeDomainData(levels);
    const energy = Math.sqrt(levels.reduce((sum, v) => sum + v * v, 0) / levels.length);
    opening = energy < .012 ? 0 : Math.min(1, (energy - .012) * 7);
  }
  mouthOpen += (opening - mouthOpen) * (opening > mouthOpen ? .68 : .47);
  const ctx = mouth.getContext("2d");
  ctx.clearRect(0, 0, mouth.width, mouth.height);
  if (mouthOpen < .08) return;
  ctx.save();
  ctx.scale(mouth.width, mouth.height);
  ctx.translate(.447, .1608);
  const depth = .0014 + mouthOpen * .0048;
  ctx.fillStyle = skin;
  ctx.beginPath();
  ctx.ellipse(0, 0, .047, .008, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#562a39";
  ctx.beginPath();
  ctx.ellipse(0, 0, .024 + mouthOpen * .01, depth, .015, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "#ee8b92";
  ctx.beginPath();
  ctx.ellipse(.002, depth * .41, .014, depth * .36, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function showArt() {
  avatar.onload = () => {
    const ratio = avatar.naturalWidth / avatar.naturalHeight;
    character.style.aspectRatio = `${avatar.naturalWidth} / ${avatar.naturalHeight}`;
    mouth.width = 660;
    mouth.height = Math.round(660 / ratio);
    const ctx = mouth.getContext("2d");
    ctx.drawImage(avatar, 0, 0, mouth.width, mouth.height);
    const [r,g,b] = ctx.getImageData(Math.round(mouth.width*.412), Math.round(mouth.height*.160), 1, 1).data;
    if (r > 110) skin = `rgb(${r} ${g} ${b})`;
    ctx.clearRect(0, 0, mouth.width, mouth.height);
    mouthEnabled = true;
    character.hidden = false;
  };
  avatar.onerror = () => { character.hidden = true; mouthEnabled = false; };
  avatar.src = "/api/portrait";
}

if (hosted) {
  byId("voice-setup").hidden = false;
} else {
  restoreRecording();
  fetch("/api/status").then(response => response.json()).then(info => {
    if (info.portrait) showArt();
    if (!info.ready) {
      renderError = info.error;
      status.textContent = renderError;
    }
  }).catch(() => {
    renderError = "로컬 음성 서버를 열어 주세요.";
    status.textContent = renderError;
  });
}
showControl();

function openLocalRecording(recording, points) {
  const count = Math.min(64, points.length);
  const trace = Array.from({ length: count }, (_, index) => {
    const point = points[Math.round(index * (points.length - 1) / Math.max(1, count - 1))];
    return [Number(point.x.toFixed(4)), Number(point.y.toFixed(4)), Math.round(point.time - points[0].time)];
  });
  const url = new URL("http://127.0.0.1:8787/");
  url.hash = new URLSearchParams({ recording: JSON.stringify({ ...recording, trace }) }).toString();
  window.open(url, "_blank", "noopener,noreferrer");
}

function restoreRecording() {
  const input = new URLSearchParams(location.hash.slice(1)).get("recording");
  if (!input || input.length > 10000) return;
  try {
    const { text, style, rate, pitch, trace } = JSON.parse(input);
    if (typeof text !== "string" || !text.trim() || text.length > editor.maxLength) return;
    if (style !== "neutral" && !Object.hasOwn(STYLES, style)) return;
    if (!Number.isFinite(rate) || rate < .65 || rate > 1.5) return;
    if (!Array.isArray(pitch) || ![0, 48].includes(pitch.length) ||
        !pitch.every(point => Number.isFinite(point) && Math.abs(point) <= MAX_PITCH_SHIFT)) return;
    if (!Array.isArray(trace) || trace.length > 64 || !trace.every(point =>
        Array.isArray(point) && point.length === 3 && point.every(Number.isFinite) &&
        point[0] >= 0 && point[0] <= 1 && point[1] >= 0 && point[1] <= 1)) return;
    editor.value = text;
    importedRecording = { text, style, rate, pitch };
    stroke = trace.map(([x, y, time]) => ({ x, y, time }));
    repaint = true;
    history.replaceState(null, "", location.pathname + location.search);
    updatePrediction();
  } catch {
    return;
  }
}

function showControl() {
  const loading = Boolean(playback && !playback.source);
  const playingMain = playback?.button === play && !loading;
  const playingOriginal = playback?.button === original && !loading;
  const hasText = Boolean(editor.value.trim());
  const label = hosted ? "로컬 재생" : STYLES[importedRecording?.style] ? `${STYLES[importedRecording.style]} 재생` : "재생";
  playText.textContent = playingMain ? "정지" : loading && playback.button === play ? "생성 중" : label;
  play.classList.toggle("is-playing", playingMain);
  play.disabled = loading || (!hasText && !playingMain);
  original.textContent = playingOriginal ? "원본 정지" : "원본";
  original.disabled = loading || (!hasText && !playingOriginal);
  for (const button of sampleButtons) {
    button.disabled = loading;
    button.setAttribute("aria-pressed", String(playback?.button === button && !loading));
  }
}

editor.addEventListener("input", () => {
  importedRecording = null;
  status.textContent = renderError;
  showControl();
});
editor.addEventListener("keydown", event => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.isComposing) {
    event.preventDefault();
    if (!play.disabled) play.click();
  }
});

play.addEventListener("click", () => {
  const pitch = strokeCurve.map(value => Math.max(-1, Math.min(1, value)) * MAX_PITCH_SHIFT);
  playRecording(play, importedRecording ?? { text: editor.value.trim(), pitch, rate: readingRate });
});
original.addEventListener("click", () => playRecording(original, { text: editor.value.trim() }));
for (const button of sampleButtons) {
  button.addEventListener("click", () => {
    const style = button.dataset.sample;
    const text = style === "hesitant" ? "지금… 같이 갈 거야" : sampleSentence;
    playRecording(button, { text, style, pitch: samplePitch(style) });
  });
}

async function playRecording(button, { text, style = "neutral", rate = 1, pitch = [] }) {
  if (hosted) {
    if (text) openLocalRecording({ text, style, rate, pitch }, button === play && pitch.length ? stroke : []);
    return;
  }
  if (playback && !playback.source) return;
  if (playback?.button === button) {
    playback.source.stop();
    playback = null;
    showControl();
    return;
  }
  if (!text) return;
  playback?.source.stop();
  const current = { button, source: null };
  playback = current;
  status.textContent = button === play ? "" : "생성 중";
  showControl();
  try {
    audioContext ??= new AudioContext();
    await audioContext.resume();
    const response = await fetch("/api/render", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({ text, style, rate, pitch })
    });
    if (!response.ok) {
      const info = await response.json();
      throw new Error(info.error);
    }
    const buffer = await audioContext.decodeAudioData(await response.arrayBuffer());
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser).connect(audioContext.destination);
    source.onended = () => {
      source.disconnect();
      analyser.disconnect();
      if (playback === current) {
        playback = null;
        showControl();
      }
    };
    source.start();
    Object.assign(current, { source, analyser, levels: new Float32Array(analyser.fftSize) });
    status.textContent = "";
  } catch (error) {
    playback = null;
    status.textContent = error.message === "Failed to fetch" ? "로컬 음성 서버를 확인해 주세요." : error.message;
  } finally {
    showControl();
  }
}
