const workspace=document.querySelector('.workspace'),center=document.querySelector('.center');
const desktop=matchMedia('(min-width:1151px) and (min-height:650px)');
const defaults={left:220,right:280,timeline:40};let state={...defaults};
try{const s=JSON.parse(localStorage.getItem('warlike.monteur.layout.v1')||'{}');for(const k of Object.keys(defaults))if(Number.isFinite(s[k]))state[k]=s[k]}catch{}
function clamp(v,a,b){return Math.max(a,Math.min(b,v))}
function apply(){const w=workspace.clientWidth;state.left=clamp(state.left,160,Math.min(380,w*.28));state.right=clamp(state.right,210,Math.min(420,w*.32));state.timeline=clamp(state.timeline,30,65);workspace.style.setProperty('--editor-left',state.left+'px');workspace.style.setProperty('--editor-right',state.right+'px');center.style.setProperty('--editor-timeline',state.timeline+'%');for(const [k,b] of handles)b.setAttribute('aria-valuenow',String(Math.round(state[k])))}
function save(){try{localStorage.setItem('warlike.monteur.layout.v1',JSON.stringify(state))}catch{}}
const handles=new Map();
for(const [key,parent,before,orientation,label] of [['left',workspace,center,'vertical','Largeur médias'],['right',workspace,document.querySelector('.inspector'),'vertical','Largeur inspecteur'],['timeline',center,document.querySelector('.timeline'),'horizontal','Hauteur timeline']]){
 const b=document.createElement('div');b.className='editor-splitter splitter-'+key;b.tabIndex=0;b.setAttribute('role','separator');b.setAttribute('aria-label',label);b.setAttribute('aria-orientation',orientation);b.setAttribute('aria-valuemin',String(key==='timeline'?30:key==='left'?160:210));b.setAttribute('aria-valuemax',String(key==='timeline'?65:key==='left'?380:420));parent.insertBefore(b,before);handles.set(key,b);
 let drag=null;const sign=key==='left'?1:-1;
 b.addEventListener('pointerdown',e=>{if(!desktop.matches||e.button!==0)return;drag={id:e.pointerId,x:e.clientX,y:e.clientY,value:state[key]};b.setPointerCapture(e.pointerId);e.preventDefault()});
 b.addEventListener('pointermove',e=>{if(!drag||drag.id!==e.pointerId)return;state[key]=drag.value+(key==='timeline'?(drag.y-e.clientY)/Math.max(1,center.clientHeight)*100:(e.clientX-drag.x)*sign);apply()});
 for(const name of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(name,()=>{if(drag){drag=null;save()}});
 b.addEventListener('keydown',e=>{const keys=key==='timeline'?['ArrowUp','ArrowDown']:['ArrowRight','ArrowLeft'];if(!keys.includes(e.key))return;e.preventDefault();state[key]+=(e.key===keys[0]?1:-1)*(key==='timeline'?3:12)*(key==='right'?-1:1);apply();save()});
 b.addEventListener('dblclick',()=>{state[key]=defaults[key];apply();save()});
}
new ResizeObserver(()=>{if(desktop.matches)apply()}).observe(workspace);if(desktop.matches)apply();
