// In-browser engine: WebCodecs via Mediabunny. Works in every Chromium browser, no install needed.
// Picks what THIS browser can encode (hardware first, software otherwise): H.264 → VP9 → AV1.
import {
  Input, Output, Conversion, BlobSource, ALL_FORMATS, BufferTarget, Quality,
  Mp4OutputFormat, WebMOutputFormat, Mp3OutputFormat, OggOutputFormat, canEncodeVideo, canEncodeAudio,
} from "mediabunny";
import { registerAacEncoder } from "@mediabunny/aac-encoder";
import { registerMp3Encoder } from "@mediabunny/mp3-encoder";
import { Cancelled } from "./bg.js";

export const webSupported = () => typeof VideoEncoder !== "undefined" && typeof VideoDecoder !== "undefined";
const baseName = (n) => n.replace(/\.[^.]+$/, "");
const even = (n) => Math.max(2, Math.round(n / 2) * 2);
const openInput = (file) => new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

async function pickAudioCodec(wanted, ses) {
  for (const c of wanted) {
    try {
      if (await canEncodeAudio(c)) return c;
      if (c === "aac") { registerAacEncoder(); if (await canEncodeAudio("aac")) { ses.log("aac via wasm"); return "aac"; } }
      if (c === "mp3") { registerMp3Encoder(); if (await canEncodeAudio("mp3")) { ses.log("mp3 via wasm"); return "mp3"; } }
    } catch (e) { ses.log("audio codec check failed", { c, e: String(e) }); }
  }
  return null;
}

export class Stalled extends Error { constructor() { super("stalled"); this.stalled = true; } }
const STALL_MS = 30000;

async function run(conv, onProgress, ctx) {
  if (!conv.isValid) {
    throw new Error("conversion invalid: " + JSON.stringify(conv.discardedTracks.map((d) => ({ t: d.track && d.track.type, r: d.reason }))));
  }
  ctx.cancel = () => conv.cancel().catch(() => {});
  let lastLog = 0, last = Date.now(), lastP = -1, stalled = false;
  conv.onProgress = (p) => {
    if (p !== lastP) { lastP = p; last = Date.now(); }
    onProgress(p);
    if (p - lastLog >= 0.1 || p === 0) { lastLog = p; ctx.ses && ctx.ses.log("progress", Math.round(p * 100)); }
  };
  const timer = setInterval(() => { if (Date.now() - last > STALL_MS) { stalled = true; clearInterval(timer); conv.cancel().catch(() => {}); } }, 2000);
  try { await conv.execute(); }
  catch (e) {
    if (stalled) throw new Stalled();
    if (ctx.cancelled || /cancel/i.test(String(e && e.name || e))) throw new Cancelled();
    throw e;
  } finally { clearInterval(timer); }
}

export async function probe(file) {
  const input = openInput(file);
  const [vt, at, dur] = await Promise.all([input.getPrimaryVideoTrack(), input.getPrimaryAudioTrack(), input.computeDuration()]);
  let fps = 30;
  if (vt) { try { fps = (await vt.computePacketStats(300)).averagePacketRate || 30; } catch {} }
  return { vt, at, dur, fps, w: vt && vt.displayWidth, h: vt && vt.displayHeight, vcodec: vt && vt.codec, acodec: at && at.codec };
}

