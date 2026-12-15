// Playback engine: tries a station's streams in order, recovers from drops, and (optionally) runs the sound through Web Audio.
// States sent to onState: idle, connecting, live, buffering, reconnecting, paused, blocked, error.

import { orderStreams, lighterStream, streamQuality } from "./data.js";

const CONNECT_TIMEOUT = 12000;   // a server that never answers must not leave the listener waiting
const GUESS_TIMEOUT = 5000;      // same, for an http address we only hope also answers on https
const STALL_TIMEOUT = 12000;     // silence in the middle of a live stream before reconnecting
const STUTTER_WINDOW = 60000;   // two pauses for buffering within this time mean the connection is too slow
const LIMIT_FOR = 5 * 60000;     // how long a lower quality is kept before trying the best one again (doubles each time)
const UNLOAD_AFTER = 60000;      // stop downloading a paused stream after this long
const RETRY_DELAYS = [500, 2000, 5000, 10000, 20000];

// `tone` is dB of low shelf / presence / high shelf. `night` squeezes the dynamics for quiet listening.
export const SOUNDS = {
  off:    { label: "Kapalı" },
  level:  { label: "Dengeli", tone: [0, 0, 0] },
  warm:   { label: "Sıcak", tone: [3, 0, -2] },
  bright: { label: "Canlı", tone: [3, -1, 3] },
  voice:  { label: "Konuşma", tone: [-6, 3.5, 0] },
  night:  { label: "Gece", tone: [-2, 1.5, 0], night: true },
};
const TARGET_LUFS = -16, MAX_CUT = -12, MAX_BOOST = 9, GATE_LUFS = -50;
const db = v => 10 ** (v / 20);
const isSafari = /^((?!chrome|chromium|android|crios|fxios|edg).)*safari/i.test(navigator.userAgent) || /iP(hone|ad|od)/.test(navigator.userAgent);
const HLS_TYPE = "application/vnd.apple.mpegurl";

let hlsLib;
/** hls.js is large, so it is fetched only when an HLS station is played. */
function loadHls() {
  return hlsLib ||= new Promise((ok, no) => {
    const s = document.createElement("script"); s.src = "vendor/hls.min.js";
    s.onload = () => ok(window.Hls); s.onerror = () => { hlsLib = null; s.remove(); no(new Error("hls.js")); };
    document.head.append(s);
  });
}

/** source → [loudness tap] → tone → levelling → (night compressor) → limiter → volume → [meter] → speakers */
export function createChain(ctx, input) {
  const biquad = (type, frequency, Q = 0.707) => new BiquadFilterNode(ctx, { type, frequency, Q });
  const low = biquad("lowshelf", 110), mid = biquad("peaking", 2800, 0.8), high = biquad("highshelf", 7500);
  const level = ctx.createGain(), dry = ctx.createGain(), wet = ctx.createGain(), volume = ctx.createGain();
  // The built-in compressor adds automatic make-up gain. The trims are measured so every sound preset plays equally loud.
  const night = new DynamicsCompressorNode(ctx, { threshold: -32, knee: 12, ratio: 4, attack: 0.01, release: 0.3 });
  const nightTrim = new GainNode(ctx, { gain: db(0.5) });
  const limiter = new DynamicsCompressorNode(ctx, { threshold: -3, knee: 0, ratio: 20, attack: 0.002, release: 0.12 });
  const trim = new GainNode(ctx, { gain: db(-2.7) });
  // Loudness is measured with the two K-weighting filters of ITU-R BS.1770.
  const shelf = new BiquadFilterNode(ctx, { type: "highshelf", frequency: 1500, gain: 4 }), hp = biquad("highpass", 38, 0.5);
  const tap = new AnalyserNode(ctx, { fftSize: 4096 }), meter = new AnalyserNode(ctx, { fftSize: 1024, smoothingTimeConstant: 0.75 });
  input.connect(shelf).connect(hp).connect(tap);
  input.connect(low).connect(mid).connect(high).connect(level);
  level.connect(dry).connect(limiter); level.connect(night).connect(nightTrim).connect(wet).connect(limiter);
  limiter.connect(trim).connect(volume).connect(ctx.destination); volume.connect(meter);
  const set = (p, v, tau = 0.05) => p.setTargetAtTime(v, ctx.currentTime, tau);
  return {
    tap, meter, level,
    setSound({ tone = [0, 0, 0], night: n = false }) {
      [low, mid, high].forEach((f, i) => set(f.gain, tone[i]));
      set(dry.gain, n ? 0 : 1); set(wet.gain, n ? 1 : 0);
    },
    setVolume: v => set(volume.gain, v, 0.02),
    setLevel: (v, tau) => set(level.gain, db(v), tau),
  };
}

