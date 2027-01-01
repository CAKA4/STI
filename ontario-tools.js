/* ontario-tools.js: Ontario map layers and lidar tools, for use in another app. Start with README.md.
   Made from the FRI Plot Card, version 686, with its comments taken out; the rules inside were tested as they stand, so change the app round them, not them.
   Plain script: gives window.OntarioTools (or module.exports). Needs no library. Do NOT minify or bundle it: part of it is sent to a worker as text, by name. */
(function(root,make){ const o=make(); if(typeof module==="object"&&module.exports) module.exports=o; else root.OntarioTools=o; })(typeof self!=="undefined"?self:globalThis,function(){ "use strict";
const STORE=(()=>{ try{ return typeof localStorage!=="undefined"?localStorage:null; }catch(e){ return null; } })();
const TERR={conInt:1};
let _pblPicBad=false;
/* one request: a time limit, three tries. job.stop = true gives up */
async function lidAsk_(url,kind,job){ let err=null;
  for(let k=0;k<3;k++){ if(job&&(job.stop||(job.mu&&job.mu.stop))) throw new Error("closed"); const c=new AbortController(), t=setTimeout(()=>c.abort(),_lidWait);
    try{ const r=await fetch(url,{signal:c.signal}); if(!r.ok) throw new Error("status "+r.status); const v=kind==="json"?await r.json():await r.arrayBuffer(); if(kind==="json"&&v&&v.error) throw new Error("fault"); if(kind!=="json"&&v.byteLength<kind) throw new Error("fault"); return v; }
    catch(e){ err=e; } finally{ clearTimeout(t); } if(k<2) await new Promise(z=>setTimeout(z,600*(k+1))); }
  throw err; }
function tptReadme_(s){ const L=[["Tree points",s.name+", "+T_COUNT(s)+" points, made "+s.made+" from the province's lidar"+(s.year?", flown in "+s.year:"")+". Not checked in the field."],["Small trees",TPT_SMALL],["Diameter",TPT_DIA],["DBH","Only a diameter someone measured. DBH_EST is the estimate, DBH_LOW and DBH_HIGH its limits for about 2 trees in 3."],["ADDRESS",(s.adr||"")+" It does not say who owns the tree."],["Credits",(s.credits||[LIO_ATTRIB]).join(" ")]]; return {name:"READ ME.txt",data:new TextEncoder().encode("\ufeff"+L.map(r=>r[0]+"\r\n   "+r[1]).join("\r\n\r\n")+"\r\n")}; }
const T_COUNT=s=>tptOut_(s).length;
function pad(n){ return String(n).padStart(2,"0"); }
function nowStr(){ const d=new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
const DBF_ENC_=new TextEncoder();
function dbfCell_(v,len,type){
  let b=DBF_ENC_.encode(v==null?"":String(v));
  if(b.length>len){ let cut=len; while(cut>0 && (b[cut]&0xC0)===0x80) cut--; b=b.subarray(0,cut); }
  const out=new Uint8Array(len).fill(0x20);
  out.set(b, type==="N" ? len-b.length : 0);
  return out;
}
function buildDbf_(fields,records){ if(!Array.isArray(records[0])) records=[records];
  const headerLen=32+32*fields.length+1,recLen=1+fields.reduce((a,f)=>a+f.len,0),total=headerLen+records.length*recLen+1;
  const buf=new ArrayBuffer(total),dv=new DataView(buf),u=new Uint8Array(buf); u[0]=0x03; const d=new Date(); u[1]=d.getFullYear()-1900; u[2]=d.getMonth()+1; u[3]=d.getDate();
  dv.setInt32(4,records.length,true); dv.setInt16(8,headerLen,true); dv.setInt16(10,recLen,true);
  let o=32; fields.forEach(f=>{ for(let i=0;i<f.name.length&&i<11;i++) u[o+i]=f.name.charCodeAt(i)&0x7f; u[o+11]=f.type.charCodeAt(0); u[o+16]=f.len; u[o+17]=f.dec||0; o+=32; });
  u[o++]=0x0D;
  records.forEach(rec=>{ u[o++]=0x20; fields.forEach((f,i)=>{ u.set(dbfCell_(rec[i],f.len,f.type),o); o+=f.len; }); });
  u[o]=0x1A; return u; }
const CPG_UTF8="UTF-8";
const _CRC=(()=>{ let t=[]; for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; t[n]=c>>>0; } return t; })();
function crc32_(u){ let c=0xFFFFFFFF; for(let i=0;i<u.length;i++) c=_CRC[(c^u[i])&0xFF]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }
function zipStore_(files){ const enc=new TextEncoder(),parts=[],cen=[]; let off=0;
  files.forEach(f=>{ const nm=enc.encode(f.name),data=f.data,crc=crc32_(data),lh=new ArrayBuffer(30),dv=new DataView(lh);
    dv.setUint32(0,0x04034b50,true); dv.setUint16(4,20,true); dv.setUint16(10,0,true); dv.setUint16(12,0x21,true); dv.setUint32(14,crc,true); dv.setUint32(18,data.length,true); dv.setUint32(22,data.length,true); dv.setUint16(26,nm.length,true);
    parts.push(new Uint8Array(lh),nm,data);
    const ch=new ArrayBuffer(46),cv=new DataView(ch); cv.setUint32(0,0x02014b50,true); cv.setUint16(4,20,true); cv.setUint16(6,20,true); cv.setUint16(12,0,true); cv.setUint16(14,0x21,true); cv.setUint32(16,crc,true); cv.setUint32(20,data.length,true); cv.setUint32(24,data.length,true); cv.setUint16(28,nm.length,true); cv.setUint32(42,off,true);
    cen.push(new Uint8Array(ch),nm); off+=30+nm.length+data.length; });
  let cs=0; cen.forEach(u=>cs+=u.length); const eo=new ArrayBuffer(22),ev=new DataView(eo);
  ev.setUint32(0,0x06054b50,true); ev.setUint16(8,files.length,true); ev.setUint16(10,files.length,true); ev.setUint32(12,cs,true); ev.setUint32(16,off,true);
  const all=parts.concat(cen,[new Uint8Array(eo)]); let len=0; all.forEach(u=>len+=u.length); const out=new Uint8Array(len); let p=0; all.forEach(u=>{ out.set(u,p); p+=u.length; }); return out; }
function pointInRing_(lat,lon,pts){ let inside=false; for(let i=0,j=pts.length-1;i<pts.length;j=i++){ const yi=pts[i][0],xi=pts[i][1],yj=pts[j][0],xj=pts[j][1];
  if(((yi>lat)!==(yj>lat)) && (lon < (xj-xi)*(lat-yi)/(yj-yi)+xi)) inside=!inside; } return inside; }
const LIO_BASE="https://ws.lioservices.lrc.gov.on.ca/arcgis2/rest/services/LIO_OPEN_DATA/";
const LIO_ATTRIB="Contains information licensed under the Open Government Licence – Ontario.";
const GE_BASE_="https://services2.arcgis.com/zVN3OC2fz0Sgv7ip/arcgis/rest/services/", GE_CREDIT_="Geology: Ontario Geological Survey, © King's Printer for Ontario.";
function geIs_(k){ return ["surf","bedrock","karst","cave","physio","landform"].indexOf(k)>=0; }
const LIO_LAYERS=[
  {k:"lots",      label:"Lots & concessions", svc:"LIO_Open06", id:2,  name:"Lot Fabric Improved",       fields:"OGF_ID,LOT_IDENT,CONCESSION_IDENT,GEOGRAPHIC_TOWNSHIP_NAME", on:true},
  {k:"parcel",    label:"Property boundaries", src:"pf", on:false, opt:true, lazy:true},
  {k:"roads",     label:"Roads",              svc:"LIO_Open09", id:0,  name:"ORN Road Net Element",      fields:"OGF_ID,ROAD_ELEMENT_TYPE", on:true},
  {k:"water",     label:"Watercourses",       svc:"LIO_Open01", id:26, name:"OHN Watercourse",           fields:"OGF_ID,WATERCOURSE_TYPE,OFFICIAL_NAME_LABEL,PERMANENCY", on:true},
  {k:"waterbody", label:"Water bodies",       svc:"LIO_Open01", id:25, name:"OHN Waterbody",             fields:"OGF_ID,WATERBODY_TYPE,OFFICIAL_NAME_LABEL,PERMANENCY", on:true},
  {k:"wetland",   label:"Wetlands",           svc:"LIO_Open01", id:15, name:"Wetland With Significance", fields:"OGF_ID,WETLAND_TYPE,WETLAND_SIGNIFICANCE,EVALUATED_WETLAND_NAME", on:true},
  {k:"contour",   label:"Contours",           svc:"LIO_Open01", id:29, name:"Contour",                   fields:"OGF_ID,ELEVATION", off:0.00002, on:false},
  {k:"building",  label:"Buildings",          svc:"LIO_Open01", id:34, name:"Building To Scale",         fields:"OGF_ID,BUILDING_TYPE", on:false},
  {k:"woodland",  label:"Woodland",           svc:"LIO_Open07", id:29, name:"Wooded Area",               fields:"OGF_ID,WOODED_AREA_TYPE", off:0.00002, on:false, opt:true},
  {k:"soils",     grp:"Land, soils & ecology", label:"Soils",                svc:"LIO_Open05", id:9,  name:"Soil Survey Complex",       fields:"OGF_ID,SOIL_NAME1,DRAINAGE1,PERCENT1,SOIL_NAME2,PERCENT2,SOIL_NAME3,PERCENT3", off:0.00002, on:false, opt:true, lazy:true},
  {k:"physio",    label:"Physiographic regions",   url:"https://services2.arcgis.com/zVN3OC2fz0Sgv7ip/arcgis/rest/services/Physiography_of_Southern_Ontario__MRD228_/FeatureServer/2", fields:"*", off:0.0002, on:false, opt:true, lazy:true},
  {k:"landform",  label:"Physiographic landforms", url:"https://services2.arcgis.com/zVN3OC2fz0Sgv7ip/arcgis/rest/services/Physiography_of_Southern_Ontario__MRD228_/FeatureServer/3", fields:"*", off:0.0001, on:false, opt:true, lazy:true},
  {k:"ecodist",   label:"Ecodistricts",            svc:"LIO_Open03", id:15, name:"Ecodistrict", fields:"OGF_ID,ECODISTRICT_NAME,ECODISTRICT_CODE,ECOREGION_NAME,ECOREGION_CODE", off:0.0005, on:false, opt:true, lazy:true, lbl:["ECODISTRICT_CODE","ECODISTRICT_NAME"]},
  {k:"watershed", label:"Watersheds (quaternary)", svc:"LIO_Open04", id:1,  name:"OWB Quaternary Watersheds", fields:"OGF_ID,WATERSHED_NAME,WATERSHED_CODE", off:0.0003, on:false, opt:true, lazy:true, lbl:["WATERSHED_NAME"]},
  {k:"ansi",      grp:"Natural heritage & planning", label:"ANSIs (natural & scientific interest)", svc:"LIO_Open05", id:3, name:"ANSI", fields:"OGF_ID,ANSI_NAME,CLASS_SUBTYPE,ANSI_SIGNIFICANCE", off:0.00005, on:false, opt:true, lazy:true, lbl:["ANSI_NAME"]},
  {k:"nhs",       label:"Natural heritage system",  svc:"LIO_Open06", id:22, name:"Natural Heritage System Area", fields:"OGF_ID,AREA_TYPE,AREA_NAME,ENABLING_PLAN", off:0.0001, on:false, opt:true, lazy:true, lbl:["AREA_NAME","AREA_TYPE"]},
  {k:"orm",       label:"Oak Ridges Moraine (Natural Core, Linkage…)", svc:"LIO_Open06", id:28, name:"ORM Land Use Designation", fields:"OGF_ID,LAND_USE_DESIGNATION", off:0.0001, on:false, opt:true, lazy:true, lbl:["LAND_USE_DESIGNATION"]},
  {k:"greenbelt", label:"Greenbelt designation",    svc:"LIO_Open06", id:15, name:"Greenbelt Designation", fields:"OGF_ID,DESIGNATION", off:0.0001, on:false, opt:true, lazy:true, lbl:["DESIGNATION"]},
  {k:"nep",       label:"Niagara Escarpment Plan",  svc:"LIO_Open06", id:26, name:"Niagara Escarpment Plan Designation", fields:"OGF_ID,DESIGNATION", off:0.0001, on:false, opt:true, lazy:true, lbl:["DESIGNATION"]},
  {k:"ppark",     label:"Provincial parks",         svc:"LIO_Open03", id:4,  name:"Provincial Park Regulated", fields:"OGF_ID,PROTECTED_AREA_NAME_ENG,PROVINCIAL_PARK_CLASS_ENG", off:0.0001, on:false, opt:true, lazy:true, lbl:["PROTECTED_AREA_NAME_ENG"]},
  {k:"cres",      label:"Conservation reserves",    svc:"LIO_Open03", id:2,  name:"Conservation Reserve Regulated", fields:"OGF_ID,PROTECTED_AREA_NAME_ENG", off:0.0001, on:false, opt:true, lazy:true, lbl:["PROTECTED_AREA_NAME_ENG"]},
  {k:"ca",        label:"Conservation authority",   svc:"LIO_Open03", id:11, name:"Conservation Authority Admin Area", fields:"OGF_ID,COMMON_NAME,LEGAL_NAME", off:0.0005, on:false, opt:true, lazy:true, lbl:["COMMON_NAME","LEGAL_NAME"]},
  {k:"deer",      sec:"fw", label:"Deer wintering areas",     svc:"LIO_Open10", id:10, name:"Wildlife Values Area", where:"HABITAT_CLASS='Overwintering' AND WILDLIFE_ACTIVITY_TYPE LIKE 'White-tailed%'", fields:"OGF_ID,WILDLIFE_ACTIVITY_TYPE,HABITAT_QUALIFICATION,HABITAT_RANK,GENERAL_COMMENTS,LOCATION_ACCURACY,VERIFICATION_STATUS_FLG,VERIFICATION_STATUS_DATE", off:0.00005, on:false, opt:true, lazy:true},
  {k:"insect",    sec:"fw", many:1, label:"Insect damage, by year",  svc:"LIO_Open07", id:19, name:"Forest Insect Damage Event", fields:"OGF_ID,FOREST_INSECT_NAME,YEAR_OF_EVENT,FOREST_DAMAGE_RANKING,LOCATION_ACCURACY", off:0.0001, on:false, opt:true, lazy:true},
  {k:"disease",   sec:"fw", many:1, label:"Disease damage, by year", svc:"LIO_Open07", id:17, name:"Forest Disease Damage Event", fields:"OGF_ID,FOREST_DISEASE_NAME,YEAR_OF_EVENT,FOREST_DAMAGE_RANKING,LOCATION_ACCURACY", off:0.0001, on:false, opt:true, lazy:true},
  {k:"colony",    sec:"fw", label:"Heron and other colonies, waterfowl areas", svc:"LIO_Open10", id:10, name:"Wildlife Values Area", where:"WILDLIFE_ACTIVITY_TYPE LIKE '%Colony%' OR WILDLIFE_ACTIVITY_TYPE LIKE 'Waterfowl%'", fields:"OGF_ID,WILDLIFE_ACTIVITY_TYPE,HABITAT_QUALIFICATION,LOCATION_ACCURACY,VERIFICATION_STATUS_FLG,VERIFICATION_STATUS_DATE", off:0.00005, on:false, opt:true, lazy:true},
  {k:"raptor",    sec:"fw", label:"Hawk, osprey, eagle and owl nests", svc:"LIO_Open10", id:4, name:"Wildlife Values Site", where:["Hawk","Osprey","Eagle","Owl","Goshawk","Falcon","Merlin","Kestrel","Harrier","Raptor","Vulture"].map(x=>"WILDLIFE_ACTIVITY_TYPE LIKE '%"+x+"%'").join(" OR "), fields:"OGF_ID,WILDLIFE_ACTIVITY_TYPE,HABITAT_QUALIFICATION,LOCATION_ACCURACY,VERIFICATION_STATUS_FLG,VERIFICATION_STATUS_DATE", on:false, opt:true, lazy:true},
  {k:"sar",       sec:"fw", label:"Species at risk squares (1 km)", svc:"LIO_Open07", id:25, name:"Provincially Tracked Species 1km Grid", fields:"OGF_ID,MGRS_NAD83_IDENT", on:false, opt:true, lazy:true},
  {k:"pwzone",    sec:"fw", label:"White pine breeding zones", svc:"LIO_Open07", id:18, name:"Forest Genetics Zone", where:"ZONE_UNIT_SPECIES='Pw'", fields:"OGF_ID,ZONE_UNIT_IDENT,ZONE_SET_DESCR", off:0.0005, on:false, opt:true, lazy:true, lbl:["ZONE_UNIT_IDENT"]},
  {k:"fires",     sec:"fw", many:1, label:"Past forest fires", svc:"LIO_Open09", id:28, name:"Fire Disturbance Area", fields:"OGF_ID,FIRE_YEAR,FIRE_GENERAL_CAUSE_CODE,FIRE_FINAL_SIZE", off:0.0001, on:false, opt:true, lazy:true},
  {k:"stream",    sec:"wa", label:"Streams by temperature, with fish", svc:"LIO_Open07", id:1, name:"ARA Water Line Segment", fields:"OGF_ID,OFFICIAL_WATERBODY_NAME,THERMAL_REGIME,FISH_SPECIES_SUMMARY", off:0.00002, on:false, opt:true, lazy:true},
  {k:"tile",      sec:"wa", label:"Tile drainage", svc:"LIO_Open01", id:11, name:"Tile Drainage Area", fields:"OGF_ID,TILE_SYSTEM_TYPE,YEAR_OF_INSTALLATION", off:0.00005, on:false, opt:true, lazy:true},
  {k:"cdrain",    sec:"wa", label:"Constructed drains", svc:"LIO_Open01", id:7, name:"Constructed Drain", fields:"OGF_ID,OFFICIAL_NAME,LEGAL_STATUS,DRAIN_TYPE,DRAIN_PERMANENCY", off:0.00002, on:false, opt:true, lazy:true},
  {k:"trail",     sec:"la", label:"Trails", svc:"LIO_Open04", id:19, name:"OTN Trail Segment", fields:"OGF_ID,TRAIL_NAME,TRAIL_ASSOCIATION,PERMITTED_USES,ON_ROAD_FLG", off:0.00002, on:false, opt:true, lazy:true},
  {k:"util",      sec:"la", label:"Hydro lines and pipelines", svc:"LIO_Open05", id:11, name:"Utility Line", fields:"OGF_ID,CLASS_SUBTYPE,LOCATION_ACCURACY", on:false, opt:true, lazy:true},
  {k:"pits",      sec:"la", label:"Pits and quarries", parts:[{svc:"LIO_Open05",id:17,name:"Aggregate Site Authorized Active"},{svc:"LIO_Open05",id:16,name:"Aggregate Site Authorized Inactive"}], fields:"OGF_ID,CURRENT_STATUS,OPERATION_TYPE,CLIENT_NAME,LICENCED_AREA,WATER_STATUS", off:0.00005, on:false, opt:true, lazy:true},
  {k:"crown",     sec:"la", label:"Crown land", parts:[{svc:"LIO_Open08",id:34,name:"Crown Land – MNR Unpatented Land",fields:"OGF_ID",tag:"Never granted (unpatented)"},{svc:"LIO_Open08",id:32,name:"Crown Land – MNR Acquisitions",fields:"OGF_ID,TITLE_HOLDER",tag:"Bought or otherwise acquired"}], off:0.00005, on:false, opt:true, lazy:true},
  {k:"muni",      sec:"la", label:"Municipal boundaries", svc:"LIO_Open03", id:14, name:"Municipal Bnd Lower And Single", fields:"OGF_ID,MUNICIPAL_NAME,UPPER_TIER_MUNICIPALITY", off:0.0002, on:false, opt:true, lazy:true, lbl:["MUNICIPAL_NAME"]},
  {k:"wmu",       sec:"la", label:"Wildlife management units", svc:"LIO_Open05", id:5, name:"Wildlife Management Unit", fields:"OGF_ID,OFFICIAL_NAME", off:0.0002, on:false, opt:true, lazy:true, lbl:["OFFICIAL_NAME"]},
  {k:"mpark",     sec:"la", label:"Municipal parks", svc:"LIO_Open03", id:3, name:"Municipal Park", fields:"OGF_ID,OFFICIAL_NAME", off:0.00005, on:false, opt:true, lazy:true, lbl:["OFFICIAL_NAME"]},
  {k:"surf",      sec:"ge", label:"Ground deposits (surficial geology)", url:GE_BASE_+"SurficialGeologyMRD128REV/FeatureServer/3", fields:"OBJECTID,Deposit,Material,Description", off:0.00005, on:false, opt:true, lazy:true},
  {k:"bedrock",   sec:"ge", label:"Bedrock", url:GE_BASE_+"Bedrock_Geology_Dodge__WFL1/FeatureServer/0", fields:"FID,ROCKTYPE_P,STRAT_P,PERIOD_P,EPOCH_P,ERA_P,EON_P", off:0.0002, on:false, opt:true, lazy:true},
  {k:"karst",     sec:"ge", label:"Karst areas", url:GE_BASE_+"Karst_Of_Southern_Ontario/FeatureServer/5", where:"KARST IN ('known','inferred','potential')", fields:"OBJECTID,KARST,EVIDENCE,DESCRIPTION,FORMATION,PRIMARY_LITHO,DRIFT", off:0.00005, on:false, opt:true, lazy:true},
  {k:"cave",      sec:"ge", label:"Caves, sinkholes and disappearing streams", url:GE_BASE_+"Karst_Of_Southern_Ontario/FeatureServer/2", fields:"OBJECTID,FEATURE,DESCRIPTION,SOURCE", on:false, opt:true, lazy:true},
  {k:"careg",     label:"Regulated areas (a permit may be needed)", src:"ca", on:false, opt:true, lazy:true},
  {k:"caflood",   label:"Floodplains",                              src:"ca", on:false, opt:true, lazy:true},
  {k:"cawet",     label:"Regulated wetlands, with their setback",   src:"ca", on:false, opt:true, lazy:true},
  {k:"caslope",   label:"Regulated valley slopes, with their setback", src:"ca", on:false, opt:true, lazy:true},
  {k:"wellhead",  label:"Drinking water protection zones (wells and lake intakes)", src:"ca", on:false, opt:true, lazy:true},
  {k:"hva",       label:"Highly vulnerable aquifers",               src:"ca", on:false, opt:true, lazy:true},
  {k:"sgra",      label:"Significant groundwater recharge areas",   src:"ca", on:false, opt:true, lazy:true}
];
const LIO_PAGE=1000, LIO_MAX_PAGES=25, LIO_TIMEOUT_MS=20000;
function lioResolve_(svc){
  let memo={}; try{ memo=JSON.parse((STORE&&STORE.getItem("ontools_lioids"))||"{}")||{}; }catch(e){ memo={}; }
  const m=memo[svc]; if(m&&m.at&&Date.now()-m.at<30*864e5&&m.map) return Promise.resolve(m.map);
  return lioFetchJson_(LIO_BASE+svc+"/MapServer?f=json").then(j=>{
    const map={}; ((j&&j.layers)||[]).forEach(x=>{ if(x&&x.name!=null) map[String(x.name).trim().toLowerCase()]=x.id; });
    if(Object.keys(map).length){ memo[svc]={at:Date.now(),map:map}; try{ STORE&&STORE.setItem("ontools_lioids",JSON.stringify(memo)); }catch(e){} }
    return map;
  }).catch(()=>(m&&m.map)||{});
}
function lioFetchJson_(url, ms){
  const once=()=>new Promise((res,rej)=>{
    let ctl=null; try{ ctl=new AbortController(); }catch(e){}
    const t=setTimeout(()=>{ try{ ctl&&ctl.abort(); }catch(e){} rej(new Error("timed out")); }, ms||LIO_TIMEOUT_MS);
    fetch(url, ctl?{signal:ctl.signal}:{}).then(r=>{ if(r&&r.ok===false) throw new Error("HTTP "+r.status); return r.json(); })
      .then(j=>{ clearTimeout(t); if(j&&j.error) rej(new Error(String((j.error&&j.error.message)||"service error"))); else res(j); })
      .catch(e=>{ clearTimeout(t); rej(e); });
  });
  return once().catch(()=>once());
}
async function lioFetchLayer_(L_, bbox){
  if(L_.src==="ca") return caFetch_(L_,bbox);
  if(L_.parts){ const all=[]; let cut=false; for(const P of L_.parts){ const r=await lioFetchLayer_(Object.assign({},L_,P,{parts:null}),bbox); cut=cut||r.cut; r.features.forEach(f=>{ if(P.tag) f.properties=Object.assign({},f.properties,{KIND:P.tag}); all.push(f); }); }
    return {type:"FeatureCollection",features:all,cut}; }
  if(L_.src==="pf") return pblFetch_(L_,bbox);
  const ids=L_.url?null:await lioResolve_(L_.svc); const want=String(L_.name||"").toLowerCase();
  const id=(ids&&ids[want]!=null)?ids[want]:L_.id, base=L_.url?L_.url:LIO_BASE+L_.svc+"/MapServer/"+id;
  const seen={}, feats=[]; let ended=false;
  for(let page=0; page<LIO_MAX_PAGES; page++){
    const q=["geometry="+bbox.join(","),"geometryType=esriGeometryEnvelope","inSR=4326","spatialRel=esriSpatialRelIntersects",
      "outFields="+L_.fields,"returnGeometry=true","outSR=4326","geometryPrecision=6"].concat(L_.where?["where="+encodeURIComponent(L_.where)]:[]).concat(L_.url?[]:["orderByFields=OBJECTID"]).concat([
      "resultOffset="+(page*LIO_PAGE),"resultRecordCount="+LIO_PAGE,"f=geojson"]);
    if(L_.off) q.push("maxAllowableOffset="+L_.off);
    const j=await lioFetchJson_(base+"/query?"+(L_.nopage?q.filter(x=>!/^result(Offset|RecordCount)=/.test(x)):q).join("&"));
    const fs=(j&&Array.isArray(j.features))?j.features:null;
    if(!fs) throw new Error("no features in the reply");
    if(!fs.length){ ended=true; break; }
    let fresh=0;
    fs.forEach(f=>{ const pr=f&&f.properties||{}; const key=pr.OGF_ID!=null?"o"+pr.OGF_ID:(f.id!=null?"i"+f.id:"g"+JSON.stringify(f.geometry).slice(0,200));
      if(seen[key]) return; seen[key]=1; fresh++; feats.push({type:"Feature",properties:pr,geometry:f.geometry}); });
    if(!fresh){ ended=true; break; }
    if(L_.nopage){ ended=!(j.exceededTransferLimit||(j.properties&&j.properties.exceededTransferLimit)); break; }
  }
  const out={type:"FeatureCollection",features:feats,cut:!ended};
  return out;
}
const LIO_STYLE={
  lots:     {color:"#f5f5f5", weight:1, opacity:0.75, dashArray:"6 4", fill:false},
  roads:    {color:"#ffb74d", weight:2, opacity:0.9, fill:false},
  parcel:   {color:"#ffe14d", weight:1.5, opacity:0.95, fill:false},
  water:    {color:"#4fc3f7", weight:2, opacity:0.95, fill:false},
  waterbody:{color:"#4fc3f7", weight:1, opacity:0.9, fillColor:"#29b6f6", fillOpacity:0.35},
  wetland:  {color:"#26a69a", weight:1, opacity:0.9, fillColor:"#4db6ac", fillOpacity:0.25, dashArray:"3 3"},
  contour:  {color:"#d7b377", weight:1, opacity:0.7, fill:false},
  building: {color:"#212121", weight:1, opacity:0.9, fillColor:"#eeeeee", fillOpacity:0.6},
  woodland: {color:"#7cbf72", weight:1, opacity:0.6, fillColor:"#9ed39a", fillOpacity:0.3},
  soils:    {color:"#8d6e63", weight:1, opacity:0.85, fillColor:"#bcaaa4", fillOpacity:0.12},
  physio:   {color:"#ab47bc", weight:2, opacity:0.85, fillColor:"#ce93d8", fillOpacity:0.06, dashArray:"8 5"},
  ecodist:  {color:"#5c6bc0", weight:2, opacity:0.8, fill:false, dashArray:"10 6"},
  watershed:{color:"#0288d1", weight:2, opacity:0.75, fill:false, dashArray:"2 5"},
  ansi:     {color:"#c62828", weight:2, opacity:0.9, fillColor:"#ef9a9a", fillOpacity:0.18},
  nhs:      {color:"#2e7d32", weight:1, opacity:0.8, fillColor:"#66bb6a", fillOpacity:0.15},
  orm:      {color:"#6d4c41", weight:2, opacity:0.85, fillColor:"#a1887f", fillOpacity:0.15},
  greenbelt:{color:"#388e3c", weight:2, opacity:0.85, fillColor:"#a5d6a7", fillOpacity:0.12, dashArray:"6 3"},
  nep:      {color:"#8e24aa", weight:2, opacity:0.85, fillColor:"#e1bee7", fillOpacity:0.12},
  ppark:    {color:"#1b5e20", weight:2, opacity:0.9, fillColor:"#81c784", fillOpacity:0.15},
  cres:     {color:"#33691e", weight:2, opacity:0.9, fillColor:"#c5e1a5", fillOpacity:0.15, dashArray:"4 3"},
  ca:       {color:"#00838f", weight:2, opacity:0.8, fill:false, dashArray:"12 4 2 4"},
  deer:     {color:"#795548", weight:2, opacity:0.9, fillColor:"#d7a97b", fillOpacity:0.2, dashArray:"6 3"},
  insect:   {color:"#c62828", weight:1.5, opacity:0.9, fillColor:"#ff8a65", fillOpacity:0.15},
  disease:  {color:"#6a1b9a", weight:1.5, opacity:0.9, fillColor:"#ce93d8", fillOpacity:0.2},
  colony:   {color:"#00695c", weight:2, opacity:0.95, fillColor:"#4db6ac", fillOpacity:0.3},
  raptor:   {color:"#fff", weight:2, opacity:1, fillColor:"#d81b60", fillOpacity:1},
  sar:      {color:"#ad1457", weight:1.5, opacity:0.85, fillColor:"#f48fb1", fillOpacity:0.12, dashArray:"5 4"},
  pwzone:   {color:"#1b5e20", weight:3, opacity:0.9, fill:false, dashArray:"14 5"},
  fires:    {color:"#bf360c", weight:2, opacity:0.95, fillColor:"#ff7043", fillOpacity:0.3},
  stream:   {color:"#90a4ae", weight:4, opacity:0.95},
  tile:     {color:"#0097a7", weight:1.5, opacity:0.9, fillColor:"#80deea", fillOpacity:0.25},
  cdrain:   {color:"#00e5ff", weight:3, opacity:0.95, dashArray:"8 4"},
  trail:    {color:"#ffd600", weight:3, opacity:0.95, dashArray:"6 4"},
  util:     {color:"#ff1744", weight:3, opacity:0.95, dashArray:"12 4 2 4"},
  pits:     {color:"#5d4037", weight:2, opacity:0.95, fillColor:"#bcaaa4", fillOpacity:0.35},
  crown:    {color:"#2e7d32", weight:2, opacity:0.9, fillColor:"#a5d6a7", fillOpacity:0.25},
  muni:     {color:"#fff", weight:3, opacity:0.95, fill:false, dashArray:"12 5 3 5"},
  wmu:      {color:"#ff9100", weight:3, opacity:0.95, fill:false, dashArray:"16 6"},
  mpark:    {color:"#33691e", weight:2, opacity:0.9, fillColor:"#aed581", fillOpacity:0.25},
  surf:     {color:"#5d4037", weight:1, opacity:0.85, fillColor:"#b0bec5", fillOpacity:0.35},
  bedrock:  {color:"#6a1b9a", weight:2, opacity:0.9, fillColor:"#ce93d8", fillOpacity:0.12},
  karst:    {color:"#e65100", weight:2, opacity:0.95, fillColor:"#ffb74d", fillOpacity:0.35},
  cave:     {color:"#fff", weight:2, opacity:1, fillColor:"#d50000", fillOpacity:1},
  careg:    {color:"#e65100", weight:2, opacity:0.95, fillColor:"#ffb74d", fillOpacity:0.2},
  caflood:  {color:"#1565c0", weight:2, opacity:0.95, fillColor:"#64b5f6", fillOpacity:0.28},
  cawet:    {color:"#00695c", weight:2, opacity:0.9, fillColor:"#4db6ac", fillOpacity:0.22},
  caslope:  {color:"#6d4c41", weight:2, opacity:0.9, fillColor:"#bc8f6f", fillOpacity:0.22},
  wellhead: {color:"#6a1b9a", weight:2, opacity:0.9, fillColor:"#ba68c8", fillOpacity:0.18},
  hva:      {color:"#ad1457", weight:1, opacity:0.85, fillColor:"#f48fb1", fillOpacity:0.18},
  sgra:     {color:"#0277bd", weight:1, opacity:0.85, fillColor:"#81d4fa", fillOpacity:0.2},
  landform: {color:"#ef6c00", weight:1, opacity:0.8, fillColor:"#ffcc80", fillOpacity:0.15},
  towns:    {color:"#111", weight:2, opacity:1, fillColor:"#fff", fillOpacity:1}
};
const CA_AG_="https://services1.arcgis.com/d0ZCwU7eGKVeNiEE/arcgis/rest/services/", CA_LS_="https://gis.lsrca.on.ca/gis/rest/services/OpenData/MapServer/";
const CA_WHO_={
  trca:{re:/^Toronto and Region/i, short:"TRCA", name:"Toronto and Region Conservation Authority", credit:"Contains information made available under the Toronto and Region Conservation Authority (TRCA)'s Open Data Licence v 1.0", terms:"https://trca.ca/about/open-data-licence/"},
  lsrca:{re:/^Lake Simcoe/i, short:"LSRCA", name:"Lake Simcoe Region Conservation Authority", credit:"Contains Information made available under Lake Simcoe Region Conservation Authority Open Data Licence v1.0.", terms:"https://lsrca.on.ca/index.php/home/open-data/"},
  cvc:{re:/^Credit Valley/i, short:"CVC", name:"Credit Valley Conservation", credit:"Contains Information made available under Credit Valley Conservation Authority Open Data Licence v1.0.", terms:"https://geohub.cvc.ca/portal/sharing/rest/content/items/93888c79b9d6442fb940dbfd701c4158/data"},
  cloca:{re:/^Central Lake Ontario/i, short:"CLOCA", name:"Central Lake Ontario Conservation", credit:"Contains Information made available under Central Lake Ontario Conservation Authority's Open Data Licence v1.0.", terms:"https://camaps.maps.arcgis.com/sharing/rest/content/items/20586dab57ce40fd9b102d97c144302c/data"}
};
const caYes_=v=>String(v)==="1";
const caTrcaWhy_=p=>String(p.criteria_layers_contribution||"").split(/\n/).map(x=>x.trim()).filter(x=>x&&!/^Total Criteria/i.test(x)).map(x=>({"Meanderbelt":"room for the stream to move (meander belt)","Crest of Slope":"valley slope","Flood Hazard Estimated":"flooding (estimated)","Flood Hazard Engineered":"flooding (engineered mapping)","Provincial Significant Wetland":"provincially significant wetland","Locally Significant Wetland":"locally significant wetland","ELC and Unevaluated Wetland":"wetland, not evaluated","Shoreline Hazard":"shoreline"}[x]||x.toLowerCase())).join(", ");
const caLsWhy_=p=>[["FLOODPLAIN_TYPE","flooding"],["MEANDERBELT","room for the stream to move (meander belt)"],["SLOPE_TYPE","valley slope"],["SHORELINE_HAZARD","shoreline"],["WETLAND","wetland"]].filter(x=>caYes_(p[x[0]])).map(x=>x[1]).join(", ");
const caZone_=z=>({A:"A: within 100 m of the well",B:"B: water reaches the well within 2 years",C:"C: water reaches the well within 5 years",C1:"C1: water reaches the well within 10 years",D:"D: water reaches the well within 25 years"}[String(z||"").trim().toUpperCase()]||String(z||""));
const CA_PARTS_={
  careg:[
    {who:"trca",  url:CA_AG_+"TRCA_Regulation_Limit2/FeatureServer/0", fields:"OBJECTID,criteria_layers_contribution", pr:p=>({BECAUSE_OF:caTrcaWhy_(p)})},
    {who:"lsrca", url:CA_LS_+"35", fields:"OBJECTID,FLOODPLAIN_TYPE,MEANDERBELT,SLOPE_TYPE,SHORELINE_HAZARD,WETLAND", pr:p=>({BECAUSE_OF:caLsWhy_(p)})},
    {who:"cvc",   url:CA_AG_+"Generic_Regulations_Limit_2025/FeatureServer/0", fields:"objectid", oid:"objectid", whole:[-80.35,43.4,-79.45,44.05]},
    {who:"cloca", url:"https://geo.cloca.com/swa/rest/services/CLOCA/OPENDATA/MapServer/15", fields:"OBJECTID", whole:true}],
  caflood:[
    {who:"trca",  url:CA_AG_+"Floodline_TRCA_Polygon/FeatureServer/1", fields:"OBJECTID,FloodPlainSource", pr:p=>({MAPPED:String(p.FloodPlainSource||"")})},
    {who:"lsrca", url:CA_LS_+"35", where:"FLOODPLAIN_TYPE=1", fields:"OBJECTID"}],
  cawet:[
    {who:"trca",  url:CA_AG_+"TRCA_Regulation_Limit2/FeatureServer/0", where:"criteria_layers_contribution LIKE '%Wetland%'", fields:"OBJECTID,criteria_layers_contribution", pr:p=>({BECAUSE_OF:caTrcaWhy_(p)})},
    {who:"lsrca", url:CA_LS_+"19", fields:"OBJECTID"}],
  caslope:[
    {who:"trca",  url:CA_AG_+"TRCA_Regulation_Limit2/FeatureServer/0", where:"criteria_layers_contribution LIKE '%Crest of Slope%'", fields:"OBJECTID,criteria_layers_contribution", pr:p=>({BECAUSE_OF:caTrcaWhy_(p)})},
    {who:"lsrca", url:CA_LS_+"33", fields:"OBJECTID"}],
  wellhead:[
    {who:"trca",  url:CA_AG_+"TRSPA_SWP_Wellhead_Protection_Areas/FeatureServer/0", fields:"OBJECTID,AREA_NAME", pr:p=>({ZONE:caZone_(p.AREA_NAME), AROUND:"Municipal well"})},
    {who:"trca",  url:CA_AG_+"TRSPA_SWP_Intake_Protection_Zones/FeatureServer/0", fields:"OBJECTID,IPZ_TYPE", pr:p=>({ZONE:String(p.IPZ_TYPE||""), AROUND:"Lake water intake"})},
    {who:"lsrca", url:CA_LS_+"25", fields:"OBJECTID,ZONENAME,VULNERABILITYSCORE", pr:p=>({ZONE:caZone_(p.ZONENAME), AROUND:"Municipal well", SCORE:String(p.VULNERABILITYSCORE==null?"":p.VULNERABILITYSCORE)})},
    {who:"lsrca", url:CA_LS_+"24", fields:"OBJECTID,IPZTYPE,VULNERABILITYSCORE", pr:p=>({ZONE:String(p.IPZTYPE||""), AROUND:"Lake water intake", SCORE:String(p.VULNERABILITYSCORE==null?"":p.VULNERABILITYSCORE)})}],
  hva:[
    {who:"trca",  url:CA_AG_+"TRSPA_SWP_Highly_Vulnerable_Aquifers/FeatureServer/0", fields:"OBJECTID"},
    {who:"lsrca", url:CA_LS_+"29", fields:"OBJECTID"}],
  sgra:[
    {who:"trca",  url:CA_AG_+"TRSPA_SWP_Significant_Groundwater_Recharge_Areas/FeatureServer/0", fields:"OBJECTID"},
    {who:"lsrca", url:CA_LS_+"26", fields:"OBJECTID"}]
};
const CA_TIMEOUT_MS=60000, CA_GUIDE_="A guide only: the conservation authority decides what is regulated, and some regulated places are not mapped. Ask them before any work.";
const _caWho={};
function caWho_(bbox){ const key=bbox.map(x=>(+x).toFixed(4)).join(","); if(_caWho[key]) return _caWho[key];
  const p=lioResolve_("LIO_Open03").then(ids=>{ const id=ids&&ids["conservation authority admin area"]!=null?ids["conservation authority admin area"]:11;
    return lioFetchJson_(LIO_BASE+"LIO_Open03/MapServer/"+id+"/query?geometry="+bbox.join(",")+"&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=false&outFields=COMMON_NAME,LEGAL_NAME&f=json"); })
    .then(j=>{ if(!j||!Array.isArray(j.features)) throw new Error("could not look up the conservation authority"); const out=[]; j.features.forEach(f=>{ const a=f.attributes||{}, n=String(a.COMMON_NAME||a.LEGAL_NAME||"").trim(); if(n&&out.indexOf(n)<0) out.push(n); }); return out; });
  _caWho[key]=p; p.catch(()=>{ delete _caWho[key]; }); return p; }
function caClip_(ring,b){ let r=ring; const sides=[[0,b[0],1],[0,b[2],-1],[1,b[1],1],[1,b[3],-1]];
  for(const [ax,v,sg] of sides){ const o=[]; for(let i=0,n=r.length;i<n;i++){ const p=r[i], q=r[(i+1)%n], pi=(p[ax]-v)*sg>=0, qi=(q[ax]-v)*sg>=0;
      if(pi) o.push(p); if(pi!==qi){ const t=(v-p[ax])/(q[ax]-p[ax]), c=[p[0]+(q[0]-p[0])*t, p[1]+(q[1]-p[1])*t]; c[ax]=v; o.push(c); } }
    r=o; if(r.length<3) return []; }
  return r; }
function caArea_(r){ let a=0; for(let i=0,n=r.length;i<n;i++){ const p=r[i], q=r[(i+1)%n]; a+=(p[0]-r[0][0])*(q[1]-r[0][1])-(q[0]-r[0][0])*(p[1]-r[0][1]); } return a/2; }
function caIn_(p,r){ let c=false; for(let i=0,j=r.length-1;i<r.length;j=i++){ if(((r[i][1]>p[1])!==(r[j][1]>p[1]))&&(p[0]<(r[j][0]-r[i][0])*(p[1]-r[i][1])/(r[j][1]-r[i][1])+r[i][0])) c=!c; } return c; }
function caGeom_(rings,tr,b){ const outs=[], holes=[], cut=[];
  (rings||[]).forEach(r0=>{ if(!r0||r0.length<3) return; let r;
    if(tr){ let x=0,y=0; const up=tr.originPosition!=="lowerLeft"?-1:1; r=r0.map((q,i)=>{ if(i){ x+=q[0]; y+=q[1]; } else { x=q[0]; y=q[1]; } return [tr.translate[0]+x*tr.scale[0], tr.translate[1]+up*y*tr.scale[1]]; }); }
    else r=r0.map(q=>[+q[0],+q[1]]);
    let w=1/0,s=1/0,e=-1/0,n=-1/0; for(const q of r){ if(q[0]<w)w=q[0]; if(q[0]>e)e=q[0]; if(q[1]<s)s=q[1]; if(q[1]>n)n=q[1]; }
    if(e<=b[0]||w>=b[2]||n<=b[1]||s>=b[3]) return;
    const l=r[r.length-1]; if(l[0]===r[0][0]&&l[1]===r[0][1]) r.pop(); const outer=caArea_(r)<0;
    const c=(w>=b[0]&&e<=b[2]&&s>=b[1]&&n<=b[3])?r:caClip_(r,b); if(c.length<3||Math.abs(caArea_(c))<1e-11) return;
    (outer?outs:holes).push(c); });
  if(!outs.length) return null;
  const polys=outs.map(r=>({r,a:Math.abs(caArea_(r)),h:[]}));
  holes.forEach(h=>{ const on=q=>q[0]===b[0]||q[0]===b[2]||q[1]===b[1]||q[1]===b[3], p=h.find(q=>!on(q))||[(b[0]+b[2])/2,(b[1]+b[3])/2]; let best=null;
    polys.forEach(P=>{ if((!best||P.a<best.a)&&caIn_(p,P.r)) best=P; }); if(best) best.h.push(h); });
  const cl=r=>{ const o=r.map(q=>[+q[0].toFixed(6),+q[1].toFixed(6)]); o.push(o[0].slice()); return o; };
  return {type:"MultiPolygon", coordinates:polys.map(P=>[cl(P.r)].concat(P.h.map(cl)))}; }
const _caWhole={};
async function caPart_(P,bbox){
  const q=(more)=>P.url+"/query?"+["where="+encodeURIComponent(P.where||"1=1"),"outFields="+P.fields,"returnGeometry=true","outSR=4326","f=json"].concat(more).join("&");
  const J=u=>lioFetchJson_(u,CA_TIMEOUT_MS).then(j=>{ if(!j||!Array.isArray(j.features)) throw new Error("no features in the reply"); return j; });
  if(P.whole){ let m=_caWhole[P.url]; if(!m||Date.now()-m.at>6e5){ const b=Array.isArray(P.whole)?P.whole:null;
      m=_caWhole[P.url]={at:Date.now(), p:J(q(b?["quantizationParameters="+encodeURIComponent(JSON.stringify({mode:"view",originPosition:"upperLeft",tolerance:0.00002,extent:{xmin:b[0],ymin:b[1],xmax:b[2],ymax:b[3],spatialReference:{wkid:4326}}}))]:["geometryPrecision=6","maxAllowableOffset=0.00003"]))};
      m.p.catch(()=>{ if(_caWhole[P.url]===m) delete _caWhole[P.url]; }); setTimeout(()=>{ if(_caWhole[P.url]===m) delete _caWhole[P.url]; },6e5); }
    const j=await m.p; if(!j.features.length) throw new Error("the authority's map came back empty"); return {pages:[j],cut:false}; }
  const pages=[], N=500; let cut=true, off=0;
  for(let i=0;i<LIO_MAX_PAGES;i++){ const j=await J(q(["geometry="+bbox.join(","),"geometryType=esriGeometryEnvelope","inSR=4326","spatialRel=esriSpatialRelIntersects","geometryPrecision=6","maxAllowableOffset=0.00003","orderByFields="+(P.oid||"OBJECTID"),"resultOffset="+off,"resultRecordCount="+N]));
    if(j.features.length) pages.push(j); off+=j.features.length; if(!j.features.length||(!j.exceededTransferLimit&&j.features.length<N)){ cut=false; break; } }
  return {pages,cut}; }
async function caFetch_(L_,bbox){
  const parts=CA_PARTS_[L_.k]||[], names=await caWho_(bbox), ids=Object.keys(CA_WHO_).filter(w=>names.some(n=>CA_WHO_[w].re.test(n))), has=w=>parts.some(P=>P.who===w);
  const cov={ok:ids.filter(has), no:names.filter(n=>!Object.keys(CA_WHO_).some(w=>CA_WHO_[w].re.test(n)&&has(w))), none:!names.length};
  const got=await Promise.all(parts.filter(P=>cov.ok.indexOf(P.who)>=0).map(P=>caPart_(P,bbox).then(r=>Object.assign(r,{P}),e=>{ throw new Error(CA_WHO_[P.who].name+" did not answer ("+String(e&&e.message||e).slice(0,40)+")"); })));
  const feats=[]; let cut=false;
  got.forEach(g=>{ cut=cut||g.cut; g.pages.forEach(j=>j.features.forEach(f=>{ const geo=caGeom_((f.geometry||{}).rings,j.transform,bbox); if(!geo) return;
    feats.push({type:"Feature", clip:bbox.slice(), properties:Object.assign({AUTHORITY:CA_WHO_[g.P.who].name}, g.P.pr?g.P.pr(f.attributes||{}):{}), geometry:geo}); })); });
  return {type:"FeatureCollection",features:feats,cut,cov}; }
function caCovTxt_(L_,cov){ if(!cov) return ""; const a=[];
  if(cov.none) return "No conservation authority covers this place, so there is no map of this here.";
  if(cov.ok.length) a.push("From "+cov.ok.map(w=>CA_WHO_[w]?CA_WHO_[w].name:w).join(" and ")+".");
  if(cov.no.length) a.push("⚠ No map of this from "+cov.no.join(" or ")+". Nothing shown there does not mean there is none: ask them.");
  return a.join(" "); }
function caEdges_(feats){ const K=(a,b)=>{ const p=a[0]+","+a[1], q=b[0]+","+b[1]; return p<q?p+"|"+q:q+"|"+p; }, cnt=new Map(), segs=[];
  feats.forEach(f=>{ const b=(f.clip||[]).map(x=>+(+x).toFixed(6)); ((f.geometry||{}).coordinates||[]).forEach(pg=>pg.forEach(r=>{ for(let i=1;i<r.length;i++){ const p=r[i-1], q=r[i];
    if(b.length&&((p[0]===q[0]&&(p[0]===b[0]||p[0]===b[2]))||(p[1]===q[1]&&(p[1]===b[1]||p[1]===b[3])))){ segs.push(null); continue; }
    const k=K(p,q); cnt.set(k,(cnt.get(k)||0)+1); segs.push([p,q,k]); } segs.push(null); })); });
  const out=[]; let cur=null; segs.forEach(s=>{ if(!s||cnt.get(s[2])>1){ cur=null; return; } if(!cur){ cur=[[s[0][1],s[0][0]]]; out.push(cur); } cur.push([s[1][1],s[1][0]]); });
  return out; }
const PBL_WHO_={
  york:{up:/^REGIONAL MUNICIPALITY OF YORK$/i, name:"York Region", url:"https://ww8.yorkmaps.ca/arcgis/rest/services/OpenData/Planning/FeatureServer/0", where:"LIFESTATUS IS NULL OR LIFESTATUS<>'Retired'", fields:"LOCATION", addr:p=>p.LOCATION,
    credit:"Contains public sector information made available under The Regional Municipality of York's Open Data Licence", terms:"https://www.arcgis.com/sharing/rest/content/items/78cc02388af248c0b7a30eda6adfade0/data"},
  mississauga:{lo:/^CITY OF MISSISSAUGA$/i, name:"Mississauga", url:"https://services6.arcgis.com/hM5ymMLbxIyWTjn2/arcgis/rest/services/Parcel/FeatureServer/0", oid:"FID",
    pts:{url:"https://services6.arcgis.com/hM5ymMLbxIyWTjn2/arcgis/rest/services/Address/FeatureServer/0", oid:"FID", fields:"FULLNAME", txt:p=>String(p.FULLNAME||"").replace(/\s+UNIT\s.*$/i,"")},
    credit:"Tax parcel outlines: City of Mississauga open data, used under the City's Terms of Use", terms:"https://mississauga.ca/file/COM/CityOfMississaugaTermsOfUse.pdf"},
  toronto:{lo:/^CITY OF TORONTO$/i, name:"Toronto", url:"https://services3.arcgis.com/b9WvedVPoizGfvfD/arcgis/rest/services/COTGEO_MUN_PARCEL/FeatureServer/0",
    pts:{url:"https://services3.arcgis.com/b9WvedVPoizGfvfD/arcgis/rest/services/COTGEO_ADDRESS_POINT/FeatureServer/0", fields:"ADDRESS_FULL", txt:p=>p.ADDRESS_FULL},
    credit:"Contains information licensed under the Open Government Licence – Toronto", terms:"https://www.toronto.ca/city-government/data-research-maps/open-data/open-data-licence/"},
  barrie:{lo:/^CITY OF BARRIE$/i, name:"Barrie", url:"https://gispublic.barrie.ca/arcgis/rest/services/Open_Data/ParcelPublishing/MapServer/2",
    pts:{url:"https://gispublic.barrie.ca/arcgis/rest/services/Open_Data/AddressVW/MapServer/0", where:"STATUS='Current'", fields:"FULLADDR", txt:p=>p.FULLADDR},
    credit:"Contains information licensed under the Open Government Licence – Barrie", terms:"https://www.barrie.ca/Online%20Services/PublishingImages/OpenData_Images/COB_DataLicense.pdf"},
  brant:{lo:/^COUNTY OF BRANT$/i, name:"County of Brant", url:"https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Brant_County_Parcels_view/FeatureServer/0",
    pts:{url:"https://services1.arcgis.com/ZG34JIhRAfwP1ItJ/arcgis/rest/services/Civic_Addressing_Open_Data_view/FeatureServer/0", fields:"FULL_ADDRESS", txt:p=>p.FULL_ADDRESS},
    credit:"Property boundaries: County of Brant (public domain, CC0)", terms:"https://creativecommons.org/publicdomain/zero/1.0/"},
  brantford:{lo:/^CITY OF BRANTFORD$/i, name:"Brantford", url:"https://services.arcgis.com/aji2lCmjXt0KpGzI/arcgis/rest/services/OP_Property_Parcel2/FeatureServer/0", fields:"SITEADDRESSNUMBER,SITEADDRESSROAD", addr:p=>[p.SITEADDRESSNUMBER,p.SITEADDRESSROAD].filter(Boolean).join(" "),
    credit:"Contains information licensed under the Open Government Licence – Brantford", terms:"https://www.brantford.ca/your-government/open-data/open-data-licence/"},
  norfolk:{lo:/^NORFOLK COUNTY$/i, name:"Norfolk County", url:"https://services1.arcgis.com/mSGV2hCLXHNsfQqK/arcgis/rest/services/Parcels/FeatureServer/0", oid:"FID",
    pts:{url:"https://services1.arcgis.com/mSGV2hCLXHNsfQqK/arcgis/rest/services/Civic_Addresses/FeatureServer/0", oid:"FID", fields:"CIVIC_ADD", txt:p=>p.CIVIC_ADD},
    credit:"Contains public sector Information made available under Norfolk County's Open Data Licence", terms:"https://www.arcgis.com/home/item.html?id=0ff0488cbfd84c7abad0bbe69b1a79e6"},
  pec:{lo:/^COUNTY OF PRINCE EDWARD$/i, name:"Prince Edward County", url:"https://services1.arcgis.com/4HnHVMMKSNypEIkS/arcgis/rest/services/Parcel/FeatureServer/2",
    credit:"Contains information licensed under the Open Government Licence – the Corporation of the County of Prince Edward", terms:"https://www.arcgis.com/home/item.html?id=1e623a6606464c609053b25994dbc67e"},
  niagarafalls:{lo:/^CITY OF NIAGARA FALLS$/i, name:"Niagara Falls", url:"https://services9.arcgis.com/oMFQlUUrLd1Uh1bd/arcgis/rest/services/Niagara_Falls_Property_Parcels/FeatureServer/0", fields:"ADDRESS", addr:p=>p.ADDRESS,
    credit:"Contains information licensed under the Open Government Licence – Niagara Falls", terms:"https://niagaraopendata.ca/pages/open-government-license-2-0-niagara-falls"},
  stcath:{lo:/^CITY OF ST\.? CATHARINES$/i, name:"St. Catharines", url:"https://services6.arcgis.com/Yx1h0qHJ9wIpQWuU/arcgis/rest/services/Parcel_Fabric_Public/FeatureServer/0", fields:"PROPERTYNAME", addr:p=>p.PROPERTYNAME,
    credit:"Contains information licensed under the Open Government Licence – The Corporation of the City of St. Catharines", terms:"https://www.arcgis.com/home/item.html?id=3ad4b809f2a64d4eada53b63e3ac2901"},
  oxford:{up:/^COUNTY OF OXFORD$/i, name:"Oxford County", url:"https://public.oxfordcounty.ca/gis/rest/services/OpenData/OXFORD_OpenData/MapServer/10", where:"PropertyClass IS NULL OR PropertyClass NOT IN ('UNIT','SUBSURFACE')",
    pts:{url:"https://public.oxfordcounty.ca/gis/rest/services/OpenData/OXFORD_OpenData/MapServer/0", where:"END_DATE IS NULL", fields:"ADDRESS_NUMBER,ADDRESS_QUALIFIER,ROADNAME", txt:p=>p.ADDRESS_NUMBER?p.ADDRESS_NUMBER+(p.ADDRESS_QUALIFIER?" "+p.ADDRESS_QUALIFIER:"")+" "+(p.ROADNAME||""):""},
    credit:"Contains information licensed under the Open Government Licence – County of Oxford", terms:"https://webresources.oxfordcounty.ca/documents/mapping/OpenGovernmentLicence-OxfordCounty.pdf"},
  guelph:{lo:/^CITY OF GUELPH$/i, name:"Guelph", url:"https://gismaps.guelph.ca/hosting/rest/services/OpenData/OpenData1/FeatureServer/16", where:"PARCELTYPE IS NULL OR PARCELTYPE<>'ROAD PARCEL'",
    pts:{url:"https://gismaps.guelph.ca/hosting/rest/services/OpenData/OpenData1/FeatureServer/0", where:"STATUS='Active'", fields:"STREETNO,QUALIFIER,FULLNAME", txt:p=>p.STREETNO?String(p.STREETNO).trim()+String(p.QUALIFIER||"").trim()+" "+(p.FULLNAME||""):""},
    credit:"Contains information licensed under the Open Government Licence – City of Guelph", terms:"https://gismaps.guelph.ca/Images/OpenDataLicenceVersion2.pdf"},
  cornwall:{lo:/^CITY OF CORNWALL$/i, name:"Cornwall", url:"https://services2.arcgis.com/tPtW2sjE3XOR63A7/arcgis/rest/services/Properties_Parcels/FeatureServer/25", oid:"ESRI_OID",
    pts:{url:"https://services2.arcgis.com/tPtW2sjE3XOR63A7/arcgis/rest/services/AddressPoints/FeatureServer/34", fields:"ADDRESS", txt:p=>String(p.ADDRESS||"").replace(/^\S+\s+-\s+(?=\d)/,"")},
    credit:"Contains information licensed under the Open Government Licence – City of Cornwall", terms:"https://www.cornwall.ca/media/5i0aznnd/city-of-cornwall-open-government-licence.pdf"},
  thunderbay:{lo:/^CITY OF THUNDER BAY$/i, name:"Thunder Bay", url:"https://services5.arcgis.com/h9xShea49ZANgOtx/arcgis/rest/services/Property_Parcel_Feature_Layer/FeatureServer/0", where:"CTB_TYPE IS NULL OR CTB_TYPE<>'STREET'",
    pts:{url:"https://services5.arcgis.com/h9xShea49ZANgOtx/arcgis/rest/services/Municipal_Address_Feature_Layer/FeatureServer/0", fields:"COMPLETE", txt:p=>p.COMPLETE},
    credit:"Contains information licensed under the Open Data Licence – The Corporation of the City of Thunder Bay", terms:"https://www.thunderbay.ca/en/city-services/resources/City-of-Thunder-Bay-Open-Data-Licence.pdf"},
  london:{lo:/^CITY OF LONDON$/i, name:"London", pic:"https://maps.london.ca/server/rest/services/OpenData/OpenData_BaseMaps/MapServer/export", lyr:53, box:[-81.40,42.81,-81.09,43.08],
    credit:"Property lines: City of London open data, used under the City's Terms of Use", terms:"https://london.ca/government/council-civic-administration/open-data"},
  oshawa:{lo:/^CITY OF OSHAWA$/i, name:"Oshawa", pic:"https://map.oshawa.ca/arcgis/rest/services/Operational/OpenData/MapServer/export", lyr:1, box:[-78.98,43.83,-78.77,44.06],
    credit:"Contains information licensed under the Open Government Licence – The Corporation of the City of Oshawa", terms:"https://map.oshawa.ca/OpenData/Open%20Government%20Licence%20version%202.0%20-%20Oshawa.pdf"}
};
const PBL_GUIDE_="A guide only, not a survey: the lines can be off, and they do not show who owns the land. For ownership, ask the Land Registry Office.";
const PBL_PAGE=1000, PBL_Z=14, PBL_VIEWZ=16;
const _pblWho={}, PBL_V=2;
function pblWho_(bbox){ const key=bbox.map(x=>(+x).toFixed(4)).join(","); if(_pblWho[key]) return _pblWho[key];
  const p=lioResolve_("LIO_Open03").then(ids=>{ const id=ids&&ids["municipal bnd lower and single"]!=null?ids["municipal bnd lower and single"]:14;
    return lioFetchJson_(LIO_BASE+"LIO_Open03/MapServer/"+id+"/query?where="+encodeURIComponent("MUNICIPAL_AREA_EXTENT_TYPE<>'Water'")+"&geometry="+bbox.join(",")+"&geometryType=esriGeometryEnvelope&inSR=4326&spatialRel=esriSpatialRelIntersects&returnGeometry=false&outFields=MUNICIPAL_NAME,UPPER_TIER_MUNICIPALITY&f=json"); })
    .then(j=>{ if(!j||!Array.isArray(j.features)) throw new Error("could not look up the municipality"); const out=[]; j.features.forEach(f=>{ const a=f.attributes||{}, lo=String(a.MUNICIPAL_NAME||"").trim(), up=String(a.UPPER_TIER_MUNICIPALITY||"").trim(); if(lo&&!out.some(x=>x.lo===lo)) out.push({lo,up}); }); return out; });
  _pblWho[key]=p; p.catch(()=>{ delete _pblWho[key]; }); return p; }
function pblOf_(m){ return Object.keys(PBL_WHO_).find(w=>{ const W=PBL_WHO_[w]; return W.up?W.up.test(m.up):W.lo.test(m.lo); }); }
async function pblPts_(P,bbox){ const oid=P.oid||"OBJECTID", m=0.003, b=[bbox[0]-m,bbox[1]-m,bbox[2]+m,bbox[3]+m], out=[]; let off=0;
  for(let i=0;i<LIO_MAX_PAGES;i++){
    const j=await lioFetchJson_(P.url+"/query?"+["where="+encodeURIComponent(P.where||"1=1"),"geometry="+b.map(x=>+x.toFixed(6)).join(","),"geometryType=esriGeometryEnvelope","inSR=4326","spatialRel=esriSpatialRelIntersects","outFields="+oid+","+P.fields,
      "returnGeometry=true","outSR=4326","geometryPrecision=6","orderByFields="+oid,"resultOffset="+off,"resultRecordCount="+PBL_PAGE,"f=json"].join("&"),CA_TIMEOUT_MS);
    if(!j||!Array.isArray(j.features)) throw new Error("no addresses in the reply");
    j.features.forEach(f=>{ const g=f.geometry||{}, t=pblAddr_(P.txt(f.attributes||{})); if(t&&isFinite(g.x)&&isFinite(g.y)) out.push([+g.x,+g.y,t]); });
    off+=j.features.length; if(!j.features.length||(!j.exceededTransferLimit&&j.features.length<PBL_PAGE)) return out; }
  throw new Error("too many addresses"); }
function pblAddr_(t){ const x=String(t||"").replace(/\s+/g," ").trim(); return x&&x===x.toUpperCase()?lioTc_(x):x; }
function pblJoin_(feats,pts){ const B=feats.map(f=>{ let w=1/0,s=1/0,e=-1/0,n=-1/0; f.geometry.coordinates.forEach(pg=>pg[0].forEach(q=>{ if(q[0]<w)w=q[0]; if(q[0]>e)e=q[0]; if(q[1]<s)s=q[1]; if(q[1]>n)n=q[1]; })); return {f,w,s,e,n,a:f.properties.AREA_HA,l:[]}; });
  pts.forEach(p=>{ let best=null; for(const b of B){ if(p[0]<b.w||p[0]>b.e||p[1]<b.s||p[1]>b.n||(best&&b.a>=best.a)) continue; if(b.f.geometry.coordinates.some(pg=>caIn_(p,pg[0])&&!pg.slice(1).some(h=>caIn_(p,h)))) best=b; } if(best&&best.l.indexOf(p[2])<0) best.l.push(p[2]); });
  B.forEach(b=>{ if(!b.l.length) return; b.l.sort((x,y)=>x.localeCompare(y,"en",{numeric:true})); b.f.properties.ADDRESS=b.l.slice(0,3).join(", ")+(b.l.length>3?" and "+(b.l.length-3)+" more":""); }); }
async function pblPart_(w,bbox){ const W=PBL_WHO_[w]; if(W.pic) return {feats:[],cut:false};
  const pp=W.pts?pblPts_(W.pts,bbox).catch(()=>null):null, oid=W.oid||"OBJECTID", out=[], seen=new Set(), all=[-180,-90,180,90]; let off=0, cut=true;
  for(let i=0;i<LIO_MAX_PAGES;i++){
    const j=await lioFetchJson_(W.url+"/query?"+["where="+encodeURIComponent(W.where||"1=1"),"geometry="+bbox.join(","),"geometryType=esriGeometryEnvelope","inSR=4326","spatialRel=esriSpatialRelIntersects","outFields="+oid+(W.fields?","+W.fields:""),
      "returnGeometry=true","outSR=4326","geometryPrecision=6","maxAllowableOffset=0.000003","orderByFields="+oid,"resultOffset="+off,"resultRecordCount="+PBL_PAGE,"f=json"].join("&"),CA_TIMEOUT_MS);
    if(!j||!Array.isArray(j.features)) throw new Error("no features in the reply");
    j.features.forEach(f=>{ const a=f.attributes||{}, geo=caGeom_((f.geometry||{}).rings,j.transform,all); if(!geo) return;
      const sig=JSON.stringify(geo.coordinates); if(seen.has(sig)) return; seen.add(sig);
      let m2=0; geo.coordinates.forEach(pg=>pg.forEach((r,k)=>{ const x=Math.abs(caArea_(r))*111320*111132*Math.cos(r[0][1]*Math.PI/180); m2+=k?-x:x; }));
      const pr={PARCEL:w+":"+a[oid], MUNICIPALITY:W.name}, ad=W.addr?pblAddr_(W.addr(a)):""; if(ad) pr.ADDRESS=ad; pr.AREA_HA=+(m2/1e4).toFixed(m2<1e4?3:2);
      out.push({type:"Feature",properties:pr,geometry:geo}); });
    off+=j.features.length; if(!j.features.length||(!j.exceededTransferLimit&&j.features.length<PBL_PAGE)){ cut=false; break; } }
  const pt=pp?await pp:[]; if(pt) pblJoin_(out,pt); else out.forEach(f=>{ f.properties.NO_ADDR=1; });
  return {feats:out,cut,adBad:!pt}; }
async function pblFetch_(L_,bbox){ const ms=await pblWho_(bbox), cov={ok:[],no:[],none:!ms.length};
  ms.forEach(m=>{ const w=pblOf_(m), to=w?cov.ok:cov.no, v=w||propLocName_(m.lo); if(to.indexOf(v)<0) to.push(v); });
  const got=await Promise.all(cov.ok.map(w=>pblPart_(w,bbox).catch(e=>{ throw new Error(PBL_WHO_[w].name+"'s map did not answer ("+String(e&&e.message||e).slice(0,40)+")"); })));
  return {type:"FeatureCollection",features:[].concat(...got.map(g=>g.feats)),cut:got.some(g=>g.cut),cov:Object.assign(cov,{v:got.some(g=>g.adBad)?0:PBL_V})}; }
function pblCovTxt_(cov){ const a=[]; if(cov.none) return "No municipality covers this place, so there is no property map here.";
  if(cov.ok.length) a.push("From "+cov.ok.map(w=>PBL_WHO_[w]?PBL_WHO_[w].name:w).join(" and ")+".");
  if(cov.ok.some(w=>(PBL_WHO_[w]||{}).pic)) a.push(cov.ok.filter(w=>(PBL_WHO_[w]||{}).pic).map(w=>PBL_WHO_[w].name).join(" and ")+": lines only, nothing to tap, and they need signal."+(_pblPicBad?" ⚠ They did not come just now.":""));
  if(cov.no.length) a.push("⚠ No property map the app may use for "+cov.no.join(" or ")+", so no lines there.");
  return a.join(" "); }
const GE_SURF_=[["#66bb6a","Till",/till/i],["#ffd54f","Sand (lake, sea or wind)",/coarse|eolian/i],["#5c6bc0","Silt and clay (lake or sea)",/fine-textured/i],["#ff8a65","Sand and gravel (meltwater)",/glaciofluvial|ice-contact/i],["#26c6da","River deposits",/alluvial/i],["#6d4c41","Peat and muck",/organic/i],["#e53935","Bedrock at or near the surface",/bedrock/i],["#b0bec5","Other",/./]];
const GE_KARST_=[["#d50000","Known",/^known/i],["#ff6d00","Inferred",/^inferred/i],["#ffd600","Potential",/./]];
function geCol_(k,pr){ const v=String((pr||{})[k==="surf"?"Deposit":"KARST"]||""), T=k==="surf"?GE_SURF_:GE_KARST_; return T.find(x=>x[2].test(v))||T[T.length-1]; }
const PV_TEMP_=[["#2979ff","Cold"],["#1de9b6","Cool"],["#ff5252","Warm"],["#90a4ae","Not known"]];
function pvStream_(pr){ const t=String((pr||{}).THERMAL_REGIME||"").toLowerCase(); return PV_TEMP_.find(x=>x[1].toLowerCase()===t)||PV_TEMP_[3]; }
function pvMany_(k, fs){ const seen={}, o=[]; fs.forEach(f=>{ const p=f.properties||{}, y=+(p.YEAR_OF_EVENT||p.FIRE_YEAR)||0; let t;
    if(k==="fires"){ const c={LTG:"started by lightning",REC:"started by recreation",RES:"started by a resident",RWY:"started by a railway"}[p.FIRE_GENERAL_CAUSE_CODE]||"", h=+p.FIRE_FINAL_SIZE; t=[h>0?h+" ha burned":"Burned",c].filter(Boolean).join(", "); }
    else t=[pvPest_(p.FOREST_INSECT_NAME||p.FOREST_DISEASE_NAME||"Not named"),String(p.FOREST_DAMAGE_RANKING||"").replace(/-/g," to ").toLowerCase()].filter(Boolean).join(", ");
    const id=y+"|"+t; if(seen[id]) return; seen[id]=1; o.push([y,t]); }); return o.sort((a,b)=>b[0]-a[0]).map(([y,t])=>[y?String(y):"Year not given",t]); }
function pvPest_(n){ return /^gypsy moth$/i.test(n)?"Spongy moth (formerly gypsy moth)":n; }
const DW_KEY_="liow:deer", DW_DAYS_=30, DW_STY_={yard:{color:"#b71c1c",fillColor:"#ef5350"}, area:{color:"#ffb300",fillColor:"#ffd54f"}};
function dwYard_(f){ return /Yard/i.test(String((f&&f.properties||{}).WILDLIFE_ACTIVITY_TYPE||"")); }
function dwStyle_(f,thin){ const y=dwYard_(f), c=DW_STY_[y?"yard":"area"]; return {color:c.color, fillColor:c.fillColor, weight:thin?1:2, opacity:0.9, fillOpacity:y?0.35:0.25, dashArray:null}; }
async function dwFetch_(){ const L_=LIO_LAYERS.find(x=>x.k==="deer"), ids=await lioResolve_(L_.svc), id=(ids&&ids[L_.name.toLowerCase()]!=null)?ids[L_.name.toLowerCase()]:L_.id, base=LIO_BASE+L_.svc+"/MapServer/"+id+"/query?where="+encodeURIComponent(L_.where);
  const c=await lioFetchJson_(base+"&returnCountOnly=true&f=json"), n=+(c&&c.count); if(!(n>0)) throw new Error("no count in the reply");
  const pages=[]; for(let o=0;o<n;o+=LIO_PAGE) pages.push(o); const got=[], seen={}; let i=0;
  const run=async()=>{ while(i<pages.length){ const k=i++, j=await lioFetchJson_(base+"&outFields="+L_.fields+"&returnGeometry=true&outSR=4326&geometryPrecision=5&maxAllowableOffset=0.0003&orderByFields=OBJECTID&resultOffset="+pages[k]+"&resultRecordCount="+LIO_PAGE+"&f=geojson",60000); got[k]=(j&&j.features)||[]; } };
  await Promise.all([run(),run()]);
  const fs=[]; got.forEach(p=>p.forEach(f=>{ const o=(f.properties||{}).OGF_ID; if(o==null||seen[o]||!f.geometry) return; seen[o]=1; fs.push({type:"Feature",properties:f.properties,geometry:f.geometry}); }));
  if(fs.length<n) throw new Error("only "+fs.length+" of "+n+" came");
  return {v:1, at:Date.now(), fs}; }
const LIO_FLD={OFFICIAL_NAME_LABEL:"Name", WATERCOURSE_TYPE:"Type", WATERBODY_TYPE:"Type", PERMANENCY:"Permanency", WETLAND_TYPE:"Type", WETLAND_SIGNIFICANCE:"Significance",
  EVALUATED_WETLAND_NAME:"Name", LOT_IDENT:"Lot", CONCESSION_IDENT:"Concession", GEOGRAPHIC_TOWNSHIP_NAME:"Township", ROAD_ELEMENT_TYPE:"Road type", ELEVATION:"Elevation (m)",
  BUILDING_TYPE:"Type", WOODED_AREA_TYPE:"Type"};
function lioTc_(v){ return String(v).toLowerCase().replace(/(^|[\s\-'(\/])([a-z])/g,(m,a,c)=>a+c.toUpperCase()); }
const LIO_DRAIN_={R:"Rapidly drained",W:"Well drained",MW:"Moderately well drained",I:"Imperfectly drained",P:"Poorly drained",VP:"Very poorly drained",VA:"Variable",WA:"Water"};
function lioPlainRows_(k, pr){ const v=f=>{ const x=pr[f]; return (x==null||String(x).trim()==="")?"":String(x).trim(); }, rows=[], add=(a,b)=>{ if(b) rows.push([a,b]); };
  switch(k){
    case "lots": add("Lot",v("LOT_IDENT").replace(/^LOT\s*/i,"")); add("Concession",v("CONCESSION_IDENT").replace(/^CON\s*/i,"")); add("Geographic township",v("GEOGRAPHIC_TOWNSHIP_NAME")&&lioTc_(v("GEOGRAPHIC_TOWNSHIP_NAME"))); return rows;
    case "roads": return rows;
    case "water": { add("Name",v("OFFICIAL_NAME_LABEL")); const t=v("WATERCOURSE_TYPE");
      add("Type",/virtual flow/i.test(t)?"Flow path through a lake or wetland (mapped centre line)":/virtual connector/i.test(t)?"Mapped link between two waters":t);
      add("Flow",/intermittent/i.test(v("PERMANENCY"))?"Intermittent — dry part of the year":v("PERMANENCY")); return rows; }
    case "waterbody": add("Name",v("OFFICIAL_NAME_LABEL")); add("Type",v("WATERBODY_TYPE")); add("Water",/intermittent/i.test(v("PERMANENCY"))?"Intermittent — dry part of the year":v("PERMANENCY")); return rows;
    case "wetland": { add("Name",v("EVALUATED_WETLAND_NAME")); const t=v("WETLAND_TYPE"); add("Type",/^unknown$/i.test(t)?"Not recorded":t);
      const g=v("WETLAND_SIGNIFICANCE"); add("Status",/provincial/i.test(g)?"Provincially significant wetland (PSW)":/evaluated.*other|other/i.test(g)?"Evaluated — not provincially significant":/not|un/i.test(g)?"Not evaluated":g); return rows; }
    case "contour": { const e=+v("ELEVATION"); add("Elevation",isFinite(e)&&v("ELEVATION")!==""?Math.round(e)+" m above sea level":""); return rows; }
    case "building": add("Type",/^unknown$/i.test(v("BUILDING_TYPE"))?"":v("BUILDING_TYPE")); if(!rows.length) add("What","A building outline (mapped from air photos)"); return rows;
    case "woodland": { const t=v("WOODED_AREA_TYPE"); add("Type",/^treed$/i.test(t)?"Woodland (treed)":t); return rows; }
    case "soils": { for(const n of [1,2,3]){ const nm=v("SOIL_NAME"+n), pc=+v("PERCENT"+n); if(nm&&!(pc===0&&n>1)) add(n===1?"Soil":"…with",lioTc_(nm)+(pc>0&&pc<100?" ("+pc+" %)":"")); }
      const d=v("DRAINAGE1").toUpperCase(); add("Drainage",LIO_DRAIN_[d]||d); return rows; }
    case "physio": add("Region",v("REGION")||gxPickTxt_(pr,[/^REGION$/i,/REGION/i,/PHYSIO/i,/NAME/i])); return rows;
    case "landform": add("Landform",v("DESCRIPTION")||gxPickTxt_(pr,[/^DESCRIPTION$/i,/DESC/i,/LANDFORM/i,/FORM/i,/TYPE/i,/NAME/i])); return rows;
    case "ecodist": add("Ecodistrict",[v("ECODISTRICT_NAME"),v("ECODISTRICT_CODE")&&"("+v("ECODISTRICT_CODE")+")"].filter(Boolean).join(" ")); add("Ecoregion",[v("ECOREGION_NAME"),v("ECOREGION_CODE")&&"("+v("ECOREGION_CODE")+")"].filter(Boolean).join(" ")); return rows;
    case "watershed": add("Watershed",v("WATERSHED_NAME")); add("Code",v("WATERSHED_CODE")); return rows;
    case "ansi": add("Name",v("ANSI_NAME")); add("Type",v("CLASS_SUBTYPE")); add("Significance",v("ANSI_SIGNIFICANCE")); return rows;
    case "nhs": add("Name",v("AREA_NAME")); add("Type",v("AREA_TYPE").replace(/\s*\(Undifferentiated\)/i,"").replace(/^NHS Area$/i,"Natural heritage system area")); add("Plan",v("ENABLING_PLAN")); return rows;
    case "orm": add("Designation",v("LAND_USE_DESIGNATION")); return rows;
    case "greenbelt": case "nep": add("Designation",v("DESIGNATION")); return rows;
    case "ppark": add("Name",v("PROTECTED_AREA_NAME_ENG")&&lioTc_(v("PROTECTED_AREA_NAME_ENG")).replace(/\s*\([^)]*\)\s*$/,"")); add("Class",v("PROVINCIAL_PARK_CLASS_ENG")); return rows;
    case "cres": add("Name",v("PROTECTED_AREA_NAME_ENG")&&lioTc_(v("PROTECTED_AREA_NAME_ENG"))); return rows;
    case "ca": add("Name",v("COMMON_NAME")||v("LEGAL_NAME")); return rows;
    case "colony": case "raptor": { add("What",v("WILDLIFE_ACTIVITY_TYPE").replace("Site/Colony","colony").replace(/^Unidentified/,"Unidentified")); add("Suitable today",/unsuitable/i.test(v("HABITAT_QUALIFICATION"))?"No":/^presently suitable/i.test(v("HABITAT_QUALIFICATION"))?"Yes":""); add("Mapped",v("LOCATION_ACCURACY")); const d=+v("VERIFICATION_STATUS_DATE"); add("Checked",/^unverified$/i.test(v("VERIFICATION_STATUS_FLG"))?"Not confirmed by the province":d>0?new Date(d).getUTCFullYear()+"":""); return rows; }
    case "sar": add("What","A tracked species was recorded in this square"); add("Square",v("MGRS_NAD83_IDENT")); return rows;
    case "pwzone": add("Zone",v("ZONE_UNIT_IDENT")); add("Set",v("ZONE_SET_DESCR").replace(/\bPw\b/,"white pine")); return rows;
    case "stream": add("Name",v("OFFICIAL_WATERBODY_NAME")); add("Temperature",pvStream_(pr)[1]); add("Fish recorded",v("FISH_SPECIES_SUMMARY").replace(/,\s*/g,", ")); return rows;
    case "tile": add("Type",v("TILE_SYSTEM_TYPE")); add("Installed",v("YEAR_OF_INSTALLATION")); return rows;
    case "cdrain": add("Name",v("OFFICIAL_NAME")); add("Status",v("LEGAL_STATUS")); add("Type",v("DRAIN_TYPE")); add("Flow",v("DRAIN_PERMANENCY")); return rows;
    case "trail": add("Name",v("TRAIL_NAME")); add("Run by",v("TRAIL_ASSOCIATION")); add("Uses",v("PERMITTED_USES").replace(/,\s*/g,", ")); add("On a road",v("ON_ROAD_FLG")); return rows;
    case "util": add("Type",v("CLASS_SUBTYPE").replace(/^Unknown /,"")); add("Mapped",v("LOCATION_ACCURACY")); return rows;
    case "pits": add("Type",v("OPERATION_TYPE")); add("Status",v("CURRENT_STATUS")&&v("CURRENT_STATUS").charAt(0)+v("CURRENT_STATUS").slice(1).toLowerCase()); add("Held by",v("CLIENT_NAME")); add("Licensed area",+v("LICENCED_AREA")>0?v("LICENCED_AREA")+" ha":""); add("Digging",v("WATER_STATUS")); return rows;
    case "crown": add("Kind",v("KIND")); add("Held by",v("TITLE_HOLDER")); return rows;
    case "muni": add("Municipality",lioTc_(v("MUNICIPAL_NAME"))); add("In",v("UPPER_TIER_MUNICIPALITY")&&lioTc_(v("UPPER_TIER_MUNICIPALITY"))); return rows;
    case "wmu": add("Unit",v("OFFICIAL_NAME")); return rows;
    case "surf": { const d=v("Deposit").replace(/^(.+)\1$/,"$1"); add("Deposit",d); add("Made of",v("Material")); if(v("Description").toLowerCase()!==v("Material").toLowerCase()) add("Details",v("Description")); return rows; }
    case "bedrock": add("Rock",v("ROCKTYPE_P")); add("Unit",v("STRAT_P")); add("Age",lioTc_(v("EPOCH_P")||v("PERIOD_P")||v("ERA_P")||v("EON_P"))); return rows;
    case "karst": add("Karst",geCol_("karst",pr)[1]); add("Rock",v("FORMATION")||v("PRIMARY_LITHO")); add("Evidence",v("EVIDENCE")); add("Details",v("DESCRIPTION")); add("Soil cover",v("DRIFT")); return rows;
    case "cave": { const t=v("FEATURE"); add("What",t&&t.charAt(0).toUpperCase()+t.slice(1)); add("Details",v("DESCRIPTION")); add("Source",v("SOURCE")); return rows; }
    case "mpark": add("Name",v("OFFICIAL_NAME")); return rows;
    case "deer": { const t=v("WILDLIFE_ACTIVITY_TYPE"), W2="Deer wintering area (Stratum 2), the wider winter range"; add("Designation",/Yard/i.test(t)?"Deer yard (Stratum 1), the core winter shelter":/Wintering/i.test(t)?W2:t); if(pr.ALSO2) add("Also inside",W2);
      add("Suitable today",/unsuitable/i.test(v("HABITAT_QUALIFICATION"))?"No":/^presently suitable/i.test(v("HABITAT_QUALIFICATION"))?"Yes":""); add("Habitat rating",v("HABITAT_RANK")); add("Deer density",/^(high|low|medium|moderate) density area$/i.test(v("GENERAL_COMMENTS"))?v("GENERAL_COMMENTS").split(" ")[0]:"");
      add("Mapped",v("LOCATION_ACCURACY")); const d=+v("VERIFICATION_STATUS_DATE"); if(/^verified$/i.test(v("VERIFICATION_STATUS_FLG"))||!v("VERIFICATION_STATUS_FLG")) add("Checked",d>0?new Date(d).getUTCFullYear()+"":""); else add("Checked","Not confirmed by the province"); return rows; }
    case "parcel": { add("Address",v("ADDRESS")||(pr.NO_ADDR?"did not come, turn the layer off and on to try again":"")); const h=+v("AREA_HA"); add("Area",h>0?(h<1?h.toFixed(3):h.toFixed(2))+" ha ("+(h*2.47105).toFixed(h<1?2:1)+" ac)":""); add("From",v("MUNICIPALITY")); return rows; }
    case "careg": case "caflood": case "cawet": case "caslope": case "wellhead": case "hva": case "sgra": add("Authority",v("AUTHORITY")); add("Around",v("AROUND")); add("Zone",v("ZONE")); add("Score (10 = most at risk)",v("SCORE")); add("Because of",v("BECAUSE_OF")); add("Mapping",v("MAPPED")); return rows;
  }
  Object.keys(pr).filter(f=>!/^(OGF_ID|OBJECTID|FID|Shape.*|GlobalID|.*_ID|UNIT|REGIONS_|PHYSIO_POLY_|AREA|PERIMETER|SYSTEM_.*|.*_DATE)$/i.test(f)&&v(f)!=="").forEach(f=>add(LIO_FLD[f]||lioTc_(f.replace(/_/g," ")),v(f)));
  return rows; }
function propLocName_(full){ const s=String(full||"").replace(/\s+/g," ").trim(); if(!s) return "";
  const m=s.match(/^(.*?)\s+OF\s+(?:THE\s+)?(.+)$/i); if(!m) return lioTc_(s);
  const pre=m[1].toUpperCase(), nm=lioTc_(m[2]).replace(/ (And|Of|The) /g,(x,w)=>" "+w.toLowerCase()+" ");
  if(/REGIONAL/.test(pre)) return nm+" Region";
  if(/UNITED COUNTIES/.test(pre)) return nm+" Counties";
  if(/COUNTY/.test(pre)) return nm+" County";
  if(/^DISTRICT$/.test(pre)) return nm+" District";
  return nm; }
const MERC_HALF_=20037508.342789244;
function imgBBox3857_(x,y,z){ const span=(MERC_HALF_*2)/Math.pow(2,z), xmin=-MERC_HALF_+x*span, ymax=MERC_HALF_-y*span; return [xmin,ymax-span,xmin+span,ymax].join(","); }
const TER_URL="https://ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/Elevation/Ontario_DTM_LidarDerived/ImageServer";
const TER_RULE=encodeURIComponent(JSON.stringify({rasterFunction:"Stretch",rasterFunctionArguments:{StretchType:5,Statistics:[[120,240,200,20]],DRA:false,Min:0,Max:255,Raster:{rasterFunction:"Multidirectional Hillshade"}},outputPixelType:"U8"}));
function terTileUrl_(x,y,z){ return TER_URL+"/exportImage?bbox="+imgBBox3857_(x,y,z)+"&bboxSR=3857&imageSR=3857&size=256,256&format=jpgpng&renderingRule="+TER_RULE+"&f=image"; }
const LID_BASE="https://ws.geoservices.lrc.gov.on.ca/arcgis5/rest/services/Elevation/", LID_PX=0.5, LID_BLOCK=800, LID_MAX=12e6, LID_R=11.3, LID_OFF=5, LID_KM=6378137, LID_GMAX=4e5, LID_SLOPE=5, LID_TREE=5, LID_LOW=1, LID_NEAR=40, LID_MINP=10, LID_FAR=.4, LID_CELL=3, LID_GAPR=3, LID_GAP=100, LID_HMAX=2e5;
function lidGpx_(dx,dy){ return [.5,1,2].find(p=>dx*dy/p/p<=LID_GMAX)||4; }
const LID_RULE=encodeURIComponent(JSON.stringify({rasterFunction:"Arithmetic",rasterFunctionArguments:{Raster:"$$",Raster2:10,Operation:3},outputPixelType:"S16"}));
var _lid=null, _lidTmp=[], _lidWait=20000, _lidKind="tree", _lidKeep=null, _lidPl={};
function lidXY_(lat,lon){ return [lon*Math.PI/180*LID_KM, Math.log(Math.tan(Math.PI/4+lat*Math.PI/360))*LID_KM]; }
async function lidBlock_(x0,yTop,w,h,job){
  const q="/ImageServer/exportImage?bbox="+[x0,yTop-h*LID_PX,x0+w*LID_PX,yTop].join(",")+"&bboxSR=3857&imageSR=3857&size="+w+","+h+"&format=bsq&pixelType=S16&interpolation=RSP_NearestNeighbor&renderingRule="+LID_RULE+"&f=image", n=w*h, need=n*2+n/8;
  const [g,s]=await Promise.all(["Ontario_DTM_LidarDerived","Ontario_DSM_LidarDerived"].map(k=>lidAsk_(LID_BASE+k+q,need,job)));
  const G=new Int16Array(g,0,n), S=new Int16Array(s,0,n), gm=new Uint8Array(g,n*2), sm=new Uint8Array(s,n*2), out=new Float32Array(n);
  for(let i=0;i<n;i++){ const b=128>>(i&7), d=(S[i]-G[i])/10; out[i]=(gm[i>>3]&b)&&(sm[i>>3]&b)&&d>-50&&d<100?Math.max(0,d):NaN; }
  return out; }
async function lidGround_(x0,yTop,w,h,job,px){ const n=w*h, b=await lidAsk_(LID_BASE+"Ontario_DTM_LidarDerived/ImageServer/exportImage?bbox="+[x0,yTop-h*px,x0+w*px,yTop].join(",")+"&bboxSR=3857&imageSR=3857&size="+w+","+h+"&format=bsq&pixelType=F32&interpolation=RSP_NearestNeighbor&f=image",n*4+n/8,job);
  const E=new Float32Array(b.slice(0,n*4)), m=new Uint8Array(b,n*4); for(let i=0;i<n;i++) if(!(m[i>>3]&(128>>(i&7)))||!(E[i]>-500&&E[i]<9000)) E[i]=NaN; return E; }
async function lidGrid_(x0,y0,x1,y1,job,say,gpx){
  const px=gpx||LID_PX, w=Math.max(8,Math.ceil((x1-x0)/px/8)*8), h=Math.max(8,Math.ceil((y1-y0)/px/8)*8); if(w*h>LID_MAX) throw new Error("big");
  const H=new Float32Array(w*h).fill(NaN), todo=[]; for(let y=0;y<h;y+=LID_BLOCK) for(let x=0;x<w;x+=LID_BLOCK) todo.push([x,y,Math.min(LID_BLOCK,w-x),Math.min(LID_BLOCK,h-y)]);
  const all=todo.length; let done=0;
  const run=async()=>{ while(todo.length){ const [x,y,bw,bh]=todo.shift(), b=await (gpx?lidGround_(x0+x*px,y1-y*px,bw,bh,job,px):lidBlock_(x0+x*px,y1-y*px,bw,bh,job)); for(let r=0;r<bh;r++) H.set(b.subarray(r*bw,(r+1)*bw),(y+r)*w+x); done++; if(say) say(done,all); } };
  await Promise.all([run(),run(),run()]); return {x0,y0:y1,px,w,h,H}; }
const ROOF_MIN=2, ROOF_RMS=.18, ROOF_STEEP=1.6, ROOF_LOOSE=.15, ROOF_AREA=20, ROOF_LINE=3, ROOF_EDGE=9;
const ROOF_SMALL=[3,5,8,6,4,.08];
function roofSmall_(G,L,c2,cell){ const [a,b,t,low,near,even]=ROOF_SMALL, w=G.w, h=G.h, B=G.B, H=G.H, R=Math.ceil(near/cell), take=q=>{ for(const i of q) B[i]=3; }, rough=q=>{ let t=0, k=0; for(const i of q){ const x=i%w; if(!x||x===w-1||i<w||i>=w*(h-1)) continue; let s=0, u=0, v=0, z=0; for(let d=-1;d<=1;d++) for(let c=-1;c<=1;c++){ const e=H[i+d*w+c]; s+=e; u+=c*e; v+=d*e; z+=e*e; } if(z===z){ t+=Math.sqrt(Math.max(0,(z-s*s/9-(u*u+v*v)/6)/9)); k++; } } return k?t/k:0; }; if(!L.length) return;
  let P=L.map(q=>{ let z=0; for(const i of q) z+=H[i]; return {q,A:q.length*c2,low:z/q.length<low}; }).filter(p=>{ if(p.low&&p.A>=b&&rough(p.q)<even){ take(p.q); return false; } return p.low||p.A>=t; });
  for(let k=0;k<3&&P.length;k++){ const n=P.length; P=P.filter(p=>{ for(const i of p.q){ const x=i%w, y=(i-x)/w; for(let v=Math.max(0,y-R);v<=Math.min(h-1,y+R);v+=2) for(let u=Math.max(0,x-R);u<=Math.min(w-1,x+R);u+=2) if(B[v*w+u]===3&&(u-x)*(u-x)+(v-y)*(v-y)<=R*R){ take(p.q); return false; } } return true; }); if(P.length===n) break; } }
function lidRoof_(G,cos,line){ const w=G.w, h=G.h, H=G.H, B=G.B=new Uint8Array(w*h), S0=new Float64Array(w), S1=new Float64Array(w), S2=new Float64Array(w), c2=Math.pow(G.px*cos,2), cell=G.px*cos, st=Math.pow(ROOF_STEEP*G.px*cos,2), from=line?2:0, to=line?h-2:h, X=x=>x<0?0:x>=w?w-1:x; let all=0, any=false;
  for(let y=from;y<to;y++){ S0.fill(0); S1.fill(0); S2.fill(0); for(let k=-2;k<=2;k++){ const r=Math.max(0,Math.min(h-1,y+k))*w; for(let x=0;x<w;x++){ const z=H[r+x]; if(z===z){ S0[x]+=z; S1[x]+=k*z; S2[x]+=z*z; } } }
    for(let x=0;x<w;x++){ if(!(H[y*w+x]>ROOF_MIN)) continue; const a=X(x-2), b=X(x-1), d=X(x+1), e=X(x+2), s=S0[a]+S0[b]+S0[x]+S0[d]+S0[e], gx=(2*(S0[e]-S0[a])+S0[d]-S0[b])/50, gy=(S1[a]+S1[b]+S1[x]+S1[d]+S1[e])/50;
      const gg=gx*gx+gy*gy; if(gg>=st) continue; const t=ROOF_RMS+ROOF_LOOSE*Math.max(0,Math.sqrt(gg)/cell-.5); if(S2[a]+S2[b]+S2[x]+S2[d]+S2[e]-s*s/25-50*gg<25*t*t){ B[y*w+x]=1; any=true; } } }
  if(!any) return 0; const need=(line?ROOF_LINE:ROOF_AREA)/c2, Q=[], L=[];
  for(let i=0;i<B.length;i++) if(B[i]===1){ Q.length=0; Q.push(i); B[i]=2; for(let q=0;q<Q.length;q++){ const c=Q[q], x=c%w; if(x&&B[c-1]===1){ B[c-1]=2; Q.push(c-1); } if(x<w-1&&B[c+1]===1){ B[c+1]=2; Q.push(c+1); } if(c>=w&&B[c-w]===1){ B[c-w]=2; Q.push(c-w); } if(c+w<B.length&&B[c+w]===1){ B[c+w]=2; Q.push(c+w); } } if(Q.length>=need) for(const c of Q) B[c]=3; else if(!line&&Q.length*c2>=ROOF_SMALL[0]) L.push(Q.slice()); }
  roofSmall_(G,L,c2,cell);
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x; if(B[i]!==3||((!x||B[i-1]===3)&&(x===w-1||B[i+1]===3)&&(!y||B[i-w]===3)&&(y===h-1||B[i+w]===3))) continue; for(let b=-3;b<=3;b++){ const r=y+b, m=3-Math.abs(b); if(r<0||r>=h) continue; for(let a=Math.max(0,x-m);a<=Math.min(w-1,x+m);a++) if(B[r*w+a]!==3&&H[r*w+a]>1) B[r*w+a]=4; } }
  for(let i=0;i<B.length;i++) if(B[i]>2){ B[i]=1; all++; } else B[i]=0; return all; }
const WIRE_MIN=4, WIRE_LOW=3, WIRE_TOL=1.2, WIRE_PASS=[[15,.5],[30,.35]], WIRE_DIR=36;
async function lidWires_(G,cos){ const w=G.w, h=G.h, H=G.H, B=G.B, c=G.px*cos, F=x=>Math.floor(x+.5), m=Math.round(.9/c), far=Math.max(...WIRE_PASS.map(p=>Math.round(p[0]/2/c)))+Math.ceil(2.4/c)+2, W=w+2*far, K=new Uint8Array(W*(h+2*far)).fill(4); let all=0, any=false;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x, z=H[i], q=(y+far)*W+x+far; K[q]=(z>=WIRE_LOW?0:1)|(z>=WIRE_MIN?2:0)|(B[i]===1?4:0); if(z>=WIRE_MIN) any=true; } if(!any) return 0;
  const ring=[], P=WIRE_PASS.map(([L,s])=>{ const half=Math.round(L/2/c), n=2*half+1; return {half,n,need:s*n,ok:new Uint8Array(n),zz:new Float64Array(n),T:[]}; }), D=[]; for(let k=0;k<16;k++) ring.push(F(2.4/c*Math.sin(k*Math.PI/8))*W+F(2.4/c*Math.cos(k*Math.PI/8)));
  for(let k=0;k<WIRE_DIR;k++){ const dx=Math.cos(k*Math.PI/WIRE_DIR), dy=Math.sin(k*Math.PI/WIRE_DIR); D.push([dx,dy]); P.forEach(p=>{ const t=new Int32Array(p.n*7); for(let s=0;s<p.n;s++){ const u=s-p.half; [0,1,-1,1.6/c,-1.6/c,2.4/c,-2.4/c].forEach((o,e)=>{ t[s*7+e]=F(dy*u+o*dx)*W+F(dx*u-o*dy); }); } p.T.push(t); }); }
  let t0=Date.now(); for(let y=0;y<h;y++){ if(Date.now()-t0>80){ await new Promise(z=>setTimeout(z,0)); t0=Date.now(); }
   for(let x=0;x<w;x++){ const i=(y+far)*W+x+far; if((K[i]&6)!==2) continue; let q=0; for(let k=0;k<16;k++) q+=K[i+ring[k]]&1; if(q<9.6) continue;
    for(const p of P) for(let k=0;k<WIRE_DIR;k++){ const {half,n,need,ok,zz}=p, t=p.T[k], e=half*7; if(!(K[i+t[e+3]]&K[i+t[e+4]]&K[i+t[e+5]]&K[i+t[e+6]]&1)) continue; let good=0;
      for(let s=0,j=0;s<n;s++,j+=7){ const a=K[i+t[j]]; if(!(a&4)&&((a|K[i+t[j+1]]|K[i+t[j+2]])&2)&&(K[i+t[j+3]]&K[i+t[j+4]]&K[i+t[j+5]]&K[i+t[j+6]]&1)){ ok[s]=1; good++; } else{ ok[s]=0; if(good+n-1-s<need) break; } }
      if(good<need) continue; let a=0,b=0,d=0,f=0; for(let s=0;s<n;s++) if(ok[s]){ let z=0; for(let g=0;g<3;g++){ const v=i+t[s*7+g], Y=Math.floor(v/W)-far, X=v%W-far; if(X>=0&&Y>=0&&X<w&&Y<h&&H[Y*w+X]>z) z=H[Y*w+X]; } zz[s]=z; a+=s; b+=z; d+=s*s; f+=s*z; }
      const b1=(good*f-a*b)/(good*d-a*a), b0=(b-b1*a)/good; let g=0; for(let s=0;s<n;s++) if(ok[s]&&Math.abs(zz[s]-b0-b1*s)<=WIRE_TOL) g++; if(g<.7*good||g<.85*need) continue; const [dx,dy]=D[k];
      for(let s=0;s<n;s++) if(ok[s]) for(let u=-m;u<=m;u++){ const X=x+F(dx*(s-half)-u*dy), Y=y+F(dy*(s-half)+u*dx); if(X>=0&&Y>=0&&X<w&&Y<h){ const j=Y*w+X; if(H[j]>=WIRE_LOW&&!B[j]){ B[j]=2; all++; } } } } } }
  return all; }
async function lidClean_(G,cos,line){ const n=lidRoof_(G,cos,line)+(line?0:await lidWires_(G,cos)); if(n) for(let i=0;i<G.B.length;i++) if(G.B[i]) G.H[i]=0; return n; }
async function lidTrees_(x0,y0,x1,y1,cos,job,say){ const G=await lidGrid_(x0,y0,x1,y1,job,say); await lidClean_(G,cos); return G; }
function lidRoofAt_(G,lat,lon,r,k){ const H=G.H; G.H=Float32Array.from(G.B,(b,i)=>H[i]===H[i]?(k?b===k:b>0)?1:0:NaN); try{ const v=lidRound_(G,lat,lon,r); return v.length?v.reduce((a,b)=>a+b,0)/v.length:0; } finally{ G.H=H; } }
function lidRound_(G,lat,lon,r){ const c=lidXY_(lat,lon), R=r/Math.cos(lat*Math.PI/180), v=[], cx=(c[0]-G.x0)/G.px-.5, cy=(G.y0-c[1])/G.px-.5, k=R/G.px;
  for(let y=Math.max(0,Math.ceil(cy-k));y<=Math.min(G.h-1,cy+k);y++) for(let x=Math.max(0,Math.ceil(cx-k));x<=Math.min(G.w-1,cx+k);x++) if((x-cx)*(x-cx)+(y-cy)*(y-cy)<=k*k){ const z=G.H[y*G.w+x]; if(z===z) v.push(z); }
  return v; }
function lidInside_(G,polys,at){ const v=[]; polys.forEach(pg=>{ const R=pg.map(r=>r.map(q=>{ const c=lidXY_(q[0],q[1]); return [(c[0]-G.x0)/G.px-.5,(G.y0-c[1])/G.px-.5]; }));
    for(let y=0;y<G.h;y++){ const X=[]; R.forEach(r=>{ for(let i=0,j=r.length-1;i<r.length;j=i++) if((r[i][1]>y)!==(r[j][1]>y)) X.push((r[j][0]-r[i][0])*(y-r[i][1])/(r[j][1]-r[i][1])+r[i][0]); }); X.sort((a,b)=>a-b);
      for(let k=0;k+1<X.length;k+=2) for(let x=Math.max(0,Math.ceil(X[k]));x<=Math.min(G.w-1,X[k+1]);x++){ const z=G.H[y*G.w+x]; if(z===z){ v.push(z); if(at) at(x,y,z); } } } });
  return v; }
function lidStats_(v){ if(!v.length) return null; const t=Float32Array.from(v.filter(z=>z>2)).sort(), at=f=>t[Math.min(t.length-1,Math.floor(f*t.length))], c=t.length/v.length;
  return {n:v.length, cover:c, main:c<.05?null:at(.75), top:t.length?at(.99):null}; }
function lidGaps_(G,polys,cos){ const k=LID_CELL, w=Math.ceil(G.w/k), h=Math.ceil(G.h/k), N=new Uint8Array(w*h), T=new Uint8Array(w*h), O=new Uint8Array(w*h), E=new Uint8Array(w*h), D=new Uint8Array(w*h), disc=[], a1=Math.pow(G.px*cos,2), U=new Uint8Array(w*h); let all=0, roof=0;
  lidInside_(G,polys,(x,y,z)=>{ const i=Math.floor(y/k)*w+Math.floor(x/k); N[i]++; all++; if(z>LID_TREE) T[i]++; else if(G.B&&G.B[y*G.w+x]){ roof++; if(G.B[y*G.w+x]===1){ T[i]++; U[i]++; } else U[i]+=3; } });
  for(let i=0;i<O.length;i++) O[i]=N[i]&&T[i]*2<N[i]?1:0;
  for(let y=-LID_GAPR;y<=LID_GAPR;y++) for(let x=-LID_GAPR;x<=LID_GAPR;x++) if(x*x+y*y<=LID_GAPR*LID_GAPR+1) disc.push([x,y]);
  const R=LID_GAPR; for(let y=R;y<h-R;y++) for(let x=R;x<w-R;x++) if(O[y*w+x]&&disc.every(d=>O[(y+d[1])*w+x+d[0]])) E[y*w+x]=1;
  for(let y=R;y<h-R;y++) for(let x=R;x<w-R;x++) if(E[y*w+x]) disc.forEach(d=>{ D[(y+d[1])*w+x+d[0]]=1; });
  const gaps=[], cells=new Uint8Array(w*h); for(let i=0;i<D.length;i++) if(D[i]===1){ const Q=[i]; D[i]=2; let n=0, sx=0, sy=0; for(let q=0;q<Q.length;q++){ const c=Q[q], x=c%w, y=(c-x)/w; n+=N[c]; sx+=x; sy+=y; [x>0?c-1:-1,x<w-1?c+1:-1,y>0?c-w:-1,y<h-1?c+w:-1].forEach(o=>{ if(o>=0&&D[o]===1){ D[o]=2; Q.push(o); } }); }
    if(n*a1<LID_GAP) continue; Q.forEach(c=>{ cells[c]=1; }); const mx=sx/Q.length, my=sy/Q.length; let b=Q[0], bd=1/0; Q.forEach(c=>{ const x=c%w, d=Math.pow(x-mx,2)+Math.pow((c-x)/w-my,2); if(d<bd){ bd=d; b=c; } }); gaps.push({ha:n*a1/1e4,at:lidLL_(G,(b%w+.5)*k,(Math.floor(b/w)+.5)*k)}); }
  gaps.sort((p,q)=>q.ha-p.ha); return {gaps,ha:gaps.reduce((t,g)=>t+g.ha,0),area:all*a1/1e4,cells,w,h,k,roof:all?roof/all:0,roofs:U.map((u,i)=>u*2>N[i]?1:0)}; }
function lidLL_(G,x,y){ const X=G.x0+x*G.px, Y=G.y0-y*G.px; return [(2*Math.atan(Math.exp(Y/LID_KM))-Math.PI/2)*180/Math.PI, X/LID_KM*180/Math.PI]; }
function lidCov_(v){ let a=0,b=0; v.forEach(z=>{ if(z>=LID_TREE) a++; else if(z>=LID_LOW) b++; }); return {cov:a/v.length,low:b/v.length}; }
function lidCov3_(j){ const a=Math.round(j.cov*100), t=Math.max(a,Math.min(100,Math.round((j.cov+j.low)*100))); return [a,t-a,t]; }
function lidTops_(G,cos,want){ const w=G.w, h=G.h, A=new Float32Array(w*h), S=new Float32Array(w*h), H=G.H, v=i=>{ const z=H[i]; return z===z?z:0; }, px=G.px*cos; let n=0, tops=0, over=0, low=0;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x; A[i]=(2*v(i)+(y?v(i-w):0)+(y<h-1?v(i+w):0))/4; }
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x; S[i]=(2*A[i]+(x?A[i-1]:0)+(x<w-1?A[i+1]:0))/4; }
  const off=[]; for(let y=-12;y<=12;y++) for(let x=-12;x<=12;x++) if(x||y) off.push([x,y,Math.hypot(x,y)*px]); off.sort((a,b)=>a[2]-b[2]);
  want((x,y)=>{ const i=y*w+x, q=H[i]; if(q!==q) return; n++; if(q>=LID_TREE) over++; else if(q>=LID_LOW) low++; const z=S[i]; if(!(z>5)) return; const R=Math.max(1,.6+.06*z);
    for(const o of off){ if(o[2]>R) break; const X=x+o[0], Y=y+o[1]; if(X>=0&&Y>=0&&X<w&&Y<h&&S[Y*w+X]>z) return; } tops++; });
  return {n,over,low,tops}; }
function lidSlope_(G,x,y,cos){ const k=Math.max(1,Math.round(LID_SLOPE/cos/G.px)), i=y*G.w+x; if(x<k||y<k||x>=G.w-k||y>=G.h-k) return NaN; return Math.hypot(G.H[i+k]-G.H[i-k],G.H[i+k*G.w]-G.H[i-k*G.w])/(2*k*G.px*cos)*100; }
function lidLand_(G,polys,cos){ let lo=null, hi=null; const sl=[]; lidInside_(G,polys,(x,y,z)=>{ if(!lo||z<lo[2]) lo=[x,y,z]; if(!hi||z>hi[2]) hi=[x,y,z]; const g=lidSlope_(G,x,y,cos); if(g===g) sl.push(g); }); if(!lo) return null;
  const ll=q=>lidLL_(G,q[0]+.5,q[1]+.5), S=Float32Array.from(sl).sort();
  return {low:lo[2], high:hi[2], lowAt:ll(lo), highAt:ll(hi), slope:S.length?sl.reduce((a,b)=>a+b,0)/S.length:null, steep:S.length?S[Math.floor(.95*(S.length-1))]:null}; }
async function lidYear_(lat,lon,job,ground){ try{ const c=lidXY_(lat,lon), j=await lidAsk_(LID_BASE+(ground?"Ontario_DTM_LidarDerived":"Ontario_DSM_LidarDerived")+"/ImageServer/identify?geometry="+encodeURIComponent(JSON.stringify({x:c[0],y:c[1],spatialReference:{wkid:3857}}))+"&geometryType=esriGeometryPoint&pixelSize="+encodeURIComponent(JSON.stringify({x:LID_PX,y:LID_PX,spatialReference:{wkid:3857}}))+"&returnGeometry=false&returnCatalogItems=true&f=json","json",job);
    const a=(((j.catalogItems||{}).features||[])[0]||{}).attributes||{}, acc=+a.VerticalAccuracyClass||+a.VerticalAccuracy||0, tile=String(a.TileName||"").match(/(20\d\d)L/), m=tile||String(a.Year||a.Project||"").match(/(20\d\d(?:-\d\d(?:\d\d)?)?)/); if(ground&&job) job.acc=acc; return m?m[1]:""; }catch(e){ return ""; } }
function lidPolyXY_(polys){ return polys.map(pg=>pg.map(r=>r.map(q=>lidXY_(q[0],q[1])))); }
function lidPlan_(polys,gr){ let a=1/0,b=1/0,x=-1/0,y=-1/0,A=0; const cos=Math.cos(polys[0][0][0][0]*Math.PI/180), m=(LID_R+1)/cos; lidPolyXY_(polys).forEach(pg=>pg.forEach((r,k)=>{ let t=0; r.forEach((p,i)=>{ const q=r[(i+1)%r.length]; t+=(p[0]-r[0][0])*(q[1]-r[0][1])-(q[0]-r[0][0])*(p[1]-r[0][1]); a=Math.min(a,p[0]); b=Math.min(b,p[1]); x=Math.max(x,p[0]); y=Math.max(y,p[1]); }); A+=(k?-1:1)*Math.abs(t/2); }));
  const w=x-a+2*m, h=y-b+2*m, box=Math.max(8,Math.ceil(w/LID_PX/8)*8)*Math.max(8,Math.ceil(h/LID_PX/8)*8); if(gr){ const px=lidGpx_(w,h), c=(w/px+8)*(h/px+8); return c>LID_MAX?{how:"big"}:{how:"grid",mb:c*4.1/1e6}; }
  if(box<=LID_MAX) return {how:"grid",mb:box*4.25/1e6}; if(A*cos*cos/1e4>LID_HMAX) return {how:"big"}; const S=lidSqPlan_(polys); return {how:"squares",n:S.at.length,all:S.all,mb:S.at.length*.06}; }
async function lidSquares_(polys,job,say){ const R=muRings_([].concat(...lidPolyXY_(polys))), P=lidSqPlan_(polys), q=(MU_Q+2*MU_M)/8, cos=P.cos, T=new Float64Array(1001), S=[], todo=P.at.slice(), all=todo.length; let done=0, bad=0, want=0, miss=0;
  const run=async()=>{ while(todo.length){ const [x,y]=todo.shift(), X=x-MU_M/2, Y=y+MU_M/2, F=new Uint8Array(q*q); if(muMask_(F,R,X,Y,q,8)) try{ const [s,t]=await muPair_(X,Y,q*8,job), o=await muDo_(s,t,F,MU_M,cos,true); if(job.stop) throw new Error("closed"); want+=o.want; for(let k=0;k<=1000;k++) T[k]+=o.T[k]; o.x=x; o.y=y; S.push(o); }catch(e){ if(job.stop) throw e; if(++bad>Math.max(1,all*.03)) throw e; miss++; } done++; if(say) say(done,all); } };
  await Promise.all([run(),run(),run(),run()]); const sum=k=>S.reduce((a,o)=>a+o[k],0), t=sum("n"); if(!t) throw new Error("none"); const cov=sum("tall")/t, n=S.length;
  return {T,n:t,cov,low:sum("low")/t,roof:sum("rf")/t,se:P.all&&!miss?0:n>1?muSe_(S.map(o=>[o.x,o.y,o.tall-cov*o.n]),P.d)*Math.sqrt(P.all?1:Math.max(0,1-P.part))/t:null,got:want?t/want:0,sq:n,all:P.all&&!miss}; }
function lidSqPlan_(polys){ const X=[].concat(...lidPolyXY_(polys)), R=muRings_(X), cos=Math.cos(polys[0][0][0][0]*Math.PI/180), W=MU_Q/2; let A=0,x0=1/0,y0=1/0,x1=-1/0,y1=-1/0; R.forEach(r=>{ x0=Math.min(x0,r.x0); y0=Math.min(y0,r.y0); x1=Math.max(x1,r.x1); y1=Math.max(y1,r.y1); }); polys.forEach((pg,i)=>lidPolyXY_([pg])[0].forEach((r,k)=>{ let t=0; r.forEach((p,j)=>{ const z=r[(j+1)%r.length]; t+=(p[0]-r[0][0])*(z[1]-r[0][1])-(z[0]-r[0][0])*(p[1]-r[0][1]); }); A+=(k?-1:1)*Math.abs(t/2); }));
  const d=Math.max(W,Math.sqrt(A/MU_N)), all=d===W, at=[], o=all?0:d*.37-W/2, u=all?0:d*.61-W/2-d; for(let y=y1-o;y>y0-(all?0:W);y-=d) for(let x=x0+u;x<x1;x+=d) if(muMask_(new Uint8Array(625),R,x,y,25,8)) at.push([x,y]); return {at,all,cos,d,part:Math.min(1,W*W/d/d)}; }
function lidLineStats_(R){ let t=0; for(let k=21;k<=1000;k++) t+=R.T[k]; const at=f=>{ let c=0; for(let k=21;k<=1000;k++){ c+=R.T[k]; if(c>f*t) return k/10; } return 100; }, c=t/R.n; return {n:R.n, cover:c, main:c<.05?null:at(.75), top:t?at(.99):null}; }
function lidSpots_(polys){ let a=1/0,b=1/0,x=-1/0,y=-1/0; polys.forEach(pg=>pg[0].forEach(q=>{ a=Math.min(a,q[0]); b=Math.min(b,q[1]); x=Math.max(x,q[0]); y=Math.max(y,q[1]); })); let S=[];
  for(const k of [10,40]){ S=[]; for(let i=0;i<k;i++) for(let j=0;j<k;j++){ const la=a+(i+.5)*(x-a)/k, lo=b+(j+.5)*(y-b)/k; if(polys.some(pg=>pointInRing_(la,lo,pg[0])&&!pg.slice(1).some(h=>pointInRing_(la,lo,h)))) S.push([la,lo]); } if(S.length>=20) break; } return S.length?S:[polys[0][0][0]]; }
async function lidYears_(S,job,gr){ const at=[...new Set([.1,.3,.5,.7,.9].map(f=>Math.floor(f*S.length)))], Y=await Promise.all(at.map(i=>lidYear_(S[i][0],S[i][1],job,gr))), u=[...new Set(Y.filter(Boolean))].sort(); return u.length<2?u[0]||"":u.slice(0,-1).join(", ")+" and "+u[u.length-1]; }
const MU_W=800, MU_M=24, MU_Q=200, MU_N=400, MU_FEW=30, MU_EDGE=6, MU_CAR=[30,2.6], MU_GREEN=45, MU_DB="fi_muni", MU_VER=3, MU_EVEN=[.06,.24,.2], MU_FINE=10, MU_COARSE=2, MU_S2="https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/";
const MU_C=[["","",[0,0,0]],["Trees 5 m and taller","tall",[24,110,44]],["Short trees and shrubs, 1 to 5 m","low",[150,205,70]],["Buildings","bld",[205,92,66]],["Hard surfaces","hard",[130,130,135]],["Soft surfaces (turf, meadow, fields)","soft",[240,222,140]],["Water","wat",[60,150,235]],["No lidar here","none",[255,255,255]]];
const MU_SAT="15UUP:30000:540000:B202606300,C202607250 15UUQ:30000:550002:B202507050,C202507300 15UUR:30000:560004:A202507021,B202407300 15UVP:39996:540000:C202607120,C202608010:A202606140,B202408060 15UVQ:39996:550002:C202607120,B202508010:B202408260,C202608010 15UVR:39996:560004:B202507050,A202307110 15UVS:39996:570000:B202408190,A202308300 15UWP:49998:540000:C202607120,B202508010 15UWQ:49998:550002:C202607120,B202507020 15UWR:49998:560004:B202507020,A202508281 15UXP:60000:540000:C202506240,B202507090 15UXQ:60000:550002:C202608280,B202507090 15UXS:60000:570000:A202508281,B202408260 15UXT:60000:580002:A202508281,B202408260 15UYP:69996:540000:B202507090,C202507240:C202608280,B202508280 15UYQ:69996:550002:A202508051,C202506240 15UYS:69996:570000:B202607040,B202508280 15UYT:69996:580002:B202508280,A202306150 16TFS:60000:520002:B202607280,C202508170 16TGR:69996:510000:A202606221,B202608140 16TGS:69996:520002:B202408140,B202308300:B202506200,C202507250 16UCU:30000:540000:B202408300,B202508250 16UCV:30000:550002:A202508051,C202506240 16UDA:39996:560004:B202408200,B202308260 16UDU:39996:540000:B202607110,B202508050 16UDV:39996:550002:B202607110,B202507061 16UEA:49998:560004:B202507060,B202408200 16UEU:49998:540000:C202508170,B202607280 16UEV:49998:550002:C202508170,B202408200 16UFU:60000:540000:C202608020,B202607280 16UFV:60000:550002:C202508170,B202407180 16UGA:69996:560004:C202508170,B202407180 16UGU:69996:540000:C202506150,A202408290 16UGV:69996:550002:C202507250,A202408290 17TLG:30000:470004:A202608280,B202306180:C202506220,B202508060 17TLH:30000:480000:B202406120,B202306180:B202508060,B202608210 17TLL:30000:510000:B202608040,B202507200:A202606221,B202408140 17TLM:30000:520002:B202408140,A202408290 17TLN:30000:530004:A202408290,C202506150 17TMG:39996:470004:A202608281,B202406120,B202607120,A202507041:C202506220,C202508110 17TMH:39996:480000:B202607120,B202406120:A202608281,B202507270 17TMJ:39996:490002:B202607120,B202306280:A202407270,B202406120 17TMK:39996:500004:A202507041,B202606220:B202607220,C202508310 17TML:39996:510000:A202507040,B202406120:B202508060,B202608110 17TMM:39996:520002:B202308270,C202608060 17TMN:39996:530004:B202306180,B202308270 17TNH:49998:480000:A202406140,A202308290:B202508030,B202608280 17TNJ:49998:490002:B202507040,B202607290:B202506140,C202507290 17TNK:49998:500004:B202607290,C202506290:A202607060,A202507210 17TNL:49998:510000:C202507020,A202408260 17TNM:49998:520002:C202508310,B202308270:A202507041,B202406120 17TNN:49998:530004:C202608060,B202306280:B202508060,A202507041 17TPH:60000:480000:B202608280,C202506290:B202508030,B202407290 17TPJ:60000:490002:A202608051,C202506290:A202406240,B202407290 17TPK:60000:500004:B202607192,A202608051:A202406240,B202407290 17TPL:60000:510000:C202506290,A202308190 17TPM:60000:520002:B202607290,C202506290 17TPN:60000:530004:B202607290,B202507040:A202406240,A202408030 17TQJ:69996:490002:C202607310,A202607130:C202607010,B202408150 17TQK:69996:500004:A202607130,B202408150:B202608150,C202508150 17TQL:69996:510000:A202308190,B202507040:A202608051,A202607061 17TQM:69996:520002:B202507140,A202406240 17ULP:30000:540000:C202506150,A202408290 17ULQ:30000:550002:C202507250,C202506150 17ULR:30000:560004:C202508140,B202506200 17UMP:39996:540000:A202508061,C202607300 17UMQ:39996:550002:C202607300,B202506200 17UMR:39996:560004:C202607300,B202607050 17UMS:39996:570000:C202607300,C202508140 17UMT:39996:580002:B202607050,C202607300 17UNP:49998:540000:C202608060,B202306280:B202508060,B202507070 17UNQ:49998:550002:B202508060,B202507070 17UNS:49998:570000:B202608310,B202306280 17UNT:49998:580002:B202607050,C202607100 17UPP:60000:540000:B202607290,A202608250 18TUP:30000:490002:B202608050,C202508150:C202507060,B202408150 18TUQ:30000:500004:C202607310,C202508150:B202408150,A202407010 18TUR:30000:510000:C202607310,C202508150:A202407010,B202407260 18TUS:30000:520002:C202607310,B202408150 18TVP:39996:490002:C202508020,A202406280 18TVQ:39996:500004:C202607110,C202508150:B202407260,A202407010 18TVR:39996:510000:B202608050,C202508150:A202407010,B202407260 18TWQ:49998:500004:C202508020,C202507230:B202507180,A202406280 18TWR:49998:510000:A202408070,B202507180:A202607100,A202608290";
var MU=null, _muList=null, _muMine=null, _muLay=null, _muW=null, _muWid=0, _muAsk={}, _muT={}, _muWake=null, _muDbP=null;
function lerc_(buf){ const D=new DataView(buf), U=new Uint8Array(buf); if(String.fromCharCode(...U.subarray(0,9))!=="CntZImage"){
    const w=Math.round(Math.sqrt(U.length*8/17)), n=w*w; if(w%8||n*17/8!==U.length) throw new Error("fault"); const z=Float32Array.from(new Int16Array(buf,0,n)), ok=new Uint8Array(n); for(let i=0;i<n;i++) ok[i]=U[n*2+(i>>3)]>>(7-(i&7))&1; return {w,h:w,z,ok}; }
  const h=D.getInt32(18,true), w=D.getInt32(22,true), err=D.getFloat64(26,true), n=w*h, z=new Float32Array(n); let p=34, ok=null; const head=()=>{ const r={v:D.getInt32(p,true),u:D.getInt32(p+4,true),b:D.getInt32(p+8,true),m:D.getFloat32(p+12,true)}; p+=16; return r; };
  const M=head(); if(M.v||M.u) throw new Error("fault");
  if(M.b){ const bits=new Uint8Array(Math.ceil(n/8)); let q=p,o=0; for(;;){ const c=D.getInt16(q,true); q+=2; if(c===-32768||o>=bits.length) break; if(c>0){ bits.set(U.subarray(q,q+c),o); q+=c; o+=c; } else{ bits.fill(U[q++],o,o-c); o-=c; } } ok=new Uint8Array(n); for(let i=0;i<n;i++) ok[i]=bits[i>>3]>>(7-(i&7))&1; }
  else if(!M.m) ok=new Uint8Array(n); p+=M.b;
  const Z=head(), end=p+Z.b, bh=Math.floor(h/Z.v), bw=Math.floor(w/Z.u); if(!Z.v||!Z.u) return {w,h,z,ok};
  for(let y0=0;y0<h&&p<end;y0+=bh) for(let x0=0;x0<w;x0+=bw){ const x1=Math.min(w,x0+bw), y1=Math.min(h,y0+bh), t=U[p]&63, k=U[p++]>>6; if(t===2) continue;
      if(t===0){ for(let y=y0;y<y1;y++) for(let x=x0;x<x1;x++){ const i=y*w+x; if(!ok||ok[i]){ z[i]=D.getFloat32(p,true); p+=4; } } continue; }
      let a; if(k===0){ a=D.getFloat32(p,true); p+=4; } else if(k===1){ a=D.getInt16(p,true); p+=2; } else{ a=D.getInt8(p); p++; }
      if(t===3){ for(let y=y0;y<y1;y++) for(let x=x0;x<x1;x++){ const i=y*w+x; if(!ok||ok[i]) z[i]=a; } continue; }
      const g=U[p]&63, s=U[p++]>>6; let c; if(s===0){ c=D.getUint32(p,true); p+=4; } else if(s===1){ c=D.getUint16(p,true); p+=2; } else c=U[p++];
      const len=Math.ceil(g*c/8), W=new Uint8Array(Math.ceil(len/4)*4); W.set(U.subarray(p,p+len)); p+=len; const S=new Uint32Array(W.buffer), step=2*err, mask=g?(2**g)-1:0; if(S.length) S[S.length-1]<<=8*(W.length-len);
      let q=0, left=0, cur=0; for(let y=y0;y<y1;y++) for(let x=x0;x<x1;x++){ const i=y*w+x; if(ok&&!ok[i]) continue; let v=0; if(g){ if(!left){ cur=S[q++]; left=32; } if(left>=g){ v=(cur>>>(left-g))&mask; left-=g; } else{ const m=g-left; v=((cur&mask)<<m)&mask; cur=S[q++]; left=32-m; v+=cur>>>left; } } z[i]=Math.min(Z.m,a+v*step); } }
  return {w,h,z,ok}; }
async function muRead_(s,t,g,M,cos,hist,I){ const S=lerc_(s), T=lerc_(t), w=S.w, n=w*w, H=new Float32Array(n), G={w,h:w,px:.5,H}; if(T.w!==w||S.h!==w) throw new Error("fault");
  for(let i=0;i<n;i++){ const d=(S.z[i]-T.z[i])/10; H[i]=(!S.ok||S.ok[i])&&(!T.ok||T.ok[i])&&d>-50&&d<100?Math.max(0,d):NaN; }
  lidRoof_(G,cos); await lidWires_(G,cos); if(hist) return muHist_(G,g,M); const B=G.B, q=w/8, R=MU_EDGE, D=[], c2=Math.pow(.5*cos,2), K=new Uint8Array(n);
  for(let i=0;i<n;i++) K[i]=B[i]===1?3:H[i]!==H[i]?9:B[i]===2?0:H[i]>=LID_TREE?1:H[i]>=LID_LOW?2:0;
  for(let b=-R;b<=R;b++) for(let a=-R;a<=R;a++) if(a*a+b*b<=R*R) D.push([a,b]);
  for(let y=0;y<w;y++) for(let x=0;x<w;x++){ const i=y*w+x; if(B[i]!==1||((!x||B[i-1]===1)&&(x===w-1||B[i+1]===1)&&(!y||B[i-w]===1)&&(y===w-1||B[i+w]===1))) continue; for(const d of D){ const X=x+d[0], Y=y+d[1]; if(X>=0&&Y>=0&&X<w&&Y<w&&K[Y*w+X]===2) K[Y*w+X]=8; } }
  const V=new Uint8Array(n), Q=[]; for(let i=0;i<n;i++) V[i]=B[i]||!(H[i]>=LID_LOW)?1:0;
  for(let i=0;i<n;i++) if(!V[i]){ Q.length=0; Q.push(i); V[i]=1; let top=0, hard=0; for(let k=0;k<Q.length;k++){ const c=Q[k], x=c%w; if(H[c]>top) top=H[c]; hard+=g[(Math.floor(c/w)>>3)*q+(x>>3)]&1; if(x&&!V[c-1]){ V[c-1]=1; Q.push(c-1); } if(x<w-1&&!V[c+1]){ V[c+1]=1; Q.push(c+1); } if(c>=w&&!V[c-w]){ V[c-w]=1; Q.push(c-w); } if(c+w<n&&!V[c+w]){ V[c+w]=1; Q.push(c+w); } }
    if(Q.length*c2<=MU_CAR[0]&&top<=MU_CAR[1]&&hard*2>Q.length) for(const c of Q) if(K[c]===2) K[c]=8; }
  const P=new Uint8Array(q*q*4), m=M/8, k=q-2*m, c=new Uint8Array(k*k), N=new Float64Array(8);
  for(let y=0;y<w;y++) for(let x=0;x<w;x++){ const v=K[y*w+x], o=v===9?3:v>=1&&v<=3?v-1:-1; if(o>=0) P[((y>>3)*q+(x>>3))*4+o]++; }
  const C=I?new Uint8Array(k*k*16):null;
  for(let y=0;y<k;y++) for(let x=0;x<k;x++){ const i=(y+m)*q+x+m, f=g[i]; if(!(f&8)) continue; const p=P.subarray(i*4,i*4+4), rest=64-p[0]-p[1]-p[2]-p[3]; let near=0; if((f&6)===2) for(let b=-3;b<=3;b++) for(let a=-3;a<=3;a++) near+=P[((y+m+b)*q+x+m+a)*4+2];
    const u=f&4||(f&2&&near<.3*49*64)?6:f&1?4:5;
    if(I){ for(let b=0;b<4;b++) for(let a=0;a<4;a++){ const Y=(y+m)*4+b, X=(x+m)*4+a; if(!I[Y*q*4+X]) continue; const e=[0,0,0,0,0,0,0,0]; for(let j=0;j<2;j++) for(let h=0;h<2;h++){ const v=K[(Y*2+j)*w+X*2+h]; e[v===9?7:v>=1&&v<=3?v:u]++; } let o=7; for(let z=1;z<8;z++){ N[z]+=e[z]; if(e[z]>e[o]) o=z; } C[(y*4+b)*k*4+x*4+a]=o; } continue; }
    const e=[0,p[0],p[1],p[2],0,0,0,p[3]]; e[u]+=rest; let b=7; for(let z=1;z<8;z++){ N[z]+=e[z]; if(e[z]>e[b]) b=z; } c[y*k+x]=b; }
  return {c:C||c,n:Array.from(N)}; }
function muHist_(G,g,M){ const w=G.w, q=w/8, m=M/8, T=new Float64Array(1001), o={T,n:0,tall:0,low:0,rf:0,want:0}; for(let y=M;y<w-M;y++) for(let x=M;x<w-M;x++){ if(!(g[(y>>3)*q+(x>>3)]&8)) continue; o.want++; const i=y*w+x, b=G.B[i], z=b?0:G.H[i]; if(z!==z) continue; o.n++; if(b) o.rf++; if(z>=LID_TREE) o.tall++; else if(z>=LID_LOW) o.low++; T[Math.min(1000,Math.round(z*10))]++; } return o; }
function muSrc_(){ const o={LID_TREE,LID_LOW,MU_EDGE,MU_CAR,ROOF_MIN,ROOF_RMS,ROOF_STEEP,ROOF_LOOSE,ROOF_AREA,ROOF_LINE,ROOF_SMALL,WIRE_MIN,WIRE_LOW,WIRE_TOL,WIRE_PASS,WIRE_DIR};
  return "const "+Object.keys(o).map(k=>k+"="+JSON.stringify(o[k])).join(",")+";\n"+[lerc_,roofSmall_,lidRoof_,lidWires_,muHist_,muRead_].map(String).join("\n")+"\nonmessage=async e=>{ const m=e.data; try{ const r=await muRead_(m.s,m.t,m.g,m.M,m.cos,m.hist,m.I); postMessage({id:m.id,r}); }catch(x){ postMessage({id:m.id,e:String(x&&x.message||x)}); } };"; }
function muDo_(s,t,g,M,cos,hist,I){ if(_muW===null) try{ const u=URL.createObjectURL(new Blob([muSrc_()],{type:"text/javascript"})), n=Math.max(1,Math.min(3,(navigator.hardwareConcurrency||2)-1)); _muW=[]; for(let i=0;i<n;i++){ const w=new Worker(u); w.onmessage=e=>{ const a=_muAsk[e.data.id]; delete _muAsk[e.data.id]; if(a) e.data.e?a.no(new Error(e.data.e)):a.ok(e.data.r); }; w.onerror=()=>{ _muW=false; const A=_muAsk; _muAsk={}; Object.values(A).forEach(a=>a.no(new Error("fault"))); }; _muW.push(w); } }catch(e){ _muW=false; }
  if(!_muW) return muRead_(s,t,g,M,cos,hist,I); return new Promise((ok,no)=>{ const id=++_muWid; _muAsk[id]={ok,no}; _muW[id%_muW.length].postMessage({id,s,t,g,M,cos,hist,I}); }); }
async function muGet_(url,a,b,run){ let err=null; for(let k=0;k<4;k++){ if(run&&run.stop) throw new Error("closed"); const c=new AbortController(), t=setTimeout(()=>c.abort(),45000); try{ const r=await fetch(url,{headers:{Range:`bytes=${a}-${b}`},signal:c.signal}); if(r.status!==206) throw new Error("status "+r.status); return await r.arrayBuffer(); }catch(e){ err=e; } finally{ clearTimeout(t); } await new Promise(z=>setTimeout(z,700*(k+1))); } throw err; }
async function muHead_(url,run){ let L=65536, b=await muGet_(url,0,L-1,run), D=new DataView(b); const at=async e=>{ if(e>b.byteLength){ b=await muGet_(url,0,e+1023,run); D=new DataView(b); } }; if(D.getUint16(0)!==0x4949||D.getUint16(2,true)!==42) throw new Error("fault");
  const p=D.getUint32(4,true); await at(p+2); const n=D.getUint16(p,true), T={}; await at(p+2+n*12); for(let i=0;i<n;i++){ const q=p+2+i*12; T[D.getUint16(q,true)]=[D.getUint16(q+2,true),D.getUint32(q+4,true),q+8]; }
  const val=async k=>{ const [t,c,q]=T[k]||[3,0,0], z=t===3?2:4; if(!c) return []; const o=z*c<=4?q:D.getUint32(q,true); await at(o+z*c); return Array.from({length:c},(_,i)=>z===2?D.getUint16(o+i*2,true):D.getUint32(o+i*4,true)); };
  const [w]=await val(256), [tw]=await val(322), [cp]=await val(259), [pr]=await val(317); if(tw!==1024||cp!==8||pr!==2) throw new Error("fault"); return {url,w,across:Math.ceil(w/tw),off:await val(324),len:await val(325)}; }
async function muTile_(h,x,y,run){ const i=y*h.across+x, l=h.len[i]; if(!l) return new Uint16Array(1048576); const b=await muGet_(h.url,h.off[i],h.off[i]+l-1,run), v=new Uint16Array(await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
  for(let r=0;r<1024;r++) for(let k=r*1024+1,e=(r+1)*1024;k<e;k++) v[k]+=v[k-1]; return v; }
async function muLand_(s,x,y,run){ const X=s.x+x*10240, Y=s.y-y*10240, L=lerc_(await lidAsk_(LID_BASE.replace("Elevation/","Thematic/")+"Ontario_Land_Cover_Baseline_V1/ImageServer/exportImage?bbox="+[X,Y-10240,X+10240,Y].join(",")+`&bboxSR=${32600+s.zone}&imageSR=${32600+s.zone}&size=1024,1024&format=lerc&lercVersion=1&pixelType=U8&interpolation=RSP_NearestNeighbor&f=image`,66,{mu:run||{}})), n=1048576, o=new Uint8Array(n), z=L.z, town=v=>v===51||v===52||v===55, hard=v=>v===52||v===55; if(z.length!==n) throw new Error("fault");
  for(let q=0;q<n;q++){ const v=L.ok&&!L.ok[q]?0:z[q]; if(!v||v>99||v===41||town(v)) continue; const X=q&1023; o[q]=(X&&hard(z[q-1]))||(X<1023&&hard(z[q+1]))||(q>1023&&hard(z[q-1024]))||(q+1024<n&&hard(z[q+1024]))?2:1; } return o; }
async function muFarm_(s,x,y,run,g,w,B){ const n=1048576, F=await muLand_(s,x,y,run); let any=0; for(let q=0;q<n;q++) if(F[q]&&!w[q]&&g[q]<MU_GREEN) any++; if(!any) return;
  for(const p of s.more){ const H=s.h[p]=s.h[p]||{}, [r,e]=await Promise.all(["B04","B08"].map(async b=>muTile_(await (H[b]=H[b]||muHead_(MU_S2+p+"/"+b+".tif",run).catch(z=>{ delete H[b]; throw z; })),x,y,run))); B.push([r,e]); for(let q=0;q<n;q++) if(F[q]&&!w[q]&&r[q]&&e[q]){ const v=Math.round(100*(e[q]-r[q])/(e[q]+r[q])); if(v>g[q]) g[q]=v; } }
  const S=[], K=new Uint8Array(n), [T,lo,grow]=MU_EVEN; for(let q=0;q<n;q++) if(F[q]===1&&!w[q]&&g[q]<MU_GREEN&&g[q]>=lo*100){ const X=q&1023, Y=q>>10, V=[]; for(const [r,e] of B){ if(!r[q]) continue; let a=0, b=0; for(let j=-2;j<=2;j++) for(let i=-2;i<=2;i++){ const o=Math.max(0,Math.min(1023,Y+j))*1024+Math.max(0,Math.min(1023,X+i)), v=(r[o]+e[o])/2; a+=v; b+=v*v; } a/=25; V.push(Math.sqrt(Math.max(0,b/25-a*a))/a); } V.sort((a,b)=>a-b); const m=V.length>>1; if(V.length&&(V.length&1?V[m]:(V[m-1]+V[m])/2)<T){ K[q]=1; S.push(q); } }
  for(let k=0,a=0;k<2;k++){ const end=S.length; for(;a<end;a++){ const q=S[a], X=q&1023; for(const [i,o] of [[1,q+1],[-1,q-1],[0,q+1024],[0,q-1024]]) if(X+i>=0&&X+i<1024&&o>=0&&o<n&&!K[o]&&F[o]===1&&!w[o]&&g[o]<MU_GREEN&&g[o]>=grow*100){ K[o]=1; S.push(o); } } } for(const q of S) g[q]=60; }
function muSat_(s,x,y,run){ const k=s.id+"|"+x+"|"+y; if(!_muT[k]) _muT[k]=(async()=>{ const n=1048576, g=new Int8Array(n).fill(-100), wet=new Int8Array(n).fill(100), dark=new Uint8Array(n).fill(1), seen=new Uint8Array(n), P=[];
    for(const p of s.pics){ const u=MU_S2+p+"/", H=s.h[p]=s.h[p]||{}, [r,e,i,f]=await Promise.all([["B04",x,y],["B08",x,y],["B03",x,y],["B11",x>>1,y>>1]].map(async([b,a,c])=>muTile_(await (H[b]=H[b]||muHead_(u+b+".tif",run).catch(z=>{ delete H[b]; throw z; })),a,c,run))); P.push([r,e]);
      for(let q=0;q<n;q++){ if(!r[q]||!e[q]) continue; const X=q&1023, Y=q>>10, fx=Math.max(0,((x&1)*1024+X)/2-.25), fy=Math.max(0,((y&1)*1024+Y)/2-.25), a=Math.min(1022,Math.floor(fx)), c=Math.min(1022,Math.floor(fy)), dx=fx-a, dy=fy-c, o=c*1024+a, sw=(f[o]*(1-dx)+f[o+1]*dx)*(1-dy)+(f[o+1024]*(1-dx)+f[o+1025]*dx)*dy;
        seen[q]=1; const v=Math.round(100*(e[q]-r[q])/(e[q]+r[q])), m=Math.round(100*(i[q]-sw)/(i[q]+sw+1)); if(v>g[q]) g[q]=v; if(m<wet[q]) wet[q]=m; if(e[q]>=1500||sw>=1000) dark[q]=0; } }
    const w=new Uint8Array(n), Q=[]; for(let q=0;q<n;q++) w[q]=seen[q]&&dark[q]&&wet[q]>-15?1:0;
    for(let q=0;q<n;q++) if(w[q]===1){ Q.length=0; Q.push(q); w[q]=2; for(let z=0;z<Q.length;z++){ const c=Q[z], X=c&1023; for(const [a,b] of [[1,0],[-1,0],[0,1],[0,-1]]){ const o=c+a+b*1024; if(X+a>=0&&X+a<1024&&o>=0&&o<n&&w[o]===1){ w[o]=2; Q.push(o); } } } if(Q.length>=4) for(const c of Q) w[c]=3; }
    for(let q=0;q<n;q++) if(w[q]===3){ const X=q&1023; for(let b=-1;b<=1;b++) for(let a=-1;a<=1;a++){ const o=q+a+b*1024; if(X+a>=0&&X+a<1024&&o>=0&&o<n&&w[o]<3&&seen[o]&&((wet[o]>-35&&g[o]<50)||g[o]<0)) w[o]=4; } }
    for(let q=0;q<n;q++) w[q]=w[q]>2?1:0; await muFarm_(s,x,y,run,g,w,P);
    const G=g.slice(); for(let q=0;q<n;q++) if(w[q]){ const X=q&1023; let t=0, k=0; for(let b=-1;b<=1;b++) for(let a=-1;a<=1;a++){ const o=q+a+b*1024; if(X+a>=0&&X+a<1024&&o>=0&&o<n&&!w[o]&&seen[o]){ t+=g[o]; k++; } } if(k) G[q]=Math.round(t/k); }
    return {g:G,w}; })().catch(e=>{ delete _muT[k]; throw e; }); return _muT[k]; }
function muPics_(){ return muPics_.L||(muPics_.L=MU_SAT.split(" ").map(t=>{ const [id,x,y,p,e]=t.split(":"), pic=v=>{ const d=v.slice(1,9); return `${z}/${b}/${q}/${d.slice(0,4)}/${+d.slice(4,6)}/S2${v[0]}_${id}_${d}_${v.slice(9)}_L2A`; }, z=id.slice(0,2), b=id.slice(2,3), q=id.slice(3); return {id,zone:+z,x:+x*10,y:+y*10,h:{},pics:p.split(",").map(pic),more:e?e.split(",").map(pic):[],years:(e?p+","+e:p).split(",").map(v=>v.slice(1,5))}; })); }
function muPic_(lat,lon){ let b=null, bd=0; const z=Math.floor((lon+180)/6)+1; for(const s of muPics_()){ if(Math.abs(s.zone-z)>1) continue; const {x,y}=utmFwd_(lat,lon,s.zone), d=Math.min(x-s.x,s.x+109800-x,s.y-y,y-s.y+109800); if(d>bd){ bd=d; b=s; } } return b; }
async function muFlags_(x0,top,q,run){ const F=new Uint8Array(q*q), ll=(x,y)=>[(2*Math.atan(Math.exp(y/LID_KM))-Math.PI/2)*180/Math.PI,x/LID_KM*180/Math.PI], s=muPic_(...ll(x0+q*2,top-q*2)); if(!s) throw new Error("nosat");
  const C=[[0,0],[q,0],[0,q],[q,q]].map(([a,b])=>{ const p=utmFwd_(...ll(x0+a*4,top-b*4),s.zone); return [(p.x-s.x)/10,(s.y-p.y)/10]; }), X=[], T={};
  for(let y=0;y<q;y++) for(let x=0;x<q;x++){ const a=(x+.5)/q, b=(y+.5)/q, u=k=>(C[0][k]*(1-a)+C[1][k]*a)*(1-b)+(C[2][k]*(1-a)+C[3][k]*a)*b; X.push(Math.max(0,Math.min(10978.9,u(0)-.5)),Math.max(0,Math.min(10978.9,u(1)-.5))); }
  for(let i=0;i<X.length;i+=2) for(const a of [X[i],X[i]+1]) for(const b of [X[i+1],X[i+1]+1]) T[(a>>10)+","+(b>>10)]=0; await Promise.all(Object.keys(T).map(async k=>{ const [a,b]=k.split(",").map(Number); T[k]=await muSat_(s,a,b,run); }));
  const at=(x,y,k)=>T[(x>>10)+","+(y>>10)][k][(y&1023)*1024+(x&1023)]; for(let i=0,j=0;i<X.length;i+=2,j++){ const x=Math.floor(X[i]), y=Math.floor(X[i+1]), a=X[i]-x, b=X[i+1]-y, v=k=>(at(x,y,k)*(1-a)+at(x+1,y,k)*a)*(1-b)+(at(x,y+1,k)*(1-a)+at(x+1,y+1,k)*a)*b; F[j]=(v("g")<MU_GREEN?1:0)|(v("w")>=.5?2:0); } return F; }
function muMask_(F,rings,x0,top,q,b,z){ const c=z||4, lo=top-q*c, E=[]; rings.forEach(r=>{ if(r.y1<lo||r.y0>top||r.x1<x0) return; const p=r.p; for(let i=0,j=p.length-2;i<p.length;j=i,i+=2){ if((p[i+1]>top&&p[j+1]>top)||(p[i+1]<lo&&p[j+1]<lo)) continue; E.push([p[i],p[i+1],p[j],p[j+1]]); } }); if(!E.length) return 0; let n=0;
  for(let y=0;y<q;y++){ const Y=top-(y+.5)*c, X=[]; for(const e of E) if((e[1]>Y)!==(e[3]>Y)) X.push((e[2]-e[0])*(Y-e[1])/(e[3]-e[1])+e[0]); X.sort((a,b)=>a-b); for(let k=0;k+1<X.length;k+=2) for(let x=Math.max(0,Math.ceil((X[k]-x0)/c-.5)),z=Math.min(q-1,(X[k+1]-x0)/c-.5);x<=z;x++){ F[y*q+x]|=b; n++; } } return n; }
function muRings_(L){ return L.map(r=>{ const p=new Float64Array(r.length*2); let x0=1/0,y0=1/0,x1=-1/0,y1=-1/0; r.forEach((q,i)=>{ p[i*2]=q[0]; p[i*2+1]=q[1]; x0=Math.min(x0,q[0]); x1=Math.max(x1,q[0]); y0=Math.min(y0,q[1]); y1=Math.max(y1,q[1]); }); return {p,x0,y0,x1,y1}; }); }
function muLio_(svc,id,o){ return lioFetchJson_(LIO_BASE+svc+"/MapServer/"+id+"/query?"+Object.entries(Object.assign({f:"json",outSR:3857},o)).map(e=>e[0]+"="+encodeURIComponent(e[1])).join("&"),45000); }
async function muPages_(svc,id,o){ const S=new Map(); for(let k=0;k<40;k++){ const j=await muLio_(svc,id,Object.assign({orderByFields:"OGF_ID",resultOffset:k*1000,resultRecordCount:1000},o)), L=j.features||[]; L.forEach(f=>S.set(f.attributes.OGF_ID,f)); if(L.length<1000&&!j.exceededTransferLimit) break; } return [...S.values()]; }
async function muNames_(){ if(_muList) return _muList; const j=await muLio_("LIO_Open03",14,{where:"MUNICIPAL_AREA_EXTENT_TYPE<>'Water'",outFields:"MUNID,MUNICIPAL_NAME,UPPER_TIER_MUNICIPALITY,MUNICIPAL_TYPE",returnGeometry:"false"}), S={};
  (j.features||[]).forEach(f=>{ const a=f.attributes; S[a.MUNID]={id:String(a.MUNID),name:propLocName_(a.MUNICIPAL_NAME),full:lioTc_(a.MUNICIPAL_NAME||"").replace(/ Of /g," of "),up:a.UPPER_TIER_MUNICIPALITY?propLocName_(a.UPPER_TIER_MUNICIPALITY):"Not in a region or county"}; }); const L=Object.values(S); if(!L.length) throw new Error("none"); L.sort((a,b)=>a.name.localeCompare(b.name)); return _muList=L; }
async function muWater_(m){ const b=m.box, g={geometry:[b[0],b[1],b[2],b[3]].join(","),geometryType:"esriGeometryEnvelope",inSR:3857,geometryPrecision:1,maxAllowableOffset:1.5}, R=muRings_(m.rings), inside=(x,y)=>{ let k=0; for(const r of R){ if(y<r.y0||y>r.y1) continue; const p=r.p; for(let i=0,j=p.length-2;i<p.length;j=i,i+=2) if((p[i+1]>y)!==(p[j+1]>y)&&x<(p[j]-p[i])*(y-p[i+1])/(p[j+1]-p[i+1])+p[i]) k^=1; } return k; };
  const [A,B]=await Promise.all([muPages_("LIO_Open01",25,Object.assign({where:"PERMANENCY<>'Intermittent'",outFields:"OGF_ID"},g)).catch(()=>null),muPages_("LIO_Open01",26,Object.assign({where:"WATERCOURSE_TYPE NOT LIKE 'Virtual%'",outFields:"OGF_ID"},g)).catch(()=>null)]);
  m.lakes=A?[].concat(...A.map(f=>(f.geometry&&f.geometry.rings)||[])):null; m.streams=null; if(B){ let km=0; const L=[]; B.forEach(f=>((f.geometry&&f.geometry.paths)||[]).forEach(p=>{ let c=[]; for(let i=1;i<p.length;i++){ const a=p[i-1], z=p[i]; if(inside((a[0]+z[0])/2,(a[1]+z[1])/2)){ if(!c.length) c.push(a); c.push(z); km+=Math.hypot(z[0]-a[0],z[1]-a[1])*Math.cos(muLL_(a[0],a[1])[0]*Math.PI/180)/1000; } else if(c.length){ L.push(c); c=[]; } } if(c.length) L.push(c); })); m.streams=L; m.km=km; } }
function muLL_(x,y){ return [(2*Math.atan(Math.exp(y/LID_KM))-Math.PI/2)*180/Math.PI,x/LID_KM*180/Math.PI]; }
function muNew_(id,name,up,rings){ let x0=1/0,y0=1/0,x1=-1/0,y1=-1/0,A=0; rings.forEach(r=>{ let t=0; r.forEach((p,i)=>{ const q=r[(i+1)%r.length]; t+=(p[0]-r[0][0])*(q[1]-r[0][1])-(q[0]-r[0][0])*(p[1]-r[0][1]); x0=Math.min(x0,p[0]); x1=Math.max(x1,p[0]); y0=Math.min(y0,p[1]); y1=Math.max(y1,p[1]); }); A+=t/2; });
  const m={id:id+"#"+MU_VER,name,up,rings,box:[x0,y0,x1,y1],cos:Math.cos(muLL_(0,(y0+y1)/2)[0]*Math.PI/180),nx:Math.ceil((x1-x0)/400),ny:Math.ceil((y1-y0)/400),done:0,at:Date.now()}, R=muRings_(rings); m.ha=Math.abs(A)*m.cos*m.cos/1e4; m.todo=[];
  for(let j=0;j<m.ny;j++) for(let i=0;i<m.nx;i++) if(m.ha<MU_FINE?muMask_(new Uint8Array(16e4),R,x0+i*400,y1-j*400,400,8,1):muMask_(new Uint8Array(1e4),R,x0+i*400,y1-j*400,100,8)) m.todo.push(i+","+j); m.all=m.todo.length; return m; }
function muPair_(X,Y,w,job){ const u="/ImageServer/exportImage?bbox="+[X,Y-w/2,X+w/2,Y].join(",")+"&bboxSR=3857&imageSR=3857&size="+w+","+w+"&format=lerc&lercVersion=1&pixelType=S16&interpolation=RSP_NearestNeighbor&renderingRule="+LID_RULE+"&f=image"; return Promise.all(["Ontario_DSM_LidarDerived","Ontario_DTM_LidarDerived"].map(n=>lidAsk_(LID_BASE+n+u,66,job))); }
async function muOne_(m,x0,top,W,run){ const M=MU_M, w=W+2*M, q=w/8, X=x0-M/2, Y=top+M/2, F=await muFlags_(X,Y,q,run); if(m.lakes) muMask_(F,m._l||(m._l=muRings_(m.lakes)),X,Y,q,4); muMask_(F,m._r||(m._r=muRings_(m.rings)),X,Y,q,8);
  let I=null, all=0; if(m.ha<MU_FINE&&W===MU_W){ I=new Uint8Array(q*q*16); muMask_(I,m._r,X,Y,q*4,1,1); const e=M/2, z=q*4; for(let y=0;y<q;y++) for(let x=0;x<q;x++) F[y*q+x]&=7; for(let y=e;y<z-e;y++) for(let x=e;x<z-e;x++) if(I[y*z+x]){ all+=4; F[(y>>2)*q+(x>>2)]|=8; } }
  const k=W/8, e=M/8; let any=0, dry=0; for(let y=0;y<k;y++) for(let x=0;x<k;x++){ const f=F[(y+e)*q+x+e]; if(f&8){ any++; if(!(f&6)) dry++; } } if(!any) return null;
  if(!dry&&any>200){ const c=new Uint8Array(k*k), n=[0,0,0,0,0,0,I?all:any*64,0]; for(let y=0;y<k;y++) for(let x=0;x<k;x++) if(F[(y+e)*q+x+e]&8) c[y*k+x]=6; return {c,n}; }
  const [s,t]=await muPair_(X,Y,w,{mu:run}); m.mb=(m.mb||0)+(s.byteLength+t.byteLength)/1e6; return muDo_(s,t,F,M,Math.cos(muLL_(X,Y-w/4)[0]*Math.PI/180),false,I); }
function muSum_(L){ const n=new Array(8).fill(0); L.forEach(b=>{ for(let i=1;i<8;i++) n[i]+=b.n[i]; }); return n; }
function muSe_(S,d){ const n=S.length, K=new Map(); if(n<2) return 0; const x0=Math.min(...S.map(s=>s[0])), y0=Math.min(...S.map(s=>s[1])), k=(s,a,b)=>(Math.round((s[0]-x0)/d)+a)+","+(Math.round((s[1]-y0)/d)+b); S.forEach(s=>K.set(k(s,0,0),s[2])); let v=0, c=0; S.forEach(s=>{ for(const o of [K.get(k(s,1,0)),K.get(k(s,0,1))]) if(o!==undefined){ v+=Math.pow(o-s[2],2); c++; } }); return Math.sqrt(n*(c>=n/2?v/c/2:S.reduce((a,s)=>a+s[2]*s[2],0)/(n-1))); }
function muAt_(m,x,y){ const X=(x-m.box[0])/4, Y=(m.box[3]-y)/4, b=m.B&&m.B.get(Math.floor(X/100)+","+Math.floor(Y/100)); if(!b) return 0; const s=b.c.length>1e4?4:1, n=100*s; return b.c[(Math.floor(Y*s)%n)*n+Math.floor(X*s)%n]; }
const TPT={sig:1.6,ra:.9,rb:.11,least:2,low:2.5,pole:.17,px:.5971642834779395,m:48,max:8e6,d:[.76953771,.58893068,.60775687],r:[[15,.69,1.07],[30,.82,1.24],[1e9,.89,1.18]],near:40}, TPT_DB="fi_treepts";
const TPT_K=[["Tree, stands apart","#35d46a","Stands apart"],["Tree, crown touches others","#ffd24a","Crown touches others: may be several trees, or part of one"],["May not be a tree","#ff6b5e","May not be a tree: low, narrow or beside a roof"],["Added by hand","#5cb8ff","Added by hand"]];
const TPT_F=[["TREENUMB","I",0],["ADDRESS","C",100],["STREET","C",80],["ADDR_FROM","C",12],["LOTDIST_M","N",0],["HEIGHT","N",0],["CROWDIAM","N",0],["DBH","N",0],["DBH_EST","I",0],["DBH_LOW","I",0],["DBH_HIGH","I",0],["TREECHECK","C",40],["POINTFROM","C",16],["FLOWN","C",24],["COMMENTS","C",254],["UTMZONE","C",4],["X","N",0],["Y","N",0]];
const TPT_SMALL="Small trees can be missing. Checked against a town's own tree list, the lidar found about 9 in 10 trees thicker than 8 cm (diameter at breast height), but only about 3 in 10 of 8 cm or less. Trees under 2.5 m tall, and trees planted since the flight, are not shown.";
const TPT_DIA="Diameters are estimates from height and crown width, not measured. In the same check about 3 in 4 were within a quarter of the measured diameter. Trees of 8 cm or less tend to read too large. Topped trees, hedges and backyard trees were not checked.";
function tptDist_(m,w,h){ const n=w*h, d=new Float64Array(n), I=1e12, N=Math.max(w,h)+2, f=new Float64Array(N), v=new Int32Array(N), z=new Float64Array(N+1);
  for(let x=0;x<w;x++){ let k=0; for(let y=0;y<h;y++){ k=m[y*w+x]?k+1:0; d[y*w+x]=k; } k=0; for(let y=h-1;y>=0;y--){ k=m[y*w+x]?k+1:0; if(k<d[y*w+x]) d[y*w+x]=k; } }
  for(let y=0;y<h;y++){ const W=w+2; f[0]=f[W-1]=0; for(let x=0;x<w;x++){ const q=d[y*w+x]; f[x+1]=q*q; } let k=0; v[0]=0; z[0]=-I; z[1]=I;
    for(let q=1;q<W;q++){ let s=((f[q]+q*q)-(f[v[k]]+v[k]*v[k]))/(2*q-2*v[k]); while(s<=z[k]){ k--; s=((f[q]+q*q)-(f[v[k]]+v[k]*v[k]))/(2*q-2*v[k]); } k++; v[k]=q; z[k]=s; z[k+1]=I; }
    k=0; for(let q=1;q<W-1;q++){ while(z[k+1]<q) k++; d[y*w+q-1]=(q-v[k])*(q-v[k])+f[v[k]]; } }
  return d; }
function tptSmooth_(H,T,w,h){ const n=w*h, A=new Float32Array(n), S=new Float32Array(n), R=6, K=[], b=new Float64Array(9), cx=x=>x<0?-x-1:x>=w?2*w-1-x:x, cy=y=>y<0?-y-1:y>=h?2*h-1-y:y; let t=0;
  for(let k=-R;k<=R;k++){ const v=Math.exp(-k*k/(2*TPT.sig*TPT.sig)); K.push(v); t+=v; } for(let k=0;k<K.length;k++) K[k]/=t;
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x; if(!T[i]) continue; let k=0; for(let v=-1;v<=1;v++) for(let u=-1;u<=1;u++){ const z=H[cy(y+v)*w+cx(x+u)]; let q=k++; while(q>0&&b[q-1]>z){ b[q]=b[q-1]; q--; } b[q]=z; } A[i]=b[4]; }
  for(let y=0;y<h;y++) for(let x=0;x<w;x++){ let s=0; for(let k=-R;k<=R;k++){ const Y=y+k; s+=K[k+R]*A[(Y>=0&&Y<h?Y:cy(Y))*w+x]; } S[y*w+x]=s; }
  const L=new Float64Array(w); for(let y=0;y<h;y++){ const o=y*w; for(let x=0;x<w;x++){ let s=0; for(let k=-R;k<=R;k++){ const X=x+k; s+=K[k+R]*S[o+(X>=0&&X<w?X:cx(X))]; } L[x]=s; } for(let x=0;x<w;x++) S[o+x]=L[x]; }
  return S; }
async function tptGrow_(S,T,w,h,pk,rest){ const n=w*h, L=new Int32Array(n), Q=[], V=[], A=[]; let age=0, N=0, t0=Date.now();
  const less=(a,b)=>V[a]!==V[b]?V[a]>V[b]:A[a]<A[b], push=(i)=>{ let k=N++; const v=S[i], a=age++; while(k>0){ const p=(k-1)>>1; if(V[p]>v||(V[p]===v&&A[p]<a)) break; Q[k]=Q[p]; V[k]=V[p]; A[k]=A[p]; k=p; } Q[k]=i; V[k]=v; A[k]=a; };
  const pop=()=>{ const r=Q[0], q=Q[--N], v=V[N], a=A[N]; let k=0; for(;;){ let c=2*k+1; if(c>=N) break; if(c+1<N&&less(c+1,c)) c++; if(v>V[c]||(v===V[c]&&a<A[c])) break; Q[k]=Q[c]; V[k]=V[c]; A[k]=A[c]; k=c; } Q[k]=q; V[k]=v; A[k]=a; return r; };
  const M=pk.map((i,k)=>[i,k+1]).sort((a,b)=>a[0]-b[0]); M.forEach(([i,k])=>{ L[i]=k; push(i); });
  for(let c=0;N;c++){ if(!(c&65535)&&Date.now()-t0>80){ await rest(); t0=Date.now(); } const i=pop(), x=i%w, l=L[i]; if(i>=w&&T[i-w]&&!L[i-w]){ L[i-w]=l; push(i-w); } if(x&&T[i-1]&&!L[i-1]){ L[i-1]=l; push(i-1); } if(x<w-1&&T[i+1]&&!L[i+1]){ L[i+1]=l; push(i+1); } if(i+w<n&&T[i+w]&&!L[i+w]){ L[i+w]=l; push(i+w); } }
  return L; }
function tptLobes_(L,S,w,h,pk,c,box){ const ids=Object.keys(box).map(Number);
  for(const l of ids) for(let t=0;t<2;t++){ const b=box[l]; if(!b||b.n*c*c<20) break; const x0=Math.max(0,b.x0-1), y0=Math.max(0,b.y0-1), W=Math.min(w-1,b.x1+1)-x0+1, H=Math.min(h-1,b.y1+1)-y0+1, m=new Uint8Array(W*H); let top=-1, p=0;
      for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const i=(y+y0)*w+x+x0; if(L[i]===l){ m[y*W+x]=1; if(S[i]>top){ top=S[i]; p=y*W+x; } } }
      const D=tptDist_(m,W,H), Z=(y,x)=>S[(y+y0)*w+x+x0], tx=p%W, ty=(p-tx)/W; let r1=0, q1=0; for(let i=0;i<D.length;i++){ const x=i%W, y=(i-x)/W; if(Math.hypot(y-ty,x-tx)<=.6/c&&D[i]>r1){ r1=D[i]; q1=i; } } r1=Math.sqrt(r1); if(!r1) break;
      const ax=q1%W, ay=(q1-ax)/W, d1=i=>{ const x=i%W; return Math.hypot((i-x)/W-ay,x-ax); }, rest=m.map((v,i)=>v&&d1(i)>r1?1:0), E=tptDist_(rest,W,H); let r2=0, q2=0; for(let i=0;i<E.length;i++) if(E[i]>r2){ r2=E[i]; q2=i; } r2=Math.sqrt(r2); const d=d1(q2), bx=q2%W, by=(q2-bx)/W;
      if(r2*c<Math.max(1.7,.45*r1*c)||d<.85*(r1+r2)) break; const at=f=>[tptEven_(ay+(by-ay)*f),tptEven_(ax+(bx-ax)*f)], e=at(r1/d); if(Z(by,bx)<2.5||Z(by,bx)<.88*Z(e[0],e[1])) break;
      let neck=1/0; for(let k=0;k<15;k++){ const q=at(k/14); neck=Math.min(neck,Math.sqrt(D[q[0]*W+q[1]])); } neck/=Math.min(r1,r2); if(!(Z(by,bx)/Z(ay,ax)<=.72||neck<=.75)) break;
      pk.push((by+y0)*w+bx+x0); const k=pk.length; for(let i=0;i<m.length;i++){ const x=i%W, y=(i-x)/W; if(m[i]&&Math.hypot(y-by,x-bx)/r2<d1(i)/r1) L[(y+y0)*w+x+x0]=k; }
      for(const q of [l,k]) box[q]={n:0,x0:1e9,y0:1e9,x1:-1,y1:-1}; for(let y=0;y<H;y++) for(let x=0;x<W;x++){ const q=box[L[(y+y0)*w+x+x0]]; if((L[(y+y0)*w+x+x0]===l||L[(y+y0)*w+x+x0]===k)&&q){ q.n++; q.x0=Math.min(q.x0,x+x0); q.x1=Math.max(q.x1,x+x0); q.y0=Math.min(q.y0,y+y0); q.y1=Math.max(q.y1,y+y0); } } } }
