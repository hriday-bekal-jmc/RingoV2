import { describe, it, expect } from 'vitest';
import { inZone, myMapsKmlUrl, parseKml, zoneFromKml } from './housingZone';

/* Shape of a My Maps export: a square around 高知県庁 with a hole, plus a pin that must be ignored. */
const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>高知エリア</name>
<Folder><name>レイヤ</name>
<Placemark><name><![CDATA[近距離エリア]]></name><Polygon><outerBoundaryIs><LinearRing><tessellate>1</tessellate><coordinates>
  133.50,33.53,0 133.56,33.53,0 133.56,33.58,0 133.50,33.58,0 133.50,33.53,0
</coordinates></LinearRing></outerBoundaryIs>
<innerBoundaryIs><LinearRing><coordinates>133.52,33.54,0 133.53,33.54,0 133.53,33.55,0 133.52,33.55,0 133.52,33.54,0</coordinates></LinearRing></innerBoundaryIs>
</Polygon></Placemark>
<Placemark><name>会社</name><Point><coordinates>133.531,33.559,0</coordinates></Point></Placemark>
</Folder></Document></kml>`;

describe('housingZone', () => {
  const zone = parseKml(KML);

  it('reads polygons with name and holes, ignores pins', () => {
    expect(zone.polygons).toHaveLength(1);
    expect(zone.polygons[0].name).toBe('近距離エリア');
    expect(zone.polygons[0].outer).toHaveLength(5);
    expect(zone.polygons[0].holes).toHaveLength(1);
  });

  it('inside = near, outside = far, hole = far (lat, lng order)', () => {
    expect(inZone(zone, 33.559, 133.531)).toBe(true);   // 県庁 inside
    expect(inZone(zone, 33.574, 133.640)).toBe(false);  // 南国 outside (east)
    expect(inZone(zone, 33.545, 133.525)).toBe(false);  // inside the hole
    expect(inZone(zone, 133.531, 33.559)).toBe(false);  // swapped args must not pass
  });

  it('turns any My Maps link into the KML url, rejects others', () => {
    expect(myMapsKmlUrl('https://www.google.com/maps/d/edit?mid=1AbCdEfGhIjKlMnOp&usp=sharing'))
      .toBe('https://www.google.com/maps/d/kml?mid=1AbCdEfGhIjKlMnOp&forcekml=1');
    expect(myMapsKmlUrl('https://www.google.com/maps/d/u/0/viewer?mid=1AbCdEfGhIjKlMnOp&ll=1,2')).toContain('mid=1AbCdEfGhIjKlMnOp');
    expect(myMapsKmlUrl('https://evil.example/?mid=../../x')).toBeNull();
    expect(myMapsKmlUrl('not a url')).toBeNull();
  });

  it('a line drawn back to its start is an area; an open line is not (大阪 map style)', () => {
    const line = (pts: string) => `<kml><Placemark><name>ライン 3</name><LineString><tessellate>1</tessellate><coordinates>${pts}</coordinates></LineString></Placemark></kml>`;
    const closed = parseKml(line('135.48,34.69,0 135.51,34.69,0 135.51,34.71,0 135.48,34.71,0 135.48,34.69,0'));
    expect(closed.polygons).toHaveLength(1);
    expect(inZone(closed, 34.7005, 135.4941)).toBe(true);    // JPタワー大阪
    expect(parseKml(line('135.48,34.69,0 135.51,34.69,0 135.51,34.71,0 135.48,34.71,0')).polygons).toHaveLength(0);
  });

  it('refuses a map with no area', () => {
    expect(() => zoneFromKml('<kml><Placemark><Point><coordinates>1,2</coordinates></Point></Placemark></kml>')).toThrow();
  });
});
