import { directionWord, observationLifetime, perceptionFor } from "./stage-analysis.js?v=25";

// The three lines share C, E and G as anchors, with D and A as passing notes.
const parts = [
  { side: -.91, pitches: [55, 57, 60, 62, 64], phrase: [0, 0, 2, 2, 1, 0], rhythm: [2, 1, 2, 1], close: 2 },
  { side: 0, pitches: [60, 62, 64, 67, 69], phrase: [2, 1, 0, 2, 3, 2], rhythm: [1, 2, 1, 1, 2], close: 2 },
  { side: .91, pitches: [67, 69, 72, 74, 76], phrase: [2, 3, 4, 2, 1, 0], rhythm: [1, 1, 2, 1, 1], close: 2 }
];
const directionShift = { still: 0, left: 3, right: 1, up: 2, down: 4 };
const speedWords = ["느림", "보통", "빠름"];
const colors = ["#e3546f", "#5cb5ce", "#e7aa55", "#af8ae0", "#63ba96", "#df8caa"];
const maxVoices = 3;
const entrySpace = .62;
const urgentEntrySpace = .25;
const clipGrace = 3.25;
const jobGrace = 9;

export function songForLine(score, text) {
  const notes = score.song.notes.slice();
  if (text.endsWith("?")) {
    const syllables = text.match(/[가-힣]/g)?.length ?? 0;
    // The renderer reserves the final array entry for the last syllable.
    while ((syllables - 1) % notes.length === 0 && notes.length < 8) notes.push(notes[0]);
    const previous = Math.max(0, syllables - 2) % notes.length;
    const [passing, peak] = score.part.pitches.slice(-2);
    notes[previous] = Math.min(notes[previous], passing);
    notes[notes.length - 1] = peak;
  }
  return { ...score.song, notes };
}

export function trackScore(track, part = parts[1], turn = 0, perception = "clear", observation = null) {
  const [x, y] = track.velocity.map(component => component * 1000);
  const instant = Math.hypot(x, y);
  const speed = Math.max(track.speed, instant * .8);
  const moving = instant >= .037;
  const horizontal = Math.abs(x) >= Math.abs(y);
  const direction = track.observedDirection || (!moving ? "still" : horizontal ? (x < 0 ? "left" : "right") : (y < 0 ? "up" : "down"));
  const pace = speed >= .24 ? 2 : speed >= .092 ? 1 : 0;
  const { phrase, pitches } = part;
  const phase = (track.id + turn + directionShift[direction]) % phrase.length;
  const notes = phrase.map((_, index) => pitches[phrase[(index + phase) % phrase.length]]);
  notes[notes.length - 1] = pitches[part.close];
  let rhythm = pace === 2 ? part.rhythm.map((value, index) => index % 2 ? 1 : value) : part.rhythm;
  if (perception === "uncertain") {
    notes[1] = notes[0];
    rhythm = [2, 2, 1, ...rhythm.slice(1)];
  } else if (perception === "gap") {
    const entrance = notes[0];
    notes[0] = pitches[part.close];
    notes[1] = entrance;
    rhythm = [3, 1, ...rhythm.slice(1)];
  } else if (perception === "overlap") {
    rhythm = [1, 2, ...rhythm.slice(1).reverse()];
  }
  switch (observation?.event) {
    case "멈춤":
      notes.splice(0, 4, pitches[3], pitches[2], pitches[0], pitches[0]);
      rhythm = [1, 1, 2, 1, 1, 1, 1, 1];
      break;
    case "출발":
      notes.splice(0, 4, pitches[0], pitches[0], pitches[2], pitches[3]);
      rhythm = [2, 1, 1, 1];
      break;
    case "방향 변화": {
      const rising = observation.to === "오른쪽으로" || observation.to === "위로";
      notes.splice(0, 4, ...(rising ? [pitches[3], pitches[1], pitches[2], pitches[4]]
        : [pitches[1], pitches[3], pitches[2], pitches[0]]));
      rhythm = [1, 1, 1, 2, 1, 1, 1, 1];
      break;
    }
    case "겹침":
      notes.splice(0, 4, pitches[2], pitches[3], pitches[2], pitches[4]);
      rhythm = [1, 1, 2, 1, 2];
      break;
    case "분리":
      notes.splice(0, 4, pitches[2], pitches[2], pitches[0], pitches[3]);
      rhythm = [2, 1, 1, 2, 1];
      break;
  }
  return {
    motion: directionWord[direction], speed: speedWords[pace], part,
    song: { bpm: observation ? 186 : 174, notes, rhythm, finalBeats: observation?.event === "멈춤" ? 2 : 1 }
  };
}