function tptEven_(v){ const f=Math.floor(v), d=v-f; return d<.5?f:d>.5?f+1:f%2?f+1:f; }
async function tptFind_(G,cos,rest){ const w=G.w, h=G.h, n=w*h, c=G.px*cos, H=new Float32Array(n), T=new Uint8Array(n), P=TPT; for(let i=0;i<n;i++){ const z=G.H[i]; H[i]=G.B[i]||!(z>0)?0:z; }
  for(let y=0;y<h-1;y++) for(let x=0;x<w-1;x++){ const i=y*w+x; if(H[i]>=2&&H[i+1]>=2&&H[i+w]>=2&&H[i+w+1]>=2) T[i]=T[i+1]=T[i+w]=T[i+w+1]=1; }
  await rest(); const S=tptSmooth_(H,T,w,h); await rest();
  let pk=[]; for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x, s=S[i]; if(!T[i]) continue; const R=(P.ra+P.rb*s)/c, r=Math.max(1,Math.ceil(R)); let ok=true; for(let v=-1;v<=1&&ok;v++) for(let u=-1;u<=1;u++) if(x+u>=0&&x+u<w&&y+v>=0&&y+v<h&&S[i+v*w+u]>s){ ok=false; break; }
      for(let v=Math.max(-r,-y);ok&&v<=r&&y+v<h;v++) for(let u=Math.max(-r,-x);u<=r&&x+u<w;u++) if(u*u+v*v<=R*R&&S[i+v*w+u]>s){ ok=false; break; } if(ok) pk.push(i); }
  pk.sort((a,b)=>S[b]-S[a]||a-b); await rest(); const L=await tptGrow_(S,T,w,h,pk,rest);
  const sd=new Map(), M=pk.length+1, pair=(i,j)=>{ const a=L[i], b=L[j]; if(a&&b&&a!==b){ const k=Math.min(a,b)*M+Math.max(a,b), v=Math.min(S[i],S[j]); if(!(sd.get(k)>=v)) sd.set(k,v); } }, par=new Int32Array(M), f=i=>{ while(par[i]!==i){ par[i]=par[par[i]]; i=par[i]; } return i; }; for(let i=0;i<M;i++) par[i]=i;
  for(let y=0;y<h;y++) for(let x=0;x<w-1;x++) pair(y*w+x,y*w+x+1); for(let i=0;i<n-w;i++) pair(i,i+w);
  [...sd].sort((a,b)=>b[1]-a[1]).forEach(([k,v])=>{ const i=f(Math.floor(k/M)), j=f(k%M); if(i===j) return; const a=pk[i-1], b=pk[j-1], lo=Math.min(S[a],S[b]), dip=lo-v; if(dip<Math.max(lo>6?.9:.5,.12*lo)&&dip<1.5&&Math.hypot(a%w-b%w,Math.floor(a/w)-Math.floor(b/w))*c<1.6+.22*lo){ if(S[a]>=S[b]) par[j]=i; else par[i]=j; } });
  const box={}; for(let i=0;i<n;i++) if(L[i]){ const l=L[i]=f(L[i]), x=i%w, y=(i-x)/w, b=box[l]||(box[l]={n:0,x0:x,y0:y,x1:x,y1:y}); b.n++; if(x<b.x0) b.x0=x; if(x>b.x1) b.x1=x; if(y>b.y1) b.y1=y; }
  await rest(); tptLobes_(L,S,w,h,pk,c,box); await rest();
  const out=[]; for(const k of Object.keys(box)){ const l=+k, b=box[l], A=b.n*c*c; if(A<P.least) continue; const z=[]; let sw=0,sx=0,sy=0,mx=0,my=0,xx=0,yy=0,xy=0, rim=0, by=0, rf=0;
    for(let y=Math.max(0,b.y0-1);y<=Math.min(h-1,b.y1+1);y++) for(let x=Math.max(0,b.x0-1);x<=Math.min(w-1,b.x1+1);x++){ const i=y*w+x; if(L[i]===l){ const v=H[i]; z.push(v); sw+=v; sx+=v*x; sy+=v*y; const u=x-b.x0, q=y-b.y0; mx+=u; my+=q; xx+=u*u; yy+=q*q; xy+=u*q; }
      else if((x&&L[i-1]===l)||(x<w-1&&L[i+1]===l)||(y&&L[i-w]===l)||(y<h-1&&L[i+w]===l)){ rim++; if(L[i]) by++; if(G.B[i]) rf++; } }
    z.sort((a,b)=>a-b); const q=.99*(z.length-1), i0=Math.floor(q), top=z[i0]+(q-i0)*((z[i0+1]===undefined?z[i0]:z[i0+1])-z[i0]), wide=2*Math.sqrt(A/Math.PI); if(top<P.low||wide<P.pole*top) continue;
    mx/=b.n; my/=b.n; xx=xx/b.n-mx*mx; yy=yy/b.n-my*my; xy=xy/b.n-mx*my; const e=Math.sqrt(Math.pow((xx-yy)/2,2)+xy*xy), l1=(xx+yy)/2+e, l2=Math.max(0,(xx+yy)/2-e); if(top<4&&Math.sqrt(l2/Math.max(l1,1e-9))<.28) continue;
    let x=sx/sw, y=sy/sw; if(L[tptEven_(y)*w+tptEven_(x)]!==l){ x=pk[l-1]%w; y=Math.floor(pk[l-1]/w); } out.push({x,y,h:top,w:wide,touch:rim?by/rim:0,roof:rim?rf/rim:0}); }
  return out; }
