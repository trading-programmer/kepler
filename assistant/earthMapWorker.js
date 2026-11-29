// assistant/earthMapWorker.js — one map of the whole Earth (earthMapBuild.js), off the event loop: decoding five full
// disks, ten million projections and encoding a 2048 × 1024 PNG take a few seconds of CPU. Given the satellites' PNGs
// (workerData.images: { id, png }), it answers with the map's PNG and ends.
import { parentPort, workerData } from "node:worker_threads";
import { PNG } from "pngjs";
import { SATS, buildMap } from "./earthMapBuild.js";

const { images, width, height } = workerData;
const decoded = images.map(({ id, png }) => {
  const sat = SATS.find((s) => s.id === id);
  if (!sat) throw new Error(`no satellite ${id}`);
  const img = PNG.sync.read(Buffer.from(png));
  return { sat, width: img.width, height: img.height, data: img.data };
});
const map = new PNG({ width, height, colorType: 2, inputHasAlpha: true, deflateLevel: 9, filterType: 4 });
const px = buildMap(decoded, { width, height });
for (let i = 0; i < px.length; i++) if ((i & 3) !== 3) px[i] = Math.min(248, Math.round(px[i] / 8) * 8);
px.copy(map.data);
const out = PNG.sync.write(map, { colorType: 2, inputHasAlpha: true, deflateLevel: 9, filterType: 4 });
parentPort.postMessage(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
