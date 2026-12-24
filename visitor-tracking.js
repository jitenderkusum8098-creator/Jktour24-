(function(){
  "use strict";
  const SB_URL="https://whpsbuubyszcqtzwwinb.supabase.co";
  const SB_KEY="sb_publishable_hzgQGEVIMU5YKB1WXQaY5w_bsAgcm8S";
  const VISITOR_KEY="jktour24_visitor_id_v1";
  const SUBMITTED_KEY="jktour24_welcome_submitted_v1";
  const SKIPPED_KEY="jktour24_welcome_skipped_v1";
  const SESSION_KEY="jktour24_session_id_v1";
  const makeId=()=>window.crypto&&crypto.randomUUID?crypto.randomUUID():"jk-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,14);
  function stored(store,key){try{return store.getItem(key)}catch(_){return null}}
  function save(store,key,value){try{store.setItem(key,value)}catch(_){}}
  const visitorId=stored(localStorage,VISITOR_KEY)||makeId();
  const sessionId=stored(sessionStorage,SESSION_KEY)||makeId();
  save(localStorage,VISITOR_KEY,visitorId);save(sessionStorage,SESSION_KEY,sessionId);
  const path=location.pathname;
  const slug=(new URLSearchParams(location.search).get("package")||location.pathname.split("/").pop().replace(/\.html?$/i,"")||"home").slice(0,100);
  let sb=null,ready=null;
  function initClient(){
    if(window.supabase&&window.supabase.createClient){sb=window.supabase.createClient(SB_URL,SB_KEY);return Promise.resolve(sb)}
    if(ready)return ready;
    ready=new Promise((resolve,reject)=>{
      const s=document.createElement("script");s.src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2";s.onload=()=>{try{sb=window.supabase.createClient(SB_URL,SB_KEY);resolve(sb)}catch(e){reject(e)}};s.onerror=reject;document.head.appendChild(s);
    });return ready;
  }
  function track(type,extra){
    const payload={visitor_id:visitorId,session_id:sessionId,event_type:type,page_path:path.slice(0,500),page_title:(document.title||"").slice(0,200),package_slug:((extra&&extra.package_slug)||slug||"").slice(0,100)||null,element_label:String(extra&&extra.element_label||"").slice(0,100)||null,metadata:extra&&extra.metadata&&typeof extra.metadata==="object"?extra.metadata:{}};
    initClient().then(client=>client.from("jktour24_website_events").insert(payload)).then(({error})=>{if(error)console.warn("JKTour24 analytics event was not saved",error.message)}).catch(e=>console.warn("JKTour24 analytics unavailable",e&&e.message));
  }
  window.JKTour24Track=track;
  track("page_view");
  const scrollMarks=new Set();
  window.addEventListener("scroll",()=>{
    const max=document.documentElement.scrollHeight-window.innerHeight;if(max<=0)return;
    const pct=Math.round(window.scrollY/max*100);
    [25,50,75,90].forEach(mark=>{if(pct>=mark&&!scrollMarks.has(mark)){scrollMarks.add(mark);track("scroll",{metadata:{depth:mark}})}});
  },{passive:true});
  document.addEventListener("click",e=>{
    const el=e.target.closest("a,button,[role=button]");if(!el)return;
    const label=(el.innerText||el.getAttribute("aria-label")||el.title||"").replace(/\s+/g," ").trim().slice(0,100);
    const href=el.href||el.getAttribute("href")||"";
    const isBooking=/booking\.html|book-now|book now|अभी बुक/i.test(href+" "+label);
    track(isBooking?"booking_attempt":"click",{element_label:label,metadata:{target:(()=>{try{return new URL(href,location.href).pathname}catch(_){return ''}})()}});
  },true);
  document.addEventListener("submit",e=>{
    const form=e.target;if(form&&(/booking/i.test(form.id||"")||form.querySelector('[name*=booking i]')))track("booking_attempt",{element_label:(form.id||"booking form").slice(0,100)});
  },true);
  function showPopup(){
    if(stored(localStorage,SUBMITTED_KEY)==="1"||stored(sessionStorage,SKIPPED_KEY)==="1")return;
    const style=document.createElement("style");
    style.textContent="#jkWelcomeOverlay{position:fixed;inset:0;z-index:1000000;background:rgba(3,12,27,.78);display:flex;align-items:center;justify-content:center;padding:16px}#jkWelcomeCard{position:relative;width:min(100%,430px);max-height:92vh;overflow:auto;background:linear-gradient(145deg,#071a35,#12385b);color:#fff;border:1px solid #dcae52;border-radius:20px;padding:25px 22px;box-shadow:0 24px 70px #0008;font-family:Arial,'Noto Sans Devanagari',sans-serif}#jkWelcomeCard h2{margin:5px 30px 8px 0;text-align:center;color:#f8d783;font-size:24px}#jkWelcomeCard p{color:#e4eaf2;text-align:center;line-height:1.6;font-size:14px;margin:8px 0 15px}#jkWelcomeCard .jk-brand{text-align:center;color:#e7bd61;font-weight:900;letter-spacing:2px;font-size:12px}#jkWelcomeCard label{display:block;margin:12px 0 5px;font-size:13px;font-weight:700;color:#fff1c9}#jkWelcomeCard input[type=text],#jkWelcomeCard input[type=tel]{width:100%;box-sizing:border-box;border:1px solid #d4c18c;border-radius:9px;padding:13px;font-size:16px;background:#fff;color:#172033}#jkWelcomeCard .jk-consent{display:flex;align-items:flex-start;gap:9px;font-size:11px;line-height:1.5;color:#e8edf5;margin:14px 0}#jkWelcomeCard .jk-consent input{margin-top:2px;flex:0 0 auto}#jkWelcomeCard .jk-submit{width:100%;border:0;border-radius:9px;padding:14px;background:#e7b653;color:#101828;font-weight:900;font-size:15px;cursor:pointer}#jkWelcomeCard .jk-skip{display:block;margin:12px auto 0;border:0;background:transparent;color:#fff;text-decoration:underline;font-size:13px;padding:7px;cursor:pointer}#jkWelcomeCard .jk-close{position:absolute;right:12px;top:10px;border:1px solid #dcae52;border-radius:50%;width:34px;height:34px;background:#071a35;color:#ffe4a1;font-size:22px;cursor:pointer}#jkWelcomeMsg{min-height:18px;text-align:center;color:#ffd98b;font-size:12px;margin-top:8px}#jkWelcomeCard .jk-note{font-size:10px;color:#cbd5e1;margin:12px 0 0}";
    document.head.appendChild(style);
    const overlay=document.createElement("div");overlay.id="jkWelcomeOverlay";overlay.innerHTML='<section id="jkWelcomeCard" role="dialog" aria-modal="true" aria-labelledby="jkWelcomeTitle"><button class="jk-close" type="button" aria-label="बंद करें">×</button><div class="jk-brand">✦ JKTOUR24 · TRAVEL MORE, WORRY LESS</div><h2 id="jkWelcomeTitle">आपकी अगली यात्रा कहाँ होगी?</h2><p>यात्रा की जानकारी और खास ऑफर्स के लिए अपना नाम और मोबाइल नंबर दें। आप चाहें तो इसे Skip भी कर सकते हैं।</p><form id="jkWelcomeForm"><label for="jkWelcomeName">आपका नाम</label><input id="jkWelcomeName" name="name" type="text" minlength="2" maxlength="100" autocomplete="name" required placeholder="अपना नाम लिखें"><label for="jkWelcomeMobile">मोबाइल नंबर</label><input id="jkWelcomeMobile" name="mobile" type="tel" inputmode="numeric" autocomplete="tel-national" maxlength="10" pattern="[6-9][0-9]{9}" required placeholder="10 अंकों का मोबाइल नंबर"><label class="jk-consent"><input id="jkWelcomeConsent" type="checkbox" required><span>मैं JKTour24 से इस यात्रा के बारे में कॉल या WhatsApp संदेश प्राप्त करने के लिए सहमत हूँ।</span></label><button class="jk-submit" id="jkWelcomeSubmit" type="submit">जानकारी के लिए आगे बढ़ें</button><div id="jkWelcomeMsg" aria-live="polite"></div></form><button class="jk-skip" type="button">अभी नहीं, Skip करें</button><p class="jk-note">आपकी जानकारी केवल JKTour24 की यात्रा संबंधी सहायता के लिए उपयोग होगी। <a href="/privacy-policy.html" target="_blank" rel="noopener" style="color:#f5d78d">Privacy Policy</a></p></section>';
    document.body.appendChild(overlay);
    const close=()=>{save(sessionStorage,SKIPPED_KEY,"1");track("popup_skipped");overlay.remove()};
    overlay.querySelector(".jk-close").addEventListener("click",close);
    overlay.querySelector(".jk-skip").addEventListener("click",close);
    overlay.addEventListener("click",e=>{if(e.target===overlay)close()});
    document.addEventListener("keydown",function esc(e){if(e.key==="Escape"&&document.getElementById("jkWelcomeOverlay")){close();document.removeEventListener("keydown",esc)}});
    overlay.querySelector("#jkWelcomeForm").addEventListener("submit",async e=>{
      e.preventDefault();const name=overlay.querySelector("#jkWelcomeName").value.trim(),mobile=overlay.querySelector("#jkWelcomeMobile").value.replace(/\D/g,""),consent=overlay.querySelector("#jkWelcomeConsent").checked,msg=overlay.querySelector("#jkWelcomeMsg"),btn=overlay.querySelector("#jkWelcomeSubmit");
      if(name.length<2||!/^[6-9][0-9]{9}$/.test(mobile)||!consent){msg.textContent="कृपया सही नाम, 10 अंकों का मोबाइल और सहमति दें।";return}
      btn.disabled=true;btn.textContent="सेव हो रहा है…";msg.textContent="";
      try{
        const client=await initClient();
        const {error}=await client.from("jktour24_website_leads").insert({full_name:name,mobile,visitor_id:visitorId,source_page:path.slice(0,500),consent_contact:true});
        if(error)throw error;
        save(localStorage,SUBMITTED_KEY,"1");track("popup_submitted");overlay.remove();
      }catch(err){msg.textContent="जानकारी सेव नहीं हुई। इंटरनेट जाँचकर फिर कोशिश करें।";btn.disabled=false;btn.textContent="जानकारी के लिए आगे बढ़ें";console.warn("JKTour24 lead submission failed",err&&err.message)}
    });
  }
  function start(){if(!document.body)return;setTimeout(showPopup,650)}
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",start,{once:true});else start();
})();