(() => {
"use strict";
const languages=[['zh-CN','简体中文'],['en','English'],['vi','Tiếng Việt'],['es','Español'],['pt','Português'],['ja','日本語']];
const dictionary=window.XuhangTranslations||{};
let language='zh-CN';try{const saved=localStorage.getItem('xuhang-language');if(languages.some(([code])=>code===saved))language=saved;}catch{}
const originals=new WeakMap();const attributeOriginals=new WeakMap();
const excluded=node=>node.parentElement?.closest('script,style,textarea,svg,[data-no-i18n],.order-id,[data-private-value]');
const escapeRegex=value=>value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
let translationIndex=-2,phrasePattern,templatePatterns=[];
function translate(value){
 const index=languages.findIndex(([code])=>code===language)-1;if(index<0)return value;
 const trimmed=value.trim();const exact=dictionary[trimmed]?.[index];if(exact)return value.replace(trimmed,exact);
 if(translationIndex!==index){translationIndex=index;const keys=Object.keys(dictionary).filter(key=>dictionary[key]?.[index]&&!/\{[a-zA-Z0-9_]+\}/.test(key)).sort((a,b)=>b.length-a.length);phrasePattern=new RegExp(keys.map(escapeRegex).join('|'),'g');templatePatterns=Object.keys(dictionary).filter(key=>/\{[a-zA-Z0-9_]+\}/.test(key)&&dictionary[key]?.[index]).map(key=>{const tokens=key.match(/\{[a-zA-Z0-9_]+\}/g);return {pattern:new RegExp('^'+key.split(/\{[a-zA-Z0-9_]+\}/).map(escapeRegex).join('(.*?)')+'$'),tokens,text:dictionary[key][index]};});}
 for(const template of templatePatterns){const match=trimmed.match(template.pattern);if(match){let output=template.text;template.tokens.forEach((token,i)=>{output=output.replace(token,match[i+1]);});return value.replace(trimmed,output);}}
 return phrasePattern?value.replace(phrasePattern,key=>dictionary[key][index]):value;
}
function apply(root=document.body){
 const walker=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let node;
 while((node=walker.nextNode())){if(excluded(node)||!node.nodeValue.trim())continue;const current=node.nodeValue;let saved=originals.get(node);if(!saved||current!==saved.rendered)saved={source:current};const translated=translate(saved.source);if(current!==translated)node.nodeValue=translated;saved.rendered=translated;originals.set(node,saved);}
 for(const el of root.querySelectorAll('[placeholder],[title],[aria-label]')){if(el.closest('[data-no-i18n]'))continue;let saved=attributeOriginals.get(el)||{};for(const attr of ['placeholder','title','aria-label']){if(!el.hasAttribute(attr))continue;const current=el.getAttribute(attr);if(!saved[attr]||current!==saved[attr].rendered)saved[attr]={source:current};const translated=translate(saved[attr].source);if(current!==translated)el.setAttribute(attr,translated);saved[attr].rendered=translated;}attributeOriginals.set(el,saved);}
 document.documentElement.lang=language;
 document.title=translate(document.title); 
}
const originalTitle=document.title;
function selectLanguage(code){if(!languages.some(([value])=>value===code))return;language=code;document.title=originalTitle;try{localStorage.setItem('xuhang-language',code);}catch{}for(const select of document.querySelectorAll('[data-language-select]'))select.value=code;apply();window.dispatchEvent(new CustomEvent('xuhang-language-change',{detail:code}));}
const originalConfirm=window.confirm.bind(window),originalAlert=window.alert.bind(window);window.confirm=message=>originalConfirm(translate(message));window.alert=message=>originalAlert(translate(message));
window.XuhangI18n={get language(){return language;},t:translate,setLanguage:selectLanguage};
function selector(){const select=document.createElement('select');select.dataset.languageSelect='';select.setAttribute('aria-label','界面语言');select.className='language-select';for(const [code,name]of languages){const option=document.createElement('option');option.value=code;option.textContent=name;select.append(option);}select.value=language;select.addEventListener('change',()=>selectLanguage(select.value));return select;}
const top=document.querySelector('.dashboard-tools')||document.querySelector('.top-inner nav')||document.querySelector('.mast-inner');if(top){const group=document.createElement('div');group.className='language-control';const icon=document.createElement('span');icon.textContent='🌐';icon.setAttribute('aria-hidden','true');group.append(icon,selector());top.append(group);}
const settings=document.getElementById('settings');if(settings){const section=document.createElement('section'),heading=document.createElement('h3'),label=document.createElement('label');heading.textContent='语言设置';label.textContent='界面语言';label.append(selector());section.append(heading,label);settings.insertBefore(section,settings.firstChild.nextSibling);}
apply();let queued=false;const observer=new MutationObserver(()=>{if(queued)return;queued=true;queueMicrotask(()=>{observer.disconnect();apply();queued=false;observer.observe(document.body,{childList:true,subtree:true,characterData:true});});});observer.observe(document.body,{childList:true,subtree:true,characterData:true});
})();