const horizontalPosition = track => (track.box[0] + track.box[2] / 2 - .5) * 2;

function panFor(track, part, count) {
  const spread = count > 1 ? 1 : .52;
  return Math.max(-.98, Math.min(.98, part.side * spread + horizontalPosition(track) * .11));
}

function pendingObservation(lane, now) {
  const fresh = lane.track.observations?.filter(entry =>
    entry.serial > (lane.sungObservation || 0) && now - entry.at < observationLifetime) || [];
  const latestMotion = fresh.findLast(entry => isUrgent(entry) || entry.event === "출발");
  return isUrgent(latestMotion) ? latestMotion : fresh.at(-1);
}

function isUrgent(observation) {
  return observation?.event === "멈춤" || observation?.event === "방향 변화";
}

function lyricEnding(text) {
  return (text.match(/[가-힣]/g) || []).slice(-9).join("");
}

export class LayeredVoices {
  constructor(context, destination, prepare, onActive, onError) {
    this.context = context;
    this.destination = destination;
    this.prepare = prepare;
    this.onActive = onActive;
    this.onError = onError;
    this.tracks = new Map();
    this.playing = new Map();
    this.recent = [];
    this.lastStart = -Infinity;
    this.order = 0;
    this.lastWasObject = false;
  }

  reset() {
    const sounds = [...this.playing.values()];
    this.playing.clear();
    for (const sound of sounds) sound.source.stop();
    this.cancelPreparation();
    this.tracks.clear();
    this.recent.length = 0;
    this.lastStart = -Infinity;
    this.hovered = null;
    this.lastWasObject = false;
    this.onActive(0);
  }

  cancelPreparation() {
    for (const lane of this.tracks.values()) lane.job?.abort();
  }