export async function compressVideo(file, target, onProgress, ses, ctx) {
  const p = await probe(file);
  ses.log("probe", { dur: p.dur, w: p.w, h: p.h, fps: Math.round(p.fps), vcodec: p.vcodec, acodec: p.acodec });
  if (!p.vt) return compressAudio(file, target, onProgress, ses, ctx, p);
  if (!p.dur) throw new Error("unknown duration");

  const totalBps = (target * 8 * 0.96) / p.dur;
  let srcAbr = 0;
  if (p.at) { try { srcAbr = (await p.at.computePacketStats(300)).averageBitrate || 0; } catch {} }
  const rule = totalBps > 2.5e6 ? 96000 : totalBps > 1e6 ? 64000 : totalBps > 4e5 ? 48000 : 32000;
  // audio modes, best first: copy the AAC track as-is (lossless, instant) → re-encode (AAC, then native Opus)
  const modes = [];
  if (p.at) {
    if (p.acodec === "aac" && srcAbr && srcAbr <= totalBps * 0.25) modes.push("copy");
    modes.push("aac", "opus");
  } else modes.push("none");
  const abrOf = (m) => (m === "copy" ? srcAbr : m === "none" ? 0 : rule);
  const abr = abrOf(modes[0]);
  const vbr0 = Math.max(40000, totalBps - abr);
  const outFps = Math.min(30, Math.max(1, Math.round(p.fps)));
  const ladder = [...new Set([Math.min(p.h, 1080), ...[1080, 720, 540, 480, 360, 240, 180].filter((h) => h < p.h)])].sort((a, b) => b - a);
  let height = ladder[ladder.length - 1];
  for (const h of ladder) if (vbr0 / (((p.w * h) / p.h) * h * outFps) >= 0.06) { height = h; break; }
  let width = even((p.w * height) / p.h);
  height = even(height);

  // codec: first one this browser can really encode at this size/bitrate
  let vcodec = null;
  for (const c of ["avc", "vp9", "av1"]) {
    try {
      const ok = await canEncodeVideo(c, { width, height, quality: new Quality({ bitrate: Math.round(vbr0), bitrateMode: "constant" }), frameRate: outFps });
      ses.log("canEncodeVideo", { c, ok });
      if (ok) { vcodec = c; break; }
    } catch (e) { ses.log("canEncodeVideo threw", { c, e: String(e && e.message || e) }); }
  }
  if (!vcodec) throw new Error("no video encoder available in this browser");
  const mp4 = vcodec === "avc";
  if (!mp4 && p.at) modes.splice(0, modes.length, "opus");
  ses.log("plan", { vcodec, modes, width, height, outFps, vbr0, abr, srcAbr });

  let factor = 0.96, lastSize = 0, attempt = 0, modeIdx = 0;

  // Pilot: software encoders overshoot low bitrates and have a floor. Encode a short slice first (up to 4×) and
  // calibrate bitrate – or drop one resolution step – so the full pass usually succeeds on the first try.
  if (p.dur > 40) {
    for (let i = 0; i < 4; i++) {
      try {
        const winDur = Math.min(8, p.dur * 0.06), start = p.dur * 0.4, vbr = Math.round(vbr0 * factor);
        const input = openInput(file);
        const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(), target: new BufferTarget() });
        const conv = await Conversion.init({
          input, output, trim: { start, end: start + winDur },
          video: { codec: vcodec, height: height !== even(p.h) ? height : undefined, fit: "contain", frameRate: outFps, forceTranscode: true,
            quality: new Quality({ bitrate: vbr, bitrateMode: "constant" }), hardwareAcceleration: "no-preference" },
          audio: { discard: true },
        });
        await run(conv, (x) => onProgress((x * 0.06) / 4), ctx);
        const ratio = output.target.buffer.byteLength / ((vbr * winDur) / 8);
        ses.log("pilot", { i, height, vbr, ratio: +ratio.toFixed(2) });
        if (ratio <= 1.12 && ratio >= 0.6) { if (ratio < 0.85) factor = Math.min(1.05, (factor / ratio) * 0.97); break; }
        const nf = Math.min(1.05, Math.max(0.2, (factor / ratio) * 0.97));
        const lower = ladder.filter((h) => h < height)[0];
        if (ratio > 1.12 && nf < 0.55 && lower) { height = even(lower); width = even((p.w * height) / p.h); factor = 0.95; ses.log("pilot: lower resolution", { height }); }
        else factor = nf;
      } catch (e) {
        if (e && (e.cancelled || e.stalled)) throw e;
        ses.log("pilot failed", String((e && e.message) || e));
        break;
      }
    }
  }

  while (attempt < 4 && modeIdx < modes.length) {
    attempt++;
    const mode = modes[modeIdx];
    let audio;
    if (mode === "none") audio = { discard: true };
    else if (mode === "copy") audio = {};
    else {
      const acodec = await pickAudioCodec([mode], ses);
      if (!acodec) { modeIdx++; attempt--; continue; }
      audio = { codec: acodec, bitrate: rule, numberOfChannels: rule <= 48000 ? 1 : undefined, forceTranscode: true };
    }
    const vbr = Math.round(vbr0 * factor);
    const input = openInput(file);
    const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: "in-memory" }) : new WebMOutputFormat(), target: new BufferTarget() });
    const conv = await Conversion.init({
      input, output,
      video: { codec: vcodec, height: height !== even(p.h) ? height : undefined, fit: "contain", frameRate: outFps, forceTranscode: true,
        quality: new Quality({ bitrate: vbr, bitrateMode: "constant" }), hardwareAcceleration: "no-preference" },
      audio,
    });
    ses.log("attempt", { attempt, vbr, mode });
    try { await run(conv, (x) => onProgress((attempt - 1 + x) / 4), ctx); }
    catch (e) {
      if (e && e.stalled) { ses.log("stalled – switching audio mode", { mode }); modeIdx++; attempt--; continue; }
      throw e;
    }
    const buf = output.target.buffer;
    lastSize = buf.byteLength;
    ses.log("attempt done", { attempt, size: lastSize });
    if (lastSize <= target) {
      return new File([buf], baseName(file.name) + (mp4 ? ".mp4" : ".webm"), { type: mp4 ? "video/mp4" : "video/webm", lastModified: file.lastModified });
    }
    factor *= (target / lastSize) * 0.93;
  }
  throw new Error("could not reach target size, last=" + lastSize);
}

export async function compressAudio(file, target, onProgress, ses, ctx, pre) {
  const p = pre || (await probe(file));
  if (!p.at) throw new Error("no audio track");
  const budget = (target * 8 * 0.97) / p.dur;
  const br = [192000, 160000, 128000, 96000, 64000, 48000, 32000, 24000, 16000].find((b) => b <= budget);
  if (!br) throw new Error("audio too long for target size");
  const codec = await pickAudioCodec(["mp3", "opus"], ses);
  if (!codec) throw new Error("no audio encoder available");
  const mp3 = codec === "mp3";
  const input = openInput(file);
  const output = new Output({ format: mp3 ? new Mp3OutputFormat() : new OggOutputFormat(), target: new BufferTarget() });
  const conv = await Conversion.init({
    input, output, video: { discard: true },
    audio: { codec, bitrate: br, numberOfChannels: br >= 96000 ? 2 : 1, sampleRate: br >= 48000 ? 44100 : br >= 24000 ? 22050 : 16000, forceTranscode: true },
  });
  ses.log("audio plan", { codec, br });
  await run(conv, onProgress, ctx);
  const buf = output.target.buffer;
  if (buf.byteLength > target) throw new Error("audio still too large");
  return new File([buf], baseName(file.name) + (mp3 ? ".mp3" : ".ogg"), { type: mp3 ? "audio/mpeg" : "audio/ogg", lastModified: file.lastModified });
}
