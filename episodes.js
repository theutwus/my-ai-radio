(() => {
  'use strict';
  const fileId=/^[\w-]{8,200}$/;
  const manifestId=/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
  const title=value=>typeof value==='string' && value.trim().length>0 && value.trim().length<=120;
  const date=value=>{
    if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
    const at=new Date(value+'T00:00:00Z');
    return !Number.isNaN(at.valueOf()) && at.toISOString().slice(0,10)===value;
  };
  function parse(value){
    const invalid=()=>new Error('このJSONは再生可能な番組マニフェストではありません。');
    if(!value||value.schema_version!==1||value.status!=='ready'||
      typeof value.episode_id!=='string'||!manifestId.test(value.episode_id)||
      typeof value.program_id!=='string'||!manifestId.test(value.program_id)||
      !date(value.air_date)||!Number.isSafeInteger(value.revision)||value.revision<1||
      !title(value.title)||!Array.isArray(value.segments)||!value.segments.length||value.segments.length>24)throw invalid();
    const ids=new Set(), kindsByFile=new Map();
    const segments=value.segments.map(segment=>{
      if(!segment||typeof segment.id!=='string'||!manifestId.test(segment.id)||ids.has(segment.id)||
        !['talk','music'].includes(segment.kind)||segment.source!=='drive'||
        typeof segment.file_id!=='string'||!fileId.test(segment.file_id)||!title(segment.title)||
        (segment.duration_ms!=null&&(!Number.isSafeInteger(segment.duration_ms)||segment.duration_ms<=0))||
        'start_ms' in segment||'end_ms' in segment)throw invalid();
      const existingKind=kindsByFile.get(segment.file_id);
      if(existingKind&&existingKind!==segment.kind)throw invalid();
      ids.add(segment.id);
      kindsByFile.set(segment.file_id,segment.kind);
      return {id:segment.id,kind:segment.kind,source:'drive',file_id:segment.file_id,
        title:segment.title.trim(),duration_ms:segment.duration_ms??null};
    });
    return {schema_version:1,status:'ready',episode_id:value.episode_id,program_id:value.program_id,
      air_date:value.air_date,revision:value.revision,title:value.title.trim(),segments};
  }
  window.RadioEpisodes={parse};
})();
