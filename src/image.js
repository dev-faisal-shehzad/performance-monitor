// Downscales + re-encodes a screenshot to cut upload size. sharp is loaded
// lazily so a missing/broken native build degrades to the original bytes
// instead of killing the collector.
let _sharp;
let _tried = false;

async function getSharp(log) {
  if (_tried) return _sharp;
  _tried = true;
  try {
    _sharp = (await import("sharp")).default;
  } catch (err) {
    _sharp = null;
    log?.warn?.(`[image] sharp unavailable, screenshots stored uncompressed: ${err.message}`);
  }
  return _sharp;
}

// Returns { buffer, compressed }. Keeps whichever is smaller so a tiny screen
// never gets bigger. maxWidth caps resolution (aspect kept, never upscaled);
// quality is JPEG 1-100.
export async function compressScreenshot(buffer, { maxWidth = 1280, quality = 60 } = {}, log = console) {
  const sharp = await getSharp(log);
  if (!sharp) return { buffer, compressed: false };
  try {
    const out = await sharp(buffer)
      .resize({ width: maxWidth, withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    return out.length < buffer.length
      ? { buffer: out, compressed: true }
      : { buffer, compressed: false };
  } catch (err) {
    log?.error?.(`[image] compress failed, keeping original: ${err.message}`);
    return { buffer, compressed: false };
  }
}
