(() => {
const app=document.querySelector('#app'),back=document.querySelector('#back'),tg=window.Telegram?.WebApp;
tg?.ready();tg?.expand();
let page='home',stack=[];
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n};
const btn=(label,fn)=>{const n=el('button',label,'tile');n.onclick=fn;return n};
function go(p){stack.push(page);page=p;render()}
function prev(){if(stack.length){page=stack.pop();render()}}
back.onclick=prev;tg?.BackButton?.onClick(prev);
function prose(lines){const p=el('section',undefined,'paper');lines.forEach(t=>p.append(el('p',t)));app.append(p)}
function menu(title,items,fn){app.append(el('h1',title));const g=el('div',undefined,'grid');items.forEach((v,i)=>g.append(btn(v,()=>fn(i))));app.append(g)}
function render(){app.replaceChildren();back.hidden=!stack.length;if(stack.length)tg?.BackButton?.show();else tg?.BackButton?.hide();
if(page==='home'){app.append(el('h1','From ur Sheesh'));prose(content.home);menu('Explore',['6 July, 2027','Awwrchieves','Open when letters','Mini Surprises'],i=>go(['capsule','archive','letters','surprises'][i]));}
else if(page==='letters'){prose(content.lettersIntro);menu('Open when letters',content.letters,i=>go('letter:'+i));}
else if(page.startsWith('letter:')){let i=+page.split(':')[1];app.append(el('h1',content.letters[i]));if(i===7){prose(content.sleep);app.append(btn('One: When the reason is me... or us.',()=>go('missing')),btn('Two: When the reason is something else...',()=>go('missing')))}else prose(['Letter awaiting verified transcription.']);}
else if(page==='capsule'){app.append(el('h1','6 July, 2027'));prose(['Time capsule — preview and countdown coming next.']);}
else if(page==='archive'||page==='surprises'){menu(page==='archive'?'Awwrchieves':'Mini Surprises',content[page],i=>go(page+':'+i));}
else if(page.includes(':')){let [group,i]=page.split(':');app.append(el('h1',content[group][+i]));prose(['Content and artwork awaiting verified transcription.']);}
else prose(['Branch awaiting verified transcription.']);
}
render();
})();