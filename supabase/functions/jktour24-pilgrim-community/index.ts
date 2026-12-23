import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:cors});
const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const bounded=(v:unknown,n=120)=>String(v??"").trim().slice(0,n);
const norm=(v:unknown)=>String(v??"").normalize("NFKC").trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-|-$/g,"");
const tokenHash=async(token:string)=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)))).map(x=>x.toString(16).padStart(2,"0")).join("");
async function sessionUser(token:string){if(!/^[a-f0-9]{64}$/i.test(token))return null;const {data,error}=await db.from("jktour24_teerth_passport_sessions").select("user_id").eq("token_hash",await tokenHash(token)).gt("expires_at",new Date().toISOString()).maybeSingle();return error||!data?null:data.user_id as string;}
async function buildProfile(user:any,visits:any[],missions:any[],mandirs:any[]){
 const verified=visits.filter(v=>v.verified===true),seen=new Set(verified.flatMap(v=>[norm(v.temple_key),norm(v.temple_name)]).filter(Boolean)),unique=new Map<string,string>();
 for(const v of verified){const k=norm(v.temple_key||v.temple_name);if(k&&!unique.has(k))unique.set(k,bounded(v.temple_name||"तीर्थ स्थल",160));}
 const completed=missions.filter((m:any)=>{const required=mandirs.filter((t:any)=>t.active!==false&&t.mission_key===m.mission_key);return required.length>0&&required.every((t:any)=>seen.has(norm(t.temple_name))||seen.has(norm(t.id)));}).map((m:any)=>({mission_key:m.mission_key,mission_title:m.mission_title,icon:m.icon||"🛕",temples:mandirs.filter((t:any)=>t.active!==false&&t.mission_key===m.mission_key).map((t:any)=>bounded(t.temple_name,160))}));
 return {yatra_id:user.yatra_id,display_name:bounded(user.public_display_name,60),temple_count:unique.size,mission_count:completed.length,score:unique.size,completed_missions:completed,verified_temples:[...unique.values()]};
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({error:"POST required"},405);
 let body:Record<string,any>;try{body=await req.json();}catch{return json({error:"Invalid JSON"},400);}
 if(body.action==="profile_get"||body.action==="profile_update"){
  const userId=await sessionUser(bounded(body.token,128));if(!userId)return json({error:"Login session नहीं मिला या समाप्त हो गया। दोबारा Login करें।"},401);
  if(body.action==="profile_get"){const {data,error}=await db.from("jktour24_teerth_passport_users").select("public_profile_enabled,public_display_name").eq("id",userId).maybeSingle();if(error||!data)return json({error:"प्रोफाइल सेटिंग लोड नहीं हो सकी।"},500);return json({enabled:data.public_profile_enabled===true,display_name:data.public_display_name||""});}
  const enabled=body.enabled===true,displayName=bounded(body.display_name,60);if(enabled&&displayName.length<2)return json({error:"सार्वजनिक नाम कम से कम 2 अक्षर का रखें।"},400);
  const {error}=await db.from("jktour24_teerth_passport_users").update({public_profile_enabled:enabled,public_display_name:enabled?displayName:null}).eq("id",userId);if(error)return json({error:"प्रोफाइल सेटिंग सेव नहीं हो सकी।"},500);return json({ok:true,enabled,display_name:enabled?displayName:""});
 }
 if(body.action==="community_list"||body.action==="community_profile"){
  const yatraId=bounded(body.yatra_id,40);let query=db.from("jktour24_teerth_passport_users").select("id,yatra_id,public_display_name").eq("public_profile_enabled",true).not("public_display_name","is",null);
  if(body.action==="community_profile"){if(!/^JKT-YT-[A-Z0-9]{8}$/i.test(yatraId))return json({error:"Public passport not found."},404);query=query.eq("yatra_id",yatraId);}else query=query.limit(100);
  const {data:users,error:usersError}=await query;if(usersError)return json({error:"यात्री सूची लोड नहीं हो सकी।"},500);
  if(!users?.length)return body.action==="community_list"?json({profiles:[]}):json({error:"Public passport not found."},404);
  const ids=users.map((u:any)=>u.id);
  const [{data:visits,error:ve},{data:missions,error:me},{data:mandirs,error:te}]=await Promise.all([
   db.from("jktour24_teerth_passport_visits").select("user_id,temple_key,temple_name,mission_key,visited_on,verified").in("user_id",ids).eq("verified",true).order("visited_on",{ascending:true}),
   db.from("jktour24_teerth_missions").select("mission_key,mission_title,icon,active,padav_order").eq("active",true).order("padav_order",{ascending:true}),
   db.from("jktour24_teerth_mandirs").select("mission_key,temple_name,active,sort_order").eq("active",true).order("sort_order",{ascending:true})
  ]);
  if(ve||me||te)return json({error:"तीर्थ उपलब्धियाँ लोड नहीं हो सकीं।"},500);
  const profiles=await Promise.all(users.map((u:any)=>buildProfile(u,(visits||[]).filter((v:any)=>v.user_id===u.id),missions||[],mandirs||[])));
  const ready=profiles.filter(p=>p.mission_count>0&&p.display_name.length>1);ready.sort((a,b)=>b.score-a.score||a.display_name.localeCompare(b.display_name,"hi"));
  if(body.action==="community_profile"){const p=ready.find(p=>p.yatra_id.toLowerCase()===yatraId.toLowerCase());return p?json({profile:p}):json({error:"इस पासपोर्ट पर अभी कोई पूरा सत्यापित मिशन नहीं है।"},404);}
  return json({profiles:ready});
 }
 return json({error:"Unknown action"},400);
});