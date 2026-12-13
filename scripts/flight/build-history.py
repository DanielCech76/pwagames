"""Rebuild the offline flight sample and planning map. Manual only, Pillow + Shapely.
Usage: python scripts/flight/build-history.py /path/to/download-cache
"""
from pathlib import Path
import sys, gzip, hashlib, json, struct, urllib.request, math
from datetime import datetime, timezone
from PIL import Image
from shapely.geometry import shape, box
root = Path(__file__).resolve().parents[2]
src = root / 'module-src/letadlo'
cache = Path(sys.argv[1])
cache.mkdir(exist_ok=True, parents=True)

def get(file, url):
    path = cache / file
    if not path.exists():
        path.parent.mkdir(parents=True,exist_ok=True)
        with urllib.request.urlopen(url, timeout=60) as response:
            path.write_bytes(response.read())
    return path

def js(name, rows, credit):
    text = json.dumps(rows, separators=(',', ':'), ensure_ascii=False)
    (src / (name+'.js')).write_text('// '+credit+'\nexport default '+text+';\n', encoding='utf-8')

# Mapping of known registrations to UTC days. Both directions verified by callsign
# and airport proximity. Never infer a marketing number from a registration alone.
days = {'05':'48c226', '06':'4cac56', '09':'4cada4', '11':'48c135', '12':'48e9f4'}
bts, mla = (48.17,17.21), (35.85,14.48)
history = []
for day, hexid in days.items():
    path = get(day+'.json', f'https://globe.adsb.lol/globe_history/2026/12/{day}/traces/{hexid[-2:]}/trace_full_{hexid}.json')
    raw = path.read_bytes()
    data = json.loads(gzip.decompress(raw) if raw[:2]==b'\x1f\x8b' else raw)
    assert data['icao']==hexid
    for number, call, start, end in [('FR1529','RYR6LC',bts,mla),('FR1528','RYR82SZ',mla,bts)]:
        trace = data['trace']
        ids = [i for i,p in enumerate(trace) if ((p[8] or {}).get('flight') or '').strip()==call]
        airborne = [i for i in range(max(0,ids[0]-10),min(len(trace),ids[-1]+11)) if trace[i][3]!='ground' and (trace[i][4] or 0)>80]
        flight = trace[airborne[0]:airborne[-1]+2]
        assert math.dist(flight[0][1:3],start)<.05 and math.dist(flight[-1][1:3],end)<.05
        assert max(b[0]-a[0] for a,b in zip(flight,flight[1:]))<120
        date = datetime.fromtimestamp(data['timestamp']+flight[0][0],timezone.utc).date().isoformat()
        assert date=='2026-12-'+day
        # Keep the turns at both airports, thin out only close neighbours.
        points=[]
        for p in flight:
            if points and p != flight[-1] and math.dist(points[-1], p[1:3]) < .012:
                continue
            points.append([round(x,5) for x in p[1:3]])
        history.append(dict(number=number, date=date, call=call, reg=data['r'], hex=hexid,
                            duration=round(flight[-1][0]-flight[0][0]), path=points))
js('history-data',history,'Derived from adsb.lol, ODbL 1.0 https://opendatacommons.org/licenses/odbl/1-0/ • scripts/flight/build-history.py')

# One land layer with country boundaries, projected by the client.
natural = get('ne.geojson','https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson')
bounds = box(-12,23,46,63)
polys=[]
for f in json.loads(natural.read_bytes())['features']:
    geom=shape(f['geometry'])
    if geom.intersects(bounds):
        part = geom.intersection(bounds).simplify(.026)
        for g in getattr(part,'geoms',[part]):
            if g.geom_type=='Polygon' and g.area>.004:
                polys.append([[round(x,3),round(y,3)] for x,y in g.exterior.coords])
js('planning-land',polys,'Natural Earth 1:50m • simplified European country outlines (public domain)')

# On-demand wider fallback. Existing scene code addresses all DEMs in z6 units.
dest = root / 'flight-data/v1/mediterranean'
dest.mkdir(exist_ok=True)
mosaic = {k:Image.new('RGB',(768,768)) for k in ('dem','img')}
for x in range(16,19):
    for y in range(10,13):
        for kind, url in [('dem',f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/5/{x}/{y}.png'),
                          ('img',f'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/BlueMarble_ShadedRelief_Bathymetry/default/GoogleMapsCompatible_Level8/5/{y}/{x}.jpeg')]:
            tile = Image.open(get(f'tiles/{kind}-{x}-{y}',url)).convert('RGB')
            assert tile.size==(256,256)
            mosaic[kind].paste(tile,((x-16)*256,(y-10)*256))
mosaic['img'].save(dest/'surface.jpg',quality=87)
heights=[]
for j in range(385):
    for i in range(385):
        r,g,b=mosaic['dem'].getpixel((min(i*2,767),min(j*2,767)))
        heights.append(round(r*256+g+b/256-32768))
(dest/'terrain.bin').write_bytes(struct.pack('<'+'h'*len(heights),*heights))
meta=dict(name='Střední Evropa a Středomoří',zoom=6,x=32,y=20,tiles=6,n=385,step=4,imagery='NASA GIBS Blue Marble',terrain='Mapzen / AWS Terrain Tiles')
(dest/'region.json').write_text(json.dumps(meta))
files=[]
for f in ['region.json','terrain.bin','surface.jpg']:
    data=(dest/f).read_bytes()
    files.append(dict(path=f,size=len(data),sha256=hashlib.sha256(data).hexdigest()))
(dest/'manifest.json').write_text(json.dumps(dict(version=1,route=dest.name,files=files)))