  update(tracks, automatic, selected, hovered) {
    const now = this.context.currentTime;
    const observedAt = performance.now();
    if (hovered !== this.hovered) {
      this.hovered = hovered;
      this.balance(now);
    }
    const focus = hovered ?? selected;
    const visible = new Set(tracks.map(track => track.id));
    for (const track of tracks) {
      const lane = this.tracks.get(track.id) || { order: 0, retryAt: 0 };
      const sound = this.playing.get(track.id);
      lane.track = track;
      lane.lastSeen = now;
      this.tracks.set(track.id, lane);
      if (sound) sound.track = track;
    }
    for (const [id, lane] of this.tracks) {
      const expires = lane.clip ? Math.max(lane.readyAt, lane.lastSeen) + clipGrace
        : lane.job ? Math.max(lane.requestedAt, lane.lastSeen) + jobGrace : lane.lastSeen + .65;
      if (!visible.has(id) && now > expires && !this.playing.has(id)) {
        lane.job?.abort();
        this.tracks.delete(id);
      }
      if (lane.clip?.observation && observedAt - lane.clip.observation.at >= observationLifetime) lane.clip = null;
      if (automatic && lane.clip && visible.has(id)) {
        const latest = pendingObservation(lane, observedAt);
        const prepared = lane.clip.observation;
        if ((!prepared && (isUrgent(latest) || (latest && this.playing.size))) ||
          (prepared && isUrgent(latest) && latest.serial > prepared.serial)) lane.clip = null;
      }
    }
    const candidates = [...this.tracks.values()].filter(lane => visible.has(lane.track.id)).sort((a, b) => {
      const order = (a.track.id === focus ? -1 : a.order) - (b.track.id === focus ? -1 : b.order);
      return order || b.track.speed - a.track.speed || b.track.hits - a.track.hits;
    });
    if (now - this.lastStart >= urgentEntrySpace) {
      const sounding = new Map([...this.playing.values()].map(voice => [voice.clip.score.part, voice]));
      const ready = [...this.tracks.values()].filter(lane => {
        if (!lane.clip) return false;
        const current = sounding.get(lane.part);
        if (isUrgent(lane.clip.observation)) return !current || current.track.id === lane.track.id ||
          (!current.clip.observation && now - current.start >= .45);
        return !current && this.playing.size < maxVoices && now - this.lastStart >= entrySpace;
      }).sort((a, b) => a.order - b.order || Number(visible.has(b.track.id)) - Number(visible.has(a.track.id)));
      const urgent = ready.filter(lane => isUrgent(lane.clip.observation));
      if (urgent.length) {
        const lane = this.choose(urgent, focus, entry => entry.clip.observation);
        const current = sounding.get(lane.part);
        if (current) {
          this.playing.delete(current.track.id);
          current.mix.gain.cancelScheduledValues(now);
          current.mix.gain.setTargetAtTime(0, now, .027);
          current.source.stop(now + .105);
        }
        this.start(lane);
      } else if (ready.length) this.start(this.choose(ready, focus, lane => lane.clip.observation));
    }
    this.spread(now);

    if (!automatic) return;
    const backlog = [...this.tracks.values()].filter(lane => lane.clip || lane.job);
    let buffered = backlog.length;
    let pending = backlog.filter(lane => lane.job).length;
    const waiting = candidates.filter(lane => !lane.clip && !lane.job && now >= lane.retryAt);
    while (waiting.length && pending < 2) {
      const urgent = waiting.filter(lane => isUrgent(pendingObservation(lane, observedAt)));
      if (!urgent.length && (buffered >= maxVoices || (this.playing.size && pending >= 1))) break;
      const reactive = waiting.filter(lane => pendingObservation(lane, observedAt) &&
        (this.playing.get(lane.track.id)?.end ?? now) - now <= 1.35);
      const otherVoices = waiting.filter(lane => !this.playing.has(lane.track.id));
      const lane = this.choose(urgent.length ? urgent : reactive.length ? reactive : otherVoices.length ? otherVoices : waiting, focus,
        entry => pendingObservation(entry, observedAt));
      waiting.splice(waiting.indexOf(lane), 1);
      const sound = this.playing.get(lane.track.id);
      if (!urgent.length && sound && sound.end - now > 1.35) continue;
      const quick = this.playing.size < 2 || pending > 0 || ((lane.turn || 0) + lane.track.id) % 5 !== 0;
      void this.request(lane.track, quick);
      pending++;
      buffered++;
    }
  }

  choose(lanes, selected, observation) {
    const pinned = lanes.find(lane => lane.track.id === selected);
    if (pinned) return pinned;
    const reactive = lanes.find(observation);
    if (reactive) return reactive;
    const objectInMix = [...this.playing.values()].some(voice => voice.track.kind !== "person");
    const objectQueued = [...this.tracks.values()].some(lane => lane.track.kind !== "person" && (lane.clip || lane.job));
    const object = lanes.find(lane => lane.track.kind !== "person" && lane.track.score >= .44);
    const person = lanes.find(lane => lane.track.kind === "person");
    if (this.lastWasObject && person) return person;
    if (!objectInMix && object && (!objectQueued || object.clip)) return object;
    return lanes[0];
  }

  partFor(lane) {
    const playing = this.playing.get(lane.track.id);
    if (playing) return playing.clip.score.part;
    const reserved = new Set([...this.tracks.values()].filter(other => other.clip || other.job).map(other => other.part));
    for (const voice of this.playing.values()) reserved.add(voice.clip.score.part);
    const preference = horizontalPosition(lane.track) < 0 ? [parts[0], parts[2], parts[1]] : [parts[2], parts[0], parts[1]];
    const free = preference.filter(part => !reserved.has(part));
    if (free.length) return free.includes(lane.part) ? lane.part : free[0];
    const ending = [...this.playing.values()].sort((a, b) => a.end - b.end);
    return ending.find(voice => ![...this.tracks.values()].some(other =>
      (other.job || other.clip) && other.part === voice.clip.score.part))?.clip.score.part ?? preference[0];
  }

