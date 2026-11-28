import {installedMotionPresets,applyMotionPreset} from './motion-extension.js';
import {audioTrackGain} from './audio-envelope.js';
import {installedAudioFadePresets,applyAudioFadePreset} from './audio-fade-presets.js';
import {readNodeGraph} from './node-bridge.js';
import {graphSupport,renderNodeFrame} from './node-compositor.js';
import {normalizeEffects,motionAt,cssFilter,renderVideoFrame,PRESETS,DEFAULT_KEYFRAME} from './compositing.js';
const $=id=>document.getElementById(id);

function installedExportProfiles(){try{const records=JSON.parse(localStorage.getItem('warlike.extensions.v1')||'{}');const record=records['monteur-export-presets'];return record?.enabled&&record.schema==='warlike.monteur.export-presets.v1'&&Array.isArray(record.data?.profiles)?record.data.profiles:[]}catch{return []}}
function refreshExportProfiles(){const field=$('extensionExportProfile'),before=field.value;field.replaceChildren(new Option('Profils installés…',''));for(const profile of installedExportProfiles())field.append(new Option(profile.id+' · '+profile.width+'×'+profile.height,profile.id));if([...field.options].some(o=>o.value===before))field.value=before}
$('applyExportProfile').onclick=()=>{const profile=installedExportProfiles().find(p=>p.id===$('extensionExportProfile').value);if(!profile)return status('Installe et active un profil depuis Extensions.');const long=Math.max(profile.width,profile.height),short=Math.min(profile.width,profile.height);if(!Number.isInteger(long)||!Number.isInteger(short)||!Number.isInteger(profile.fps)||profile.fps!==30||!['720','1080'].includes(String(short))){return status('Ce profil dépasse les capacités réelles de l’exporteur WebM actuel (720/1080p, 30 FPS).')}const format=profile.width===profile.height?'1:1':profile.width>profile.height?'16:9':'9:16';if(format==='1:1')return status('Profil carré non pris en charge par cet outil d’installation.');$('aspect').value=format;$('resolution').value=String(short);$('aspect').dispatchEvent(new Event('change'));$('resolution').dispatchEvent(new Event('change'));status('✓ Profil appliqué : '+profile.id+' ('+profile.width+'×'+profile.height+'). Le codec reste WebM selon le navigateur.')};
window.addEventListener('storage',e=>{if(e.key==='warlike.extensions.v1')refreshExportProfiles()});refreshExportProfiles();

