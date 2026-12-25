(function(root,factory){
 const api=factory(); if(typeof module!=='undefined'&&module.exports)module.exports=api;
 if(root)root.RadioManagementDrive=api;
})(typeof window!=='undefined'?window:null,function(){
 'use strict';
 const scope='https://www.googleapis.com/auth/drive.file';
 const api='https://www.googleapis.com/drive/v3';
 const folderName='AI-Radio-Management';
 const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_-]{8,200}$/.test(id);
 const uuid=id=>typeof id==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
 // Project the confirmed snapshot plus Drive-persisted, unreceived operations.
 // The PC applies the same revision chain; a competing branch never overwrites the accepted branch.
 function projectQueued(snapshot,operations){
  const view={...snapshot,settings:{...snapshot.settings},revisions:{...snapshot.revisions},queuedIds:[],visibleIds:[],queueConflicts:0,queueDeferred:0};
  const received={...snapshot.receipts};let remaining=[];
  for(const op of operations){
   if(!uuid(op?.id)||received[op.id])continue;
   view.visibleIds.push(op.id);remaining.push(op);
  }
  while(remaining.length){
   const deferred=[];
   for(const op of remaining){
    const k=op.kind,dep=op.schema_version===2?op.depends_on:null;
    if(![1,2].includes(op.schema_version)||!['directions','readings'].includes(k)||
      (dep!=null&&(!uuid(dep)||dep!==op.base_revision||dep===op.id))||
      !op.value||typeof op.value!=='object'||Array.isArray(op.value)||
      (k==='directions'&&(op.value.schema_version!==1||!Array.isArray(op.value.directions)))){
     received[op.id]='invalid';view.queueConflicts++;continue;
    }
    if(dep!=null&&!received[dep]&&dep!==view.revisions[k]){deferred.push(op);continue;}
    if(op.base_revision!==view.revisions[k]){received[op.id]='conflict';view.queueConflicts++;continue;}
    view.settings[k]=op.value;view.revisions[k]=op.id;
    view.queuedIds.push(op.id);received[op.id]='applied';
   }
   if(deferred.length===remaining.length){view.queueDeferred=deferred.length;break;}
   remaining=deferred;
  }
  view.receiptConflicts=Object.values(snapshot.receipts).filter(x=>x==='conflict'||x==='invalid').length;
  return view;
 }
 class ManagementDrive{
  constructor(fetcher=(...args)=>fetch(...args)){this.fetch=fetcher;this.token='';this.expires=0;this.folder='';}
  setToken(response){
   if(!response?.access_token||new Set(String(response.scope||'').split(/\s+/).filter(Boolean)).size!==1||response.scope.trim()!==scope)
    throw Error('制作管理専用の権限を確認できません。');
   this.token=response.access_token;this.expires=Date.now()+Number(response.expires_in)*1000;
  }
  async request(url,options={}){
   if(!this.token||Date.now()>=this.expires)throw Error('制作管理に再接続してください。');
   const r=await this.fetch(url,{...options,headers:{Authorization:'Bearer '+this.token,...options.headers},cache:'no-store'});
   if(!r.ok)throw Error('制作管理の通信エラー（HTTP '+r.status+'）');
   return r.json();
  }
  async list(q){
   let pageToken,all=[];
   do{
    const params=new URLSearchParams({q,fields:'nextPageToken,files(id,name,mimeType,ownedByMe,createdTime)',pageSize:'100',orderBy:'createdTime'});
    if(pageToken)params.set('pageToken',pageToken);
    const page=await this.request(api+'/files?'+params);
    all.push(...page.files); pageToken=page.nextPageToken;
   }while(pageToken);
   return all;
  }
  async privateFile(file){
   if(!validId(file.id)||file.ownedByMe!==true)throw Error('本人所有の制作管理ファイルを確認できません。');
   const p=await this.request(api+'/files/'+file.id+'/permissions?fields=nextPageToken,permissions(type,role)');
   if(p.nextPageToken||p.permissions?.length!==1||p.permissions[0].type!=='user'||p.permissions[0].role!=='owner')
    throw Error('本人だけが利用できる制作管理ファイルではありません。');
  }
  async snapshot(){
   const folders=await this.list("trashed=false and mimeType='application/vnd.google-apps.folder' and name='"+folderName+"'");
   if(folders.length!==1)throw Error('制作PCによる管理フォルダの準備を待ってください。');
   await this.privateFile(folders[0]);this.folder=folders[0].id;
   const files=await this.list("trashed=false and '"+this.folder+"' in parents and name='management-state.json'");
   if(files.length!==1)throw Error('制作PCからの設定同期を待ってください。');
   await this.privateFile(files[0]);
   const d=await this.request(api+'/files/'+files[0].id+'?alt=media');
   if(d.schema_version!==1||!d.settings||!d.revisions||!uuid(d.revisions.directions)||!uuid(d.revisions.readings)||!d.receipts)
    throw Error('制作管理データの形式が正しくありません。');
   return d;
  }
  async queued(snapshot){
   const entries=await this.list("trashed=false and '"+this.folder+"' in parents and name contains 'operation-'");
   const operations=[];
   for(const file of entries){
    const match=/^operation-([a-f0-9-]+)\.json$/.exec(file.name);
    if(!match||!uuid(match[1])||snapshot.receipts[match[1]]||file.mimeType!=='application/json')continue;
    await this.privateFile(file);
    const op=await this.request(api+'/files/'+file.id+'?alt=media');
    if(op?.id===match[1])operations.push(op);
   }
   return projectQueued(snapshot,operations);
  }
  async operationExists(id){
   if(!validId(this.folder)||!uuid(id))throw Error('未確認操作のIDを確認できません。');
   const name='operation-'+id+'.json';
   const existing=await this.list("trashed=false and '"+this.folder+"' in parents and name='"+name+"'");
   if(existing.length>1)throw Error('同じ操作が重複しています。');
   if(existing.length)await this.privateFile(existing[0]);
   return existing.length===1;
  }
  async submit(kind,value,snapshot,id){
   if(!validId(this.folder)||!uuid(id)||!['directions','readings'].includes(kind)||!uuid(snapshot.revisions[kind]))
    throw Error('先に制作管理の最新設定を取得してください。');
   const name='operation-'+id+'.json';
   const existing=await this.list("trashed=false and '"+this.folder+"' in parents and name='"+name+"'");
   if(existing.length){
    if(existing.length!==1)throw Error('同じ操作が重複しています。');
    await this.privateFile(existing[0]);return id;
   }
   const base_revision=snapshot.revisions[kind];
   const request={schema_version:2,id,kind,value,base_revision,depends_on:snapshot.queuedIds?.includes(base_revision)?base_revision:null};
   const boundary='radio_'+id.replaceAll('-','');
   const body=['--'+boundary,'Content-Type: application/json; charset=UTF-8','',JSON.stringify({name,mimeType:'application/json',parents:[this.folder]}),
       '--'+boundary,'Content-Type: application/json; charset=UTF-8','',JSON.stringify(request),'--'+boundary+'--',''].join('\r\n');
   const f=await this.request('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,ownedByMe',{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body});
   await this.privateFile(f);
   return id;
  }
 }
 return {scope,ManagementDrive,projectQueued};
});
