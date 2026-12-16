const names = {
  person: "사람", bicycle: "자전거", car: "자동차", motorcycle: "오토바이",
  airplane: "비행기", bus: "버스", train: "기차", truck: "트럭", boat: "배",
  "traffic light": "신호등", "fire hydrant": "소화전", "stop sign": "정지 표지판",
  "parking meter": "주차 요금기", bench: "벤치", bird: "새", cat: "고양이",
  dog: "개", horse: "말", sheep: "양", cow: "소", elephant: "코끼리", bear: "곰",
  zebra: "얼룩말", giraffe: "기린", backpack: "배낭", umbrella: "우산", handbag: "가방",
  tie: "넥타이", suitcase: "여행 가방", frisbee: "원반", skis: "스키", snowboard: "스노보드",
  "sports ball": "공", kite: "연", "baseball bat": "야구 방망이", "baseball glove": "야구 글러브",
  skateboard: "스케이트보드", surfboard: "서핑보드", "tennis racket": "테니스 라켓",
  bottle: "병", "wine glass": "와인잔", cup: "컵", fork: "포크", knife: "칼", spoon: "숟가락",
  bowl: "그릇", banana: "바나나", apple: "사과", sandwich: "샌드위치", orange: "오렌지",
  broccoli: "브로콜리", carrot: "당근", "hot dog": "핫도그", pizza: "피자", donut: "도넛",
  cake: "케이크", chair: "의자", couch: "소파", "potted plant": "화분", bed: "침대",
  "dining table": "식탁", toilet: "변기", tv: "화면", laptop: "노트북", mouse: "마우스",
  remote: "리모컨", keyboard: "키보드", "cell phone": "휴대전화", microwave: "전자레인지",
  oven: "오븐", toaster: "토스터", sink: "싱크대", refrigerator: "냉장고", book: "책",
  clock: "시계", vase: "꽃병", scissors: "가위", "teddy bear": "곰 인형",
  "hair drier": "드라이기", toothbrush: "칫솔"
};

export const objectName = kind => names[kind] || "물체";
const uncertain = track => track.score < .55 || track.hits < 2;
export const trackLabel = track => `${String(track.id).padStart(3, "0")}  ${track.kind}${uncertain(track) ? "?" : ""}`;
export const trackMemory = 1250;

export function perceptionFor(track, now) {
  if (now - track.reconnected < 2400) return "gap";
  if (track.overlap) return "overlap";
  return uncertain(track) ? "uncertain" : "clear";
}

function intersection(a, b) {
  const width = Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]));
  const height = Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));
  return width * height;
}

const centerX = box => box[0] + box[2] / 2;
const centerY = box => box[1] + box[3] / 2;
const area = box => box[2] * box[3];

const movementStart = .048;
const movementStop = .027;
export const observationLifetime = 4400;
export const directionWord = { left: "왼쪽으로", right: "오른쪽으로", up: "위로", down: "아래로" };

function record(track, now, event, details = {}) {
  const x = centerX(track.target);
  track.observationSerial = (track.observationSerial || 0) + 1;
  track.observations ??= [];
  track.observations.push({
    serial: track.observationSerial, at: now, event,
    place: x < .35 ? "왼쪽" : x > .65 ? "오른쪽" : "가운데",
    ...details
  });
  if (track.observations.length > 4) track.observations.shift();
}

function noteMotion(track, x, y, now) {
  const speed = Math.hypot(x, y);
  const previous = track.observedDirection;
  const wasHorizontal = previous === "left" || previous === "right";
  const wasVertical = previous === "up" || previous === "down";
  const horizontal = wasHorizontal ? Math.abs(x) * 1.24 >= Math.abs(y)
    : wasVertical ? Math.abs(x) >= Math.abs(y) * 1.24 : Math.abs(x) >= Math.abs(y);
  const dominant = horizontal ? (x < 0 ? "left" : "right") : (y < 0 ? "up" : "down");
  const measured = speed >= movementStart ? dominant : speed <= movementStop ? "still" : previous;
  if (measured === previous || !measured) {
    track.motionCandidate = null;
    return;
  }
  if (track.motionCandidate?.direction !== measured) {
    track.motionCandidate = { direction: measured, since: now };
    return;
  }
  if (now - track.motionCandidate.since < 105) return;
  track.observedDirection = measured;
  track.motionCandidate = null;
  if (!previous) return;
  const event = measured === "still" ? "멈춤" : previous === "still" ? "출발" : "방향 변화";
  record(track, now, event, { from: directionWord[previous], to: directionWord[measured] });
}

