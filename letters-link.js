(()=>{'use strict';
const A=window.RadioManagement,el=id=>document.getElementById(id);
function cached(){try{return A.formURL(JSON.parse(localStorage.getItem(A.keys.letters)||'null'));}catch{return '';}}
function refresh(){
 const url=cached();

 if(el('letters-open')){el('letters-open').href=url||'#';el('letters-open').hidden=!url;el('letters-setup').hidden=!!url;if(!el('letters-url').value)el('letters-url').value=url;}
 const frame=el('letters-frame');
 if(frame&&!el('view-letters')?.hidden){const embedded=url.startsWith('https://docs.google.com/')?url+(url.includes('?')?'&':'?')+'embedded=true':'';frame.hidden=!embedded;if(embedded&&frame.getAttribute('src')!==embedded)frame.src=embedded;}
}
if(el('letters-save'))el('letters-save').onclick=()=>{
 const url=A.formURL(el('letters-url').value.trim());
 if(!url){el('letters-status').textContent='Googleフォームの回答用URLを入力してください。';return;}
 try{localStorage.setItem(A.keys.letters,JSON.stringify(url));el('letters-status').textContent='保存しました。';refresh();}catch{el('letters-status').textContent='端末に保存できませんでした。';}
};
refresh();window.addEventListener('radio-letters-updated',refresh);window.addEventListener('radio-view-changed',e=>{if(e.detail==='letters')refresh();});window.addEventListener('storage',e=>{if(e.key===A.keys.letters)refresh();});
})();