  async request(track, quick = false) {
    const now = this.context.currentTime;
    const lane = this.tracks.get(track.id) || { track, lastSeen: now, order: 0, retryAt: 0 };
    if (lane.clip || lane.job) return;
    this.tracks.set(track.id, lane);
    const job = new AbortController();
    lane.part = this.partFor(lane);
    lane.job = job;
    lane.requestedAt = now;
    const turn = lane.turn || 0;
    const wallTime = performance.now();
    const observation = pendingObservation(lane, wallTime);
    const perception = observation?.event === "이어짐" ? "gap" : perceptionFor(track, wallTime);
    const score = trackScore(track, lane.part, turn, perception, observation);
    const event = observation?.event || (!turn ? "등장" : score.motion ? "이동" : "머묾");
    try {
      const reserve = text => {
        if (job.signal.aborted || this.tracks.get(track.id) !== lane) return false;
        const ending = lyricEnding(text);
        if (this.recent.some(line => lyricEnding(line) === ending)) return false;
        this.recent.push(text);
        if (this.recent.length > 12) this.recent.shift();
        return true;
      };
      const clip = await this.prepare(track, score, this.recent, job.signal, quick,
        { event, turn, perception, observation }, reserve);
      if (job.signal.aborted || this.tracks.get(track.id) !== lane) return;
      lane.clip = { ...clip, score, observation };
      lane.readyAt = this.context.currentTime;
      lane.turn = turn + 1;
    } catch (error) {
      if (!job.signal.aborted) {
        lane.retryAt = this.context.currentTime + 1.4;
        this.onError(error);
      }
    } finally {
      lane.job = null;
    }
  }

  balance(at) {
    const sounds = [...this.playing.values()];
    const lead = sounds.at(-1);
    const hovered = this.playing.get(this.hovered);
    const count = sounds.length;
    for (const sound of sounds) {
      const gain = sound.mix.gain;
      gain.cancelScheduledValues(at);
      const emphasisEnds = lead.start + .92;
      const introducing = count > 1 && at < emphasisEnds;
      const level = count === 1 ? .34 : sound === lead ? .29 : .22;
      const settled = count === 2 ? .26 : .22;
      if (hovered) {
        gain.setTargetAtTime((sound === hovered ? .41 : .17) * sound.clip.level, at, .18);
      } else {
        gain.setTargetAtTime((introducing || count === 1 ? level : settled) * sound.clip.level, at, .13);
        if (introducing) gain.setTargetAtTime(settled * sound.clip.level, emphasisEnds, .19);
      }
    }
    this.spread(at);
  }

  spread(at) {
    for (const sound of this.playing.values()) {
      sound.pan.pan.setTargetAtTime(panFor(sound.track, sound.clip.score.part, this.playing.size), at, .16);
    }
  }

  start(lane) {
    const { track, clip } = lane;
    const preferred = (track.id - 1) % colors.length;
    const inUse = new Set([...this.playing.values()].map(voice => voice.color));
    const color = colors.slice(preferred).concat(colors.slice(0, preferred)).find(candidate => !inUse.has(candidate));
    lane.clip = null;
    if (clip.observation) lane.sungObservation = clip.observation.serial;
    lane.order = ++this.order;
    this.lastWasObject = track.kind !== "person";
    const source = this.context.createBufferSource();
    const gain = this.context.createGain();
    const mix = this.context.createGain();
    const pan = this.context.createStereoPanner();
    const start = this.context.currentTime + .02;
    const end = start + clip.buffer.duration;
    this.lastStart = start;
    source.buffer = clip.buffer;
    source.connect(gain).connect(mix).connect(pan).connect(this.destination);
    pan.pan.value = panFor(track, clip.score.part, this.playing.size + 1);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(1, start + .012);
    gain.gain.setValueAtTime(1, Math.max(start + .012, end - .018));
    gain.gain.linearRampToValueAtTime(0, end);
    mix.gain.value = .32 * clip.level;
    this.playing.set(track.id, { track, clip, color, start, end, source, pan, mix });
    this.balance(start);
    this.onActive(this.playing.size);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      mix.disconnect();
      pan.disconnect();
      if (this.playing.get(track.id)?.source !== source) return;
      this.playing.delete(track.id);
      this.balance(this.context.currentTime);
      this.onActive(this.playing.size);
    };
    source.start(start);
  }
}
