(() => {
const app=document.querySelector('#app'),bar=document.querySelector('#bar'),back=document.querySelector('#back'),lock=document.querySelector('#lock'),tg=window.Telegram?.WebApp;
tg?.ready();tg?.expand();tg?.setHeaderColor?.('#fff0f6');tg?.setBackgroundColor?.('#fff0f6');
let unlocked=false,page='home',stack=[],timer=null;
const el=(tag,text,cls)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n};
const button=(label,fn,cls='action')=>{const n=el('button',label,cls);n.type='button';n.onclick=fn;return n};
function gate(){unlocked=false;page='home';stack=[];clearInterval(timer);bar.hidden=true;tg?.BackButton?.hide();app.replaceChildren();
const card=el('section',undefined,'lockcard');card.append(el('div','🤍 🩷 🤍'),el('h1','A little secret'),el('p','Enter the passcode to open your little world.'));
const form=el('form'),input=el('input',undefined,'pin');input.type='password';input.inputMode='numeric';input.pattern='[0-9]{4}';input.maxLength=4;input.autocomplete='off';input.setAttribute('aria-label','Four digit passcode');input.placeholder='••••';
const error=el('p','','error');error.setAttribute('role','alert');const submit=el('button','Unlock ♡','action');submit.type='submit';form.append(input,submit,error);card.append(form);app.append(card);
form.onsubmit=e=>{e.preventDefault();if(input.value==='7878'){unlocked=true;bar.hidden=false;render()}else{error.textContent='Incorrect code. Please try again.';input.value='';input.focus()}}}
function go(p){if(!unlocked)return;stack.push(page);page=p;render()}
function prev(){if(unlocked&&stack.length){page=stack.pop();render()}}
back.onclick=prev;lock.onclick=gate;tg?.BackButton?.onClick(prev);
function prose(lines){const p=el('section',undefined,'paper');lines.forEach(t=>p.append(el('p',t)));app.append(p)}
function menu(title,items,fn,symbol){app.append(el('h1',title));const g=el('div',undefined,'grid');items.forEach((v,i)=>{const n=button('',()=>fn(i),'tile');n.append(el('span',symbol||'🩷','symbol'),el('span',v));g.append(n)});app.append(g)}
function render(){if(!unlocked)return;clearInterval(timer);app.replaceChildren();back.hidden=!stack.length;if(stack.length)tg?.BackButton?.show();else tg?.BackButton?.hide();window.scrollTo(0,0);
if(page==='home'){app.append(el('h1','From ur Sheesh'));prose(content.home);menu('Explore',['6 July, 2027','Awwrchieves','Open when letters','Mini Surprises'],i=>go(['capsule','archive','letters','surprises'][i]),'🤍');}
else if(page==='letters'){prose(content.lettersIntro);menu('Open when letters',content.letters,i=>go('letter:'+i),'💌');}
else if(page.startsWith('letter:')){let i=+page.split(':')[1];app.append(el('h1',content.letters[i]));const p=el('section',undefined,'paper envelope-card');p.append(el('span','💌','envelope'));app.append(p);const body=el('div');const open=button('Open envelope',()=>{open.remove();if(i===7){prose(content.sleep);app.append(button('One: When the reason is me... or us.',()=>go('sleep:0')),button('Two: When the reason is something else...',()=>go('sleep:1')))}else prose(['Letter content awaiting verified transcription.'])});p.append(open);}
else if(page.startsWith('sleep:')){app.append(el('h1','Open when u can’t sleep'));prose(['This branch is awaiting verified transcription.']);}
else if(page==='capsule'){app.append(el('h1','🎀 6 July, 2027'));const p=el('section',undefined,'paper');const clock=el('p','','count');p.append(el('p','A birthday time capsule'),el('span','🎁','envelope'),clock);app.append(p);const tick=()=>{let d=new Date('2027-07-06T00:00:00+05:30').getTime()-Date.now();if(d<=0){clock.textContent='The date has arrived. Capsule content is not configured yet.';return}let s=Math.floor(d/1000);clock.textContent=Math.floor(s/86400)+' days '+Math.floor(s%86400/3600)+' hours '+Math.floor(s%3600/60)+' minutes'};tick();timer=setInterval(tick,1000);}
else if(page==='archive'||page==='surprises'){menu(page==='archive'?'Awwrchieves':'Mini Surprises',content[page],i=>go(page+':'+i),page==='archive'?'📖':'🎁');}
else if(page.includes(':')){let [group,i]=page.split(':');app.append(el('h1',content[group][+i]));prose(['Content and artwork awaiting verified transcription.']);}
}
gate();
})();