const video=$('preview'),stage=$('stage'),overlay=$('titleOverlay'),music=$('musicPlayer');
const assets=[],clips=[],audioAssets=[];let audioTrack=null;let extraAudioTracks=[];const extraPlayers=new Map();const undoStack=[],redoStack=[];let selection=-1,active=-1,playing=false,rendering=false,exporting=false;
let keyframeSide='start';let duration=0,clock=0,switching=false,outputUrl=null,audioContext=null,audioSource=null,audioOutput=null,musicSource=null,videoGain=null,musicGain=null;
const id=()=>crypto.randomUUID();
const fmt=s=>{s=Math.max(0,Math.floor(s||0));return String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');};
const status=s=>$('status').textContent=s;
const assetFor=clip=>assets.find(a=>a.id===clip?.assetId);
const length=clip=>Math.max(0,clip.end-clip.start);
const boundaries=()=>{let t=0;return clips.map((clip,index)=>{const start=t;t+=length(clip);return{clip,index,start,end:t};});};
const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
function snapshot(){return{clips:structuredClone(clips),selection,audioTrack:audioTrack?{...audioTrack}:null,extraAudioTracks:structuredClone(extraAudioTracks),muteOriginal:$('muteOriginal').checked};}
function checkpoint(){if(exporting)return;undoStack.push(snapshot());if(undoStack.length>60)undoStack.shift();redoStack.length=0;historyButtons();}
function historyButtons(){$('undo').disabled=!undoStack.length||exporting;$('redo').disabled=!redoStack.length||exporting;}
function restoreSnapshot(state){playing=false;video.pause();music.pause();clips.splice(0,clips.length,...state.clips);selection=state.selection;audioTrack=state.audioTrack;extraAudioTracks=structuredClone(state.extraAudioTracks||[]);for(const entry of extraPlayers.values())entry.player.pause();$('muteOriginal').checked=state.muteOriginal;active=-1;seek(0);refresh();}
function historyMove(from,to){if(exporting||!from.length)return;to.push(snapshot());restoreSnapshot(from.pop());historyButtons();}
$('undo').onclick=()=>historyMove(undoStack,redoStack);$('redo').onclick=()=>historyMove(redoStack,undoStack);
function audioAsset(){return audioAssets.find(a=>a.id===audioTrack?.assetId)||null;}
function updateGain(position=clock){const base=Number($('volume').value)/100,clip=clips[active],source=$('muteOriginal').checked?0:(clip?.volume??100)/100*base,bed=audioTrack&&audioAsset()?audioTrackGain(audioTrack,position,audioAsset().duration,Number($('volume').value)):0;if(videoGain){videoGain.gain.value=source;video.volume=1;}else video.volume=source;if(musicGain){musicGain.gain.value=bed;music.volume=1;}else music.volume=bed;}
function syncPrimaryAudio(position,run=false){const asset=audioAsset();if(!asset||position<audioTrack.offset||position>=audioTrack.offset+asset.duration||position>=duration){music.pause();return;}const intended=position-audioTrack.offset;if(music.dataset.asset!==asset.id){music.pause();music.src=asset.url;music.dataset.asset=asset.id;music.load();}if(music.readyState>=1&&Math.abs(music.currentTime-intended)>.25)try{music.currentTime=intended;}catch{}if(run&&music.paused)music.play().catch(()=>status('Piste audio indisponible.'));else if(!run)music.pause();updateGain(position);}

function ensureExtraPlayer(track){
 let state=extraPlayers.get(track.id);
 if(!state){const player=new Audio();player.preload='auto';state={player,gain:null,source:null};extraPlayers.set(track.id,state);}
 if(audioContext&&!state.source){
  state.source=audioContext.createMediaElementSource(state.player);state.gain=audioContext.createGain();
  state.source.connect(state.gain);state.gain.connect(audioOutput);state.gain.connect(audioContext.destination);
 }
 return state;
}
function pauseExtraTracks(){for(const item of extraPlayers.values())item.player.pause();}
function syncExtraAudio(position,run=false){
 const live=new Set(extraAudioTracks.map(t=>t.id));
 for(const [id,item] of extraPlayers){if(!live.has(id)){item.player.pause();item.gain?.disconnect();item.source?.disconnect();item.player.removeAttribute('src');item.player.load();extraPlayers.delete(id);}}
 for(const track of extraAudioTracks){
  const asset=audioAssets.find(a=>a.id===track.assetId),state=ensureExtraPlayer(track),player=state.player;
  if(!asset||track.muted||position<track.offset||position>=track.offset+asset.duration||position>=duration){player.pause();continue;}
  if(player.dataset.asset!==asset.id){player.pause();player.src=asset.url;player.dataset.asset=asset.id;player.load();}
  const wanted=position-track.offset;
  if(player.readyState>=1&&Math.abs(player.currentTime-wanted)>.25)try{player.currentTime=wanted;}catch{}
  const volume=audioTrackGain(track,position,asset.duration,Number($('volume').value));
  if(state.gain){state.gain.gain.value=volume;player.volume=1;}else player.volume=volume;
  if(run&&player.paused)player.play().catch(()=>status('Une piste audio n’est pas disponible.'));
  else if(!run)player.pause();
 }
}
function audioSync(position,run=false){syncPrimaryAudio(position,run);syncExtraAudio(position,run);}
function metadata(url){return new Promise((resolve,reject)=>{const probe=document.createElement('video');probe.preload='metadata';probe.onloadedmetadata=()=>{const duration=probe.duration;probe.removeAttribute('src');probe.load();if(Number.isFinite(duration)&&duration>0)resolve(duration);else reject(Error('Durée vidéo non prise en charge'));};probe.onerror=()=>reject(Error('Format vidéo non reconnu'));probe.src=url;});}
function getFormat(){const [w,h]=$('aspect').value.split(':').map(Number);const max=Number($('resolution').value);return w>=h?{width:Math.round(max*w/h/2)*2,height:max}:{width:max,height:Math.round(max*h/w/2)*2};}
function paintTitle(clip){overlay.textContent=clip?.title||'';overlay.style.color=clip?.color||'#fff';overlay.className='title-overlay pos-'+(clip?.position||'bottom');}
function updateVideoEffects(){
 const clip=clips[active];if(!clip){video.style.filter='none';video.style.transform='none';video.style.opacity='1';$('nodePreviewCanvas').hidden=true;return;}
 const progress=Math.max(0,Math.min(1,(video.currentTime-clip.start)/Math.max(.01,length(clip))));
 const motion=motionAt(clip.effects,progress),effects=normalizeEffects(clip.effects);
 video.style.filter=cssFilter(effects.grade);
 video.style.transform=`translate(${motion.x}%,${motion.y}%) rotate(${motion.rotation}deg) scale(${motion.scale/100})`;
 video.style.opacity=String(motion.opacity/100);
 const nodeCanvas=$('nodePreviewCanvas');
 const supported=clip.nodeGraph&&graphSupport(clip.nodeGraph).supported;
 nodeCanvas.hidden=!supported;
 if(supported&&video.readyState>=2){
  try{nodeCanvas.width=640;nodeCanvas.height=360;frame(nodeCanvas.getContext('2d'),nodeCanvas,clip,false);}
  catch(error){nodeCanvas.hidden=true;status('Aperçu Node impossible : '+error.message);}
 }
}
function showEffectValues(clip){
 const {grade,start,end}=normalizeEffects(clip?.effects);
 const frame=keyframeSide==='start'?start:end;
 for(const key of ['brightness','contrast','saturation','warmth']){$('fx'+key[0].toUpperCase()+key.slice(1)).value=grade[key];$('fx'+key[0].toUpperCase()+key.slice(1)+'Value').textContent=grade[key]+(key==='warmth'?'':' %');}
 for(const [field,key] of [['kfScale','scale'],['kfX','x'],['kfY','y'],['kfRotation','rotation'],['kfOpacity','opacity']])$(field).value=String(Math.round(frame[key]*100)/100);
 $('kfStart').setAttribute('aria-pressed',String(keyframeSide==='start'));$('kfEnd').setAttribute('aria-pressed',String(keyframeSide==='end'));
}

function updateLayout(){const [w,h]=$('aspect').value.split(':').map(Number);stage.style.aspectRatio=w+'/'+h;}
const sourceDialog=document.createElement('dialog');sourceDialog.style.cssText='width:min(720px,90vw);background:var(--wl-surface);color:var(--wl-text);border:1px solid var(--wl-border);border-radius:8px;padding:12px';sourceDialog.innerHTML='<div style="display:flex;justify-content:space-between;align-items:center"><strong>Moniteur source</strong><button type="button">Fermer</button></div><video controls playsinline preload="metadata" style="width:100%;max-height:65vh;background:#090c12"></video><p></p>';document.body.append(sourceDialog);const sourceVideo=sourceDialog.querySelector('video');sourceDialog.querySelector('button').onclick=()=>sourceDialog.close();sourceDialog.addEventListener('close',()=>{sourceVideo.pause();sourceVideo.removeAttribute('src');sourceVideo.load()});function openSource(a){if(exporting)return;if(playing)togglePlay();sourceDialog.querySelector('p').textContent=a.name+' · '+fmt(a.duration);sourceVideo.src=a.url;sourceDialog.showModal()}
function renderAssets(){$('assetCount').textContent=assets.length+' fichier'+(assets.length>1?'s':'');const root=$('assets');root.replaceChildren();for(const a of assets){const card=document.createElement('div');card.className='asset';const name=document.createElement('strong');name.textContent=a.name;const detail=document.createElement('small');detail.textContent=fmt(a.duration)+' · '+(a.file.size/1048576).toFixed(1)+' Mo';const add=document.createElement('button');add.textContent='＋ Ajouter à la timeline';add.onclick=()=>{if(exporting)return;checkpoint();clips.push({id:id(),assetId:a.id,start:0,end:a.duration,title:'',position:'bottom',color:'#ffffff',volume:100,effects:normalizeEffects()});selection=clips.length-1;refresh(true);};const source=document.createElement('button');source.type='button';source.textContent='Prévisualiser la source';source.onclick=()=>openSource(a);card.append(name,detail,add,source);root.append(card);}if(!assets.length){const p=document.createElement('p');p.className='hint';p.textContent='Aucun média importé.';root.append(p);}}
let timelineZoom=60;
const timelineTools=document.createElement('div');timelineTools.style.cssText='display:flex;align-items:center;gap:8px;margin:6px 0';timelineTools.innerHTML='<label style="margin:0">Zoom <input aria-label="Zoom timeline" type="range" min="20" max="180" value="60"></label><span>V1 · Montage séquentiel</span>';const ruler=document.createElement('div');ruler.style.cssText='overflow:hidden;white-space:nowrap;font-size:11px;color:var(--wl-text-muted);height:22px;position:relative';$('clips').before(timelineTools,ruler);timelineTools.querySelector('input').oninput=e=>{timelineZoom=Number(e.target.value);renderTimeline()};$('clips').addEventListener('scroll',()=>{ruler.firstElementChild?.style.setProperty('transform','translateX(-'+$('clips').scrollLeft+'px)')});
function renderTimeline(){const root=$('clips');root.replaceChildren();duration=clips.reduce((t,c)=>t+length(c),0);$('timelineDuration').textContent=fmt(duration);if(!clips.length){const el=document.createElement('div');el.className='empty';el.textContent='Les clips ajoutés apparaîtront ici.';root.append(el);}for(const [i,c] of clips.entries()){const a=assetFor(c),button=document.createElement('button');button.type='button';button.className='clip'+(i===selection?' selected':'');button.style.width=Math.max(12,length(c)*timelineZoom)+'px';button.style.minWidth='0';button.style.maxWidth='none';button.style.overflow='hidden';button.draggable=!exporting;button.ondragstart=e=>{e.dataTransfer.setData('application/x-warlike-clip',c.id);e.dataTransfer.effectAllowed='move'};button.ondragover=e=>{if(!exporting)e.preventDefault()};button.ondrop=e=>{e.preventDefault();if(exporting)return;const from=clips.findIndex(x=>x.id===e.dataTransfer.getData('application/x-warlike-clip'));if(from<0||from===i)return;checkpoint();const [moved]=clips.splice(from,1);clips.splice(i,0,moved);selection=i;refresh(true)};button.setAttribute('aria-pressed',String(i===selection));const n=document.createElement('strong');n.textContent=a?.name||'Fichier absent';const wave=document.createElement('span');wave.className='wave';const time=document.createElement('small');time.textContent=fmt(length(c))+(c.title?' · Titre':'');button.append(n,wave,time);button.onclick=()=>{if(exporting)return;selection=i;const bound=boundaries()[i];seek(bound.start);renderTimeline();renderInspector();};root.append(button);}root.style.gap='0';root.style.paddingInline='0';const strip=document.createElement('div');strip.style.cssText='position:relative;height:22px;width:'+Math.max(root.clientWidth,duration*timelineZoom)+'px;transform:translateX(-'+root.scrollLeft+'px)';const step=timelineZoom<40?5:timelineZoom<90?2:1;for(let t=0;t<=Math.min(duration,1800);t+=step){const tick=document.createElement('span');tick.textContent=fmt(t);tick.style.cssText='position:absolute;left:'+t*timelineZoom+'px;border-left:1px solid currentColor;padding-left:3px';strip.append(tick)}ruler.replaceChildren(strip);ruler.onclick=e=>{if(!exporting)seek((e.clientX-ruler.getBoundingClientRect().left+root.scrollLeft)/timelineZoom)}}
function renderInspector(){const c=clips[selection],a=assetFor(c);$('clipFields').disabled=!c||exporting;$('clipInfo').textContent=c?a.name+' · '+fmt(length(c)):'Sélectionne un clip dans la timeline.';if(!c){showEffectValues(null);return;}showEffectValues(c);$('trimStart').value=c.start.toFixed(2);$('trimEnd').value=c.end.toFixed(2);$('clipTitle').value=c.title;$('titlePosition').value=c.position;$('titleColor').value=c.color;$('clipVolume').value=c.volume;}
function refresh(reseek=false){renderAssets();renderTimeline();renderInspector();renderAudio();updateLayout();historyButtons();if(reseek){seek(0);}else updateClock();}
function updateClock(){$('time').textContent=fmt(clock)+' / '+fmt(duration);$('scrub').disabled=!duration||exporting;$('scrub').value=duration?String(Math.round(clamp(clock/duration,0,1)*1000)):0;$('play').textContent=playing?'❚❚':'▶';$('noPreview').hidden=Boolean(clips.length);}
async function setClip(index,offset=0,autoplay=false){const clip=clips[index],asset=assetFor(clip);if(!asset)return;const intended=clamp(clip.start+offset,clip.start,clip.end);switching=true;const changed=active!==index||video.dataset.asset!==asset.id;
 active=index;paintTitle(clip);updateGain();updateVideoEffects();
 try{if(changed){video.pause();video.src=asset.url;video.dataset.asset=asset.id;await new Promise((resolve,reject)=>{if(video.readyState>=1)return resolve();const done=()=>{video.removeEventListener('loadedmetadata',done);video.removeEventListener('error',failed);resolve();},failed=()=>{video.removeEventListener('loadedmetadata',done);video.removeEventListener('error',failed);reject(Error('Vidéo illisible'));};video.addEventListener('loadedmetadata',done);video.addEventListener('error',failed);});}
 if(Math.abs(video.currentTime-intended)>.07){video.currentTime=intended;await new Promise(resolve=>{if(Math.abs(video.currentTime-intended)<.05&&video.readyState>=2)return resolve();video.addEventListener('seeked',resolve,{once:true});setTimeout(resolve,1200);});}
 }finally{switching=false;}
 if(autoplay)await video.play();
}
async function seek(position){if(exporting)return;clock=clamp(position,0,duration);const row=boundaries().find(b=>clock<b.end-.0001)||boundaries().at(-1);if(!row){video.pause();music.pause();pauseExtraTracks();$('nodePreviewCanvas').hidden=true;video.style.filter='none';video.style.transform='none';video.style.opacity='1';video.removeAttribute('src');video.load();active=-1;paintTitle(null);updateClock();return;}playing=false;video.pause();audioSync(clock,false);try{await setClip(row.index,clock-row.start,false);}catch(e){status(e.message);}updateVideoEffects();updateClock();}
function nextFrom(index){const b=boundaries();return b[index+1]||null;}
async function stepPlayback(){if(!playing||switching||exporting)return;const row=boundaries()[active];if(!row)return;clock=clamp(row.start+video.currentTime-row.clip.start,0,duration);audioSync(clock,true);updateVideoEffects();if(video.currentTime>=row.clip.end-.055||video.ended){const next=nextFrom(active);if(next){try{await setClip(next.index,0,true);}catch(e){playing=false;status('Lecture interrompue : '+e.message);}}else{playing=false;video.pause();music.pause();pauseExtraTracks();clock=duration;}}updateClock();}
video.addEventListener('timeupdate',stepPlayback);video.addEventListener('ended',stepPlayback);
async function togglePlay(){if(exporting||!clips.length)return;if(playing){playing=false;video.pause();music.pause();pauseExtraTracks();updateClock();return;}if(clock>=duration-.01)await seek(0);const row=boundaries().find(b=>clock<b.end)||boundaries().at(-1);try{await setClip(row.index,clock-row.start,true);playing=true;audioSync(clock,true);status('Lecture du montage.');}catch(e){playing=false;status('Lecture impossible : '+e.message);}updateClock();}
$('play').onclick=togglePlay;
$('previous').onclick=()=>{if(!exporting&&clips.length)seek(boundaries()[Math.max(active,0)]?.start||0);};
$('next').onclick=()=>{if(!exporting&&clips.length){const next=boundaries()[Math.min(Math.max(active+1,0),clips.length-1)];seek(next.start);}};
$('scrub').oninput=e=>{if(duration)seek(Number(e.target.value)/1000*duration);};
$('volume').oninput=()=>{updateGain();syncExtraAudio(clock,playing);};
$('aspect').onchange=updateLayout;
$('files').onchange=async e=>{const files=[...(e.target.files||[])];e.target.value='';if(exporting)return;let imported=0;for(const file of files){if(assets.length>=40){status('Limite de 40 fichiers.');break;}if(file.size>500*1048576){status('Fichier refusé (> 500 Mo) : '+file.name);continue;}const url=URL.createObjectURL(file);try{const seconds=await metadata(url);assets.push({id:id(),name:file.name,file,url,duration:seconds});imported++;}catch(err){URL.revokeObjectURL(url);status(file.name+' : '+err.message);}}if(imported){status(imported+' fichier(s) importé(s).');refresh();}};
function editClip(property,value){const c=clips[selection],asset=assetFor(c);if(!c||!asset||exporting)return;checkpoint();const before={...c};if(property==='start'){c.start=clamp(Number(value),0,c.end-.1);}else if(property==='end'){c.end=clamp(Number(value),c.start+.1,asset.duration);}else c[property]=value;if(!Number.isFinite(c.start)||!Number.isFinite(c.end)||length(c)<.09){Object.assign(c,before);status('Bornes de découpage invalides.');}refresh();paintTitle(clips[active]);updateGain();}
for(const [field,prop] of [['trimStart','start'],['trimEnd','end'],['clipTitle','title'],['titlePosition','position'],['titleColor','color'],['clipVolume','volume']]){$(field).addEventListener('change',e=>editClip(prop,prop==='volume'?Number(e.target.value):e.target.value));}
function applyNodeGraph(envelope){
 const clip=clips[selection];if(!clip)throw Error('Sélectionne un clip avant d’appliquer l’effet Node.');
 if(exporting)throw Error('Attends la fin de l’export vidéo.');
 const imported=readNodeGraph(envelope);
 checkpoint();clip.nodeGraph=imported.envelope;
 // Node effects render through the shared compositor; do not apply the grade twice.
 showEffectValues(clip);updateVideoEffects();
 const capability=graphSupport(imported.envelope);const detail=capability.supported?'Graphe Node actif : rendu Canvas2D en prévisualisation et en export.':'Graphe conservé sans rendu : '+capability.reason;
 status(detail);return detail;
}
$('nodeEffectImport').onchange=async e=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;try{if(file.size>500000)throw Error('Fichier trop volumineux.');applyNodeGraph(JSON.parse(await file.text()));}catch(err){status('Effet refusé : '+err.message);}};
let pendingNodeEffect=null;
$('applyReceivedNode').onclick=()=>{
 if(!pendingNodeEffect)return;
 try{applyNodeGraph(pendingNodeEffect);pendingNodeEffect=null;$('applyReceivedNode').disabled=true;}
 catch(e){status(e.message);}
};
const NODE_ORIGIN='https://warlike-node.pages.dev';
const transferChannel=new URLSearchParams(location.search).get('nodeTransfer');
if(transferChannel&&/^[a-f0-9]{40}$/.test(transferChannel)&&window.opener){
 const notify=message=>window.opener?.postMessage({...message,channel:transferChannel},NODE_ORIGIN);
 window.addEventListener('message',event=>{
  if(event.origin!==NODE_ORIGIN||event.source!==window.opener||event.data?.channel!==transferChannel)return;
  if(event.data.type==='warlike-node-ping-v1'){notify({type:'warlike-monteur-ready-v1'});return;}
  if(event.data.type!=='warlike-node-transfer-v1')return;
  try{
   const effect=event.data.effect;
   if(JSON.stringify(effect).length>500000)throw Error('Graphe trop volumineux.');
   pendingNodeEffect=readNodeGraph(effect).envelope;
   $('applyReceivedNode').disabled=false;
   status('Graphe reçu depuis Node : sélectionne un clip puis clique sur « Appliquer effet Node reçu ». Aucun média n’a été transféré.');
   notify({type:'warlike-monteur-imported-v1',ok:true,detail:'Sélectionne un clip et applique l’effet reçu.'});
  }catch(error){status('Transfert Node refusé : '+error.message);notify({type:'warlike-monteur-imported-v1',ok:false,error:error.message});}
 });
 notify({type:'warlike-monteur-ready-v1'});
}
const gradeKeys=['brightness','contrast','saturation','warmth'];
for(const key of gradeKeys){
 const name='fx'+key[0].toUpperCase()+key.slice(1);
 const node=$(name);let before=null;
 node.addEventListener('input',()=>{const clip=clips[selection];if(!clip||exporting)return;if(!before)before=snapshot();clip.effects=normalizeEffects(clip.effects);clip.effects.grade[key]=Number(node.value);$(name+'Value').textContent=node.value+(key==='warmth'?'':' %');updateVideoEffects();});
 node.addEventListener('change',()=>{const clip=clips[selection];if(!clip||exporting){before=null;return;}if(before){undoStack.push(before);if(undoStack.length>60)undoStack.shift();redoStack.length=0;before=null;historyButtons();}else checkpoint();clip.effects=normalizeEffects(clip.effects);clip.effects.grade[key]=Number(node.value);updateVideoEffects();});
}
function refreshMotionExtension(){const field=$('motionExtensionPreset'),before=field.value,presets=installedMotionPresets(localStorage);field.replaceChildren(new Option(presets.length?'Choisir un mouvement…':'Aucun pack actif',''));for(const preset of presets)field.append(new Option(preset.name,preset.id));if(presets.some(p=>p.id===before))field.value=before;}
$('applyMotionExtension').onclick=()=>{const clip=clips[selection];if(!clip||exporting)return;const preset=installedMotionPresets(localStorage).find(p=>p.id===$('motionExtensionPreset').value);if(!preset)return status('Installe et active Mouvement Studio, puis choisis un mouvement.');checkpoint();clip.effects=applyMotionPreset(clip.effects,preset);showEffectValues(clip);updateVideoEffects();status('✓ Mouvement appliqué : '+preset.name);};
window.addEventListener('storage',e=>{if(e.key==='warlike.extensions.v1')refreshMotionExtension()});refreshMotionExtension();
$('fxPreset').onchange=e=>{const clip=clips[selection];if(!clip||exporting)return;checkpoint();clip.effects=normalizeEffects(clip.effects);clip.effects.grade={...PRESETS[e.target.value]};showEffectValues(clip);updateVideoEffects();};
$('kfStart').onclick=()=>{keyframeSide='start';showEffectValues(clips[selection]);};
$('kfEnd').onclick=()=>{keyframeSide='end';showEffectValues(clips[selection]);};
for(const [field,key] of [['kfScale','scale'],['kfX','x'],['kfY','y'],['kfRotation','rotation'],['kfOpacity','opacity']]){
 $(field).addEventListener('change',e=>{const clip=clips[selection];if(!clip||exporting)return;const value=Number(e.target.value);if(!Number.isFinite(value))return showEffectValues(clip);checkpoint();clip.effects=normalizeEffects(clip.effects);clip.effects[keyframeSide][key]=value;clip.effects=normalizeEffects(clip.effects);showEffectValues(clip);updateVideoEffects();});
}
$('resetEffects').onclick=()=>{const clip=clips[selection];if(!clip||exporting)return;checkpoint();clip.effects=normalizeEffects();$('fxPreset').value='none';showEffectValues(clip);updateVideoEffects();};
function moveClip(delta){if(selection<0||exporting)return;const j=selection+delta;if(j<0||j>=clips.length)return;checkpoint();[clips[j],clips[selection]]=[clips[selection],clips[j]];selection=j;seek(0);refresh();}
$('moveLeft').onclick=()=>moveClip(-1);$('moveRight').onclick=()=>moveClip(1);
$('removeClip').onclick=()=>{if(selection<0||exporting)return;checkpoint();clips.splice(selection,1);selection=clips.length?clamp(selection,0,clips.length-1):-1;seek(0);refresh();};
$('clear').onclick=()=>{if(exporting||!clips.length||!confirm('Vider la timeline ? Les fichiers restent disponibles dans Médias.'))return;checkpoint();clips.splice(0);selection=-1;seek(0);refresh();};
$('split').onclick=()=>{if(exporting||active<0)return;const row=boundaries()[active],c=row?.clip;if(!c)return;const at=c.start+clock-row.start;if(at<=c.start+.1||at>=c.end-.1)return status('Place la tête de lecture à l’intérieur du clip pour le couper.');checkpoint();const original=normalizeEffects(c.effects),cutProgress=(at-c.start)/Math.max(.01,c.end-c.start);
 const mid=motionAt(original,cutProgress);
 const copy={...c,id:id(),start:at,effects:{grade:{...original.grade},start:{...mid},end:{...original.end}}};
 c.effects={grade:{...original.grade},start:{...original.start},end:{...mid}};
 c.end=at;clips.splice(active+1,0,copy);selection=active+1;seek(clock);refresh();status('Clip coupé à '+fmt(clock)+'.');};

