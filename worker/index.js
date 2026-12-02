const DAY = 86400000;
const LIMIT = 2 * 1024 * 1024;
const TOKEN = /^[a-f0-9-]{36}$/;
const channels = ['display','stream','instagram'];
const defaultConfig = {start:Date.parse('2026-12-02T00:00:00+09:00'),end:Date.parse('2026-12-26T00:00:00+09:00'),days:30};
const generalSpot = {name:'クリスマスコンサート'};
const headers = {
  'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
  'X-Robots-Tag':'noindex, nofollow','Permissions-Policy':'camera=(self), microphone=(), geolocation=()',
  'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'"
};
const reply = (body,status=200,extra={}) => new Response(body,{status,headers:{...headers,...extra}});
const json = (data,status=200,extra={}) => reply(JSON.stringify(data),status,{'Content-Type':'application/json; charset=utf-8',...extra});
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
async function bounded(request, max) {
  if (Number(request.headers.get('Content-Length')) > max) fail(413,'送信サイズが上限を超えています。');
  const reader = request.body?.getReader();
  if (!reader) fail(400,'送信内容がありません。');
  const chunks = [];
  let size=0;
  while (true) {
    const {value,done}=await reader.read();
    if (done) break;
    size+=value.length;
    if(size>max){await reader.cancel();fail(413,'送信サイズが上限を超えています。');}
    chunks.push(value);
  }
  const out=new Uint8Array(size);
  let offset=0;
  for(const chunk of chunks){out.set(chunk,offset); offset+=chunk.length;}
  return out;
}
async function payload(request,max=8192){
  const buffer=await bounded(request,max);
  try{return JSON.parse(new TextDecoder().decode(buffer));}catch{fail(400,'入力内容を確認してください。');}
}
async function getJSON(bucket,key,fallback=null) {
  const object=await bucket.get(key);
  return object ? object.json() : fallback;
}
const putJSON=(bucket,key,data)=>bucket.put(key,JSON.stringify(data));
const id=()=>crypto.randomUUID();
const isOpen=(cfg,now=Date.now())=>Boolean(cfg.start && cfg.end && now>=cfg.start && now<cfg.end);
const validDate=value=>typeof value==='number' && Number.isFinite(value) && value>0;
const objectKey=uuid=>'photos/'+uuid;
const nowISO=()=>new Date().toISOString();

