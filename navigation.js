(()=>{'use strict';
 const nav=document.querySelector('.radio-tabs');
 if(!nav)return;
 function show(name){
  const view=document.getElementById('view-'+name);
  if(!view)return;
  document.querySelectorAll('.radio-view').forEach(el=>el.hidden=el!==view);
  nav.querySelectorAll('[data-show-view]').forEach(b=>b.setAttribute('aria-current',b.dataset.showView===name?'page':'false'));
  window.dispatchEvent(new CustomEvent('radio-view-changed',{detail:name}));
 }
 document.querySelectorAll('[data-show-view]').forEach(b=>b.addEventListener('click',()=>show(b.dataset.showView)));
})();