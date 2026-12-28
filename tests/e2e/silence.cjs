// Two seconds of generated silence. No recording or external source.
exports.silence = function silence(seconds = 2) {
  const bytes = 8000 * seconds;
  const b = new Uint8Array(44 + bytes);
  const v = new DataView(b.buffer);
  function label(at, text) {
    Array.from(text).forEach((c, i) => (b[at + i] = c.charCodeAt(0)));
  }
  label(0, "RIFF");
  v.setUint32(4, bytes + 36, true);
  label(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  label(36, "data");
  v.setUint32(40, bytes, true);
  b.fill(128, 44);
  return b;
};
