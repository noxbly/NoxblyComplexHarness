// verify.js — HTML 결정론적 검증 (Playwright)
// 사용: node verify.js <file.html> [--viz] [--out <dir>]
//   --viz : window.__viz={MODS,select} 노출을 필수로 검사 (수학 시각화 페이지용)
//   --out : 스크린샷 저장 폴더 (기본: 현재 폴더)
//   --spa : SPA 빌드 결과 — 화면에 아무것도 안 그려졌으면 실패 (12-26)
//   --quality : HTML 품질 검사 (12-26) — 실패: DOCTYPE·lang·title·viewport(SPA 는 템플릿이라 건너뜀)·id 중복·깨진 이미지·
//               alt 없는 이미지·이름 없는 버튼/링크·이름표 없는 입력칸·768px 넘침 / 점수(경고만): 제목 구조·터치 크기·겹침·대비·글자 크기·placeholder 만 있는 입력칸
//               출력: "QUALITY_SCORE n" 한 줄 + "QUALITY_WARN …" 여러 줄
// 출력 마지막 줄: "VERIFY_RESULT PASS" 또는 "VERIFY_RESULT FAIL n" — 종료 코드도 0/1
const {chromium}=require('playwright');const path=require('path');const fs=require('fs');
const args=process.argv.slice(2);
const REQUIRE_VIZ=args.includes('--viz');
const REQUIRE_SPA=args.includes('--spa');
const QUALITY=args.includes('--quality');
// 12-27 E5: 디자인을 바꾼 이어서 수정 — 본문 글자 대비 3:1 미만은 경고가 아니라 실패(모델이 고침). 하네스가 그때만 붙임
const CONTRAST_FAIL=args.includes('--contrast-fail');
// 2027-01-01: 일부러 좁게 만드는 요청(모바일 화면 등)이면 하네스가 붙임 — 휴대폰 폭으로 묶인 본문을 실패로 보지 않음
const ALLOW_NARROW=args.includes('--allow-narrow');
// 2027-01-01: 마지막 시도면 하네스가 붙임 — 거의 안 보이는 글자를 실패로 보지 않음(경고 점수는 그대로)
const ALLOW_FAINT=args.includes('--allow-faint');
// 2027-01-01: 화면에 그려진 글자를 VISIBLE_TEXT 줄로 — 스크립트가 그린 글자도 하네스 내용 검사가 세게
const TEXT=args.includes('--text');
const oi=args.indexOf('--out');const OUT=oi>=0?args[oi+1]:'.';
const FILE=args.find((a,i)=>!a.startsWith('--')&&args[i-1]!=='--out')||'viz-template.html';
// ── 2027-01-01 눌러도 아무 일이 없는 버튼 — 페이지 스크립트보다 먼저 addEventListener 를 감싸 누르기 처리를 단 곳을 적어 둠 ──
function trackHandlers(){
  const PRESS=/^(click|dblclick|mousedown|mouseup|pointerdown|pointerup|touchstart|touchend|submit|toggle|contextmenu|mouseenter|mouseover|pointerenter|pointerover|focus|focusin|keydown|keyup)$/;
  const on=new WeakSet();const add=EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener=function(t,f,o){if(f&&PRESS.test(t))on.add(this||window);return add.call(this||window,t,f,o);};
  Object.defineProperty(window,'__nchPress',{value:e=>on.has(e),enumerable:false});
}
/** 누르기 처리가 자기·조상(위임)·문서 어디에도 없는 버튼. 확실한 것만 — 양식 안의 버튼·details·popover 는 브라우저가 처리하므로 뺌 */
function deadButtons(){
  const has=e=>window.__nchPress&&window.__nchPress(e);
  const ATTR=['onclick','ondblclick','onmousedown','onmouseup','onpointerdown','onpointerup','ontouchstart','ontouchend'];
  const dead=[];
  for(const b of document.querySelectorAll('button,[role="button"],input[type="button"]')){
    const r=b.getBoundingClientRect();
    if(!r.width||!r.height||b.disabled||b.closest('form,summary,label,a[href],dialog,mjx-container')||b.form)continue;
    if(['popovertarget','commandfor','disabled','aria-disabled'].some(a=>b.hasAttribute(a)))continue;
    const call=(b.getAttribute('onclick')||'').match(/^\s*(?:return\s+)?([A-Za-z_$][\w$]*)\s*\(/);
    let ok=false;
    if(call&&!/^(if|for|while|function|void|switch)$/.test(call[1])){let t;try{t=(0,eval)('typeof '+call[1]);}catch{t='object';}ok=t!=='undefined';}   // 없는 함수를 부르는 onclick
    else for(let e=b;e&&!ok;e=e.parentNode)ok=has(e)||ATTR.some(a=>typeof e[a]==='function');
    if(!call&&!ok)ok=has(window)||typeof window.onclick==='function'||[...b.querySelectorAll('*')].some(x=>has(x)||typeof x.onclick==='function');
    if(!ok)dead.push('"'+((b.innerText||b.value||b.getAttribute('aria-label')||'').trim().replace(/\s+/g,' ').slice(0,20)||b.tagName.toLowerCase())+'"');
  }
  return dead;
}
/** 넓은 화면에서 글이 휴대폰 폭(480px 이하)에 묶여 있으면 그 폭. 글이 적은 작은 앱(계산기·카운터)은 좁은 게 정상이라 뺌 */
function narrowBody(){
  let l=Infinity,r=0,n=0;const w=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);const g=document.createRange();
  while(w.nextNode()){const t=w.currentNode;if(!t.textContent.trim()||/^(SCRIPT|STYLE|NOSCRIPT)$/.test(t.parentNode.tagName))continue;
    g.selectNodeContents(t);const b=g.getBoundingClientRect();if(!b.width||!b.height)continue;l=Math.min(l,b.left);r=Math.max(r,b.right);n+=t.textContent.replace(/\s+/g,'').length;}
  return n>=150&&r-l<=480&&document.documentElement.scrollHeight>innerHeight?Math.round(r-l):0;
}
// ── 품질 검사 (12-26) — 페이지 안에서 실행. 실패(fails)는 모델이 고쳐야 하고, 경고(warns)는 점수만 깎음 ──
function pageQuality(opts){
  const fails=[],warns=[],cfails=[];
  const vis=e=>{const r=e.getBoundingClientRect();const cs=getComputedStyle(e);return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none'&&parseFloat(cs.opacity||'1')>0;};
  const desc=e=>{let s=e.tagName.toLowerCase();if(e.id)s+='#'+e.id;else if(e.classList.length)s+='.'+[...e.classList].slice(0,2).join('.');const tx=(e.innerText||e.value||e.getAttribute('placeholder')||'').trim().replace(/\s+/g,' ').slice(0,20);return tx?s+' "'+tx+'"':s;};
  const list=(a,n=5)=>a.slice(0,n).join(', ')+(a.length>n?' 외 '+(a.length-n)+'개':'');
  if(opts.head){
    if(document.compatMode==='BackCompat')fails.push('<!DOCTYPE html> 이 없음 — 파일 맨 첫 줄에 <!DOCTYPE html> 을 넣어');
    if(!(document.documentElement.getAttribute('lang')||'').trim())fails.push('<html> 에 lang 이 없음 — <html lang="ko"> 처럼 언어를 적어');
    if(!document.title.trim())fails.push('<title> 이 없거나 비어 있음 — <head> 에 페이지 내용을 나타내는 <title> 을 넣어');
    const vp=document.querySelector('meta[name="viewport"]');
    if(!vp||!/width\s*=\s*device-width/.test(vp.getAttribute('content')||''))fails.push('모바일 viewport 설정이 없음 — <head> 에 <meta name="viewport" content="width=device-width, initial-scale=1"> 을 넣어');
  }
  const ids={};for(const e of document.querySelectorAll('[id]'))ids[e.id]=(ids[e.id]||0)+1;
  const dup=Object.keys(ids).filter(k=>ids[k]>1);
  if(dup.length)fails.push('같은 id 가 여러 번 쓰임 — id 는 페이지에 하나씩만: '+list(dup.map(k=>'#'+k+' ('+ids[k]+'번)')));
  const imgs=[...document.querySelectorAll('img')];
  const broken=imgs.filter(i=>i.getAttribute('src')&&i.complete&&i.naturalWidth===0).map(i=>i.getAttribute('src').slice(0,60));
  if(broken.length)fails.push('깨진 이미지(불러오지 못함) — 없는 파일·주소를 쓰지 말고 지우거나 CSS·SVG 로 대신해: '+list(broken));
  const noAlt=imgs.filter(i=>!i.hasAttribute('alt')).map(i=>(i.getAttribute('src')||'img').slice(0,40));
  if(noAlt.length)fails.push('alt 가 없는 이미지 — 내용을 설명하는 alt="…"(장식이면 alt="")를 넣어: '+list(noAlt));
  const named=e=>{if((e.getAttribute('aria-label')||'').trim()||(e.getAttribute('title')||'').trim()||e.getAttribute('aria-labelledby'))return true;
    if((e.innerText||e.textContent||'').trim())return true;if(e.tagName==='INPUT'&&(e.value||'').trim())return true;
    return [...e.querySelectorAll('img[alt],svg title')].some(x=>(x.getAttribute('alt')||x.textContent||'').trim());};
  const nameless=[...document.querySelectorAll('button,a[href],[role="button"],input[type="button"],input[type="submit"]')].filter(e=>vis(e)&&!named(e)).map(desc);
  if(nameless.length)fails.push('이름이 없는 버튼·링크(아이콘만 있음) — 글자를 넣거나 aria-label="…" 을 붙여: '+list(nameless));
  const fields=[...document.querySelectorAll('input,select,textarea')].filter(e=>!['hidden','button','submit','reset','image'].includes((e.getAttribute('type')||'').toLowerCase())&&vis(e));
  const labelled=e=>(e.getAttribute('aria-label')||'').trim()||e.getAttribute('aria-labelledby')||(e.getAttribute('title')||'').trim()||e.closest('label')||(e.id&&document.querySelector('label[for="'+CSS.escape(e.id)+'"]'));
  const noLabel=fields.filter(e=>!labelled(e)&&!(e.getAttribute('placeholder')||'').trim()).map(desc);
  if(noLabel.length)fails.push('이름표가 없는 입력칸 — <label for="…"> 이나 aria-label="…" 을 붙여: '+list(noLabel));
  const phOnly=fields.filter(e=>!labelled(e)&&(e.getAttribute('placeholder')||'').trim()).map(desc);
  if(phOnly.length)warns.push(['placeholder 만 있는 입력칸(글자를 치면 이름이 사라짐) — aria-label 이나 <label> 권장: '+list(phOnly),5]);
  const hs=[...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(vis);
  const h1=hs.filter(h=>h.tagName==='H1').length;
  if(h1!==1)warns.push([h1?'<h1> 이 '+h1+'개 — 페이지 제목 <h1> 은 하나만':'<h1> 이 없음 — 페이지 제목을 <h1> 로',10]);
  let prev=0;const skip=[];for(const h of hs){const lv=+h.tagName[1];if(prev&&lv>prev+1)skip.push('h'+prev+'→h'+lv);prev=lv;}
  if(skip.length)warns.push(['제목 단계를 건너뜀(h2 다음 h4 등): '+list(skip),5]);
  if(opts.mobile){
    const tg=[...document.querySelectorAll('button,a[href],input,select,textarea,[role="button"]')].filter(vis);
    const small=tg.filter(e=>{const r=e.getBoundingClientRect();const inline=e.tagName==='A'&&getComputedStyle(e).display==='inline'&&e.closest('p,li');return !inline&&(r.height<32||r.width<32)&&!['checkbox','radio','range'].includes(e.type);}).map(e=>{const r=e.getBoundingClientRect();return desc(e)+' '+Math.round(r.width)+'×'+Math.round(r.height);});
    if(small.length)warns.push(['390px 화면에서 누르기 작은 버튼·입력칸(32px 미만): '+list(small),10]);
    const ov=[];for(let i=0;i<tg.length&&ov.length<5;i++){const a=tg[i].getBoundingClientRect();for(let j=i+1;j<tg.length;j++){if(tg[i].contains(tg[j])||tg[j].contains(tg[i]))continue;const b=tg[j].getBoundingClientRect();
      const w=Math.min(a.right,b.right)-Math.max(a.left,b.left),h=Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top);if(w>4&&h>4){ov.push(desc(tg[i])+' ↔ '+desc(tg[j]));break;}}}
    if(ov.length)warns.push(['390px 화면에서 서로 겹친 버튼·입력칸: '+list(ov),10]);
  } else {
    const rgb=s=>{const m=s.match(/rgba?\(([^)]+)\)/);if(!m)return null;const v=m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);return [v[0],v[1],v[2],v.length>3?v[3]:1];};
    const lum=c=>{const f=x=>{x/=255;return x<=0.03928?x/12.92:Math.pow((x+0.055)/1.055,2.4);};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
    const bgOf=e=>{for(let x=e;x;x=x.parentElement){const cs=getComputedStyle(x);if(cs.backgroundImage&&cs.backgroundImage!=='none')return null;const c=rgb(cs.backgroundColor);if(c&&c[3]>=0.9)return c;}return [255,255,255,1];};
    const low=[],tiny=[],bad=[];
    const els=[...document.body.querySelectorAll('*')].filter(e=>[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim())&&vis(e)).slice(0,400);
    for(const e of els){const cs=getComputedStyle(e);const fg=rgb(cs.color),bg=bgOf(e);const fs=parseFloat(cs.fontSize);
      if(fs<12)tiny.push(desc(e)+' '+fs+'px');
      if(!fg||!bg||fg[3]<0.5)continue;const L1=lum(fg),L2=lum(bg);const r=(Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05);
      const big=fs>=24||(fs>=18.66&&+cs.fontWeight>=700);if(r<(big?3:4.5))low.push(desc(e)+' '+r.toFixed(1)+':1');if(r<(big?2:3))bad.push(desc(e)+' '+r.toFixed(1)+':1');}
    if(opts.contrastFail&&bad.length)cfails.push('글자와 배경 대비가 너무 낮아 읽기 어려움(본문 3:1·큰 제목 2:1 미만) — 배경을 바꿨으면 글자색도 바꿔(어두운 배경엔 밝은 글자): '+list(bad));
    if(low.length)warns.push(['글자와 배경 대비가 낮음(4.5:1 미만) — 글자색을 더 진하게: '+list(low),10]);
    if(tiny.length)warns.push(['12px 보다 작은 글자: '+list(tiny),5]);
    // 12-27 B3: 완성도 — 문법·접근성만 봐서 메뉴 3개·이름·가격뿐인 빈약한 결과도 100점이던 것 (시각화 페이지는 그림 위주라 뺌)
    if(!opts.viz){
      const chars=(document.body.innerText||'').replace(/\s+/g,'').length;
      const items=document.querySelectorAll('li,tr,article,[class*="item"],[class*="card"],[class*="menu-"],[class*="row"]').length;
      // 버튼·입력·그림이 있는 앱(카운터·계산기 등)은 글자가 적은 게 정상 — 글을 보여 주는 페이지(메뉴판·소개·설명)만 봄
      const app=!!document.querySelector('button,input,select,textarea,canvas,svg');
      if(app){}
      else if(chars<120&&items<4)warns.push(['내용이 빈약함 — 화면 글자가 '+chars+'자뿐: 요청 주제에 맞는 제목·설명·항목을 더 채워',15]);
      else if(chars<300&&items<4)warns.push(['내용이 빈약함 — 글자 '+chars+'자·항목 '+items+'개: 분류·항목·설명을 더 채워',10]);
      const edge=els.filter(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.left<6&&getComputedStyle(e).position!=='fixed';}).slice(0,3).map(e=>desc(e));
      if(edge.length)warns.push(['본문이 화면 왼쪽 끝에 붙음(여백 0) — body 나 바깥 영역에 padding·margin 을 줘: '+list(edge),5]);
      // 화면을 격자로 찍어 html·body 바탕만 보이는 점의 비율 (전체 배경 상자·사진은 내용으로 침)
      let empty=0,total=0;const GX=24,GY=16,W=innerWidth,H=Math.min(innerHeight,document.documentElement.scrollHeight);
      for(let i=0;i<GX;i++)for(let j=0;j<GY;j++){const el=document.elementFromPoint((i+.5)*W/GX,(j+.5)*H/GY);total++;if(!el||el===document.body||el===document.documentElement)empty++;}
      const used=Math.round((1-empty/Math.max(1,total))*100);
      if(used<20)warns.push(['화면 대부분이 빈 공간(내용이 차지하는 비율 '+used+'%) — 내용을 늘리거나 영역·글자 크기를 키워',5]);
    }
  }
  return {fails,warns,cfails};
}
// 12-27 D5: 사진·그라데이션·반투명 면 위 글자 대비 — 계산된 배경색이 없어 위 검사(pageQuality)가 건너뛰던 곳을 실제 픽셀로 잰다.
// 그 글자만 잠시 투명하게 하고 화면을 찍어, 글자 자리의 배경 픽셀과 글자색의 대비를 본다(어두운 쪽 20% 기준). 글자 그림자가 있으면 기준을 낮춤.
/** 거의 안 보이는 글자(대비 2:1 미만) — 2027-01-01: 밝은 회색 버튼 위 흰 글자(1.1:1)도 경고만 받고 통과한 일.
 * 계산된 색으로 후보를 고르고, 화면에서 글자만 지운 실제 배경 픽셀로 확인한 것만. 가려진·접힌·비활성·장식 글자는 뺌 */