export function createPlayer({ onState }) {
  const makeAudio = cors => { const a = new Audio(); a.preload = "none"; if (cors) a.crossOrigin = "anonymous"; wire(a); return a; };
  let station = null, attempts = [], idx = 0, retries = 0, token = 0, wanted = false, live = false, wasLive = false;
  let el = null, plain = null, fx = null, ctx = null, chain = null, hls = null;
  let timer = 0, stallTimer = 0, unloadTimer = 0, gain = 0.8, fade = 1, sound = "off";
  // Quality: "auto" starts at the best and steps down while the connection is weak; "max" never does; "low" saves data.
  let mode = "auto", limit = Infinity, limitUntil = 0, limitFor = LIMIT_FOR, pinned = null, stutters = [], bufferTimer = 0, upTimer = 0;
  const noCors = new Set(), levels = new Map();   // remembered for this session, per stream

  const emit = (state, extra) => onState(state, { station, stream: attempts[idx]?.stream, kbps: hlsKbps(), lowered: mode === "auto" && limited(), processed: !!attempts[idx]?.fx, ...extra });
  const applyVolume = () => {
    const v = gain * fade;
    if (plain) plain.volume = v;
    if (chain) chain.setVolume(v);
  };

  function wire(a) {
    const on = (ev, fn) => a.addEventListener(ev, () => { if (a === el) fn(); });
    on("playing", onPlaying);
    on("timeupdate", () => { if (live) armStall(); });
    on("waiting", () => { if (live) { emit("buffering"); armStall(); stuttered(); } });
    on("error", () => dropped());
    on("ended", () => dropped());   // a live stream never really ends, the connection was cut
    on("pause", () => { if (wanted && live && !a.ended && !a.error) { wanted = false; settle("paused"); } });   // paused by the system, e.g. a phone call
  }

  function ensureFx() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: "playback" });
      fx = makeAudio(true);
      chain = createChain(ctx, ctx.createMediaElementSource(fx));
      chain.setSound(SOUNDS[sound]); applyVolume();
      setInterval(levelTick, 200);
    }
    // Not awaited: without a user gesture this promise can stay pending forever.
    if (ctx.state !== "running") ctx.resume().catch(() => {});
  }

  /* Levelling: stations differ by 10 dB and more, so steer each one slowly towards the same loudness. */
  const buf = new Float32Array(4096);
  function levelTick() {
    if (!live || el !== fx) return;
    chain.tap.getFloatTimeDomainData(buf);
    let sum = 0; for (const x of buf) sum += x * x;
    const power = 2 * sum / buf.length;                       // both channels, measured on their mono sum
    if (-0.691 + 10 * Math.log10(power || 1e-12) < GATE_LUFS) return;   // silence says nothing about level
    const key = attempts[idx].stream.url, m = levels.get(key) || { power, n: 0 };
    m.n++; m.power += (power - m.power) / Math.min(m.n, 60);  // plain average at first, then about 12 s of memory
    levels.set(key, m);
    if (m.n >= 5) chain.setLevel(levelFor(m), m.n < 20 ? 0.3 : 2);
  }
  const levelFor = m => Math.max(MAX_CUT, Math.min(MAX_BOOST, TARGET_LUFS - (-0.691 + 10 * Math.log10(m.power))));

  /* Adapting to the connection */
  const slowNetwork = () => { const c = navigator.connection; return c ? (c.saveData || /2g/.test(c.effectiveType) ? 64 : Infinity) : Infinity; };
  const limited = () => Date.now() < limitUntil || slowNetwork() < Infinity;
  const currentLimit = () => mode === "max" ? Infinity : mode === "low" ? 70 : Math.min(slowNetwork(), Date.now() < limitUntil ? limit : Infinity);
  const hlsKbps = () => { const l = hls?.levels?.[hls.currentLevel]; return l?.bitrate ? Math.round(l.bitrate / 1000) : 0; };
  function stuttered() {
    const now = Date.now(); stutters = stutters.filter(t => now - t < STUTTER_WINDOW).concat(now);
    clearTimeout(bufferTimer);
    if (stutters.length >= 2) return stepDown();
    const t = token; bufferTimer = setTimeout(() => { if (t === token && wanted) stepDown(); }, 4000);   // one long pause is enough
  }
  /** Moves to a smaller stream of the same station. Streams with several HLS levels adapt by themselves. */
  function stepDown() {
    if (mode !== "auto" || pinned || hls?.levels?.length > 1) return false;
    const now = attempts[idx].stream, lighter = lighterStream(station.streams, now);
    if (!lighter) return false;
    limit = streamQuality(lighter); limitUntil = Date.now() + limitFor; limitFor = Math.min(limitFor * 2, 40 * 60000);
    stutters = []; retries = 0; wasLive = true;
    attempts = buildAttempts(station, lighter); idx = 0; connect("buffering"); planStepUp();
    return true;
  }
  /** The connection may have recovered: try the best quality again once the limit has run out. */
  function planStepUp() {
    clearTimeout(upTimer);
    upTimer = setTimeout(() => {
      if (mode !== "auto" || pinned || !station || limited()) return;
      const best = orderStreams(station.streams)[0];
      if (live && attempts[idx].stream !== best) { attempts = buildAttempts(station); idx = 0; stutters = []; connect("buffering"); }
    }, limitUntil - Date.now() + 1000);
  }

  function buildAttempts(s, first) {
    const order = orderStreams(s.streams, currentLimit()), streams = first ? [first, ...order.filter(x => x !== first)] : order;
    return streams.flatMap(stream => {
      const url = location.protocol === "https:" ? stream.url.replace(/^http:/i, "https:") : stream.url;   // browsers refuse http audio on an https page
      const a = new Audio(), native = { stream, url, via: "native" };
      const ways = !stream.hls ? [native]
        : isSafari ? [native] : [{ stream, url, via: "hls" }, ...(a.canPlayType(HLS_TYPE) ? [native] : [])];
      // Processing needs a CORS-enabled stream; Safari cannot process native HLS at all.
      return ways.flatMap(w => sound !== "off" && !noCors.has(url) && !(w.via === "native" && stream.hls) ? [{ ...w, fx: true }, w] : [w]);
    });
  }

  function teardown() {
    clearTimeout(timer); clearTimeout(stallTimer); clearTimeout(unloadTimer); clearTimeout(bufferTimer);
    token++; live = false;
    const old = el; el = null;
    if (hls) { hls.destroy(); hls = null; }
    if (old) { old.pause(); old.removeAttribute("src"); old.load(); }
  }

  async function connect(state = "connecting") {
    teardown();
    const t = token, a = attempts[idx];
    emit(state);
    timer = setTimeout(() => { if (t === token) next(true); }, a.url === a.stream.url ? CONNECT_TIMEOUT : GUESS_TIMEOUT);
    if (a.fx) ensureFx();
    el = a.fx ? fx : (plain ||= makeAudio(false));
    applyVolume();
    if (a.fx) { const m = levels.get(a.url) || levels.get(a.stream.url); chain.setLevel(m ? levelFor(m) : 0, 0.01); }
    const target = el;
    try {
      if (a.via === "hls") {
        const Hls = await loadHls();
        if (t !== token) return;
        if (!Hls.isSupported()) return next();
        hls = new Hls({ liveDurationInfinity: true, backBufferLength: 30,
          abrEwmaDefaultEstimate: currentLimit() === Infinity ? 5e6 : 64000 });   // start at the top, hls.js steps down by itself
        hls.on(Hls.Events.MANIFEST_PARSED, () => { if (t === token && mode === "low") hls.autoLevelCapping = hls.levels.reduce((lo, l, i, a) => l.bitrate < a[lo].bitrate ? i : lo, 0); });
        hls.on(Hls.Events.LEVEL_SWITCHED, () => { if (t === token && live) emit("live", {}); });
        hls.on(Hls.Events.ERROR, (e, d) => { if (t === token && d.fatal) dropped(); });
        hls.loadSource(a.url); hls.attachMedia(target);
      } else target.src = a.url;
      await target.play();
    } catch (e) {
      // A newer play() makes the old promise reject; that is not a failure of the new station.
      if (t !== token || e.name === "AbortError") return;
      if (e.name === "NotAllowedError") { wanted = false; settle("blocked"); teardown(); return; }
      next();
    }
  }

  function onPlaying() {
    // A suspended context would play silence while looking fine.
    if (el === fx && ctx.state !== "running") return void setTimeout(() => { if (el === fx && !live && wanted) ctx.state === "running" ? onPlaying() : next(); }, 400);
    clearTimeout(timer); clearTimeout(bufferTimer);
    const first = !wasLive;
    live = wasLive = wanted = true; armStall();
    // Only a stream that keeps going counts as recovered, otherwise a flapping server would be retried forever.
    const t = token; timer = setTimeout(() => { if (t === token) retries = 0; }, 15000);
    emit("live", { first });
  }
  function armStall() {
    clearTimeout(stallTimer);
    const t = token; stallTimer = setTimeout(() => { if (t === token && wanted) dropped(); }, STALL_TIMEOUT);
  }

  function dropped() {
    if (!wanted) return;
    if (!live && !wasLive) return next();
    reconnect();
  }
  /** This way of playing did not work: take the next one. */
  function next(silent = false) {
    const a = attempts[idx];
    // A server that never answered will not answer the same address without processing either.
    if (silent) while (attempts[idx + 1]?.url === a.url) idx++;
    else if (a.fx && !wasLive) noCors.add(a.url);
    if (idx + 1 < attempts.length) { idx++; return connect(wasLive ? "reconnecting" : "connecting"); }
    if (wasLive) { idx = 0; return reconnect(); }
    fail();
  }
  /** It did work and then broke off: come back to the same stream, waiting a little longer each time. */
  function reconnect() {
    if (navigator.onLine && live && el && !el.ended && !el.error && stepDown()) return;   // silence without an error: too slow rather than broken
    if (!navigator.onLine) { teardown(); return emit("reconnecting", { offline: true }); }   // the "online" event takes over
    if (retries >= RETRY_DELAYS.length) return fail();
    teardown(); emit("reconnecting");
    const t = token; timer = setTimeout(() => { if (t === token && wanted) connect("reconnecting"); }, RETRY_DELAYS[retries++]);
  }
  function fail() { wanted = false; teardown(); emit("error", { offline: !navigator.onLine }); }
  function settle(state) {
    clearTimeout(timer); clearTimeout(stallTimer); live = false; emit(state);
    if (state === "paused") unloadTimer = setTimeout(() => { if (!wanted) teardown(); }, UNLOAD_AFTER);
  }
  addEventListener("online", () => { if (wanted && !live && station) { retries = 0; connect("reconnecting"); } });

  function start(s, stream) {
    pinned = stream || null;   // a stream picked by hand is never swapped for another quality
    stutters = []; clearTimeout(upTimer); if (limitUntil > Date.now()) planStepUp();
    station = s; wanted = true; wasLive = false; retries = 0; idx = 0;
    attempts = buildAttempts(s, stream);
    connect();
  }
  return {
    play: start,
    /** Shows a station as ready without starting it. */
    cue(s) { station = s; attempts = buildAttempts(s); idx = 0; emit("idle"); },
    pause() {
      if (!wanted) return;
      wanted = false;
      if (live) { el.pause(); settle("paused"); } else { teardown(); emit("paused"); }
    },
    /** Always reconnects: continuing from the buffer would play the past, not the live broadcast. */
    resume() { if (station && !wanted) start(station, pinned); },
    toggle() { wanted ? this.pause() : this.resume(); },
    get active() { return wanted; },
    get station() { return station; },
    get stream() { return attempts[idx]?.stream; },
    /** "auto", "max" or "low" */
    setQuality(m) {
      const changed = m !== mode; mode = m; limitUntil = 0; limitFor = LIMIT_FOR;
      if (changed && station) { pinned = null; wanted ? start(station) : (attempts = buildAttempts(station), idx = 0); }
    },
    setVolume(v) { gain = v; applyVolume(); },
    setFade(v) { fade = v; applyVolume(); },
    setSound(name) {
      const was = sound; sound = SOUNDS[name] ? name : "off";
      if (chain) chain.setSound(SOUNDS[sound]);
      if ((was === "off") !== (sound === "off") && station) wanted ? start(station, pinned) : (attempts = buildAttempts(station, pinned), idx = 0);
    },
    /** Band levels 0..1 for the meter, or null when the sound is not processed and so cannot be measured. */
    bands(n) {
      if (!live || el !== fx) return null;
      const d = new Uint8Array(chain.meter.frequencyBinCount); chain.meter.getByteFrequencyData(d);
      const out = []; let from = 1;
      for (let i = 0; i < n; i++) { const to = Math.round(2 * (170 ** ((i + 1) / n))); let m = 0; for (let k = from; k < to; k++) m = Math.max(m, d[k]); out.push(m / 255); from = to; }
      return out;
    },
  };
}
