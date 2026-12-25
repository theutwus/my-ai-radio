(()=>{'use strict';
const A=window.RadioManagement,D=window.RadioManagementDrive,el=id=>document.getElementById(id);
if(!el('direction-list'))return;
const drive=new D.ManagementDrive();
const clientId='763590372483-99cp4v4leou23ch54maa3qflb3rreatt.apps.googleusercontent.com';
let snapshot=null,doc=null,dict=null,current=null,pending=null,busy=false,selectedExclusion=null,pendingState='unchecked';
const status=(id,s)=>el(id).textContent=s;
function buttons(){
 const ready=!!snapshot&&!busy&&!pending;
 ['direction-new','direction-save','reading-save','reading-delete'].forEach(id=>el(id).disabled=!ready);
 el('direction-delete').disabled=!ready||!current;
 el('management-refresh').disabled=busy||!drive.token;
 el('management-connect').disabled=busy;
 el('management-retry').disabled=busy||!drive.token||!pending||pendingState==='sent';
 const discard=el('management-discard-unsent');
 if(discard){discard.hidden=!(pending&&pendingState==='unsent');discard.disabled=busy||discard.hidden;}

 if(el('production-exclude')){el('production-exclude').disabled=!ready;el('production-exclusion-list').querySelectorAll('button').forEach(b=>b.disabled=!ready);}
}
function fill(r){
 current=r?.id||null;el('direction-text').value=r?.text||'';el('direction-all').checked=!r||r.scope==='all';
 el('direction-section').value=r?.section||'all';el('direction-enabled').checked=r?.enabled!==false;
 document.querySelectorAll('#direction-targets input').forEach(x=>{x.checked=r?.program_ids?.includes(x.value)||false;x.disabled=el('direction-all').checked;});
 buttons();
}
function render(){
 const list=el('direction-list');list.replaceChildren();
 for(const r of doc.directions.filter(row=>!row.exclusion)){const b=document.createElement('button');b.type='button';b.className='action ghost';
 b.textContent=(r.enabled?'有効':'無効')+' | '+(r.scope==='all'?'全番組':r.program_ids.join(' / '))+' | '+({all:'番組全体',opening:'冒頭',between:'曲間',closing:'締め',music:'選曲方針'}[r.section||'all'])+' | '+r.text;b.onclick=()=>fill(r);list.append(b);}
 if(!doc.directions.some(row=>!row.exclusion)){const p=document.createElement('p');p.textContent='登録済みの指示はありません。';list.append(p);}
 renderExclusions();
 renderPcMusic();
 const readings=el('reading-list');readings.replaceChildren();let count=0;
 const collator=new Intl.Collator('ja-JP',{numeric:true,sensitivity:'base'});
 const sortKey=([term,v])=>{
  const normalized=term.normalize('NFKC');
  if(/^[A-Za-z0-9]/.test(normalized))return [0,normalized];
  const reading=typeof v==='string'?v:(v.all||Object.values(v)[0]||term);
  return [1,String(reading).normalize('NFKC')];
 };
 const ordered=Object.entries(dict).sort((a,b)=>{
  const x=sortKey(a),y=sortKey(b);
  return x[0]-y[0]||collator.compare(x[1],y[1])||collator.compare(a[0],b[0]);
 });
 for(const [term,v] of ordered)for(const [scope,val] of Object.entries(typeof v==='string'?{all:v}:v)){
 const b=document.createElement('button');b.className='action ghost';b.type='button';b.textContent=term+' → '+val+' ('+(scope==='all'?'全番組':scope)+')';count++;
 b.onclick=()=>{el('reading-term').value=term;el('reading-value').value=val;el('reading-scope').value=scope;};readings.append(b);}
 status('reading-count','（'+count+'件）');
 status('reading-list-hint',count?'選択すると上の登録欄に読み込みます。':'登録済みの読み方はありません。');
}
const pendingKey='ai-radio-management-pending-v1';
function resultKey(p){return p.kind==='directions'?(p.exclusion&&el('production-exclusion-status')?'production-exclusion-status':'direction-status'):'reading-status';}
function clearPending(){
 // If clearing local storage fails, retain a recoverable marker. Drive UUID prevents duplicate sends.
 try{localStorage.removeItem(pendingKey);}catch{}
 pending=null;pendingState='unchecked';
}
function queueMessage(){
 if(!snapshot)return '';
 const n=snapshot.queuedIds?.length||0;
 let msg=n?'Driveに保存済み '+n+'件。次の制作開始前にPCへ反映されます。続けて登録できます。':'制作PCの設定を取得しました。';
 if(snapshot.queueConflicts||snapshot.queueDeferred)msg+=' 未反映の競合 '+(snapshot.queueConflicts||0)+'件、依存確認中 '+(snapshot.queueDeferred||0)+'件。';
 if(snapshot.receiptConflicts)msg+=' 反映できなかった過去の変更 '+snapshot.receiptConflicts+'件。最新内容を確認してください。';
 return msg;
}
function readPendingResult(s){
 if(!pending)return;
 const result=s.receipts[pending.id];
 if(result){status(resultKey(pending),result==='applied'?'PCへの反映を確認しました。':result==='conflict'?'他の更新と競合して反映しませんでした。現在の内容を確認し再入力してください。':'入力内容を確認できませんでした。');clearPending();return;}
 if(s.visibleIds?.includes(pending.id)){
  const accepted=s.queuedIds?.includes(pending.id);
  status(resultKey(pending),accepted?'Driveに保存済みです。続けて登録できます。':'Driveに保存済みですが競合または依存確認中です。最新の内容を確認してください。');
  clearPending();
 }
}
async function pendingStatus(){
 if(!pending){pendingState='unchecked';status('management-status',queueMessage());return;}
 pendingState='unchecked';
 try{
 const sent=await drive.operationExists(pending.id);
 pendingState=sent?'sent':'unsent';
 const label=pending.kind==='readings'?'読み方辞書':'制作指示';
 status('management-status',sent?'送信済みの'+label+'を確認しました。最新状態を取得してください。':'端末に未送信の'+label+'の変更が残っています。再送信するか、未送信の変更を取り消して新しい入力を保存してください。');
 }catch(e){status('management-status','未確認の変更の送信状況を確認できません：'+e.message+'。最新状態を取得してください。');}
}
async function refreshState(){
 const confirmed=await drive.snapshot();
 const s=await drive.queued(confirmed);
 snapshot=s;doc=s.settings.directions;dict=s.settings.readings;
 if(s.letters_url){try{localStorage.setItem(A.keys.letters,JSON.stringify(A.formURL(s.letters_url)));window.dispatchEvent(new Event('radio-letters-updated'));}catch{}}
 readPendingResult(s);render();
 await pendingStatus();
}
async function refresh(){
 if(busy)return;busy=true;buttons();
 try{await refreshState();}
 catch(e){snapshot=null;status('management-status',e.message);}
 finally{busy=false;buttons();}
}
try{pending=JSON.parse(localStorage.getItem(pendingKey)||'null');}catch{}
async function acknowledgeUpload(){
 const p=pending;
 if(!p)return;
 // The upload and owner check succeeded. Continue from the new revision immediately.
 if(snapshot&&snapshot.revisions[p.kind]===p.base.revisions[p.kind]){
  snapshot={...snapshot,settings:{...snapshot.settings,[p.kind]:p.value},
   revisions:{...snapshot.revisions,[p.kind]:p.id},queuedIds:[...(snapshot.queuedIds||[]),p.id],
   visibleIds:[...(snapshot.visibleIds||[]),p.id]};
  doc=snapshot.settings.directions;dict=snapshot.settings.readings;
  status(resultKey(p),'Driveに保存済みです。続けて登録できます。');clearPending();render();
  status('management-status',queueMessage());
 }else{await refreshState();}
}
async function submit(kind,value,exclusion=false){
 const key=kind==='directions'?(exclusion&&el('production-exclusion-status')?'production-exclusion-status':'direction-status'):'reading-status';
 if(busy||pending||!snapshot)return;
 busy=true;pendingState='unchecked';buttons();const id=crypto.randomUUID();
 pending={id,kind,value,exclusion,base:{revisions:{...snapshot.revisions},queuedIds:[...(snapshot.queuedIds||[])]}};
 try{
 try{localStorage.setItem(pendingKey,JSON.stringify(pending));}catch(e){pending=null;throw Error('端末に変更を保存できないため、送信しませんでした');}
 await drive.submit(kind,value,pending.base,id);
 await acknowledgeUpload();
 }catch(e){status(key,e.message+(pending?'。再送信できます。':''));if(pending){try{await refreshState();}catch{await pendingStatus();}}}
 finally{busy=false;buttons();}
}
el('management-retry').onclick=async()=>{
 if(!pending||!drive.token||busy)return;busy=true;buttons();
 try{await refreshState();
 if(pending){await drive.submit(pending.kind,pending.value,pending.base,pending.id);await acknowledgeUpload();}
 }catch(e){status('management-status',e.message);if(pending)await pendingStatus();}
 finally{busy=false;buttons();}
};
el('management-discard-unsent').onclick=async()=>{
 if(!pending||busy||pendingState!=='unsent')return;
 if(!confirm('端末に残っている前回の未送信変更を取り消しますか？ 現在入力中の内容はそのまま残ります。'))return;
 busy=true;buttons();
 try{
 await refreshState();
 if(!pending)return;
 if(await drive.operationExists(pending.id)){pendingState='sent';status('management-status','送信済みのため取り消しませんでした。最新状態を取得してください。');return;}
 localStorage.removeItem(pendingKey);pending=null;pendingState='unchecked';
 status('management-status','前回の未送信変更を取り消しました。現在の入力を保存できます。');
 }catch(e){status('management-status',e.message);}
 finally{busy=false;buttons();}
};
el('management-connect').onclick=()=>{
 if(!window.google?.accounts?.oauth2){status('management-status','Google認証の準備ができていません。');return;}
 const token=google.accounts.oauth2.initTokenClient({client_id:clientId,scope:D.scope,include_granted_scopes:false,
 callback:async r=>{try{drive.setToken(r);await refresh();}catch(e){status('management-status',e.message);}},
 error_callback:()=>status('management-status','認証を完了できませんでした。')});
 token.requestAccessToken({prompt:'select_account',include_granted_scopes:false});
};
el('management-refresh').onclick=refresh;
el('direction-all').onchange=()=>document.querySelectorAll('#direction-targets input').forEach(x=>x.disabled=el('direction-all').checked);
el('direction-new').onclick=()=>fill(null);
el('direction-save').onclick=()=>{try{
 const val=A.saveDirection(doc,{id:current,text:el('direction-text').value,scope:el('direction-all').checked?'all':'programs',
 program_ids:Array.from(document.querySelectorAll('#direction-targets input:checked'),x=>x.value),section:el('direction-section').value,enabled:el('direction-enabled').checked},new Date().toISOString(),crypto.randomUUID());
 void submit('directions',val);
 }catch(e){status('direction-status',e.message);}};
el('direction-delete').onclick=()=>{if(current&&confirm('選択した制作指示を削除しますか？'))void submit('directions',A.deleteDirection(doc,current));};
function reading(deleting){try{
 if(deleting&&!confirm('選択した読み方を削除しますか？'))return;
 const value=A.changeReading(dict,el('reading-term').value,deleting?null:el('reading-value').value,el('reading-scope').value);
 if(value===dict){status('reading-status',deleting?'対象の読み方は登録されていません。':'同じ読み方が登録済みです。変更はありません。');return;}
 void submit('readings',value);
 }catch(e){status('reading-status',e.message);}}
el('reading-save').onclick=()=>reading(false);el('reading-delete').onclick=()=>reading(true);
function renderPcMusic(){
 const list=el('pc-music-results');
 if(!list)return;
 const catalog=Array.isArray(snapshot?.music_catalog)?snapshot.music_catalog:[];
 const term=el('pc-music-search').value.trim().toLocaleLowerCase();
 const tracks=catalog.filter(t=>t&&typeof t.file_name==='string'&&typeof t.id==='string'&&[t.file_name,t.title,t.artist,t.album].join(' ').toLocaleLowerCase().includes(term));
 list.replaceChildren();
 el('pc-music-count').textContent=catalog.length?tracks.length+'曲（先頭100件・検索で絞り込み）':'制作PCから楽曲一覧が同期されると表示されます。';
 for(const t of tracks.slice(0,100)){
  const li=document.createElement('li'),name=document.createElement('span'),b=document.createElement('button');
  name.className='track-name';name.textContent=(t.title||t.file_name)+(t.artist?' / '+t.artist:'');
  const detail=document.createElement('small');detail.textContent=t.file_name+(t.album?' · '+t.album:'');name.append(detail);
  b.type='button';b.textContent='この曲の制作除外';b.onclick=()=>window.dispatchEvent(new CustomEvent('radio-choose-exclusion',{detail:{name:t.file_name,id:t.id,title:t.title||t.file_name}}));
  li.append(name,b);list.append(li);
 }
}
function fillExclusion(row){
 if(!el('production-file'))return;
 selectedExclusion=row?.exclusion||null;
 el('production-file').value=selectedExclusion?.file_name||'';
 el('production-track-name').textContent=selectedExclusion?'登録内容を編集できます。':'Driveに未登録の曲は正確なファイル名を入力してください。';
 el('production-all').checked=!row||row.scope==='all';
 document.querySelectorAll('#production-targets input').forEach(x=>{x.checked=row?.program_ids?.includes(x.value)||false;x.disabled=el('production-all').checked;});
}
function renderExclusions(){
 const list=el('production-exclusion-list');
 if(!list||!doc)return;
 list.replaceChildren();
 for(const r of A.exclusionRows(doc)){
  const article=document.createElement('article'),label=document.createElement('span'),edit=document.createElement('button'),remove=document.createElement('button');
  label.textContent=r.exclusion.file_name+' ｜ '+(r.scope==='all'?'全番組':r.program_ids.join(' / '));
  edit.type=remove.type='button';edit.className=remove.className='action ghost';edit.textContent='対象番組変更';remove.textContent='除外解除';
  edit.onclick=()=>fillExclusion(r);
  remove.onclick=()=>{if(confirm('この曲の制作除外を解除しますか？'))void submit('directions',A.deleteDirection(doc,r.id),true);};
  article.append(label,edit,remove);list.append(article);
 }
 if(!A.exclusionRows(doc).length){const p=document.createElement('p');p.textContent='登録済みの曲除外はありません。';list.append(p);}
}
if(el('production-exclude')){
 el('pc-music-search').addEventListener('input',renderPcMusic);
 el('production-all').onchange=()=>document.querySelectorAll('#production-targets input').forEach(x=>x.disabled=el('production-all').checked);
 el('production-new').onclick=()=>fillExclusion(null);
 el('production-file').oninput=()=>{if(selectedExclusion?.file_name!==el('production-file').value)selectedExclusion=null;};
 el('production-exclude').onclick=()=>{try{
  const filename=el('production-file').value;
  const val=A.saveExclusion(doc,{file_name:filename,drive_id:selectedExclusion?.file_name===filename?selectedExclusion.drive_id:undefined,scope:el('production-all').checked?'all':'programs',
    program_ids:Array.from(document.querySelectorAll('#production-targets input:checked'),x=>x.value)},new Date().toISOString(),crypto.randomUUID());
  void submit('directions',val,true);
 }catch(e){status('production-exclusion-status',e.message);}};
 window.addEventListener('radio-choose-exclusion',e=>{
  const track=e.detail;
  if(!track?.name)return;
  const existing=doc&&A.exclusionRows(doc).find(r=>r.exclusion.drive_id===track.id||r.exclusion.file_name===track.name);
  fillExclusion(existing||null);selectedExclusion={file_name:track.name,drive_id:track.id};
  el('production-file').value=track.name;
  el('production-track-name').textContent='選択中：'+track.title;
  if(!snapshot)status('production-exclusion-status','先に制作管理へ接続してください。');
  el('production-file').scrollIntoView({block:'nearest'});
 });
}
fill(null);
})();
