// Maps legacy tile URLs (/tile/{z}/{x}/{y}.png) to the most detailed style whose region covers the tile:
// the last matching region in layers.json (regions are listed from least to most detailed), else the world.
// layers.json is read on every request, so new regions and new builds are picked up without a restart.
import fs from 'fs';

const LAYERS = '/tiles-data/current/layers.json';

// lat returns the latitude of the top edge of tile row y at n tiles per side.
function lat(y, n) {
  const t = Math.PI * (1 - 2 * y / n);
  return Math.atan((Math.exp(t) - Math.exp(-t)) / 2) * 180 / Math.PI;
}

// target returns the cache URI for a legacy tile request, or '' when the URI isn't /tile/z/x/y.png.
function target(r) {
  const m = r.uri.match(/^\/tile\/(\d+)\/(\d+)\/(\d+)\.png$/);
  if (!m) {
    return '';
  }
  const z = Number(m[1]);
  const x = Number(m[2]);
  const y = Number(m[3]);
  const n = Math.pow(2, z);
  if (z > 22 || x >= n || y >= n) {
    return '';
  }
  const west = x / n * 360 - 180;
  const east = (x + 1) / n * 360 - 180;
  const north = lat(y, n);
  const south = lat(y + 1, n);

  let data;
  try {
    data = JSON.parse(fs.readFileSync(LAYERS, 'utf8'));
  } catch (e) {
    return '/styles/world/' + z + '/' + x + '/' + y + '.png';
  }
  let style = 'world';
  for (let i = 0; i < data.layers.length; i++) {
    const l = data.layers[i];
    if (l.id === 'world' || z < l.minZoom) {
      continue;
    }
    const b = l.bounds; // minLon, minLat, maxLon, maxLat
    if (west < b[2] && east > b[0] && south < b[3] && north > b[1]) {
      style = l.id;
    }
  }
  return '/styles/' + style + '/' + z + '/' + x + '/' + y + '.png?v=' + data.version;
}

export default { target };
