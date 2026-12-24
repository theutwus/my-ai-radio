(()=>{'use strict';
const A=window.RadioManagement,D=window.RadioManagementDrive,el=id=>document.getElementById(id);
if(!el('direction-list'))return;
const drive=new D.ManagementDrive();
const clientId='763590372483-99cp4v4leou23ch54maa3qflb3rreatt.apps.googleusercontent.com';
let snapshot=null,doc=null,dict=null,current=null,pending=null,busy=false;
const status=(id,s)=>el(id).textContent=s;
function buttons(){
 const ready=!!snapshot&&!busy&&!pending;
 ['direction-new','direction-save','reading-save','reading-delete'].forEach(id=>el(id).disabled=!ready);
 el('direction-delete').disabled=!ready||!current;
 el('management-refresh').disabled=busy||!drive.token;
 el('management-connect').disabled=busy;
}
function fill(r){
 current=r?.id||null;el('direction-text').value=r?.text||'';el('direction-all').checked=!r||r.scope==='all';
 el('direction-section').value=r?.section||'all';el('direction-enabled').checked=r?.enabled!==false;
 document.querySelectorAll('#direction-targets input').forEach(x=>{x.checked=r?.program_ids?.includes(x.value)||false;x.disabled=el('direction-all').checked;});
 buttons();
}
function render(){
 const list=el('direction-list');list.replaceChildren();
 for(const r of doc.directions){const b=document.createElement('button');b.type='button';b.className='action ghost';
 b.textContent=(r.enabled?'有効':'無効')+' | '+(r.scope==='all'?'全番組':r.program_ids.join(' / '))+' | '+({all:'番組全体',opening:'冒頭',between:'曲間',closing:'締め',music:'選曲方針'}[r.section||'all'])+' | '+r.text;b.onclick=()=>fill(r);list.append(b);}
 if(!doc.directions.length){const p=document.createElement('p');p.textContent='登録済みの指示はありません。';list.append(p);}
 const readings=el('reading-list');readings.replaceChildren();
 for(const [term,v] of Object.entries(dict))for(const [scope,val] of Object.entries(typeof v==='string'?{all:v}:v)){
 const b=document.createElement('button');b.className='action ghost';b.type='button';b.textContent=term+' → '+val+' ('+scope+')';
 b.onclick=()=>{el('reading-term').value=term;el('reading-value').value=val;el('reading-scope').value=scope;};readings.append(b);}
}
function syncStatus(s){
 if(!pending)return;
 const result=s.receipts[pending.id];
 if(!result)return;
 status(pending.kind==='directions'?'direction-status':'reading-status',
 result==='applied'?'PCへの反映を確認しました。':result==='conflict'?'他の画面で更新されたため反映しませんでした。最新の設定を確認して再入力してください。':'入力内容を確認できませんでした。');
 pending=null;
 try{localStorage.removeItem('ai-radio-management-pending-v1');}catch{}
}
async function refresh(){
 if(busy)return;
 busy=true;buttons();
 try{const s=await drive.snapshot();snapshot=s;doc=s.settings.directions;dict=s.settings.readings;
 if(s.letters_url){try{localStorage.setItem(A.keys.letters,JSON.stringify(A.formURL(s.letters_url)));}catch{}}
 syncStatus(s);render();fill(null);
 status('management-status',pending?'PCの反映を待っています。「最新状態を取得」で確認できます。':'制作PCの設定を取得しました。');
 }catch(e){status('management-status',e.message);}
 finally{busy=false;buttons();}
}
try{pending=JSON.parse(localStorage.getItem('ai-radio-management-pending-v1')||'null');}catch{}
async function submit(kind,value){
 const key=kind==='directions'?'direction-status':'reading-status';
 if(busy||pending||!snapshot)return;
 busy=true;buttons();const id=crypto.randomUUID();
 pending={id,kind,value,base:{revisions:{...snapshot.revisions}}};
 try{
 localStorage.setItem('ai-radio-management-pending-v1',JSON.stringify(pending));
 await drive.submit(kind,value,snapshot,id);
 status(key,'変更を送信しました。制作PCでの反映を待っています。');
 }catch(e){status(key,e.message+'。再送信できます。');}
 finally{busy=false;buttons();}
}
el('management-retry').onclick=async()=>{
 if(!pending||!drive.token||busy)return;busy=true;buttons();
 try{await drive.snapshot();await drive.submit(pending.kind,pending.value,pending.base,pending.id);
 status('management-status','送信済みの変更を確認しました。PC同期を待ってください。');}
 catch(e){status('management-status',e.message);}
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
 void submit('readings',A.changeReading(dict,el('reading-term').value,deleting?null:el('reading-value').value,el('reading-scope').value));
 }catch(e){status('reading-status',e.message);}}
el('reading-save').onclick=()=>reading(false);el('reading-delete').onclick=()=>reading(true);
fill(null);
})();
