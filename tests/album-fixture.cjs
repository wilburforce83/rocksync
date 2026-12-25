// FLAC STREAMINFO and Vorbis comments only. No recording or frame data.
exports.tagged = function tagged(
  artist,
  albumArtist = "",
  album = "Record",
  compilation = false,
  extra = [],
) {
  function field(data) {
    const bytes = Buffer.from(data);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(bytes.length);
    return Buffer.concat([size, bytes]);
  }
  const tags = ["ARTIST=" + artist, "ALBUM=" + album];
  if (albumArtist) tags.push("ALBUMARTIST=" + albumArtist);
  if (compilation) tags.push("COMPILATION=1");
  tags.push(...extra);
  const payload = Buffer.concat([
    field("fixture"),
    Buffer.from([tags.length, 0, 0, 0]),
    ...tags.map(field),
  ]);
  const header = Buffer.alloc(4);
  header[0] = 0x84;
  header.writeUIntBE(payload.length, 1, 3);
  const info = Buffer.alloc(34);
  info.writeUInt32BE(0x0ac442f0, 10);
  return Buffer.concat([Buffer.from("fLaC"), Buffer.from([0, 0, 0, 34]), info, header, payload]);
};
