// Bot Studio motion helpers. No dependencies.
(function(){
var reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
var ease=function(t){return 1-Math.pow(1-t,3)};
function fmt(n,dec){return n.toLocaleString('en-US',{minimumFractionDigits:dec,maximumFractionDigits:dec})}
// KPI count-up: <b data-count="1284" data-dec="0">. Runs only when value changed (stored in sessionStorage).
function countUp(el){var to=parseFloat(el.dataset.count),dec=+el.dataset.dec||0,key='cu:'+(el.dataset.key||el.id||el.textContent);
 if(reduce||sessionStorage.getItem(key)==String(to)){el.textContent=fmt(to,dec);return}
 sessionStorage.setItem(key,String(to));var from=parseFloat(el.dataset.from)||0,t0=performance.now(),D=900;
 (function f(t){var p=Math.min(1,(t-t0)/D);el.textContent=fmt(from+(to-from)*ease(p),dec);if(p<1)requestAnimationFrame(f)})(t0)}
// Chart draw-in: give path class chart-line, sets --len
function prepCharts(){document.querySelectorAll('.chart-line').forEach(function(p){p.style.setProperty('--len',Math.ceil(p.getTotalLength()))})}
// Stagger index: sets --i on children of [data-stagger]
function stagger(){document.querySelectorAll('[data-stagger]').forEach(function(box){Array.prototype.forEach.call(box.children,function(c,i){c.style.setProperty('--i',i)})});
 document.querySelectorAll('.kpis').forEach(function(b){Array.prototype.forEach.call(b.children,function(c,i){c.style.setProperty('--i',i)})})}
// Skeleton -> content: swap with 240ms crossfade
window.skeletonToContent=function(box,html){if(reduce){box.innerHTML=html;return}var sk=box.firstElementChild;sk.classList.add('skel-out');
 setTimeout(function(){box.innerHTML=html;box.firstElementChild&&box.firstElementChild.animate([{opacity:0},{opacity:1}],{duration:240,easing:'cubic-bezier(.2,0,0,1)'})},240)};
// Toast: 240 in, 4s hold (pause on hover), 160 out
window.toast=function(root,node){root.appendChild(node);var t,left=4000,s;function start(){s=Date.now();t=setTimeout(close,left)}
 function close(){node.classList.add('leaving');setTimeout(function(){node.remove()},160)}
 node.addEventListener('mouseenter',function(){clearTimeout(t);left-=Date.now()-s;node.style.setProperty('animation-play-state','paused')});
 node.addEventListener('mouseleave',start);start()};
// Handoff: new system line pops (360ms) and the handoff bar rises; unread badge bumps
window.handoff=function(thread){var l=thread.querySelector('.sysline');l&&l.classList.add('handoff');var b=thread.querySelector('.handoff-bar');b&&b.classList.add('enter')};
document.addEventListener('DOMContentLoaded',function(){stagger();prepCharts();
 document.querySelectorAll('[data-count]').forEach(countUp);requestAnimationFrame(function(){document.documentElement.classList.add('is-ready')})});
})();
