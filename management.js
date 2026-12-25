(function(root,factory){
  const api=factory();
  if(typeof module!=='undefined'&&module.exports)module.exports=api;
  if(root)root.RadioManagement=api;
})(typeof window!=='undefined'?window:null,function(){
  'use strict';
  const keys={letters:'ai-radio-letters-url-v1',directions:'ai-radio-mock-directions-v1',readings:'ai-radio-mock-readings-v1'};
  const programs=['AM01','AM02','AM03','PM01','PM02','PM03'];
  function formURL(input){
    if(!input)return '';
    let u;try{u=new URL(input);}catch{return '';}
    if(u.protocol!=='https:'||u.username||u.password)return '';
    if(u.hostname==='docs.google.com'&&/^\/forms\/(?:u\/\d+\/)?d\/e\/[A-Za-z0-9_-]+\/viewform\/?$/.test(u.pathname))
      return u.origin+u.pathname;
    if(u.hostname==='forms.gle'&&/^\/[A-Za-z0-9_-]+\/?$/.test(u.pathname))return u.origin+u.pathname;
    return '';
  }
  function rows(value){
    if(!value||value.schema_version!==1||!Array.isArray(value.directions))throw Error('制作指示の形式が正しくありません。');
    return value.directions;
  }
  function validExclusion(x){
    if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['file_name','drive_id'].includes(k)))return false;
    return typeof x.file_name==='string'&&x.file_name===x.file_name.trim()&&x.file_name.length>=1&&x.file_name.length<=255&&
      !/[\x00-\x1f\\/]/.test(x.file_name)&&/\.(?:mp3|m4a|aac|wav|flac|ogg|opus|aiff?)$/i.test(x.file_name)&&
      (x.drive_id===undefined||/^[A-Za-z0-9_-]{8,200}$/.test(x.drive_id));
  }
  function exclusionRows(doc){return rows(doc).filter(r=>r.exclusion);}
  function saveExclusion(doc,input,now,id){
    const filename=String(input.file_name||'').trim();
    const exclusion={file_name:filename,...(input.drive_id?{drive_id:input.drive_id}:{})};
    if(!validExclusion(exclusion))throw Error('拡張子を含む音源ファイル名を入力してください。');
    const norm=v=>String(v||'').normalize('NFC').toLocaleLowerCase();
    const current=exclusionRows(doc).find(r=>norm(r.exclusion.file_name)===norm(filename)||(input.drive_id&&r.exclusion.drive_id===input.drive_id));
    return saveDirection(doc,{...input,id:current?.id,text:filename,section:'music',enabled:true,exclusion},now,id);
  }
  function saveDirection(doc, input, now, id){
    const existing=rows(doc);
    const old=existing.find(r=>r.id===input.id);
    if(input.id&&!old)throw Error('指示が見つかりません。');
    const text=String(input.text||'').trim();
    if(!text||text.length>1000)throw Error('制作指示を1〜1000文字で入力してください。');
    const scope=input.scope==='all'?'all':'programs';
    const targets=scope==='all'?[]:[...new Set(input.program_ids||[])];
    if(scope==='programs'&&(!targets.length||targets.some(p=>!programs.includes(p))))throw Error('対象番組を選択してください。');
    const section=input.section||'all';
    if(!['all','opening','between','closing','music'].includes(section))throw Error('対象区間が不正です。');
    const row={id:old?old.id:id,text,scope,program_ids:targets,section,enabled:input.enabled!==false,
      created_at:old?old.created_at:now,updated_at:now};
    if(input.exclusion){
      if(section!=='music'||!validExclusion(input.exclusion)||text!==input.exclusion.file_name)throw Error('曲の除外設定が正しくありません。');
      row.exclusion={...input.exclusion};
    }else if(old?.exclusion)throw Error('楽曲管理から設定してください。');
    if(!row.id||(!old&&existing.some(r=>r.id===row.id)))throw Error('指示IDが重複しています。');
    const next=existing.filter(r=>r.id!==row.id).concat(row);
    for(const prog of programs){
      if(next.filter(r=>!r.exclusion&&r.enabled&&(r.scope==='all'||r.program_ids.includes(prog))).reduce((n,r)=>n+r.text.length,0)>1000)
        throw Error(prog+'に適用される有効指示が合計1000文字を超えています。');
    }
    return {schema_version:1,directions:next};
  }
  function deleteDirection(doc,id){return {schema_version:1,directions:rows(doc).filter(r=>r.id!==id)};}
  // Compare display-independent kana readings; keep stored spelling if equivalent.
  function readingKey(value){
    return String(value).normalize('NFKC').normalize('NFD').replace(/[\u30A1-\u30F6\u30FD-\u30FE]/g,ch=>String.fromCharCode(ch.charCodeAt(0)-0x60)).normalize('NFC');
  }
  function changeReading(doc,term,reading,scope){
    term=String(term||'').trim();reading=reading===null?null:String(reading||'').trim();
    if(!term||/[\r\n]/.test(term)|| (reading!==null&&(!reading||/[\r\n]/.test(reading))))throw Error('語句と読み方を一行で入力してください。');
    if(!['all',...programs].includes(scope))throw Error('対象番組が不正です。');
    const out=JSON.parse(JSON.stringify(doc||{}));
    if(['__proto__','constructor','prototype'].includes(term))throw Error('この語句は登録できません。');
    const old=typeof out[term]==='string'?{all:out[term]}:{...(out[term]||{})};
    if(reading===null&&!Object.hasOwn(old,scope))return doc;
    if(reading!==null&&Object.hasOwn(old,scope)&&readingKey(old[scope])===readingKey(reading))return doc;
    if(reading===null)delete old[scope];else old[scope]=reading;
    if(Object.keys(old).length===0)delete out[term];
    else out[term]=Object.keys(old).length===1&&Object.hasOwn(old,'all')?old.all:old;
    return out;
  }
  return {keys,programs,formURL,saveDirection,saveExclusion,exclusionRows,deleteDirection,changeReading};
});
