// Optional media. No autoplay; missing assets are safe.
(() => {
let config={audio:{},images:{},links:{}}, audio=new Audio(), current='', volume=.5;
audio.volume=volume;
fetch('assets.json').then(r=>r.ok?r.json():{}).then(c=>{config=c}).catch(()=>{});
function stop(){audio.pause();current=''}
function play(section){const src=config.audio?.[section];if(!src)return false;if(current!==section){audio.src=src;current=section}audio.play().catch(()=>{});return true}
window.scrapMedia={play,stop,config:()=>config,toggle(section){if(current===section&&!audio.paused){audio.pause();return 'Paused'}return play(section)?'Playing':'No track added'},mute(){audio.muted=!audio.muted;return audio.muted},volume(v){volume=Math.max(0,Math.min(1,v));audio.volume=volume}};
})();