async function faintText(p){
  const cands=await p.evaluate(()=>{
    const rgb=s=>{const m=s&&s.match(/rgba?\(([^)]+)\)/);if(!m)return null;const v=m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);return [v[0],v[1],v[2],v.length>3?v[3]:1];};
    const lum=c=>{const f=x=>{x/=255;return x<=0.03928?x/12.92:Math.pow((x+0.055)/1.055,2.4);};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
    const ratio=(a,b)=>{const x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);};
    const seen=new Map();let n=0;
    for(const e of document.body.querySelectorAll('*')){
      if(n>=12)break;
      const own=[...e.childNodes].filter(t=>t.nodeType===3).map(t=>t.textContent).join('').trim();
      if((own.match(/[\p{L}\p{N}]/gu)||[]).length<2||e.closest('svg,[aria-hidden="true"],[disabled],[aria-disabled="true"],mjx-container'))continue;
      const r=e.getBoundingClientRect(),cs=getComputedStyle(e);if(r.width<4||r.height<4||cs.visibility==='hidden'||(cs.textShadow&&cs.textShadow!=='none'))continue;
      const fg=rgb(cs.webkitTextFillColor||cs.color);if(!fg||fg[3]<0.5)continue;
      let op=1,bg=[255,255,255,1];for(let x=e;x;x=x.parentElement)op*=+getComputedStyle(x).opacity;if(op<0.9)continue;
      for(let x=e;x;x=x.parentElement){const c=getComputedStyle(x);if(c.backgroundImage&&c.backgroundImage!=='none'){bg=null;break;}const k=rgb(c.backgroundColor);if(k&&k[3]>=0.9){bg=k;break;}if(k&&k[3]>0.02){bg=null;break;}}
      if(bg&&ratio(fg,bg)>=2)continue;
      const key=e.tagName+'.'+e.className+'|'+cs.color+'|'+(bg||'img');const had=seen.get(key);if(had){had.more++;continue;}
      e.setAttribute('data-nch-ft',String(n));seen.set(key,{i:n++,fg,more:0,name:'"'+own.replace(/\s+/g,' ').slice(0,20)+'"'});
    }
    return [...seen.values()];});
  const out=[];
  for(const c of cands){
    const q='[data-nch-ft="'+c.i+'"]';
    const box=await p.evaluate(q=>{const e=document.querySelector(q);if(!e)return null;e.scrollIntoView({block:'center',behavior:'instant'});
      const g=document.createRange();g.selectNodeContents([...e.childNodes].find(t=>t.nodeType===3&&t.textContent.trim()));const r=g.getClientRects()[0];if(!r)return null;
      const x=Math.max(0,r.left),y=Math.max(0,r.top),w=Math.min(innerWidth,r.right)-x,h=Math.min(innerHeight,r.bottom)-y;if(w<4||h<4)return null;
      const t=document.elementFromPoint(x+w/2,y+h/2);return t&&(t===e||e.contains(t))?{x,y,width:w,height:h}:null;},q);   // 다른 것에 가려짐·접힘이면 뺌
    if(!box)continue;
    const st=await p.addStyleTag({content:q+'{color:transparent!important;-webkit-text-fill-color:transparent!important;transition:none!important}'});
    await p.waitForTimeout(40);
    const shot=await p.screenshot({type:'png',clip:box});await st.evaluate(n=>n.remove());
    const r=await p.evaluate(async({src,fg})=>{const img=await new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=no;i.src=src;});
      const cv=document.createElement('canvas');cv.width=img.width;cv.height=img.height;const x=cv.getContext('2d',{willReadFrequently:true});x.drawImage(img,0,0);
      const lum=c=>{const f=x=>{x/=255;return x<=0.03928?x/12.92:Math.pow((x+0.055)/1.055,2.4);};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
      const L=lum(fg),rs=[];for(let a=0;a<8;a++)for(let b=0;b<4;b++){const d=x.getImageData(Math.floor((a+.5)*img.width/8),Math.floor((b+.5)*img.height/4),1,1).data,M=lum(d);rs.push((Math.max(L,M)+0.05)/(Math.min(L,M)+0.05));}
      return rs.sort((u,v)=>u-v)[16];},{src:'data:image/png;base64,'+shot.toString('base64'),fg:c.fg});
    if(r<2)out.push(c.name+' '+r.toFixed(1)+':1'+(c.more?' 외 같은 모양 '+c.more+'개':''));
  }
  return out;
}
async function pixelContrast(p){
  const cands=await p.evaluate(()=>{
    const rgb=s=>{const m=s&&s.match(/rgba?\(([^)]+)\)/);if(!m)return null;const v=m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);return [v[0],v[1],v[2],v.length>3?v[3]:1];};
    const needsPixels=e=>{for(let x=e;x;x=x.parentElement){const cs=getComputedStyle(x);if(cs.backgroundImage&&cs.backgroundImage!=='none')return true;const c=rgb(cs.backgroundColor);if(c&&c[3]>=0.9)return false;if(c&&c[3]>0.02)return true;}return false;};
    const out=[];let n=0;
    for(const e of document.body.querySelectorAll('*')){
      if(out.length>=60)break;
      if(![...e.childNodes].some(t=>t.nodeType===3&&t.textContent.trim()))continue;
      const r=e.getBoundingClientRect();const cs=getComputedStyle(e);
      if(r.width<4||r.height<4||cs.visibility==='hidden'||+cs.opacity<0.1||r.bottom<0||r.top>innerHeight||r.left>innerWidth)continue;
      if(!needsPixels(e))continue;
      const fg=rgb(cs.color);if(!fg||fg[3]<0.5)continue;
      const fs=parseFloat(cs.fontSize);
      e.setAttribute('data-nch-pc',String(n));
      const tx=(e.innerText||'').trim().replace(/\s+/g,' ').slice(0,20);
      out.push({i:n++,x:Math.max(0,r.left),y:Math.max(0,r.top),w:Math.min(r.width,innerWidth-Math.max(0,r.left)),h:Math.min(r.height,innerHeight-Math.max(0,r.top)),fg,big:fs>=24||(fs>=18.66&&+cs.fontWeight>=700),shadow:!!cs.textShadow&&cs.textShadow!=='none',name:e.tagName.toLowerCase()+(tx?' "'+tx+'"':'')});
    }
    return out;});
  if(!cands.length)return {low:[],bad:[],n:0};
  const st=await p.addStyleTag({content:'[data-nch-pc]{color:transparent!important;-webkit-text-fill-color:transparent!important;text-shadow:none!important;caret-color:transparent!important}'});
  await p.waitForTimeout(60);
  const shot=await p.screenshot({type:'png'});
  await st.evaluate(n=>n.remove());
  await p.evaluate(()=>document.querySelectorAll('[data-nch-pc]').forEach(e=>e.removeAttribute('data-nch-pc')));
  const ratios=await p.evaluate(async({src,cands})=>{
    const img=await new Promise((ok,no)=>{const i=new Image();i.onload=()=>ok(i);i.onerror=no;i.src=src;});
    const cv=document.createElement('canvas');cv.width=img.width;cv.height=img.height;const ctx=cv.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0);
    const lum=c=>{const f=x=>{x/=255;return x<=0.03928?x/12.92:Math.pow((x+0.055)/1.055,2.4);};return 0.2126*f(c[0])+0.7152*f(c[1])+0.0722*f(c[2]);};
    return cands.map(c=>{const L1=lum(c.fg);const rs=[];
      for(let a=0;a<6;a++)for(let b=0;b<4;b++){const x=Math.min(img.width-1,Math.round(c.x+(a+.5)*c.w/6)),y=Math.min(img.height-1,Math.round(c.y+(b+.5)*c.h/4));const d=ctx.getImageData(x,y,1,1).data;const L2=lum([d[0],d[1],d[2]]);rs.push((Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05));}
      rs.sort((u,v)=>u-v);return rs[Math.floor(rs.length*0.2)];});
  },{src:'data:image/png;base64,'+shot.toString('base64'),cands});
  const low=[],bad=[];
  cands.forEach((c,k)=>{const r=ratios[k];const need=c.shadow?(c.big?2:3):(c.big?3:4.5);const floor=c.shadow?1.5:(c.big?2:3);
    if(r<need)low.push(c.name+' '+r.toFixed(1)+':1'+(c.shadow?'(그림자)':''));if(r<floor)bad.push(c.name+' '+r.toFixed(1)+':1');});
  return {low,bad,n:cands.length};
}