function noteContact(track, current, now) {
  const next = track.overlap?.id ?? null;
  if (next === (track.contact?.id ?? null)) {
    if (track.overlap?.kind) track.contact = track.overlap;
    track.contactCandidate = null;
    return;
  }
  if (track.contactCandidate?.id !== next) {
    track.contactCandidate = { id: next, since: now };
    return;
  }
  if (now - track.contactCandidate.since < 170) return;
  const previous = track.contact;
  track.contactCandidate = null;
  track.contact = track.overlap;
  if (next !== null) {
    record(track, now, "겹침", { neighborKind: track.overlap.kind });
  } else if (previous && current.has(previous.id)) {
    record(track, now, "분리", { neighborKind: previous.kind });
  }
}

function overlap(a, b) {
  const shared = intersection(a, b);
  return shared / Math.max(.0001, area(a) + area(b) - shared);
}

export function mergeDetections(full, crop) {
  const result = full.slice();
  for (const candidate of crop) {
    const duplicate = result.findIndex(item => item.kind === candidate.kind && overlap(item.box, candidate.box) > .37);
    if (duplicate === -1) result.push(candidate);
    else if (candidate.score > result[duplicate].score + .10) result[duplicate] = candidate;
  }
  return result.sort((a, b) => b.score - a.score).slice(0, 35);
}

export class Tracks {
  constructor() {
    this.nextId = 1;
    this.reset();
  }

  reset() {
    this.items = [];
    this.traces = [];
  }

  expire(now) {
    this.traces = this.traces.filter(trace => now - trace.lost < trackMemory);
    this.items = this.items.filter(track => {
      if (now - track.seen < 1000) return true;
      if (track.hits >= 2 || track.score >= .58) {
        this.traces.push({ box: track.box, lost: now });
      }
      return false;
    });
    if (this.traces.length > 35) this.traces.splice(0, this.traces.length - 35);
  }

