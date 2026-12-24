import { contract } from '@app/test/contract';
import { matchTraceFields, readTraceFile, traceItems } from '@app/lib/io/trace-import';

const point = (day: number, min: number) =>
  `<trkpt lat="48.${min}" lon="2"><ele>100</ele><time>2026-12-0${day}T08:${min}:00Z</time></trkpt>`;
const gpx = (day: number) =>
  new TextEncoder().encode(`<gpx><trk><trkseg>${point(day, 10)}${point(day, 20)}</trkseg></trk></gpx>`);

contract({
  id: 'trace',
  fields: [{ name: 'Distance', unit: 'km' }],
  async read(store, tileId, more) {
    const files = await Promise.all([1, 2, ...(more ? [3] : [])].map((d) => readTraceFile(`${d}.gpx`, gpx(d), 0)));
    store.importTraces(tileId, await traceItems(tileId, files, matchTraceFields(store.listFields(tileId)), false));
  },
});