/** 2027-01-01: 오류 이름만 주면 모델이 못 고침(12b 가 'errorMsg is not defined' 를 7번 연속) — 몇 번째 줄의 어떤 코드인지, 안쪽 블록에서만 선언했는지 알려 줌 */
function jsError(e){
  const msg='JS: '+e.message;
  try{
    const src=fs.readFileSync(FILE,'utf8').split(/\r?\n/);
    const m=String(e.stack||'').match(/file:\/\/[^\s)]*?:(\d+):\d+/);const n=m?+m[1]:0;
    if(!n||!(src[n-1]||'').trim())return msg;
    let s=msg+' — '+n+'번째 줄 `'+src[n-1].trim().slice(0,90)+'`';
    const v=(e.message.match(/^([A-Za-z_$][\w$]*) is not defined/)||[])[1];
    if(v){const k=src.findIndex(l=>new RegExp('\\b(?:const|let)\\s+'+v.replace(/\$/g,'\\$')+'\\b').test(l));
      if(k>=0)s+=' — '+v+' 는 '+(k+1)+'번째 줄의 { } 안에서만 선언돼 여기서는 안 보임. 그 선언을 두 곳을 모두 감싸는 바깥(함수 맨 앞)으로 옮겨';}
    return s;
  }catch(_){return msg;}
}

