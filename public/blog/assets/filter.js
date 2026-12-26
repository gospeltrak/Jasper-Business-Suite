const q=document.querySelector('input[type="search"]'), fs=[...document.querySelectorAll('[data-cat]')], gs=[...document.querySelectorAll('[data-guide]')], count=document.querySelector('.results'), empty=document.querySelector('.empty');
let cat='all';
function apply(){ const phrase=q.value.trim().toLocaleLowerCase('sw');let n=0;gs.forEach(g=>{g.hidden=!(g.textContent.toLocaleLowerCase('sw').includes(phrase)&&(cat==='all'||cat===g.dataset.guide));if(!g.hidden)n++});count.textContent=(document.documentElement.lang==='en'?'Articles: ':'Makala: ')+n;empty.hidden=n>0}
q.addEventListener('input',apply);fs.forEach(b=>b.addEventListener('click',()=>{cat=b.dataset.cat;fs.forEach(x=>x.setAttribute('aria-pressed',String(x===b)));apply()}));
