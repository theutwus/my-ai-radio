(()=>{'use strict';
const A=window.RadioManagement,el=id=>document.getElementById(id);
function cached(){try{return A.formURL(JSON.parse(localStorage.getItem(A.keys.letters)||'null'));}catch{return '';}}
function refresh(){
 const url=cached();
 if(el('letters-entry'))el('letters-entry').href=url||'letters.html';
 if(el('letters-open')){el('letters-open').href=url||'#';el('letters-open').hidden=!url;el('letters-setup').hidden=!!url;if(!el('letters-url').value)el('letters-url').value=url;}
}
if(el('letters-save'))el('letters-save').onclick=()=>{
 const url=A.formURL(el('letters-url').value.trim());
 if(!url){el('letters-status').textContent='Googleフォームの回答用URLを入力してください。';return;}
 try{localStorage.setItem(A.keys.letters,JSON.stringify(url));el('letters-status').textContent='保存しました。';refresh();}catch{el('letters-status').textContent='端末に保存できませんでした。';}
};
refresh();window.addEventListener('storage',e=>{if(e.key===A.keys.letters)refresh();});
})();
