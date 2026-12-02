const $ = id => document.getElementById(id);
const channels = {display:'校内掲示',stream:'校内配信',instagram:'Instagram掲載'};
const photoDate = new Intl.DateTimeFormat('ja-JP',{dateStyle:'medium',timeStyle:'medium',timeZone:'Asia/Tokyo'});
const photoURL = id => '/api/admin/photos/'+id;
let photos=[], cursor;
function node(tag,text,cls) {
  const element=document.createElement(tag);
  if(text)element.textContent=text;
  if(cls)element.className=cls;
  return element;
}
function button(label,cls,fn){
  const el=node('button',label,cls);
  el.type='button';
  el.onclick=()=>run(async()=>{
    el.disabled=true;
    try{await fn();}finally{el.disabled=false;}
  });
  return el;
}
function announce(text,failed=false){
  $('notice').classList.toggle('error',failed);
  $('notice').textContent=text;
  if(failed)$('notice').scrollIntoView({block:'nearest'});
}
async function run(fn){try{await fn();}catch(e){announce(e.message||'処理に失敗しました。',true);}}
async function api(path,method='GET',data){
  const response=await fetch('/api/admin/'+path,{method,headers:data?{'Content-Type':'application/json'}:{},body:data?JSON.stringify(data):undefined});
  const obj=await response.json();
  if(!response.ok){
    if(response.status===401 && path!=='login'){
      $('dashboard').hidden=true;
      $('gate').hidden=false;
      $('room-login').hidden=false;
      $('gate-note').textContent='もう一度パスワードを入力してください。';
    }
    throw Object.assign(new Error(obj.error),{status:response.status});
  }
  return obj;
}
function toJST(value){return value ? new Date(value+9*3600000).toISOString().slice(0,16) : '';}
function configFields(cfg){$('start').value=toJST(cfg.start);$('end').value=toJST(cfg.end);$('days').value=cfg.days;}
$('settings').onsubmit=event=>{
  event.preventDefault();
  run(async()=>{
    const convert=key=>Date.parse($(key).value+'+09:00');
    await api('config','POST',{start:convert('start'),end:convert('end'),days:Number($('days').value)});
    announce('受付期間を保存しました。');
  });
};
$('shutdown').onclick=()=>run(async()=>{
  if(!confirm('写真の受付を今すぐ停止しますか？'))return;
  configFields(await api('config','POST',{start:null,end:null,days:Number($('days').value)}));
  announce('受付を停止しました。');
});
function matches(photo,filter){
  return filter==='all' || photo.consent[filter];
}
function confirmDelete(){
  const dialog=$('delete-dialog');
  dialog.returnValue='no';
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>resolve(dialog.returnValue==='yes'),{once:true});
    dialog.showModal();
  });
}
function renderPhotos(){
  const filter=$('photo-filter').value;
  $('bulk').href='/api/admin/export?filter='+filter;
  const visible=photos.filter(photo=>matches(photo,filter)).sort((a,b)=>b.at.localeCompare(a.at));
  $('photos').replaceChildren();
  $('photo-count').textContent=visible.length ? `表示中の写真 ${visible.length}件` : '表示する写真はありません。';
  $('more').classList.toggle('hidden',!cursor);
  for(const photo of visible){
    const card=node('article',null,'photo');
    const image=node('img');image.src=photoURL(photo.id);image.alt=photo.spot+'で撮影した写真';image.loading='lazy';
    const info=node('div',null,'photo-info');
    info.append(node('strong',photo.number,'photo-number'),node('p',photo.spot),node('time',photoDate.format(new Date(photo.at))));
    info.append(node('p','写っている全員の同意を確認済み','hint'));
    for(const [key,label] of Object.entries(channels))info.append(node('p',label+'　'+(photo.consent[key]?'同意あり':'同意なし'),'hint'));
    info.append(node('p','保存期限 '+photoDate.format(photo.expires),'hint'));
    const tools=node('div',null,'tools');
    tools.append(button('削除','danger',async()=>{
      if(!await confirmDelete())return;
      await api('photos/'+photo.id,'DELETE');
      photos=photos.filter(p=>p.id!==photo.id);
      renderPhotos();
      announce('写真を削除しました。');
    }));
    info.append(tools);card.append(image,info);$('photos').append(card);
  }
}
async function loadPhotos(reset=false){
  const next=await api('photos'+(!reset&&cursor?'?cursor='+encodeURIComponent(cursor):''));
  const known=new Map((reset?[]:photos).map(p=>[p.id,p]));
  next.photos.forEach(p=>known.set(p.id,p));
  photos=Array.from(known.values());cursor=next.cursor;
  renderPhotos();
}
$('photo-filter').onchange=renderPhotos;
$('refresh').onclick=()=>run(async()=>{await loadPhotos(true);});
$('more').onclick=()=>run(()=>loadPhotos());
$('purge').onclick=()=>run(async()=>{await api('cleanup','POST');await loadPhotos(true);announce('保存期限を過ぎた写真を削除しました。');});
async function start(){
  try{
    configFields(await api('config'));
    $('gate').hidden=true;$('dashboard').hidden=false;
    
    await loadPhotos(true);
  }catch(e){
    $('gate-note').textContent=e.status===401?'運営用パスワードを入力してください。':e.message;
    $('room-login').hidden=e.status!==401;

  }
}
$('room-login').onsubmit=async event=>{
  event.preventDefault();
  const submit=event.currentTarget.querySelector('button');
  submit.disabled=true;
  try{
    await api('login','POST',{code:$('room-code').value});
    $('room-code').value='';
    await start();
  }catch(error){$('gate-note').textContent=error.message;}
  finally{submit.disabled=false;}
};
$('room-logout').onclick=()=>run(async()=>{await api('logout','POST');location.reload();});
start();

// Hide private content before a page is cached or revisited with Back.
window.addEventListener('pagehide',()=>{
  $('dashboard').hidden=true;
  $('photos').replaceChildren();
});
window.addEventListener('pageshow',event=>{
  if(event.persisted)location.reload();
});
