// Optional "turbo helper": local ffmpeg service (GPU encoders). Used automatically when it is running.
import { bg, sleep, Cancelled } from "./bg.js";

const CHUNK = 8 * 1024 * 1024;
const b64of = (blob) => new Promise((res, rej) => {
  const fr = new FileReader();
  fr.onload = () => res(fr.result.slice(fr.result.indexOf(",") + 1));
  fr.onerror = () => rej(fr.error);
  fr.readAsDataURL(blob);
});

let cache = { at: 0, v: null };
export async function helperInfo() {
  if (Date.now() - cache.at < 15000) return cache.v;
  let v = null;
  try { v = await Promise.race([bg({ op: "ping" }), sleep(1500).then(() => { throw new Error("timeout"); })]); } catch {}
  cache = { at: Date.now(), v: v && v.ok ? v : null };
  return cache.v;
}

export async function compressViaHelper(file, kind, target, onProgress, ses, ctx) {
  const id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/[^A-Za-z0-9_-]/g, "");
  ctx.cancel = () => bg({ op: "drop", id }).catch(() => {});
  try {
    for (let off = 0; off < file.size; off += CHUNK) {
      if (ctx.cancelled) throw new Cancelled();
      await bg({ op: "put", id, b64: await b64of(file.slice(off, off + CHUNK)) });
      onProgress(Math.min(1, (off + CHUNK) / file.size) * 0.1);
    }
    await bg({ op: "run", id, kind, name: file.name, target });
    let st, lastP = -1, lastChange = Date.now(), fails = 0;
    for (;;) {
      await sleep(600);
      if (ctx.cancelled) throw new Cancelled();
      try { st = await bg({ op: "status", id }); fails = 0; } catch (e) { if (++fails >= 5) throw e; continue; }
      if (st.state === "error") throw new Error(st.message);
      if (st.progress !== lastP) { lastP = st.progress; lastChange = Date.now(); }
      if (Date.now() - lastChange > 180000) throw new Error("stalled");
      onProgress(0.1 + st.progress * 0.9);
      if (st.state === "done") break;
    }
    ses.log("helper done", { msg: st.message, size: st.out_size });
    const parts = [];
    for (let off = 0; off < st.out_size; off += 16 * 1024 * 1024) {
      const { b64 } = await bg({ op: "get", id, offset: off, len: Math.min(16 * 1024 * 1024, st.out_size - off) });
      const bin = atob(b64), u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      parts.push(u8);
    }
    return new File(parts, st.out_name, { type: st.out_type, lastModified: file.lastModified });
  } finally {
    bg({ op: "drop", id }).catch(() => {});
  }
}
