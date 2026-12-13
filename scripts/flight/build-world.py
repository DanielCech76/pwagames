"""Optional data build: public-domain airport index, Natural Earth overview, NASA/AWS fallback and VIIRS atlas.
Usage: python scripts/flight/build-world.py /path/to/cache  (Pillow, Shapely)
"""
from pathlib import Path
import sys, subprocess, json, csv, hashlib, struct
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
from shapely.geometry import shape
root=Path(__file__).resolve().parents[2]
src=root/'module-src/letadlo'
cache=Path(sys.argv[1])
(cache/'earth').mkdir(parents=True,exist_ok=True)
def get(file,url):
    path=cache/file
    if not path.exists():
        tmp=path.with_suffix('.part')
        subprocess.run(['curl','-LsSf','--max-time','60','--retry','2',url,'-o',str(tmp)],check=True)
        tmp.rename(path)
    return path

def js(name, rows, info):
    (src/(name+'.js')).write_text('// '+info+'\nexport default '+json.dumps(rows,ensure_ascii=False,separators=(',',':'))+';\n',encoding='utf-8')
tz=json.loads(get('tzair.json','https://raw.githubusercontent.com/mwgg/Airports/master/airports.json').read_bytes())
(src/'vendor/LICENSE-airports.txt').write_bytes(get('tzlicense','https://raw.githubusercontent.com/mwgg/Airports/master/LICENSE').read_bytes().rstrip()+b'\n')
airports=[]
db=get('airports.csv','https://raw.githubusercontent.com/davidmegginson/ourairports-data/main/airports.csv')
for a in csv.DictReader(db.open(encoding='utf-8-sig')):
    if a['scheduled_service']!='yes' or len(a['iata_code'])!=3 or abs(float(a['latitude_deg']))>84:continue
    airports.append([a['iata_code'],a['icao_code'] or a['ident'],a['municipality'] or a['name'],a['iso_country'],round(float(a['longitude_deg']),5),round(float(a['latitude_deg']),5),round(int(a['elevation_ft'] or '0')*.3048),tz.get(a['icao_code'] or a['ident'],{}).get('tz')])
js('airports',sorted(airports),'OurAirports, public domain • scheduled airports with IATA codes. Time zones: mwgg/Airports MIT')
towns=get('cities.geojson','https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_populated_places.geojson')
cities=sorted((f['properties'] for f in json.loads(towns.read_bytes())['features']),key=lambda c:-c['POP_MAX'])
js('cities',[[c['NAME'],round(c['LONGITUDE'],4),round(c['LATITUDE'],4)] for c in cities if c['POP_MAX']>80000 or c['ADM0CAP']],'Natural Earth • populated places 1:50m (public domain)')
natural=get('ne.geojson','https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_admin_0_countries.geojson')
polys=[]
for f in json.loads(natural.read_bytes())['features']:
    geom=shape(f['geometry'])
    for g in getattr(geom,'geoms',[geom]):
        if g.geom_type!='Polygon' or g.area<.004:continue
        euro=g.intersects(__import__('shapely').box(-12,23,46,63))
        path=g.simplify(.026 if euro else .09)
        polys.append([[round(x,3),round(y,3)] for x,y in path.exterior.coords])
js('planning-land',polys,'Natural Earth 1:50m • simplified country outlines (public domain)')
dest=root/'flight-data/v1/world'
dest.mkdir(exist_ok=True)
def load(job):
    kind,z,x,y=job
    layer='BlueMarble_ShadedRelief_Bathymetry' if kind=='day' else 'VIIRS_CityLights_2012'
    url=f'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png' if kind=='dem' else f'https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/{layer}/default/GoogleMapsCompatible_Level8/{z}/{y}/{x}.jpeg'
    im=Image.open(get(f'earth/{kind}-{z}-{x}-{y}',url)).convert('RGB')
    assert im.size==(256,256)
    return x,y,im

with ThreadPoolExecutor(max_workers=6) as pool:
    for kind,z,x0,y0,w,h in [('lights',7,66,41,6,10),('day',3,0,0,8,8),('dem',3,0,0,8,8),('night',3,0,0,8,8)]:
        image=Image.new('RGB',(w*256,h*256))
        for x,y,tile in pool.map(load,[(kind,z,x,y) for y in range(y0,y0+h) for x in range(x0,x0+w)]):
            image.paste(tile,((x-x0)*256,(y-y0)*256))
        if kind=='day':image.save(dest/'surface.jpg',quality=84,optimize=True)
        elif kind=='dem':
            vals=[]
            for j in range(513):
                for i in range(513):
                    r,g,b=image.getpixel((min(i*4,2047),min(j*4,2047)))
                    vals.append(max(0,round(r*256+g+b/256-32768)))
            (dest/'terrain.bin').write_bytes(struct.pack('<'+'h'*len(vals),*vals))
        else:
            image.save(dest/(kind+'.webp'),quality=85,method=6)
        print(kind,'done',flush=True)
(dest/'region.json').write_text(json.dumps(dict(name='Svět',x=0,y=0,zoom=6,tiles=64,n=513,step=32,imagery='NASA GIBS Blue Marble',terrain='Mapzen / AWS Terrain Tiles')))
def manifest(files):
    return [dict(path=f,size=(dest/f).stat().st_size,sha256=hashlib.sha256((dest/f).read_bytes()).hexdigest()) for f in files]
(dest/'manifest.json').write_text(json.dumps(dict(version=1,route='world',files=manifest(['region.json','terrain.bin','surface.jpg']))))
js('light-layers',manifest(['lights.webp','night.webp']),'NASA GIBS VIIRS CityLights 2012 • z7 Europe and z3 world')