async function digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),n=>n.toString(16).padStart(2,'0')).join('');
}
async function rate(bucket,key,limit,windowMs){
  const now=Date.now();
  const until=(Math.floor(now/windowMs)+1)*windowMs;
  const name='rates/'+until+'/'+await digest(key);
  for(let i=0;i<6;i++){
    const object=await bucket.get(name);
    const count=object ? Number(await object.text()) : 0;
    if(count>=limit) fail(429,'少し時間をおいてから、もう一度お試しください。');
    const result=await bucket.put(name,String(count+1),{
      onlyIf:object ? {etagMatches:object.etag} : {etagDoesNotMatch:'*'}
    });
    if(result) return;
  }
  fail(429,'送信が混み合っています。少し時間をおいて再試行してください。');
}
function session(request) {
  return request.headers.get('Cookie')?.match(/(?:^|;\s*)pfy=([a-f0-9-]{36})(?:;|$)/)?.[1];
}
function normalizeJPEG(bytes) {
  if(bytes.length<100 || bytes[0]!==255 || bytes[1]!==216 || bytes.at(-2)!==255 || bytes.at(-1)!==217) return null;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const segments=[bytes.subarray(0,2)];
  let dimensions=false;
  for(let offset=2;offset+4<bytes.length;){
    const start=offset;
    if(bytes[offset++]!==255)return null;
    while(offset<bytes.length && bytes[offset]===255)offset++;
    if(offset+3>bytes.length)return null;
    const marker=bytes[offset++];
    const n=view.getUint16(offset);
    if(n<2 || offset+n>bytes.length)return null;
    if(marker===218){
      if(!dimensions || n<6)return null;
      segments.push(bytes.subarray(start));
      const output=new Uint8Array(segments.reduce((size,part)=>size+part.length,0));
      let position=0;
      for(const part of segments){output.set(part,position);position+=part.length;}
      return output;
    }
    if(marker===192 || marker===194){
      if(n<8)return null;
      const h=view.getUint16(offset+3),w=view.getUint16(offset+5);
      if(w<1 || h<1 || w>1800 || h>1800)return null;
      dimensions=true;
    }
    // Browsers can include EXIF, XMP and comments in canvas JPEG output.
    // Remove those segments while retaining ICC profiles and Adobe color data.
    const metadata=(marker>=225 && marker<=239 && marker!==226 && marker!==238) || marker===254;
    if(!metadata)segments.push(bytes.subarray(start,offset+n));
    offset+=n;
  }
  return null;
}
async function listing(bucket,prefix,cursor,limit=60){
  return bucket.list({prefix,cursor:cursor||undefined,limit,include:['customMetadata']});
}
function photoRecord(obj,now=Date.now()){
  const m=obj.customMetadata;
  if(!m || Number(m.expires)<=now) return null;
  return {id:obj.key.slice(7),spot:m.spot,at:m.at,received:m.received,expires:Number(m.expires),
    consent:Object.fromEntries(channels.map(k=>[k,m[k]==='1']))};
}
async function photoNumber(bucket,uuid){
  const key='photo-numbers/'+uuid;
  const previous=await getJSON(bucket,key);
  if(previous)return previous.number;
  for(let attempt=0;attempt<12;attempt++){
    const number='P-'+String(10000000+crypto.getRandomValues(new Uint32Array(1))[0]%90000000);
    const reserved=await bucket.put('photo-number-reservations/'+number,uuid,{onlyIf:{etagDoesNotMatch:'*'}});
    if(!reserved)continue;
    const assigned=await bucket.put(key,JSON.stringify({number}),{onlyIf:{etagDoesNotMatch:'*'}});
    if(assigned)return number;
    await bucket.delete('photo-number-reservations/'+number);
    const winner=await getJSON(bucket,key);
    if(winner)return winner.number;
  }
  fail(503,'写真番号の発行が混み合っています。もう一度お試しください。');
}
function xml(value){
  return String(value??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'')
    .replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]));
}
function zipFiles(files){
  const encoder=new TextEncoder(),parts=[],directory=[];
  let offset=0,centralSize=0;
  for(const [filename,text] of Object.entries(files)){
    const name=encoder.encode(filename),data=encoder.encode(text),crc=crc32(data);
    const local=zipRecord(30,[[0,0x04034b50,4],[4,20],[14,crc,4],[18,data.length,4],[22,data.length,4],[26,name.length]]);
    const central=zipRecord(46,[[0,0x02014b50,4],[4,20],[6,20],[16,crc,4],[20,data.length,4],[24,data.length,4],[28,name.length],[42,offset,4]]);
    parts.push(local,name,data);directory.push(central,name);
    offset+=local.length+name.length+data.length;
    centralSize+=central.length+name.length;
  }
  return new Blob([...parts,...directory,zipRecord(22,[[0,0x06054b50,4],[8,directory.length/2],[10,directory.length/2],[12,centralSize,4],[16,offset,4]])]);
}
async function consentWorkbook(bucket){
  const photos=[];
  let cursor;
  do{
    const page=await listing(bucket,'photos/',cursor,100);
    for(const object of page.objects){
      const photo=photoRecord(object);
      if(photo)photos.push({...photo,number:await photoNumber(bucket,photo.id)});
    }
    cursor=page.truncated?page.cursor:null;
  }while(cursor);
  photos.sort((a,b)=>a.at.localeCompare(b.at)||a.number.localeCompare(b.number));
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Tokyo',dateStyle:'short',timeStyle:'medium'});
  const rows=[['写真番号','写真ファイル名','撮影日時（日本時間）','送信日時（日本時間）','撮影場所','撮影対象者全員の同意','校内掲示','校内配信','Instagram掲載','保存期限（日本時間）'],
    ...photos.map(photo=>[photo.number,photo.number+'.jpg',date.format(new Date(photo.at)),date.format(new Date(photo.received||photo.at)),photo.spot,'同意あり',
      ...channels.map(channel=>photo.consent[channel]?'同意あり':'同意なし'),date.format(photo.expires)])];
  const sheetRows=rows.map((row,index)=>'<row r="'+(index+1)+'" ht="'+(index?24:30)+'" customHeight="1">'+row.map((value,column)=>
    '<c r="'+String.fromCharCode(65+column)+(index+1)+'" t="inlineStr" s="'+(index?1:2)+'"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>').join('')+'</row>').join('');
  const ns='http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const files={
    '[Content_Types].xml':'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':'<workbook xmlns="'+ns+'" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="写真の掲載同意一覧" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml':'<styleSheet xmlns="'+ns+'"><fonts count="2"><font><sz val="11"/><name val="Yu Gothic"/></font><font><b/><sz val="11"/><color rgb="FFFFFAF0"/><name val="Yu Gothic"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF143B30"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="center"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
    'xl/worksheets/sheet1.xml':'<worksheet xmlns="'+ns+'"><dimension ref="A1:J'+rows.length+'"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="2" width="21" customWidth="1"/><col min="3" max="4" width="25" customWidth="1"/><col min="5" max="6" width="27" customWidth="1"/><col min="7" max="9" width="18" customWidth="1"/><col min="10" max="10" width="25" customWidth="1"/></cols><sheetData>'+sheetRows+'</sheetData><autoFilter ref="A1:J'+rows.length+'"/></worksheet>'
  };
  return reply(zipFiles(files),200,{'Content-Type':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':'attachment; filename="present-for-you-consents.xlsx"'});
}

async function cleanup(bucket) {
  const now=Date.now();
  for(const prefix of ['photos/','rates/','admin-sessions/']){
    let cursor;
    do {
      const page=await listing(bucket,prefix,cursor,500);
      const expired=[];
      for(const object of page.objects){
        const expiredObject=prefix==='photos/' ? !photoRecord(object,now)
          : prefix==='admin-sessions/' ? (await getJSON(bucket,object.key))?.expires<=now
          : Number(object.key.split('/')[1])<=now;
        if(expiredObject)expired.push(object);
      }
      if(expired.length)await bucket.delete(expired.map(o=>o.key));
      cursor=page.truncated ? page.cursor : null;
    } while(cursor);
  }
}
async function cleanupWhenDue(bucket){
  const key='maintenance/last-run';
  const previous=await bucket.get(key);
  if(previous && Date.now()-Number(await previous.text())<DAY)return;
  const lock=await bucket.put(key,String(Date.now()),{onlyIf:previous?{etagMatches:previous.etag}:{etagDoesNotMatch:'*'}});
  if(!lock)return;
  try{await cleanup(bucket);}
  catch(error){await bucket.delete(key);throw error;}
}
async function readPhoto(bucket,uuid){
  const object=await bucket.get(objectKey(uuid));
  if(!object || !photoRecord(object)) fail(404,'写真が見つかりません。');
  return object;
}
function zipRecord(size,fields){
  const bytes=new Uint8Array(size);
  const view=new DataView(bytes.buffer);
  for(const [offset,value,width=2] of fields){
    if(width===4)view.setUint32(offset,value,true);
    else view.setUint16(offset,value,true);
  }
  return bytes;
}
const crcTable=Array.from({length:256},(_,value)=>{
  for(let i=0;i<8;i++)value=value&1 ? 0xedb88320^(value>>>1) : value>>>1;
  return value>>>0;
});
function crc32(bytes){
  let crc=0xffffffff;
  for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}
function matchesFilter(photo,filter){
  if(!photo)return false;
  if(filter==='all')return true;
  return photo.consent[filter];
}
async function* zipPhotos(bucket,filter) {
  const encoder=new TextEncoder();
  const directory=[];
  const archiveLimit=0xffffffff;
  let offset=0,cursor;
  do{
    const page=await listing(bucket,'photos/',cursor,100);
    for(const row of page.objects){
      if(!matchesFilter(photoRecord(row),filter))continue;
      const obj=await bucket.get(row.key);
      const photo=obj && photoRecord(obj);
      if(!matchesFilter(photo,filter))continue;
      const name=encoder.encode(await photoNumber(bucket,photo.id)+'.jpg');
      const content=new Uint8Array(await obj.arrayBuffer());
      const crc=crc32(content);
      const size=content.length;
      if(directory.length>=65534 || offset+size+7000000>=archiveLimit)throw new Error('ZIP size limit exceeded');
      const time=new Date(photo.at);
      const dosTime=time.getUTCHours()<<11 | time.getUTCMinutes()<<5 | time.getUTCSeconds()>>1;
      const dosDate=(time.getUTCFullYear()-1980)<<9 | (time.getUTCMonth()+1)<<5 | time.getUTCDate();
      const local=zipRecord(30,[[0,0x04034b50,4],[4,20],[10,dosTime],[12,dosDate],[14,crc,4],[18,size,4],[22,size,4],[26,name.length]]);
      const central=zipRecord(46,[[0,0x02014b50,4],[4,20],[6,20],[12,dosTime],[14,dosDate],[16,crc,4],[20,size,4],[24,size,4],[28,name.length],[42,offset,4]]);
      directory.push([central,name]);
      offset+=local.length+name.length+size;
      yield local;yield name;yield content;
    }
    cursor=page.truncated?page.cursor:null;
  }while(cursor);
  let length=0;
  for(const [central,name] of directory){length+=central.length+name.length;yield central;yield name;}
  yield zipRecord(22,[[0,0x06054b50,4],[8,directory.length],[10,directory.length],[12,length,4],[16,offset,4]]);
}
function zipResponse(bucket,filter){
  const iterator=zipPhotos(bucket,filter);
  const stream=new ReadableStream({
    async pull(controller){
      const {value,done}=await iterator.next();
      if(done)controller.close();
      else controller.enqueue(value);
    },
    async cancel(){await iterator.return();}
  });
  return reply(stream,200,{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="present-for-you-'+filter+'.zip"'});
}

async function api(request,env,ctx,url){
  const bucket=env.BUCKET;
  if(!bucket)fail(503,'写真の保存先に接続できません。');
  const path=url.pathname, method=request.method;
  if(method!=='GET' && request.headers.get('Origin')!==url.origin && path!=='/api/maintenance')fail(403,'このページを開き直してください。');
  const adminToken=request.headers.get('Cookie')?.match(/(?:^|;\s*)pfy_admin=([a-f0-9]{64})(?:;|$)/)?.[1];
  let codeAdmin=false;
  if(adminToken){
    const record=await getJSON(bucket,'admin-sessions/'+await digest(adminToken));
    codeAdmin=Boolean(record && record.expires>Date.now() && record.version===2 && record.codeHash===env.ADMIN_CODE_HASH);
  }
  const admin=codeAdmin;
  if(path==='/api/admin/login' && method==='POST'){
    const ip=request.headers.get('CF-Connecting-IP')||'shared';
    await rate(bucket,'admin-login:'+ip,8,15*60000);
    const data=await payload(request,1024);
    const candidate=typeof data.code==='string' ? data.code.trim() : '';
    if(!env.ADMIN_CODE_HASH || !candidate || await digest(candidate)!==env.ADMIN_CODE_HASH)fail(401,'パスワードを確認してください。');
    const token=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
    const expires=Date.now()+8*3600000;
    await putJSON(bucket,'admin-sessions/'+await digest(token),{expires,version:2,codeHash:env.ADMIN_CODE_HASH});
    return json({ok:true},200,{'Set-Cookie':'pfy_admin='+token+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800'});
  }
  if(path==='/api/admin/logout' && method==='POST'){
    if(adminToken)await bucket.delete('admin-sessions/'+await digest(adminToken));
    return json({ok:true},200,{'Set-Cookie':'pfy_admin=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});
  }
  if(path==='/api/maintenance' && method==='POST'){
    if(!env.CLEANUP_KEY || request.headers.get('Authorization')!=='Bearer '+env.CLEANUP_KEY)fail(403,'アクセスできません。');
    await cleanup(bucket);
    return json({ok:true});
  }
  if(path==='/api/status' && method==='GET'){
    ctx?.waitUntil(cleanupWhenDue(bucket).catch(error=>console.error('Cleanup failed',error.message)));
    const token=url.searchParams.get('spot')||'';
    const [cfg,spot]=await Promise.all([getJSON(bucket,'config',defaultConfig),token ? (TOKEN.test(token)?getJSON(bucket,'spots/'+token):null) : generalSpot]);
    const device=session(request)||id();
    return json({spot:spot?.name||null,open:Boolean(spot&&isOpen(cfg)),start:cfg.start,end:cfg.end,days:cfg.days},200,{'Set-Cookie':`pfy=${device}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400`});
  }
  if(path==='/api/upload' && method==='POST'){
    const device=session(request), token=request.headers.get('X-Spot')||'';
    if(!device || (token && !TOKEN.test(token)))fail(403,'ページを開き直してください。');
    const [cfg,spot]=await Promise.all([getJSON(bucket,'config',defaultConfig),token ? getJSON(bucket,'spots/'+token) : generalSpot]);
    if(!spot || !isOpen(cfg))fail(403,'現在は写真の受付時間外です。');
    if(request.headers.get('Content-Type')!=='image/jpeg' || request.headers.get('X-Group-Consent')!=='yes')fail(400,'写真に写る全員の同意を確認してください。');
    const permissions=request.headers.get('X-Consent')||'';
    if(!/^[01]{3}$/.test(permissions))fail(400,'掲載先ごとに同意を選択してください。');
    const captured=Number(request.headers.get('X-Captured'));
    const now=Date.now();
    if(!validDate(captured)||captured<now-2*3600000||captured>now+5*60000)fail(400,'撮影時刻を確認できません。端末の時計を確認して、撮り直してください。');
    const uploadId=request.headers.get('X-Upload')||'';
    if(!TOKEN.test(uploadId))fail(400,'写真を撮り直してください。');
    const key=objectKey(uploadId);
    const previous=await bucket.head(key);
    const owner=await digest(device);
    if(previous?.customMetadata?.owner===owner)return json({ok:true},201);
    const ip=request.headers.get('CF-Connecting-IP')||'shared';
    await rate(bucket,'ip:'+ip,360,60000);
    await rate(bucket,'device:'+device,8,60000);
    const bytes=await bounded(request,LIMIT);
    const photoBytes=normalizeJPEG(bytes);
    if(!photoBytes)fail(400,'写真を読み込めませんでした。カメラから撮り直してください。');
    const metadata={spot:spot.name,at:new Date(captured).toISOString(),received:nowISO(),
      expires:String(now+cfg.days*DAY),groupConsent:'1',owner};
    channels.forEach((channel,i)=>metadata[channel]=permissions[i]);
    const saved=await bucket.put(key,photoBytes,{customMetadata:metadata,httpMetadata:{contentType:'image/jpeg'},onlyIf:{etagDoesNotMatch:'*'}});
    if(!saved && (await bucket.head(key))?.customMetadata?.owner!==owner)fail(409,'写真を撮り直してください。');
    return json({ok:true},201);
  }
  if(!path.startsWith('/api/admin/'))fail(404,'ページが見つかりません。');
  if(!admin)fail(401,'管理者としてログインしてください。');
  if(path==='/api/admin/consents.xlsx' && method==='GET')return consentWorkbook(bucket);
  if(path==='/api/admin/export' && method==='GET'){
    const filter=url.searchParams.get('filter')||'all';
    if(!['all',...channels].includes(filter))fail(400,'抽出条件を確認してください。');
    return zipResponse(bucket,filter);
  }
  if(path==='/api/admin/config'){
    if(method==='GET')ctx?.waitUntil(cleanupWhenDue(bucket).catch(error=>console.error('Cleanup failed',error.message)));
    if(method==='GET')return json(await getJSON(bucket,'config',defaultConfig));
    if(method==='POST'){
      const {start,end,days}=await payload(request);
      const closed=start===null && end===null;
      if((!closed && (!validDate(start)||!validDate(end)||start>=end))||!Number.isInteger(days)||days<1||days>90)fail(400,'受付期間と保存日数を確認してください。');
      const config={start,end,days};
      await putJSON(bucket,'config',config);
      return json(config);
    }
  }
  if(path==='/api/admin/photos' && method==='GET'){
    const page=await listing(bucket,'photos/',url.searchParams.get('cursor'));
    const photos=[];
    for(const object of page.objects){
      const photo=photoRecord(object);
      if(photo)photos.push({...photo,number:await photoNumber(bucket,photo.id)});
    }
    return json({photos,cursor:page.truncated?page.cursor:null});
  }
  const photoMatch=path.match(/^\/api\/admin\/photos\/([a-f0-9-]{36})$/);
  if(photoMatch){
    const uuid=photoMatch[1];
    if(method==='DELETE'){await bucket.delete(objectKey(uuid));return json({ok:true});}
    if(method==='GET'){
      const obj=await readPhoto(bucket,uuid);
      return reply(obj.body,200,{'Content-Type':'image/jpeg','Content-Length':String(obj.size)});
    }

  }
  if(path==='/api/admin/cleanup'&&method==='POST'){await cleanup(bucket);return json({ok:true});}
  fail(404,'ページが見つかりません。');
}
const MIME={html:'text/html',css:'text/css',js:'text/javascript',txt:'text/plain'};
export default {
  async fetch(request,env,ctx){
    const url=new URL(request.url);
    try{
      if(url.pathname.startsWith('/api/'))return await api(request,env,ctx,url);
      if(request.method==='GET' && (url.pathname==='/admin' || url.pathname==='/admin.html')){
        const token=request.headers.get('Cookie')?.match(/(?:^|;\s*)pfy_admin=([a-f0-9]{64})(?:;|$)/)?.[1];
        if(token && env.BUCKET)await env.BUCKET.delete('admin-sessions/'+await digest(token));
        return reply(assets['/admin.html'],200,{'Content-Type':'text/html; charset=utf-8',
          'Set-Cookie':'pfy_admin=; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});
      }
      const path=url.pathname==='/'?'/index.html':url.pathname==='/admin'?'/admin.html':url.pathname;
      if(request.method==='GET' && Object.hasOwn(assets,path))return reply(assets[path],200,{'Content-Type':MIME[path.split('.').at(-1)]+'; charset=utf-8'});
      return reply('ページが見つかりません。',404);
    }catch(error){
      if(!error.status)console.error('Present for You request error',error.message);
      return json({error:error.status?error.message:'処理できませんでした。時間をおいてお試しください。'},error.status||500);
    }
  },
  scheduled(event,env,ctx){ctx.waitUntil(cleanup(env.BUCKET));}
};
