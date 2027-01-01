/* ontario-tools-leaflet.js: puts the layers and lidar tools on a Leaflet 1.x map. Needs Leaflet and ontario-tools.js first. Gives window.OntarioMap.
   It draws and asks; buttons, panels, messages and saving are left to the app. Another map library needs its own version of this file; ontario-tools.js stays the same. */
(function(){ "use strict"; const O=window.OntarioTools;
function pane(map,name,z){ if(!map.getPane(name)){ map.createPane(name); map.getPane(name).style.zIndex=z; map.getPane(name).style.pointerEvents="none"; } return name; }
const say=(f,...a)=>{ if(f) f(...a); };

/* shaded ground: o = {opacity} */
function hillshade(o){ const T=L.TileLayer.extend({getTileUrl:c=>O.lidar.hillshadeUrl(c.x,c.y,c.z)}); return new T("",Object.assign({minZoom:11,maxZoom:22,maxNativeZoom:18,crossOrigin:true,zIndex:5,opacity:1,attribution:O.lidar.credit},o)); }

/* canvas tiles: asked for again while they are on the screen, dropped when they leave it. o.onState({left, all, failing}) says how the loading goes */
function canvasTiles(make,o){ const G=L.GridLayer.extend({ createTile(c,done){ const t=document.createElement("canvas"), s=t._sig={}; t.width=t.height=1; let told=false; O.lidar.tryTile(make,t,c,s,e=>{ if(!told){ told=true; done(e,t); } state(); }); setTimeout(state,0); return t; } });
  const l=new G(Object.assign({maxZoom:22,keepBuffer:1,updateWhenZooming:false,attribution:O.lidar.credit},o));
  const state=()=>{ const T=Object.values(l._tiles||{}).filter(t=>t.current&&t.el._sig), left=T.filter(t=>!t.el._sig.ok); say(o.onState,{left:left.length,all:T.length,failing:left.some(t=>t.el._sig.bad)}); };
  l.on("tileunload",e=>{ const s=e.tile._sig; if(s){ s.gone=true; (s.c||[]).forEach(a=>{ try{ a.abort(); }catch(x){} }); O.lidar.dropTiles(); } }); return l; }
/* tree height colours; the key is OntarioTools.lidar.heightBands. At zoom 14 buildings are still coloured: say "zoom in" there */
function treeHeights(o){ return canvasTiles(O.lidar.heightTile,Object.assign({minZoom:14,maxNativeZoom:18,zIndex:6,opacity:.8},o)); }
/* contour lines; l.setInterval(metres) draws them again without a download */
function contours(o){ const l=canvasTiles(O.lidar.contourTile,Object.assign({minZoom:14,zIndex:7},o)); if(o&&o.interval) O.lidar.setContourInterval(o.interval); l.setInterval=m=>{ O.lidar.setContourInterval(m); Object.values(l._tiles||{}).forEach(t=>O.lidar.redrawContours(t.el)); }; return l; }

/* one of OntarioTools.layers, following the map: const x = OntarioMap.follow(map, "wetland", {onState}); x.remove(); x.at(latlng) -> [[label, text], ...] or null.
   Asked for in squares of about 2 km and kept while the page is open, never closer out than o.minZoom (13; 15 for property lines) */
const CELL=.02;
function follow(map,key,o){ o=o||{}; const info=O.layers.list().find(x=>x.key===key); if(!info) throw new Error("no layer called "+key); pane(map,"ontario",350);
  const min=o.minZoom||(key==="parcel"?15:13), R=L.canvas({pane:"ontario",padding:.5}), G=L.layerGroup().addTo(map), got=new Map(), busy=new Set(); let off=false, bad=0, timer=0; const pics={};
  const keys=()=>{ const b=map.getBounds(), K=[]; for(let x=Math.floor(b.getWest()/CELL);x*CELL<b.getEast();x++) for(let y=Math.floor(b.getSouth()/CELL);y*CELL<b.getNorth();y++) K.push(x+","+y); return K; };
  const shown=()=>keys().filter(k=>got.has(k)).map(k=>got.get(k));
  /* the same shape comes back in every square it touches: once is enough. Conservation shapes are cut to their square, so all their pieces are kept */
  const merged=()=>{ const seen=new Set(), F=[]; shown().forEach(fc=>fc.features.forEach(f=>{ const p=f.properties||{}, id=f.clip?null:p.PARCEL||p.OGF_ID||p.OBJECTID||p.FID||JSON.stringify(f.geometry).slice(0,200); if(id!=null){ const k=(p.KIND||"")+id; if(seen.has(k)) return; seen.add(k); } F.push(f); })); return F; };
  const draw=()=>{ G.clearLayers(); if(off||map.getZoom()<min) return; const F=merged(), ca=info.source==="conservation authorities", st=f=>Object.assign({},O.layers.style(key,f),{pane:"ontario",renderer:R,interactive:false});
    L.geoJSON({type:"FeatureCollection",features:F},{pane:"ontario",renderer:R,interactive:false,style:f=>ca?Object.assign(st(f),{stroke:false}):st(f),pointToLayer:(f,ll)=>L.circleMarker(ll,Object.assign({radius:6},st(f)))}).addTo(G);
    if(ca&&F.length) L.polyline(O.layers.edges({features:F}),Object.assign(st(F[0]),{fill:false})).addTo(G);
    shown().forEach(fc=>O.layers.linePictures(fc).forEach(p=>{ if(pics[p.name]) return; const T=L.TileLayer.extend({getTileUrl(c){ return p.url(c.x,c.y,this._getZoomForUrl()); }}); pics[p.name]=new T("",{pane:"ontario",minZoom:15,maxZoom:22,maxNativeZoom:19,updateWhenIdle:true,bounds:p.bounds}).addTo(map); })); };
  const tell=()=>{ const S=shown(), cov={ok:[],no:[],none:false}; S.forEach(f=>{ if(f.cov) ["ok","no"].forEach(k=>f.cov[k].forEach(x=>{ if(!cov[k].includes(x)) cov[k].push(x); })); }); cov.none=!cov.ok.length&&!cov.no.length; const fc={features:[],cov:S.some(f=>f.cov)?cov:undefined};
    say(o.onState,{zoomIn:map.getZoom()<min,loading:busy.size,failing:bad>0,cut:S.some(f=>f.cut),count:merged().length,coverText:O.layers.coverText(key,fc),credits:O.layers.credits(key,fc),note:info.note}); };
  const run=()=>{ if(off) return; draw(); if(map.getZoom()>=min){ bad=0; keys().filter(k=>!got.has(k)&&!busy.has(k)).slice(0,24).forEach(async k=>{ busy.add(k); const [x,y]=k.split(",").map(Number); try{ got.set(k,await O.layers.fetch(key,[x*CELL,y*CELL,(x+1)*CELL,(y+1)*CELL])); }catch(e){ bad++; } busy.delete(k); if(!off){ draw(); tell(); } }); } tell(); };
  const soon=()=>{ clearTimeout(timer); timer=setTimeout(run,300); }; map.on("moveend",soon); run();
  const inRing=(p,r)=>{ let c=false; for(let i=0,j=r.length-1;i<r.length;j=i++) if((r[i][1]>p[1])!==(r[j][1]>p[1])&&p[0]<(r[j][0]-r[i][0])*(p[1]-r[i][1])/(r[j][1]-r[i][1])+r[i][0]) c=!c; return c; };
  return {key,info,refresh:run,features:merged,remove(){ off=true; clearTimeout(timer); map.off("moveend",soon); G.remove(); Object.values(pics).forEach(l=>l.remove()); },
    at(ll){ ll=L.latLng(ll); const p=[ll.lng,ll.lat], t=map.latLngToContainerPoint(ll), px=q=>map.latLngToContainerPoint([q[1],q[0]]), near=(a,b)=>{ const dx=b.x-a.x, dy=b.y-a.y, n=dx*dx+dy*dy, u=n?Math.max(0,Math.min(1,((t.x-a.x)*dx+(t.y-a.y)*dy)/n)):0; return Math.hypot(a.x+u*dx-t.x,a.y+u*dy-t.y); };
      let best=null, bd=14; const inside=[]; merged().forEach(f=>{ const g=f.geometry||{}, c=g.coordinates; if(/Polygon/.test(g.type)){ if((g.type==="Polygon"?[c]:c).some(pg=>inRing(p,pg[0])&&!pg.slice(1).some(h=>inRing(p,h)))) inside.push(f); }
        else if(/Point/.test(g.type)){ (g.type==="Point"?[c]:c).forEach(q=>{ const a=px(q), d=Math.hypot(a.x-t.x,a.y-t.y); if(d<=bd){ bd=d; best=f; } }); } else if(/Line/.test(g.type||"")) (g.type==="LineString"?[c]:c).forEach(l=>{ for(let i=1;i<l.length;i++){ const d=near(px(l[i-1]),px(l[i])); if(d<=bd){ bd=d; best=f; } } }); });
      if(info.manyAtOnePlace) return inside.length?O.layers.describeMany(key,inside):null; const f=inside[0]||best; return f?O.layers.describe(key,f.properties):null; } }; }

/* the line from OntarioTools.flow: blue on the ground, dashed orange through a bank (maybe a culvert), light blue where water would gather */
function flowLine(s){ const g=L.layerGroup(), P=s.line; if(s.pool) s.pool.cells.forEach(c=>L.circle(c,{radius:1.1,stroke:false,fillColor:"#46a0ff",fillOpacity:.5,interactive:false}).addTo(g));
  L.polyline(P.map(p=>p.at),{color:"#fff",weight:8,opacity:.85,interactive:false}).addTo(g); let run=[P[0].at], bank=false; const end=()=>{ if(run.length>1) L.polyline(run,Object.assign({color:bank?"#e06a00":"#0a6fe0",weight:4.5,interactive:false},bank?{dashArray:"6 7"}:{})).addTo(g); };
  for(let i=1;i<P.length;i++){ const b=P[i].kind==="bank"; if(b!==bank){ end(); run=[P[i-1].at]; bank=b; } run.push(P[i].at); } end();
  L.circleMarker(P[0].at,{radius:7,color:"#1c2b1e",weight:2,fillColor:"#ffd24a",fillOpacity:1,interactive:false}).addTo(g); L.circleMarker(P[P.length-1].at,{radius:6,color:"#fff",weight:2,fillColor:"#0a6fe0",fillOpacity:1,interactive:false}).addTo(g); return g; }

/* the points from OntarioTools.trees.find; o.onTap(tree) */
function treePoints(s,o){ const R=L.canvas({padding:.5}), K=O.trees.kinds; return L.layerGroup(s.T.filter(t=>!t.x).map(t=>{ const m=L.circleMarker([t.la,t.lo],{renderer:R,radius:5,weight:1.5,color:"#10240f",fillColor:K[t.k].colour,fillOpacity:1}); if(o&&o.onTap) m.on("click",()=>o.onTap(t)); return m; })); }

/* the land cover map of an area read with OntarioTools.canopy.full; l.redraw() while it is being read */
function landCover(m,o){ const C=O.canopy.classes, M=20037508.342789244, G=L.GridLayer.extend({ createTile(c){ const t=document.createElement("canvas"); t.width=t.height=256; const x=t.getContext("2d"), im=x.createImageData(256,256), k=2*M/Math.pow(2,c.z), x0=-M+c.x*k, y0=M-c.y*k; for(let j=0;j<256;j++) for(let i=0;i<256;i++){ const v=O.canopy.classAtXY(m,x0+(i+.5)*k/256,y0-(j+.5)*k/256); if(v&&v<7) im.data.set([...C[v].rgb,255],(j*256+i)*4); } x.putImageData(im,0,0); return t; } }); return new G(Object.assign({zIndex:6,opacity:.75,minZoom:10,maxZoom:22,maxNativeZoom:19,attribution:O.canopy.credits().join(" ")},o)); }

function photo(id){ const p=O.photos.find(x=>x.id===id)||O.photos[0]; return L.tileLayer(p.url,{maxZoom:22,maxNativeZoom:p.maxNativeZoom,bounds:p.bounds,crossOrigin:true,attribution:p.credit}); }
window.OntarioMap={hillshade,treeHeights,contours,follow,flowLine,treePoints,landCover,photo}; })();
