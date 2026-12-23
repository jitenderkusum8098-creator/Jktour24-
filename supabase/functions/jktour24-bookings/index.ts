import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Content-Type":"application/json"};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:cors});
const url=Deno.env.get("SUPABASE_URL")!, serviceKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, anonKey=Deno.env.get("SUPABASE_ANON_KEY")!;
const db=createClient(url,serviceKey);
const adminPassportHash=async(password:string,salt:string)=>{
 const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
 const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt:new TextEncoder().encode(salt),iterations:150000,hash:"SHA-256"},key,256);
 return Array.from(new Uint8Array(bits)).map(x=>x.toString(16).padStart(2,"0")).join("");
};

 const bounded=(v:any,n=300)=>String(v??"").trim().slice(0,n);
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 if(req.method!=="POST")return json({error:"POST required"},405);
 let body:Record<string,any>;try{body=await req.json()}catch{return json({error:"Invalid JSON"},400)}

 if(body.action==="public_tour_catalog"){
  const [{data:states,error:se},{data:cities,error:ce},{data:places,error:pe}]=await Promise.all([
   db.from("jktour24_tour_states").select("id,state_name,sort_order").eq("active",true).order("sort_order"),
   db.from("jktour24_tour_cities").select("id,state_id,city_name,sort_order").eq("active",true).order("sort_order"),
   db.from("jktour24_tour_places").select("id,city_id,place_type,description,sort_order,jktour24_shared_places(display_name)").eq("active",true).order("sort_order")
  ]);
  if(se||ce||pe)return json({error:"भारत दर्शन सूची लोड नहीं हो पाई।"},500);
  return json({states:states||[],cities:cities||[],places:places||[]});
 }
 const razorpayKeyId=Deno.env.get("RAZORPAY_KEY_ID")||"", razorpayKeySecret=Deno.env.get("RAZORPAY_KEY_SECRET")||"";
 const razorpayAuth="Basic "+btoa(razorpayKeyId+":"+razorpayKeySecret);
 if(body.action==="create_payment_order"){
  if(!razorpayKeyId||!razorpayKeySecret)return json({error:"Razorpay keys are not configured on the secure server yet."},503);
  const token=bounded(body.status_token,100),plan=bounded(body.payment_plan,20),custom=Number(body.custom_amount);
  if(!/^[a-f0-9]{48,80}$/i.test(token))return json({error:"Invalid booking status link."},400);
  const {data:b,error:be}=await db.from("bookings").select("id,booking_code,status_token,fare_total,payment_status,amount_received,payment_method,status,customer_name,customer_mobile,customer_email").eq("status_token",token).maybeSingle();
  if(be||!b)return json({error:"Booking not found."},404);
  if(b.payment_method!=="online"||["expired","cancelled"].includes(b.status))return json({error:"This booking is not eligible for online payment."},400);
  const fare=Math.round(Number(b.fare_total)||0),received=Math.round(Number(b.amount_received)||0),remaining=fare-received;
  let amount=0;
  if(plan==="advance_40")amount=Math.round(fare*0.4);
  else if(plan==="full")amount=remaining;
  else if(plan==="custom"){if(!Number.isFinite(custom)||custom<100)return json({error:"Custom Payment कम से कम ₹100 होना चाहिए।"},400);amount=Math.round(custom);}
  else return json({error:"Choose 40% advance, custom amount, or full payment."},400);
  if(amount<1||amount>remaining)return json({error:"Payment amount must be greater than zero and no more than the remaining balance ₹"+remaining+"."},400);
  const response=await fetch("https://api.razorpay.com/v1/orders",{method:"POST",headers:{"Authorization":razorpayAuth,"Content-Type":"application/json"},body:JSON.stringify({amount:amount*100,currency:"INR",receipt:String(b.booking_code).slice(0,40),notes:{booking_code:b.booking_code,booking_id:b.id,payment_plan:plan}})});
  const order=await response.json();
  if(!response.ok||!order.id)return json({error:order.error?.description||"Could not create Razorpay order."},502);
  const {error:saveError}=await db.from("jktour24_payment_orders").insert({booking_id:b.id,razorpay_order_id:order.id,amount_paise:amount*100,currency:"INR",status:"created"});
  if(saveError)return json({error:"Payment order could not be saved securely."},500);
  return json({key_id:razorpayKeyId,order_id:order.id,amount:amount*100,currency:"INR",booking_code:b.booking_code,customer_name:b.customer_name,customer_mobile:b.customer_mobile,customer_email:b.customer_email||""},201);
 }
 if(body.action==="verify_payment"){
  if(!razorpayKeyId||!razorpayKeySecret)return json({error:"Razorpay keys are not configured."},503);
  const orderId=bounded(body.razorpay_order_id,100),paymentId=bounded(body.razorpay_payment_id,100),signature=bounded(body.razorpay_signature,256);
  if(!orderId||!paymentId||!signature)return json({error:"Missing payment verification details."},400);
  const {data:po,error:poError}=await db.from("jktour24_payment_orders").select("id,booking_id,razorpay_order_id,amount_paise,status").eq("razorpay_order_id",orderId).maybeSingle();
  if(poError||!po)return json({error:"Payment order not found."},404);
  const enc=new TextEncoder(),key=await crypto.subtle.importKey("raw",enc.encode(razorpayKeySecret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const digest=new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(orderId+"|"+paymentId)));
  const expected=[...digest].map(x=>x.toString(16).padStart(2,"0")).join("");
  if(expected.length!==signature.length||![...expected].every((c,i)=>c===signature[i]))return json({error:"Payment signature verification failed."},400);
  if(po.status==="paid")return json({ok:true,message:"Payment already verified."});
  const paymentResponse=await fetch("https://api.razorpay.com/v1/payments/"+encodeURIComponent(paymentId),{headers:{"Authorization":razorpayAuth}});
  const payment=await paymentResponse.json();
  if(!paymentResponse.ok||payment.order_id!==orderId||Number(payment.amount)!==Number(po.amount_paise)||payment.currency!=="INR"||!["captured","authorized"].includes(payment.status))return json({error:"Razorpay payment is not verified/captured yet."},400);
  if(payment.status!=="captured")return json({error:"Payment authorized but not captured yet. Please wait and check status."},409);
  const {data:b,error:bookingError}=await db.from("bookings").select("id,fare_total,amount_received").eq("id",po.booking_id).single();
  if(bookingError||!b)return json({error:"Booking not found for this payment."},404);
  const newReceived=Math.min(Number(b.fare_total)||0,(Number(b.amount_received)||0)+(Number(po.amount_paise)/100));
  const paymentStatus=newReceived>=(Number(b.fare_total)||0)?"fully_paid":"advance_received";
  const {error:updateOrderError}=await db.from("jktour24_payment_orders").update({status:"paid",razorpay_payment_id:paymentId,updated_at:new Date().toISOString()}).eq("id",po.id).eq("status","created");
  if(updateOrderError)return json({error:"Could not save payment confirmation."},500);
  const {error:updateBookingError}=await db.from("bookings").update({amount_received:newReceived,payment_status:paymentStatus,updated_at:new Date().toISOString()}).eq("id",b.id);
  if(updateBookingError)return json({error:"Payment verified but booking update failed. Contact JKTour24 support."},500);
  return json({ok:true,booking_code:body.booking_code||"",amount_received:newReceived,payment_status:paymentStatus,message:"Payment verified successfully."});
 }



 if(["experience_list","experience_add","experience_mark_served"].includes(body.action)){
  const journeyId=bounded(body.journey_id,60);if(!journeyId)return json({error:"Journey required"},400);
  const access=await roomAccess(req,journeyId);if(access.error||!access.user||!access.journey)return json({error:access.error||"Permission denied"},403);
  if(body.action==="experience_list"){
   const {data,error}=await db.from("tour_experience_events").select("*,tour_room_hotels(hotel_name)").eq("journey_id",journeyId).order("day_number",{ascending:true}).order("created_at",{ascending:true});
   if(error)return json({error:"Experience list load nahi hui"},500);const {data:hotels}=await db.from("tour_room_hotels").select("id,hotel_name").eq("journey_id",journeyId).order("created_at",{ascending:true});return json({events:data||[],hotels:hotels||[]});
  }
  if(body.action==="experience_add"){
   const day=Number(body.day_number),type=bounded(body.event_type,30),title=bounded(body.event_title,160);
   if(!Number.isInteger(day)||day<1||day>60||!["breakfast","lunch","dinner","hotel","bus","darshan","sightseeing","other"].includes(type)||!title)return json({error:"Day, experience type aur title required hain"},400);
   const hotelId=bounded(body.hotel_id,60)||null;if(type==="hotel"){if(!hotelId)return json({error:"Hotel select karein"},400);const {data:h}=await db.from("tour_room_hotels").select("id").eq("id",hotelId).eq("journey_id",journeyId).maybeSingle();if(!h)return json({error:"Selected hotel is journey ka nahi hai"},403);}const {data,error}=await db.from("tour_experience_events").insert({journey_id:journeyId,day_number:day,event_type:type,event_title:title,hotel_id:type==="hotel"?hotelId:null,event_status:"planned",created_by:access.user.id}).select("*").single();
   if(error)return json({error:"Experience add nahi ho paya"},500);return json({event:data},201);
  }
  const eventId=bounded(body.event_id,60),status=bounded(body.status,20);
  if(!eventId||!["served","completed","cancelled"].includes(status))return json({error:"Invalid experience status"},400);
  const {data,error}=await db.from("tour_experience_events").update({event_status:status,event_time:status==="served"?new Date().toISOString():undefined,updated_at:new Date().toISOString()}).eq("id",eventId).eq("journey_id",journeyId).select("*").single();
  if(error||!data)return json({error:"Experience status update nahi hua"},500);
  await db.from("tour_journey_updates").insert({journey_id:journeyId,update_type:"experience",message:data.event_title+" · Day "+data.day_number+" · "+status,created_by:access.user.id});
  return json({event:data});
 }


 if(body.action==="admin_update_journey"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const id=bounded(body.journey_id,60),status=bounded(body.status,30),message=bounded(body.message,1000);
  if(!["in_progress","completed","scheduled","cancelled"].includes(status))return json({error:"Invalid journey status"},400);
  const {data,error}=await db.from("tour_journeys").update({status,updated_at:new Date().toISOString()}).eq("id",id).select("id").maybeSingle();
  if(error||!data)return json({error:"Could not update journey status"},500);
  if(message)await db.from("tour_journey_updates").insert({journey_id:id,update_type:"journey",message,created_by:user.id});
  return json({ok:true,status});
 }

 if(body.action==="public_package_reviews"){
  const slug=bounded(body.package_slug,100);if(!/^[a-z0-9-]{1,100}$/i.test(slug))return json({error:"Valid package is required"},400);
  const {data:reviews,error:re}=await db.from("jktour24_tour_reviews").select("id,package_slug,reviewer_name,category,hotel_id,experience_event_id,rating,review_text,created_at,tour_room_hotels(hotel_name),tour_experience_events(day_number,event_title,event_type)").eq("package_slug",slug).eq("status","approved").order("created_at",{ascending:false}).limit(500);
  if(re)return json({error:"Could not load reviews"},500);
  const {data:journeys,error:je}=await db.from("tour_journeys").select("id,title,travel_date").eq("package_slug",slug).order("travel_date",{ascending:false});
  if(je)return json({error:"Could not load package journeys"},500);
  const ids=(journeys||[]).map((x:any)=>x.id);let hotels:any[]=[];
  if(ids.length){const {data,error}=await db.from("tour_room_hotels").select("id,journey_id,hotel_name,address").in("journey_id",ids).order("created_at",{ascending:true});if(error)return json({error:"Could not load package hotels"},500);hotels=data||[];}
  const hotelsWithJourney=(hotels||[]).map((h:any)=>({...h,journey_title:(journeys||[]).find((j:any)=>j.id===h.journey_id)?.title||"",travel_date:(journeys||[]).find((j:any)=>j.id===h.journey_id)?.travel_date||""}));
  const {data:media,error:me}=await db.from("jktour24_tour_review_media").select("id,package_slug,uploaded_by_name,storage_path,media_type,caption,created_at").eq("package_slug",slug).eq("status","approved").order("created_at",{ascending:false}).limit(100);
  if(me)return json({error:"Could not load approved media"},500);
  const visibleMedia=(media||[]).map((m:any)=>({...m,media_url:db.storage.from("jktour24-tour-media").getPublicUrl(m.storage_path).data.publicUrl}));
  const {data:adminMedia,error:ame}=await db.from("jktour24_tour_media_links").select("id,package_slug,media_url,caption,created_at").eq("package_slug",slug).order("created_at",{ascending:false}).limit(100);
  if(ame)return json({error:"Could not load published package media"},500);
  for(const m of adminMedia||[]){const video=/\.(mp4|webm|mov)(\?|$)/i.test(String(m.media_url||""));visibleMedia.push({...m,media_type:video?"video":"image",uploaded_by_name:"JKTour24"});}
  const summaries:any={};for(const r of reviews||[]){const keys=[r.category==="hotel"?"hotel:"+r.hotel_id:r.category];if(r.experience_event_id)keys.push("event:"+r.experience_event_id);for(const key of keys){if(!summaries[key])summaries[key]={count:0,total:0,average:0};summaries[key].count++;summaries[key].total+=Number(r.rating)||0;}}for(const k of Object.keys(summaries))summaries[k].average=Number((summaries[k].total/summaries[k].count).toFixed(1));
  return json({reviews:reviews||[],hotels:hotelsWithJourney,media:visibleMedia,summaries});
 }
 if(body.action==="yatra_submit_review"){
  const ticket=bounded(body.ticket_number,80),mobile=String(body.mobile||"").replace(/[^0-9]/g,""),category=bounded(body.category,20),rating=Number(body.rating),reviewText=bounded(body.review_text,1200),hotelId=bounded(body.hotel_id,60);
  if(!ticket||mobile.length<10||!["package","bus","hotel","food"].includes(category)||!Number.isInteger(rating)||rating<1||rating>5)return json({error:"Ticket, mobile, category aur 1 se 5 rating zaroori hai."},400);
  const {data:b,error:be}=await db.from("bookings").select("id,ticket_number,customer_mobile,customer_name,package_slug,travel_date,ticket_status,passenger_details").eq("ticket_number",ticket).eq("ticket_status","issued").maybeSingle();
  if(be||!b||String(b.customer_mobile||"").replace(/\D/g,"").slice(-10)!==mobile.slice(-10))return json({error:"Ticket aur registered mobile verify nahi hue."},403);
  if(!body.experience_event_id&&(!b.travel_date||String(b.travel_date)>new Date().toISOString().slice(0,10)))return json({error:"General review yatra poori hone ke baad hi diya ja sakta hai. Day-wise review ke liye Tour Manager ke Served karne ka intezar karein."},403);
  const {data:j}=await db.from("tour_journeys").select("id").eq("package_slug",b.package_slug).eq("travel_date",b.travel_date).maybeSingle();
  let validHotel=null;if(category==="hotel"){if(!hotelId||!j)return json({error:"Is booking ke hotel ko select karein."},400);const {data:h}=await db.from("tour_room_hotels").select("id").eq("id",hotelId).eq("journey_id",j.id).maybeSingle();if(!h)return json({error:"Hotel is booking ki yatra se sambandhit nahi hai."},403);validHotel=h.id;}else if(hotelId)return json({error:"Hotel sirf Hotel category ke liye select karein."},400);
  const passenger=Array.isArray(b.passenger_details)?b.passenger_details:[],name=bounded(passenger[0]?.name||passenger[0]?.full_name||b.customer_name,120);
  const eventId=bounded(body.experience_event_id,60);let validEvent=null;
  if(["food","hotel"].includes(category)&&!eventId)return json({error:"Food aur Hotel rating ke liye specific Day experience select karein."},400);
  if(eventId){if(!j)return json({error:"Journey not found"},404);const {data:ev}=await db.from("tour_experience_events").select("id,event_type,event_status,day_number,hotel_id").eq("id",eventId).eq("journey_id",j.id).maybeSingle();if(!ev||ev.event_status!=="served")return json({error:"Ye experience abhi review ke liye open nahi hua."},403);if((category==="food"&&!["breakfast","lunch","dinner"].includes(ev.event_type))||(category==="hotel"&&(ev.event_type!=="hotel"||ev.hotel_id!==validHotel))||(category==="bus"&&ev.event_type!=="bus")||(category==="package"&&!["darshan","sightseeing","other"].includes(ev.event_type)))return json({error:"Review category aur experience match nahi karte."},400);validEvent=ev.id;}
  const {data:created,error}=await db.from("jktour24_tour_reviews").insert({booking_id:b.id,journey_id:j?.id||null,package_slug:b.package_slug,ticket_number:ticket,reviewer_name:name,category,hotel_id:validHotel,experience_event_id:validEvent,rating,review_text:reviewText,status:"pending"}).select("id,status").single();
  if(error)return json({error:error.code==="23505"?"Is category ka review aap pehle hi submit kar chuke hain.":"Review save nahi ho paya."},409);
  return json({ok:true,review:created,message:"Review Admin approval ke liye bhej diya gaya hai."},201);
 }
 if(body.action==="yatra_upload_review_media"){
  const ticket=bounded(body.ticket_number,80),mobile=String(body.mobile||"").replace(/[^0-9]/g,""),mime=bounded(body.mime_type,100).toLowerCase(),caption=bounded(body.caption,240),raw=String(body.file_base64||"");
  if(!ticket||mobile.length<10||!raw)return json({error:"Ticket, mobile aur photo/video zaroori hai."},400);
  const allowed={"image/jpeg":"jpg","image/png":"png","image/webp":"webp","video/mp4":"mp4","video/webm":"webm"} as Record<string,string>;
  if(!allowed[mime])return json({error:"JPG, PNG, WEBP, MP4 aur WEBM files hi upload karein."},400);
  if(raw.length>11000000)return json({error:"File 8 MB se chhoti honi chahiye."},413);
  const {data:b,error:be}=await db.from("bookings").select("id,ticket_number,customer_mobile,customer_name,package_slug,travel_date,ticket_status").eq("ticket_number",ticket).eq("ticket_status","issued").maybeSingle();
  if(be||!b||String(b.customer_mobile||"").replace(/\D/g,"").slice(-10)!==mobile.slice(-10))return json({error:"Ticket aur registered mobile verify nahi hue."},403);
  const {data:activeJourney}=await db.from("tour_journeys").select("id,status").eq("package_slug",b.package_slug).eq("travel_date",b.travel_date).maybeSingle();if(!activeJourney||!["in_progress","completed"].includes(activeJourney.status))return json({error:"Photos/videos yatra start hone ke baad hi upload kar sakte hain."},403);
  const bytes=Uint8Array.from(atob(raw.replace(/^data:[^,]+,/, "")),c=>c.charCodeAt(0));
  if(bytes.length>8*1024*1024)return json({error:"File 8 MB se chhoti honi chahiye."},413);
  const mediaType=mime.startsWith("video/")?"video":"image",path="passenger-submissions/"+b.package_slug+"/"+crypto.randomUUID()+"."+allowed[mime];
  const {error:uploadError}=await db.storage.from("jktour24-tour-media").upload(path,bytes,{contentType:mime,upsert:false});
  if(uploadError)return json({error:"Media upload nahi ho paya. Storage bucket/policy check karein."},500);
  const {data:journey}=await db.from("tour_journeys").select("id").eq("package_slug",b.package_slug).eq("travel_date",b.travel_date).maybeSingle();
  const {data:created,error}=await db.from("jktour24_tour_review_media").insert({booking_id:b.id,journey_id:journey?.id||null,package_slug:b.package_slug,ticket_number:ticket,uploaded_by_name:b.customer_name,storage_path:path,media_type:mediaType,mime_type:mime,caption,status:"pending"}).select("id,status").single();
  if(error){await db.storage.from("jktour24-tour-media").remove([path]);return json({error:"Media record save nahi ho paya."},500);}
  return json({ok:true,media:created,message:"Photo/video Admin approval ke liye bhej diya gaya."},201);
 }
 if(body.action==="admin_list_review_moderation"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const [reviews,media]=await Promise.all([
   db.from("jktour24_tour_reviews").select("*,bookings(customer_name,customer_mobile,travel_date,booking_code),tour_room_hotels(hotel_name)").order("created_at",{ascending:false}).limit(500),
   db.from("jktour24_tour_review_media").select("*,bookings(customer_name,travel_date,booking_code)").order("created_at",{ascending:false}).limit(500)
  ]);
  if(reviews.error||media.error)return json({error:"Review moderation list load nahi ho saki."},500);
  return json({reviews:reviews.data||[],media:(media.data||[]).map((m:any)=>({...m,media_url:db.storage.from("jktour24-tour-media").getPublicUrl(m.storage_path).data.publicUrl}))});
 }
 if(body.action==="admin_moderate_review"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const id=bounded(body.id,60),status=bounded(body.status,20);if(!id||!["approved","rejected"].includes(status))return json({error:"Invalid review decision"},400);
  const {data,error}=await db.from("jktour24_tour_reviews").update({status,reviewed_at:new Date().toISOString(),reviewed_by:user.id}).eq("id",id).select("id,status").single();
  if(error||!data)return json({error:"Review update nahi ho paya."},500);return json({ok:true,review:data});
 }
 if(body.action==="admin_moderate_review_media"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const id=bounded(body.id,60),status=bounded(body.status,20);if(!id||!["approved","rejected"].includes(status))return json({error:"Invalid media decision"},400);
  const {data,error}=await db.from("jktour24_tour_review_media").update({status,reviewed_at:new Date().toISOString(),reviewed_by:user.id}).eq("id",id).select("id,status").single();
  if(error||!data)return json({error:"Media update nahi ho paya."},500);return json({ok:true,media:data});
 }

 if(body.action==="public_package_hotels"){
  const slug=bounded(body.package_slug,100);if(!/^[a-z0-9-]{1,100}$/i.test(slug))return json({error:"Valid package is required"},400);
  const {data:journeys,error:je}=await db.from("tour_journeys").select("id,title,travel_date").eq("package_slug",slug).order("travel_date",{ascending:false});
  if(je)return json({error:"Could not load package journeys"},500);
  const ids=(journeys||[]).map((x:any)=>x.id);if(!ids.length)return json({hotels:[]});
  const {data:hotels,error:he}=await db.from("tour_room_hotels").select("id,journey_id,hotel_name,address").in("journey_id",ids).order("created_at",{ascending:true});
  if(he)return json({error:"Could not load package hotels"},500);
  const result=(hotels||[]).map((h:any)=>({...h,journey_title:(journeys||[]).find((j:any)=>j.id===h.journey_id)?.title||"",travel_date:(journeys||[]).find((j:any)=>j.id===h.journey_id)?.travel_date||""}));
  return json({hotels:result});
 }
 if(body.action==="get_journey_pickup_points"){
  const slug=bounded(body.package_slug,100),date=bounded(body.travel_date,10);
  if(!slug||!/^\d{4}-\d{2}-\d{2}$/.test(date))return json({error:"Package aur travel date required hain"},400);
  const {data,error}=await db.from("tour_journeys").select("id,title,pickup_points,bus_label").eq("package_slug",slug).eq("travel_date",date).maybeSingle();
  if(error)return json({error:"Pickup points load nahi ho paye"},500);
  const points=(Array.isArray(data?.pickup_points)?data.pickup_points:[]).map((x:any)=>typeof x==="string"?{name:x,address:"",time:"",map_url:"",active:true}:{name:bounded(x?.name||x?.label,180),address:bounded(x?.address,400),time:bounded(x?.time,80),map_url:bounded(x?.map_url,500),active:x?.active!==false}).filter((x:any)=>x.name&&x.active);
  return json({journey:data?{id:data.id,title:data.title,bus_label:data.bus_label}:null,pickup_points:points});
 }
 if(body.action==="get_settings"){
  const {data,error}=await db.from("jktour24_settings").select("setting_value").eq("setting_key","site_config").maybeSingle();
  if(error)return json({error:"Could not load site settings"},500);
  return json({settings:data?.setting_value||{}});
 }
 if(body.action==="request_cancellation"){const token=String(body.token||"");if(!/^[a-f0-9]{48,80}$/i.test(token))return json({error:"Invalid status link"},400);const {data:b,error}=await db.from("bookings").select("id,ticket_status,cancellation_status").eq("status_token",token).maybeSingle();if(error||!b)return json({error:"Booking not found"},404);if(b.ticket_status!=="issued")return json({error:"केवल जारी टिकट के लिए अनुरोध किया जा सकता है।"},400);if(["requested","completed","approved"].includes(String(b.cancellation_status||"none")))return json({error:"कैंसिलेशन अनुरोध पहले से दर्ज है।"},409);const {error:upErr}=await db.from("bookings").update({cancellation_status:"requested",cancellation_requested_at:new Date().toISOString(),cancellation_reason:String(body.reason||"").slice(0,500),cancellation_policy_version:"2026-10-24-v1"}).eq("id",b.id);if(upErr)return json({error:"कैंसिलेशन अनुरोध सेव नहीं हो पाया।"},500);return json({ok:true,status:"requested"});}
 if(body.action==="status"){
  const token=String(body.token||"");if(!/^[a-f0-9]{48,80}$/i.test(token))return json({error:"Invalid status link"},400);
  const {data,error}=await db.from("bookings").select("id,booking_code,package_slug,package_name,customer_name,customer_mobile,travel_date,pickup_point,pickup_time,drop_point,drop_time,selected_seats,fare_total,payment_plan,payment_method,payment_status,amount_received,ticket_status,ticket_number,ticket_data,status,created_at,updated_at").eq("status_token",token).maybeSingle();
  if(error)return json({error:"Could not load booking status"},500);if(!data)return json({error:"Booking not found"},404);
  const deadline=new Date(data.created_at).getTime()+10*60*1000;
  if(data.payment_status==="pending"&&data.ticket_status!=="issued"&&Date.now()>=deadline){
   await db.from("bookings").update({status:"expired"}).eq("id",data.id).eq("payment_status","pending");
   await db.from("jktour24_seat_holds").delete().eq("booking_id",data.id).eq("hold_status","held");
   data.status="expired";
  }
  const {data:paidOrders}=await db.from("jktour24_payment_orders").select("amount_paise").eq("booking_id",data.id).eq("status","paid");
  data.online_paid_amount=Math.round((paidOrders||[]).reduce((sum:any,p:any)=>sum+(Number(p.amount_paise)||0),0)/100);
  data.balance_due=Math.max(0,Number(data.fare_total||0)-Number(data.amount_received||0));
  data.hold_expires_at=new Date(deadline).toISOString();
  return json({booking:data});
 }
 if(body.action==="seat_availability"){
  const slug=bounded(body.package_slug,100),date=bounded(body.travel_date,10);
  if(!slug||!/^\d{4}-\d{2}-\d{2}$/.test(date))return json({error:"Package aur travel date required hain"},400);
  const {data:journeyForPickup,error:journeyPickupError}=await db.from("tour_journeys").select("pickup_points").eq("package_slug",row.package_slug).eq("travel_date",row.travel_date).maybeSingle();
  if(journeyPickupError)return json({error:"Pickup selection verify nahi ho paya. Dobara try karein."},500);
  const configuredPoints=Array.isArray(journeyForPickup?.pickup_points)?journeyForPickup.pickup_points:[];
  if(configuredPoints.length){
   const selected=configuredPoints.map((x:any)=>typeof x==="string"?{name:x,time:"",active:true}:x).find((x:any)=>String(x?.name||x?.label||"").trim()===String(row.pickup_point||"").trim()&&x?.active!==false);
   if(!selected)return json({error:"कृपया इस यात्रा के उपलब्ध Pickup Point में से एक चुनें।"},400);
   row.pickup_point=String(selected.name||selected.label).slice(0,200);
   row.pickup_time=selected.time?String(selected.time).slice(0,50):row.pickup_time;
  }else if(!row.pickup_point)return json({error:"Pickup Point चुनना जरूरी है"},400);
  const now=new Date().toISOString();
  await db.from("jktour24_seat_holds").delete().eq("hold_status","held").lte("expires_at",now);
  const {data:holds,error:he}=await db.from("jktour24_seat_holds").select("seat_number,hold_status").eq("package_slug",slug).eq("travel_date",date).in("hold_status",["held","confirmed"]).gt("expires_at",now);
  if(he)return json({error:"Seat availability load nahi hui"},500);
  const {data:issued,error:ie}=await db.from("bookings").select("selected_seats").eq("package_slug",slug).eq("travel_date",date).eq("ticket_status","issued").not("status","in","(expired,cancelled)");
  if(ie)return json({error:"Confirmed seats check nahi ho paayin"},500);
  const seats=new Set((holds||[]).map((x:any)=>String(x.seat_number))),heldSeats=new Set((holds||[]).filter((x:any)=>x.hold_status==="held").map((x:any)=>String(x.seat_number))),confirmedSeats=new Set((holds||[]).filter((x:any)=>x.hold_status==="confirmed").map((x:any)=>String(x.seat_number)));
  for(const b of issued||[])for(const s of Array.isArray(b.selected_seats)?b.selected_seats:[]){seats.add(String(s));confirmedSeats.add(String(s));}
  return json({blocked_seats:[...seats],held_seats:[...heldSeats],confirmed_seats:[...confirmedSeats]});
 }
 if(body.action==="create"){
  const p=body.booking||{},required=["package_slug","package_name","customer_name","customer_mobile","payment_plan","payment_method"];
  if(required.some(k=>!String(p[k]??"").trim()))return json({error:"Required booking information is missing"},400);
  if(!["advance_40","full","custom"].includes(p.payment_plan)||!["cash","online"].includes(p.payment_method))return json({error:"Invalid payment choice"},400);if(p.cancellation_policy_accepted!==true||p.cancellation_policy_version!=="2026-10-24-v1")return json({error:"कृपया Cancellation & Refund Policy पढ़कर सहमति दें।"},400);
  const token=crypto.randomUUID().replaceAll("-","")+crypto.randomUUID().replaceAll("-","").slice(0,16),code="JK"+crypto.randomUUID().replaceAll("-","").slice(0,8).toUpperCase();
  const row={booking_code:code,status_token:token,package_slug:String(p.package_slug),package_name:String(p.package_name),customer_name:String(p.customer_name).slice(0,120),customer_mobile:String(p.customer_mobile).replace(/[^0-9+]/g,"").slice(0,20),customer_email:p.customer_email?String(p.customer_email).slice(0,160):null,customer_age:Number.isFinite(Number(p.customer_age))?Number(p.customer_age):null,customer_gender:p.customer_gender?String(p.customer_gender).slice(0,30):null,emergency_contacts:Array.isArray(p.emergency_contacts)?p.emergency_contacts:[],passenger_details:Array.isArray(p.passenger_details)?p.passenger_details:[],pickup_point:p.pickup_point?String(p.pickup_point).slice(0,200):null,pickup_time:p.pickup_time?String(p.pickup_time).slice(0,50):null,drop_point:p.drop_point?String(p.drop_point).slice(0,200):null,drop_time:p.drop_time?String(p.drop_time).slice(0,50):null,travel_date:p.travel_date||null,bus_details:p.bus_details&&typeof p.bus_details==="object"?p.bus_details:{},selected_seats:Array.isArray(p.selected_seats)?p.selected_seats:[],fare_total:Math.max(0,Number(p.fare_total)||0),payment_plan:p.payment_plan,payment_method:p.payment_method,payment_status:"pending",ticket_status:"not_issued",customer_notes:p.customer_notes?String(p.customer_notes).slice(0,1000):null};
  if(!row.travel_date||!row.selected_seats.length)return json({error:"यात्रा की तारीख और सीटें चुनना जरूरी है"},400);
  const now=new Date().toISOString();
  await db.from("jktour24_seat_holds").delete().eq("hold_status","held").lte("expires_at",now);
  const {data:existingHolds,error:holdReadError}=await db.from("jktour24_seat_holds").select("seat_number").eq("package_slug",row.package_slug).eq("travel_date",row.travel_date).in("hold_status",["held","confirmed"]).in("seat_number",row.selected_seats.map(String)).gt("expires_at",now);
  if(holdReadError)return json({error:"Seat availability could not be checked. Please try again."},500);
  const {data:issued,error:issuedError}=await db.from("bookings").select("selected_seats").eq("package_slug",row.package_slug).eq("travel_date",row.travel_date).eq("ticket_status","issued").neq("status","expired");
  if(issuedError)return json({error:"Confirmed seats could not be checked. Please try again."},500);
  const chosen=row.selected_seats.map((x:any)=>String(x));
  const alreadyBooked=new Set((issued||[]).flatMap((x:any)=>Array.isArray(x.selected_seats)?x.selected_seats.map((v:any)=>String(v)):[]));
  const conflict=(existingHolds||[]).some((x:any)=>chosen.includes(String(x.seat_number)))||chosen.some((x:string)=>alreadyBooked.has(x));
  if(conflict)return json({error:"आपकी चुनी हुई सीट में से कोई सीट पहले ही बुक या होल्ड है। कृपया दूसरी सीट चुनें।"},409);
  const {data,error}=await db.from("bookings").insert(row).select("id,booking_code,status_token,created_at").single();
  if(error)return json({error:"Booking could not be saved"},500);
  const expiresAt=new Date(Date.now()+10*60*1000).toISOString();
  const holds=row.selected_seats.map((seat:any)=>({package_slug:row.package_slug,travel_date:row.travel_date,seat_number:String(seat),booking_id:data.id,booking_code:code,hold_status:"held",expires_at:expiresAt}));
  const {error:reserveError}=await db.from("jktour24_seat_holds").insert(holds);
  if(reserveError){await db.from("bookings").delete().eq("id",data.id);return json({error:"यह सीट अभी किसी अन्य ग्राहक ने ले ली है। कृपया दूसरी सीट चुनें।"},409);}
  return json({booking:{...data,hold_expires_at:expiresAt}},201);
 }
 if(body.action==="admin_save_settings"){
  const authHeader=req.headers.get("Authorization")||"";
  if(!authHeader.startsWith("Bearer "))return json({error:"Admin login required"},401);
  const auth=createClient(url,anonKey,{global:{headers:{Authorization:authHeader}}});
  const {data:userData,error:userError}=await auth.auth.getUser();
  if(userError||!userData.user||userData.user.app_metadata?.role!=="admin")return json({error:"Admin permission required. Use an authorized admin account."},403);
  if(!body.settings||typeof body.settings!=="object"||Array.isArray(body.settings))return json({error:"Invalid settings"},400);
  const settings=body.settings;
  if(!settings.packages||!settings.buses||!settings.stops||!settings.payment)return json({error:"Package, bus, stop and payment settings are required"},400);
  const {error}=await db.from("jktour24_settings").upsert({setting_key:"site_config",setting_value:settings,updated_at:new Date().toISOString(),updated_by:userData.user.id},{onConflict:"setting_key"});
  if(error)return json({error:"Could not save settings"},500);
  return json({ok:true,settings});
 }
 if(["admin_list","admin_update"].includes(body.action)){
  const authHeader=req.headers.get("Authorization")||"";
  if(!authHeader.startsWith("Bearer "))return json({error:"Admin login required"},401);
  const auth=createClient(url,anonKey,{global:{headers:{Authorization:authHeader}}});
  const {data:userData,error:userError}=await auth.auth.getUser();
  if(userError||!userData.user||userData.user.app_metadata?.role!=="admin")return json({error:"Admin permission required. Use an authorized admin account."},403);
  if(body.action==="admin_cancellation_decision"){const authHeader=req.headers.get("Authorization")||"";if(!authHeader.startsWith("Bearer "))return json({error:"Admin login required"},401);const auth=createClient(url,anonKey,{global:{headers:{Authorization:authHeader}}});const {data:userData,error:userError}=await auth.auth.getUser();if(userError||!userData.user||userData.user.app_metadata?.role!=="admin")return json({error:"Admin permission required"},403);const id=String(body.booking_id||""),decision=String(body.decision||"");if(!id||!["approve","reject"].includes(decision))return json({error:"Invalid cancellation decision"},400);const {data:b,error}=await db.from("bookings").select("id,travel_date,created_at,passenger_details,selected_seats,amount_received,cancellation_status").eq("id",id).maybeSingle();if(error||!b)return json({error:"Booking not found"},404);if(b.cancellation_status!=="requested")return json({error:"लंबित कैंसिलेशन अनुरोध नहीं मिला।"},409);if(decision==="reject"){const {error:re}=await db.from("bookings").update({cancellation_status:"rejected"}).eq("id",id);if(re)return json({error:"Request could not be rejected"},500);return json({ok:true,status:"rejected"});}const now=Date.now(),travel=b.travel_date?new Date(String(b.travel_date)+"T00:00:00").getTime():NaN,daysLeft=Number.isFinite(travel)?Math.ceil((travel-now)/86400000):-1,ageHours=(now-new Date(b.created_at).getTime())/3600000,passengers=Array.isArray(b.passenger_details)?b.passenger_details.length:(Array.isArray(b.selected_seats)?b.selected_seats.length:1),received=Math.max(0,Number(b.amount_received)||0);let fee=0,refund=0;if(daysLeft>3){fee=ageHours<=48?0:Math.min(received,500*passengers);refund=Math.max(0,received-fee);}const {error:up}=await db.from("bookings").update({status:"cancelled",ticket_status:"cancelled",cancellation_status:"completed",cancellation_fee:fee,refund_amount:refund,refund_status:refund>0?"pending":"not_applicable",updated_at:new Date().toISOString()}).eq("id",id);if(up)return json({error:"Cancellation could not be approved"},500);await db.from("jktour24_seat_holds").delete().eq("booking_id",id);return json({ok:true,status:"completed",cancellation_fee:fee,refund_amount:refund,refund_status:refund>0?"pending":"not_applicable"});}
 if(body.action==="admin_list"){
   const {data,error}=await db.from("bookings").select("id,booking_code,status,package_name,customer_name,customer_mobile,emergency_contacts,passenger_details,pickup_point,pickup_time,drop_point,drop_time,selected_seats,fare_total,payment_plan,payment_method,payment_status,amount_received,ticket_status,ticket_number,travel_date,created_at,cancellation_status,cancellation_requested_at,cancellation_reason,cancellation_fee,refund_amount,refund_status").order("created_at",{ascending:false}).limit(200);
   if(error)return json({error:"Could not load bookings"},500);const bookings=data||[];if(bookings.length){const ids=bookings.map((b:any)=>b.id);const {data:paidOrders}=await db.from("jktour24_payment_orders").select("booking_id,amount_paise").in("booking_id",ids).eq("status","paid");const onlineByBooking=new Map<string,number>();for(const p of paidOrders||[])onlineByBooking.set(String(p.booking_id),(onlineByBooking.get(String(p.booking_id))||0)+(Number(p.amount_paise)||0));const {data:tourCollections}=await db.from("tour_payment_collections").select("booking_id,passenger_name,amount,payment_method,reference_note,collected_at,collected_by").in("booking_id",ids).order("collected_at",{ascending:false});const {data:attendanceRows}=await db.from("tour_passenger_attendance").select("booking_id,passenger_name,attendance_status,marked_at,marked_by").in("booking_id",ids);for(const b of bookings){b.online_paid_amount=Math.round((onlineByBooking.get(String(b.id))||0)/100)+(tourCollections||[]).filter((p:any)=>String(p.booking_id)===String(b.id)&&p.payment_method==="online").reduce((sum:number,p:any)=>sum+(Number(p.amount)||0),0);b.balance_due=Math.max(0,Number(b.fare_total||0)-Number(b.amount_received||0));b.tour_payment_collections=(tourCollections||[]).filter((p:any)=>String(p.booking_id)===String(b.id));b.attendance_records=(attendanceRows||[]).filter((p:any)=>String(p.booking_id)===String(b.id));b.attendance_present=b.attendance_records.filter((p:any)=>p.attendance_status==="present").length;b.attendance_total=Array.isArray(b.passenger_details)?b.passenger_details.length:1;}}return json({bookings});
  }
  const id=String(body.id||""),payment=String(body.payment_status||"");
  if(!id||!["pending","advance_received","fully_paid","payment_issue"].includes(payment))return json({error:"Invalid update"},400);
  const patch:any={payment_status:payment,amount_received:Math.max(0,Number(body.amount_received)||0),admin_notes:String(body.admin_notes||"").slice(0,1000)};
  if(body.issue_ticket===true){
   if(!["advance_received","fully_paid"].includes(payment))return json({error:"Confirm received payment before issuing a ticket"},400);
   patch.ticket_status="issued";patch.ticket_number="TKT-"+String(body.booking_code||"").replace(/[^A-Z0-9]/gi,"").slice(0,20);patch.ticket_data=body.ticket_data&&typeof body.ticket_data==="object"?body.ticket_data:{issued_at:new Date().toISOString(),message:"JKTour24 ticket issued by admin"};
  }
  const {data,error}=await db.from("bookings").update(patch).eq("id",id).select("booking_code,payment_status,amount_received,ticket_status,ticket_number,ticket_data").single();
  if(error)return json({error:"Booking update failed"},500);
  if(body.issue_ticket===true){await db.from("jktour24_seat_holds").update({hold_status:"confirmed",expires_at:"9999-12-31T23:59:59.000Z"}).eq("booking_id",id).eq("hold_status","held");}
  if(payment==="pending"){await db.from("jktour24_seat_holds").delete().eq("booking_id",id).eq("hold_status","held");}
  return json({booking:data});
 }

 async function authorizedUser(req:Request, role:string){
  const h=req.headers.get("Authorization")||"";
  if(!h.startsWith("Bearer "))return {error:"Login required",user:null};
  const auth=createClient(url,anonKey,{global:{headers:{Authorization:h}}});
  const {data,error}=await auth.auth.getUser();
  if(error||!data.user)return {error:"Login session invalid",user:null};
  if(data.user.app_metadata?.role!==role)return {error:"Permission denied",user:null};
  return {error:null,user:data.user};
 }

 async function roomAccess(req:Request,journeyId:string){
  const h=req.headers.get("Authorization")||"";
  if(!h.startsWith("Bearer "))return {error:"Login required",user:null,journey:null};
  const auth=createClient(url,anonKey,{global:{headers:{Authorization:h}}});
  const {data,error}=await auth.auth.getUser();const user=data.user;
  if(error||!user)return {error:"Login session invalid",user:null,journey:null};
  const role=user.app_metadata?.role;if(!["admin","tour_manager"].includes(role))return {error:"Admin or Tour Manager permission required",user:null,journey:null};
  const {data:journey,error:je}=await db.from("tour_journeys").select("id,package_slug,travel_date,manager_user_id").eq("id",journeyId).maybeSingle();
  if(je||!journey)return {error:"Journey not found",user,journey:null};
  if(role==="tour_manager"&&journey.manager_user_id!==user.id)return {error:"This tour is not assigned to your account",user,journey};
  return {error:null,user,journey};
 }
 if(["room_list","room_list_passengers","room_save_hotel","room_save_room","room_save_room_passengers"].includes(body.action)){
  const journeyId=bounded(body.journey_id,60);if(!journeyId)return json({error:"Journey is required"},400);
  const access=await roomAccess(req,journeyId);if(access.error||!access.user||!access.journey)return json({error:access.error||"Permission denied"},403);
  const journey=access.journey,user=access.user;
  if(body.action==="room_list"){
   const {data:hotels,error:he}=await db.from("tour_room_hotels").select("*").eq("journey_id",journeyId).order("created_at",{ascending:true});
   if(he)return json({error:"Could not load hotels. Apply the room-allocation SQL migration first."},500);
   const {data:rooms,error:re}=await db.from("tour_room_rooms").select("*").eq("journey_id",journeyId).order("room_number",{ascending:true});
   if(re)return json({error:"Could not load rooms"},500);
   const {data:assignments,error:ae}=await db.from("tour_room_assignments").select("id,hotel_id,room_id,booking_id,ticket_number,passenger_index,passenger_name,passenger_age,passenger_type,ticketed").eq("journey_id",journeyId);
   if(ae)return json({error:"Could not load room assignments"},500);
   return json({hotels:(hotels||[]).map((h:any)=>({...h,rooms:(rooms||[]).filter((r:any)=>r.hotel_id===h.id).map((r:any)=>({...r,occupancy:(assignments||[]).filter((a:any)=>a.room_id===r.id).length,persons:(assignments||[]).filter((a:any)=>a.room_id===r.id).length,paid_occupancy:(assignments||[]).filter((a:any)=>a.room_id===r.id&&a.ticketed).length,free_children:(assignments||[]).filter((a:any)=>a.room_id===r.id&&!a.ticketed&&a.passenger_type==="Child").length,paid_children:(assignments||[]).filter((a:any)=>a.room_id===r.id&&a.ticketed&&a.passenger_type==="Child").length,adults:(assignments||[]).filter((a:any)=>a.room_id===r.id&&a.passenger_type==="Adult"&&a.ticketed).length,children:(assignments||[]).filter((a:any)=>a.room_id===r.id&&a.passenger_type==="Child").length}))})),assignments:assignments||[]});
  }
  if(body.action==="room_list_passengers"){
   const {data:bookings,error:be}=await db.from("bookings").select("id,ticket_number,customer_name,customer_mobile,passenger_details,package_slug,travel_date").eq("package_slug",journey.package_slug).eq("travel_date",journey.travel_date).eq("ticket_status","issued").not("status","in","(cancelled,expired)").order("created_at",{ascending:true});
   if(be)return json({error:"Could not load journey passengers"},500);
   const {data:assigned,error:ae}=await db.from("tour_room_assignments").select("booking_id,passenger_index,room_id,hotel_id,passenger_name,passenger_age,passenger_type,ticketed,ticket_number,tour_room_rooms(room_number),tour_room_hotels(hotel_name)").eq("journey_id",journeyId);
   if(ae)return json({error:"Could not load current room assignments"},500);
   const passengers=[];for(const b of bookings||[]){const list=Array.isArray(b.passenger_details)&&b.passenger_details.length?b.passenger_details:[{name:b.customer_name,mobile:b.customer_mobile,age:b.customer_age}];for(let i=0;i<list.length;i++){const p=list[i]||{},name=bounded(p.name||p.full_name||p.passenger_name||(i===0?b.customer_name:"Yatri "+(i+1)),120),rawAge=p.age??(i===0?b.customer_age:null),age=rawAge!==null&&rawAge!==""&&Number.isFinite(Number(rawAge))&&Number(rawAge)>=0&&Number(rawAge)<=120?Number(rawAge):null,category=age===null?"Unknown":age>=18?"Adult":"Child",ticketed=typeof p.ticketed==="boolean"?p.ticketed:(age!==null&&age>=6),a=(assigned||[]).find((x:any)=>x.booking_id===b.id&&Number(x.passenger_index)===i);passengers.push({key:String(b.id)+":"+i,booking_id:b.id,passenger_index:i,name,age,category,ticketed,mobile:bounded(p.mobile||p.phone||(i===0?b.customer_mobile:""),25),ticket_number:b.ticket_number,room_id:a?.room_id||null,room_label:a?(a.tour_room_rooms?.room_number+" · "+a.tour_room_hotels?.hotel_name):""});}}
   return json({passengers});
  }
  if(body.action==="room_save_hotel"){
   const name=bounded(body.hotel_name,180),address=bounded(body.address,400);if(!name)return json({error:"Hotel name is required"},400);
   const {data,error}=await db.from("tour_room_hotels").insert({journey_id:journeyId,hotel_name:name,address:address||null,created_by:user.id}).select("*").single();
   if(error)return json({error:"Could not save hotel. Check that the SQL migration has been applied."},500);return json({hotel:data},201);
  }
  if(body.action==="room_save_room"){
   const hotelId=bounded(body.hotel_id,60),number=bounded(body.room_number,40),capacity=Number(body.capacity);if(!hotelId||!number||!Number.isInteger(capacity)||capacity<1||capacity>20)return json({error:"Room number and capacity (1–20) are required"},400);
   const {data:hotel}=await db.from("tour_room_hotels").select("id").eq("id",hotelId).eq("journey_id",journeyId).maybeSingle();if(!hotel)return json({error:"Hotel does not belong to this journey"},403);
   const {data,error}=await db.from("tour_room_rooms").insert({journey_id:journeyId,hotel_id:hotelId,room_number:number,capacity}).select("*").single();
   if(error)return json({error:"Could not save room. This room number may already exist in this hotel."},409);return json({room:data},201);
  }
  if(body.action==="room_save_room_passengers"){
   const roomId=bounded(body.room_id,60),selected=Array.isArray(body.passengers)?body.passengers.slice(0,100):[];
   const {data:room}=await db.from("tour_room_rooms").select("id,hotel_id,capacity").eq("id",roomId).eq("journey_id",journeyId).maybeSingle();if(!room)return json({error:"Room not found for this journey"},404);
   
   const rows=[];for(const p of selected){const bookingId=bounded(p.booking_id,60),idx=Number(p.passenger_index),name=bounded(p.passenger_name,120),ticket=bounded(p.ticket_number,80);if(!bookingId||!Number.isInteger(idx)||idx<0||!name||!ticket)return json({error:"Invalid passenger selection"},400);
    const {data:b}=await db.from("bookings").select("id,ticket_number,customer_name,passenger_details,package_slug,travel_date,ticket_status").eq("id",bookingId).maybeSingle();if(!b||b.ticket_status!=="issued"||b.package_slug!==journey.package_slug||b.travel_date!==journey.travel_date||b.ticket_number!==ticket)return json({error:"Selected passenger does not belong to this journey"},403);
    const list=Array.isArray(b.passenger_details)&&b.passenger_details.length?b.passenger_details:[{name:b.customer_name,age:b.customer_age}];const item=list[idx],validName=bounded(item?.name||item?.full_name||item?.passenger_name||(idx===0?b.customer_name:"Yatri "+(idx+1)),120),rawAge=item?.age??(idx===0?b.customer_age:null),validAge=rawAge!==null&&rawAge!==""&&Number.isFinite(Number(rawAge))?Number(rawAge):null,submittedAge=p.passenger_age!==null&&p.passenger_age!==""&&Number.isFinite(Number(p.passenger_age))?Number(p.passenger_age):null,validTicketed=typeof item?.ticketed==="boolean"?item.ticketed:(validAge!==null&&validAge>=6),submittedTicketed=p.ticketed===true;if(!item||validName!==name||validAge!==submittedAge||validTicketed!==submittedTicketed)return json({error:"Passenger name/age/ticket status did not match booking. Refresh the list."},403);
    rows.push({journey_id:journeyId,hotel_id:room.hotel_id,room_id:roomId,booking_id:bookingId,ticket_number:ticket,passenger_index:idx,passenger_name:name,passenger_age:validAge,passenger_type:validAge===null?"Unknown":validAge>=18?"Adult":"Child",ticketed:validTicketed,assigned_by:user.id,updated_at:new Date().toISOString()});
   }
   const paidCount=rows.filter((x:any)=>x.ticketed).length;if(paidCount>Number(room.capacity))return json({error:"Ticket paid passengers room capacity se zyada hain. Free children capacity mein count nahi honge."},409);
   const {data:old,error:oe}=await db.from("tour_room_assignments").select("id,booking_id,passenger_index").eq("journey_id",journeyId).eq("room_id",roomId);if(oe)return json({error:"Could not read existing room list"},500);
   const keys=new Set(rows.map((x:any)=>x.booking_id+":"+x.passenger_index));
   for(const a of old||[])if(!keys.has(a.booking_id+":"+a.passenger_index)){const {error:de}=await db.from("tour_room_assignments").delete().eq("id",a.id);if(de)return json({error:"Could not remove a passenger from this room"},500);}
   if(rows.length){const {error:up}=await db.from("tour_room_assignments").upsert(rows,{onConflict:"journey_id,booking_id,passenger_index"});if(up)return json({error:"Could not save room assignments"},500);}
   return json({ok:true,assigned:rows.length});
  }
 }
 if(body.action==="manager_login"){
  const name=bounded(body.full_name,120).toLowerCase(),mobile=bounded(body.mobile,25),password=String(body.password||"");
  if(!name||!mobile||!password)return json({error:"Naam, mobile aur password bharein"},400);
  const {data:manager,error:managerError}=await db.from("tour_managers").select("user_id,full_name,email,mobile,active").eq("mobile",mobile).maybeSingle();
  if(managerError||!manager||!manager.active||String(manager.full_name||"").trim().toLowerCase()!==name)return json({error:"Manager name ya mobile number sahi nahi hai"},401);
  const authClient=createClient(url,anonKey);
  const {data:loginData,error:loginError}=await authClient.auth.signInWithPassword({email:manager.email,password});
  if(loginError||!loginData.session||loginData.user?.app_metadata?.role!=="tour_manager")return json({error:"Password galat hai"},401);
  return json({session:{access_token:loginData.session.access_token,refresh_token:loginData.session.refresh_token}});
 }
 if(body.action==="admin_create_tour_manager"){
  const {error:authError,user}=await authorizedUser(req,"admin");
  if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const name=bounded(body.full_name,120),mobile=bounded(body.mobile,25),digits=mobile.replace(/\\D/g,"");
  if(!name||digits.length<7)return json({error:"Manager ka naam aur sahi mobile number zaroori hai"},400);
  const {data:existing}=await db.from("tour_managers").select("user_id").eq("mobile",mobile).maybeSingle();
  if(existing)return json({error:"Is mobile number se Tour Manager pehle se bana hua hai"},409);
  const email="tm."+digits+"@manager.jktour24.com",password=name;
  const {data:created,error:createError}=await db.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{full_name:name},app_metadata:{role:"tour_manager"}});
  if(createError||!created.user)return json({error:createError?.message||"Could not create manager login"},400);
  const {error:profileError}=await db.from("tour_managers").insert({user_id:created.user.id,full_name:name,email,mobile,active:true});
  if(profileError){await db.auth.admin.deleteUser(created.user.id);return json({error:"Manager profile could not be saved"},500);}
  return json({manager:{user_id:created.user.id,full_name:name,mobile,active:true}},201);
 }
 if(body.action==="admin_list_tour_managers"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const {data,error}=await db.from("tour_managers").select("user_id,full_name,email,mobile,active,created_at").order("created_at",{ascending:false});
  if(error)return json({error:"Could not load Tour Managers"},500);return json({managers:data||[]});
 }
 if(body.action==="admin_seat_report"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const {data,error}=await db.from("bookings").select("id,package_slug,package_name,travel_date,selected_seats,bus_details,ticket_status,payment_status,status,created_at").order("travel_date",{ascending:true}).limit(5000);
  if(error)return json({error:"Could not load package seat report"},500);
  const rows=new Map();
  for(const b of data||[]){
   const key=String(b.package_slug||"unknown")+"|"+String(b.travel_date||"date_tbd");
   if(!rows.has(key))rows.set(key,{package_slug:b.package_slug||"",package_name:b.package_name||b.package_slug||"Package",travel_date:b.travel_date||null,capacity:Number(b.bus_details?.capacity)||null,booking_count:0,confirmed_bookings:0,pending_bookings:0,confirmed_seats:[],pending_seats:[]});
   const r=rows.get(key),seats=Array.isArray(b.selected_seats)?b.selected_seats.map((s:any)=>String(s)):[],valid=b.status!=="expired"&&b.status!=="cancelled"&&b.ticket_status!=="cancelled";
   if(Number(b.bus_details?.capacity)>0)r.capacity=Number(b.bus_details.capacity);
   if(valid){r.booking_count++;if(b.ticket_status==="issued"){r.confirmed_bookings++;seats.forEach((s:string)=>r.confirmed_seats.push(s));}else if(b.status!=="expired"){r.pending_bookings++;seats.forEach((s:string)=>r.pending_seats.push(s));}}
  }
  const report=[...rows.values()].map((r:any)=>{r.confirmed_seats=[...new Set(r.confirmed_seats)];r.pending_seats=[...new Set(r.pending_seats)].filter((s:string)=>!r.confirmed_seats.includes(s));r.confirmed_seat_count=r.confirmed_seats.length;r.pending_seat_count=r.pending_seats.length;r.available_seats=r.capacity===null?null:Math.max(0,r.capacity-r.confirmed_seat_count-r.pending_seat_count);return r;});
  return json({report});
 }
 if(body.action==="admin_journey_passengers"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const journeyId=bounded(body.journey_id,60);if(!journeyId)return json({error:"Journey required"},400);
  const {data:journey,error:je}=await db.from("tour_journeys").select("id,package_slug,travel_date").eq("id",journeyId).maybeSingle();
  if(je||!journey)return json({error:"Journey not found"},404);
  if(!journey.package_slug||!journey.travel_date)return json({error:"Package/date missing"},400);
  const {data:bookings,error}=await db.from("bookings").select("ticket_number,booking_code,customer_name,customer_mobile,passenger_details,selected_seats,pickup_point,pickup_time,ticket_status,status").eq("package_slug",journey.package_slug).eq("travel_date",journey.travel_date).eq("ticket_status","issued").not("status","in","(cancelled,expired)").order("created_at",{ascending:true});
  if(error)return json({error:"Passenger list load nahi hui"},500);
  const passengers:any[]=[];
  for(const b of bookings||[]){const list=Array.isArray(b.passenger_details)&&b.passenger_details.length?b.passenger_details:[{name:b.customer_name,mobile:b.customer_mobile}];const seats=Array.isArray(b.selected_seats)?b.selected_seats:[];for(let i=0;i<list.length;i++){const p=list[i]||{},raw=p.seat??p.seat_number??seats[i],seat=raw&&typeof raw==="object"?(raw.seat_number||raw.seat||raw.label||""):raw;passengers.push({name:bounded(p.name||p.full_name||p.passenger_name||(i===0?b.customer_name:"Yatri "+(i+1)),120),mobile:bounded(p.mobile||p.phone||(i===0?b.customer_mobile:""),25),seat:seat??null,ticket_number:b.ticket_number,booking_code:b.booking_code,pickup_point:b.pickup_point||"Pickup not selected",pickup_time:b.pickup_time||""});}}
  const groups=new Map<string,any>();for(const p of passengers){if(!groups.has(p.pickup_point))groups.set(p.pickup_point,{name:p.pickup_point,time:p.pickup_time,total:0,passengers:[]});const g=groups.get(p.pickup_point);g.total++;g.passengers.push(p);}
  return json({passengers,pickup_summary:[...groups.values()],summary:{total:passengers.length}});
 }
 if(body.action==="admin_list_journeys"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const {data,error}=await db.from("tour_journeys").select("*,tour_managers(full_name,email,mobile),tour_journey_stops(*)").order("travel_date",{ascending:true});
  if(error)return json({error:"Could not load tours"},500);return json({journeys:data||[]});
 }
 if(body.action==="admin_save_journey"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const p=body.journey||{},title=bounded(p.title,180),id=bounded(p.id,60);if(!title)return json({error:"Tour name is required"},400);
  const patch:any={title,package_slug:bounded(p.package_slug,100)||null,travel_date:p.travel_date||null,bus_label:bounded(p.bus_label,100)||null,pickup_points:Array.isArray(p.pickup_points)?p.pickup_points.slice(0,80).map((x:any)=>typeof x==="string"?bounded(x,180):({name:bounded(x?.name||x?.label,180),address:bounded(x?.address,400),time:bounded(x?.time,80),map_url:bounded(x?.map_url,500),active:x?.active!==false})).filter((x:any)=>typeof x==="string"?!!x:!!x.name):[],manager_user_id:bounded(p.manager_user_id,60)||null,welcome_message:bounded(p.welcome_message,1200)||null,packing_list:Array.isArray(p.packing_list)?p.packing_list.slice(0,50):[],updated_at:new Date().toISOString()};
  if(patch.manager_user_id){const {data:m}=await db.from("tour_managers").select("user_id").eq("user_id",patch.manager_user_id).eq("active",true).maybeSingle();if(!m)return json({error:"Select an active Tour Manager"},400);}
  let result;if(id){const {data,error}=await db.from("tour_journeys").update(patch).eq("id",id).select("*").single();if(error)return json({error:"Could not update tour"},500);result=data;}else{patch.created_by=user.id;const {data,error}=await db.from("tour_journeys").insert(patch).select("*").single();if(error)return json({error:"Could not create tour"},500);result=data;}
  return json({journey:result});
 }
 if(body.action==="admin_save_route_stop"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const p=body.stop||{},journeyId=bounded(p.journey_id,60),name=bounded(p.stop_name,180),day=Math.max(1,Math.min(31,Number(p.day_number)||1));if(!journeyId||!name)return json({error:"Tour and stop name are required"},400);
  const patch:any={journey_id:journeyId,day_number:day,stop_name:name,stop_type:bounded(p.stop_type,40)||"other",address:bounded(p.address,400)||null,image_url:/^https?:\/\//i.test(String(p.image_url||""))?bounded(p.image_url,1000):null,latitude:p.latitude!==""&&Number.isFinite(Number(p.latitude))?Number(p.latitude):null,longitude:p.longitude!==""&&Number.isFinite(Number(p.longitude))?Number(p.longitude):null,planned_time:p.planned_time||null,departure_time:p.departure_time||null,map_url:bounded(p.map_url,600)||null,expected_minutes:p.expected_minutes!==""&&Number.isFinite(Number(p.expected_minutes))?Math.max(0,Math.min(1440,Number(p.expected_minutes))):null,public_message:bounded(p.public_message,1000)||null,stop_order:Math.max(1,Number(p.stop_order)||1),is_temporary:!!p.is_temporary,created_by:user.id};
  const stopId=bounded(p.id,60);let result;
  if(stopId){const {data,error}=await db.from("tour_journey_stops").update(patch).eq("id",stopId).eq("journey_id",journeyId).select("*").single();if(error)return json({error:"Could not update route stop"},500);result=data;}
  else{const {data,error}=await db.from("tour_journey_stops").insert(patch).select("*").single();if(error)return json({error:"Could not add stop"},500);result=data;}
  return json({stop:result},stopId?200:201);
 }
 if(body.action==="admin_stop_status"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const stopId=bounded(body.stop_id,60),status=bounded(body.status,30);if(!["upcoming","in_progress","reached","completed","skipped"].includes(status))return json({error:"Invalid stop status"},400);
  const {data:stop}=await db.from("tour_journey_stops").select("id,journey_id,stop_name").eq("id",stopId).maybeSingle();if(!stop)return json({error:"Stop not found"},404);
  const now=new Date().toISOString(),patch:any={status};if(status==="reached")patch.reached_at=now;if(status==="completed")patch.departed_at=now;
  const {data,error}=await db.from("tour_journey_stops").update(patch).eq("id",stopId).select("*").single();if(error)return json({error:"Could not update stop status"},500);
  await db.from("tour_journey_updates").insert({journey_id:stop.journey_id,update_type:"stop_status",message:stop.stop_name+" — "+status,created_by:user.id});return json({stop:data});
 }
 if(body.action==="admin_delete_route_stop"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const stopId=bounded(body.stop_id,60);if(!stopId)return json({error:"Stop required"},400);
  const {error}=await db.from("tour_journey_stops").delete().eq("id",stopId);if(error)return json({error:"Could not delete route stop"},500);return json({ok:true});
 }
 if(body.action==="manager_list_journeys"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const {data,error}=await db.from("tour_journeys").select("*,tour_journey_stops(*)").eq("manager_user_id",user.id).order("travel_date",{ascending:true});
  if(error)return json({error:"Could not load assigned tours"},500);return json({journeys:data||[]});
 }
 if(body.action==="manager_journey_passengers"){
  const journeyId=bounded(body.journey_id,60);if(!journeyId)return json({error:"Journey required"},400);
  const access=await roomAccess(req,journeyId);if(access.error||!access.user||!access.journey)return json({error:access.error||"Permission denied"},403);
  const journey=access.journey;if(!journey.package_slug||!journey.travel_date)return json({error:"Is yatra ka package ya travel date set nahi hai."},400);
  const {data:bookings,error}=await db.from("bookings").select("id,ticket_number,booking_code,customer_name,customer_mobile,customer_age,passenger_details,selected_seats,pickup_point,pickup_time,package_slug,travel_date,fare_total,amount_received,status,ticket_status").eq("package_slug",journey.package_slug).eq("travel_date",journey.travel_date).eq("ticket_status","issued").not("status","in","(cancelled,expired)").order("created_at",{ascending:true});
  if(error)return json({error:"Journey passenger list load nahi ho payi."},500);
  const tickets=(bookings||[]).map((b:any)=>b.ticket_number).filter(Boolean);
  const {data:attendance,error:attendanceError}=tickets.length?await db.from("tour_passenger_attendance").select("ticket_number,passenger_name,attendance_status,pickup_point").eq("journey_id",journeyId).in("ticket_number",tickets):{data:[],error:null};
  if(attendanceError)return json({error:"Passenger attendance load nahi ho payi."},500);
  const statusMap=new Map((attendance||[]).map((a:any)=>[String(a.ticket_number)+"|"+String(a.passenger_name),a]));
  const passengers:any[]=[];
  for(const b of bookings||[]){
   const list=Array.isArray(b.passenger_details)&&b.passenger_details.length?b.passenger_details:[{name:b.customer_name,mobile:b.customer_mobile,age:b.customer_age}];
   const seats=Array.isArray(b.selected_seats)?b.selected_seats:[];
   for(let i=0;i<list.length;i++){
    const p=list[i]||{},name=bounded(p.name||p.full_name||p.passenger_name||(i===0?b.customer_name:"Yatri "+(i+1)),120),a:any=statusMap.get(String(b.ticket_number)+"|"+name);
    const rawSeat=p.seat??p.seat_number??seats[i],seat=rawSeat&&typeof rawSeat==="object"?(rawSeat.seat_number||rawSeat.seat||rawSeat.label||""):rawSeat;
    const fare=Number(b.fare_total)||0,received=Number(b.amount_received)||0;
    passengers.push({name,mobile:bounded(p.mobile||p.phone||(i===0?b.customer_mobile:""),25),age:p.age??null,seat:seat??null,ticket_number:b.ticket_number,booking_code:b.booking_code,pickup_point:bounded(b.pickup_point||a?.pickup_point||"",180),pickup_time:bounded(b.pickup_time||"",50),attendance_status:a?.attendance_status||"not_present",fare_total:fare,amount_received:received,balance_due:Math.max(0,fare-received)});
   }
  }
  const present=passengers.filter((p:any)=>p.attendance_status==="present").length;
  const pickupMap=new Map<string,any>();
  for(const p of passengers){const key=p.pickup_point||"Pickup not selected";if(!pickupMap.has(key))pickupMap.set(key,{name:key,time:p.pickup_time||"",total:0,present:0,absent:0,passengers:[]});const g=pickupMap.get(key);g.total++;g.passengers.push(p);if(p.attendance_status==="present")g.present++;else g.absent++;}
  return json({passengers,pickup_summary:[...pickupMap.values()],summary:{total:passengers.length,present,absent:passengers.length-present,seats:passengers.filter((p:any)=>p.seat!==null&&p.seat!=="").length}});
 }
 if(body.action==="manager_save_pickup_points"){
  const journeyId=bounded(body.journey_id,60),raw=Array.isArray(body.pickup_points)?body.pickup_points.slice(0,80):[];
  if(!journeyId)return json({error:"Journey required"},400);
  const access=await roomAccess(req,journeyId);if(access.error||!access.user||!access.journey)return json({error:access.error||"Permission denied"},403);
  const points=raw.map((x:any)=>typeof x==="string"?bounded(x,180):({name:bounded(x?.name||x?.label,180),address:bounded(x?.address,400),time:bounded(x?.time,80),map_url:bounded(x?.map_url,500),active:x?.active!==false})).filter((x:any)=>typeof x==="string"?!!x:!!x.name);
  if(points.length>80)return json({error:"Maximum 80 pickup points allowed"},400);
  const {data,error}=await db.from("tour_journeys").update({pickup_points:points,updated_at:new Date().toISOString()}).eq("id",journeyId).select("id,pickup_points").single();
  if(error)return json({error:"Pickup Points save nahi ho paye"},500);
  return json({pickup_points:data.pickup_points||[]});
 }
 if(body.action==="manager_add_stop"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const p=body.stop||{},journeyId=bounded(p.journey_id,60),name=bounded(p.stop_name,180);
  const {data:journey}=await db.from("tour_journeys").select("id").eq("id",journeyId).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);if(!name)return json({error:"Stop name is required"},400);
  const day=Math.max(1,Math.min(31,Number(p.day_number)||1));
  const {data:existing}=await db.from("tour_journey_stops").select("stop_order").eq("journey_id",journeyId).eq("day_number",day).order("stop_order",{ascending:false}).limit(1);
  const patch:any={journey_id:journeyId,day_number:day,stop_name:name,stop_type:bounded(p.stop_type,40)||"tea_break",address:bounded(p.address,400)||null,latitude:p.latitude!==""&&Number.isFinite(Number(p.latitude))?Number(p.latitude):null,longitude:p.longitude!==""&&Number.isFinite(Number(p.longitude))?Number(p.longitude):null,planned_time:p.planned_time||null,departure_time:p.departure_time||null,map_url:bounded(p.map_url,600)||null,expected_minutes:p.expected_minutes!==""&&Number.isFinite(Number(p.expected_minutes))?Math.max(0,Math.min(1440,Number(p.expected_minutes))):null,public_message:bounded(p.public_message,1000)||null,stop_order:(Number(existing?.[0]?.stop_order)||0)+1,is_temporary:true,created_by:user.id,status:"upcoming"};
  const {data:stop,error}=await db.from("tour_journey_stops").insert(patch).select("*").single();if(error)return json({error:"Could not publish stop"},500);
  await db.from("tour_journey_updates").insert({journey_id:journeyId,update_type:"stop_added",message:"Naya stop: "+name,created_by:user.id});return json({stop},201);
 }
 if(body.action==="manager_update_route_stop"||body.action==="manager_delete_route_stop"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const stopId=bounded(body.stop_id||body.stop?.id,60);if(!stopId)return json({error:"Stop required"},400);
  const {data:stop}=await db.from("tour_journey_stops").select("id,journey_id,stop_name").eq("id",stopId).maybeSingle();if(!stop)return json({error:"Stop not found"},404);
  const {data:journey}=await db.from("tour_journeys").select("id").eq("id",stop.journey_id).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
  if(body.action==="manager_delete_route_stop"){const {error}=await db.from("tour_journey_stops").delete().eq("id",stopId);if(error)return json({error:"Could not delete route stop"},500);return json({ok:true});}
  const p=body.stop||{},name=bounded(p.stop_name,180);if(!name)return json({error:"Stop name is required"},400);
  const patch:any={day_number:Math.max(1,Math.min(31,Number(p.day_number)||1)),stop_name:name,stop_type:bounded(p.stop_type,40)||"other",address:bounded(p.address,400)||null,image_url:/^https?:\/\//i.test(String(p.image_url||""))?bounded(p.image_url,1000):null,planned_time:p.planned_time||null,departure_time:p.departure_time||null,map_url:bounded(p.map_url,600)||null,expected_minutes:p.expected_minutes!==""&&Number.isFinite(Number(p.expected_minutes))?Math.max(0,Math.min(1440,Number(p.expected_minutes))):null,latitude:p.latitude!==""&&Number.isFinite(Number(p.latitude))?Number(p.latitude):null,longitude:p.longitude!==""&&Number.isFinite(Number(p.longitude))?Number(p.longitude):null,public_message:bounded(p.public_message,1000)||null};
  const {data,error}=await db.from("tour_journey_stops").update(patch).eq("id",stopId).select("*").single();if(error)return json({error:"Could not update route stop"},500);return json({stop:data});
 }
 if(body.action==="manager_list_teerth_places"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const journeyId=bounded(body.journey_id,60);const {data:journey}=await db.from("tour_journeys").select("id").eq("id",journeyId).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
  const {data:places,error}=await db.from("teerth_city_places").select("id,city_name,place_name,place_type,image_url,description,display_order").eq("active",true).order("display_order",{ascending:true});if(error)return json({error:"Darshan directory load nahi hui"},500);
  const {data:statuses}=await db.from("tour_journey_place_status").select("place_id,status").eq("journey_id",journeyId);
  const stopText=(await db.from("tour_journey_stops").select("stop_name,address,public_message").eq("journey_id",journeyId)).data||[];
  const routeText=stopText.map((x:any)=>[x.stop_name,x.address,x.public_message].join(" ")).join(" ").toLowerCase();
  const cities=[...new Set((places||[]).map((x:any)=>x.city_name).filter((city:string)=>{const name=city.toLowerCase();const aliases=name==="kashi"?["kashi","banaras","varanasi"]:[name];return aliases.some(alias=>routeText.includes(alias));}))];
  return json({places:(places||[]).filter((x:any)=>cities.includes(x.city_name)).map((x:any)=>({...x,status:(statuses||[]).find((z:any)=>z.place_id===x.id)?.status||"pending"}))});
 }
 if(body.action==="manager_update_place_status"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const journeyId=bounded(body.journey_id,60),placeId=bounded(body.place_id,60),status=bounded(body.status,20);
  if(!journeyId||!placeId||!["pending","completed"].includes(status))return json({error:"Journey, place aur valid status required"},400);
  const {data:journey}=await db.from("tour_journeys").select("id").eq("id",journeyId).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
  const {data:place}=await db.from("teerth_city_places").select("id").eq("id",placeId).eq("active",true).maybeSingle();if(!place)return json({error:"Place not found"},404);
  const {data,error}=await db.from("tour_journey_place_status").upsert({journey_id:journeyId,place_id:placeId,status,updated_by:user.id,updated_at:new Date().toISOString()},{onConflict:"journey_id,place_id"}).select("*").single();
  if(error)return json({error:"Darshan status update nahi ho paya"},500);
  await db.from("tour_journey_updates").insert({journey_id:journeyId,update_type:"darshan",message:place.place_name+" · "+status,created_by:user.id});
  return json({status:data.status});
 }
 if(body.action==="admin_update_place_status"){
  const {error:authError,user}=await authorizedUser(req,"admin");if(authError||!user)return json({error:authError||"Admin permission required"},403);
  const journeyId=bounded(body.journey_id,60),placeId=bounded(body.place_id,60),status=bounded(body.status,20);
  if(!journeyId||!placeId||!["pending","completed"].includes(status))return json({error:"Journey, place aur valid status required"},400);
  const {data:place}=await db.from("teerth_city_places").select("id,place_name").eq("id",placeId).eq("active",true).maybeSingle();if(!place)return json({error:"Place not found"},404);
  const {data,error}=await db.from("tour_journey_place_status").upsert({journey_id:journeyId,place_id:placeId,status,updated_by:user.id,updated_at:new Date().toISOString()},{onConflict:"journey_id,place_id"}).select("*").single();
  if(error)return json({error:"Darshan status update nahi ho paya"},500);return json({status:data.status});
 }
 if(body.action==="manager_stop_status"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const stopId=bounded(body.stop_id,60),status=bounded(body.status,30);if(!["upcoming","in_progress","reached","completed","skipped"].includes(status))return json({error:"Invalid stop status"},400);
  const {data:stop}=await db.from("tour_journey_stops").select("id,journey_id,stop_name").eq("id",stopId).maybeSingle();if(!stop)return json({error:"Stop not found"},404);
  const {data:journey}=await db.from("tour_journeys").select("id").eq("id",stop.journey_id).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
  const now=new Date().toISOString(),patch:any={status};if(status==="reached")patch.reached_at=now;if(status==="completed")patch.departed_at=now;
  const {data,error}=await db.from("tour_journey_stops").update(patch).eq("id",stopId).select("*").single();if(error)return json({error:"Could not update stop"},500);
  await db.from("tour_journey_updates").insert({journey_id:stop.journey_id,update_type:"stop_status",message:stop.stop_name+" — "+status,created_by:user.id});return json({stop:data});
 }
 if(body.action==="manager_update_journey"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const id=bounded(body.journey_id,60),status=bounded(body.status,30),message=bounded(body.message,1000);if(!["scheduled","in_progress","completed","cancelled"].includes(status))return json({error:"Invalid journey status"},400);
  const {data,error}=await db.from("tour_journeys").update({status,updated_at:new Date().toISOString()}).eq("id",id).eq("manager_user_id",user.id).select("id").maybeSingle();if(error||!data)return json({error:"Could not update assigned tour"},403);
  if(message)await db.from("tour_journey_updates").insert({journey_id:id,update_type:"journey",message,created_by:user.id});return json({ok:true});
 }
 if(body.action==="manager_update_location"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const id=bounded(body.journey_id,60),latitude=Number(body.latitude),longitude=Number(body.longitude);if(!Number.isFinite(latitude)||!Number.isFinite(longitude)||Math.abs(latitude)>90||Math.abs(longitude)>180)return json({error:"Invalid GPS coordinates"},400);
  const {data:journey}=await db.from("tour_journeys").select("id").eq("id",id).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
  const {error}=await db.from("tour_live_locations").upsert({journey_id:id,manager_user_id:user.id,latitude,longitude,accuracy_m:Number.isFinite(Number(body.accuracy_m))?Number(body.accuracy_m):null,updated_at:new Date().toISOString()},{onConflict:"journey_id"});if(error)return json({error:"Could not update GPS location"},500);return json({ok:true});
 }
 if(body.action==="manager_ticket_lookup"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const journeyId=bounded(body.journey_id,60),ticket=bounded(body.ticket_number,80);const {data:journey}=await db.from("tour_journeys").select("id,package_slug,travel_date").eq("id",journeyId).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
  const {data:b,error}=await db.from("bookings").select("id,ticket_number,booking_code,customer_name,customer_mobile,passenger_details,pickup_point,ticket_status,package_slug,package_name,travel_date,selected_seats,fare_total,amount_received,status").eq("ticket_number",ticket).eq("ticket_status","issued").maybeSingle();if(error||!b)return json({error:"Issued ticket not found"},404);if((journey.package_slug&&b.package_slug!==journey.package_slug)||(journey.travel_date&&b.travel_date!==journey.travel_date))return json({error:"Yeh ticket is tour/date se sambandhit nahi hai."},403);
  const list=Array.isArray(b.passenger_details)&&b.passenger_details.length?b.passenger_details:[{name:b.customer_name}];const passengers=list.map((p:any,i:number)=>({name:bounded(p.name||p.full_name||p.passenger_name||(i===0?b.customer_name:"Yatri "+(i+1)),120),index:i+1}));
  const {data:attendance}=await db.from("tour_passenger_attendance").select("passenger_name,attendance_status").eq("journey_id",journeyId).eq("ticket_number",ticket);const statuses=new Map((attendance||[]).map((a:any)=>[a.passenger_name,a.attendance_status]));
  const {data:paidOrders}=await db.from("jktour24_payment_orders").select("amount_paise").eq("booking_id",b.id).eq("status","paid");const onlinePaid=Math.round((paidOrders||[]).reduce((sum:any,p:any)=>sum+(Number(p.amount_paise)||0),0)/100);
  const {data:collections}=await db.from("tour_payment_collections").select("id,passenger_name,amount,payment_method,reference_note,collected_at").eq("booking_id",b.id).order("collected_at",{ascending:false});const managerOnlinePaid=(collections||[]).filter((p:any)=>p.payment_method==="online").reduce((sum:number,p:any)=>sum+(Number(p.amount)||0),0);return json({ticket:{id:b.id,ticket_number:b.ticket_number,booking_code:b.booking_code,lead_passenger:b.customer_name,customer_mobile:b.customer_mobile,package_name:b.package_name,travel_date:b.travel_date,selected_seats:b.selected_seats,pickup_point:b.pickup_point,fare_total:Number(b.fare_total)||0,amount_received:Number(b.amount_received)||0,online_paid_amount:onlinePaid+managerOnlinePaid,balance_due:Math.max(0,Number(b.fare_total||0)-Number(b.amount_received||0)),collections:collections||[],passengers:passengers.map((p:any)=>({...p,seat:p.seat||p.seat_number||null,attendance_status:statuses.get(p.name)||"not_present"}))}});
 }
 if(body.action==="manager_collect_payment"){
   const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
   const journeyId=bounded(body.journey_id,60),ticket=bounded(body.ticket_number,80),method=bounded(body.payment_method,20),passenger=bounded(body.passenger_name,120),reference=bounded(body.reference_note,180),amount=Number(body.amount);
   if(!ticket||!["cash","online"].includes(method)||!Number.isFinite(amount)||amount<=0)return json({error:"Ticket, payment method aur sahi amount required hain."},400);
   const {data:journey}=await db.from("tour_journeys").select("id").eq("id",journeyId).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
   const {data:booking,error}=await db.from("bookings").select("id,ticket_number").eq("ticket_number",ticket).eq("ticket_status","issued").maybeSingle();if(error||!booking)return json({error:"Issued ticket not found"},404);
   const {data:result,error:payError}=await db.rpc("manager_record_tour_payment",{p_booking_id:booking.id,p_journey_id:journeyId,p_manager_id:user.id,p_amount:Math.round(amount*100)/100,p_method:method,p_passenger_name:passenger||null,p_reference_note:reference||null});
   if(payError)return json({error:payError.message||"Payment could not be saved"},400);
   return json({ok:true,payment:result});
  }
 if(body.action==="manager_mark_attendance"){
  const {error:authError,user}=await authorizedUser(req,"tour_manager");if(authError||!user)return json({error:authError||"Tour Manager permission required"},403);
  const journeyId=bounded(body.journey_id,60),ticket=bounded(body.ticket_number,80),passenger=bounded(body.passenger_name,120),status=body.present===true?"present":"not_present",pickup=bounded(body.pickup_point,180);
  const {data:journey}=await db.from("tour_journeys").select("id,package_slug,travel_date").eq("id",journeyId).eq("manager_user_id",user.id).maybeSingle();if(!journey)return json({error:"This tour is not assigned to your account"},403);
  const {data:booking}=await db.from("bookings").select("id,ticket_number,passenger_details,customer_name,package_slug,travel_date").eq("ticket_number",ticket).eq("ticket_status","issued").maybeSingle();if(!booking)return json({error:"Issued ticket not found"},404);if((journey.package_slug&&booking.package_slug!==journey.package_slug)||(journey.travel_date&&booking.travel_date!==journey.travel_date))return json({error:"Yeh ticket is tour/date se sambandhit nahi hai."},403);
  const valid=Array.isArray(booking.passenger_details)&&booking.passenger_details.length?booking.passenger_details.some((p:any,i:number)=>bounded(p.name||p.full_name||p.passenger_name||(i===0?booking.customer_name:"Yatri "+(i+1)),120)===passenger):bounded(booking.customer_name,120)===passenger;if(!valid)return json({error:"Passenger does not belong to this ticket"},400);
  const {error}=await db.from("tour_passenger_attendance").upsert({journey_id:journeyId,booking_id:booking.id,ticket_number:ticket,passenger_name:passenger,pickup_point:pickup||null,attendance_status:status,marked_by:user.id,marked_at:new Date().toISOString()},{onConflict:"journey_id,ticket_number,passenger_name"});if(error)return json({error:"Could not save attendance"},500);return json({ok:true,attendance_status:status});
 }
 if(body.action==="yatra_saathi_verify"){
  const ticket=bounded(body.ticket_number,80),mobile=String(body.mobile||"").replace(/[^0-9]/g,"");if(!ticket||mobile.length<10)return json({error:"Ticket number aur registered mobile number required hain"},400);
  const {data:b,error}=await db.from("bookings").select("id,ticket_number,booking_code,package_slug,package_name,customer_name,customer_mobile,travel_date,pickup_point,pickup_time,fare_total,ticket_status,passenger_details").eq("ticket_number",ticket).eq("ticket_status","issued").maybeSingle();
  if(error||!b||String(b.customer_mobile||"").replace(/\D/g,"").slice(-10)!==mobile.slice(-10))return json({error:"Ticket number aur registered mobile match nahi hue. Dono details check karein."},403);
  const {data:publishedJourney}=await db.from("tour_journeys").select("id,title,travel_date,bus_label,pickup_points,welcome_message,packing_list,status,manager_user_id,tour_managers(full_name,mobile,email,active),tour_journey_stops(*),tour_live_locations(*),tour_journey_updates(*)").eq("package_slug",b.package_slug).eq("travel_date",b.travel_date).maybeSingle();
  const journey=publishedJourney||{id:null,title:b.package_name||"Yatra details pending",travel_date:b.travel_date,bus_label:null,pickup_points:[],welcome_message:"Aapki ticket verify ho gayi hai. Route, bus location aur pickup ke live updates tour admin/manager ke publish karte hi yahan dikh jayenge.",packing_list:[],status:"pending_publish",manager_user_id:null,tour_managers:null,tour_journey_stops:[],tour_live_locations:[],tour_journey_updates:[]};
  const {data:attendance}=journey.id?await db.from("tour_passenger_attendance").select("passenger_name,attendance_status").eq("journey_id",journey.id).eq("ticket_number",ticket):{data:[]};
  const {data:roomAssignments}=await db.from("tour_room_assignments").select("ticket_number,passenger_index,passenger_name,room_id,hotel_id,tour_room_rooms(room_number,capacity),tour_room_hotels(hotel_name,address)").eq("booking_id",b.id);
  const roomIds=[...new Set((roomAssignments||[]).map((x:any)=>x.room_id))];
  const {data:roomMembers}=roomIds.length?await db.from("tour_room_assignments").select("ticket_number,passenger_index,passenger_name,passenger_age,passenger_type,room_id").in("room_id",roomIds):{data:[]};
  const roomData=(roomAssignments||[]).map((x:any)=>({...x,room_members:(roomMembers||[]).filter((m:any)=>m.room_id===x.room_id)}));
  const {data:experienceEvents}=journey.id?await db.from("tour_experience_events").select("id,day_number,event_type,event_title,hotel_id,event_status,event_time,created_at,tour_room_hotels(hotel_name)").eq("journey_id",journey.id).order("day_number",{ascending:true}).order("created_at",{ascending:true}):{data:[]};
  const {data:reviewHotels}=journey.id?await db.from("tour_room_hotels").select("id,hotel_name,address").eq("journey_id",journey.id).order("created_at",{ascending:true}):{data:[]};
  const {data:myReviews}=await db.from("jktour24_tour_reviews").select("id,category,hotel_id,experience_event_id,rating,status").eq("booking_id",b.id);
  const {data:myMedia}=await db.from("jktour24_tour_review_media").select("id,media_type,caption,status,created_at").eq("booking_id",b.id).order("created_at",{ascending:false});
  let teerthPlaces:any[]=[];let teerthCities:any[]=[];
  if(journey.id){
   const {data:places}=await db.from("teerth_city_places").select("id,city_name,place_name,place_type,image_url,description,display_order").eq("active",true).order("display_order",{ascending:true});
   const {data:placeStatuses}=await db.from("tour_journey_place_status").select("place_id,status").eq("journey_id",journey.id);
   const stopText=(journey.tour_journey_stops||[]).map((x:any)=>[x.stop_name,x.address,x.public_message].join(" ")).join(" ").toLowerCase();
   const citySet=new Set((places||[]).map((x:any)=>x.city_name).filter((city:string)=>{const name=city.toLowerCase();const aliases=name==="kashi"?["kashi","banaras","varanasi"]:[name];return aliases.some(alias=>stopText.includes(alias));}));
   teerthCities=[...citySet].map(city=>({city_name:city,places:(places||[]).filter((x:any)=>x.city_name===city).map((x:any)=>({...x,status:(placeStatuses||[]).find((z:any)=>z.place_id===x.id)?.status||"pending"}))}));
  }
  return json({teerth_cities:teerthCities,passenger:{name:b.customer_name,ticket_number:b.ticket_number,travel_date:b.travel_date,package_name:b.package_name,pickup_point:b.pickup_point,pickup_time:b.pickup_time},journey,attendance:attendance||[],room_assignments:roomData,review_hotels:reviewHotels||[],experience_events:experienceEvents||[],my_reviews:myReviews||[],my_review_media:myMedia||[]});
 }

 // Teerth Passport customer authentication. Legacy hashes are PBKDF2-SHA256, 150000 iterations.
 const adminContext=async()=>{
  const authHeader=req.headers.get("Authorization")||"";
  if(!authHeader.startsWith("Bearer "))return {error:json({error:"Admin login required"},401)};
  const auth=createClient(url,anonKey,{global:{headers:{Authorization:authHeader}}});
  const {data,error}=await auth.auth.getUser();
  if(error||!data.user||data.user.app_metadata?.role!=="admin")return {error:json({error:"Admin permission required"},403)};
  return {user:data.user};
 };
 const isAdminAction=String(body.action||"").startsWith("admin_passport_")||String(body.action||"").startsWith("admin_teerth_")||String(body.action||"").startsWith("admin_tour_");
 if(isAdminAction){
  const ctx=await adminContext();if(ctx.error)return ctx.error;
  if(body.action==="admin_passport_dashboard"){
   const [{data:users,error:ue},{data:visits,error:ve},{data:missions,error:me},{data:mandirs,error:te},{data:tourVisits,error:tve}]=await Promise.all([
    db.from("jktour24_teerth_passport_users").select("id,yatra_id,full_name,mobile,created_at").order("created_at",{ascending:false}).limit(5000),
    db.from("jktour24_teerth_passport_visits").select("id,user_id,temple_key,temple_name,mission_key,visited_on,verified,created_at").limit(20000),
    db.from("jktour24_teerth_missions").select("id,mission_key,mission_title,description,icon,active,padav_order").order("padav_order",{ascending:true}),
    db.from("jktour24_teerth_mandirs").select("id,mission_key,mission_title,temple_name,location,sort_order,active").order("sort_order",{ascending:true}),
    db.from("jktour24_tourism_passport_visits").select("id,user_id,tour_place_id,shared_place_id,visited_on,verified,created_at").limit(30000)
   ]);
   if(ue||ve||me||te||tve)return json({error:"तीर्थ और भारत दर्शन पासपोर्ट डेटा लोड नहीं हो पाया।"},500);
   return json({users:users||[],visits:visits||[],missions:missions||[],mandirs:mandirs||[],tour_visits:tourVisits||[]});
  }
  if(body.action==="admin_passport_create"){
   const u=body.user||{},fullName=bounded(u.full_name,120),mobile=String(u.mobile||"").replace(/\\D/g,""),age=Number(u.age),address=bounded(u.address,500),keys=Array.isArray(body.mission_keys)?[...new Set(body.mission_keys.map((x:any)=>bounded(x,100)).filter(Boolean))]:[];
   if(fullName.length<2||!/^[0-9]{10}$/.test(mobile)||!Number.isInteger(age)||age<1||age>120||address.length<4||!keys.length)return json({error:"नाम, सही मोबाइल, उम्र, पता और कम-से-कम एक मिशन चुनें।"},400);
   const {data:existing,error:lookupError}=await db.from("jktour24_teerth_passport_users").select("id").eq("mobile",mobile).maybeSingle();
   if(lookupError)return json({error:"मोबाइल जाँच नहीं हो पाई।"},500);
   if(existing)return json({error:"इस मोबाइल नंबर से पासपोर्ट पहले से बना है।"},409);
   const {data:missions,error:missionError}=await db.from("jktour24_teerth_missions").select("mission_key,mission_title").in("mission_key",keys).eq("active",true);
   if(missionError||!missions||missions.length!==keys.length)return json({error:"चुने गए मिशनों में कोई निष्क्रिय या उपलब्ध नहीं है।"},400);
   const {data:temples,error:templeError}=await db.from("jktour24_teerth_mandirs").select("id,mission_key,temple_name").in("mission_key",keys).eq("active",true);
   if(templeError)return json({error:"मिशन के मंदिर लोड नहीं हो पाए।"},500);
   const salt=crypto.randomUUID()+crypto.randomUUID(),passwordHash=await adminPassportHash(mobile,salt),yatraId="JKT-YT-"+crypto.randomUUID().replace(/-/g,"").slice(0,8).toUpperCase();
   const {data:user,error:userError}=await db.from("jktour24_teerth_passport_users").insert({yatra_id:yatraId,full_name:fullName,age,mobile,address,password_salt:salt,password_hash:passwordHash}).select("id,yatra_id,full_name,age,mobile,address,created_at").single();
   if(userError)return json({error:"पासपोर्ट नहीं बन पाया। मोबाइल पहले से उपयोग में हो सकता है।"},409);
   if((temples||[]).length){
    const rows=temples.map((t:any)=>({user_id:user.id,temple_key:t.id,temple_name:t.temple_name,mission_key:t.mission_key,verified:false,notes:"Admin द्वारा पासपोर्ट बनाते समय मिशन में जोड़ा गया"}));
    const {error:visitError}=await db.from("jktour24_teerth_passport_visits").insert(rows);
    if(visitError){await db.from("jktour24_teerth_passport_users").delete().eq("id",user.id);return json({error:"मिशन के मंदिर पासपोर्ट में जोड़ नहीं पाए। पासपोर्ट सेव नहीं किया गया।"},500);}
   }
   return json({ok:true,user,initial_password:mobile,mission_count:missions.length,temple_count:(temples||[]).length},201);
  }
  if(body.action==="admin_passport_verify_visit"){
   const v=body.visit||{},userId=bounded(v.user_id,64),templeId=bounded(v.temple_id,64),missionKey=bounded(v.mission_key,120),visitedOn=bounded(v.visited_on,10);
   if(!userId||!templeId||!missionKey||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(visitedOn))return json({error:"यात्री, मंदिर और दर्शन की तारीख सही भरें।"},400);
   const [{data:user},{data:temple}]=await Promise.all([
    db.from("jktour24_teerth_passport_users").select("id").eq("id",userId).maybeSingle(),
    db.from("jktour24_teerth_mandirs").select("id,mission_key,temple_name").eq("id",templeId).eq("active",true).maybeSingle()
   ]);
   if(!user||!temple||temple.mission_key!==missionKey)return json({error:"यात्री या सक्रिय मंदिर नहीं मिला।"},404);
   const {data:existing,error:lookupError}=await db.from("jktour24_teerth_passport_visits").select("id").eq("user_id",userId).eq("temple_key",templeId).maybeSingle();
   if(lookupError)return json({error:"पुराना दर्शन रिकॉर्ड जाँच नहीं हो पाया।"},500);
   const values={temple_key:templeId,temple_name:temple.temple_name,mission_key:missionKey,visited_on:visitedOn,verified:true,verified_by:ctx.user.email||ctx.user.id,verified_at:new Date().toISOString(),notes:bounded(v.notes,500)};
   const result=existing?await db.from("jktour24_teerth_passport_visits").update(values).eq("id",existing.id).select("id").single():await db.from("jktour24_teerth_passport_visits").insert({user_id:userId,...values}).select("id").single();
   if(result.error)return json({error:"दर्शन सत्यापित नहीं हो पाया।"},500);
   return json({ok:true,id:result.data.id});
  }
  if(body.action==="admin_passport_unverify_visit"){
   const id=bounded(body.id,64);if(!id)return json({error:"दर्शन रिकॉर्ड नहीं मिला।"},400);
   const {data,error}=await db.from("jktour24_teerth_passport_visits").update({verified:false,verified_by:ctx.user.email||ctx.user.id,verified_at:new Date().toISOString()}).eq("id",id).select("id").maybeSingle();
   if(error||!data)return json({error:"दर्शन सत्यापन हटाया नहीं जा सका।"},500);
   return json({ok:true});
  }
  if(body.action==="admin_passport_verify_tour_visit"){
   const v=body.visit||{},userId=bounded(v.user_id,64),placeId=bounded(v.tour_place_id,64),visitedOn=bounded(v.visited_on,10);
   if(!userId||!placeId||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(visitedOn))return json({error:"यात्री, पर्यटन स्थल और तारीख सही भरें।"},400);
   const [{data:user},{data:place}]=await Promise.all([
    db.from("jktour24_teerth_passport_users").select("id").eq("id",userId).maybeSingle(),
    db.from("jktour24_tour_places").select("id,shared_place_id").eq("id",placeId).eq("active",true).maybeSingle()
   ]);
   if(!user||!place)return json({error:"यात्री या सक्रिय पर्यटन स्थल नहीं मिला।"},404);
   const {data:existing,error:lookupError}=await db.from("jktour24_tourism_passport_visits").select("id").eq("user_id",userId).eq("tour_place_id",placeId).eq("visited_on",visitedOn).maybeSingle();
   if(lookupError)return json({error:"इस तारीख का रिकॉर्ड जाँच नहीं हो पाया।"},500);
   if(existing){
    const {data:record,error}=await db.from("jktour24_tourism_passport_visits").update({verified:true,verified_at:new Date().toISOString(),verified_by:ctx.user.email||ctx.user.id,notes:"Admin द्वारा सत्यापित"}).eq("id",existing.id).select("id").single();
    if(error||!record)return json({error:"पुराना भारत दर्शन दोबारा सत्यापित नहीं हो पाया।"},500);
    return json({ok:true,id:record.id});
   }
   const {data:record,error}=await db.from("jktour24_tourism_passport_visits").insert({user_id:userId,tour_place_id:placeId,shared_place_id:place.shared_place_id,visited_on:visitedOn,verified:true,verified_at:new Date().toISOString(),verified_by:ctx.user.email||ctx.user.id,notes:"Admin द्वारा सत्यापित"}).select("id").single();
   if(error||!record)return json({error:"भारत दर्शन सत्यापित नहीं हो पाया।"},500);
   return json({ok:true,id:record.id});
  }
  if(body.action==="admin_passport_unverify_tour_visit"){
   const id=bounded(body.id,64);if(!id)return json({error:"भारत दर्शन रिकॉर्ड नहीं मिला।"},400);
   const {data,error}=await db.from("jktour24_tourism_passport_visits").update({verified:false,verified_at:new Date().toISOString(),verified_by:ctx.user.email||ctx.user.id}).eq("id",id).select("id").maybeSingle();
   if(error||!data)return json({error:"भारत दर्शन का सत्यापन हटाया नहीं जा सका।"},500);
   return json({ok:true});
  }
  if(body.action==="admin_tour_catalog"){
   const [{data:states,error:se},{data:cities,error:ce},{data:places,error:pe},{data:missions,error:me},{data:mandirs,error:te}]=await Promise.all([
    db.from("jktour24_tour_states").select("*").order("sort_order"),
    db.from("jktour24_tour_cities").select("*").order("sort_order"),
    db.from("jktour24_tour_places").select("*,jktour24_shared_places(id,display_name,normalized_name)").order("sort_order"),
    db.from("jktour24_teerth_missions").select("*").order("padav_order"),
    db.from("jktour24_teerth_mandirs").select("id,mission_key,mission_title,temple_name,location,sort_order,active,shared_place_id").order("sort_order")
   ]);
   if(se||ce||pe||me||te)return json({error:"बुक मैनेजमेंट डेटा लोड नहीं हो पाया।"},500);
   return json({states:states||[],cities:cities||[],places:places||[],missions:missions||[],mandirs:mandirs||[]});
  }
  if(body.action==="admin_tour_save_state"){
   const s=body.state||{},id=bounded(s.id,64),name=bounded(s.state_name,100);
   if(name.length<2)return json({error:"राज्य का नाम लिखें।"},400);
   const values={state_name:name,sort_order:Math.max(1,Math.floor(Number(s.sort_order)||1)),active:s.active!==false,updated_at:new Date().toISOString()};
   const result=id?await db.from("jktour24_tour_states").update(values).eq("id",id).select("*").single():await db.from("jktour24_tour_states").insert(values).select("*").single();
   if(result.error)return json({error:result.error.code==="23505"?"यह राज्य पहले से मौजूद है।":"राज्य सेव नहीं हुआ।"},409);
   return json({state:result.data});
  }
  if(body.action==="admin_tour_save_city"){
   const c=body.city||{},id=bounded(c.id,64),stateId=bounded(c.state_id,64),name=bounded(c.city_name,120);
   if(!stateId||name.length<2)return json({error:"राज्य चुनें और शहर का नाम लिखें।"},400);
   const {data:state}=await db.from("jktour24_tour_states").select("id").eq("id",stateId).maybeSingle();if(!state)return json({error:"राज्य नहीं मिला।"},404);
   const values={state_id:stateId,city_name:name,sort_order:Math.max(1,Math.floor(Number(c.sort_order)||1)),active:c.active!==false,updated_at:new Date().toISOString()};
   const result=id?await db.from("jktour24_tour_cities").update(values).eq("id",id).select("*").single():await db.from("jktour24_tour_cities").insert(values).select("*").single();
   if(result.error)return json({error:result.error.code==="23505"?"यह शहर इस राज्य में पहले से मौजूद है।":"शहर सेव नहीं हुआ।"},409);
   return json({city:result.data});
  }
  if(body.action==="admin_tour_save_place"){
   const p=body.place||{},id=bounded(p.id,64),cityId=bounded(p.city_id,64),name=bounded(p.place_name,180),type=bounded(p.place_type,20)||"tourist";
   if(!cityId||name.length<2||!["tourist","temple","fort","nature","museum","other"].includes(type))return json({error:"शहर, जगह का नाम और सही प्रकार चुनें।"},400);
   const {data:city}=await db.from("jktour24_tour_cities").select("id").eq("id",cityId).maybeSingle();if(!city)return json({error:"शहर नहीं मिला।"},404);
   const normalized=name.normalize("NFKC").toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu," ").trim().replace(/\\s+/g," ");
   const {data:shared,error:sharedError}=await db.from("jktour24_shared_places").upsert({normalized_name:normalized,display_name:name,updated_at:new Date().toISOString()},{onConflict:"normalized_name"}).select("id").single();
   if(sharedError||!shared)return json({error:"साझा जगह की पहचान सेव नहीं हुई।"},500);
   const values={city_id:cityId,shared_place_id:shared.id,place_type:type,description:bounded(p.description,1000),sort_order:Math.max(1,Math.floor(Number(p.sort_order)||1)),active:p.active!==false,updated_at:new Date().toISOString()};
   const result=id?await db.from("jktour24_tour_places").update(values).eq("id",id).select("*,jktour24_shared_places(id,display_name)").single():await db.from("jktour24_tour_places").insert(values).select("*,jktour24_shared_places(id,display_name)").single();
   if(result.error)return json({error:result.error.code==="23505"?"यह जगह इस शहर में पहले से मौजूद है।":"पर्यटन स्थल सेव नहीं हुआ।"},409);
   return json({place:result.data});
  }
  if(body.action==="admin_tour_archive"){
   const kind=bounded(body.kind,12),id=bounded(body.id,64);if(!id||!["state","city","place"].includes(kind))return json({error:"सही रिकॉर्ड चुनें।"},400);
   const table=kind==="state"?"jktour24_tour_states":kind==="city"?"jktour24_tour_cities":"jktour24_tour_places";
   const {data,error}=await db.from(table).update({active:false,updated_at:new Date().toISOString()}).eq("id",id).select("id").maybeSingle();
   if(error||!data)return json({error:"रिकॉर्ड निष्क्रिय नहीं हुआ।"},500);
   return json({ok:true});
  }
  if(body.action==="admin_teerth_save_mission"){
   const m=body.mission||{},key=bounded(m.mission_key,100),title=bounded(m.mission_title,160);
   if(!/^[a-z0-9][a-z0-9_-]{1,99}$/i.test(key)||title.length<2)return json({error:"Mission key और नाम सही भरें।"},400);
   const padavOrder=Math.max(1,Math.floor(Number(m.padav_order)||0));
   const {data:old,error:oe}=await db.from("jktour24_teerth_missions").select("id").eq("mission_key",key).maybeSingle();
   if(oe)return json({error:"मिशन जाँच नहीं हो पाया।"},500);
   const {data:duplicate,error:de}=await db.from("jktour24_teerth_missions").select("mission_key,mission_title").eq("padav_order",padavOrder).neq("mission_key",key).maybeSingle();
   if(de)return json({error:"पड़ाव नंबर जाँच नहीं हो पाया।"},500);
   if(duplicate)return json({error:"पड़ाव नंबर "+padavOrder+" पहले से "+duplicate.mission_title+" को दिया गया है। दूसरा नंबर चुनें।"},409);
   const values={mission_key:key,mission_title:title,description:bounded(m.description,1000),icon:bounded(m.icon,12)||"🛕",active:m.active!==false,padav_order:padavOrder,updated_at:new Date().toISOString()};
   const result=old?await db.from("jktour24_teerth_missions").update(values).eq("mission_key",key).select("*").single():await db.from("jktour24_teerth_missions").insert(values).select("*").single();
   if(result.error)return json({error:"मिशन सेव नहीं हो पाया।"},500);
   return json({ok:true,mission:result.data});
  }
  if(body.action==="admin_teerth_save_mandir"){
   const t=body.temple||{},id=bounded(t.id,64),missionKey=bounded(t.mission_key,100),name=bounded(t.temple_name,180);
   if(!missionKey||name.length<2)return json({error:"मिशन और मंदिर का नाम सही भरें।"},400);
   const {data:mission,error:me}=await db.from("jktour24_teerth_missions").select("mission_key,mission_title").eq("mission_key",missionKey).maybeSingle();
   if(me||!mission)return json({error:"मिशन नहीं मिला।"},404);
   const normalized=name.normalize("NFKC").toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu," ").trim().replace(/\\s+/g," ");
   const {data:shared,error:sharedError}=await db.from("jktour24_shared_places").upsert({normalized_name:normalized,display_name:name,updated_at:new Date().toISOString()},{onConflict:"normalized_name"}).select("id").single();
   if(sharedError||!shared)return json({error:"मंदिर की साझा जगह पहचान सेव नहीं हुई।"},500);
   const values={mission_key:missionKey,mission_title:mission.mission_title,temple_name:name,location:bounded(t.location,240),shared_place_id:shared.id,sort_order:Math.max(1,Math.floor(Number(t.sort_order)||1)),active:t.active!==false,updated_at:new Date().toISOString()};
   const result=id?await db.from("jktour24_teerth_mandirs").update(values).eq("id",id).select("*").single():await db.from("jktour24_teerth_mandirs").insert(values).select("*").single();
   if(result.error)return json({error:"मंदिर सेव नहीं हो पाया।"},500);
   return json({ok:true,temple:result.data});
  }
  if(body.action==="admin_teerth_archive_mandir"){
   const id=bounded(body.id,64);if(!id)return json({error:"मंदिर ID नहीं मिला।"},400);
   const {data,error}=await db.from("jktour24_teerth_mandirs").update({active:false,updated_at:new Date().toISOString()}).eq("id",id).select("id").maybeSingle();
   if(error||!data)return json({error:"मंदिर निष्क्रिय नहीं हो पाया।"},500);
   return json({ok:true});
  }
  if(body.action==="admin_teerth_archive_mission"){
   const key=bounded(body.mission_key,100);if(!key)return json({error:"मिशन key नहीं मिली।"},400);
   const {data,error}=await db.from("jktour24_teerth_missions").update({active:false,updated_at:new Date().toISOString()}).eq("mission_key",key).select("mission_key").maybeSingle();
   if(error||!data)return json({error:"मिशन निष्क्रिय नहीं हो पाया।"},500);
   return json({ok:true});
  }
 }
 const passportHex=(bytes:Uint8Array)=>Array.from(bytes).map(x=>x.toString(16).padStart(2,"0")).join("");
 const passportHash=async(password:string,salt:string)=>{
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(password),"PBKDF2",false,["deriveBits"]);
  const bits=await crypto.subtle.deriveBits({name:"PBKDF2",salt:new TextEncoder().encode(salt),iterations:150000,hash:"SHA-256"},key,256);
  return passportHex(new Uint8Array(bits));
 };
 const passportTokenHash=async(token:string)=>{
  const bits=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token));
  return passportHex(new Uint8Array(bits));
 };
 const passportToken=()=>passportHex(crypto.getRandomValues(new Uint8Array(32)));
 const passportSession=async(userId:string)=>{
  const token=passportToken(),tokenHash=await passportTokenHash(token);
  const expiresAt=new Date(Date.now()+30*24*60*60*1000).toISOString();
  const {error}=await db.from("jktour24_teerth_passport_sessions").insert({user_id:userId,token_hash:tokenHash,expires_at:expiresAt});
  if(error)throw error;return token;
 };
 const passportUserShape=(u:any)=>({id:u.id,yatra_id:u.yatra_id,full_name:u.full_name,age:u.age,mobile:u.mobile,address:u.address,tour_book_title:u.tour_book_title||"भारत दर्शन",created_at:u.created_at});
 if(body.action==="teerth_list_missions"){
  const {data,error}=await db.from("jktour24_teerth_missions").select("mission_key,mission_title,description,icon,active,padav_order").eq("active",true).order("padav_order",{ascending:true});
  if(error)return json({error:"तीर्थ मिशन लोड नहीं हो पाए।"},500);
  return json({missions:data||[]});
 }
 if(body.action==="teerth_list_mandirs"){
  const {data,error}=await db.from("jktour24_teerth_mandirs").select("mission_key,mission_title,temple_name,location,sort_order,active").eq("active",true).order("sort_order",{ascending:true});
  if(error)return json({error:"मंदिरों की सूची लोड नहीं हो पाई।"},500);
  return json({mandirs:data||[]});
 }
 if(body.action==="teerth_list_package_links"){
  const {data,error}=await db.from("jktour24_teerth_package_links").select("mission_key,package_title,package_slug,mission_title").order("created_at",{ascending:false});
  if(error)return json({error:"यात्रा पैकेज लिंक लोड नहीं हो पाए।"},500);
  return json({links:data||[]});
 }
 if(body.action==="passport_register"){
  const u=body.user||{},fullName=bounded(u.full_name,120),mobile=String(u.mobile||"").replace(/\D/g,""),age=Number(u.age),address=bounded(u.address,500);
  if(fullName.length<2||!/^[0-9]{10}$/.test(mobile)||!Number.isInteger(age)||age<1||age>120||address.length<4)return json({error:"नाम, सही 10 अंकों का मोबाइल, उम्र और पूरा पता भरें।"},400);
  const {data:existing,error:lookupError}=await db.from("jktour24_teerth_passport_users").select("id").eq("mobile",mobile).maybeSingle();
  if(lookupError)return json({error:"अकाउंट जाँच नहीं हो पाया।"},500);
  if(existing)return json({error:"इस मोबाइल नंबर से पासपोर्ट पहले से बना है। Login करें।"},409);
  const salt=crypto.randomUUID()+crypto.randomUUID(),passwordHash=await passportHash(mobile,salt);
  const yatraId="JKT-YT-"+crypto.randomUUID().replace(/-/g,"").slice(0,8).toUpperCase();
  const {data:user,error}=await db.from("jktour24_teerth_passport_users").insert({yatra_id:yatraId,full_name:fullName,age,mobile,address,password_salt:salt,password_hash:passwordHash}).select("id,yatra_id,full_name,age,mobile,address,created_at").single();
  if(error)return json({error:"पासपोर्ट नहीं बन पाया। कृपया दोबारा कोशिश करें।"},500);
  try{const token=await passportSession(user.id);return json({ok:true,token,user:passportUserShape(user),verified_count:0,visits:[]},201);}
  catch(_){return json({error:"पासपोर्ट बन गया है, लेकिन Login session नहीं बन पाया। Login करें।"},500);}
 }
 if(body.action==="passport_login"){
  const fullName=bounded(body.full_name,120),mobile=String(body.mobile||"").replace(/\D/g,""),password=String(body.password||"");
  if(!fullName||!/^[0-9]{10}$/.test(mobile)||!password)return json({error:"नाम, मोबाइल और पासवर्ड भरें।"},400);
  const {data:user,error}=await db.from("jktour24_teerth_passport_users").select("id,yatra_id,full_name,age,mobile,address,password_salt,password_hash,created_at").eq("mobile",mobile).maybeSingle();
  if(error)return json({error:"अकाउंट जाँच नहीं हो पाया।"},500);
  if(!user||user.full_name.trim().toLowerCase()!==fullName.trim().toLowerCase())return json({error:"नाम या मोबाइल नंबर सही नहीं है।"},401);
  if(await passportHash(password,user.password_salt)!==user.password_hash)return json({error:"पासवर्ड गलत है। पहली बार Login कर रहे हैं तो रजिस्ट्रेशन के समय वाला मोबाइल नंबर पासवर्ड डालें।"},401);
  const token=await passportSession(user.id);
  const {count}=await db.from("jktour24_teerth_passport_visits").select("id",{count:"exact",head:true}).eq("user_id",user.id).eq("verified",true);
  return json({ok:true,token,user:passportUserShape(user),verified_count:count||0});
 }
 if(body.action==="passport_public_profile"){
  const yatraId=bounded(body.yatra_id,40).toUpperCase();
  if(!/^JKT-YT-[A-F0-9]{8}$/.test(yatraId))return json({error:"साझा पासपोर्ट ID सही नहीं है।"},400);
  const {data:user,error:userError}=await db.from("jktour24_teerth_passport_users").select("id,yatra_id,full_name,tour_book_title,created_at").eq("yatra_id",yatraId).maybeSingle();
  if(userError)return json({error:"यात्री का पासपोर्ट लोड नहीं हो पाया।"},500);
  if(!user)return json({error:"इस ID का पासपोर्ट नहीं मिला।"},404);
  const [{data:visits,error:visitError},{data:missions,error:missionError},{data:mandirs,error:mandirError},{data:states,error:stateError},{data:cities,error:cityError},{data:places,error:placeError},{data:tourVisits,error:tourVisitError}]=await Promise.all([
   db.from("jktour24_teerth_passport_visits").select("id,temple_key,temple_name,mission_key,visited_on,verified,created_at").eq("user_id",user.id).eq("verified",true).order("created_at",{ascending:true}),
   db.from("jktour24_teerth_missions").select("mission_key,mission_title,icon,padav_order").eq("active",true).order("padav_order",{ascending:true}),
   db.from("jktour24_teerth_mandirs").select("id,mission_key,mission_title,temple_name,location,sort_order,active").eq("active",true).order("sort_order",{ascending:true}),
   db.from("jktour24_tour_states").select("id,state_name,sort_order").eq("active",true).order("sort_order"),
   db.from("jktour24_tour_cities").select("id,state_id,city_name,sort_order").eq("active",true).order("sort_order"),
   db.from("jktour24_tour_places").select("id,city_id,shared_place_id,place_type,description,sort_order,jktour24_shared_places(id,display_name)").eq("active",true).order("sort_order"),
   db.from("jktour24_tourism_passport_visits").select("id,tour_place_id,shared_place_id,visited_on,verified,created_at").eq("user_id",user.id).eq("verified",true).order("created_at",{ascending:true})
  ]);
  if(visitError||missionError||mandirError||stateError||cityError||placeError||tourVisitError)return json({error:"पासपोर्ट और भारत दर्शन की जानकारी लोड नहीं हो पाई।"},500);
  return json({user:{yatra_id:user.yatra_id,full_name:user.full_name,tour_book_title:user.tour_book_title||"भारत दर्शन",created_at:user.created_at,rank:0,medal:"🏅"},visits:visits||[],missions:missions||[],mandirs:mandirs||[],tour_states:states||[],tour_cities:cities||[],tour_places:places||[],tour_visits:tourVisits||[]});
 }
 if(body.action==="passport_me"){
  const token=bounded(body.token,128);if(!token)return json({error:"Login session नहीं मिला।"},401);
  const tokenHash=await passportTokenHash(token);
  const {data:session,error:sessionError}=await db.from("jktour24_teerth_passport_sessions").select("id,user_id,expires_at").eq("token_hash",tokenHash).gt("expires_at",new Date().toISOString()).maybeSingle();
  if(sessionError||!session)return json({error:"Login की अवधि समाप्त हो गई है। दोबारा Login करें।"},401);
  const {data:user,error:userError}=await db.from("jktour24_teerth_passport_users").select("id,yatra_id,full_name,age,mobile,address,tour_book_title,created_at").eq("id",session.user_id).maybeSingle();
  if(userError||!user)return json({error:"पासपोर्ट अकाउंट नहीं मिला।"},404);
  const [{data:visits,error:visitError},{data:states,error:stateError},{data:cities,error:cityError},{data:places,error:placeError},{data:tourVisits,error:tourVisitError}]=await Promise.all([
   db.from("jktour24_teerth_passport_visits").select("id,temple_key,temple_name,mission_key,visited_on,verified,created_at").eq("user_id",user.id).order("created_at",{ascending:true}),
   db.from("jktour24_tour_states").select("id,state_name,sort_order").eq("active",true).order("sort_order"),
   db.from("jktour24_tour_cities").select("id,state_id,city_name,sort_order").eq("active",true).order("sort_order"),
   db.from("jktour24_tour_places").select("id,city_id,shared_place_id,place_type,description,sort_order,jktour24_shared_places(id,display_name)").eq("active",true).order("sort_order"),
   db.from("jktour24_tourism_passport_visits").select("id,tour_place_id,shared_place_id,visited_on,verified,created_at").eq("user_id",user.id).order("created_at",{ascending:true})
  ]);
  if(visitError||stateError||cityError||placeError||tourVisitError)return json({error:"पासपोर्ट और भारत दर्शन की जानकारी लोड नहीं हो पाई।"},500);
  return json({ok:true,token,user:passportUserShape(user),verified_count:(visits||[]).filter((v:any)=>v.verified).length,visits:visits||[],tour_states:states||[],tour_cities:cities||[],tour_places:places||[],tour_visits:tourVisits||[]});
 }
 if(body.action==="passport_update_tour_book_title"){
  const token=bounded(body.token,128),title=bounded(body.title,60);
  if(!token)return json({error:"Login session नहीं मिला।"},401);
  if(title.length<2)return json({error:"बुक का नाम कम-से-कम 2 अक्षर का होना चाहिए।"},400);
  const tokenHash=await passportTokenHash(token);
  const {data:session,error:sessionError}=await db.from("jktour24_teerth_passport_sessions").select("user_id").eq("token_hash",tokenHash).gt("expires_at",new Date().toISOString()).maybeSingle();
  if(sessionError||!session)return json({error:"Login की अवधि समाप्त हो गई है। दोबारा Login करें।"},401);
  const {data:user,error}=await db.from("jktour24_teerth_passport_users").update({tour_book_title:title,updated_at:new Date().toISOString()}).eq("id",session.user_id).select("id,tour_book_title").single();
  if(error||!user)return json({error:"आपकी बुक का नाम सेव नहीं हो पाया।"},500);
  return json({ok:true,tour_book_title:user.tour_book_title});
 }
 if(body.action==="passport_logout"){
  const token=bounded(body.token,128);if(token){const tokenHash=await passportTokenHash(token);await db.from("jktour24_teerth_passport_sessions").delete().eq("token_hash",tokenHash);}
  return json({ok:true});
 }

 return json({error:"Unknown action"},400);
});