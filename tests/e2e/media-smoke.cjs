const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { silence } = require("./silence.cjs");

exports.checkMedia = async function checkMedia(library, evaluate) {
  const wav = path.join(library, "silence.wav");
  fs.writeFileSync(wav, silence(4));
  const extensions = ["wav"];
  if (process.env.ROCKSYNC_CODEC_MATRIX === "1") {
    for (const [ext, codec] of [
      ["flac", "flac"],
      ["mp3", "libmp3lame"],
      ["ogg", "vorbis"],
      ["opus", "libopus"],
      ["aac", "aac"],
      ["m4a", "aac"],
    ]) {
      execFileSync("ffmpeg", [
        "-nostdin",
        "-loglevel",
        "error",
        "-i",
        wav,
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        codec,
        "-strict",
        "experimental",
        path.join(library, "silence." + ext),
      ]);
      extensions.push(ext);
    }
  }
  fs.writeFileSync(path.join(library, "broken.mp3"), "bad");
  const generation = await evaluate("window.rocksync.scanLibrary().then(s => s.generationId)");
  const results = {};
  for (const name of [...extensions.map((ext) => "silence." + ext), "broken.mp3"]) {
    const result = await evaluate(`(async()=>{
 const el=new Audio();
 el.muted=true;
 el.volume=0.4;
 const source=await window.rocksync.audition(${JSON.stringify(generation)},${JSON.stringify(name)});
 if(!source.startsWith("rocksync-audio://track/"))throw new Error("Expected an opaque playback URL");
 return new Promise(resolve=>{
 const finish=value=>{clearTimeout(timer);el.pause();el.removeAttribute("src");el.load();resolve(value)};
 const timer=setTimeout(()=>finish("timeout"),8000);
 el.onerror=()=>finish("unsupported or corrupt");
 el.onplaying=()=>{el.onplaying=null;el.currentTime=1};
 el.onseeked=()=>finish(el.currentTime>=0.95&&el.volume===0.4&&el.duration>=3?"played and sought":"seek failed");
 el.src=source;
 el.play().catch(()=>finish("unsupported or corrupt"));
 });
 })()`);
    results[name] = result;
  }
  console.log("Packaged media results", results);
  for (const ext of extensions)
    if (!["aac", "m4a"].includes(ext)) assert.equal(results["silence." + ext], "played and sought");
  assert.equal(results["broken.mp3"], "unsupported or corrupt");
  await evaluate("window.rocksync.audition(" + JSON.stringify(generation) + ")");
  assert.deepEqual(new Uint8Array(fs.readFileSync(wav)), silence(4));
};