/** 2027-01-01: 설문처럼 '다음' 으로 넘기는 페이지를 실제로 끝까지 눌러 봄 — 답을 골라도 안 넘어가거나, 마지막에 제출 버튼이 없거나,
    결과 화면이 비어 있는데도 통과한 일. 고르는 답(radio)과 '다음' 버튼이 함께 보일 때만, 채점 버튼이 따로 있는 퀴즈는 뺌 */
async function walkSteps(p){
  const look=()=>p.evaluate(()=>{
    const vis=e=>{if(!e)return false;const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>0&&r.height>0&&c.visibility!=='hidden'&&c.display!=='none';};
    const F=[...document.querySelectorAll('input[type=radio],input[type=checkbox],textarea,input[type=text],input:not([type])')].filter(e=>vis(e)||vis(e.closest('label'))||(e.labels&&[...e.labels].some(vis)));
    const B=[...document.querySelectorAll('button,input[type=button],input[type=submit]')].filter(vis);
    const name=b=>(b.innerText||b.value||'').replace(/\s+/g,' ').trim();
    window.__nchF=F;window.__nchB=B;
    const h=[...document.querySelectorAll('h1')].map(e=>e.innerText.trim()).filter(Boolean);let t=document.body.innerText||'';for(const x of h)t=t.replace(x,' ');
    return {fields:F.map(e=>[e.type,e.name,e.id,e.value].join('|').slice(0,80)),radios:F.filter(e=>e.type==='radio').length,picked:F.filter(e=>e.type==='radio'&&e.checked).length,
      buttons:B.map(b=>({n:name(b),off:b.disabled})),lines:(document.body.innerText||'').split('\n').map(x=>x.trim()).filter(Boolean),rest:t.replace(/\s+/g,' ').trim()};});
  const NEXT=/^(?:→\s*)?(?:다음|next|次へ|下一)(?!\s*(?:달|월|주|해|month|week))/i,END=/제출|완료|결과|마치|submit|finish|done|result|提交|完成|送信|結果/i,BACK=/이전|처음|다시|초기화|prev|back|reset|restart/i;
  let s=await look();
  if(!s.radios||!s.buttons.some(b=>NEXT.test(b.n))||s.buttons.some(b=>/정답|채점|확인|check/i.test(b.n)))return '';
  for(let n=1;n<=15;n++){
    await p.evaluate(()=>{const done=new Set();let c=0;for(const e of window.__nchF){
      if(!e.isConnected)continue;
      if(e.type==='radio'){if(!done.has(e.name)){done.add(e.name);if(!e.checked)e.click();}}
      else if(e.type==='checkbox'){if(!c++&&!e.checked)e.click();}
      else if(!e.value){e.value='좋아요';e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}}});
    await p.waitForTimeout(150);
    s=await look();
    if(s.buttons.some(b=>/정답|채점|확인|check/i.test(b.n)))return '';
    const ok=b=>!b.off&&!BACK.test(b.n);
    let k=s.buttons.findIndex(b=>ok(b)&&NEXT.test(b.n));if(k<0)k=s.buttons.findIndex(b=>ok(b)&&END.test(b.n));
    if(k<0)return s.fields.length?n+'번째 단계에서 답을 해도 누를 수 있는 다음·제출 버튼이 없어 끝까지 갈 수 없음':'';
    await p.evaluate(i=>window.__nchB[i].click(),k);
    let t;for(let w=0;w<5;w++){await p.waitForTimeout(300);t=await look();
      if(t.fields.join()!==s.fields.join()||!s.lines.every(l=>t.lines.includes(l))||t.picked<s.picked)break;
      if(w===4)return n+"번째 단계에서 답을 해도 '"+s.buttons[k].n.slice(0,12)+"' 버튼을 누르면 넘어가지 않음";}
    if(!t.fields.length){await p.waitForTimeout(500);t=await look();
      if(t.fields.length)return '';
      if(t.rest.length<12&&!await p.evaluate(()=>!!document.querySelector('canvas,svg')))return '마지막 화면이 비어 있음(제목뿐)';
      const r=t.buttons.findIndex(b=>!b.off&&/처음|다시|restart|start over|again|最初|もう一度|重新/i.test(b.n));
      if(r<0||ALLOW_FAINT)return '';   // 마지막 시도(--allow-faint)면 이것만으로 결과를 버리지 않음
      await p.evaluate(i=>window.__nchB[i].click(),r);
      for(let w=0;w<5;w++){await p.waitForTimeout(300);const z=await look();
        if(z.fields.length||z.buttons.some(b=>/시작|^start|開始|开始/i.test(b.n)))return '';}   // 시작 화면으로 돌아가는 것도 맞음
      // 숨긴 이유까지 알려 줌 — 12b 가 class 만 바꾸는 수정을 3번 되풀이(숨길 때는 style.display='none')
      const why=await p.evaluate(()=>{for(let e=document.querySelector('input[type=radio]');e&&e!==document.body;e=e.parentElement)
        if(e.style.display==='none'||e.style.visibility==='hidden')return e.tagName.toLowerCase()+(e.id?'#'+e.id:e.classList.length?'.'+[...e.classList].join('.'):'');return '';});
      return "마지막 화면의 '"+t.buttons[r].n.slice(0,12)+"' 버튼을 눌러도 첫 질문이 나오지 않음"+(why?"(원인: "+why+" 에 style.display='none' 이 남아 있어 class 를 바꿔도 안 보임 → 다시 시작하는 함수에서 모든 질문의 style.display 를 '' 로 되돌려)":'');}
  }
  return '';
}

