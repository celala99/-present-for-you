const byId = id => document.getElementById(id);
const spotKey = new URL(location.href).searchParams.get('s') || '';
const screens = ['entry','camera','review','success'];
const video = byId('video');
let stream, lens='environment', image, previewUrl, captured, uploadId, timerHandle, attempt=0, busy=false, setting;
const labels = ['校内掲示', '校内配信', 'Instagram掲載'];
const uses = [
  '校内の掲示物などで、クリスマスコンサートの思い出を紹介します。',
  'コンサートやその振り返りを、校内向けのスライド・動画などで紹介する際に使用します。',
  'Instagramで、コンサートの様子や思い出を紹介します。校外の人も見ることができます。'
];
let sparks;
function setSettings(open){
  byId('camera-settings').hidden=!open;
  byId('toggle-settings').setAttribute('aria-expanded',String(open));
}
byId('toggle-settings').onclick=()=>setSettings(byId('camera-settings').hidden);
for(const [index,label] of labels.entries()){
  const field=document.createElement('fieldset');
  field.className='choice';
  field.setAttribute('aria-describedby','use-'+index);
  field.innerHTML=`<legend>${label}</legend><p id="use-${index}" class="consent-use">${uses[index]}</p><label><input type="radio" name="channel${index}" value="1" required> 同意する</label><label><input type="radio" name="channel${index}" value="0" required> 同意しない</label>`;
  byId('choices').append(field);
}
function error(message){
  byId('error').textContent=message;
  byId('error').classList.toggle('hidden',!message);
}
function screen(name){
  if(name==='camera')setSettings(false);
  document.body.classList.toggle('camera-active',name==='camera');
  screens.forEach(key=>byId(key).classList.toggle('hidden',name!==key));
  if(name==='success')byId(name).focus();
  else if(name!=='entry')byId(name).scrollIntoView({block:'nearest'});
}
function stop(){
  attempt++;
  clearInterval(timerHandle);
  byId('count').textContent='';
  stream?.getTracks().forEach(track=>track.stop());
  stream=null;
  video.srcObject=null;
  byId('shot').disabled=true;
}
function discard(){
  if(previewUrl)URL.revokeObjectURL(previewUrl);
  previewUrl=null;
  image=null;
  byId('preview').removeAttribute('src');
  byId('consent').reset();
}
async function status(){
  const message=byId('status');
  byId('launch').disabled=true;
  try{
    const res=await fetch('/api/status?spot='+encodeURIComponent(spotKey));
    setting=await res.json();
    if(!res.ok)throw new Error(setting.error);
    if(setting.spot)byId('spot').textContent=setting.spot;
    if(!setting.spot)message.textContent='このQRコードは現在利用できません。運営に確認してください。';
    else if(setting.open){
      message.textContent='スマートフォンのカメラで撮影して、運営へ写真を送れます。';
      byId('launch').disabled=false;
    }else if(setting.start>Date.now()){
      const date=new Intl.DateTimeFormat('ja',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Tokyo'}).format(setting.start);
      message.textContent=`${date}から受付を開始します。`;
    }else message.textContent='現在、写真の受付は行っていません。';
  }catch(e){ message.textContent=e.message || '受付状況を確認できません。ページを開き直してください。'; }
}
async function openCamera(fallbackLens){
  byId('switch').textContent='カメラ切替';
  error('');
  stop();
  const current=attempt;
  screen('camera');
  byId('switch').disabled=true;
  try{
    if(!navigator.mediaDevices?.getUserMedia)throw new Error('SafariまたはChromeで、このページを直接開いてください。');
    const constraints={width:{ideal:1920},height:{ideal:1920},aspectRatio:{ideal:video.parentElement.clientWidth/video.parentElement.clientHeight}};
    async function get(facingMode){return navigator.mediaDevices.getUserMedia({audio:false,video:{...constraints,facingMode}});}
    let next;
    try{next=await get({exact:lens});}
    catch(e){
      if(e.name!=='OverconstrainedError' && e.name!=='NotFoundError')throw e;
      if(fallbackLens)lens=fallbackLens;
      next=await get({ideal:lens});
      if(fallbackLens && current===attempt)error('切り替え先のカメラを利用できませんでした。');
    }
    if(current!==attempt){next.getTracks().forEach(track=>track.stop());return;}
    stream=next;
    const actual=stream.getVideoTracks()[0].getSettings().facingMode;
    if(actual)lens=actual;
    video.classList.toggle('mirrored',lens==='user');
    video.srcObject=stream;
    await video.play();
    if(current===attempt)byId('shot').disabled=false;
  }catch(e){
    if(current!==attempt)return;
    stop();
    screen('entry');
    error(e.name==='NotAllowedError'?'ブラウザの設定でカメラを許可して、もう一度お試しください。':e.message||'カメラを起動できませんでした。');
  }finally{if(current===attempt)byId('switch').disabled=false;}
}
function jpeg(canvas,quality){return new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));}
async function protectedPreview(source){
  const canvas=document.createElement('canvas');
  canvas.width=source.width;
  canvas.height=source.height;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(source,0,0);
  const scale=canvas.width/480;
  ctx.scale(scale,scale);
  ctx.translate(240,canvas.height/scale/2);
  ctx.rotate(-Math.PI*25/180);
  const reach=Math.ceil(Math.hypot(480,canvas.height/scale));
  ctx.globalAlpha=.75;
  for(let y=-reach;y<reach;y+=110){
    for(let x=-reach;x<reach;x+=210){
      ctx.fillStyle='#fff8e6';
      ctx.fillRect(x,y,210,4);
      ctx.fillStyle='#a73340';
      ctx.fillRect(x,y+7,210,2);
      ctx.font='italic bold 22px Georgia, serif';
      ctx.lineWidth=1;
      ctx.strokeStyle='#143b30';
      ctx.strokeText('Present for You',x+10,y+48);
      ctx.fillStyle='#fff8e6';
      ctx.fillText('Present for You',x+10,y+48);
      ctx.fillStyle='#efce88';
      ctx.font='28px serif';
      ctx.fillText('❄',x+177,y+49);
      ctx.font='20px serif';
      ctx.fillText('🎁',x+17,y+90);
      ctx.fillStyle='#fff8e6';
      ctx.font='12px sans-serif';
      ctx.fillText('CHRISTMAS CONCERT',x+54,y+90);
    }
  }
  const blob=await jpeg(canvas,.86);
  if(!blob)throw new Error('確認用の写真を処理できませんでした。撮り直してください。');
  return blob;
}
async function photo(){
  if(!stream || !video.videoWidth)return;
  byId('shot').disabled=true;
  byId('switch').disabled=true;
  const current=attempt;
  try{
    const display=video.parentElement;
    const ratio=display.clientWidth/display.clientHeight || 4/3;
    const vw=video.videoWidth,vh=video.videoHeight;
    const width=Math.min(vw,vh*ratio),height=width/ratio;
    const scale=Math.min(1,1800/Math.max(width,height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    const ctx=canvas.getContext('2d');
    ctx.save();
    if(lens==='user'){ctx.translate(canvas.width,0);ctx.scale(-1,1);}
    ctx.drawImage(video,(vw-width)/2,(vh-height)/2,width,height,0,0,canvas.width,canvas.height);
    ctx.restore();
    const taken=Date.now();
    let blob;
    for(const quality of [.92,.82,.7]){
      blob=await jpeg(canvas,quality);
      if(blob && blob.size<=2*1024*1024)break;
    }
    if(current!==attempt)return;
    if(!blob || blob.size>2*1024*1024)throw new Error('写真を処理できませんでした。撮り直してください。');
    const previewBlob=await protectedPreview(canvas);
    if(current!==attempt)return;
    discard();
    captured=taken; uploadId=crypto.randomUUID(); image=blob;
    previewUrl=URL.createObjectURL(previewBlob); byId('preview').src=previewUrl;
    byId('retention').textContent=`写真は運営担当者だけが確認できる場所で、投稿から${setting.days}日間保管します。`;
    stop();screen('review');
  }catch(e){
    if(current!==attempt)return;
    error(e.message); byId('shot').disabled=false; byId('switch').disabled=false;
  }
}
byId('launch').onclick=()=>openCamera();
byId('close-camera').onclick=()=>{stop();error('');screen('entry');};
byId('switch').onclick=()=>{const old=lens;lens=lens==='user'?'environment':'user';openCamera(old);};
byId('retake').onclick=()=>{if(!busy){discard();openCamera();}};
byId('again').onclick=async()=>{screen('entry');await status();if(setting?.open)openCamera();};
byId('shot').onclick=()=>{
  const seconds=Number(byId('timer').value);
  if(!seconds){photo();return;}
  byId('shot').disabled=true; byId('switch').disabled=true;
  const end=performance.now()+seconds*1000;
  byId('count').textContent=seconds;
  timerHandle=setInterval(()=>{
    const remaining=Math.ceil((end-performance.now())/1000);
    byId('count').textContent=remaining>0?remaining:'';
    if(remaining<=0){clearInterval(timerHandle);photo();}
  },80);
};
byId('consent').onsubmit=async event=>{
  event.preventDefault();
  if(!image||busy)return;
  busy=true;error('');
  byId('send').disabled=true;byId('retake').disabled=true;
  byId('send').textContent='送信中…';
  try{
    const data=new FormData(event.currentTarget);
    const consent=labels.map((_,i)=>data.get('channel'+i)).join('');
    const response=await fetch('/api/upload',{method:'POST',headers:{
      'Content-Type':'image/jpeg','X-Spot':spotKey,'X-Consent':consent,
      'X-Group-Consent':byId('all-agree').checked?'yes':'no','X-Captured':String(captured),'X-Upload':uploadId
    },body:image});
    if(!response.ok)throw new Error((await response.json()).error);
    discard();screen('success');
    sparks?.forEach(s=>s.remove()); sparks=[];
    for(let i=0;i<12;i++){
      const star=document.createElement('span');
      star.className='spark';star.textContent='✦';star.setAttribute('aria-hidden','true');
      star.style.setProperty('--x',6+i*8+'%');star.style.setProperty('--delay',i%4*.09+'s');
      byId('success').append(star);sparks.push(star);
    }
  }catch(e){error(e.message||'写真の送信に失敗しました。もう一度お試しください。');byId('error').scrollIntoView({block:'nearest'});}
  finally{busy=false;byId('send').disabled=false;byId('retake').disabled=false;byId('send').textContent='写真を送る';}
};
window.addEventListener('pagehide',()=>{stop();discard();});
window.addEventListener('pageshow',event=>{if(event.persisted){screen('entry');status();}});
status();