  update(detections, now) {
    this.expire(now);
    const pairs = [];
    for (const detection of detections) {
      for (const track of this.items) {
        if (track.kind !== detection.kind) continue;
        const predicted = track.target.slice();
        const elapsed = Math.min(260, now - track.seen);
        predicted[0] += track.velocity[0] * elapsed;
        predicted[1] += track.velocity[1] * elapsed;
        const iou = Math.max(overlap(predicted, detection.box), overlap(track.target, detection.box));
        const distance = Math.hypot(centerX(predicted) - centerX(detection.box), centerY(predicted) - centerY(detection.box));
        const scale = Math.max(.023, Math.min(.13, Math.hypot(predicted[2], predicted[3]) * .45));
        const areaRatio = Math.min(area(predicted), area(detection.box)) / Math.max(.00001, area(predicted), area(detection.box));
        if (iou < .15 && (distance > scale || areaRatio < .43)) continue;
        const score = iou + .42 * Math.max(0, 1 - distance / scale);
        pairs.push({ detection, track, score });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    const matchedDetections = new Set();
    const matchedTracks = new Set();
    for (const { detection, track } of pairs) {
      if (matchedDetections.has(detection) || matchedTracks.has(track)) continue;
      matchedDetections.add(detection);
      matchedTracks.add(track);
      const elapsed = Math.max(50, now - track.seen);
      const dx = (centerX(detection.box) - centerX(track.target)) / elapsed;
      const dy = (centerY(detection.box) - centerY(track.target)) / elapsed;
      track.velocity = [track.velocity[0] * .5 + dx * .5, track.velocity[1] * .5 + dy * .5];
      track.target = detection.box;
      track.score += (detection.score - track.score) * .49;
      if (track.gap) {
        if (now - track.seen > 460) {
          track.reconnected = now;
          record(track, now, "이어짐");
        }
        track.motionCandidate = null;
        track.observedDirection = null;
        track.contactCandidate = null;
      } else {
        noteMotion(track, dx * 1000, dy * 1000, now);
      }
      track.gap = false;
      track.seen = now;
      track.hits++;
      const x = centerX(detection.box);
      const y = detection.box[1] + detection.box[3] / 2;
      track.history = track.history.filter(point => now - point[0] < 950);
      track.history.push([now, x, y]);
      const [firstTime, firstX, firstY] = track.history[0];
      const travel = x - firstX;
      track.speed = now - firstTime > 300 ? Math.hypot(travel, y - firstY) / ((now - firstTime) / 1000) : 0;
      track.motion = now - firstTime > 430 && Math.abs(travel) > .11
        ? (travel < 0 ? "left" : "right") : "still";
    }
    for (const track of this.items) {
      if (!matchedTracks.has(track)) track.gap = true;
    }
    for (const detection of detections) {
      if (matchedDetections.has(detection)) continue;
      this.items.push({
        id: this.nextId++, kind: detection.kind, score: detection.score,
        box: detection.box.slice(), target: detection.box, hits: 1, seen: now,
        history: [[now, centerX(detection.box), detection.box[1] + detection.box[3] / 2]],
        motion: "still", speed: 0, velocity: [0, 0]
      });
    }
    const current = this.items.filter(track => track.seen === now);
    for (const track of this.items) track.overlap = null;
    for (let i = 0; i < current.length; i++) {
      const track = current[i];
      for (const other of current.slice(i + 1)) {
        const shared = intersection(track.target, other.target);
        const coverage = shared / Math.max(.0001, Math.min(area(track.target), area(other.target)));
        if (coverage < .24) continue;
        if (coverage * other.score > (track.overlap?.weight ?? 0)) {
          track.overlap = { id: other.id, kind: uncertain(other) ? null : other.kind, weight: coverage * other.score };
        }
        if (coverage * track.score > (other.overlap?.weight ?? 0)) {
          other.overlap = { id: track.id, kind: uncertain(track) ? null : track.kind, weight: coverage * track.score };
        }
      }
    }
    const currentIds = new Set(current.map(track => track.id));
    for (const track of current) {
      // Keep the established pair while its boxes still meet, even in a crowd.
      const partner = current.find(other => other.id === track.contact?.id);
      if (partner && track.overlap?.id !== partner.id &&
        intersection(track.target, partner.target) / Math.max(.0001, Math.min(area(track.target), area(partner.target))) >= .16) {
        track.overlap = { id: partner.id, kind: uncertain(partner) ? null : partner.kind };
      }
      noteContact(track, currentIds, now);
    }
  }

  animate(now) {
    this.expire(now);
    for (const track of this.items) {
      track.box = track.box.map((value, index) => value + (track.target[index] - value) * .24);
    }
  }
}

export function measureVoice(buffer) {
  const samples = buffer.getChannelData(0);
  const block = Math.max(1, Math.round(buffer.sampleRate * .045));
  let energy = 0;
  const levels = [];
  for (let begin = 0; begin < samples.length; begin += block) {
    const end = Math.min(samples.length, begin + block);
    let sum = 0;
    for (let i = begin; i < end; i++) sum += samples[i] * samples[i];
    energy += sum;
    levels.push(Math.sqrt(sum / (end - begin)));
  }
  const rms = Math.sqrt(energy / Math.max(1, samples.length));
  const reference = Math.max(.045, rms * 2.1);
  let smoothed = 0;
  const envelope = levels.map(value => {
    const target = Math.min(1, value / reference);
    smoothed += (target - smoothed) * (target > smoothed ? .65 : .37);
    return smoothed;
  });
  const level = Math.max(.8, Math.min(1.24, .17 / Math.max(.01, rms)));
  return { envelope, level };
}
