/* Drive client: Drive API v3 + short-lived in-memory OAuth token. No private credentials in this file. */
(function(global) {
  'use strict';
  const API = 'https://www.googleapis.com/drive/v3/files';
  const FOLDER_MIME = 'application/vnd.google-apps.folder';
  const AUDIO_EXT = /\.(mp3|m4a|aac|flac|wav|aif|aiff|ogg|oga|opus)$/i;
  const MAX_DEPTH = 24;
  const MAX_FOLDERS = 3000;
  const MAX_TRACKS = 12000;
  const MAX_BLOB_BYTES = 128 * 1024 * 1024;
  const DOWNLOAD_TIMEOUT_MS = 90000;
  const FILE_ID = /^[\w-]{8,200}$/;
  const MAX_MANIFEST_BYTES=64*1024;
  const MIME_BY_EXT = {mp3:'audio/mpeg',m4a:'audio/mp4',aac:'audio/aac',flac:'audio/flac',wav:'audio/wav',aif:'audio/aiff',aiff:'audio/aiff',ogg:'audio/ogg',oga:'audio/ogg',opus:'audio/ogg'};
  let token = '';
  let expiry = 0;
  function setToken(value, seconds) {
    token = String(value || '');
    expiry = token ? Date.now() + Math.max(0,Number(seconds || 3600) - 60)*1000 : 0;
  }
  function clearToken() { token=''; expiry=0; }
  function hasToken(){return Boolean(token) && Date.now() < expiry;}
  function driveError(code, message) { return Object.assign(new Error(message), {code}); }
  function getToken(){
    if(!token)throw driveError('auth_missing','Googleに未接続です。「Googleに接続」を押してください。');
    if(!hasToken())throw driveError('auth_expired','Google接続の有効期限が切れました。「Googleに接続」で再認証してください。');
    return token;
  }
  function fileMime(file) {const ext=(file.name.split('.').pop() || '').toLowerCase();return MIME_BY_EXT[ext] || (file.mimeType && file.mimeType.startsWith('audio/') ? file.mimeType : 'application/octet-stream');}
  function isAudio(file) {return file.mimeType?.startsWith('audio/') || AUDIO_EXT.test(file.name);}
  function escapeQuery(value){return String(value).replace(/\\/g,'\\\\').replace(/'/g,"\\'");}
  async function api(url, options={}){
    const authorization=getToken();
    let response;
    try{
      response=await fetch(url,{method:'GET',...options,cache:'no-store',headers:{Authorization:`Bearer ${authorization}`,...(options.headers||{})}});
    }catch(error){throw transportError(error,options.signal);}
    if(response.status===401){
      if(token===authorization)expiry=0;
      throw driveError('http_401','Googleの認証が失効しました（401）。「Googleに接続」で再認証してください。');
    }
    if(response.status===403)throw driveError('http_403','Driveでアクセスが拒否されました（403）。ファイルのアクセス権、ダウンロード制限、APIの利用上限を確認してください。');
    if(!response.ok)throw driveError('drive_http',`Drive APIがエラーを返しました（HTTP ${response.status}）。`);
    return response;
  }
  function transportError(error,signal){
    if(signal?.aborted && signal.reason?.code)return signal.reason;
    if(signal?.aborted || error?.name==='AbortError')return driveError('cancelled','取得を中断しました。');
    return driveError('network','Driveとの通信に失敗しました。ネット接続を確認してください。');
  }
  async function list(query){
    const all=[];
    let pageToken='';
    do {
      const url=new URL(API);
      url.searchParams.set('q',query);
      url.searchParams.set('fields','nextPageToken,files(id,name,mimeType,size,modifiedTime,description,capabilities(canDownload)),incompleteSearch');
      url.searchParams.set('pageSize','1000');
      if(pageToken)url.searchParams.set('pageToken',pageToken);
      const data=await (await api(url.toString())).json();
      if(data.incompleteSearch) throw new Error('Google Driveの検索結果が不完全でした。再実行してください。');
      all.push(...(data.files||[]));
      pageToken=data.nextPageToken||'';
    }while(pageToken);
    return all;
  }
  async function findFoldersByName(name) {
    const result=await list(`name = '${escapeQuery(name)}' and mimeType = '${FOLDER_MIME}' and trashed = false`);
    return result.sort((a,b)=>a.name.localeCompare(b.name,'ja'));
  }
  async function scan(rootId,{onProgress}={}){
    if(!/^[\w-]{8,200}$/.test(rootId))throw new Error('フォルダIDが正しくありません。');
    const root=new URL(`${API}/${encodeURIComponent(rootId)}`);
    root.searchParams.set('fields','id,name,mimeType,trashed');
    const info=await (await api(root.toString())).json();
    if(info.mimeType!==FOLDER_MIME || info.trashed)throw new Error('指定したIDは利用可能なフォルダではありません。');
    const folders=[{id:rootId,path:info.name,depth:0}];
    const visited=new Set();
    const tracks=[];
    let skipped=0;
    while(folders.length) {
      const folder=folders.shift();
      if(visited.has(folder.id))continue;
      visited.add(folder.id);
      if(visited.size>MAX_FOLDERS)throw new Error(`フォルダが${MAX_FOLDERS}件を超えたので中断しました。`);
      const items=await list(`'${escapeQuery(folder.id)}' in parents and trashed = false`);
      for(const f of items) {
        if(f.mimeType===FOLDER_MIME){
          if(folder.depth>=MAX_DEPTH){skipped++;continue;}
          folders.push({id:f.id,path:`${folder.path}/${f.name}`,depth:folder.depth+1});
        }else if(isAudio(f)){
          if(tracks.length>=MAX_TRACKS)throw new Error(`音声ファイルが${MAX_TRACKS}件を超えたので中断しました。`);
          if(f.capabilities && f.capabilities.canDownload===false){skipped++;continue;}
          tracks.push({id:f.id,title:f.name.replace(/\.[^.]+$/,''),name:f.name,path:folder.path,kind:`Googleドライブ · ${folder.path}`,size:Number(f.size||0),mimeType:fileMime(f),modifiedTime:f.modifiedTime||'',source:'drive'});
        } else {skipped++;}
      }
      onProgress?.({folders:visited.size,tracks:tracks.length,remaining:folders.length});
    }
    tracks.sort((a,b)=>`${a.path}/${a.name}`.localeCompare(`${b.path}/${b.name}`,'ja'));
    return {tracks,folders:visited.size,skipped,rootName:info.name};
  }
  function extractFileId(input){
    const value=String(input||'').trim();
    if(FILE_ID.test(value))return value;
    try{
      const url=new URL(value);
      if(url.origin!=='https://drive.google.com')return '';
      const id=url.pathname.match(/^\/file\/d\/([\w-]+)(?:\/|$)/)?.[1] ||
        (url.pathname==='/open' ? url.searchParams.get('id') : '');
      return id && FILE_ID.test(id) ? id : '';
    }catch{return '';}
  }
  async function audioFile(id,{signal}={}){
    if(!FILE_ID.test(id))throw driveError('invalid_audio','DriveファイルのURLまたはIDを確認してください。');
    const url=new URL(`${API}/${encodeURIComponent(id)}`);
    url.searchParams.set('fields','name,mimeType,size,trashed,capabilities(canDownload)');
    const file=await withTimeout(signal,async requestSignal=>{
      const response=await api(url.toString(),{signal:requestSignal});
      try{return await response.json();}
      catch(error){
        if(error.name==='SyntaxError')throw driveError('drive_response','Driveから正しいファイル情報を取得できませんでした。');
        throw transportError(error,requestSignal);
      }
    });
    if(file.trashed || !file.name || !isAudio(file))throw driveError('invalid_audio','指定したファイルは利用可能な音声ファイルではありません。');
    if(file.capabilities?.canDownload===false)throw driveError('http_403','指定したファイルのダウンロードが許可されていません。');
    return {id,name:file.name,size:Number(file.size)||0,mimeType:fileMime(file),source:'drive'};
  }
  async function listEpisodeFiles(folderId,{signal}={}){
    if(!FILE_ID.test(folderId))throw driveError('invalid_folder','番組フォルダのURLを確認してください。');
    return withTimeout(signal,async requestSignal=>{
      const url=new URL(API);
      url.searchParams.set('q',`'${escapeQuery(folderId)}' in parents and trashed = false and name contains '.json'`);
      url.searchParams.set('fields','nextPageToken,incompleteSearch,files(id,name,size,capabilities(canDownload))');
      url.searchParams.set('orderBy','modifiedTime desc');
      url.searchParams.set('pageSize','30');
      const response=await api(url.toString(),{signal:requestSignal});
      let result;
      try{result=await response.json();}
      catch(error){
        if(error.name==='SyntaxError')throw driveError('drive_response','Driveから正しい番組一覧を取得できませんでした。');
        throw transportError(error,requestSignal);
      }
      if(result?.incompleteSearch||!Array.isArray(result?.files))throw driveError('drive_response','Driveの番組検索結果が不完全です。再試行してください。');
      return {files:result.files.filter(file=>typeof file?.id==='string' && FILE_ID.test(file.id) && /\.json$/i.test(file.name) &&
        file.capabilities?.canDownload!==false && Number(file.size||0)<=MAX_MANIFEST_BYTES),
        limited:Boolean(result.nextPageToken)};
    });
  }
  async function readEpisodeFile(id,{signal}={}){
    if(!FILE_ID.test(id))throw driveError('invalid_file','番組ファイルを読み込めません。');
    return withTimeout(signal,async requestSignal=>{
      const response=await api(`${API}/${encodeURIComponent(id)}?alt=media`,{signal:requestSignal});
      if(Number(response.headers.get('content-length'))>MAX_MANIFEST_BYTES){
        void response.body?.cancel().catch(()=>{});
        throw driveError('audio_size','番組ファイルが64 KiBを超えています。');
      }
      let bytes;
      try{bytes=await readBoundedMedia(response,MAX_MANIFEST_BYTES);}
      catch(error){
        if(error.code==='audio_size')throw driveError('audio_size','番組ファイルが64 KiBを超えています。');
        if(error.code==='drive_response')throw error;
        throw transportError(error,requestSignal);
      }
      try{return JSON.parse((await bytes.text()).replace(/^\uFEFF/,''));}
      catch{throw driveError('invalid_manifest','番組ファイルのJSONを読み込めません。');}
    });
  }
  async function download(track,{signal,maxBytes}={}){
    const limit=Math.min(maxBytes??MAX_BLOB_BYTES,MAX_BLOB_BYTES);
    if(limit<=0 || track.size>limit)throw driveError('audio_size','音声ファイルが取得上限を超えています。');
    return withTimeout(signal,requestSignal=>downloadMedia(track,requestSignal,limit,maxBytes!==undefined));
  }
  async function withTimeout(signal,request){
    const controller=new AbortController();
    const cancel=()=>controller.abort(driveError('cancelled','取得を中断しました。'));
    if(signal?.aborted)cancel();
    else signal?.addEventListener('abort',cancel,{once:true});
    const timer=setTimeout(()=>controller.abort(driveError('timeout','Driveからの取得がタイムアウトしました。')),DOWNLOAD_TIMEOUT_MS);
    try{
      const result=await request(controller.signal);
      if(controller.signal.aborted)throw transportError(null,controller.signal);
      return result;
    }
    finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
  }
  async function downloadMedia(track,signal,limit,bounded){
    const url=`${API}/${encodeURIComponent(track.id)}?alt=media`;
    const res=await api(url,{signal});
    const length=Number(res.headers.get('content-length')||0);
    if(length>limit){void res.body?.cancel().catch(()=>{});throw driveError('audio_size','音声ファイルが取得上限を超えています。');}
    // 0.2.0 compatible mode fetches the whole selected file, not byte-range playback.
    let blob;
    try{blob=bounded?await readBoundedMedia(res,limit):await res.blob();}
    catch(error){if(error.code==='audio_size'||error.code==='drive_response')throw error;throw transportError(error,signal);}
    if(signal.aborted)throw transportError(null,signal);
    if(blob.size>limit)throw driveError('audio_size','音声ファイルが取得上限を超えています。');
    if(blob.size===0 || /^(?:text\/|application\/(?:json|xml|vnd\.google-apps))/i.test(blob.type)){
      throw driveError('invalid_audio','取得したファイルは空か、音声として再生できない形式です。');
    }
    return new Blob([blob],{type:track.mimeType||blob.type||'application/octet-stream'});
  }
  async function readBoundedMedia(response,limit){
    const reader=response.body?.getReader();
    if(!reader)throw driveError('drive_response','このブラウザーでは容量を確認しながら取得できません。');
    const chunks=[];
    let size=0;
    try{
      while(true){
        const {done,value}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>limit){
          void reader.cancel().catch(()=>{});
          throw driveError('audio_size','音声ファイルが取得上限を超えています。');
        }
        chunks.push(value);
      }
      return new Blob(chunks,{type:response.headers.get('content-type')||''});
    }finally{reader.releaseLock();}
  }
  function extractFolderId(input){
    const s=String(input||'').trim();
    if(!s)return '';
    const match=s.match(/\/folders\/([\w-]+)/);
    if(match)return match[1];
    return /^[\w-]{8,200}$/.test(s)?s:'';
  }
  global.RadioDrive={setToken,clearToken,hasToken,getToken,findFoldersByName,scan,download,audioFile,
    listEpisodeFiles,readEpisodeFile,extractFileId,extractFolderId,MAX_BLOB_BYTES};
})(window);
