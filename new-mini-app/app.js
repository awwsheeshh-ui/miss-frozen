(() => {
const app=document.querySelector('#app'),bar=document.querySelector('#bar'),back=document.querySelector('#back'),lock=document.querySelector('#lock'),tg=window.Telegram?.WebApp;
tg?.ready();tg?.expand();tg?.setHeaderColor?.('#fff0f6');tg?.setBackgroundColor?.('#fff0f6');
let unlocked=false,page='home',stack=[],timer=null,opened=false,chapter=0;
const el=(tag,t,c)=>{const n=document.createElement(tag);if(t!==undefined)n.textContent=t;if(c)n.className=c;return n};
const btn=(label,fn,cls='action')=>{const n=el('button',label,cls);n.type='button';n.onclick=fn;return n};
function gate(){window.scrapMedia?.stop();unlocked=false;page='home';stack=[];clearInterval(timer);bar.hidden=true;tg?.BackButton?.hide();app.replaceChildren();
const card=el('section',undefined,'lockcard');card.append(el('div','🤍 🩷 🤍'),el('h1','A little secret'),el('p','Enter the passcode to open your little world.'));
const form=el('form'),input=el('input',undefined,'pin');input.type='password';input.inputMode='numeric';input.pattern='[0-9]{4}';input.maxLength=4;input.autocomplete='off';input.setAttribute('aria-label','Four digit passcode');input.placeholder='••••';
const error=el('p','','error');error.setAttribute('role','alert');const submit=el('button','Unlock ♡','action');submit.type='submit';form.append(input,submit,error);card.append(form);app.append(card);
form.onsubmit=e=>{e.preventDefault();if(input.value==='7878'){unlocked=true;bar.hidden=false;render()}else{error.textContent='Incorrect code. Please try again.';input.value='';input.focus()}}}
function go(p){if(!unlocked)return;stack.push(page);page=p;render()}
function prev(){if(unlocked&&stack.length){page=stack.pop();render()}}
back.onclick=prev;lock.onclick=gate;tg?.BackButton?.onClick(prev);
function paper(t){const p=el('section',undefined,'paper');String(t).split('\n').forEach(s=>p.append(el('p',s||' ')));app.append(p);return p}
function menu(title,items,fn,symbol='🩷'){app.append(el('h2',title));const g=el('div',undefined,'grid');items.forEach((v,i)=>{const n=btn('',()=>fn(i),'tile');n.append(el('span',symbol,'symbol'),el('span',v));g.append(n)});app.append(g)}
function title(t){app.append(el('h1',t))}
function missing(t='This passage is awaiting verified transcription.'){paper(t)}
function reveal(label,icon,fn){const p=el('section',undefined,'paper envelope-card');p.append(el('span',icon,'envelope'));const b=btn(label,()=>{b.remove();fn()});p.append(b);app.append(p)}
function collection(i,n){const seen=new Set(),counter=el('p','0 / '+n,'count');app.append(counter);const grid=el('div',undefined,'grid');app.append(grid);for(let j=0;j<n;j++){const b=btn((i===5?'🎁':'🩷')+' '+(j+1),()=>{seen.add(j);counter.textContent=seen.size+' / '+n;b.classList.add('revealed');detail.replaceChildren(el('h2',(i===5?'Wish ':'Kiss ')+(j+1)),el('p','Original message awaiting verified transcription.'));},'tile');grid.append(b)}const detail=el('section',undefined,'paper');app.append(detail)}
function render(){if(!unlocked)return;clearInterval(timer);app.replaceChildren();back.hidden=!stack.length;if(stack.length)tg?.BackButton?.show();else tg?.BackButton?.hide();window.scrollTo(0,0);
const music=btn('♫ Music',()=>{music.textContent=window.scrapMedia?.toggle(page.split(':')[0])||'No track added'},'music-control');app.append(music);
if(page==='home'){title('From ur Sheesh');paper(content.home.join('\n'));menu('Explore',['6 July, 2027','Awwrchieves','Open when letters','Mini Surprises'],i=>go(['capsule','archive','letters','surprises'][i]),'🎀')}
else if(page==='letters'){paper(content.lettersIntro.join('\n'));let start=chapter?4:0,end=chapter?9:4;menu('Open when letters',content.letters.slice(start,end),i=>go('letter:'+ (i+start)),'💌');app.append(btn(chapter?'← Previous page':'Next page →',()=>{chapter=chapter?0:1;render()}))}
else if(page.startsWith('letter:')){let i=+page.split(':')[1];title(content.letters[i]);reveal('Open envelope','💌',()=>{if(i===7){paper(content.sleep.join('\n'));menu('Choose a page',['One: When the reason is me... or us.','Two: When the reason is something else...'],j=>go('sleep:'+j),'🌙')}else if(i===8){menu('Choose a page',['When someone else hurt u','When tonight feels too heavy'],j=>go('cry:'+j),'🌧️');paper("Hey mumma...\nCome here.\n"+extra.cry.split('Come here.\n').slice(1).join('Come here.\n'))}else if(i===2)paper(extra.hug);else if(i===3)paper(extra.kiss);else if(i===5)paper(extra.mad);else if(i===6){paper(extra.hurt);menu('Choose a page',['If I hurt you...','If you hurt me...'],j=>go('hurt:'+j),'💌')}else missing()})}
else if(page.startsWith('sleep:')){title('Open when u can’t sleep');paper(page==='sleep:0'?extra.sleepOne:extra.sleepTwo);app.append(btn('Back to choices',prev))}
else if(page.startsWith('cry:')){title('Open when u feel like crying');if(page==='cry:0')paper(extra.cry);else{paper(extra.cryTwo)} }
else if(page.startsWith('hurt:')){title('Open when ur hurt cz of me');paper(page==='hurt:0'?extra.hurtOne:extra.hurtTwo)}
else if(page==='capsule'){title('6 July, 2027');paper(extra.capsule);const p=el('section',undefined,'paper'),clock=el('p','','count');p.append(el('span','🎁','envelope'),clock);app.append(p);const tick=()=>{let d=new Date('2027-07-06T00:00:00+05:30').getTime()-Date.now();if(d<=0){clock.textContent='The capsule date has arrived.';return}let s=Math.floor(d/1000);clock.textContent=Math.floor(s/86400)+' days '+Math.floor(s%86400/3600)+' hours '+Math.floor(s%3600/60)+' minutes'};tick();timer=setInterval(tick,1000)}
else if(page==='archive'){title('Awwrchieves');paper(extra.archiveIntro);menu('Random Moments',content.archive,i=>go('archive:'+i),'📖')}
else if(page==='surprises'){title('Mini Surprises');paper(extra.surpriseIntro);menu('Surprises',content.surprises,i=>go('surprises:'+i),'🎁')}
else if(page.startsWith('archive:')){let i=+page.split(':')[1];title(content.archive[i]);if(i===0)paper(extra.april);else if(i===1)paper(extra.anya);else if(i===2)paper(extra.cute);else if(i===3){paper(extra.contractMemory);paper(extra.contract);missing('Contract artwork and clauses await a clear original image.');paper(extra.contractEnd)}else if(i===7)paper(extra.may16);else if(i===8){paper(extra.may18);const url=window.scrapMedia?.config().links?.may18;if(typeof url==='string' && url.startsWith('https://')){const a=el('a','Revisit dat nyt');a.href=url;a.target='_blank';a.rel='noopener noreferrer';app.append(a)}else app.append(btn('Revisit dat nyt — link not added',()=>{}));}else if(i===5||i===6){let n=i===5?6:10;collection(i,n)}else missing('Text and artwork await verified transcription.')}
else if(page.startsWith('surprises:')){let i=+page.split(':')[1];title(content.surprises[i]);if(i===0){paper(extra.five);menu('Five promises',Array.from({length:5},(_,j)=>'Promise '+(j+1)),j=>go('missing:'+j),'🎀')}else if(i===2){paper(extra.six);reveal('Open bouquet','💐',()=>missing('Bouquet artwork and remaining text await verification.'))}else if(i===7){paper(extra.seven);reveal('Open letter','💌',()=>missing('Letter continuation awaits verification.'))}else missing('This surprise awaits verified content or its original link.')}
else if(page.startsWith('missing:')){title('A little surprise');missing()}
}
gate();
})();