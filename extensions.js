// Script of extensions.html, kept in a file so that the security policy can allow scripts by origin only.
import {MOTION_ID,MOTION_IDS,MOTION_SCHEMA,EXTENSION_VERSIONS,validateMotionPack} from './motion-extension.js';
import {AUDIO_FADE_ID,AUDIO_FADE_SCHEMA,validateAudioFadePack} from './audio-fade-presets.js';
const APP="Monteur",ORIGIN="https://warlike-asset-stores.pages.dev",KEY='warlike.extensions.v1';
const ALLOWED={"monteur-export-presets":"warlike.monteur.export-presets.v1",...Object.fromEntries(MOTION_IDS.map(id=>[id,MOTION_SCHEMA])),[AUDIO_FADE_ID]:AUDIO_FADE_SCHEMA};
const $=id=>document.getElementById(id);const channel=new URLSearchParams(location.search).get('channel')||'';
function all(){try{const x=JSON.parse(localStorage.getItem(KEY)||'{}');return x&&typeof x==='object'&&!Array.isArray(x)?x:{}}catch{return {}}}
function save(value){localStorage.setItem(KEY,JSON.stringify(value));window.dispatchEvent(new Event('warlike:extensions-changed'))}
function render(){const list=$('list');list.replaceChildren();const records=all();const keys=Object.keys(records);if(!keys.length){$('status').textContent='Aucune extension installée.';return}$('status').textContent=keys.length+' extension(s) enregistrée(s).';for(const id of keys){const record=records[id],box=document.createElement('section');box.className='item';const name=document.createElement('h2');name.textContent=id;const meta=document.createElement('p');meta.textContent='Version '+record.version+' · '+record.schema+' · '+(record.enabled?'Activée':'Désactivée');const toggle=document.createElement('button');toggle.textContent=record.enabled?'Désactiver':'Activer';toggle.onclick=()=>{const entries=all();entries[id].enabled=!entries[id].enabled;save(entries);render()};const remove=document.createElement('button');remove.textContent='Supprimer';remove.style.marginLeft='8px';remove.onclick=()=>{const entries=all();delete entries[id];save(entries);render()};box.append(name,meta,toggle,remove);list.append(box)}}
function validate(data){
 if(data?.app!==APP||!Object.hasOwn(ALLOWED,data.id)||!EXTENSION_VERSIONS.includes(data.version))throw Error('Extension non autorisée pour '+APP);
 const payload=data.payload,expected=ALLOWED[data.id];if(!payload||typeof payload!=='object'||Array.isArray(payload)||payload.schema!==expected)throw Error('Schéma de préréglage invalide');
 const json=JSON.stringify(payload);if(json.length>65536)throw Error('Préréglage trop volumineux');
 if(MOTION_IDS.includes(data.id))validateMotionPack(payload);
 if(data.id===AUDIO_FADE_ID)validateAudioFadePack(payload);
 const array=[...MOTION_IDS,AUDIO_FADE_ID].includes(data.id)?payload.presets:data.id==='studio-mix-presets'?payload.presets:data.id==='node-compositing-kit'?payload.presets:data.id==='monteur-export-presets'?payload.profiles:payload.instruments;
 if(!Array.isArray(array)||!array.length||array.length>100)throw Error('Données du préréglage invalides');
 return {id:data.id,version:data.version,schema:expected,enabled:true,installedAt:new Date().toISOString(),data:payload};
}
function tell(data){if(window.opener&&channel)window.opener.postMessage({...data,channel},ORIGIN)}
window.addEventListener('message',e=>{if(e.origin!==ORIGIN||e.source!==window.opener||!channel||e.data?.channel!==channel)return;
 if(e.data.type==='warlike-extension-ping-v1'){tell({type:'warlike-extension-ready-v1'});return}
 if(e.data.type!=='warlike-extension-install-v1')return;
 try{const record=validate(e.data),entries=all();entries[record.id]=record;save(entries);render();$('status').textContent='✓ '+record.id+' installé dans WarLike '+APP;tell({type:'warlike-extension-installed-v1',ok:true})}catch(error){$('status').textContent=error.message;tell({type:'warlike-extension-installed-v1',ok:false,error:error.message})}
});
render();if(window.opener&&/^[a-f0-9]{32}$/.test(channel))tell({type:'warlike-extension-ready-v1'});