async function audioMetadata(url){return new Promise((resolve,reject)=>{const sample=new Audio();sample.preload='metadata';sample.onloadedmetadata=()=>{const seconds=sample.duration;sample.removeAttribute('src');sample.load();Number.isFinite(seconds)&&seconds>0?resolve(seconds):reject(Error('Durée audio invalide.'));};sample.onerror=()=>reject(Error('Audio non pris en charge.'));sample.src=url;});}
function fadePresetControls(track,duration,apply){
 const presets=installedAudioFadePresets(localStorage);
 if(!presets.length)return document.createDocumentFragment();
 const box=document.createElement('label');box.textContent='Extension · fondu ';
 const select=document.createElement('select');select.setAttribute('aria-label','Préréglage de fondu audio');
 for(const preset of presets)select.append(new Option(preset.name,preset.id));
 const button=document.createElement('button');button.type='button';button.textContent='Appliquer';
 button.disabled=exporting;
 button.onclick=()=>{const selected=presets.find(p=>p.id===select.value);if(!selected)return;
  checkpoint();apply(applyAudioFadePreset(track,selected,duration));audioSync(clock,playing);renderAudio();
 };
 box.append(select,button);return box;
}
function renderAudio(){
 const root=$('audioClips');root.replaceChildren();const current=audioAsset();
 for(const a of audioAssets){const b=document.createElement('button');b.type='button';b.className='audio-item'+(current?.id===a.id?' selected':'');b.textContent=(current?.id===a.id?'♫ En piste · ':'＋ Ajouter · ')+a.name+' ('+fmt(a.duration)+')';b.onclick=()=>{if(exporting)return;checkpoint();if(!audioTrack){audioTrack={assetId:a.id,offset:0,volume:70};}else if(extraAudioTracks.length<12){extraAudioTracks.push({id:id(),assetId:a.id,offset:0,volume:70,muted:false});}else{status('Maximum 13 pistes audio.');return;}audioSync(clock,playing);renderAudio();};root.append(b);}
 if(!audioAssets.length){const p=document.createElement('p');p.className='hint';p.textContent='Importe un audio (musique ou voix), puis ajoute-le à la piste.';root.append(p);}
 $('audioDuration').textContent=current?fmt(current.duration)+' · début '+fmt(audioTrack.offset):'Aucun audio';
 $('audioOffset').disabled=!current||exporting;$('audioVolume').disabled=!current||exporting;$('removeAudio').disabled=!current||exporting;
 if(current){$('audioOffset').value=String(audioTrack.offset);$('audioVolume').value=String(audioTrack.volume);}
 let primaryFades=$('monteurPrimaryFades');
 if(!primaryFades){primaryFades=document.createElement('div');primaryFades.id='monteurPrimaryFades';primaryFades.className='audio-item';primaryFades.style.cssText='display:flex;gap:10px;flex-wrap:wrap;margin:10px 0;';$('audioClips').insertAdjacentElement('beforebegin',primaryFades);}
 primaryFades.replaceChildren();
 if(current)for(const [key,label] of [['fadeIn','Fondu entrée (s)'],['fadeOut','Fondu sortie (s)']]){
  const holder=document.createElement('label');holder.textContent=label+' ';
  const input=document.createElement('input');input.type='number';input.min='0';input.max=String(Math.max(0,current.duration/2));input.step='0.1';input.value=String(audioTrack[key]||0);input.style.width='80px';input.disabled=exporting;
  input.onchange=()=>{const n=Number(input.value);if(!Number.isFinite(n)||n<0||n>current.duration/2){renderAudio();return;}checkpoint();audioTrack[key]=n;audioSync(clock,playing);renderAudio();};
  holder.append(input);primaryFades.append(holder);
 }
 if(current)primaryFades.append(fadePresetControls(audioTrack,current.duration,next=>{audioTrack=next}));
 const lane=$('extraAudioTracks');lane.replaceChildren();
 for(const track of extraAudioTracks){
  const asset=audioAssets.find(a=>a.id===track.assetId),row=document.createElement('div');row.className='audio-item';row.style.cssText='display:grid;gap:6px;padding:10px;margin:7px 0;';
  const label=document.createElement('strong');label.textContent=asset?.name||'Média indisponible';
  const offset=document.createElement('input');offset.type='number';offset.min='0';offset.max=String(duration);offset.step='0.1';offset.value=String(track.offset);offset.setAttribute('aria-label','Début de '+label.textContent);
  offset.onchange=()=>{const n=Number(offset.value);if(!Number.isFinite(n)||n<0||n>duration)return renderAudio();checkpoint();track.offset=n;audioSync(clock,playing);};
  const vol=document.createElement('input');vol.type='range';vol.min='0';vol.max='100';vol.value=String(track.volume);vol.setAttribute('aria-label','Volume de '+label.textContent);
  vol.oninput=()=>{track.volume=Number(vol.value);syncExtraAudio(clock,playing);};
  const fades=document.createElement('div');fades.style.cssText='display:flex;gap:8px;flex-wrap:wrap;';
  for(const [key,name] of [['fadeIn','Fondu entrée (s)'],['fadeOut','Fondu sortie (s)']]){
   const holder=document.createElement('label');holder.textContent=name+' ';
   const knob=document.createElement('input');knob.type='number';knob.min='0';knob.max=String(Math.max(0,(asset?.duration||0)/2));knob.step='0.1';knob.value=String(track[key]||0);knob.style.width='80px';knob.disabled=exporting;
   knob.onchange=()=>{const n=Number(knob.value);if(!Number.isFinite(n)||n<0||n>(asset?.duration||0)/2){renderAudio();return;}checkpoint();track[key]=n;syncExtraAudio(clock,playing);renderAudio();};
   holder.append(knob);fades.append(holder);
  }
  if(asset)fades.append(fadePresetControls(track,asset.duration,next=>Object.assign(track,next)));
  const mute=document.createElement('button');mute.type='button';mute.textContent=track.muted?'Réactiver':'Muet';mute.onclick=()=>{checkpoint();track.muted=!track.muted;audioSync(clock,playing);renderAudio();};
  const remove=document.createElement('button');remove.type='button';remove.textContent='Supprimer la piste';remove.onclick=()=>{checkpoint();extraAudioTracks=extraAudioTracks.filter(t=>t.id!==track.id);syncExtraAudio(clock,false);renderAudio();};
  for(const el of [offset,vol,mute,remove])el.disabled=exporting;
  row.append(label,offset,vol,fades,mute,remove);lane.append(row);
 }
}
$('audioFiles').onchange=async e=>{const files=[...(e.target.files||[])];e.target.value='';if(exporting)return;let added=0;for(const file of files){if(audioAssets.length>=20){status('Maximum 20 médias audio.');break;}if(file.size>200*1048576){status('Audio trop volumineux : '+file.name);continue;}const url=URL.createObjectURL(file);try{const seconds=await audioMetadata(url);audioAssets.push({id:id(),name:file.name,file,url,duration:seconds});added++;}catch(err){URL.revokeObjectURL(url);status(file.name+' : '+err.message);}}if(added){renderAudio();status(added+' fichier(s) audio importé(s).');}};
$('audioOffset').onchange=e=>{if(!audioTrack||exporting)return;const n=Number(e.target.value);if(!Number.isFinite(n)||n<0||n>duration){renderAudio();return status('Décalage audio invalide.');}checkpoint();audioTrack.offset=n;audioSync(clock,playing);renderAudio();};
$('audioVolume').oninput=e=>{if(!audioTrack||exporting)return;audioTrack.volume=Number(e.target.value);updateGain();};
$('removeAudio').onclick=()=>{if(!audioTrack||exporting)return;checkpoint();audioTrack=null;music.pause();renderAudio();};
$('muteOriginal').onchange=()=>{if(exporting)return;const previous=snapshot();previous.muteOriginal=!$('muteOriginal').checked;undoStack.push(previous);if(undoStack.length>60)undoStack.shift();redoStack.length=0;historyButtons();updateGain();};
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
$('saveProject').onclick=()=>{const project={format:'warlike-monteur-project',version:1,name:$('projectName').value,aspect:$('aspect').value,resolution:$('resolution').value,background:$('background').value,assets:assets.map(a=>({id:a.id,name:a.name,duration:a.duration,size:a.file.size})),audioAssets:audioAssets.map(a=>({id:a.id,name:a.name,duration:a.duration,size:a.file.size})),audioTrack:audioTrack?{...audioTrack}:null,extraAudioTracks:extraAudioTracks.map(t=>({...t})),muteOriginal:$('muteOriginal').checked,clips:clips.map(c=>({...c}))};download(new Blob([JSON.stringify(project,null,2)],{type:'application/json'}),'warlike-monteur-project.json');status('Projet sauvegardé (sans les fichiers vidéo).');};
$('projectImport').onchange=async e=>{const file=e.target.files?.[0];e.target.value='';if(!file||exporting)return;try{if(file.size>2e6)throw Error('Projet trop volumineux');const p=JSON.parse(await file.text());if(p.format!=='warlike-monteur-project'||p.version!==1||!Array.isArray(p.assets)||!Array.isArray(p.clips)||p.clips.length>400)throw Error('Format invalide');const lookup=new Map(p.assets.map(a=>[a.id,assets.find(x=>x.name===a.name&&x.file.size===a.size)]));const restored=[];for(const c of p.clips){const a=lookup.get(c.assetId);if(!a||!Number.isFinite(c.start)||!Number.isFinite(c.end)||c.start<0||c.end>Math.min(a.duration+0.05,1e8)||c.end-c.start<.09)throw Error('Médias absents ou découpes invalides : réimporte les fichiers originaux avant le projet');restored.push({id:id(),assetId:a.id,start:c.start,end:Math.min(c.end,a.duration),title:String(c.title||'').slice(0,90),position:['top','center','bottom'].includes(c.position)?c.position:'bottom',color:/^#[0-9a-f]{6}$/i.test(c.color)?c.color:'#ffffff',volume:clamp(Number(c.volume)||0,0,100),effects:normalizeEffects(c.effects),nodeGraph:c.nodeGraph?readNodeGraph(c.nodeGraph).envelope:null});}let restoredAudio=null;
 if(p.audioTrack){const source=(Array.isArray(p.audioAssets)?p.audioAssets:[]).find(a=>a.id===p.audioTrack.assetId);const found=source&&audioAssets.find(a=>a.name===source.name&&a.file.size===source.size);if(!found)throw Error('Fichier audio manquant : réimporte-le avant le projet.');if(!Number.isFinite(p.audioTrack.offset)||p.audioTrack.offset<0||!Number.isFinite(p.audioTrack.volume))throw Error('Configuration audio invalide.');restoredAudio={assetId:found.id,offset:p.audioTrack.offset,volume:clamp(p.audioTrack.volume,0,100)};}
 const restoredExtra=[];if(Array.isArray(p.extraAudioTracks)){
 if(p.extraAudioTracks.length>12)throw Error('Trop de pistes audio.');
 for(const track of p.extraAudioTracks){
  const source=(Array.isArray(p.audioAssets)?p.audioAssets:[]).find(a=>a.id===track.assetId);
  const found=source&&audioAssets.find(a=>a.name===source.name&&a.file.size===source.size);
  if(!found||!Number.isFinite(track.offset)||track.offset<0||track.offset>duration+3600||!Number.isFinite(track.volume)||track.volume<0||track.volume>100)throw Error('Piste audio multipiste invalide ou fichier absent.');
  restoredExtra.push({id:id(),assetId:found.id,offset:track.offset,volume:track.volume,muted:track.muted===true});
 }
}
checkpoint();clips.splice(0,clips.length,...restored);selection=clips.length?0:-1;audioTrack=restoredAudio;extraAudioTracks=restoredExtra;pauseExtraTracks();$('muteOriginal').checked=p.muteOriginal===true;music.pause();$('projectName').value=String(p.name||'Mon montage').slice(0,80);if(['16:9','9:16','1:1'].includes(p.aspect))$('aspect').value=p.aspect;if([480,720,1080].includes(Number(p.resolution)))$('resolution').value=p.resolution;if(/^#[0-9a-f]{6}$/i.test(p.background))$('background').value=p.background;seek(0);refresh();status('Projet rétabli avec les médias présents.');}catch(err){status('Import impossible : '+err.message);}};
async function getAudio(){
 if(audioContext)return;
 const Context=window.AudioContext||window.webkitAudioContext;if(!Context)throw Error('Web Audio indisponible');
 audioContext=new Context();audioOutput=audioContext.createMediaStreamDestination();
 audioSource=audioContext.createMediaElementSource(video);videoGain=audioContext.createGain();
 musicSource=audioContext.createMediaElementSource(music);musicGain=audioContext.createGain();
 audioSource.connect(videoGain);musicSource.connect(musicGain);
 videoGain.connect(audioOutput);musicGain.connect(audioOutput);
 videoGain.connect(audioContext.destination);musicGain.connect(audioContext.destination);
 for(const track of extraAudioTracks)ensureExtraPlayer(track);updateGain();
}
function titleOnCanvas(ctx,c,width,height){if(!c.title)return;ctx.fillStyle=c.color;ctx.shadowColor='rgba(0,0,0,.9)';ctx.shadowBlur=14;ctx.textAlign='center';ctx.font='bold '+Math.round(height*.052)+'px system-ui';const words=c.title.split(/\s+/),rows=[];let row='';for(const word of words){const test=row?row+' '+word:word;if(ctx.measureText(test).width>width*.86&&row){rows.push(row);row=word;}else row=test;}if(row)rows.push(row);const lineHeight=height*.068;let y=c.position==='top'?height*.13:c.position==='center'?height/2-(rows.length-1)*lineHeight/2:height*.86-(rows.length-1)*lineHeight;for(const text of rows){ctx.fillText(text,width/2,y,width*.9);y+=lineHeight;}ctx.shadowBlur=0;}
function frame(ctx,canvas,c,includeTitle=true){
 const progress=Math.max(0,Math.min(1,(video.currentTime-c.start)/Math.max(.01,length(c))));
 if(c.nodeGraph&&graphSupport(c.nodeGraph).supported){
  const transformed=document.createElement('canvas');transformed.width=canvas.width;transformed.height=canvas.height;
  renderNodeFrame(c.nodeGraph,video,transformed,video.currentTime-c.start);
  const motion=motionAt(c.effects,progress),w=canvas.width,h=canvas.height;
  ctx.save();ctx.fillStyle=$('background').value;ctx.fillRect(0,0,w,h);
  ctx.translate(w/2+motion.x/100*w,h/2+motion.y/100*h);
  ctx.rotate(motion.rotation*Math.PI/180);
  ctx.scale(motion.scale/100,motion.scale/100);ctx.globalAlpha=motion.opacity/100;
  ctx.drawImage(transformed,-w/2,-h/2);ctx.restore();
 }else renderVideoFrame(ctx,video,canvas,c.effects,progress,$('background').value);
 if(includeTitle)titleOnCanvas(ctx,c,canvas.width,canvas.height);
}
async function validateRenderedWebM(blob){
 if(blob.size<1024)throw Error('Le WebM obtenu est anormalement petit.');
 const url=URL.createObjectURL(blob),probe=document.createElement('video');
 probe.preload='metadata';probe.muted=true;probe.playsInline=true;
 try{
  await new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>{cleanup();reject(Error('Délai dépassé pendant la vérification du rendu.'));},12000);
   const done=()=>{cleanup();resolve();},fail=()=>{cleanup();reject(Error('Le WebM exporté ne peut pas être décodé par ce navigateur.'));};
   function cleanup(){clearTimeout(timeout);probe.removeEventListener('loadedmetadata',done);probe.removeEventListener('error',fail);}
   probe.addEventListener('loadedmetadata',done);probe.addEventListener('error',fail);probe.src=url;
  });
  if(!probe.videoWidth||!probe.videoHeight)throw Error('La piste vidéo du rendu est invalide.');
  return{width:probe.videoWidth,height:probe.videoHeight};
 }finally{probe.pause();probe.removeAttribute('src');probe.load();URL.revokeObjectURL(url);}
}
function waitEnd(c,ctx,canvas){return new Promise((resolve,reject)=>{let done=false;const timeout=setTimeout(()=>finish(Error('Temps de lecture dépassé.')),Math.ceil(length(c)*1000+12000));function finish(error){if(done)return;done=true;clearTimeout(timeout);video.removeEventListener('error',onError);error?reject(error):resolve();}const onError=()=>finish(Error('Décodage vidéo interrompu'));video.addEventListener('error',onError);const tick=()=>{if(done)return;try{const row=boundaries()[active];if(row)audioSync(clamp(row.start+video.currentTime-c.start,0,duration),true);frame(ctx,canvas,c);if(video.currentTime>=c.end-.025||video.ended){finish();return;}if(video.paused&&!video.seeking){finish(Error('Lecture interrompue pendant l’export'));return;}requestAnimationFrame(tick);}catch(e){finish(e);}};requestAnimationFrame(tick);});}
$('exportVideo').onclick=async()=>{if(exporting||!clips.length)return;const supports=typeof MediaRecorder!=='undefined'&&HTMLCanvasElement.prototype.captureStream;if(!supports)return status('Ce navigateur ne peut pas enregistrer une vidéo WebM.');const mime=['video/webm;codecs=vp9,opus','video/webm;codecs=vp8,opus','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));if(!mime)return status('Aucun encodeur WebM compatible.');if(duration>1800)return status('Export limité à 30 minutes pour cette version.');if(clips.some(c=>c.nodeGraph&&!graphSupport(c.nodeGraph).supported))return status('Export bloqué : un graphe Node utilise plusieurs sources ou des nœuds non pris en charge.');exporting=true;playing=false;video.pause();music.pause();$('exportVideo').disabled=true;$('mode').textContent='EXPORT EN COURS';renderInspector();updateClock();let recorder=null,stream=null;
 try{await getAudio();await audioContext.resume();if(audioTrack){const a=audioAsset();if(a){music.src=a.url;music.dataset.asset=a.id;music.load();await new Promise((resolve,reject)=>{if(music.readyState>=1)return resolve();const ok=()=>{music.removeEventListener('loadedmetadata',ok);music.removeEventListener('error',fail);resolve();},fail=()=>{music.removeEventListener('loadedmetadata',ok);music.removeEventListener('error',fail);reject(Error('Musique illisible'));};music.addEventListener('loadedmetadata',ok);music.addEventListener('error',fail);});}}const size=getFormat(),canvas=document.createElement('canvas');canvas.width=size.width;canvas.height=size.height;const ctx=canvas.getContext('2d',{alpha:false});stream=canvas.captureStream(30);for(const t of audioOutput.stream.getAudioTracks())stream.addTrack(t);const data=[];recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:Math.min(8000000,size.width*size.height*5)});const finished=new Promise((resolve,reject)=>{recorder.ondataavailable=e=>{if(e.data.size)data.push(e.data);};recorder.onerror=e=>reject(Error(e.error?.message||'Erreur d’encodage'));recorder.onstop=()=>resolve(new Blob(data,{type:mime}));});
 recorder.start(1000);
 for(let i=0;i<clips.length;i++){const c=clips[i];status('Export '+(i+1)+' / '+clips.length+' : '+(assetFor(c)?.name||'clip'));await setClip(i,0,false);audioSync(boundaries()[i].start,false);frame(ctx,canvas,c);await video.play();audioSync(boundaries()[i].start,true);await waitEnd(c,ctx,canvas);video.pause();music.pause();}
 recorder.stop();const blob=await finished;if(!blob.size)throw Error('Le fichier exporté est vide.');status('Contrôle du fichier exporté…');await validateRenderedWebM(blob);download(blob,($('projectName').value.trim()||'warlike-montage').replace(/[^a-z0-9-_]+/gi,'-')+'.webm');status('Export WebM terminé : '+(blob.size/1048576).toFixed(1)+' Mo.');
 }catch(err){status('Export interrompu : '+err.message);if(recorder&&recorder.state!=='inactive')recorder.stop();}
 finally{video.pause();music.pause();pauseExtraTracks();if(stream)for(const track of stream.getTracks())if(track.kind==='video')track.stop();exporting=false;$('exportVideo').disabled=false;$('mode').textContent='PRÉVISUALISATION';await seek(0);renderInspector();}
};
document.addEventListener('keydown',e=>{
 if(exporting||e.repeat||e.defaultPrevented||e.target.closest('input,textarea,select,button,[contenteditable]')||document.querySelector('dialog[open]'))return;
 const key=e.key.toLowerCase(),mod=e.ctrlKey||e.metaKey;
 if(mod){if(key==='z'){e.preventDefault();$(e.shiftKey?'redo':'undo').click()}else if(key==='y'){e.preventDefault();$('redo').click()}return}
 if(e.altKey)return;
 if(e.code==='Space'){e.preventDefault();togglePlay()}
 else if(key==='arrowleft'||key==='arrowright'){e.preventDefault();seek(clock+(key==='arrowleft'?-1:1)*(e.shiftKey?1:1/30))}
 else if(key==='home'||key==='end'){e.preventDefault();seek(key==='home'?0:duration)}
 else if(key==='delete'){e.preventDefault();if(selection>=0)$('removeClip').click()}
 else if(key==='s'){e.preventDefault();if(clips.length)$('split').click()}
});
const shortcuts=document.createElement('details');shortcuts.innerHTML='<summary>Raccourcis montage</summary><p>Espace : lecture/pause · S : couper · Suppr : supprimer · ←/→ : image précédente/suivante à 30 i/s · Maj + ←/→ : 1 seconde · Home/End : début/fin · Ctrl+Z : annuler · Ctrl+Maj+Z : rétablir.</p>';document.querySelector('.timeline-actions').after(shortcuts);
window.addEventListener('beforeunload',()=>{assets.forEach(a=>URL.revokeObjectURL(a.url));audioAssets.forEach(a=>URL.revokeObjectURL(a.url));});
renderAssets();renderTimeline();renderInspector();renderAudio();historyButtons();updateLayout();updateClock();