const TPT_GDB="H4sIAAAAAAAC/+09C3gbxZljx+/YcV6QNlAQgqQBHOvpV+o4yHpYSizJSGvixATdWlrLm8grZ3eNnfIoUEKTECAUml55FUr6QUmB40qhpZRSytE78tGDUkppQ0p7bbnmyvE8yOVScv/M7krasWTThN7Rdn5/f3bnf8z888+/u8rsP7OWcoQusg6LGUGxrrAMDlpHBD5lbbK0d7RsaLIMWnm7Bo7mdGpI5YcyAjBdbkdx5iQw3Q5nu4nrLFR12tvcxblFdV2Fum1tbcWZRVXdhaod7e0luEV1Wwp1HW1Od3FuUd1WU3fbncWZRVXbTKq0btu0uh2YK0opYRJGEox2tBI2EPFoknNVHBUUlR8dwwJuu30DUK0pQUnCyLe0wLkwqcKpu6UNztOymMKFDvclsxBCZYA+OKlEefhEhXZs08uzAXt8nl6Lq9nhbHZjcSxRBseFqDKOgsiD+pAfoWpUbS3rgbMo6kFeFEeDyKqfJdBaOMNHB+pA7cgNnCbkA00O9aMwkfSVkIpD7UGoNQb1hkAKyxaTa0UusLkdaPjYjOxAcxJ+MxxbgOaEPxecYckN8NcENcegzjDUHtatlZEAfxKaQCJKohFSs53UhuX7UQTkOd1eAaV1+byUA9pxQxsu0jZuF9vYATSX3mq15tYtjxcehWee8ZDixkMafdsPzqHLbx+pSu1Y7e068rU3fxwe6ltlHNFMUFZwXhNF3Wg1dNgL3cDuRFUV5TUc+MEPfxEyGt2gUlGJqj3A9hFOHP7wqJdBpFTFkSHO5Yi1hmwCBchIhfOsXihywAwhrJnArFk1UA8e1BC4PIjrwZQaL1FdS2Q9htwsHxgU1M6rtfMEMYnTzTRovUSX0GoMWlBvgVBrDbu9JKC8aE3eyD4SXRGolLa/MqDXHMmRwFAsESYe4wp8U90PxTBaD+wIviR0ctmAZn7ZOu144N7HXseXXy0gONt0+fWXTXv5YfEKfVBnoXJjBCsiiEejEImo4nYiUReAAM4AIYCyEKSjwFaxFypI4yeCzLweX3civkVRhVEvr/KZbBpX2whYhzm+bm5cEjBpISYT4TFeFflMTBhWMH0O7gGmh6AKQpkP2GBQuC1jAqEuBjzBoMaEDFSSlZQRcYxwTwH8eDFuTn8BbgtLxISxjJjke7NpeLyhudg5qiwIibGsKKlE1Lin1epeugTwi4D3AD4B+BPAg/gqAKGzAD1liAEDBgwYMGDAgAEDBgwYMGDwVwBlKD8DhucHTgcUkXnSZXGNdiwx6YLF85Mu1WuQgLagCTKxkgKOhbAb+hAPBG0aRgWUUX5SRhOp94KOhIah/TSKg5AMZxKcA68GW4TnZlpB9P0anz/g6e/l4tX9oQTnH+BO50YES0oY5sczqiXFqzye3Lcks9KwmB6XyaRJs8WkOdcb9MQ8Xs4fSwSisbCHq+jnAu1LTDKNPf5o2M/F1ukidd7s6JgsKIqQsporywnGuWjM0+OvCkm9oiScYpKq7+6NdlMSJ5skGsKegUQg1OtPxEPr/bMcXLfZ6DkxTxxbbK6jA8vUYTckoA+OVsMpZ2CnEIpFFSZVy3BWHuVVyiunU8pT/FJJyEEsNs9kXsLd02001YSbgrJllJ8UR8dH82OgiJ+mB2JJ8bqozgOlFwsuMAs6W1q5XLPNuFlC+UANn1mqPnPTlYRGenxCbmD7I95ouC/mj8f9PqP5ZcTBUjIXFZYeITsqqPIWqmF36broGKsvrA9PZ74/PycR7eeigd5QxG8YsAQbEB1Xs8MZiINSrdtK1DIlamuhqugwDqkVWGUOidcpjZ5mbrQ7kx2iGvxkEW1T8Ocb4rDoSTlDPBFfonirzSW6ykupYia0z1TvNJ13z6Rboi8BrDcXrpyYJxRJ5G4ipAMaLXerUgVZ5kVJyd2zzNYvL1rTNCafWVRhOp+fGI7GPSGvz8N54n4upzIHrNU4+es67/UYr4DlpXzumK5e850rb4xtGqUS9kewykKzSiiCB4aynlyfo1mFF5PkvqAIqkWUSE/MljeVrLH4Y8JRUn6aR0Zz6UZKPD7OKqlR7FGyrKT01MdK6Q4Xf8QYbw5O1x/1ewAPAJYD8WzAcwEVwBsAHwZ8B/CkcoTwq4hdgK8ANkAl6wCvB3wRsA4qCgIqgPsAq+EnxyrA7YCPAL6Ky1UIqYB3Af434JnVCF0AuAvwMcCD1ewXHAMGDBgwYMCAAQMGDBgwYPB/+eYAZx0eod4c1M6a9s3BkYI3B/X5dM2qOIohDvnRgJZDW4P/qQogHmWQggSk54sWUPTM0eoBOOtHEhKRCnRaar1OWT+NjJF+G6ZlZuO6OZQlaaP4RYaEkvjlBebVrS/JCZfi4JcZv8V9P3J9WY8/2uOND1rhn8TannjC0dHutjb5PFx/eNDqKyDF+4L+WDTkG7Tmaa2utnaHq63Z3uTsaG92trQ5na6WVteGDU19sVDYDzX0yIIgTYjJEWuTvdm+oak/EuKgXiENdEJytLlbXM4OZ4ujo8PtAlUyWJcNP64dzyPHy65snjEJ+5rXvnn7e089PiUJ+6Pd0Q8x29yYKCvXI7sNCpZydrNgwIABAwYMGDBgwIABAwYM/tqBnijD+EmLeaLs9qXascRE2Xn6tgIVcJyHV6kPoY1IQEmk5lapV/Sjfq0we2l5BYe2oDE81VS3tIJa/VyJ6vvQCPAVsogfT3zRAhV9ZEH0CBAqyjCh0UcIPJkiU1EcjYMFqt6GQ1s/Pq2MU5OpN8uESLpvFtdQcVQzrbiAMycwqx/FUG+uWIf3GRgmecJ4rk4kGcSoHlU2+OA0CTaMkg0LVFJtnl0TIknIo7kWMLGuD8lwOkYm67C0gCf/9BXzuBke6stoU4I1qLIyDh7iNTez3R3+hN0dPsSJRe26OvSZUkdysR2+dOOj6g3bVt30JQwv6VtCLDsHT8GeDWeT7zUlvlj9q+3LwtfdY5v9+dqeu7Ndk28/LSz0f/aEH3Vs/fnzD0AUnE+u4QfKQfzdvT/6Q0ts90uB3R8beefyjr3+xveVpy6To+dsdVrGN/zsSFXt2qy8SRnjk0Lt2mhsTbzP4/Uj9HZF56rJ0YzlQkFWxKy00upotlstgpTMpkQpvdLazwWWt1tXddV1+vy5CiygISkr1C1jgqSstI6o6tgKm21iYqJZUGSxOZkdtSnJEWGUV2weOdkTitsc9maXVVebVESTzoSrOSunbU673WEbCPfGieZyUVJUXkoKea2ZlUBWEYlZK62acSsKrLZ21VksnfrGCX28OtJ1fqetsIjZEX5UsGmCI2ImJQuSf3KMl1JCqmuYzygCaNB0LJxrBG+B0IW90JtN8hkf1D7EK0KO3WkzS5p0A3xSzcpb+uRsOuTTjchKkpDE+aBxVYYBoakhaThLOi2JGeizPC5YNRFfdpTk8k5xiEeW+S3RYY2vC4f5jVn5PC0CulydNlOZCIhSnmAHgcIyFugeTw+LkwUSZkJdp61gILqQ/rA551206Trh/mvT4d3bl3154fLPHKmdVMaats5afZu16Q8HB28+XLhbxGwu5vcn+qKhCBevP7+AYTzLKuNBT58f7Vv1QUM6FyMBgVfHZcGb4RVFc+lfUIDTxheJ8wJnFQ/5LpMEofzJ14BPy2bOXQE+rtAyiIACPpGPh3w42sgRE/RoyTeTJ2g9kox4MszIU7BAkFeiUBW+CjptegHT4RgQhUyKdCvavdrv5UK+TpuJjOV6+kgZ+9A/WfrSMYkRZ9O6U1WL6RiuJ1GbdzphEOmcJ3MlY4VBpy0vYKiElMh4JoP3rNI9UEAwZHoFKQ2jDtenfmYw+mQhKRrXbr5gsONwLxMwSzsxyDFh87gow/BoDeaKmktspk4fv5/yI/dBXBXFgtN6SQ+i0m5y/0W6Cd8lI/3h7lJuOsZ7m9m7IUkV0oJ8nHH4oTj4Q3egx+fDy6D+rP7TnubH6b7WlhZX60fShXEchBzz4PEFYSIQi4aZE4/dib1RzheKc4k/rxN92XHwynE6sf0j6cCgP9QT5Jj3js173lh0rS/kYdF3jP7zdQeZ647ZdQl/nGO/AY/Df73Rtcx/x+G/IDw7mAOP439x3qDfu4b9/jt2J5K5QvYj+vicGID7YIQ58Dh+BkbDYX+EYxMKx+HDfi68PhrxMxceuwsH2G/pY3Pcur9dx1EkRXsP04tf2FzU4nS1uBwtzuXtHQ7PcofDZ1/e7fe2Lrfb2+0tgTav29nafkmnTZPGev4BTit02nKndaSfnDgKP+b6OW+uo3kKltDfI+Un+bm4ODpGvFbAwZLxEX4sL2e8LunD77WgrzlmTjT/Akh/C0NR9ddKYeNlATnXiesLiOsNor7hfgh//6OAbyJjUY8s8PlmOm3mcl1uaAtlaApx6qQqSCr1Chh7mNC1jua+ASDIgoTf3k+JfiGblvmxETHpzWbllCjxqqB9ZsB4vbV2Ddf1kVsn1WnDZmkGDkRlMS1KXcvddohqo6Tx1pl460y8gXXaFeCwGwDa6wqvivWGtkNnrzdVsL5AH3iFmmFaM2zSDJs0w4WaA+u4bEaQ8evhrvbmjnZ8nXUY4BSW2zuwlXkZ3ZQ8Adxld4A5tEh4ikiYFgmK6ZH8DUN/mWqiGSEB16/b5WzFw6BdyjhqIXQUtYBXQCA3FDoacW5AyVfZXXVlKP+JCHzECWd4s6bHAcerWB4fAwYMGDBgwIABAwYMGDBg8NcM9Po1C+AFyLx+7VF9fqDE+jUsbmz0VDHT+rW6pRX12tcitJVbxlo2gznla554HQ/+qMAL91ZeeeiaT3Zf9/VVTx+odl1Fd6QCf0QTb05PL++hFasC2UxKkPGu6stuefbo2PtLIrsuvv/aHRf809u0aE1MULLjcpJsv739tp8vu+zoaHj70sivH+DTl9DK1Xpe/hkg+9NLXv6fJasfPuemxX/4wXOLzuihdWdxooS3DB867fqfLHBLPbfuOev173xf7KDlGjxDiirzSZXDs9Uu0PjVXVUPDR6+xXvlLdItZ1wev4jWmF/4HVELmQCyg1pos6J+c//a7u0V35Yjzq/aabVGfcbIonfCCTrDOzYr375/25qvnvuvh+t+tdRC68zTp4XFpCUiqBNZeRP26fOxzRcOv7bE+zm1uyGQjlTTWjVcdiybyaa34M3hhaX2323yHPY95oqccP2mO8po4TnxcflCYUuhVdvK97xwW/lwz87LD6zi59+weYpV2goPFazStfDgfVo86RcPfWpj999/RXp1z1P3PU9rVXPZbGYoO4l3ZacXfNGy+QVg+GMCE+/etv/OxXf5dzxjXxErf3Y/Lb0gv9qLzCXjmT/cj1lLz5xovGFDz33Rb32xsfvtG6f0Iydt9AMH92tvtl1VsXM4uGf1yd9adnVnktaq0tYj4S5f+9WfRE4d8p7zhde2Nj7iP/LolC7r35TF4fEfp1350hUvLOi58UqvPVwz990p4aHLFg7Ebx5K7W/c/13vg//11ulb97/RP6UDQVFRsxAdfMYS5uVNgoyXwX7q0apnbp08t/eew3vS15+9XaCvgEoS6fjaoJcw0ZINRsiSIMfRdGf6pxd87Zav+C4786XBt9oqvk1rzNE/caB3Aqu8V/ZQy4/8R1ff+/BE+fOfvXl+KRV9rQ/21SVHNk9cfefz0SuWJG9d9Ps7HPRANuoXQ2H4tY23XJhy3R/c89hk58XLvrmP1qnmtG9G4H6LrsvufCKRDD3yyoLXj9S+rNCyDX083JEylgA/BM5tAY1roOsH6zdGbz0cuP+Km1a+RWsshNGTBUWQVHJnyN8VWg5eNHnV6mjoO8G+2bsXDg5M6Yre7UKP7VvpORS0toS+93tHouPSc+fSOnPC2jcZdBX8tYttX7v1ia6d7/mvPv9jvz3l1ccepIO4PsZLabj1kNDFN7n5V7fubL7j0t7d7f/yVET8/XW0wnxvNiWkLOfxmXFDzZjbtugPoy8h7bPHrwEuBkYAUAK8HfBFwNnlCHkAJcA7AF8EnAWVOABFwC8DPg34LuBZUOHfAe4AfBTwdUArPCDPA7wC8EHA1wBPg+ckB7iVzaczYMCAAQMGDBgwYMCAAQMG/29z2/h8NzW3vbhs2rnt3QVz29UfYG82kJDJJ47xpmXGnHaVj2w2puYnuQt3cKvzAEf7HvIQGic7lykz7FiG58T9YNQfn9vwnUvtL5T5vvXgoccHHjtwBb3VFb0t0N43J/f/xv117yM9J0f2PvvqDwuzAsv0rj7HAocBAwYMGDBgwIABAwYMGDD4mwB65mQu4KvIPHNysEY7lpg5weLGzEnNB8gKnGPMnBibt9OZgXPysyjFBaZuhR9AWah0gqQbplAvHIeAncltMN/QDaQk2jSdSAja9JKt5fE283hax9h0HqFybSomCadv3PWNuQ0p2+/8D3/d9sRFby3opNMQ6fIcLQ0xJGnHuX28jBcgayVLdLiR7A2cL5eBYdDM/d9/dsPKfQejO8/d96m7X7z4FzNlO9bjtEijkQZvVlLJdtaYukAvCSlLSNIbKkOTuJV1K5J3PBII+j5X9bO9v/7Hf2ieKX1wkZ7tAw1pSVl6eW6uQZ1wkrlNk3AZeBfapueo6B5OyU3Lt615km5zYb5NMZdMV4Y/gIDe+MWOVxY5zn4mfN3Lv4zdtu2Ql66czjxq1LKNQpJeTWO+McIo2hZCJEL23jsox9wnhe76Qv/by9PWW+i26PKJurpCUjqFFDciZ8fTI7Xa4mcIiTk+QVHxInOc1BUdRuizuJm5D2x7dvbHz+z+7nvb//jywucO0gmZdF7diebFwkZ65qn6AuPMFkuYl/i0oFhMCXcfg4BVxaQ4htcl48E0FBG6EZsxdpOyf/PN/+65aifa+U72xBfpbFLajFPMZuRyS/VsupnMOY02Z0pyKkK7sF3JrWd/Y/dsZ/jzT9akTr/vS0N0Oh9t18lmu/TK9KGZyapTaauo3EAEdx7sq8COXfPmPRW8QlwQfXnV7xbRNtFJkyeQJEnamAbDBMKduenLcdP73/lx/6J9zsjdP+xZd8rOzQfoTEXaHSdQ0aLlLc7kh0VTgkXTQ2gnNuKewRUD57bc59lx97ytm7/cvp1OgaSNWGw2QkuI1PIhZ7LkE7QlpmxKhGfY0RuvbN2VuG6S897X6f7nFZfedSVtDz0eC/TxKDTEPBozNfs53Oy/+W5+1XVo/ppdd7RGnnz5yS6623Se58nmvM7ocKFbTjZ122IW/XiuCDcqkyBCF2JT3lz8jWsu/qUzcM/czifX1IsL6WRiOmF4kZ4gnLsX6+X5+hG3o/OmxIIuUoYuxi27Dlif/a6/t3vb9wZP2vSFi56fKTXZePREh80mFGn5E/rRkh22TOXm34TM1X+6WKGwHfB1wE3lCP0M0AdCewGdIPA04AXwk+glwAuqEPpPQKEa+gC4sYb9imTAgAEDBgwYMGDAgAEDBgz+Et+EwH//UT1gAPlQFCUAu9Fq5EdexGkvIcjMwdGjWB7/938qv7ZAO46CyIP6kN94UaJ9exGwkIPL+B3DUQYfKfhfH0y1rme8AAA=";
async function tptGdb_(rows,pts){ const zip=await new Response(new Blob([Uint8Array.from(atob(TPT_GDB),c=>c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer(), Z=new Uint8Array(zip), hd=JSON.parse(new TextDecoder().decode(Z.subarray(4,4+new DataView(zip).getUint32(0,true)))), files=[]; let at=4+new DataView(zip).getUint32(0,true), head=null;
  hd.files.forEach(([name,len])=>{ const d=Z.slice(at,at+len); at+=len; if(name==="head") head=d; else files.push({name,data:d}); });
  const n=rows.length, enc=new TextEncoder(), out=[], off=[], F=TPT_F, nf=F.length+1, nb=Math.ceil(nf/8); let x0=1/0,y0=1/0,x1=-1/0,y1=-1/0, pos=head.length, most=head.length-hd.desc-4;
  const vu=(a,v)=>{ while(v>=128){ a.push(v%128+128); v=Math.floor(v/128); } a.push(v); }, f8=(a,v)=>{ const b=new Uint8Array(new Float64Array([v]).buffer); for(let i=0;i<8;i++) a.push(b[i]); }, i4=(a,v)=>{ for(let i=0;i<4;i++) a.push(v>>(8*i)&255); };
  rows.forEach((r,k)=>{ const a=new Array(nb).fill(0), [x,y]=pts[k], g=[]; for(let i=nf;i<nb*8;i++) a[i>>3]|=1<<(i&7); x0=Math.min(x0,x); x1=Math.max(x1,x); y0=Math.min(y0,y); y1=Math.max(y1,y); vu(g,1); vu(g,Math.floor((x+400)*1e9+.5)+1); vu(g,Math.floor((y+400)*1e9+.5)+1); vu(a,g.length); a.push(...g);
    F.forEach((f,i)=>{ const v=r[i]; if(v==null||(f[1]!=="C"&&!isFinite(v))){ a[(i+1)>>3]|=1<<((i+1)&7); return; } if(f[1]==="C"){ const s=enc.encode(String(v)); vu(a,s.length); for(const c of s) a.push(c); } else if(f[1]==="I") i4(a,Math.round(v)); else f8(a,+v); });
    off.push(pos); const b=new Uint8Array(a.length+4); new DataView(b.buffer).setUint32(0,a.length,true); b.set(a,4); out.push(b); pos+=b.length; most=Math.max(most,a.length); });
  const tab=new Uint8Array(pos), D=new DataView(tab.buffer); tab.set(head); out.forEach((b,k)=>tab.set(b,off[k])); D.setUint32(4,n,true); D.setUint32(8,most,true); D.setUint32(24,pos,true); D.setUint32(28,0,true);
  [x0,y0,x1,y1].forEach((v,i)=>D.setFloat64(hd.ext+8*i,v,true)); const grid=n?Math.sqrt((x1-x0)*(y1-y0)/n):0; D.setFloat64(hd.grid,grid,true);
  const nk=Math.ceil(n/1024), X=new Uint8Array(16+nk*5120+16), E=new DataView(X.buffer); E.setUint32(0,3,true); E.setUint32(4,nk,true); E.setUint32(8,n,true); E.setUint32(12,5,true); off.forEach((o,i)=>{ E.setUint32(16+i*5,o,true); }); E.setUint32(20+nk*5120,nk,true); E.setUint32(24+nk*5120,nk,true);
  files.push({name:"a00000009.gdbtable",data:tab},{name:"a00000009.gdbtablx",data:X}); if(!(grid>0)) return files;
  const K=pts.map((p,i)=>[BigInt(Math.floor(p[0]/grid+536870912))<<31n|BigInt(Math.floor(p[1]/grid+536870912)),i+1]).sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:a[1]-b[1]), P=340, np=Math.ceil(n/P), two=np>1, I=new Uint8Array((np+(two?1:0))*4096+22), V=new DataView(I.buffer);
  for(let g=0;g<np;g++){ const o=(g+(two?1:0))*4096, L=K.slice(g*P,g*P+P); V.setUint32(o,g<np-1?g+3:0,true); V.setUint32(o+4,L.length,true); L.forEach((q,i)=>{ V.setUint32(o+12+i*4,q[1],true); V.setBigUint64(o+1372+i*8,q[0],true); }); if(two){ V.setUint32(8+g*4,g+2,true); if(g<np-1) V.setBigUint64(1372+g*8,L[P-1][0],true); } }
  if(two) V.setUint32(4,np-1,true); const t=I.length-22; I[t]=8; I[t+1]=64; [1,two?2:1,n,0,1].forEach((v,i)=>V.setUint32(t+2+i*4,v,true)); files.push({name:"a00000009.spx",data:I}); return files; }
function tptPlan_(polys){ let a=1/0,b=1/0,x=-1/0,y=-1/0; lidPolyXY_(polys).forEach(pg=>pg[0].forEach(p=>{ a=Math.min(a,p[0]); b=Math.min(b,p[1]); x=Math.max(x,p[0]); y=Math.max(y,p[1]); })); const s=TPT.px, i0=Math.floor(a/s)-TPT.m, j1=Math.ceil(y/s)+TPT.m, w=Math.ceil(x/s)+TPT.m-i0, h=j1-Math.floor(b/s)+TPT.m, n=Math.max(w,h)>512?512:256, W=Math.ceil(w/n)*n, H=Math.ceil(h/n)*n; return {how:W*H>TPT.max?"big":"grid",x0:i0*s,y1:j1*s,w:W,h:H,n,mb:W*H*1.75/1e6}; }
async function tptGrid_(P,sig,say){ const D=new Float32Array(P.w*P.h).fill(NaN), todo=[]; for(let y=0;y<P.h;y+=P.n) for(let x=0;x<P.w;x+=P.n) todo.push([x,y]); const all=todo.length; let done=0;
  const get=async(svc,B)=>{ for(let k=0;;k++) try{ return await terNum_(svc,10,B,P.n,sig); }catch(e){ if(sig.gone||k>1) throw e; await new Promise(z=>setTimeout(z,900*(k+1))); } };
  const run=async()=>{ while(todo.length){ const [x,y]=todo.shift(), s=TPT.px, B=[P.x0+x*s,P.y1-(y+P.n)*s,P.x0+(x+P.n)*s,P.y1-y*s], [g,t]=await Promise.all([get("Ontario_DTM_LidarDerived",B),get("Ontario_DSM_LidarDerived",B)]); if(sig.gone) throw new Error("closed");
      for(let r=0;r<P.n;r++) for(let c=0;c<P.n;c++){ const i=r*P.n+c, z=Math.round((t[i]-g[i])*10)/10; if(z>-50&&z<100) D[(y+r)*P.w+x+c]=Math.max(0,z); } done++; if(say) say(done,all); } };
  await Promise.all([run(),run()]); return {w:P.w,h:P.h,px:TPT.px,x0:P.x0,y0:P.y1,H:D}; }
function tptDbh_(h,w){ return h>0&&w>0?Math.exp(TPT.d[0]+TPT.d[1]*Math.log(h)+TPT.d[2]*Math.log(w)):null; }
function tptEst_(t){ const d=tptDbh_(t.h,t.w); if(!d) return null; const r=TPT.r.find(q=>d<=q[0]); return [Math.round(d),Math.round(d*r[1]),Math.round(d*r[2])]; }
function tptIn_(polys,la,lo){ return polys.some(pg=>pointInRing_(la,lo,pg[0])&&!pg.slice(1).some(h=>pointInRing_(la,lo,h))); }
async function tptLots_(polys){ let w=1/0,s=1/0,e=-1/0,n=-1/0; polys.forEach(pg=>pg[0].forEach(q=>{ s=Math.min(s,q[0]); n=Math.max(n,q[0]); w=Math.min(w,q[1]); e=Math.max(e,q[1]); })); const m=.0006, L=[]; let note="";
  try{ const fc=await pblFetch_({label:"Property boundaries"},[w-m,s-m,e+m,n+m].map(v=>+v.toFixed(6))), cov=fc.cov; fc.features.forEach(f=>{ const a=f.properties.ADDRESS; if(!a) return; f.geometry.coordinates.forEach(pg=>{ let x0=1/0,y0=1/0,x1=-1/0,y1=-1/0; pg[0].forEach(q=>{ x0=Math.min(x0,q[0]); x1=Math.max(x1,q[0]); y0=Math.min(y0,q[1]); y1=Math.max(y1,q[1]); }); L.push({a,pg,x0,y0,x1,y1}); }); });
    const name=k=>PBL_WHO_[k]?PBL_WHO_[k].name:k; if(!L.length) note=fc.features.some(f=>f.properties.NO_ADDR)?"The addresses did not come, so they are blank.":cov.ok.length?"The property map here gives no addresses, so they are blank.":"There is no property map here that the app may use, so the addresses are blank."; else note="Addresses: "+cov.ok.map(name).join(" and ")+"'s property map."+(cov.no.length?" None for "+cov.no.join(" or ")+".":"")+(fc.cut?" There were too many lots to read them all, so some are missing.":"");
    return {L,note,credit:L.length?cov.ok.map(k=>PBL_WHO_[k]?PBL_WHO_[k].credit:"").filter(Boolean):[]}; }
  catch(e){ return {L:[],note:"The property map did not answer, so the addresses are blank.",bad:true,credit:[]}; } }
function tptAddr_(t,A){ t.a=""; t.f=""; delete t.d; const kx=111320*Math.cos(t.la*Math.PI/180), ky=111132, rx=TPT.near/kx, ry=TPT.near/ky, p=[t.lo,t.la]; let best=null, bd=TPT.near; for(const l of A.L){ if(t.lo<l.x0-rx||t.lo>l.x1+rx||t.la<l.y0-ry||t.la>l.y1+ry) continue; if(caIn_(p,l.pg[0])&&!l.pg.slice(1).some(h=>caIn_(p,h))){ t.a=l.a; t.f="On this lot"; t.d=0; return t; }
    for(const r of l.pg) for(let i=0,j=r.length-1;i<r.length;j=i++){ const ax=(r[j][0]-t.lo)*kx, ay=(r[j][1]-t.la)*ky, bx=(r[i][0]-t.lo)*kx-ax, by=(r[i][1]-t.la)*ky-ay, q=bx*bx+by*by, u=q?Math.max(0,Math.min(1,-(ax*bx+ay*by)/q)):0, d=Math.hypot(ax+u*bx,ay+u*by); if(d<bd){ bd=d; best=l; } } }
  if(best){ t.a=best.a; t.f="Nearest lot"; t.d=Math.round(bd*10)/10; } return t; }
function tptStreet_(a){ const m=/^\s*\d+[A-Za-z]?(?:\s*[-–\/]\s*\d+[A-Za-z]?)?(?:\s+\d\/\d)?\s+([^,]+)/.exec(String(a||"")); return m?m[1].replace(/\s+and \d+ more$/,"").trim():""; }
function tptOrder_(T){ const n=t=>parseInt(t.a,10)||0; T.sort((a,b)=>(a.a?0:1)-(b.a?0:1)||tptStreet_(a.a).localeCompare(tptStreet_(b.a),"en")||n(a)-n(b)||a.a.localeCompare(b.a,"en",{numeric:true})||b.la-a.la||a.lo-b.lo); T.forEach((t,i)=>{ t.n=i+1; }); }
function tptName_(T){ const N={}; let b=""; T.forEach(t=>{ const s=tptStreet_(t.a); if(s){ N[s]=(N[s]||0)+1; if(!b||N[s]>N[b]) b=s; } }); return b||"Area drawn "+nowStr().slice(0,10); }
function tptShown_(s){ return s.T.filter(t=>!t.x&&!(s.skip&&t.k===2)); }
function tptOut_(s){ return tptShown_(s); }
function tptRows_(s){ return tptOut_(s).map(t=>{ const z=Math.max(15,Math.min(18,Math.floor((t.lo+180)/6)+1)), u=utmFwd_(t.la,t.lo,z), e=t.hand&&!t.w?null:tptEst_(t), c=[t.note,t.dbh?"":e?"DBH_EST is estimated from lidar, not measured":"No diameter"].filter(Boolean).join(". ");
    return {t,v:[t.n,t.a||null,tptStreet_(t.a)||null,t.f||null,t.f?t.d:null,t.h,t.w,t.dbh||null,e?e[0]:null,e?e[1]:null,e?e[2]:null,TPT_K[t.k][0],t.hand?"Added by hand":"Lidar",s.year||null,c||null,z+"N",Math.round(u.x*10)/10,Math.round(u.y*10)/10]}; }); }
function tptFile_(s,x){ return ("Tree points "+s.name+" "+s.made).replace(/[\\/:*?"<>|]+/g,"-").replace(/\s+/g," ").trim().slice(0,90)+(x||""); }
function tptShpFiles_(s){ const R=tptRows_(s), n=R.length, A=new DataView(new ArrayBuffer(100+n*28)), B=new DataView(new ArrayBuffer(100+n*8)), box=[1/0,1/0,-1/0,-1/0], base=tptFile_(s).replace(/[^\w-]+/g,"_"); R.forEach(({t})=>{ box[0]=Math.min(box[0],t.lo); box[1]=Math.min(box[1],t.la); box[2]=Math.max(box[2],t.lo); box[3]=Math.max(box[3],t.la); });
  [[A,50+n*14],[B,50+n*4]].forEach(([v,w])=>{ v.setInt32(0,9994); v.setInt32(24,w); v.setInt32(28,1000,true); v.setInt32(32,1,true); box.forEach((z,i)=>v.setFloat64(36+i*8,z,true)); }); R.forEach(({t},i)=>{ const o=100+i*28; A.setInt32(o,i+1); A.setInt32(o+4,10); A.setInt32(o+8,1,true); A.setFloat64(o+12,t.lo,true); A.setFloat64(o+20,t.la,true); B.setInt32(100+i*8,o/2); B.setInt32(104+i*8,10); });
  const D={TREENUMB:[8,0],LOTDIST_M:[7,1],HEIGHT:[6,1],CROWDIAM:[6,1],DBH:[6,1],DBH_EST:[5,0],DBH_LOW:[5,0],DBH_HIGH:[5,0],X:[10,1],Y:[11,1]}, F=TPT_F.map(f=>f[1]==="C"?{name:f[0],type:"C",len:f[2]}:{name:f[0],type:"N",len:D[f[0]][0],dec:D[f[0]][1]}), te=new TextEncoder();
  return [[".shp",new Uint8Array(A.buffer)],[".shx",new Uint8Array(B.buffer)],[".dbf",buildDbf_(F,R.map(r=>r.v.map((v,i)=>v==null?"":F[i].type==="N"?(+v).toFixed(F[i].dec):v)))],[".prj",te.encode('GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]')],[".cpg",te.encode(CPG_UTF8)]].map(([x,data])=>({name:base+x,data})).concat([tptReadme_(s)]); }
const FLOW_PX=2, FLOW_N=256, FLOW_MAX=2000, FLOW_POOL=60000, FLOW_DEEP=.5, FLOW_PIPE=30, FLOW_BANK=.3, FLOW_AREA=50;
function flowGround_(load){ const T=new Map(), at=(i,j)=>{ const t=T.get(Math.floor(i/FLOW_N)+","+Math.floor(j/FLOW_N)); return t?t[(FLOW_N-1-(j-Math.floor(j/FLOW_N)*FLOW_N))*FLOW_N+(i-Math.floor(i/FLOW_N)*FLOW_N)]:undefined; };
  return {T, at, need:async(i,j,m)=>{ const Q=[]; for(let a=Math.floor((i-m)/FLOW_N);a<=Math.floor((i+m)/FLOW_N);a++) for(let b=Math.floor((j-m)/FLOW_N);b<=Math.floor((j+m)/FLOW_N);b++){ const k=a+","+b; if(!T.has(k)) Q.push(load(a,b).then(z=>{ T.set(k,z); })); } if(Q.length) await Promise.all(Q); }}; }
const FLOW_D=[[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]];
function flowStep_(G,i,j,dev){ const z=G.at(i,j), n=FLOW_D.map(d=>G.at(i+d[0],j+d[1])); let best=null;
  for(let f=0;f<8;f++){ const c=f%2?(f+1)%8:f, d=f%2?f:f+1, a=n[c], b=n[d]; if(a!==a||b!==b) continue; const s1=z-a, s2=a-b; let r=Math.atan2(s2,s1), s=Math.hypot(s1,s2); if(r<0){ r=0; s=s1; } else if(r>Math.PI/4){ r=Math.PI/4; s=(z-b)/Math.SQRT2; } if(s>0&&(!best||s>best.s)) best={s,r,c,d,g:f%2?-1:1}; }
  if(best){ const A=dev+best.g*Math.sin(best.r), B=dev-best.g*Math.SQRT2*Math.sin(Math.PI/4-best.r), o=Math.abs(A)<=Math.abs(B)?[[best.c,A],[best.d,B]]:[[best.d,B],[best.c,A]]; for(const [k,v] of o) if(n[k]<z) return {i:i+FLOW_D[k][0],j:j+FLOW_D[k][1],dev:v}; }
  let k=-1,s=0; n.forEach((q,x)=>{ const t=(z-q)/(x%2?Math.SQRT2:1); if(t>s){ s=t; k=x; } }); return k<0?null:{i:i+FLOW_D[k][0],j:j+FLOW_D[k][1],dev:0}; }
async function flowPool_(G,i,j,alive){ const z0=G.at(i,j), H=[], seen=new Map(), key=(a,b)=>a+","+b, P=[];
  const push=e=>{ let k=H.push(e)-1; while(k){ const p=(k-1)>>1; if(H[p].z<=H[k].z) break; [H[p],H[k]]=[H[k],H[p]]; k=p; } }, pop=()=>{ const t=H[0], l=H.pop(); if(H.length){ H[0]=l; let k=0; for(;;){ let c=2*k+1; if(c>=H.length) break; if(c+1<H.length&&H[c+1].z<H[c].z) c++; if(H[k].z<=H[c].z) break; [H[k],H[c]]=[H[c],H[k]]; k=c; } } return t; };
  let level=z0, till=0, edge=false, out=null; const s={i,j,z:z0,up:null}; seen.set(key(i,j),1); push(s);
  while(H.length){ const c=pop(); if(c.z<z0){ out=c; break; } if(P.length>=FLOW_POOL) break; P.push(c); if(c.z>level){ level=c.z; till=P.length; }
    if(P.length%4000===0){ await 0; if(alive&&!alive()) throw new Error("closed"); }
    if(G.at(c.i+1,c.j+1)===undefined||G.at(c.i-1,c.j-1)===undefined||G.at(c.i+1,c.j-1)===undefined||G.at(c.i-1,c.j+1)===undefined) await G.need(c.i,c.j,2);
    for(const d of FLOW_D){ const a=c.i+d[0], b=c.j+d[1], k=key(a,b); if(seen.has(k)) continue; seen.set(k,1); const q=G.at(a,b); if(q===q) push({i:a,j:b,z:q,up:c}); else edge=true; } }
  const way=[]; for(let c=out;c&&c.up;c=c.up) way.unshift([c.i,c.j,c.z]);
  return {z0,level,depth:level-z0,cells:P.slice(0,till).filter(c=>c.z<level),way,out,edge}; }
function flowPipe_(G,P,cell){ const n=Math.floor(FLOW_PIPE/cell), low=P.cells.filter(c=>c.z<P.z0+.15); let b=null;
  for(const c of low.slice(0,400)) for(let a=0;a<32;a++){ const x=Math.cos(a*Math.PI/16), y=Math.sin(a*Math.PI/16); let top=c.z; for(let k=1;k<=n&&(!b||k<b.k);k++){ const i=Math.round(c.i+x*k), j=Math.round(c.j+y*k), z=G.at(i,j); if(z===undefined||z!==z) break; if(z>top) top=z; if(z<P.z0){ if(top-P.z0>=FLOW_BANK){ b={k,from:c,i,j,z,top}; } break; } } }
  return b; }
function flowOver_(P,a,b){ const S=new Map(P.cells.map(c=>[c.i+","+c.j,c])), at=(i,j)=>S.get(i+","+j), A=at(a[0],a[1]), B=at(b[0],b[1]); if(!A||!B) return null; const D=new Map([[A,0]]), up=new Map(), Q=[[A]]; let left=1;
  for(let r=0;r<Q.length&&left;r++) for(const c of Q[r]||[]){ left--; if(Math.floor(D.get(c)*2)!==r) continue; if(c===B){ left=0; break; } FLOW_D.forEach((d,x)=>{ const n=at(c.i+d[0],c.j+d[1]); if(!n) return; const t=D.get(c)+(x%2?Math.SQRT2:1); if(t<(D.has(n)?D.get(n):1/0)-1e-9){ D.set(n,t); up.set(n,c); const k=Math.floor(t*2); (Q[k]=Q[k]||[]).push(n); left++; } }); }
  if(A!==B&&!up.has(B)) return null; const w=[B]; while(w[0]!==A) w.unshift(up.get(w[0]));
  const line=(p,q)=>{ const n=Math.max(Math.abs(q.i-p.i),Math.abs(q.j-p.j)), L=[]; for(let k=1;k<=n;k++){ const c=at(Math.round(p.i+(q.i-p.i)*k/n),Math.round(p.j+(q.j-p.j)*k/n)); if(!c) return null; L.push(c); } return L; };
  const out=[]; let k=0; while(k<w.length-1){ let g=1, L=null; for(let s=w.length-1-k;s>=1;s=Math.floor(s/2)){ L=line(w[k],w[k+s]); if(L){ g=s; break; } } out.push(...(L||[w[k+1]])); k+=g; } return out; }
async function flowTrace_(G,i,j,far,cell,over,alive){ await G.need(i,j,30); let z=G.at(i,j); const o={path:[],pools:[],pipes:[],len:0,end:"far"}; if(z!==z||z===undefined){ o.end="none"; return o; }
  o.path.push([i,j,z,0,0]); let dev=0, left=over||0; const add=(a,b,q,kind)=>{ const p=o.path[o.path.length-1]; if(p[0]===a&&p[1]===b) return; o.len+=Math.hypot(a-p[0],b-p[1])*cell; o.path.push([a,b,q,kind,o.len]); };
  const cross=(P,a,b)=>{ const S=new Set(P.cells.map(c=>c.i+","+c.j)); let k=o.path.length-1; if(!S.has(a+","+b)||!S.has(o.path[k][0]+","+o.path[k][1])) return; while(k>0&&o.path[k][3]!==1&&S.has(o.path[k-1][0]+","+o.path[k-1][1])) k--;
    const w=flowOver_(P,o.path[k],[a,b]); if(!w) return; o.path.length=k+1; o.len=o.path[k][4]; o.pools=o.pools.filter(p=>p.at<=k); w.forEach(c=>add(c.i,c.j,c.z,2)); };
  for(let n=0;n<50000&&o.len<far;n++){ if(n%500===0&&alive&&!alive()) throw new Error("closed"); await G.need(i,j,3); const s=flowStep_(G,i,j,dev); if(s){ dev=s.dev; i=s.i; j=s.j; add(i,j,G.at(i,j),0); continue; }
    const P=await flowPool_(G,i,j,alive), big=P.depth>=FLOW_BANK; let pipe=null; if(big){ await G.need(i,j,40); pipe=flowPipe_(G,P,cell); if(pipe&&P.depth<FLOW_DEEP&&pipe.top-P.level<FLOW_BANK) pipe=null; }
    if(pipe){ cross(P,pipe.from.i,pipe.from.j); add(pipe.from.i,pipe.from.j,pipe.from.z,2); add(pipe.i,pipe.j,pipe.z,1); o.pipes.push({w:pipe.k*cell,h:pipe.top-P.z0}); i=pipe.i; j=pipe.j; dev=0; continue; }
    if(!P.out){ o.end=P.edge?"edge":"pool"; o.pool=P; break; }
    if(P.depth>=FLOW_DEEP&&P.cells.length*cell*cell>=FLOW_AREA){ if(left<=0){ o.end="pool"; o.pool=P; break; } left--; }
    const S=new Set(P.cells.map(c=>c.i+","+c.j)); let k=-1; P.way.forEach((c,x)=>{ if(S.has(c[0]+","+c[1])) k=x; }); if(k>=0) cross(P,P.way[k][0],P.way[k][1]); if(big&&P.cells.length*cell*cell>=FLOW_AREA){ P.at=o.path.length-1; o.pools.push(P); }
    for(const c of P.way.slice(k+1)){ if(o.len>=far) break; add(c[0],c[1],c[2],2); } i=P.out.i; j=P.out.j; dev=0; }
   while(o.path.length>2&&o.path[o.path.length-2][4]>=far){ o.path.pop(); o.len=o.path[o.path.length-1][4]; }
  o.pools=o.pools.filter(p=>p.at<o.path.length); o.pipes=o.pipes.slice(0,o.path.filter(p=>p[3]===1).length); return o; }
const THT_BANDS=[[2,"#fff3a6","2 to 5 m"],[5,"#cfe27a","5 to 10 m"],[10,"#74c476","10 to 15 m"],[15,"#2a9d87","15 to 20 m"],[20,"#2b6f9a","20 to 25 m"],[25,"#41408f","25 to 30 m"],[30,"#4a1260","over 30 m"]];
const THT_ZMIN=14, TCON_ZMIN=14, TCON_N=128, TCON_PAD=6, TCON_STEPS=[0.5,1,2,5], TCON_MIN=0.25, TCON_MAX=100, TCON_RING=12;
function tconRead_(v){ const n=Math.round(parseFloat(String(v==null?"":v).replace(",","."))*100)/100; return n>=TCON_MIN&&n<=TCON_MAX?n:0; }
function terNumRule_(k){ const f=(n,a,t)=>({rasterFunction:n,rasterFunctionArguments:a,outputPixelType:t}), and=(m,t)=>f("Local",{Rasters:[whole,m],Operation:11},t),
    whole=f("Arithmetic",{Raster:"$$",Raster2:k,Operation:3},"S32"), hi=f("Arithmetic",{Raster:and(65280,"S32"),Raster2:256,Operation:4},"U8");
  return encodeURIComponent(JSON.stringify(f("CompositeBand",{Rasters:[hi,and(255,"U8"),hi]},"U8"))); }
function terNumUrl_(svc,k,box,n){ return LID_BASE+svc+"/ImageServer/exportImage?bbox="+box.join(",")+"&bboxSR=3857&imageSR=3857&size="+n+","+n+"&format=png32&pixelType=U8&interpolation=RSP_NearestNeighbor&renderingRule="+terNumRule_(k)+"&f=image"; }
async function terPng_(buf){ const b=new Uint8Array(buf), dv=new DataView(buf); if(b.length<60||dv.getUint32(0)!==0x89504e47) throw new Error("fault"); let p=8, w=0, h=0; const parts=[];
  while(p+12<=b.length){ const n=dv.getUint32(p), t=String.fromCharCode(b[p+4],b[p+5],b[p+6],b[p+7]); if(t==="IHDR"){ w=dv.getUint32(p+8); h=dv.getUint32(p+12); if(b[p+16]!==8||b[p+17]!==6||b[p+20]) throw new Error("fault"); } else if(t==="IDAT") parts.push(b.subarray(p+8,p+8+n)); p+=12+n; }
  if(typeof DecompressionStream==="undefined") throw new Error("old");
  const raw=new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer()), st=w*4, px=new Uint8Array(st*h); if(raw.length<(st+1)*h) throw new Error("fault");
  for(let y=0;y<h;y++){ const f=raw[y*(st+1)], s=y*(st+1)+1, o=y*st;
    for(let i=0;i<st;i++){ const a=i>3?px[o+i-4]:0, u=y?px[o+i-st]:0; let q=0; if(f===1) q=a; else if(f===2) q=u; else if(f===3) q=(a+u)>>1; else if(f===4){ const c=i>3&&y?px[o+i-st-4]:0, e=a+u-c, x=Math.abs(e-a), v=Math.abs(e-u), z=Math.abs(e-c); q=x<=v&&x<=z?a:v<=z?u:c; } px[o+i]=raw[s+i]+q; } }
  return {w,h,px}; }
const TER_LINE=4, TER_AGAIN=[.7,5,10,20,40,60];
var _terQ=[], _terOn=0, _terMiss=0, _terAgain=TER_AGAIN.map(s=>s*1000);
function terNext_(){ _terQ=_terQ.filter(q=>{ if(q.sig.gone){ q.no(new Error("closed")); return false; } return true; }); while(_terQ.length&&_terOn<(_terMiss>=TER_LINE?1:TER_LINE)){ _terOn++; _terQ.shift().ok(); } }
async function terNum_(svc,k,box,n,sig){ if(sig.gone) throw new Error("closed"); await new Promise((ok,no)=>{ _terQ.push({sig,ok,no}); terNext_(); });
  const a=new AbortController(), t=setTimeout(()=>a.abort(),_lidWait); (sig.c=sig.c||[]).push(a);
  try{ if(sig.gone) throw new Error("closed"); const r=await fetch(terNumUrl_(svc,k,box,n),{signal:a.signal}); if(!r.ok) throw new Error("status "+r.status); const b=await r.arrayBuffer(), q=await terPng_(b), v=new Float32Array(n*n); if(q.w!==n||q.h!==n) throw new Error("fault"); _terMiss=0;
    for(let i=0;i<v.length;i++) v[i]=q.px[i*4+3]?(q.px[i*4]*256+q.px[i*4+1])/k:NaN; return v; }
  catch(e){ if(!sig.gone) _terMiss++; throw e; } finally{ clearTimeout(t); _terOn--; terNext_(); } }
async function terTry_(make,t,c,s,told){ for(let k=0;;k++){ try{ await make(t,c,s); s.ok=true; s.bad=false; return told(null); }catch(e){ if(s.gone||String(e&&e.message)==="old"){ s.bad=true; return told(e); } if(k||_terMiss>=TER_LINE){ s.bad=true; told(e); } }
    const until=Date.now()+_terAgain[Math.min(k,_terAgain.length-1)]; while(!s.gone&&(Date.now()<until||document.hidden)) await new Promise(z=>setTimeout(z,Math.min(500,Math.max(20,until-Date.now())))); if(s.gone) return told(new Error("closed")); } }
function thtRgb_(){ return THT_BANDS.map(b=>[b[0],parseInt(b[1].slice(1,3),16),parseInt(b[1].slice(3,5),16),parseInt(b[1].slice(5,7),16)]); }
function thtTidy_(d,n){ const o=d.slice(); for(let y=1;y<n-1;y++) for(let x=1;x<n-1;x++){ const i=y*n+x, z=d[i]; if(z!==z) continue; const t=[]; for(const k of [-n-1,-n,-n+1,-1,1,n-1,n,n+1]) if(d[i+k]>=2) t.push(d[i+k]); if(z<2){ if(t.length>=6) o[i]=t.sort((a,b)=>a-b)[t.length>>1]; } else if(!t.length) o[i]=0; } return o; }
const THT_PAD=20, THT_EDGE=2.2, THT_THIN=1.3, THT_BIT=8, THT_NEAR=10, THT_SPECK=4, THT_DOT=1, THT_POLE=6, THT_GRID={17:[1,.23],16:[2,.23],15:[2,.42]}, THT_ZROOF=15;
function thtRoof_(G,cos,rms){ const w=G.w, h=G.h, H=G.H, c=G.px*cos, B=G.B=new Uint8Array(w*h), need=ROOF_AREA/c/c, Q=[], S=[], L=[];
  for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++){ const i=y*w+x; if(!(H[i]>ROOF_MIN)) continue; let s=0, q=0, a=0, b=0; for(let v=-1;v<=1;v++) for(let u=-1;u<=1;u++){ const z=H[i+v*w+u]||0; s+=z; q+=z*z; a+=u*z; b+=v*z; }
    const g=Math.sqrt(a*a+b*b)/6/c, t=rms+.3*Math.max(0,g-.5); if(g<ROOF_STEEP&&q-s*s/9-(a*a+b*b)/6<9*t*t) B[i]=1; }
  for(let i=0;i<B.length;i++) if(B[i]===1){ Q.length=0; Q.push(i); B[i]=2; for(let k=0;k<Q.length;k++) for(const o of [Q[k]-1,Q[k]+1,Q[k]-w,Q[k]+w]) if(B[o]===1){ B[o]=2; Q.push(o); } if(Q.length>=need) for(const o of Q) B[o]=3; else if(c<1.2&&Q.length*c*c>=ROOF_SMALL[0]) L.push(Q.slice()); }
  roofSmall_(G,L,c*c,c); for(let i=0;i<B.length;i++) if(B[i]===3) S.push(i);
  B.fill(0); for(const i of S) for(const o of [i,i-1,i+1,i-w,i+w]) if(o===i||H[o]>1) B[o]=1; return S.length; }
const THT_BOX=[4,60], THT_FENCE=6;
function thtBox_(G,cos,T,O){ const w=G.w, h=G.h, n=w*h, B=G.B, H=G.H, c=G.px*cos, V=new Uint8Array(n), P=[], fill=ok=>{ for(let k=0;k<P.length;k++) for(const o of [-1,1,-w,w]){ const p=P[k]+o, x=P[k]%w; if((o===-1&&!x)||(o===1&&x===w-1)||p<0||p>=n||V[p]||!ok(p)) continue; V[p]=1; P.push(p); } }, long=()=>{ let i=1e9, j=-1, k=1e9, l=-1; for(const p of P){ const x=p%w, y=(p-x)/w; i=Math.min(i,x); j=Math.max(j,x); k=Math.min(k,y); l=Math.max(l,y); } return Math.hypot(j-i+1,l-k+1)*c; }, gone=()=>{ for(const p of P){ B[p]=3; T[p]=0; } };
  for(let i=0;i<n;i++) if(T[i]&&!V[i]){ P.length=0; P.push(i); V[i]=1; fill(p=>T[p]); const A=P.length*c*c; if(A<THT_BOX[0]||A>THT_BOX[1]) continue; const z=P.map(p=>H[p]).sort((a,b)=>a-b), at=f=>z[Math.floor(f*(z.length-1))]; if(at(.95)>4||at(.9)-at(.3)>=.3) continue; if(P.length>.7*thtRect_(P,w)) gone(); }
  V.fill(0); for(let i=0;i<n;i++) if(T[i]&&!O[i]&&!V[i]&&H[i]<4){ P.length=0; P.push(i); V[i]=1; fill(p=>T[p]&&!O[p]&&H[p]<4); if(P.length*c<THT_FENCE) continue; if(long()>=THT_FENCE) gone(); } }
const THT_SHED=[.08,2,4.6,.72,.8];
function thtShed_(G,cos,T){ const w=G.w, h=G.h, n=w*h, B=G.B, H=G.H, q=G.px*cos, D=[-1,1,-w,w], [rms,least,high,full,rim]=THT_SHED, E=new Uint8Array(n);
  for(let y=1;y<h-1;y++) for(let x=1;x<w-1;x++){ const i=y*w+x; if(!T[i]||H[i]>high) continue; let s=0, a=0, b=0, z2=0, low=9; for(let v=-1;v<=1;v++) for(let u=-1;u<=1;u++){ const z=H[i+v*w+u]; s+=z; a+=u*z; b+=v*z; z2+=z*z; if(!(z>=low)) low=z; } if(low>=1.6&&z2-s*s/9-(a*a+b*b)/6<9*rms*rms&&Math.hypot(a,b)<6*q) E[i]=1; }
  for(let i=0;i<n;i++) if(E[i]===1){ const Q=[i]; E[i]=2; for(let k=0;k<Q.length;k++) for(const o of D){ const p=Q[k]+o; if(E[p]===1){ E[p]=2; Q.push(p); } } if(Q.length*q*q<least||Q.length*q*q>THT_BOX[1]) continue;
    const S=new Set(), z=Q.map(p=>H[p]).sort((a,b)=>a-b), low=z[Math.floor(z.length*.1)]-.7; for(const p of Q) for(let v=-w;v<=w;v+=w) for(let u=-1;u<=1;u++) S.add(p+v+u); if(S.size<=full*thtRect_(S,w)) continue;
    const R=new Set(); for(const p of S) for(const o of D) if(p+o>=0&&p+o<n&&!S.has(p+o)) R.add(p+o); let k=0; for(const p of R) if(H[p]<low||D.some(o=>H[p+o]<low)) k++; if(k<rim*R.size) continue;
    for(const p of R) if(H[p]<=z[z.length-1]+.3) S.add(p); for(const p of S) if(T[p]){ T[p]=0; B[p]=3; } } }
function thtRect_(P,w){ let m=1e9; for(let t=0;t<18;t++){ const a=Math.cos(t*Math.PI/36), b=Math.sin(t*Math.PI/36); let i=1e9, j=-1e9, k=1e9, l=-1e9; for(const p of P){ const x=p%w, y=(p-x)/w, u=x*a+y*b, v=y*a-x*b; i=Math.min(i,u); j=Math.max(j,u); k=Math.min(k,v); l=Math.max(l,v); } m=Math.min(m,(j-i+1)*(l-k+1)); } return m; }
function thtEdge_(G,cos){ const w=G.w, h=G.h, n=w*h, B=G.B, H=G.H, c=G.px*cos, far=k=>{ const D=new Float32Array(n), e=1.414; for(let i=0;i<n;i++) D[i]=B[i]===1||(k&&B[i]===2)?0:1e6;
    for(let y=0;y<h;y++) for(let x=0;x<w;x++){ const i=y*w+x; let d=D[i]; if(x) d=Math.min(d,D[i-1]+1); if(y){ d=Math.min(d,D[i-w]+1); if(x) d=Math.min(d,D[i-w-1]+e); if(x<w-1) d=Math.min(d,D[i-w+1]+e); } D[i]=d; }
    for(let y=h-1;y>=0;y--) for(let x=w-1;x>=0;x--){ const i=y*w+x; let d=D[i]; if(x<w-1) d=Math.min(d,D[i+1]+1); if(y<h-1){ d=Math.min(d,D[i+w]+1); if(x) d=Math.min(d,D[i+w-1]+e); if(x<w-1) d=Math.min(d,D[i+w+1]+e); } D[i]=d; } return D; };
  const R=far(0), E=Math.max(1,THT_EDGE/c), q=Math.max(2,Math.round(THT_THIN/c)), T=new Uint8Array(n), O=new Uint8Array(n); for(let i=0;i<n;i++) T[i]=!B[i]&&H[i]>=2?1:0;
  for(let y=0;y<=h-q;y++) for(let x=0;x<=w-q;x++){ if(!T[y*w+x]) continue; let ok=1; for(let b=0;b<q&&ok;b++) for(let a=0;a<q;a++) if(!T[(y+b)*w+x+a]){ ok=0; break; } if(ok) for(let b=0;b<q;b++) for(let a=0;a<q;a++) O[(y+b)*w+x+a]=1; }
  for(let i=0;i<n;i++) if(T[i]&&R[i]<=E&&!O[i]){ B[i]=3; T[i]=0; }
  const P=[], part=(V,go)=>{ for(let i=0;i<n;i++) if(V[i]===1&&R[i]<=E){ P.length=0; P.push(i); V[i]=2; let by=0, on=0; for(let k=0;k<P.length;k++){ const p=P[k], x=p%w; if(R[p]<=E) by++; if(R[p]<1.5) on++; if(x&&V[p-1]===1){ V[p-1]=2; P.push(p-1); } if(x<w-1&&V[p+1]===1){ V[p+1]=2; P.push(p+1); } if(p>=w&&V[p-w]===1){ V[p-w]=2; P.push(p-w); } if(p+w<n&&V[p+w]===1){ V[p+w]=2; P.push(p+w); } } if(go(P.length,by,on)) for(const p of P){ B[p]=3; T[p]=0; } } };
  part(T.map((t,i)=>t&&R[i]<=E&&H[i]<LID_TREE?1:0),(a,by,on)=>on*12>=a); part(T.slice(),(a,by)=>a*c*c<THT_BIT&&by*10>a*7);
  if(c<.7) thtShed_(G,cos,T); if(c<1.2) thtBox_(G,cos,T,O);
  const N=far(1), m=THT_NEAR/c, big=THT_SPECK/c/c, dot=THT_DOT/c/c, Q=[]; for(let i=0;i<n;i++) if(T[i]===1){ Q.length=0; Q.push(i); T[i]=2; let near=false, top=0; for(let k=0;k<Q.length;k++){ const q=Q[k], x=q%w, y=(q-x)/w; if(N[q]<=m) near=true; if(H[q]>top) top=H[q]; for(let b=-1;b<=1;b++) for(let a=-1;a<=1;a++){ const X=x+a, Y=y+b, o=Y*w+X; if(X>=0&&Y>=0&&X<w&&Y<h&&T[o]===1){ T[o]=2; Q.push(o); } } } if(near&&Q.length<big&&(Q.length<dot||top>=THT_POLE)) for(const q of Q) B[q]=3; } }
function thtGround_(g,n){ const m=n/2, o=new Float32Array(n*n); for(let y=0;y<n;y++){ const fy=Math.max(0,Math.min(m-1,(y-.5)/2)), a=Math.min(m-2,Math.floor(fy)), v=fy-a; for(let x=0;x<n;x++){ const fx=Math.max(0,Math.min(m-1,(x-.5)/2)), b=Math.min(m-2,Math.floor(fx)), u=fx-b, i=a*m+b, z=(g[i]*(1-u)+g[i+1]*u)*(1-v)+(g[i+m]*(1-u)+g[i+m+1]*u)*v; o[y*n+x]=z===z?z:g[(y>>1)*m+(x>>1)]; } } return o; }
async function thtRead_(c,sig){ const box=imgBBox3857_(c.x,c.y,c.z).split(",").map(Number), far=c.z<18, [f,rms]=THT_GRID[c.z]||[1,0], n=256*f, px=(box[2]-box[0])/n, m=c.z<THT_ZROOF?0:2*Math.ceil(THT_PAD/px/2), w=n+2*m, q=m*px, B=[box[0]-q,box[1]-q,box[2]+q,box[3]+q], half=far&&m>0;
  const [g0,s]=await Promise.all([terNum_("Ontario_DTM_LidarDerived",10,B,half?w/2:w,sig),terNum_("Ontario_DSM_LidarDerived",10,B,w,sig)]); if(sig.gone) return null;
  const g=half?thtGround_(g0,w):g0, d=g.map((e,i)=>Math.round((s[i]-e)*10)/10), H=thtTidy_(d,w); if(!m) return {H,n,m,w};
  const cos=1/Math.cosh((box[1]+box[3])/2/LID_KM), G={w,h:w,px,H:Float32Array.from(d,z=>z>-50&&z<100?Math.max(0,z):NaN)}; if(far) thtRoof_(G,cos,rms); else lidRoof_(G,cos); if(c.z>THT_ZROOF) await lidWires_(G,cos); thtEdge_(G,cos); if(sig.gone) return null;
  for(let i=0;i<H.length;i++) if(G.B[i]) H[i]=0; return {H,n,m,w,B:G.B}; }
async function thtTile_(cv,c,sig){ const r=await thtRead_(c,sig); if(!r) return; const n=r.n; cv.width=cv.height=n; const x=cv.getContext("2d"), im=x.createImageData(n,n), B=thtRgb_();
  for(let y=0;y<n;y++) for(let X=0;X<n;X++){ const d=r.H[(y+r.m)*r.w+X+r.m], i=y*n+X; if(!(d>=2&&d<100)) continue; let k=B.length-1; while(d<B[k][0]) k--; im.data[i*4]=B[k][1]; im.data[i*4+1]=B[k][2]; im.data[i*4+2]=B[k][3]; im.data[i*4+3]=255; }
  x.putImageData(im,0,0); }
function tconEvery_(z){ return (z===15&&TERR.conInt<2)||(z<15&&TERR.conInt<5)?5:1; }
function tconSmooth_(v,n){ const W=[1,4,6,4,1]; for(let t=0;t<4;t++){ const o=new Float32Array(v.length), dx=t%2?0:1, dy=1-dx;
    for(let y=0;y<n;y++) for(let x=0;x<n;x++){ const i=y*n+x; if(v[i]!==v[i]){ o[i]=NaN; continue; } let a=0,w=0; for(let k=-2;k<=2;k++){ const X=x+k*dx, Y=y+k*dy; if(X<0||Y<0||X>=n||Y>=n) continue; const z=v[Y*n+X]; if(z===z){ a+=z*W[k+2]; w+=W[k+2]; } } o[i]=a/w; } v=o; } return v; }
function tconLines_(v,n,step,from,to){ const seg=new Map(), e=1e-4;
  for(let y=from;y<to;y++) for(let x=from;x<to;x++){ const i=y*n+x, a=v[i]+e, b=v[i+1]+e, c=v[i+n+1]+e, d=v[i+n]+e, lo=Math.min(a,b,c,d), hi=Math.max(a,b,c,d); if(!(hi-lo>=0)) continue;
    for(let k=Math.ceil(lo/step);k*step<hi;k++){ const L=k*step, P=[]; if(lo>=L) continue;
      if((a<L)!==(b<L)) P.push([x+(L-a)/(b-a),y,"h"+i]); if((b<L)!==(c<L)) P.push([x+1,y+(L-b)/(c-b),"v"+(i+1)]); if((d<L)!==(c<L)) P.push([x+(L-d)/(c-d),y+1,"h"+(i+n)]); if((a<L)!==(d<L)) P.push([x,y+(L-a)/(d-a),"v"+i]);
      if(P.length<2) continue; let S=seg.get(k); if(!S) seg.set(k,S=[]); if(P.length===2) S.push(P); else if(((a+b+c+d)/4<L)===(a<L)) S.push([P[0],P[1]],[P[2],P[3]]); else S.push([P[0],P[3]],[P[1],P[2]]); } }
  const out=new Map(); seg.forEach((S,k)=>{ const at=new Map(), put=(q,s)=>{ const l=at.get(q); if(l) l.push(s); else at.set(q,[s]); }; S.forEach((s,i)=>{ put(s[0][2],i); put(s[1][2],i); }); const used=new Uint8Array(S.length), lines=[];
    const walk=(i,end)=>{ const pts=[]; let q=end; while(i>=0){ used[i]=1; const s=S[i], o=s[0][2]===q?s[1]:s[0]; pts.push(o); q=o[2]; i=(at.get(q)||[]).find(j=>!used[j]); if(i===undefined) i=-1; } return pts; };
    S.forEach((s,i)=>{ if(used[i]) return; const f=walk(i,s[0][2]), j=(at.get(s[0][2])||[]).find(z=>!used[z]), r=j===undefined?[]:walk(j,s[0][2]); const l=r.reverse().concat([s[0]],f); if(l.length<=TCON_RING&&l[0][2]===l[l.length-1][2]) return; lines.push(l); }); out.set(k,lines); }); return out; }
function tconTxt_(z){ return String(Math.round(z*100)/100); }
function tconDraw_(cv,g){ const dpr=Math.min(3,Math.max(1,window.devicePixelRatio||1)), x=(cv.width=cv.height=Math.round(256*dpr),cv.getContext("2d")), every=tconEvery_(g.z), step=TERR.conInt*every, f=256/g.cells, P=q=>[(q[0]+.5-TCON_PAD)*f,(q[1]+.5-TCON_PAD)*f];
  x.setTransform(dpr,0,0,dpr,0,0); x.lineJoin="round"; x.lineCap="round"; const L=tconLines_(g.v,g.n,step,TCON_PAD-3,g.n-TCON_PAD+2), all=[]; L.forEach((ls,k)=>ls.forEach(l=>all.push({z:k*step,big:every===5||k%5===0,p:l.map(P)})));
  const lab=[], tryOn=l=>{ if(lab.some(q=>q.z===l.z)) return; x.font="600 11px system-ui,sans-serif"; const w=x.measureText(tconTxt_(l.z)+" m").width, m=w/2+5; let len=[0]; for(let i=1;i<l.p.length;i++) len.push(len[i-1]+Math.hypot(l.p[i][0]-l.p[i-1][0],l.p[i][1]-l.p[i-1][1])); const T=len[len.length-1]; if(T<w+34) return;
      const at=s=>{ let i=1; while(i<len.length-1&&len[i]<s) i++; const t=(s-len[i-1])/((len[i]-len[i-1])||1); return [l.p[i-1][0]+(l.p[i][0]-l.p[i-1][0])*t,l.p[i-1][1]+(l.p[i][1]-l.p[i-1][1])*t]; };
      for(let r=0;r<9;r++){ const s=T*(.5+(r%2?1:-1)*Math.ceil(r/2)*.1); if(s-w/2<4||s+w/2>T-4) continue; const a=at(s-w/2), b=at(s+w/2), c=at(s), d=Math.hypot(b[0]-a[0],b[1]-a[1]); if(d<w*.9||c[0]<m||c[1]<m||c[0]>256-m||c[1]>256-m||lab.some(q=>Math.hypot(q.x-c[0],q.y-c[1])<46)) continue;
        let ang=Math.atan2(b[1]-a[1],b[0]-a[0]); if(ang>Math.PI/2) ang-=Math.PI; if(ang<-Math.PI/2) ang+=Math.PI; lab.push({z:l.z,x:c[0],y:c[1],ang,w}); return; } };
  const long=l=>l.p.length; all.filter(l=>l.big).sort((a,b)=>long(b)-long(a)).forEach(tryOn); if(!lab.length) all.filter(l=>!l.big).sort((a,b)=>long(b)-long(a)).forEach(l=>{ if(!lab.length) tryOn(l); });
  if(lab.length){ x.save(); x.beginPath(); x.rect(0,0,256,256); lab.forEach(q=>{ const c=Math.cos(q.ang), s=Math.sin(q.ang), a=q.w/2+2, b=7; [[-a,-b],[-a,b],[a,b],[a,-b]].forEach((r,i)=>x[i?"lineTo":"moveTo"](q.x+r[0]*c-r[1]*s,q.y+r[0]*s+r[1]*c)); x.closePath(); }); x.clip("evenodd"); }
  const pass=(col,thin,thick)=>[false,true].forEach(b=>{ x.beginPath(); all.forEach(l=>{ if(l.big===b) l.p.forEach((q,i)=>x[i?"lineTo":"moveTo"](q[0],q[1])); }); x.strokeStyle=col; x.lineWidth=b?thick:thin; x.stroke(); });
  pass("rgba(40,20,0,.45)",2.4,3.8); pass("#ffc67a",1,2); if(lab.length) x.restore();
  lab.forEach(q=>{ x.save(); x.translate(q.x,q.y); x.rotate(q.ang); x.textAlign="center"; x.textBaseline="middle"; x.lineWidth=3; x.strokeStyle="rgba(40,20,0,.85)"; x.fillStyle="#ffe3b8"; const t=tconTxt_(q.z)+" m"; x.strokeText(t,0,0); x.fillText(t,0,0); x.restore(); }); }
async function tconTile_(cv,c,sig){ const b=imgBBox3857_(c.x,c.y,c.z).split(",").map(Number), cells=c.z>18?Math.max(4,TCON_N>>(c.z-18)):TCON_N, u=(b[2]-b[0])/cells, m=u*TCON_PAD, n=cells+2*TCON_PAD;
  const v=await terNum_("Ontario_DTM_LidarDerived",100,[b[0]-m,b[1]-m,b[2]+m,b[3]+m],n,sig); if(sig.gone) return; cv._con={v:tconSmooth_(v,n),n,cells,z:c.z}; tconDraw_(cv,cv._con); }
function utmFwd_(lat,lon,zone){ const a=6378137.0,f=1/298.257223563,k0=0.9996,e2=f*(2-f),ep2=e2/(1-e2),lon0=((zone-1)*6-180+3)*Math.PI/180;
  const φ=lat*Math.PI/180,λ=lon*Math.PI/180,N=a/Math.sqrt(1-e2*Math.sin(φ)**2),T=Math.tan(φ)**2,C=ep2*Math.cos(φ)**2,A=Math.cos(φ)*(λ-lon0);
  const M=a*((1-e2/4-3*e2*e2/64-5*e2**3/256)*φ-(3*e2/8+3*e2*e2/32+45*e2**3/1024)*Math.sin(2*φ)+(15*e2*e2/256+45*e2**3/1024)*Math.sin(4*φ)-(35*e2**3/3072)*Math.sin(6*φ));
  const x=k0*N*(A+(1-T+C)*A**3/6+(5-18*T+T*T+72*C-58*ep2)*A**5/120)+500000;
  let y=k0*(M+N*Math.tan(φ)*(A*A/2+(5-T+9*C+4*C*C)*A**4/24+(61-58*T+T*T+600*C-330*ep2)*A**6/720)); if(lat<0) y+=1e7; return {x,y}; }
function gxPickTxt_(a, re){ if(!a) return ""; const ks=Object.keys(a).filter(k=>typeof a[k]==="string"&&a[k].trim()&&!/^(shape|globalid|objectid|fid)/i.test(k));
  const res=Array.isArray(re)?re:[re]; let k=null; for(const r of res){ k=ks.find(x=>r.test(x)); if(k) break; } k=k||ks[0]; return k?String(a[k]).trim():""; }

/* ---------- what the apps call ---------- */
const clone=o=>JSON.parse(JSON.stringify(o));
const cosOf=polys=>{ let t=0,n=0; polys.forEach(pg=>pg[0].forEach(q=>{ t+=q[0]; n++; })); return Math.cos(t/n*Math.PI/180); };
/* a wrong nesting would otherwise read as "no lidar here" */
function need(polys){ if(!(Array.isArray(polys)&&polys.length&&polys.every(pg=>Array.isArray(pg)&&pg.length&&pg.every(r=>Array.isArray(r)&&r.length>2&&r.every(q=>Array.isArray(q)&&isFinite(q[0])&&isFinite(q[1])&&Math.abs(q[0])<=90))))) throw new Error("areas are [[outer ring, hole, ...], ...] of [lat, lon]: use polysFrom(geojson)"); return polys; }
const rest=()=>new Promise(z=>setTimeout(z,0));
const jobOf=o=>(o&&o.job)||{};
const gone=j=>{ if(j.stop) throw new Error("closed"); };
/* GeoJSON Polygon or MultiPolygon -> [[outer, hole, ...], ...] of [lat, lon], the shape every area tool takes */
function polysFrom(g){ if(g&&g.type==="Feature") g=g.geometry; const P=g&&g.type==="Polygon"?[g.coordinates]:g&&g.type==="MultiPolygon"?g.coordinates:null; if(!P||!P.length) throw new Error("not a polygon");
  return P.map(pg=>pg.map(r=>{ const o=r.map(q=>[q[1],q[0]]), a=o[0], b=o[o.length-1]; if(o.length>1&&a[0]===b[0]&&a[1]===b[1]) o.pop(); return o; })); }
function haOf(polys){ const c=cosOf(polys); let A=0; lidPolyXY_(polys).forEach(pg=>pg.forEach((r,k)=>{ A+=(k?-1:1)*Math.abs(caArea_(r)); })); return A*c*c/1e4; }
function boxOf(polys,px){ let a=1/0,b=1/0,x=-1/0,y=-1/0; lidPolyXY_(polys).forEach(pg=>pg[0].forEach(p=>{ a=Math.min(a,p[0]); b=Math.min(b,p[1]); x=Math.max(x,p[0]); y=Math.max(y,p[1]); })); return [a-px,b-px,x+px,y+px]; }

/* ----- map layers ----- */
const layerOf=k=>{ const L_=LIO_LAYERS.find(x=>x.k===k); if(!L_) throw new Error("no layer called "+k); return L_; };
const GROUP={parcel:"Property",lots:"Base map",roads:"Base map",water:"Base map",waterbody:"Base map",wetland:"Base map",contour:"Base map",building:"Base map",woodland:"Base map"};
const SEC={fw:"Forest and wildlife",wa:"Water and drainage",la:"Land and access",ge:"Geology"};
const WARN={ca:CA_GUIDE_,pf:PBL_GUIDE_,ge:"From regional mapping, so edges are approximate. A blank karst map does not mean there are no caves or sinkholes."};
const layers={
  list(){ return LIO_LAYERS.map(L_=>({key:L_.k,label:L_.label,group:geIs_(L_.k)?"Geology":L_.src==="ca"?"Conservation authority":GROUP[L_.k]||SEC[L_.sec]||(/^(ansi|nhs|orm|greenbelt|nep|ppark|cres|ca)$/.test(L_.k)?"Natural heritage and planning":"Land, soils and ecology"),
    source:geIs_(L_.k)?"Ontario Geological Survey":L_.src==="ca"?"conservation authorities":L_.src==="pf"?"municipalities":"Ontario GeoHub (LIO)", nonCommercialOnly:geIs_(L_.k), note:geIs_(L_.k)?WARN.ge:WARN[L_.src]||"", manyAtOnePlace:!!L_.many})); },
  /* one layer for [west, south, east, north] in degrees -> GeoJSON FeatureCollection. cut: true = there was more than could be read. cov = whose map covers the box (conservation and property layers) */
  async fetch(k,bbox){ return lioFetchLayer_(layerOf(k),bbox.map(v=>+(+v).toFixed(6))); },
  /* every deer wintering area in Ontario (about 6,250, a few MB): keep it for a month rather than asking again */
  deerAll(){ return dwFetch_().then(r=>({type:"FeatureCollection",features:r.fs})); },
  /* [[label, text], ...] in plain words for a tap */
  describe(k,props){ return lioPlainRows_(k,props||{}); },
  describeMany(k,features){ return pvMany_(k,features); },
  style(k,f){ const s=Object.assign({},LIO_STYLE[k]), p=(f&&f.properties)||{}; if(k==="deer"&&f) return Object.assign(s,dwStyle_(f)); if(k==="stream") s.color=pvStream_(p)[0]; if(k==="surf"||k==="karst"){ s.fillColor=geCol_(k,p)[0]; if(k==="karst") s.color=s.fillColor; } if(k==="water"&&/intermit/i.test(String(p.PERMANENCY||""))) s.dashArray="6 6"; return s; },
  legend(k){ return k==="surf"?GE_SURF_.map(x=>[x[0],x[1]]):k==="karst"?GE_KARST_.map(x=>[x[0],x[1]]):k==="stream"?PV_TEMP_.map(x=>x.slice()):k==="deer"?[[DW_STY_.yard.color,"Deer yard (Stratum 1), core winter shelter"],[DW_STY_.area.color,"Deer wintering area (Stratum 2), wider range"]]:[]; },
  /* say this under the layer: it tells "nothing here" from "no map here" */
  coverText(k,fc){ const L_=layerOf(k); return !fc||!fc.cov?"":L_.src==="pf"?pblCovTxt_(fc.cov):L_.src==="ca"?caCovTxt_(L_,fc.cov):""; },
  /* the credit lines that must be shown while the layer is on */
  credits(k,fc){ const L_=layerOf(k), ok=(fc&&fc.cov&&fc.cov.ok)||[]; return geIs_(k)?[GE_CREDIT_]:L_.src==="ca"?ok.map(w=>CA_WHO_[w].credit):L_.src==="pf"?ok.map(w=>PBL_WHO_[w].credit):[LIO_ATTRIB]; },
  /* conservation layers: the outer edges only, without the cuts at the box -> [[[lat, lon], ...], ...] */
  edges(fc){ return caEdges_(fc.features); },
  /* Oshawa and London only give a picture of their lines: {name, url(x, y, z), bounds} for those in fc.cov */
  linePictures(fc){ const c=LIO_STYLE.parcel.color, rgb=[1,3,5].map(i=>parseInt(c.substr(i,2),16)).concat(255); return ((fc&&fc.cov&&fc.cov.ok)||[]).filter(w=>(PBL_WHO_[w]||{}).pic).map(w=>{ const W=PBL_WHO_[w], dyn=JSON.stringify([{id:W.lyr,source:{type:"mapLayer",mapLayerId:W.lyr},drawingInfo:{renderer:{type:"simple",symbol:{type:"esriSFS",style:"esriSFSNull",outline:{type:"esriSLS",style:"esriSLSSolid",color:rgb,width:1.1}}}}}]);
    return {name:W.name,bounds:[[W.box[1],W.box[0]],[W.box[3],W.box[2]]],url:(x,y,z)=>W.pic+"?"+["bbox="+imgBBox3857_(x,y,z),"bboxSR=3857","imageSR=3857","size=512,512","dpi=192","format=png32","transparent=true","f=image","dynamicLayers="+encodeURIComponent(dyn)].join("&")}; }); },
  municipalitySources(){ return Object.keys(PBL_WHO_).map(w=>({key:w,name:PBL_WHO_[w].name,credit:PBL_WHO_[w].credit,terms:PBL_WHO_[w].terms,addresses:!!(PBL_WHO_[w].addr||PBL_WHO_[w].pts),pictureOnly:!!PBL_WHO_[w].pic})); },
  authoritySources(){ return Object.keys(CA_WHO_).map(w=>({key:w,name:CA_WHO_[w].name,credit:CA_WHO_[w].credit,terms:CA_WHO_[w].terms})); }
};

/* ----- lidar readings (for checking, never written over measured data) ----- */
const lidar={
  credit:LIO_ATTRIB,
  year(lat,lon,ground){ return lidYear_(lat,lon,{},!!ground); },
  /* trees round a spot: {here, onBuilding, main, top (m), cov (share 5 m and taller), low (share 1 to 5 m), roof (share building or wire), year} or null without lidar */
  async point(lat,lon,o){ const job=jobOf(o), r=(o&&o.radius)||LID_R, cos=Math.cos(lat*Math.PI/180), c=lidXY_(lat,lon), R=(r+ROOF_EDGE)/cos, yr=lidYear_(lat,lon,job), G=await lidGrid_(c[0]-R,c[1]-R,c[0]+R,c[1]+R,job); gone(job);
    const here=lidRound_(G,lat,lon,1); await lidClean_(G,cos); gone(job); const v=lidRound_(G,lat,lon,r), s=lidStats_(v); if(!here.length||!s) return null; return Object.assign({here:Math.max(...here),onBuilding:lidRoofAt_(G,lat,lon,1,1)>.5,main:s.main,top:s.top,roof:lidRoofAt_(G,lat,lon,r),radius:r,year:await yr},lidCov_(v)); },
  /* ground at a spot: {elev (m above sea level), slope (per cent over 10 m), year} or null */
  async groundPoint(lat,lon,o){ const job=jobOf(o), cos=Math.cos(lat*Math.PI/180), c=lidXY_(lat,lon), R=(LID_R+2)/cos, yr=lidYear_(lat,lon,job,true), G=await lidGrid_(c[0]-R,c[1]-R,c[0]+R,c[1]+R,job,null,LID_PX); gone(job); const v=lidRound_(G,lat,lon,1); if(!v.length) return null;
    const g=lidSlope_(G,Math.floor((c[0]-G.x0)/G.px),Math.floor((G.y0-c[1])/G.px),cos); return {elev:v.reduce((a,b)=>a+b,0)/v.length,slope:g===g?g:null,year:await yr}; },
  plan(polys){ return lidPlan_(polys); },
  /* tree cover and heights in an area: {how, ha, cov, low, roof, main, top, year, se (squares only), openings, treetopsPerHa}. Small areas cell by cell; over about 156 ha (by the box round it) from squares */
  async area(polys,o){ need(polys); const job=jobOf(o), say=o&&o.say, cos=cosOf(polys), P=lidPlan_(polys), yr=lidYears_(lidSpots_(polys),job), ha=haOf(polys); if(P.how==="big") throw new Error("big");
    if(P.how==="squares"){ const R=await lidSquares_(polys,job,say), s=lidLineStats_(R); return {how:"squares",squares:R.sq,whole:R.all,ha,cov:R.cov,low:R.low,roof:R.roof,main:s.main,top:s.top,se:R.se,got:R.got,year:await yr}; }
    const b=boxOf(polys,(LID_R+1)/cos), G=await lidTrees_(b[0],b[1],b[2],b[3],cos,job,say); gone(job); const v=lidInside_(G,polys), s=lidStats_(v); if(!s) throw new Error("none"); const t=lidTops_(G,cos,add=>lidInside_(G,polys,(x,y)=>add(x,y))), g=lidGaps_(G,polys,cos);
    return Object.assign({how:"grid",ha,main:s.main,top:s.top,roof:g.roof,se:0,got:Math.min(1,v.length*Math.pow(G.px*cos,2)/1e4/ha),openings:g.gaps,openingsHa:g.ha,treetopsPerHa:t.tops/(t.n*Math.pow(G.px*cos,2)/1e4),year:await yr},lidCov_(v)); },
  /* whole per cents that add up: [5 m and taller, 1 to 5 m, together] */
  percents(r){ return lidCov3_(r); },
  async groundArea(polys,o){ need(polys); const job=jobOf(o), cos=cosOf(polys), b=boxOf(polys,(LID_R+1)/cos), P=lidPlan_(polys,true); if(P.how==="big") throw new Error("big"); const yr=lidYears_(lidSpots_(polys),job,true), G=await lidGrid_(b[0],b[1],b[2],b[3],job,o&&o.say,lidGpx_(b[2]-b[0],b[3]-b[1])); gone(job); const s=lidLand_(G,polys,cos); if(!s) throw new Error("none"); s.year=await yr; return s; },
  /* map pictures: a tile address, and two functions that draw a tile into a canvas. sig = {} ; set sig.gone = true when the tile leaves the screen */
  hillshadeUrl:terTileUrl_, heightTile:thtTile_, contourTile:tconTile_, tryTile:terTry_, dropTiles:terNext_, heightBands:THT_BANDS.map(b=>({from:b[0],colour:b[1],label:b[2]})),
  setContourInterval(m){ const n=tconRead_(m); if(!n) throw new Error("0.25 to 100 m"); TERR.conInt=n; return n; }, redrawContours(cv){ if(cv&&cv._con) tconDraw_(cv,cv._con); },
  /* the heights behind one tile of the colours, for an app that draws them itself: {H, n, m (margin), w} */
  heights:thtRead_
};

/* ----- water flow downhill ----- */
async function flow(lat,lon,o){ const job=jobOf(o), far=Math.min(FLOW_MAX,(o&&o.far)||250), cos=Math.cos(lat*Math.PI/180), c=lidXY_(lat,lon), S=FLOW_N*FLOW_PX, yr=lidYear_(lat,lon,job,true); const G=(o&&o.ground)||flowGround_((a,b)=>lidGround_(a*S,(b+1)*S,FLOW_N,FLOW_N,job,FLOW_PX)), cell=FLOW_PX*cos;
  const s=await flowTrace_(G,Math.floor(c[0]/FLOW_PX),Math.floor(c[1]/FLOW_PX),far,cell,(o&&o.over)||0,()=>!job.stop); if(s.end==="none") return null; const P=s.path, L=(i,j)=>lidLL_({x0:0,y0:0,px:FLOW_PX},i+.5,-(j+.5));
  const pool=p=>({depth:p.depth,m2:p.cells.length*cell*cell,canPass:!!p.out,cells:p.cells.map(q=>L(q.i,q.j))});
  return {line:P.map((p,k)=>{ const q=k&&k<P.length-1&&!P[k][3]&&!P[k+1][3]?[(P[k-1][0]+2*p[0]+P[k+1][0])/4,(P[k-1][1]+2*p[1]+P[k+1][1])/4]:p; return {at:L(q[0],q[1]),elev:p[2],kind:["ground","bank","hollow"][p[3]],metres:p[4]}; }),
    metres:s.len,drop:P[0][2]-P[P.length-1][2],end:s.end,pool:s.pool?pool(s.pool):null,passed:s.pools.map(pool),banks:s.pipes.map(p=>({width:p.w,height:p.h})),year:await yr,ground:G}; }

/* ----- a point for each tree ----- */
const trees={
  plan(polys){ const P=tptPlan_(polys); return {tooLarge:P.how==="big",mb:P.mb}; },
  /* -> a set {name, made, year, ha, T: [{n, la, lo, h, w, k, a, f, d}], adr}. k: 0 stands apart, 1 crown touches others, 2 may not be a tree, 3 added by hand */
  async find(polys,o){ need(polys); const job=jobOf(o), sig={get gone(){ return !!job.stop; }}, say=(o&&o.say)||(()=>{}), P=tptPlan_(polys); if(P.how==="big") throw new Error("big"); const yr=lidYears_(lidSpots_(polys),job), lots=o&&o.addresses===false?Promise.resolve({L:[],note:""}):tptLots_(polys), G=await tptGrid_(P,sig,(d,a)=>say("Reading the heights",d,a)); gone(job); say("Finding the trees"); await rest();
    const k=1/Math.cosh((P.y1-P.h*TPT.px/2)/LID_KM); let n=0,no=0; lidInside_(Object.assign({},G,{H:G.H.map(z=>z===z?1:2)}),polys,(x,y,z)=>{ n++; if(z===2) no++; }); if(!n||no===n) throw new Error("none");
    lidRoof_(G,k); await rest(); await lidWires_(G,k); await rest(); thtEdge_(G,k); await rest(); gone(job); const F=await tptFind_(G,k,rest), T=[]; gone(job);
    F.forEach(t=>{ const [la,lo]=lidLL_(G,t.x+.5,t.y+.5); if(!tptIn_(polys,la,lo)) return; T.push({la:+la.toFixed(7),lo:+lo.toFixed(7),h:Math.round(t.h*10)/10,w:Math.round(t.w*10)/10,k:t.h<3.5||t.w<2.4||(t.roof>.25&&t.w<5)?2:t.touch>.25?1:0}); });
    const A=await lots; T.forEach(t=>tptAddr_(t,A)); tptOrder_(T); return {name:tptName_(T),made:nowStr().slice(0,10),year:await yr,ha:haOf(polys),polys,got:1-no/n,adr:A.note,T,next:T.length+1,skip:false,credits:[LIO_ATTRIB].concat(A.credit||[])}; },
  /* [estimate, low, high] in cm. An ESTIMATE: never put it in a measured DBH field */
  diameter(h,w){ return tptEst_({h,w}); },
  kinds:TPT_K.map(k=>({label:k[0],colour:k[1],means:k[2]})), fields:clone(TPT_F), smallTreeNote:TPT_SMALL, diameterNote:TPT_DIA,
  rows(set){ return tptRows_(set).map(r=>{ const o={}; TPT_F.forEach((f,i)=>{ o[f[0]]=r.v[i]; }); o.LAT=r.t.la; o.LON=r.t.lo; return o; }); },
  geojson(set){ return {type:"FeatureCollection",features:trees.rows(set).map(p=>({type:"Feature",geometry:{type:"Point",coordinates:[p.LON,p.LAT]},properties:p}))}; },
  /* zip files as Blobs */
  shapefile(set){ return new Blob([zipStore_(tptShpFiles_(set))],{type:"application/zip"}); },
  async geodatabase(set){ const R=tptRows_(set), dir=tptFile_(set).replace(/[^\w-]+/g,"_")+".gdb/", F=await tptGdb_(R.map(r=>r.v),R.map(r=>[r.t.lo,r.t.la])); return new Blob([zipStore_(F.map(f=>({name:dir+f.name,data:f.data})).concat([tptReadme_(set)]))],{type:"application/zip"}); }
};

/* ----- canopy and land cover of an area or a whole municipality ----- */
const KEYS=["","tall","low","building","hard","soft","water","noLidar"];
function shares(n){ const t=n.reduce((a,b)=>a+b,0), T=t-n[7], o={}; for(let k=1;k<7;k++) o[KEYS[k]]=T?n[k]/T:0; o.canopy=o.tall+o.low; o.noLidar=t?n[7]/t:0; return o; }
async function each(L,job,one,say){ const todo=L.map(v=>[v,0]); let done=0,bad=0,err=null; const go=async()=>{ while(todo.length&&!err){ gone(job); const a=todo.shift(); try{ await one(a[0]); bad=0; done++; if(say) say(done,L.length); }catch(e){ if(job.stop) throw new Error("closed"); if(/nosat|store/.test(String(e&&e.message))||++bad>=8||++a[1]>=4) err=e; else{ todo.push(a); await new Promise(z=>setTimeout(z,1500*bad)); } } } }; await Promise.all([go(),go(),go()]); if(err) throw err; }
const canopy={
  classes:MU_C.map((c,i)=>({code:i,key:KEYS[i],label:c[0],rgb:c[2]})), version:MU_VER,
  /* [{id, name, full, up}] for every municipality in Ontario */
  municipalities:()=>muNames_().then(clone),
  async municipality(id){ const L=await muNames_(), q=L.find(x=>x.id===String(id)); if(!q) throw new Error("no such municipality"); const j=await muLio_("LIO_Open03",14,{where:"MUNID='"+q.id.replace(/\W/g,"")+"' AND MUNICIPAL_AREA_EXTENT_TYPE<>'Water'",outFields:"MUNID",geometryPrecision:1,maxAllowableOffset:2}), R=[].concat(...(j.features||[]).map(f=>(f.geometry&&f.geometry.rings)||[])); if(!R.length) throw new Error("none"); return muNew_("m"+id,q.full||q.name,q.up,R.map(r=>r.slice(0,-1))); },
  /* an area to read, from [[ring, hole...], ...] of [lat, lon]; rings are turned so that holes take away */
  area(polys,name){ need(polys); return muNew_("a"+Date.now(),name||"Drawn area","",[].concat(...lidPolyXY_(polys).map(pg=>pg.map((r,k)=>(caArea_(r)>0)===(k===0)?r:r.slice().reverse())))); },
  /* 400 squares of 72 m: {tall, low, building, hard, soft, water, canopy, noLidar: shares; margin: the same, plus or minus, 19 times in 20} */
  async quick(m,o){ const job=jobOf(o); if(m.lakes===undefined) await muWater_(m); const d=Math.max(MU_Q/2,Math.sqrt(m.ha*1e4/MU_N)/m.cos), R=muRings_(m.rings), P=[], S=[]; for(let y=m.box[3]-d*.37+50;y>m.box[1]-50;y-=d) for(let x=m.box[0]+d*.61-50-d;x<m.box[2]+50;x+=d) if(muMask_(new Uint8Array(625),R,x,y,25,8)) P.push([x,y]);
    await each(P,job,async p=>{ const r=await muOne_(m,p[0],p[1],MU_Q,job); if(r){ r.x=p[0]; r.y=p[1]; S.push(r); } },o&&o.say); const n=muSum_(S), T=n.reduce((a,b)=>a+b,0)-n[7], margin={}; if(!T) throw new Error("none");
    for(let k=1;k<7;k++) margin[KEYS[k]]=1.96*muSe_(S.map(b=>[b.x,b.y,b.n[k]-n[k]/T*(b.n.reduce((a,c)=>a+c,0)-b.n[7])]),d)*Math.sqrt(Math.max(0,1-1e4/d/d))/T; return Object.assign(shares(n),{margin,squares:S.length,ha:m.ha,streamsKm:m.streams?m.km:null}); },
  /* every block. o.keep(key, block) is called for each one as it comes (store it); o.have = Map of blocks kept earlier, to carry on. Ends with the shares and m.B, which classAt and picture read */
  async full(m,o){ const job=jobOf(o); if(m.lakes===undefined) await muWater_(m); if(!m.B) m.B=new Map((o&&o.have)||[]); await each(m.todo.filter(k=>!m.B.has(k)),job,async k=>{ const [i,j]=k.split(",").map(Number), r=await muOne_(m,m.box[0]+i*400,m.box[3]-j*400,MU_W,job)||{c:new Uint8Array(1e4),n:new Array(8).fill(0)}; if(o&&o.keep) await o.keep(k,r); m.B.set(k,r); },o&&o.say);
    m.done=m.B.size; return Object.assign(shares(muSum_([...m.B.values()])),{ha:m.ha,streamsKm:m.streams?m.km:null}); },
  /* the class code at a place, 0 outside or not read yet */
  classAt(m,lat,lon){ const c=lidXY_(lat,lon); return muAt_(m,c[0],c[1]); },
  classAtXY:muAt_,
  years(m){ const q=muLL_((m.box[0]+m.box[2])/2,(m.box[1]+m.box[3])/2), s=muPic_(q[0],q[1]); return lidYear_(q[0],q[1],{}).then(y=>({lidar:y,satellite:s?[...new Set(s.years)].sort():[]})); },
  credits(years){ return [LIO_ATTRIB,"Contains modified Copernicus Sentinel data"+(years&&years.length?" "+years.join(", "):"")+"."]; }
};

const photos=[{id:"ontario",name:"Province of Ontario",url:"https://ws.lioservices.lrc.gov.on.ca/arcgis2/rest/services/LIO_Imagery/Ontario_Imagery_Web_Map_Service/MapServer/tile/{z}/{y}/{x}",maxNativeZoom:19,bounds:[[41.67,-95.25],[56.95,-74.26]],credit:"Ontario Ministry of Natural Resources, © King's Printer for Ontario",note:"Zoom 19 is missing in parts of the north: show the zoom 18 tile there. Its terms contradict themselves, see README."}];

return {version:"1.0 (from plot card v686)", polysFrom, hectares:haOf, layers, lidar, flow, trees, canopy, photos};
});