(async()=>{
  let fails=0;const qWarns=new Map();
  if(!fs.existsSync(FILE)){console.log('JS: file not found: '+FILE);console.log('VERIFY_RESULT FAIL 1');process.exit(1);}
  // 빈 파일은 오류 없이 통과해 버리므로 실패로 (12-25: 모델 호출이 실패했는데 aider 가 rc=0 으로 끝나 빈 결과가 "성공"으로 남은 사례)
  if(!fs.readFileSync(FILE,'utf8').trim()){console.log('JS: file is empty (모델이 아무것도 쓰지 않음): '+FILE);console.log('VERIFY_RESULT FAIL 1');process.exit(1);}
  fs.mkdirSync(OUT,{recursive:true});
  // 이전 검증의 스크린샷 제거 (--out 을 직접 준 경우만 — 기본 폴더엔 git 이 추적하는 shot_*.png 가 있음)
  if(oi>=0)for(const f of fs.readdirSync(OUT))if(/^shot_.*\.png$/.test(f))fs.unlinkSync(path.join(OUT,f));
  const b=await chromium.launch();
  try{
    for(const vp of [[1360,860],[390,780]]){
      const p=await b.newPage({viewport:{width:vp[0],height:vp[1]}});
      const errs=[];const sfx=vp[0]===1360?'':'_'+vp[0];
      p.on('pageerror',e=>errs.push(jsError(e)));
      p.on('console',m=>{if(m.type()==='error')errs.push('console: '+m.text());});
      if(QUALITY&&!REQUIRE_SPA)await p.addInitScript(trackHandlers);
      await p.goto('file://'+path.resolve(FILE));
      await p.waitForTimeout(800);
      if(REQUIRE_SPA){
        const blank=await p.evaluate(()=>!document.body.innerText.trim()&&!document.querySelector('canvas,svg,img,video,input,button,select,textarea'));
        if(blank)errs.push('화면이 비어 있음 — 앱이 아무것도 그리지 않음 (렌더링 중 오류이거나 컴포넌트가 아무것도 반환하지 않음)');
      }
      if(QUALITY&&!REQUIRE_SPA&&vp[0]===1360){
        const dead=await p.evaluate(deadButtons);
        if(dead.length)errs.push('품질: 눌러도 아무 일이 없는 버튼 — <script> 에서 누르면 실제로 동작하게 하거나, 필요 없으면 지워: '+dead.slice(0,5).join(', ')+(dead.length>5?' 외 '+(dead.length-5)+'개':''));
        const nw=REQUIRE_VIZ||ALLOW_NARROW?0:await p.evaluate(narrowBody);
        if(nw)errs.push('품질: PC 화면에서 본문이 휴대폰 폭으로 좁음 — 바깥 영역을 max-width 960px 안팎으로 넓혀(지금 '+nw+'px)');
      }
      if(QUALITY){
        const q=await p.evaluate(pageQuality,{head:!REQUIRE_SPA&&vp[0]===390,mobile:vp[0]===390,contrastFail:CONTRAST_FAIL,viz:REQUIRE_VIZ});
        if(vp[0]===390)for(const f of q.fails)errs.push('품질: '+f);
        if(vp[0]===1360)for(const f of q.cfails)errs.push('품질: '+f); // 12-27 E5 대비 실패는 넓은 화면에서 잰 것으로
        if(vp[0]===1360&&!REQUIRE_VIZ){
          const pc=await pixelContrast(p).catch(()=>({low:[],bad:[],n:0}));
          const L=(a,n=5)=>a.slice(0,n).join(', ')+(a.length>n?' 외 '+(a.length-n)+'개':'');
          if(pc.low.length)qWarns.set('사진·그라데이션·반투명 면 위 글자 대비가 낮음(실제 픽셀) — 글자 그림자·어두운 덧칠·더 진한(밝은) 글자색으로: '+L(pc.low),10);
          if(CONTRAST_FAIL&&pc.bad.length)errs.push('품질: 사진·반투명 면 위 글자가 읽기 어려움(실제 픽셀 본문 3:1·큰 제목 2:1 미만) — 덧칠·그림자·글자색으로 대비를 높여: '+L(pc.bad));
        }
        for(const [w,n] of q.warns)qWarns.set(w,n);
      }
      if(TEXT&&vp[0]===1360){
        const tx=await p.evaluate(()=>{const h=[...document.querySelectorAll('h1')].map(e=>e.innerText).filter(Boolean);let s=document.body.innerText||'';for(const x of h)s=s.replace(x,' ');return s.replace(/\s+/g,' ').trim().slice(0,5000);});
        console.log('VISIBLE_TEXT '+JSON.stringify(tx));
      }
      // window.__viz 형태를 단계별로 검사 — 모델이 고칠 수 있게 무엇이 틀렸는지 구체적으로 알려 줌
      const shape=await p.evaluate(()=>{const v=window.__viz;
        if(!v)return 'none';
        if(!Array.isArray(v.MODS))return 'MODS 가 배열이 아님 (현재 '+(v.MODS===null?'null':typeof v.MODS)+')';
        if(!v.MODS.length)return 'MODS 배열이 비어 있음';
        if(v.MODS.some(m=>!m||typeof m.id!=='string'||!m.id))return 'MODS 의 각 항목에 문자열 id 가 있어야 함';
        if(typeof v.select!=='function')return 'select 가 함수가 아님';
        return 'ok';});
      if(shape==='ok'){
        const ids=await p.evaluate(()=>window.__viz.MODS.map(m=>m.id));
        for(const id of ids){
          try{await p.evaluate(x=>window.__viz.select(x),id);}catch(e){errs.push('JS: window.__viz.select("'+id+'") 실행 중 오류: '+e.message.split('\n')[0]);continue;}
          await p.waitForTimeout(400);
          await p.screenshot({path:path.join(OUT,'shot_'+id.replace(/[^\w-]/g,'_')+sfx+'.png')});}
      } else {
        await p.screenshot({path:path.join(OUT,'shot_page'+sfx+'.png')});
        if(REQUIRE_VIZ)errs.push('window.__viz '+(shape==='none'?'없음':'형식 오류: '+shape)+
          ' — 페이지 스크립트 끝에 다음 형태로 노출해야 함 (MODS 는 화면 목록 배열, select(id) 는 그 화면을 보여 주는 함수). 그 전에 JS 오류로 멈추면 안 됨.\n'+
          "     예) window.__viz = { MODS: [{ id: 'main', title: '카운터' }], select: function (id) { /* id 에 해당하는 화면 표시 */ } };");
      }
      const sw=await p.evaluate(()=>document.documentElement.scrollWidth);
      const over=sw>vp[0]+1;
      console.log('viewport '+vp[0]+': scrollWidth='+sw+' '+(over?'*** OVERFLOW ***':'ok'));
      const uniq=[...errs.reduce((m,e)=>m.set(e,(m.get(e)||0)+1),new Map())].map(([e,n])=>n>1?e+' (x'+n+')':e);
      console.log('  errors: '+(uniq.length?('\n   - '+uniq.join('\n   - ')):'none'));
      fails+=uniq.length+(over?1:0);
      await p.close();
    }
    if(QUALITY){   // 태블릿 폭(768px) 가로 넘침
      const p=await b.newPage({viewport:{width:768,height:900}});
      await p.goto('file://'+path.resolve(FILE));await p.waitForTimeout(500);
      const sw=await p.evaluate(()=>document.documentElement.scrollWidth);
      const over=sw>769;
      console.log('viewport 768: scrollWidth='+sw+' '+(over?'*** OVERFLOW ***':'ok'));
      if(over){fails++;console.log('  errors:\n   - 품질: 768px(태블릿) 화면에서 가로로 넘침 — 고정 width·큰 min-width 대신 max-width·%·flex-wrap 을 써');}
      const faint=CONTRAST_FAIL||REQUIRE_VIZ||ALLOW_FAINT?[]:await faintText(p).catch(()=>[]);   // --contrast-fail 이면 더 엄한 검사를 이미 함
      if(faint.length){fails++;console.log('  errors:\n   - 품질: 글자가 배경과 거의 같은 색이라 안 보임 — 그 요소의 color 를 배경과 뚜렷이 다르게 직접 적어(밝은 배경엔 어두운 글자): '+faint.slice(0,5).join(', '));}
      await p.close();
      if(!REQUIRE_SPA&&!REQUIRE_VIZ){
        const w=await b.newPage({viewport:{width:1360,height:860}});const je=[];
        w.on('pageerror',e=>je.push(jsError(e)));
        await w.goto('file://'+path.resolve(FILE));await w.waitForTimeout(300);je.length=0;   // 여는 동안 난 오류는 위에서 이미 셈
        const stuck=await walkSteps(w).catch(()=>'');
        const bad=[...new Set(je)].slice(0,3);   // 스크립트 오류가 있으면 못 넘어가는 원인이므로 그것만 말함
        if(stuck&&!bad.length)bad.push('품질: 단계를 끝까지 진행할 수 없음 — '+stuck+'. 답을 고르고 다음을 누르면 넘어가고, 마지막 질문에도 제출 버튼이 보이고, 누르면 결과 화면이 나오고, 다시 하기를 누르면 첫 질문이 나오게 고쳐');
        if(bad.length){fails+=bad.length;console.log('  errors:\n   - '+bad.join('\n   - '));}
        await w.close();
      }
      let score=100;for(const n of qWarns.values())score-=n;
      console.log('QUALITY_SCORE '+Math.max(0,score));
      for(const [w,n] of qWarns)console.log('QUALITY_WARN -'+n+' '+w);
    }
  }finally{await b.close();}
  console.log('VERIFY_RESULT '+(fails?'FAIL '+fails:'PASS'));
  process.exit(fails?1:0);
})().catch(e=>{console.log('Error: '+e.message);console.log('VERIFY_RESULT FAIL 1');process.exit(1);});
