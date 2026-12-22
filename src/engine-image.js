// Images: re-encode as JPEG (smaller quality / size) until it fits.
export async function compressImage(file, target, onProgress, ses) {
  const bmp = await createImageBitmap(file);
  let scale = Math.min(1, 8000 / Math.max(bmp.width, bmp.height));
  for (let round = 0; round < 8; round++) {
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const cv = new OffscreenCanvas(w, h);
    const ctx = cv.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    let lo = 0.55, hi = 0.93, best = null;
    const top = await cv.convertToBlob({ type: "image/jpeg", quality: hi });
    if (top.size <= target) best = top;
    else for (let i = 0; i < 5; i++) {
      const q = (lo + hi) / 2;
      const b = await cv.convertToBlob({ type: "image/jpeg", quality: q });
      if (b.size <= target) { best = b; lo = q; } else hi = q;
    }
    onProgress((round + 1) / 8);
    if (best) { ses.log("image ok", { w, h, size: best.size }); return new File([best], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: file.lastModified }); }
    scale *= 0.75;
  }
  throw new Error("image too large");
}
