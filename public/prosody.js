export const STYLES = {
  calm: "차분", question: "질문", urgent: "재촉", hesitant: "망설임", firm: "단호", excited: "신남"
};
const seedCurves = [
  ["calm", [.12, .09, .05, .02, -.04, -.08, -.12]],
  ["calm", [.1, .04, .01, -.028, -.08, -.12, -.14]],
  ["calm", [.02, .02, .01, .006, 0, -.007, -.02]],
  ["question", [0, -.04, -.12, -.16, -.09, .11, .56]],
  ["question", [.1, .08, .04, -.1, -.13, .24, .51]],
  ["question", [0, -.14, -.05, -.03, .17, .32, .68]],
  ["urgent", [0, .48, .15, .45, .34, -.01, -.52]],
  ["urgent", [-.12, .38, .68, .21, .3, .06, -.33]],
  ["urgent", [-.26, .13, .48, .17, .34, -.02, -.3]],
  ["hesitant", [.08, -.28, -.49, -.47, -.36, -.11, -.27]],
  ["hesitant", [0, -.2, -.41, -.46, -.32, -.12, -.33]],
  ["hesitant", [.06, -.32, -.51, -.44, -.32, -.15, -.24]],
  ["firm", [.27, .32, .3, .25, .27, -.24, -.64]],
  ["firm", [.38, .33, .38, .34, .14, -.38, -.73]],
  ["firm", [.14, .28, .22, .25, .12, -.16, -.62]],
  ["excited", [-.24, .37, .67, .19, .54, .86, .52]],
  ["excited", [-.16, .21, .62, .28, .57, .94, .62]],
  ["excited", [-.21, .36, .71, .26, .66, .84, .48]]
];

export const MAX_PITCH_SHIFT = 9;
const CONTOUR_POINTS = 48;

export function strokeRate(stroke) {
  if (stroke.length < 2) return 1;
  const xs = stroke.map(point => point.x);
  const width = Math.max(...xs) - Math.min(...xs);
  const lengthFraction = Math.min(1, Math.max(0, (width - .12) / .65));
  const lengthRate = 1.46 - lengthFraction * .75;
  const seconds = (stroke.at(-1).time - stroke[0].time) / 1000;
  const cadence = seconds > 0 ? Math.pow(width / (.6 * seconds), .16) : 1;
  const gestureRate = lengthRate * Math.max(.84, Math.min(1.12, cadence));
  return Math.round(Math.max(.65, Math.min(1.5, gestureRate)) * 50) / 50;
}

function sample(values, fraction) {
  const index = fraction * (values.length - 1);
  const low = Math.floor(index), high = Math.min(values.length - 1, low + 1);
  return values[low] + (values[high] - values[low]) * (index - low);
}

export function contour(stroke, count = CONTOUR_POINTS) {
  const columns = new Map();
  for (const point of stroke) columns.set(Math.round(point.x * 1000), point.y);
  const points = Array.from(columns).sort(([a], [b]) => a - b);
  if (points.length < 2 || points.at(-1)[0] - points[0][0] < 18) return [];
  const start = points[0][0], end = points.at(-1)[0];
  let right = 1;
  const heights = Array.from({ length: count }, (_, i) => {
    const x = start + (end - start) * i / (count - 1);
    while (right < points.length - 1 && points[right][0] < x) right++;
    const [ax, ay] = points[right - 1], [bx, by] = points[right];
    return ay + (by - ay) * ((x - ax) / (bx - ax));
  });
  const lowest = Math.max(...heights), highest = Math.min(...heights);
  const midpoint = (lowest + highest) / 2;
  // Give small drawing jitters less influence while keeping a normal stroke independent of placement and scale.
  const halfRange = Math.max(.0125, (lowest - highest) / 2);
  return heights.map(y => (midpoint - y) / halfRange);
}

function features(values) {
  const anchor = values[0];
  const range = Math.max(...values) - Math.min(...values);
  const scale = Math.max(range, .24);
  return Array.from({ length: 12 }, (_, i) => (sample(values, i / 11) - anchor) / scale);
}

export function readExamples() {
  try {
    const rows = JSON.parse(localStorage.getItem("teto-prosody-examples") || "[]");
    return Array.isArray(rows) ? rows.filter(example =>
      Array.isArray(example) && Object.hasOwn(STYLES, example[0]) && Array.isArray(example[1]) &&
      example[1].length === CONTOUR_POINTS && example[1].every(Number.isFinite)).slice(-120) : [];
  } catch { return []; }
}

export function classify(values, userExamples) {
  const input = features(values);
  const neighbors = [...seedCurves, ...userExamples].map(([label, example]) => {
    const candidate = features(example);
    const distance = candidate.reduce((sum, entry, i) => sum + (entry - input[i]) ** 2, 0);
    return { label, distance };
  }).sort((a, b) => a.distance - b.distance).slice(0, 3);
  const scores = new Map();
  for (const {label, distance} of neighbors)
    scores.set(label, (scores.get(label) || 0) + 1 / (.035 + distance));
  return [...scores].sort((a, b) => b[1] - a[1])[0][0];
}

export function samplePitch(style) {
  const curves = seedCurves.filter(([label]) => label === style);
  return Array.from({ length: CONTOUR_POINTS }, (_, index) => {
    const progress = index / (CONTOUR_POINTS - 1);
    return 5 * curves.reduce((sum, [, curve]) => sum + sample(curve, progress), 0) / curves.length;
  });
}
