(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const audio = el('player');
  const drive = window.RadioDrive;
  const metadata = window.RadioMetadata;
  const episodes = window.RadioEpisodes;
  let musicRecords = new Map();
  let exclusions = new Set();
  let catalogRootId = '';
  let scannedLibraryId='';
  let libraryScannedAt='';
  let episodeScan=null;
  let batchLoading=false;
  let episodeEntries=[];
  let episodeTitle='';
  let metaJobs = new Set();
  const samples = [
    {title:'オープニング（テスト）',kind:'AIトーク相当・短いテスト信号',url:'audio/01-opening.wav',source:'sample'},
    {title:'楽曲枠（テスト）',kind:'音楽相当・短いテスト信号',url:'audio/02-music.wav',source:'sample'},
    {title:'エンディング（テスト）',kind:'AIトーク相当・短いテスト信号',url:'audio/03-ending.wav',source:'sample'}
  ];
  const lines = [];
  const savedClientIdKey = 'ai-radio-oauth-client-id-v1';
  const savedFolderKey = 'ai-radio-folder-id-v1';
  const savedTalkKey = 'ai-radio-test-talk-v1';
  const PROGRAM_MAX_BYTES=64*1024*1024;
  let queue=samples.map(item=>({...item}));
  let driveTracks=[];
  let activeSource='sample';
  let index=0;
  let localUrls=[];
  let playingIntent=false;
  let loading=false;
  let serial=0;
  let lastProgress=-1;
  let positionEditorId=null;
  let trackWindow=null;
  let oauthClient=null;
  let initialOAuthId='';
  let cached=new Map();
  let inFlight=new Map();
  let cacheEpoch=0;
  let driveSession=0;
  let programPreparation=null;
  let programDownload=null;
  let keepProgramCache=false;
  let lastPlaybackMode='compatible';
  let rangeFallbackUsed=false;
  let rangeFallbackScheduled=false;
  let rangeDiagnostics=[];

  function log(s){
    const ts=new Date().toLocaleTimeString('ja-JP',{hour12:false});
    lines.push(`[${ts}] ${s}`);
    if(lines.length>250)lines.shift();
    el('log').textContent=lines.slice(-90).join('\n');
    el('log').scrollTop=el('log').scrollHeight;
  }
  function fmt(t){if(!Number.isFinite(t)||t<0)return '0:00'; const n=Math.floor(t);return `${Math.floor(n/60)}:${String(n%60).padStart(2,'0')}`;}
  function setMessage(msg,isError=false){el('drive-message').textContent=msg;el('drive-message').classList.toggle('error',isError);const auth=el('drive-auth-message');if(auth){auth.textContent=msg;auth.classList.toggle('error',isError);}}
  function showConnected(connected){
    el('drive-status').textContent=connected?'接続済み（読み取り専用）':'未接続';
    el('disconnect').disabled=!connected;
    el('scan-drive').disabled=!connected;
  }
  function safeGetStorage(key){try{return localStorage.getItem(key)||'';}catch{return '';}}
  function safeSetStorage(key,value){try{localStorage.setItem(key,value);}catch{}}
  function restoreTestTalk(){
    const saved=safeGetStorage(savedTalkKey);
    if(!saved)return;
    let ids;
    try{ids=JSON.parse(saved);}catch{return;}
    if(!Array.isArray(ids)||ids.length!==2||ids.some(id=>typeof id!=='string'||!/^[\w-]{8,200}$/.test(id)))return;
    el('program-opening').value=`https://drive.google.com/file/d/${ids[0]}/view`;
    el('program-ending').value=`https://drive.google.com/file/d/${ids[1]}/view`;
    el('program-save-status').textContent='このブラウザーに保存したトークを読み込みました。';
  }
  function saveTestTalk(){
    const ids=['program-opening','program-ending'].map(id=>drive.extractFileId(el(id).value));
    const status=el('program-save-status');
    if(ids.some(id=>!id)){
      status.textContent='保存するには、冒頭・末尾の両方にDriveファイルのURLまたはIDを入力してください。';
      return;
    }
    try{
      localStorage.setItem(savedTalkKey,JSON.stringify(ids));
      status.textContent='試験トーク2本をこのブラウザーに保存しました。';
    }catch{
      status.textContent='保存できませんでした。このブラウザーの保存設定を確認してください。';
    }
  }
  function clearTestTalk(){
    const status=el('program-save-status');
    try{
      localStorage.removeItem(savedTalkKey);
      el('program-opening').value='';
      el('program-ending').value='';
      status.textContent='保存したトークを削除し、入力欄を空にしました。';
    }catch{
      status.textContent='保存したトークを削除できませんでした。';
    }
  }
  function setActive(mode){
    activeSource=mode;
    for(const name of ['sample','local','drive-mode'])el(name).classList.toggle('active',mode===({sample:'sample',local:'local','drive-mode':'drive'}[name]));
    el('playback-mode').disabled=mode==='program';
  }
  function isCatalogTrack(track){return track?.source==='drive' && !track.segmentId;}
  function isExcluded(track){return isCatalogTrack(track) && exclusions.has(track.id);}
  function nextPlayableIndex(){return queue.findIndex((track,i)=>i>index && !isExcluded(track));}
  function compatibleMode(){return activeSource==='program' || el('playback-mode').value==='compatible';}
  function cacheStatus(track){
    if(cached.has(track.id))return '取得済み';
    if(inFlight.has(track.id))return '取得中';
    return '未取得';
  }
  function playbackError(error){
    const code=error?.code;
    return typeof code==='string' ? {
      code, message:error.message
    } : {code:'drive_error',message:'音声の取得に失敗しました。'};
  }
  function segmentLabel(track){return `${track.segmentId} ${track.kind==='talk'?'トーク':'楽曲'}`;}
  function positionKey(id){return `ai-radio-positions-v1:${id}`;}
  function readPositions(id){
    try{
      const {start,end}=JSON.parse(safeGetStorage(positionKey(id)));
      if((start===null || Number.isFinite(start) && start>=0) &&
        (end===null || Number.isFinite(end) && end>(start??0)))return {start,end};
    }catch{}
    return {start:null,end:null};
  }
  function renderPositions(track){
    const id=isCatalogTrack(track) && activeSource==='drive' && !isRangeTrack()?track.id:null;
    el('track-positions').hidden=id===null;
    const canCapture=id!==null && Boolean(audio.getAttribute('src')) && !loading &&
      Number.isFinite(audio.duration) && audio.duration>0;
    el('track-capture-start').disabled=el('track-capture-end').disabled=!canCapture;
    if(positionEditorId===id)return;
    positionEditorId=id;
    if(id===null)return;
    const {start,end}=readPositions(id);
    el('track-start').value=start??'';
    el('track-end').value=end??'';
    el('track-positions-status').textContent='この端末に保存し、互換モードで次に曲を開くと反映します。';
  }
  function savePositions(reset=false){
    if(positionEditorId===null)return;
    const startField=el('track-start'), endField=el('track-end');
    const start=reset || startField.value===''?null:Number(startField.value);
    const end=reset || endField.value===''?null:Number(endField.value);
    const duration=audio.getAttribute('src') && !loading && Number.isFinite(audio.duration)?audio.duration:Infinity;
    const status=el('track-positions-status');
    if(!reset && (startField.validity?.badInput || endField.validity?.badInput ||
      (start!==null && (!Number.isFinite(start) || start<0 || start>=duration)) ||
      (end!==null && (!Number.isFinite(end) || end<=(start??0) || end>duration)))){
      status.textContent='曲の長さの範囲内で、開始より後の終了位置を指定してください。';
      return;
    }
    try{
      localStorage.setItem(positionKey(positionEditorId),JSON.stringify({start,end}));
      if(reset){startField.value='';endField.value='';}
      status.textContent=reset?'リセットしました。次に開くと曲全体を再生します。'
        :'保存しました。次にこの曲を開くと反映します。';
    }catch{status.textContent='端末に保存できませんでした。';}
  }
  function render(){
    const current=queue[index];
    renderPositions(current);
    el('track-title').textContent=current?.title||'再生する音源がありません';
    el('track-kind').textContent=current?.segmentId
      ? `${segmentLabel(current)} · ${cacheStatus(current)}`
      : current?.kind||'音源を選択してください';
    el('queue-count').textContent=`${queue.length}項目`;
    el('queue-heading').textContent=episodeTitle||'再生キュー';
    el('export-test-manifest').disabled=activeSource!=='program'||Boolean(episodeTitle)||Boolean(programPreparation);
    el('toggle').textContent=loading?'読み込み中…':audio.paused?'▶ 再生':'Ⅱ 一時停止';
    el('toggle').disabled=loading||!queue.length||Boolean(programDownload);
    el('prev').disabled=el('next').disabled=Boolean(programDownload);
    el('state').textContent=loading?'読込中':audio.paused?'停止中':'再生中';
    const term=el('filter').value.trim().toLocaleLowerCase();
    el('queue').replaceChildren();
    let shown=0, matched=0;
    queue.forEach((x,i)=>{
      if(term && !`${x.title} ${x.path||''}`.toLocaleLowerCase().includes(term))return;
      matched++;
      if(shown>=120)return;
      shown++;
      const li=document.createElement('li');if(i===index)li.className='current';
      const num=document.createElement('span');num.className='number';num.textContent=String(i+1);
      const name=document.createElement('span');name.className='track-name';
      const m=isCatalogTrack(x)?musicRecords.get(x.id):null;
      name.textContent=m?.title || x.title;
      if(m?.artist){const artist=document.createElement('small');artist.textContent=m.artist+(m.album?' · '+m.album:'');name.append(artist);}
      if(x.path){const small=document.createElement('small');small.textContent=x.path;name.append(small);}
      if(x.segmentId){const small=document.createElement('small');small.textContent=`${segmentLabel(x)} · ${cacheStatus(x)}`;name.append(small);}
      const btn=document.createElement('button');btn.type='button';btn.textContent=x.segmentId?'この区間から':'この曲から';
      btn.disabled=isExcluded(x)||Boolean(programDownload);
      btn.addEventListener('click',()=>{if(isExcluded(x))return;playingIntent=true;void activate(i,true);});
      li.append(num,name,btn);
      if(isCatalogTrack(x)){
        const ban=document.createElement('button');ban.type='button';
        ban.className='exclude-toggle';ban.textContent=exclusions.has(x.id)?'端末除外中・戻す':'端末の再生から除外';
        ban.setAttribute('aria-pressed',String(exclusions.has(x.id)));
        ban.addEventListener('click',()=>void setExcluded(x.id,!exclusions.has(x.id)));
        li.append(ban);
      }el('queue').append(li);
    });
    const suffix=shown<matched?`（先頭${shown}曲を表示・検索で絞り込み）`:'';
    el('queue-summary').textContent=term?`検索結果 ${matched}曲 ${suffix}`:`${queue.length}項目 ${suffix}`;
    renderProgramDownload();
    updateMedia();
  }
  function renderProgramDownload(){
    const isProgram=activeSource==='program';
    el('program-download-panel').hidden=!isProgram;
    el('program-download-cancel').disabled=!programDownload;
    el('load-morning').disabled=Boolean(episodeScan)||Boolean(programPreparation)||Boolean(programDownload)||batchLoading;
    el('load-evening').disabled=Boolean(episodeScan)||Boolean(programPreparation)||Boolean(programDownload)||batchLoading;
    if(!isProgram)return;
    const ready=queue.filter(track=>cached.has(track.id)).length;
    const bytes=programCacheBytes();
    const complete=ready===queue.length && keepProgramCache && !programDownload;
    const state=programDownload?'事前取得中':complete?'全区間の取得完了':'取得済み';
    el('program-download-progress').textContent=`${state} ${ready}/${queue.length}区間（${(bytes/1024/1024).toFixed(1)} MiB）`;
    el('program-download').disabled=Boolean(programDownload)||!audio.paused||loading||inFlight.size>0||complete;
  }
  function programCacheBytes(){
    let bytes=0;
    for(const entry of cached.values())bytes+=entry.size;
    return bytes;
  }
  function updateMedia(){
    if(!('mediaSession' in navigator)||!queue[index])return;
    try{
      navigator.mediaSession.metadata=new MediaMetadata({title:queue[index].title,artist:queue[index].source==='drive'?'My AI Radio / Google Drive':'My AI Radio',album:episodeTitle||'Prototype 0.4.1'});
      navigator.mediaSession.playbackState=audio.paused?'paused':'playing';
    }catch(e){log(`MediaSession: ${e.message}`);}
  }
  function releaseLocal(){localUrls.forEach(url=>URL.revokeObjectURL(url));localUrls=[];}
  function releaseCache(){
    // Cancel downloads before releasing object URLs. A finished download from a
    // previous queue must never repopulate the next queue's private media cache.
    cacheEpoch++;
    programDownload=null;
    keepProgramCache=false;
    el('program-download-message').textContent='';
    if(activeSource==='program' && inFlight.size)log(`queue_cancelled: 取得中の音源 ${inFlight.size}件`);
    for(const job of inFlight.values())job.abort.abort();
    inFlight.clear();
    for(const entry of cached.values())URL.revokeObjectURL(entry.url);
    cached.clear();
  }
  function resetAudio(){
    trackWindow=null;
    audio.pause();audio.removeAttribute('src');audio.load();
    el('seek').value='0';el('elapsed').textContent='0:00';el('duration').textContent='0:00';
  }
  function changeQueue(items,source){
    cancelProgramPreparation();
    serial++;playingIntent=false;loading=false;rangeFallbackUsed=false;rangeFallbackScheduled=false;
    resetAudio();releaseCache();
    episodeTitle='';
    queue=items.map(item=>({...item}));index=0;
    el('filter').value='';setActive(source);render();
  }
  function setSample(){changeQueue(samples,'sample');releaseLocal();log('サンプル音源に切り替え');}
  function switchDrive(){
    if(!driveTracks.length){setMessage('楽曲一覧を先に取得してください。',true);return;}
    changeQueue(driveTracks,'drive');releaseLocal();log(`Googleドライブ音源 ${queue.length}曲に切り替え`);
  }
  function refreshProgramMusic(){
    const select=el('program-music');
    const previous=select.value;
    const choices=driveTracks.filter(track=>!exclusions.has(track.id));
    select.replaceChildren();
    const placeholder=document.createElement('option');
    placeholder.value='';
    placeholder.textContent=choices.length?'楽曲を選択':'先に楽曲一覧を取得';
    select.append(placeholder);
    for(const track of choices){
      const option=document.createElement('option');
      option.value=track.id;
      option.textContent=`${musicRecords.get(track.id)?.title||track.title} — ${track.path}`;
      select.append(option);
    }
    select.value=choices.some(track=>track.id===previous)?previous:'';
    el('load-program').disabled=!choices.length || Boolean(programPreparation);
    el('export-catalog').disabled=!scannedLibraryId;
    el('load-episode').disabled=!episodeEntries.length||Boolean(episodeScan)||Boolean(programPreparation)||batchLoading;
    el('load-morning').disabled=Boolean(episodeScan)||Boolean(programPreparation)||Boolean(programDownload)||batchLoading;
    el('load-evening').disabled=Boolean(episodeScan)||Boolean(programPreparation)||Boolean(programDownload)||batchLoading;
  }
  function cancelProgramPreparation(){
    if(!programPreparation)return;
    const {controller,message}=programPreparation;
    controller.abort();
    programPreparation=null;
    refreshProgramMusic();
    message.textContent='番組の準備を中断しました。';
  }
  async function loadProgram(){
    if(programPreparation)return;
    const status=el('program-message');
    const openingId=drive.extractFileId(el('program-opening').value);
    const endingId=drive.extractFileId(el('program-ending').value);
    const music=driveTracks.find(track=>track.id===el('program-music').value && !exclusions.has(track.id));
    if(!openingId || !endingId || !music){
      status.textContent='冒頭・末尾のトークファイルのURLまたはIDを入力し、曲を選んでください。';
      return;
    }
    if([openingId,endingId].some(id=>driveTracks.some(track=>track.id===id))){
      status.textContent='トークは楽曲フォルダ外に保存したファイルを指定してください。';
      return;
    }
    const controller=new AbortController();
    programPreparation={controller,message:status};
    const repeat=el('program-repeat').checked;
    refreshProgramMusic();
    status.textContent='トーク音源を確認しています…';
    try{
      const options={signal:controller.signal};
      const opening=drive.audioFile(openingId,options);
      const [first,last]=await Promise.all([opening,openingId===endingId?opening:drive.audioFile(endingId,options)]);
      if(programPreparation?.controller!==controller)return;
      const start={...first,title:'冒頭トーク',kind:'talk'};
      const end={...last,title:'末尾トーク',kind:'talk'};
      const song={...music,kind:'music'};
      const segments=repeat?[start,song,start,song,end]:[start,song,end];
      openProgram(segments);
      status.textContent=`試験番組を準備しました（${segments.length}区間）。「再生」を押してください。`;
      log(`program_ready: ${segments.length}区間`);
    }catch(error){
      if(programPreparation?.controller!==controller)return;
      const failure=playbackError(error);
      status.textContent=failure.message;
      log(`program_prepare_failed: ${failure.code}`);
    }finally{
      if(programPreparation?.controller===controller){controller.abort();programPreparation=null;}
      refreshProgramMusic();
    }
  }
  function openProgram(segments,title=''){
    programPreparation=null;
    changeQueue(segments.map((track,i)=>({...track,segmentId:`区間 ${i+1}/${segments.length}`})), 'program');
    releaseLocal();
    episodeTitle=title;
    render();
  }
  function downloadPrivateJson(name,documentData){
    const url=URL.createObjectURL(new Blob([JSON.stringify(documentData,null,2)+'\n'],{type:'application/json'}));
    const link=document.createElement('a');
    link.href=url;link.download=name;link.click();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
  }
  function exportTestManifest(){
    if(activeSource!=='program'||episodeTitle||programPreparation)return;
    const airDate=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
    const episodeId=`AM00-${airDate}-${Date.now().toString(36)}`;
    const value=episodes.parse({schema_version:1,status:'ready',episode_id:episodeId,program_id:'AM00',
      air_date:airDate,revision:1,title:'試験番組',
      segments:queue.map((track,i)=>({id:`s${i+1}`,kind:track.kind,source:'drive',file_id:track.id,
        title:track.title,duration_ms:null}))});
    downloadPrivateJson(`${episodeId}.json`,value);
    el('program-message').textContent='番組JSONを保存しました。非公開Driveの AI-Radio-Episodes に入れると、番組一覧から再生できます。';
  }
  function exportCatalog(){
    if(!scannedLibraryId)return;
    const tracks=driveTracks.map(track=>{
      const record=musicRecords.get(track.id);
      const tags=record?.modifiedTime===track.modifiedTime && record?.size===track.size ? record : null;
      return {id:track.id,kind:'music',title:tags?.title||track.title,artist:tags?.artist||'',
        album:tags?.album||'',genre:tags?.genre||'',size:track.size,modified_time:track.modifiedTime,
        duration_ms:null,enabled:true};
    });
    downloadPrivateJson('music-library-snapshot.json',{schema_version:1,kind:'music_library_snapshot',
      library_id:scannedLibraryId,scanned_at:libraryScannedAt,complete:true,tracks});
    setMessage('楽曲一覧のJSONを保存しました。Windowsの制作カタログの更新に使えます。');
  }
  function renderEpisodeList(){
    const select=el('episode-select');
    select.replaceChildren();
    const placeholder=document.createElement('option');
    placeholder.value='';placeholder.textContent='番組を選択';
    select.append(placeholder);
    episodeEntries.forEach((entry,i)=>{
      const option=document.createElement('option');
      option.value=String(i);
      option.textContent=`${entry.air_date} · ${entry.title}（版 ${entry.revision}）`;
      select.append(option);
    });
    select.value='';
    select.disabled=!episodeEntries.length;
    el('list-episodes').disabled=Boolean(episodeScan)||batchLoading;
    refreshProgramMusic();
  }
  async function listEpisodes(){
    if(episodeScan)return;
    const message=el('episode-message');
    const input=el('episode-folder').value.trim();
    let folderId=drive.extractFolderId(input);
    if(input&&!folderId){message.textContent='番組フォルダのURLまたはIDを確認してください。';return;}
    const controller=new AbortController();
    episodeScan=controller;
    episodeEntries=[];
    renderEpisodeList();
    message.textContent='番組一覧を取得しています…';
    const options={signal:controller.signal};
    try{
      if(!folderId){
        const folders=await drive.findFoldersByName('AI-Radio-Episodes');
        if(episodeScan!==controller)return;
        if(folders.length!==1){
          message.textContent=folders.length?'同名のフォルダが複数あります。番組フォルダのURLを指定してください。'
            :'AI-Radio-Episodes が見つかりません。非公開Driveにフォルダを作り、番組JSONを入れてください。';
          return;
        }
        folderId=folders[0].id;
      }
      const {files,limited}=await drive.listEpisodeFiles(folderId,options);
      const latest=new Map();
      let skipped=0;
      for(const file of files){
        if(episodeScan!==controller)return;
        try{
          const entry=episodes.parse(await drive.readEpisodeFile(file.id,options));
          const previous=latest.get(entry.episode_id);
          if(!previous||entry.revision>previous.revision)latest.set(entry.episode_id,entry);
        }catch(error){
          if(['auth_missing','auth_expired','http_401','network','timeout','cancelled'].includes(error.code))throw error;
          skipped++;
        }
      }
      if(episodeScan!==controller)return;
      episodeEntries=[...latest.values()].sort((a,b)=>b.air_date.localeCompare(a.air_date)||a.title.localeCompare(b.title,'ja'));
      message.textContent=`再生可能な番組 ${episodeEntries.length}件${skipped?` · 対象外または読めないJSON ${skipped}件`:''}${limited?' · 更新日時の新しい候補30件を確認':''}`;
      return true;
    }catch(error){
      if(episodeScan!==controller)return;
      message.textContent=playbackError(error).message;
    }finally{
      if(episodeScan===controller){episodeScan=null;renderEpisodeList();}
    }
  }
  async function loadEpisode(){
    if(programPreparation||episodeScan)return;
    const selected=el('episode-select').value;
    const entry=selected===''?null:episodeEntries[Number(selected)];
    const message=el('episode-message');
    if(!entry){message.textContent='一覧から番組を選んでください。';return;}
    await loadEntries([entry]);
  }
  async function loadEntries(entries){
    const message=el('episode-message');
    const controller=new AbortController();
    programPreparation={controller,message};
    refreshProgramMusic();
    message.textContent='番組の音源を確認しています…';
    try{
      const files=new Map();
      const tracks=[];
      for(const entry of entries)for(const segment of entry.segments){
        if(programPreparation?.controller!==controller)return;
        if(!files.has(segment.file_id))files.set(segment.file_id,
          await drive.audioFile(segment.file_id,{signal:controller.signal}));
        const file=files.get(segment.file_id);
        if(file.size>drive.MAX_BLOB_BYTES)throw Object.assign(new Error('128MBを超える音源があるため、この番組を読み込めません。'),{code:'audio_size'});
        tracks.push({...file,title:segment.title,kind:segment.kind});
      }
      if(programPreparation?.controller!==controller)return;
      openProgram(tracks,entries.map(entry=>entry.title).join(' → '));
      message.textContent=`番組を準備しました（${tracks.length}区間）。「再生」または「全区間を事前取得」を押してください。`;
      log(`episode_ready: ${tracks.length}区間`);
      return true;
    }catch(error){
      if(programPreparation?.controller===controller)message.textContent=playbackError(error).message;
    }finally{
      if(programPreparation?.controller===controller){controller.abort();programPreparation=null;}
      refreshProgramMusic();
    }
  }
  async function loadDailyPair(programs){
    if(batchLoading||episodeScan||programPreparation||programDownload)return;
    batchLoading=true;refreshProgramMusic();
    try{
      if(!await listEpisodes())return;
      const today=new Date(Date.now()+9*3600000).toISOString().slice(0,10);
      const entries=programs.map(program=>episodeEntries.find(entry=>
        entry.program_id===program && entry.air_date===today &&
        entry.episode_id===program+'-'+today+'-official'));
      const missing=programs.filter((_,i)=>!entries[i]);
      if(missing.length){
        el('episode-message').textContent='今日の正式番組は未登録です：'+missing.join('・')+'。登録後に再取得してください。';
        return;
      }
      if(await loadEntries(entries)){
        el('episode-message').textContent='今日の'+programs.join('・')+'を順に取得しています。';
        await downloadProgram();
        if(keepProgramCache && queue.length && queue.every(track=>cached.has(track.id)))
          el('episode-message').textContent='今日の'+programs.join('・')+'の取得が完了しました。順に再生できます。';
        else el('episode-message').textContent='音声の事前取得が完了していません。下の取得状況を確認してください。';
      }
    }finally{
      batchLoading=false;renderEpisodeList();
    }
  }
  async function downloadProgram(){
    if(activeSource!=='program'||programDownload||!audio.paused||loading||inFlight.size)return;
    const unique=new Map(queue.map(track=>[track.id,track]));
    const missing=[...unique.values()].filter(track=>!cached.has(track.id));
    const message=el('program-download-message');
    if(missing.some(track=>!Number.isSafeInteger(track.size)||track.size<=0)){
      message.textContent='サイズが不明な音源があるため事前取得できません。';
      return;
    }
    const total=missing.reduce((sum,track)=>sum+track.size,programCacheBytes());
    if(total>PROGRAM_MAX_BYTES){
      message.textContent='番組が事前取得の上限（64 MiB）を超えています。短い音源を選んでください。';
      return;
    }
    const controller=new AbortController();
    programDownload=controller;
    keepProgramCache=true;
    playingIntent=false;
    message.textContent='';
    log(`program_download_start: ${queue.length}区間、未取得の音源 ${missing.length}件`);
    try{
      for(const track of missing){
        const maxBytes=PROGRAM_MAX_BYTES-programCacheBytes();
        const pending=ensureBlob(track,{abort:controller,maxBytes});
        render();
        await pending;
        if(programDownload!==controller)return;
      }
      if(programDownload!==controller)return;
      log(`program_download_complete: ${queue.length}区間`);
    }catch(error){
      if(programDownload!==controller)return;
      const {code,message:detail}=playbackError(error);
      keepProgramCache=false;
      trimCache();
      message.textContent=code==='audio_size'?'番組が事前取得の上限（64 MiB）を超えました。短い音源を選んでください。':detail;
      log(`program_download_failed: ${code}`);
    }finally{
      if(programDownload===controller){programDownload=null;render();}
    }
  }
  function cancelProgramDownload(){
    if(!programDownload)return;
    const controller=programDownload;
    programDownload=null;
    controller.abort();
    for(const [id,job] of inFlight)if(job.abort===controller)inFlight.delete(id);
    keepProgramCache=false;
    trimCache();
    el('program-download-message').textContent='事前取得を中止しました。';
    log('program_download_cancelled');
    render();
  }
  function sendTokenToSW(){
    if(!('serviceWorker' in navigator)||!drive.hasToken())return;
    const message={type:'DRIVE_TOKEN',token:drive.getToken()};
    try{navigator.serviceWorker.controller?.postMessage(message);}catch{}
    navigator.serviceWorker.ready.then(reg=>{try{reg.active?.postMessage(message);}catch{}}).catch(()=>{});
  }
  function clearSWToken(){
    if(!('serviceWorker' in navigator))return;
    try{navigator.serviceWorker.controller?.postMessage({type:'CLEAR_TOKEN'});}catch{}
    navigator.serviceWorker.ready.then(reg=>{try{reg.active?.postMessage({type:'CLEAR_TOKEN'});}catch{}}).catch(()=>{});
  }
  function ensureBlob(track,{abort=new AbortController(),maxBytes}={}){
    if(cached.has(track.id))return Promise.resolve(cached.get(track.id).url);
    if(inFlight.has(track.id))return inFlight.get(track.id).promise;
    if(navigator.onLine===false){
      return Promise.reject(Object.assign(new Error('通信がオフラインです。接続を戻して、この区間を再試行してください。'),{code:'offline'}));
    }
    const epoch=cacheEpoch;
    const promise=(async()=>{
      const blob=await drive.download(track,{signal:abort.signal,maxBytes});
      if(epoch!==cacheEpoch||abort.signal.aborted)throw Object.assign(new Error('音源の取得を中断しました。'),{code:'queue_cancelled'});
      const url=URL.createObjectURL(blob);
      cached.set(track.id,{url,size:blob.size});
      // Reuse bytes already downloaded for playback. No separate 107-file crawl.
      if(isCatalogTrack(track))void analyzeTrack(track,blob);
      return url;
    })().finally(()=>{
      if(inFlight.get(track.id)?.promise===promise)inFlight.delete(track.id);
    });
    inFlight.set(track.id,{promise,abort});
    return promise;
  }
  async function loadMusicRecords(){
    try{const entries=await metadata.getAll();musicRecords=new Map(entries.map(x=>[x.id,x]));renderMusicInfo();render();}
    catch(e){log(`楽曲タグDBは利用できません: ${e.message}`);}
  }
  function renderLibrary(){
    const list=el('library-results'),field=el('library-search');
    if(!list||!field)return;
    const term=field.value.trim().toLocaleLowerCase();
    list.replaceChildren();
    const matches=driveTracks.filter(t=>{const m=musicRecords.get(t.id)||{};return [t.title,t.path,m.title,m.artist,m.album].join(' ').toLocaleLowerCase().includes(term);});
    el('library-search-count').textContent=driveTracks.length?matches.length+'曲（100件ずつ表示・検索で絞り込み）':'Drive楽曲一覧を取得してください。';
    for(const t of matches.slice(0,100)){
      const li=document.createElement('li'),span=document.createElement('span'),local=document.createElement('button'),production=document.createElement('button');
      const m=musicRecords.get(t.id)||{};
      span.className='track-name';span.textContent=(m.title||t.title)+(m.artist?' / '+m.artist:'');
      const small=document.createElement('small');small.textContent=t.name||t.title;span.append(small);
      local.type=production.type='button';local.className='exclude-toggle';local.textContent=exclusions.has(t.id)?'端末除外中・戻す':'端末から除外';
      local.setAttribute('aria-pressed',String(exclusions.has(t.id)));local.addEventListener('click',()=>void setExcluded(t.id,!exclusions.has(t.id)));
      production.textContent='制作除外の設定';production.addEventListener('click',()=>window.dispatchEvent(new CustomEvent('radio-choose-exclusion',{detail:{id:t.id,name:t.name,title:m.title||t.title}})));
      li.append(span,local,production);list.append(li);
    }
  }
  function renderMusicInfo(){
    const analyzed=driveTracks.filter(t=>{const r=musicRecords.get(t.id);return !!(r?.tagAnalyzed||r?.analyzedAt);}).length;
    const all=Array.from(musicRecords.values());
    const tags=all.filter(x=>x.tagAnalyzed||x.analyzedAt).length;
    const unavailable=all.filter(x=>x.available===false).length;
    const current=driveTracks.filter(x=>exclusions.has(x.id)).length;
    el('music-meta-status').textContent=`端末DB保存済み ${all.length}曲（タグ解析 ${tags}曲） / 今回のDrive一覧 ${driveTracks.length}曲（解析 ${analyzed}曲・除外 ${current}曲） / 利用不可履歴 ${unavailable}曲`;
    renderLibrary();
    el('music-meta-help').textContent=driveTracks.length?'端末の再生除外は今後の曲送り・試験番組の候補にだけ反映されます。本番制作の除外は楽曲管理の別設定で行ってください。':'Googleドライブへ未接続でも保存済み件数を表示します。';
  }
  async function loadPreferences(){
    try{exclusions=new Set((await metadata.getPreferences()).filter(x=>!x.enabled).map(x=>x.id));renderMusicInfo();refreshProgramMusic();render();}
    catch(e){log(`除外設定の読込失敗: ${e.message}`);}
  }
  async function setExcluded(id,excluded){
    try{await metadata.savePreference(id,!excluded);if(excluded)exclusions.add(id);else exclusions.delete(id);
      renderMusicInfo();refreshProgramMusic();render();log(`${excluded?'選曲除外':'選曲対象に復帰'}: ${driveTracks.find(x=>x.id===id)?.title||'楽曲'}`);
      if(excluded&&queue[index]?.id===id)log('再生中の曲は止めず、次の曲送りから除外を適用します。');
    }catch(e){log(`除外設定の保存失敗: ${e.message}`);}
  }
  async function reconcileAfterScan(tracks,rootId){
    const result=await metadata.reconcile(tracks,rootId);
    await loadMusicRecords();
    log(`差分同期: 新規${result.added}・変更${result.changed}・利用不可${result.missing}・復帰${result.restored}`);
    return result;
  }
  async function analyzeTrack(track,blob){
    if(metaJobs.has(track.id))return;
    const before=musicRecords.get(track.id);
    if(before && before.modifiedTime===track.modifiedTime && before.size===track.size && (before.tagAnalyzed||before.analyzedAt))return;
    metaJobs.add(track.id);
    try{
      // MP4 metadata can appear after the media data. This first version only
      // examines the first 1MiB; missing tags fall back to folder and filename.
      const header=new Uint8Array(await blob.slice(0,1024*1024).arrayBuffer());
      const tags=metadata.parse(header,track.mimeType,track.name);
      const merged=metadata.merge(track,before&&before.modifiedTime===track.modifiedTime?before:null,tags);
      merged.rootId=before?.rootId||catalogRootId;
      await metadata.put(merged);musicRecords.set(track.id,merged);
      renderMusicInfo();render();
      log(`楽曲タグ記録: ${merged.title} (${merged.origin})`);
    }catch(e){log(`楽曲タグ解析失敗: ${track.title}: ${e.message}`);}
    finally{metaJobs.delete(track.id);}
  }
  function trimCache(){
    if(activeSource==='program'&&keepProgramCache)return;
    const currentId=queue[index]?.id;
    const nextId=queue[nextPlayableIndex()]?.id;
    for(const [id,{url}] of cached.entries()){
      if(id!==currentId && id!==nextId && audio.getAttribute('src')!==url){cached.delete(id);URL.revokeObjectURL(url);}
    }
  }
  function prefetchNext(){
    if(!compatibleMode()||programDownload)return;
    const upcoming=queue[nextPlayableIndex()];
    if(upcoming?.source!=='drive'||upcoming.size>25*1024*1024||
      (upcoming.segmentId && !upcoming.size)||cached.has(upcoming.id)||inFlight.has(upcoming.id))return;
    const epoch=cacheEpoch;
    const label=upcoming.segmentId?segmentLabel(upcoming):upcoming.title;
    log(`prefetch_started: ${label}`);
    void ensureBlob(upcoming).then(()=>{
      if(epoch!==cacheEpoch)return;
      log(`prefetch_complete: ${label}`);
      trimCache();
      if(activeSource==='program')render();
    }).catch(error=>{
      if(epoch!==cacheEpoch)return;
      log(`prefetch_failed: ${label} ${playbackError(error).code}`);
      if(activeSource==='program')render();
    });
  }
  async function mediaUrl(track){
    if(track.source!=='drive')return track.url;
    if(!compatibleMode()){
      drive.getToken();
      if(!navigator.serviceWorker?.controller)throw new Error('ストリーミング実験モードにはService Workerが必要です。ページを再読み込みしてください。');
      sendTokenToSW();
      return new URL(`drive-media/${encodeURIComponent(track.id)}`,location.href).toString();
    }
    return ensureBlob(track);
  }
  function isRangeTrack(){
    return activeSource==='drive' && el('playback-mode').value==='range' && queue[index]?.source==='drive';
  }
  function requestRangeFallback(reason){
    if(!isRangeTrack() || rangeFallbackUsed || rangeFallbackScheduled)return false;
    rangeFallbackScheduled=true;
    const targetIndex=index;
    const request=serial;
    log(`Range方式の再生失敗: ${reason}。互換方式へ自動切替します。`);
    // The fallback uses the proven compatible playback path; no queue reset, so
    // the current track is retried instead of jumping to the start of the library.
    queueMicrotask(()=>{
      if(serial!==request)return;
      if(!isRangeTrack() || targetIndex!==index){rangeFallbackScheduled=false;return;}
      rangeFallbackUsed=true;
      rangeFallbackScheduled=false;
      el('playback-mode').value='compatible';
      lastPlaybackMode='compatible';
      setMessage('Range方式が使用できなかったため互換方式に切り替えました。曲全体を取得して再生します。');
      log(`互換方式で同じ曲を再試行: ${queue[index]?.title}`);
      void activate(index,true);
    });
    return true;
  }
  async function beginPlay(){
    if(!queue.length)return;
    const request=serial;
    playingIntent=true;
    try{
      if('audioSession' in navigator)navigator.audioSession.type='playback';
      await audio.play();
      if(serial!==request || !playingIntent)return;
      const track=queue[index];
      log(track.segmentId?`segment_start: ${segmentLabel(track)} [${document.visibilityState}]`:`再生開始: ${track.title}`);
    }catch(e){
      if(serial!==request || !playingIntent)return;
      playingIntent=false;
      const code=e.name==='NotSupportedError'?'unsupported_audio':e.name==='NotAllowedError'?'play_not_allowed':'play_failed';
      log(`play_failed: ${code} [${document.visibilityState}]`);
      if(!requestRangeFallback(code) && queue[index].segmentId){
        el('program-message').textContent=code==='unsupported_audio'?'この音声形式を再生できません。'
          :'再生を開始できませんでした。画面を開いて「再生」を押してください。';
      }
    }
    render();
  }
  async function activate(nextIndex,autoplay){
    if(programDownload)return;
    if(nextIndex<0||nextIndex>=queue.length){playingIntent=false;audio.pause();loading=false;render();return;}
    const requestNumber=++serial;
    rangeFallbackUsed=false;
    playingIntent=Boolean(autoplay);
    loading=true;
    resetAudio();index=nextIndex;
    render();
    const track=queue[index];
    log(track.segmentId?`segment_select: ${segmentLabel(track)} ${cacheStatus(track)} [${document.visibilityState}]`
      :`音源切替: ${index+1}/${queue.length} ${track.title} [${document.visibilityState}]`);
    try{
      // 0.1.2 regression protection: local/sample loads and starts synchronously
      // within the original tap/ended handler, without awaiting an extra Promise.
      if(track.source!=='drive'){
        audio.src=track.url;audio.load();loading=false;render();
        if(autoplay && playingIntent)await beginPlay();
        return;
      }
      // A cached blob can be installed without waiting for a network promise.
      // This is especially important for audio transitions while iPhone is locked.
      const immediate=compatibleMode()?cached.get(track.id)?.url:null;
      if(immediate && track.segmentId)log(`cache_hit: ${segmentLabel(track)}`);
      // With a cached URL, play() is still invoked in the original tap/ended handler.
      const pending=immediate?null:mediaUrl(track);
      if(pending && track.segmentId)render();
      const url=immediate||await pending;
      if(serial!==requestNumber){trimCache();return;}
      if(isCatalogTrack(track) && activeSource==='drive' && !isRangeTrack()){
        const {start,end}=readPositions(track.id);
        if(start!==null || end!==null)trackWindow={start,end,finished:false};
      }
      audio.src=url;audio.load();loading=false;
      render();
      if(track.segmentId)el('program-message').textContent='';
      const started=autoplay && playingIntent?beginPlay():null;
      trimCache();
      if(playingIntent)prefetchNext();
      if(track.segmentId)render();
      await started;
    }catch(e){
      if(serial!==requestNumber){if(track.segmentId)log(`segment_cancelled: ${segmentLabel(track)}`);return;}
      loading=false;playingIntent=false;render();
      const {code,message}=playbackError(e);
      const authFailed=['auth_missing','auth_expired','http_401'].includes(code);
      if(authFailed){
        el('drive-status').textContent='Googleへの再接続が必要';
        el('scan-drive').disabled=true;
      }
      log(`音源取得失敗: ${code} ${track.segmentId?segmentLabel(track):''} [${document.visibilityState}]`);
      if(requestRangeFallback(code))return;
      if(track.segmentId)el('program-message').textContent=message;
      else if(activeSource==='drive')setMessage(`再生エラー：${message}`,true);
    }
  }
  async function play(){
    if(!queue.length||programDownload)return;
    if(audio.getAttribute('src')&&!loading && !audio.error && !trackWindow?.finished){const started=beginPlay();prefetchNext();await started;return;}
    await activate(index,true);
  }
  function previousPlayable(){let target=index-1;while(target>=0&&isExcluded(queue[target]))target--;return target>=0?target:index;}
  async function next(){
    if(programDownload)return;
    const target=nextPlayableIndex();
    if(target<0){playingIntent=false;audio.pause();log('全音源の再生終了');render();return;}
    await activate(target,playingIntent);
  }
  function pause(){
    // Pause does not destroy the currently loaded media; this preserves lock-screen resume.
    playingIntent=false;
    audio.pause();log('手動で一時停止');render();
  }
  function handleGoogleToken(response){
    if(response.error){setMessage(`Google認証エラー：${response.error}`,true);log('Google認証失敗');return;}
    if(!response.access_token){setMessage('Googleからアクセストークンを受け取れませんでした。',true);return;}
    drive.setToken(response.access_token,response.expires_in);
    showConnected(true);sendTokenToSW();
    setMessage(activeSource==='program'?'Googleと再接続しました。「再生」で現在の区間を再試行できます。'
      :'Googleと接続しました。番組または楽曲一覧を取得できます。');
    if(activeSource==='program')el('program-message').textContent='再接続しました。「再生」で現在の区間を再試行できます。';
    log('Google OAuth接続成功（アクセストークンはメモリ保持のみ）');
  }
  function onConnect(){
    const clientId=el('client-id').value.trim();
    if(!/^\d+-[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)){
      el('drive-client-settings').open=true;
      setMessage('Google Cloudで作成した「ウェブアプリケーション」のクライアントIDを入力してください。',true);return;
    }
    if(!window.google?.accounts?.oauth2){setMessage('Google認証ライブラリがまだ読み込まれていません。通信を確認し、再読み込みしてください。',true);return;}
    try{
      if(!oauthClient || initialOAuthId!==clientId){
        oauthClient=google.accounts.oauth2.initTokenClient({
          client_id:clientId,
          scope:'https://www.googleapis.com/auth/drive.readonly',include_granted_scopes:false,
          callback:handleGoogleToken,
          error_callback:e=>{setMessage(`Google認証が中断されました: ${e.type||'error'}`,true);log(`OAuth popup error: ${e.type||'unknown'}`);}
        });
        initialOAuthId=clientId;
      }
      safeSetStorage(savedClientIdKey,clientId);
      // Google requests consent itself when the user has not granted access.
      oauthClient.requestAccessToken({prompt:'',include_granted_scopes:false});
    }catch(e){setMessage(`Google認証を開始できません: ${e.message}`,true);}
  }
  function onDisconnect(){
    driveSession++;
    episodeScan?.abort();episodeScan=null;episodeEntries=[];
    scannedLibraryId='';
    libraryScannedAt='';
    el('episode-folder').value='';el('episode-message').textContent='';
    renderEpisodeList();
    serial++;
    resetAudio();playingIntent=false;loading=false;
    const currentToken=drive.hasToken()?drive.getToken():'';
    drive.clearToken();clearSWToken();releaseCache();
    if(currentToken && window.google?.accounts?.oauth2?.revoke){
      try{google.accounts.oauth2.revoke(currentToken,()=>{});}catch{}
    }
    driveTracks=[];renderMusicInfo();el('drive-mode').disabled=true;showConnected(false);
    el('program-opening').value='';el('program-ending').value='';
    restoreTestTalk();
    refreshProgramMusic();
    changeQueue(samples,'sample');
    el('folder-chooser').hidden=true;
    setMessage('切断しました。Googleドライブの音声はこのページから再生できません。');
    log('Google接続を切断');
  }
  async function onScan(){
    if(!drive.hasToken()){showConnected(false);setMessage('Googleへ再接続してください。',true);return;}
    el('scan-drive').disabled=true;
    el('folder-chooser').hidden=true;
    const session=driveSession;
    try{
      const input=el('folder-id').value.trim();
      if(input && !drive.extractFolderId(input))throw new Error('フォルダURLまたはIDが正しくありません。');
      if(input){await scanFolder(drive.extractFolderId(input));return;}
      setMessage('AI-Radio-Music フォルダを検索しています…');
      const options=await drive.findFoldersByName('AI-Radio-Music');
      if(driveSession!==session)return;
      if(options.length===0)throw new Error('AI-Radio-Music が見つかりません。フォルダ名を確認するか、URLを入力してください。');
      if(options.length===1){await scanFolder(options[0].id);return;}
      const select=el('folder-select');select.replaceChildren();
      options.forEach((f,i)=>{const option=document.createElement('option');option.value=f.id;option.textContent=`候補${i+1}：${f.name}（ID末尾 ${f.id.slice(-6)}）`;select.append(option);});
      el('folder-chooser').hidden=false;
      setMessage('同名フォルダが複数あります。選択して「このフォルダを使う」を押してください。');
    }catch(e){if(driveSession===session){setMessage(e.message,true);log(`楽曲一覧取得失敗: ${e.message}`);}}
    finally{if(driveSession===session)el('scan-drive').disabled=!drive.hasToken();}
  }
  async function scanFolder(folderId){
    el('scan-drive').disabled=true;
    const epoch=cacheEpoch;
    const session=driveSession;
    try{
      const result=await drive.scan(folderId,{onProgress:p=>{
        if(driveSession===session)setMessage(`走査中：${p.folders}フォルダ・${p.tracks}曲、残り${p.remaining}フォルダ`);
      }});
      if(driveSession!==session)return;
      // Scan is complete here; only now is it safe to reconcile missing files.
      catalogRootId=folderId;
      try{await reconcileAfterScan(result.tracks,folderId);}
      catch(e){log(`楽曲DB同期失敗（再生機能は継続）: ${e.message}`);}
      if(driveSession!==session)return;
      driveTracks=result.tracks;
      scannedLibraryId=folderId;
      libraryScannedAt=new Date().toISOString();
      refreshProgramMusic();
      safeSetStorage(savedFolderKey,folderId);el('folder-id').value=folderId;
      el('drive-mode').disabled=!driveTracks.length;
      el('folder-chooser').hidden=true;
      el('library-info').textContent=`${result.rootName}：${driveTracks.length}曲 / ${result.folders}フォルダ（対象外ファイル等 ${result.skipped}件）`;
      setMessage(`${result.rootName} 内の ${driveTracks.length}曲を取得しました。Googleドライブを選んで再生できます。`);
      log(`Drive走査成功: ${result.folders}フォルダ / ${driveTracks.length}曲`);
      renderMusicInfo();
      if(driveTracks.length && cacheEpoch===epoch && activeSource!=='program' && !programPreparation && audio.paused && !playingIntent)switchDrive();
    }catch(e){if(driveSession===session){setMessage(`走査失敗: ${e.message}`,true);log(`Drive走査失敗: ${e.message}`);}}
    finally{if(driveSession===session)el('scan-drive').disabled=!drive.hasToken();}
  }
  // Player: keep the proven 0.1.2 mediaSession action handlers and single <audio> element.
  el('toggle').addEventListener('click',()=>{if(audio.paused)void play();else pause();});
  el('prev').addEventListener('click',()=>{playingIntent=true;void activate(previousPlayable(),true);});
  el('next').addEventListener('click',()=>{playingIntent=true;void next();});
  el('sample').addEventListener('click',setSample);
  el('local').addEventListener('click',()=>el('files').click());
  el('drive-mode').addEventListener('click',switchDrive);
  el('load-program').addEventListener('click',()=>void loadProgram());
  el('list-episodes').addEventListener('click',()=>void listEpisodes());
  el('load-morning').addEventListener('click',()=>void loadDailyPair(['AM01','AM02']));
  el('load-evening').addEventListener('click',()=>void loadDailyPair(['PM01','PM02']));
  el('load-episode').addEventListener('click',()=>void loadEpisode());
  el('export-test-manifest').addEventListener('click',exportTestManifest);
  el('export-catalog').addEventListener('click',exportCatalog);
  el('program-save-talk').addEventListener('click',saveTestTalk);
  el('program-clear-talk').addEventListener('click',clearTestTalk);
  el('program-download').addEventListener('click',()=>void downloadProgram());
  el('program-download-cancel').addEventListener('click',cancelProgramDownload);
  el('files').addEventListener('change',e=>{
    const files=Array.from(e.target.files||[]).filter(f=>f.type.startsWith('audio/')||/\.(mp3|aac|m4a|flac|wav|aif|aiff|ogg|oga|opus)$/i.test(f.name));
    if(!files.length){log('音声ファイルが選択されませんでした');return;}
    // Local object URLs are only revoked after audio has been detached from them.
    const newUrls=[];
    const items=files.map(f=>{const url=URL.createObjectURL(f);newUrls.push(url);return{title:f.name,kind:'端末から選択した音源',url,source:'local'};});
    changeQueue(items,'local');releaseLocal();localUrls=newUrls;
    log(`ローカル音源 ${items.length}件を読み込み`);
    e.target.value='';
  });
  audio.addEventListener('loadedmetadata',()=>{
    if(trackWindow && trackWindow.start!==null && trackWindow.start<audio.duration){
      audio.currentTime=trackWindow.start;
    }
    renderPositions(queue[index]);
  });
  audio.addEventListener('ended',()=>{
    if(audio.ended===false || trackWindow?.finished)return;
    const track=queue[index];
    log(track?.segmentId?`segment_ended: ${segmentLabel(track)} [${document.visibilityState}]`
      :`終了イベント: ${track?.title} [${document.visibilityState}]`);
    if(playingIntent)void next();
  });
  audio.addEventListener('timeupdate',()=>{
    if(trackWindow && !trackWindow.finished && trackWindow.end!==null &&
      playingIntent && !audio.paused && audio.currentTime>=trackWindow.end){
      trackWindow.finished=true;
      log(`設定した終了位置に到達: ${queue[index]?.title} [${document.visibilityState}]`);
      void next();
      return;
    }
    el('elapsed').textContent=fmt(audio.currentTime);el('duration').textContent=fmt(audio.duration);
    if(Number.isFinite(audio.duration)&&audio.duration>0)el('seek').value=String(Math.floor(audio.currentTime/audio.duration*1000));
    if(Math.floor(audio.currentTime)!==lastProgress){lastProgress=Math.floor(audio.currentTime);if(lastProgress%10===0)log(`再生位置 ${fmt(audio.currentTime)} [${document.visibilityState}]`);}
  });
  audio.addEventListener('play',render);audio.addEventListener('pause',render);
  audio.addEventListener('error',()=>{
    const code=audio.error?.code||'?';
    log(`再生エラー code=${code} [${document.visibilityState}]`);
    if(code===4 || code===2 || code===3){
      if(requestRangeFallback(`MediaError code=${code}`))return;
      if(activeSource==='program'){
        playingIntent=false;
        el('program-message').textContent=code===4 || code===3?'この音声形式を再生できません。'
          :'音声の読み込みに失敗しました。画面を開いて「再生」を押してください。';
      }
    }
  });
  el('seek').addEventListener('change',e=>{
    if(!Number.isFinite(audio.duration))return;
    const start=trackWindow?.start<audio.duration?(trackWindow.start??0):0;
    const end=Math.min(trackWindow?.end??audio.duration,audio.duration);
    audio.currentTime=Math.max(start,Math.min(end,Number(e.target.value)/1000*audio.duration));
  });
  for(const edge of ['start','end']){
    el(`track-capture-${edge}`).addEventListener('click',()=>{
      if(!el(`track-capture-${edge}`).disabled)el(`track-${edge}`).value=String(Math.floor(audio.currentTime*10)/10);
    });
  }
  el('track-save-positions').addEventListener('click',()=>savePositions());
  el('track-reset-positions').addEventListener('click',()=>savePositions(true));
  el('clear').addEventListener('click',()=>{lines.length=0;el('log').textContent='';});
  el('copy').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(lines.join('\n'));log('ログをコピーしました');}catch{log('ログコピー不可。ブラウザのコピー権限を確認してください。');}});
  el('connect').addEventListener('click',onConnect);
  el('disconnect').addEventListener('click',onDisconnect);
  el('scan-drive').addEventListener('click',()=>void onScan());
  el('confirm-folder').addEventListener('click',()=>void scanFolder(el('folder-select').value));
  el('filter').addEventListener('input',render);
  el('library-search')?.addEventListener('input',renderLibrary);
  el('music-meta-refresh').addEventListener('click',()=>void loadMusicRecords());
  el('playback-mode').addEventListener('change',()=>{
    const value=el('playback-mode').value;
    if(value===lastPlaybackMode)return;
    lastPlaybackMode=value;
    rangeFallbackUsed=false;rangeFallbackScheduled=false;
    log(`再生方式を変更: ${value}`);
    if(activeSource==='drive'){changeQueue(driveTracks,'drive');setMessage('再生方式を変更しました。先頭の曲から再生してください。');}
  });
  document.addEventListener('visibilitychange',()=>log(`画面状態: ${document.visibilityState}`));
  window.addEventListener('online',()=>{el('net').textContent='オンライン';log('オンラインへ復帰');});
  window.addEventListener('offline',()=>{el('net').textContent='オフライン';log('オフラインへ移行');});
  if('mediaSession' in navigator){
    const tryAction=(name,fn)=>{try{navigator.mediaSession.setActionHandler(name,fn);}catch{}};
    tryAction('play',()=>{void play();});
    tryAction('pause',()=>{pause();});
    tryAction('previoustrack',()=>{void activate(previousPlayable(),true);});
    tryAction('nexttrack',()=>{playingIntent=true;void next();});
  }
  el('net').textContent=navigator.onLine?'オンライン':'オフライン';
  el('playback-mode').disabled=false;
  el('mode').textContent=window.matchMedia('(display-mode: standalone)').matches||navigator.standalone?'ホーム画面版':'ブラウザ版';
  el('client-id').value=safeGetStorage(savedClientIdKey);
  el('drive-client-settings').open=!/^\d+-[\w-]+\.apps\.googleusercontent\.com$/.test(el('client-id').value.trim());
  el('folder-id').value=safeGetStorage(savedFolderKey);
  restoreTestTalk();
  el('queue').replaceChildren();
  render();
  log('Prototype 0.4.1 起動（曲ごとの再生位置）');
  void loadMusicRecords();
  void loadPreferences();
  if('serviceWorker' in navigator){
    navigator.serviceWorker.addEventListener('message',event=>{
      if(event.data?.type!=='DRIVE_RANGE_DIAGNOSTIC')return;
      const d=event.data;
      const message=`Range診断: ${d.stage} status=${d.status||'?'} requestRange=${d.requestRange||'なし'} responseRange=${d.responseRange||'なし'} contentType=${d.contentType||'不明'} ${d.error||''}`;
      rangeDiagnostics.push(message);
      if(rangeDiagnostics.length>25)rangeDiagnostics.shift();
      log(message);
    });
  }
  if('serviceWorker' in navigator&&window.isSecureContext){
    navigator.serviceWorker.register('./sw.js').then(()=>{
      log('Service Worker登録');
      if(drive.hasToken())sendTokenToSW();
    }).catch(e=>log(`SW登録不可: ${e.message}`));
    navigator.serviceWorker.addEventListener('controllerchange',()=>{if(drive.hasToken())sendTokenToSW();});
  }
})();
