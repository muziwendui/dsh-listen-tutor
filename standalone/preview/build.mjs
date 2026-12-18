// Create an isolated, offline UI fixture. No extension background code, credentials or network.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
let html=read('page.html');
for (const name of ['book','headset','note']) html=html.replaceAll(name.toUpperCase()+'_ICON','data:image/svg+xml;base64,'+Buffer.from(read(name+'.svg')).toString('base64'));
const css=read('../extension/panel.css')+`
:host { top:80px; right:14px }
.body { max-height:calc(100dvh - 166px); }
:host(.folded) { top:70px }
@media(max-width:820px) { :host,:host(.folded) { position:relative;display:block;inset:auto;width:calc(100% - 24px);margin:0 12px 12px; } .body{max-height:none} .grip{display:none} }
`;
const bundle=['core','voice-panel','study','content'].map(name=>read('../extension/'+name+'.js')).join('\n')
 .replace("mode: 'closed'","mode: 'open'")
 .replaceAll('location.href','courseURL').replace('globalThis.browser;', 'demo;')
 .replace("const css = el('link'); css.rel = 'stylesheet'; css.href = api.runtime.getURL('panel.css');",()=> "const css=el('style'); css.textContent="+JSON.stringify(css)+";")
 .replace("const frame = video?.getBoundingClientRect?.();", "document.body.style.setProperty('--rail',Math.min(preferredWidth,window.innerWidth*.48)+'px'); const frame = null;")
 .replace('Math.min(preferredWidth, Math.max(320, space))','Math.min(preferredWidth,Math.max(320,window.innerWidth*.48))')
 .replace(/if \(!confirm\('跟听会.*?return;/,"")
 .replace('    return { reset, observe,', '    return { begin, poll, reset, observe,')
 .replace(/function review\(description\) \{[\s\S]*?function showResult/, 'function review() { return Promise.resolve(true); }\n  function showResult')
 .replace('  const timer = setInterval(tick, 750);',`  const timer = setInterval(tick, 750);
  (async()=>{ confirmed=true; await load(); await ui.voice.begin(); await ui.voice.poll(); await runAI('ai.recent'); bodyTop(); })();
  function bodyTop(){root.querySelector('.body').scrollTop=0;}`)
 .replace("recording: '正在跟听'","recording: '模拟跟听'");
if (/api\.runtime\.getURL|globalThis\.browser|location\.href/.test(bundle)) throw Error('Check mock boundary');
mkdirSync(new URL('../dist/',import.meta.url), {recursive:true});
writeFileSync(new URL('../dist/listen-tutor-preview.html',import.meta.url),html.replace('<!--BUNDLE-->',()=>'<script>\n'+bundle+'\n</script>'));
