(()=>{"use strict";
const BASE="https://intervals.icu/api/v1";
const APP_VERSION="3.0.0";
const APP_BUILD="2026-12-25";
const KEY_STORE="trailcoach_2026_27_intervals_api_key_v1";
const REMEMBER_STORE="trailcoach_2026_27_remember_key_v1";
const AUTO_REFRESH_STORE="trailcoach_auto_refresh_v1";
const LAST_REFRESH_STORE="trailcoach_last_refresh_v1";
const GOALS_STORE="trailcoach_goals_v1";
const CHECKIN_STORE="trailcoach_daily_checkins_v1";
const EXECUTION_SCORE_CACHE_STORE="trailcoach_execution_score_cache_v2";
const STRENGTH_FIT_CACHE_STORE="trailcoach_strength_fit_cache_v1";
const PLAN_PREFS_STORE="trailcoach_plan_preferences_v2";
const TEMP_CONSTRAINT_STORE="trailcoach_temp_constraint_v1";
const VO2_REF_STORE="trailcoach_external_vo2_ref_v1";
const AUTO_REFRESH_STALE_MS=5*60*1000;
const AUTO_REFRESH_INTERVAL_MS=15*60*1000;
let refreshInFlight=false,publishInFlight=false,lastRefreshAt=0,autoRefreshTimer=null;
let apiKey="",activities=[],wellness=[],calendarEvents=[],scheduleEvents=[],localPlan=[],importedCoachPlan=null,athleteProfile={},strengthFitCache={};
let raceGoals=[],dailyCheckins={},executionScoreCache={};
const $=id=>document.getElementById(id);
const fmt=new Intl.NumberFormat("sv-SE",{maximumFractionDigits:1});

function iso(d){
  const z=new Date(d),y=z.getFullYear(),m=String(z.getMonth()+1).padStart(2,"0"),day=String(z.getDate()).padStart(2,"0");
  return `${y}-${m}-${day}`;
}
function parseDate(s){const d=new Date((s||"").slice(0,10)+"T12:00:00");return isNaN(d)?null:d}
function addDays(date,n){const d=new Date(date);d.setDate(d.getDate()+n);return d}
function ago(n){const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()-n);return iso(d)}
function nextMonday(){
  const d=new Date();d.setHours(12,0,0,0);
  const dow=d.getDay(),add=(8-dow)%7 || 7;
  d.setDate(d.getDate()+add);return d;
}
function esc(s){return String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[c]))}
function authHeader(){return "Basic "+btoa("API_KEY:"+apiKey)}
function setStatus(ok,text){
  $("dot").classList.toggle("ok",!!ok);$("status").textContent=text;
  if($("settingsDot"))$("settingsDot").classList.toggle("ok",!!ok);
  if($("settingsStatus"))$("settingsStatus").textContent=text;
}

function activateTab(id,{scroll=true}={}){
  if(!$(id))return;
  document.querySelectorAll(".tabbtn").forEach(x=>{x.classList.toggle("active",x.dataset.tab===id);x.setAttribute("aria-current",x.dataset.tab===id?"page":"false");});
  document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x.id===id));
  try{localStorage.setItem("trailcoach_active_tab",id)}catch{}
  if(scroll)window.scrollTo({top:0,behavior:"auto"});
  // Canvas charts must be drawn after the tab is visible so Safari/iOS
  // reports the real canvas width.
  requestAnimationFrame(()=>{
    if(id==="trends"){renderTrends();tc3RenderHealth();}
    if(id==="dashboard"){renderTrailEngine();drawTodayTrailEngineChart();tc3Readings();}
  });
}

function msg(text,kind=""){$("msg").textContent=text;$("msg").className="notice"+(kind?" "+kind:"")}
function planMsg(text,kind=""){$("planMsg").textContent=text;$("planMsg").className="notice"+(kind?" "+kind:"")}
function diag(text,kind=""){$("diag").style.display="block";$("diag").textContent=text;$("diag").className="notice"+(kind?" "+kind:"")}
function hideDiag(){$("diag").style.display="none";$("diag").textContent=""}

async function icu(path,options={}){
  const method=options.method||"GET",url=BASE+path;
  const headers={"Authorization":authHeader(),"Accept":"application/json"};
  let body;
  if(options.body!==undefined){headers["Content-Type"]="application/json";body=JSON.stringify(options.body)}
  let res,raw="";const keyAtRequest=apiKey,controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),25000);
  try{
    res=await fetch(url,{method,headers,body,cache:"no-store",mode:"cors",signal:controller.signal});
    raw=await res.text();
    if(keyAtRequest!==apiKey)throw new Error("Anslutningen har ändrats under hämtningen.");
  }catch(err){throw{kind:"network",message:err?.name==="AbortError"?"Tidsgräns för Intervals (25 s).":err?.message||String(err),url}}
  finally{clearTimeout(timeout)}
  if(!res.ok)throw{kind:"http",status:res.status,statusText:res.statusText,body:raw.slice(0,900),url}
  if(!raw)return{data:null,status:res.status,url};
  try{return{data:JSON.parse(raw),status:res.status,url}}
  catch{return{data:raw,status:res.status,url}}
}

function n(o,keys){for(const k of keys){const v=TrailHealth.number(o?.[k]);if(v!=null)return v}return null}
function s(o,keys,f=""){for(const k of keys){const v=o?.[k];if(v!==null&&v!==undefined&&v!=="")return String(v)}return f}
function dateOf(a){return s(a,["start_date_local","start_date","date","id"],"").slice(0,10)}
function secs(a){return n(a,["moving_time","elapsed_time","duration","icu_duration"])||0}
function km(a){const d=n(a,["distance","icu_distance"]);return d==null?0:d/1000}
function elevation(a){return n(a,["total_elevation_gain","icu_elevation_gain","elevation_gain"])||0}
function load(a){return n(a,["icu_training_load","training_load","load"])||0}
function typeOf(a){return s(a,["type","activity_type","sport"],"")}
function isRun(a){const t=typeOf(a).toLowerCase();return t.includes("run")}
function isStrength(a){const t=(typeOf(a)+" "+s(a,["name"],"")).toLowerCase();return t.includes("weight")||t.includes("strength")}
function isSki(a){const t=typeOf(a).toLowerCase();return t.includes("ski")}
function isYoga(a){const t=(typeOf(a)+" "+s(a,["name"],"")).toLowerCase();return t.includes("yoga")}
function duration(sec){if(!sec)return"—";const h=Math.floor(sec/3600),m=Math.round((sec%3600)/60);return h?`${h}:${String(m).padStart(2,"0")}`:`${m} min`}

function pacePerKm(a){
  const d=km(a),t=secs(a);
  if(!d||!t||!isRun(a))return null;
  return t/d;
}
function paceText(secPerKm){
  if(secPerKm==null||!Number.isFinite(secPerKm))return"—";
  const m=Math.floor(secPerKm/60),s=Math.round(secPerKm%60);
  return `${m}:${String(s).padStart(2,"0")} /km`;
}
function speedKmh(a){
  const d=km(a),h=secs(a)/3600;
  return d&&h?d/h:null;
}
function activityTypeClass(a){
  if(isRun(a))return"run";
  if(isStrength(a))return"strength";
  if(isYoga(a))return"yoga";
  if(isSki(a))return"ski";
  const t=typeOf(a).toLowerCase();
  if(t.includes("hike")||t.includes("walk"))return"hike";
  return"";
}
function activityStatValue(a,keys,unit="",digits=0){
  const v=n(a,keys);
  if(v==null)return null;
  const nf=new Intl.NumberFormat("sv-SE",{maximumFractionDigits:digits});
  return nf.format(v)+(unit?` ${unit}`:"");
}

function latestWellness(){return [...wellness].sort((a,b)=>dateOf(a).localeCompare(dateOf(b))).at(-1)||null}

function latestWellnessValue(keys){
  const arr=[...wellness].sort((a,b)=>dateOf(b).localeCompare(dateOf(a)));
  for(const w of arr){
    const v=n(w,keys);
    if(v!=null)return{value:v,date:dateOf(w),row:w};
  }
  return null;
}
function datedWellnessValues(keys,days){
  const cutoff=ago(days-1);
  return [...wellness]
    .filter(w=>dateOf(w)>=cutoff)
    .map(w=>({date:dateOf(w),value:n(w,keys)}))
    .filter(x=>x.value!=null)
    .sort((a,b)=>a.date.localeCompare(b.date));
}
function trendDelta(keys,days){
  const vals=datedWellnessValues(keys,days);
  if(vals.length<2)return null;
  return vals.at(-1).value-vals[0].value;
}


const WELLNESS_METRICS={
  hrv:{label:"HRV",unit:"ms",aliases:["hrv","hrvRMSSD"],digits:1,higherBetter:true},
  hrvSDNN:{label:"HRV SDNN",unit:"ms",aliases:["hrvSDNN","hrv_sdnn","SDNN"],digits:1,higherBetter:null},
  restingHR:{label:"Vilopuls",unit:"bpm",aliases:["restingHR","resting_hr"],digits:0,higherBetter:false},
  systolic:{label:"Systoliskt blodtryck",unit:"mmHg",aliases:["systolic","bloodPressureSystolic","systolicBP"],digits:0,higherBetter:null},
  diastolic:{label:"Diastoliskt blodtryck",unit:"mmHg",aliases:["diastolic","bloodPressureDiastolic","diastolicBP"],digits:0,higherBetter:null},
  sleepSecs:{label:"Sömn",unit:"h",aliases:["sleepSecs","sleep_secs"],digits:1,higherBetter:true,transform:v=>v/3600},
  sleepScore:{label:"Sleep Score",unit:"",aliases:["sleepScore","sleep_score"],digits:0,higherBetter:true},
  sleepQuality:{label:"Sleep Quality",unit:"",aliases:["sleepQuality","sleep_quality"],digits:1,higherBetter:false,
    categoryMap:{1:"Excellent",2:"Good",3:"Average",4:"Poor"}},
  avgSleepingHR:{label:"Sömnpuls",unit:"bpm",aliases:["avgSleepingHR","averageSleepingHR","avg_sleep_hr","sleepingHR","sleep_hr"],digits:0,higherBetter:false},
  spO2:{label:"SpO₂",unit:"%",aliases:["spO2","spo2","SpO2"],digits:1,higherBetter:null},
  respiration:{label:"Respiration",unit:"/min",aliases:["RespRate","respRate","respiration","respirationRate","avgRespiration"],digits:1,higherBetter:null},
  steps:{label:"Steg",unit:"",aliases:["steps","Steps","stepCount","StepCount"],digits:0,higherBetter:true},
  readiness:{label:"Intervals readiness",unit:"",aliases:["readiness"],digits:0,higherBetter:true},
  stress:{label:"Stress",unit:"",aliases:["stress"],digits:1,higherBetter:false},
  weight:{label:"Vikt",unit:"kg",aliases:["weight"],digits:1,higherBetter:null},
  vo2max:{label:"VO₂max",unit:"",aliases:["vo2max"],digits:1,higherBetter:true},
  BodyBatteryMax:{label:"Body Battery max · valfritt",unit:"",aliases:["BodyBatteryMax","bodyBatteryMax","body_battery_max"],digits:0,higherBetter:true,optional:true},
  BodyBatteryMin:{label:"Body Battery min · valfritt",unit:"",aliases:["BodyBatteryMin","bodyBatteryMin","body_battery_min"],digits:0,higherBetter:null,optional:true}
};
function wellnessMetricRaw(row,key){
  const def=WELLNESS_METRICS[key];
  if(!row||!def)return null;
  const direct=n(row,def.aliases);
  if(direct!=null)return direct;
  const cf=row.customFields;
  if(cf&&typeof cf==="object"){
    for(const alias of def.aliases){
      const v=TrailHealth.number(cf[alias]);
      if(v!=null)return v;
    }
  }
  return null;
}
function wellnessMetricValue(row,key){
  const def=WELLNESS_METRICS[key],raw=wellnessMetricRaw(row,key);
  if(raw==null)return null;
  return def.transform?def.transform(raw):raw;
}
function latestMetric(key){
  const arr=[...wellness].sort((a,b)=>dateOf(b).localeCompare(dateOf(a)));
  for(const row of arr){
    const value=wellnessMetricValue(row,key);
    if(value!=null)return{value,date:dateOf(row),row};
  }
  return null;
}
function wellnessAnchorDate(){return iso(new Date())}
function metricAgeDays(metric){
  const date=TrailHealth.day(metric?.date);if(!date||date>wellnessAnchorDate())return null;
  return TrailHealth.dayDistance(wellnessAnchorDate(),date);
}
function metricFreshnessFactor(key,metric){
  const age=metricAgeDays(metric);
  if(age==null)return 0;
  // Recovery metrics are daily signals. Yesterday may still be useful, but must not
  // carry the same weight as a value from the latest wellness day.
  if(age===0)return 1;
  if(age===1)return 0.35;
  if(age===2)return 0.10;
  return 0;
}
function metricFreshnessLabel(metric){
  const age=metricAgeDays(metric);
  if(age==null)return"datum saknas";
  if(age===0)return"idag";
  if(age===1)return`senast ${metric.date} · 1 dag äldre`;
  return`senast ${metric.date} · ${age} dagar äldre`;
}

function metricValues(key,days){
  const cutoff=ago(days-1);
  return wellness
    .filter(w=>dateOf(w)>=cutoff&&dateOf(w)<=iso(new Date()))
    .map(w=>({date:dateOf(w),value:wellnessMetricValue(w,key)}))
    .filter(x=>x.value!=null)
    .sort((a,b)=>a.date.localeCompare(b.date));
}
function metricAverage(key,days){
  const vals=metricValues(key,days).map(x=>x.value);
  return vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:null;
}
function metricFormat(key,v){
  if(v==null||!Number.isFinite(Number(v)))return"—";
  const d=WELLNESS_METRICS[key]||{digits:1,unit:""};
  const x=Number(v);
  if(d.categoryMap && Number.isInteger(x) && d.categoryMap[x])return `${d.categoryMap[x]} (${x})`;
  const txt=new Intl.NumberFormat("sv-SE",{maximumFractionDigits:d.digits??1}).format(x);
  return d.unit?`${txt} ${d.unit}`:txt;
}
function metricCoverage(key,days=28){
  const vals=metricValues(key,days);
  return{count:vals.length,days,percent:days?100*vals.length/days:0,last:latestMetric(key)};
}
function wellnessInventory(days=28){
  return Object.entries(WELLNESS_METRICS).map(([key,def])=>{
    const cov=metricCoverage(key,days);
    let resolvedAlias=null;
    for(const row of wellness){
      for(const alias of def.aliases){
        if(row && row[alias]!=null){resolvedAlias=alias;break}
        if(row?.customFields && row.customFields[alias]!=null){resolvedAlias=`customFields.${alias}`;break}
      }
      if(resolvedAlias)break;
    }
    return{key,label:def.label,unit:def.unit,count:cov.count,percent:cov.percent,last:cov.last,resolvedAlias,available:cov.count>0};
  });
}



const INTERVALS_WELLNESS_STANDARD={
  weight:"Vikt",restingHR:"Vilopuls",hrv:"HRV rMSSD",hrvSDNN:"HRV SDNN",
  kcalConsumed:"Kalorier konsumerade",sleepSecs:"Sömntid",sleepScore:"Sleep Score",
  sleepQuality:"Sleep Quality",avgSleepingHR:"Sömnpuls",soreness:"Muskelömhet",
  fatigue:"Subjektiv fatigue",stress:"Subjektiv stress",mood:"Humör",
  motivation:"Motivation",injury:"Skada/niggle",spO2:"SpO₂",systolic:"Systoliskt BT",
  diastolic:"Diastoliskt BT",hydration:"Hydreringsstatus",hydrationVolume:"Vätskevolym",
  readiness:"Readiness",baevskySI:"Baevsky Stress Index",bloodGlucose:"Blodglukos",
  lactate:"Laktat",bodyFat:"Kroppsfett",abdomen:"Bukmått",vo2max:"VO₂max",
  comments:"Kommentar",steps:"Steg",respiration:"Respiration",locked:"Locked",
  tempWeight:"Temporär vikt",tempRestingHR:"Temporär vilopuls"
};
const WELLNESS_STRUCTURAL_KEYS=new Set([
  "id","ctl","atl","rampRate","ctlLoad","atlLoad","sportInfo","updated",
  "menstrualPhase","menstrualPhasePredicted","customFields"
]);
function isAuditScalar(v){
  return v!=null && ["string","number","boolean"].includes(typeof v);
}
function rawWellnessAudit(days=28){
  const cutoff=ago(days-1),rows=wellness.filter(w=>dateOf(w)>=cutoff);
  const map=new Map();
  const add=(key,value,date,kind="standard")=>{
    if(!isAuditScalar(value))return;
    const id=`${kind}:${key}`;
    if(!map.has(id))map.set(id,{key,kind,count:0,last_date:null,last_value:null});
    const x=map.get(id);x.count++;
    if(!x.last_date||date>=x.last_date){x.last_date=date;x.last_value=value}
  };
  for(const row of rows){
    const d=dateOf(row);
    for(const [k,v] of Object.entries(row||{})){
      if(WELLNESS_STRUCTURAL_KEYS.has(k))continue;
      add(k,v,d,INTERVALS_WELLNESS_STANDARD[k]?"standard":"unknown");
    }
    if(row?.customFields&&typeof row.customFields==="object"){
      for(const [k,v] of Object.entries(row.customFields))add(k,v,d,"custom");
    }
  }
  return [...map.values()].sort((a,b)=>{
    const rank={custom:0,unknown:1,standard:2};
    return (rank[a.kind]-rank[b.kind]) || a.key.localeCompare(b.key);
  });
}
function activityCustomFieldAudit(days=28){
  const cutoff=ago(days-1),rows=activities.filter(a=>dateOf(a)>=cutoff),map=new Map();
  for(const a of rows){
    const cf=a?.customFields;
    if(!cf||typeof cf!=="object")continue;
    for(const [k,v] of Object.entries(cf)){
      if(!isAuditScalar(v))continue;
      if(!map.has(k))map.set(k,{key:k,count:0,last_date:null,last_value:null});
      const x=map.get(k);x.count++;const d=dateOf(a);
      if(!x.last_date||d>=x.last_date){x.last_date=d;x.last_value=v}
    }
  }
  return [...map.values()].sort((a,b)=>a.key.localeCompare(b.key));
}
function wellnessHas(key){
  return metricCoverage(key,28).count>0;
}
function healthDataDiagnostics(){
  const raw=rawWellnessAudit(28);
  const rawKeys=new Set(raw.map(x=>x.key));
  const hasBB=wellnessHas("BodyBatteryMax")||wellnessHas("BodyBatteryMin");
  const selected=Array.isArray(athleteProfile?.icu_wellness_keys)?athleteProfile.icu_wellness_keys:[];
  return[
    {
      key:"sleepQuality",label:"Sleep Quality",
      status:wellnessHas("sleepQuality")?"available":"missing",
      detail:wellnessHas("sleepQuality")
        ?`Finns i Intervals (${metricCoverage("sleepQuality",28).count}/28 dagar). Visas nu separat men dubbelräknas inte med Sleep Score i Trail Recovery.`
        :"Stöds av Intervals men inga värden hittades."
    },
    {
      key:"avgSleepingHR",label:"Sömnpuls / Avg Sleeping HR",
      status:wellnessHas("avgSleepingHR")?"available":"upstream",
      detail:wellnessHas("avgSleepingHR")
        ?`Tillgänglig via ${wellnessInventory(28).find(x=>x.key==="avgSleepingHR")?.resolvedAlias||"Intervals"}.`
        :"Intervals datamodell har avgSleepingHR, men Garmin→Intervals levererar inget värde på ditt konto. Trail Coach kan därför inte läsa sömnpuls via nuvarande pipeline."
    },
    {
      key:"hrvSDNN",label:"HRV SDNN",
      status:wellnessHas("hrvSDNN")?"available":"optional",
      detail:wellnessHas("hrvSDNN")
        ?`${metricCoverage("hrvSDNN",28).count}/28 dagar tillgängliga.`
        :"Stöds av Intervals. Garmin natt-HRV som kommer in hos dig är primärt rMSSD; SDNN används automatiskt om fältet senare börjar fyllas."
    },
    {
      key:"bodyBattery",label:"Body Battery min/max",
      status:hasBB?"available":"setup",
      detail:hasBB
        ?"Body Battery hittades och kan följas som valfri signal."
        :"Inte levererat i din wellness-data. Intervals kan använda custom wellness-koderna BodyBatteryMin/BodyBatteryMax när de är konfigurerade och Garmin erbjuder datan."
    },
    {
      key:"readiness",label:"Garmin Training Readiness",
      status:"upstream",
      detail:wellnessHas("readiness")
        ?"Fältet readiness finns, men Trail Coach behandlar det som Intervals readiness och antar inte att det är Garmins Training Readiness."
        :"Garmin Training Readiness hittades inte via Intervals."
    },
    {
      key:"sleepStages",label:"REM / Deep / Light sleep",
      status:"upstream",
      detail:"Ingår inte nativt i den vanliga Garmin→Intervals wellness-syncen. Kan förekomma via tredjepart/custom fields, vilket råfältsauditen fångar om det dyker upp."
    },
    {
      key:"garminStress",label:"Garmin all-day Stress",
      status:"upstream",
      detail:"Intervals standardfält stress är en subjektiv skala. Trail Coach tolkar därför inte detta som Garmins all-day Stress utan explicit custom field."
    },
    {
      key:"rawCoverage",label:"Rå wellness-audit",
      status:"available",
      detail:`${raw.length} populära råfält/custom fields hittades senaste 28 dagarna. ${selected.length?`${selected.length} wellnessfält är valda i din Intervals-profil.`:"Athlete icu_wellness_keys saknas/är tomt."}`
    }
  ];
}
function auditStatusLabel(s){
  return({available:"Tillgänglig",missing:"Saknas",upstream:"Ej från Garmin",optional:"Valfri",setup:"Kräver setup"})[s]||s;
}

function safeLocalGet(key,fallback){
  try{const x=localStorage.getItem(key);return x?JSON.parse(x):fallback}catch{return fallback}
}
function safeLocalSet(key,val){
  try{localStorage.setItem(key,JSON.stringify(val));return true}catch{return false}
}
function defaultGoals(){
  return [
    {
      id:"idre-half-2027",name:"Idre Fjällmaraton · halv",date:"2027-08-28",priority:"A",
      distance_km:18,elevation_m:500,technical:"high",target_time:"3:00",
      note:"Preliminärt datum baserat på sista helgen i augusti 2027 – uppdatera när officiellt datum är bekräftat."
    },
    {
      id:"hamra-trail-2027",name:"Hamra trail",date:"2027-07-31",priority:"C",
      distance_km:12,elevation_m:300,technical:"high",target_time:"",note:""
    },
    {
      id:"vemdalen-winter-classics-2027",name:"Vemdalen winter classics",date:"2027-02-20",priority:"C",
      distance_km:11,elevation_m:null,technical:"medium",target_time:"",note:"Obs längdskidor"
    }
  ];
}
function goalKey(g){return `${String(g?.name||"").trim().toLowerCase()}|${g?.date||""}`}
function seedCoreGoalsOnce(stored){
  let out=Array.isArray(stored)?stored.map(g=>({...g})):[];
  const done=safeLocalGet("trailcoach_goals_seed_v163",false)===true;
  if(done && out.length)return out;
  for(const core of defaultGoals()){
    const ix=out.findIndex(g=>goalKey(g)===goalKey(core));
    if(ix<0)out.push({...core});
    else{
      // Fill only missing fields so real user edits win over app defaults.
      for(const [k,v] of Object.entries(core)){
        if(out[ix][k]==null || out[ix][k]==="")out[ix][k]=v;
      }
    }
  }
  safeLocalSet("trailcoach_goals_seed_v163",true);
  return out.length?out:defaultGoals();
}
function restoreCoachLocalState(){
  const storedGoals=safeLocalGet(GOALS_STORE,null);
  raceGoals=seedCoreGoalsOnce(storedGoals);
  saveGoals();
  dailyCheckins=safeLocalGet(CHECKIN_STORE,{})||{};
  executionScoreCache=safeLocalGet(EXECUTION_SCORE_CACHE_STORE,{})||{};
  strengthFitCache=safeLocalGet(STRENGTH_FIT_CACHE_STORE,{})||{};
}
function saveGoals(){safeLocalSet(GOALS_STORE,raceGoals)}
function saveCheckins(){safeLocalSet(CHECKIN_STORE,dailyCheckins)}
function saveExecutionScoreCache(){safeLocalSet(EXECUTION_SCORE_CACHE_STORE,executionScoreCache)}
function saveStrengthFitCache(){safeLocalSet(STRENGTH_FIT_CACHE_STORE,strengthFitCache)}
function todaysCheckin(){return dailyCheckins[iso(new Date())]||null}
function numericOrNull(v){const x=Number(v);return v===""||v==null||!Number.isFinite(x)?null:x}
function feelLabel(v){
  const x=Number(v);
  return ({1:"Mycket stark",2:"Stark",3:"Normal",4:"Svag",5:"Mycket svag"})[x]||null;
}

function garminExecutionScoreFromActivity(a){
  if(!a)return null;
  const keys=[
    "ExecutionScore","executionScore","execution_score","GarminExecutionScore",
    "garmin_execution_score","session.xxx185","xxx185"
  ];
  for(const k of keys){
    const v=a[k];
    if(v!=null && Number.isFinite(Number(v)))return normalizeExecutionScore(v);
  }
  if(a.id && executionScoreCache[a.id]!=null){
    const cached=normalizeExecutionScore(executionScoreCache[a.id]);
    if(cached!=null)return cached;
    delete executionScoreCache[a.id];saveExecutionScoreCache();
  }
  return null;
}
function normalizeExecutionScore(value){
  const v=Number(value);
  if(!Number.isFinite(v)||v<0||v>100)return null;
  // Garmin session.xxx185 is a direct integer percentage. Reject fractional
  // values such as 2.55: those can originate from FIT invalid sentinel 255
  // being incorrectly scaled by older Trail Coach versions.
  if(v>0 && v<1)return Math.round(v*100); // tolerate a decoder returning 0.94
  if(Math.abs(v-Math.round(v))>0.02)return null;
  return Math.round(v);
}
function intervalsComplianceDisplay(a){
  const v=complianceValue(a);
  if(v==null)return null;
  const paired=a?.paired_event_id!=null;
  if(v===0 && !paired)return{value:0,label:"Ej parat",paired:false};
  return{value:v,label:`${Math.round(v)}%`,paired};
}
async function icuBinary(path){
  const h=new Headers();
  h.set("Authorization","Basic "+btoa("API_KEY:"+apiKey));
  const r=await fetch(BASE+path,{headers:h});
  if(!r.ok){
    const text=await r.text().catch(()=>"");
    throw{kind:"http",status:r.status,body:text};
  }
  return await r.arrayBuffer();
}
async function maybeGunzip(arrayBuffer){
  const bytes=new Uint8Array(arrayBuffer);
  if(bytes.length<2 || bytes[0]!==0x1f || bytes[1]!==0x8b)return arrayBuffer;
  if(typeof DecompressionStream!=="function")throw new Error("Webbläsaren saknar gzip-dekomprimering.");
  const ds=new DecompressionStream("gzip");
  const stream=new Blob([arrayBuffer]).stream().pipeThrough(ds);
  return await new Response(stream).arrayBuffer();
}
function fitReadNumber(view,offset,size,baseType,little){
  const t=baseType & 0x1f;
  if(size<=0)return null;
  try{
    if(t===0||t===2||t===10||t===13)return view.getUint8(offset);
    if(t===1)return view.getInt8(offset);
    if(t===3&&size>=2)return view.getInt16(offset,little);
    if((t===4||t===11)&&size>=2)return view.getUint16(offset,little);
    if(t===5&&size>=4)return view.getInt32(offset,little);
    if((t===6||t===12)&&size>=4)return view.getUint32(offset,little);
    if(t===8&&size>=4)return view.getFloat32(offset,little);
    if(t===9&&size>=8)return view.getFloat64(offset,little);
    if(t===14&&size>=8 && typeof view.getBigInt64==="function")return Number(view.getBigInt64(offset,little));
    if((t===15||t===16)&&size>=8 && typeof view.getBigUint64==="function")return Number(view.getBigUint64(offset,little));
  }catch{}
  return null;
}

const FIT_EXERCISE_CATEGORY_LABELS={
  0:"Bänkpress",1:"Vadpress",2:"Kondition",3:"Carry",4:"Chop",5:"Bål",6:"Crunch",
  7:"Curl",8:"Marklyft",9:"Flyes",10:"Höftlyft",11:"Höftstabilitet",12:"Höftsving",
  13:"Ryggextension",14:"Sidolyft",15:"Lårcurl",16:"Benlyft",17:"Utfall",
  18:"Olympiska lyft",19:"Planka",20:"Plyometriskt",21:"Pull-up",22:"Push-up",
  23:"Rodd",24:"Axelpress",25:"Axelstabilitet",26:"Shrug",27:"Sit-up",28:"Knäböj",
  29:"Helkropp",30:"Tricepsextension",31:"Uppvärmning",32:"Löpning"
};
const FIT_EXERCISE_SUBTYPE_LABELS={
  0:{1:"Bänkpress med skivstång",6:"Bänkpress med hantlar",8:"Lutande bänkpress med skivstång",9:"Lutande bänkpress med hantlar",22:"Smith-bänkpress"},
  8:{0:"Marklyft med skivstång",15:"Sumomarklyft",17:"Trap bar-marklyft",23:"Rumänska marklyft",25:"Marklyft med raka ben"},
  15:{0:"Lårcurl",1:"Viktad lårcurl"},
  17:{5:"Bulgarian split squat med hantlar",7:"Bulgarian split squat med skivstång",10:"Utfall med skivstång",18:"Bulgarian split squat med hantlar",21:"Utfall med hantlar",32:"Utfall",33:"Viktat utfall"}
};
function fitBaseElementSize(baseType){
  const t=baseType&0x1f;
  if([0,1,2,10,13].includes(t))return 1;
  if([3,4,11].includes(t))return 2;
  if([5,6,8,12].includes(t))return 4;
  if([9,14,15,16].includes(t))return 8;
  return 1;
}
function fitReadArray(view,offset,size,baseType,little){
  const step=fitBaseElementSize(baseType);
  const out=[];
  for(let p=0;p+step<=size;p+=step){
    const v=fitReadNumber(view,offset+p,step,baseType,little);
    if(v!=null)out.push(v);
  }
  return out;
}
function strengthSetExerciseLabel(set){
  const cats=(set.categories||[]).filter(v=>Number.isFinite(v)&&v!==65534&&v!==65535);
  const subs=(set.category_subtypes||[]).filter(v=>Number.isFinite(v)&&v!==65535);
  if(!cats.length)return"Övning";
  const cat=cats[0],sub=subs[0];
  const detailed=FIT_EXERCISE_SUBTYPE_LABELS[cat]?.[sub];
  return detailed || FIT_EXERCISE_CATEGORY_LABELS[cat] || `Övningskategori ${cat}`;
}
function parseGarminStrengthSetsFromFit(arrayBuffer){
  const u8=new Uint8Array(arrayBuffer);
  if(u8.length<14)return null;
  const headerSize=u8[0];
  if(headerSize<12||headerSize>32||u8.length<headerSize+1)return null;
  if(String.fromCharCode(...u8.slice(8,12))!==".FIT")return null;
  const headView=new DataView(arrayBuffer);
  const dataSize=headView.getUint32(4,true);
  const dataEnd=Math.min(u8.length,headerSize+dataSize);
  let pos=headerSize;
  const defs=new Array(16),sets=[];

  while(pos<dataEnd){
    const hdr=u8[pos++];
    let local,definition=false,developer=false;
    if(hdr&0x80){local=(hdr>>5)&0x03}
    else{local=hdr&0x0f;definition=!!(hdr&0x40);developer=!!(hdr&0x20)}

    if(definition){
      if(pos+5>dataEnd)break;
      pos++;
      const architecture=u8[pos++],little=architecture===0;
      const dv=new DataView(arrayBuffer);
      const globalNum=dv.getUint16(pos,little);pos+=2;
      const numFields=u8[pos++];
      const fields=[];
      for(let i=0;i<numFields;i++){
        if(pos+3>dataEnd)return null;
        fields.push({num:u8[pos],size:u8[pos+1],base:u8[pos+2]});pos+=3;
      }
      const devFields=[];
      if(developer){
        if(pos>=dataEnd)return null;
        const nDev=u8[pos++];
        for(let i=0;i<nDev;i++){
          if(pos+3>dataEnd)return null;
          devFields.push({num:u8[pos],size:u8[pos+1],devIndex:u8[pos+2]});pos+=3;
        }
      }
      defs[local]={globalNum,little,fields,devFields};
      continue;
    }

    const def=defs[local];if(!def)break;
    const values={};
    const dv=new DataView(arrayBuffer);
    for(const field of def.fields){
      if(pos+field.size>dataEnd)return null;
      if(def.globalNum===225){
        if(field.num===7||field.num===8)values[field.num]=fitReadArray(dv,pos,field.size,field.base,def.little);
        else values[field.num]=fitReadNumber(dv,pos,field.size,field.base,def.little);
      }
      pos+=field.size;
    }
    for(const field of def.devFields||[]){
      if(pos+field.size>dataEnd)return null;
      pos+=field.size;
    }
    if(def.globalNum===225){
      const rawWeight=Number(values[4]);
      const rawReps=Number(values[3]);
      const rawDuration=Number(values[0]);
      const setType=Number(values[5]);
      const weightKg=Number.isFinite(rawWeight)&&rawWeight!==65535?rawWeight/16:null;
      const reps=Number.isFinite(rawReps)&&rawReps!==65535?rawReps:null;
      const durationS=Number.isFinite(rawDuration)&&rawDuration!==4294967295?rawDuration/1000:null;
      const item={
        message_index:Number.isFinite(Number(values[10]))?Number(values[10]):sets.length,
        workout_step_index:Number.isFinite(Number(values[11]))&&Number(values[11])!==65535?Number(values[11]):null,
        set_type:setType===1?"ACTIVE":setType===0?"REST":"OTHER",
        repetitions:reps,
        weight_kg:weightKg,
        duration_seconds:durationS,
        categories:Array.isArray(values[7])?values[7]:[],
        category_subtypes:Array.isArray(values[8])?values[8]:[]
      };
      item.exercise=strengthSetExerciseLabel(item);
      item.volume_kg=(item.set_type==="ACTIVE"&&reps!=null&&weightKg!=null)?reps*weightKg:0;
      sets.push(item);
    }
  }
  if(!sets.length)return null;
  const active=sets.filter(x=>x.set_type==="ACTIVE");
  return{
    sets,
    active_sets:active.length,
    rest_sets:sets.filter(x=>x.set_type==="REST").length,
    total_reps:active.reduce((q,x)=>q+(x.repetitions||0),0),
    volume_kg:active.reduce((q,x)=>q+(x.volume_kg||0),0),
    max_weight_kg:active.reduce((m,x)=>Math.max(m,x.weight_kg||0),0),
    active_seconds:active.reduce((q,x)=>q+(x.duration_seconds||0),0),
    source:"Garmin original FIT · set message 225"
  };
}
async function fetchGarminStrengthData(activity){
  if(!activity?.id||!apiKey)return null;
  const key=String(activity.id);
  if(strengthFitCache[key]?.sets?.length)return strengthFitCache[key];
  try{
    let buf=await icuBinary(`/activity/${encodeURIComponent(activity.id)}/file`);
    buf=await maybeGunzip(buf);
    const data=parseGarminStrengthSetsFromFit(buf);
    if(data){
      strengthFitCache[key]=data;
      saveStrengthFitCache();
      return data;
    }
  }catch{}
  return null;
}
async function hydrateStrengthFitData(days=28){
  const list=recentActivities(days).filter(isStrength).slice(0,10);
  if(!list.length)return 0;
  const r=await Promise.all(list.map(async a=>{
    const d=await fetchGarminStrengthData(a).catch(()=>null);
    if(d)a._strength_fit=d;
    return d;
  }));
  return r.filter(Boolean).length;
}
function strengthVolumeSummary(days=28){
  const list=recentActivities(days).filter(isStrength);
  const totalKg=list.reduce((q,a)=>q+(n(a,["kg_lifted"])||strengthFitCache[String(a.id)]?.volume_kg||0),0);
  const rpeLoads=list.map(a=>{
    const r=n(a,["icu_rpe"]),mins=secs(a)/60;
    return r!=null&&mins>0?mins*r:null;
  }).filter(v=>v!=null);
  const cached=list.map(a=>strengthFitCache[String(a.id)]).filter(Boolean);
  return{
    sessions:list.length,
    total_volume_kg:Math.round(totalKg),
    avg_volume_kg_per_session:list.length?Math.round(totalKg/list.length):null,
    active_sets_cached:cached.reduce((q,x)=>q+(x.active_sets||0),0),
    total_reps_cached:cached.reduce((q,x)=>q+(x.total_reps||0),0),
    session_rpe_load_total:rpeLoads.length?Math.round(rpeLoads.reduce((a,b)=>a+b,0)):null,
    session_rpe_samples:rpeLoads.length,
    note:"Styrka bedöms med extern volym (kg_lifted / set / reps) och session-RPE när det finns. Intervals HR-load behålls separat och används inte som enda mått på muskulär belastning."
  };
}

function parseGarminExecutionScoreFromFit(arrayBuffer){
  const u8=new Uint8Array(arrayBuffer);
  if(u8.length<14)return null;
  const headerSize=u8[0];
  if(headerSize<12 || headerSize>32 || u8.length<headerSize+1)return null;
  const sig=String.fromCharCode(...u8.slice(8,12));
  if(sig!==".FIT")return null;
  const headView=new DataView(arrayBuffer);
  const dataSize=headView.getUint32(4,true);
  const dataEnd=Math.min(u8.length,headerSize+dataSize);
  let pos=headerSize;
  const defs=new Array(16);

  while(pos<dataEnd){
    const hdr=u8[pos++];
    let local,definition=false,developer=false;
    if(hdr & 0x80){
      local=(hdr>>5)&0x03;
    }else{
      local=hdr&0x0f;
      definition=!!(hdr&0x40);
      developer=!!(hdr&0x20);
    }

    if(definition){
      if(pos+5>dataEnd)break;
      pos++; // reserved
      const architecture=u8[pos++];
      const little=architecture===0;
      const dv=new DataView(arrayBuffer);
      const globalNum=dv.getUint16(pos,little);pos+=2;
      const numFields=u8[pos++];
      const fields=[];
      for(let i=0;i<numFields;i++){
        if(pos+3>dataEnd)return null;
        fields.push({num:u8[pos],size:u8[pos+1],base:u8[pos+2]});
        pos+=3;
      }
      const devFields=[];
      if(developer){
        if(pos>=dataEnd)return null;
        const nDev=u8[pos++];
        for(let i=0;i<nDev;i++){
          if(pos+3>dataEnd)return null;
          devFields.push({num:u8[pos],size:u8[pos+1],devIndex:u8[pos+2]});
          pos+=3;
        }
      }
      defs[local]={globalNum,little,fields,devFields};
      continue;
    }

    const def=defs[local];
    if(!def)break;
    for(const field of def.fields){
      if(pos+field.size>dataEnd)return null;
      if(def.globalNum===18 && field.num===185){
        const dv=new DataView(arrayBuffer);
        const value=fitReadNumber(dv,pos,field.size,field.base,def.little);
        const score=normalizeExecutionScore(value);
        if(score!=null)return score;
      }
      pos+=field.size;
    }
    for(const field of def.devFields||[]){
      if(pos+field.size>dataEnd)return null;
      pos+=field.size;
    }
  }
  return null;
}
async function fetchGarminExecutionScore(activity){
  if(!activity?.id || !apiKey)return null;
  const cached=normalizeExecutionScore(executionScoreCache[activity.id]);
  if(cached!=null)return cached;
  if(executionScoreCache[activity.id]!=null){delete executionScoreCache[activity.id];saveExecutionScoreCache();}
  try{
    let buf=await icuBinary(`/activity/${encodeURIComponent(activity.id)}/file`);
    buf=await maybeGunzip(buf);
    const score=parseGarminExecutionScoreFromFit(buf);
    if(score!=null){
      executionScoreCache[activity.id]=score;
      saveExecutionScoreCache();
      return score;
    }
  }catch{}
  return null;
}

async function hydrateGarminExecutionScores(days=28){
  const candidates=recentActivities(days).filter(a=>{
    if(garminExecutionScoreFromActivity(a)!=null)return false;
    const name=s(a,["name"],"").toLowerCase();
    return a?.paired_event_id!=null || n(a,["compliance"])!=null || name.includes("trail coach");
  }).slice(0,12);
  if(!candidates.length)return 0;
  const scores=await Promise.all(candidates.map(async a=>{
    const score=await fetchGarminExecutionScore(a).catch(()=>null);
    if(score!=null)a.ExecutionScore=score;
    return score;
  }));
  return scores.filter(v=>v!=null).length;
}

function complianceValue(a){
  const v=n(a,["compliance"]);
  if(v==null)return null;
  return v>0&&v<=2.5?v*100:v;
}
function pairedIntervalsComplianceValue(a){
  const v=complianceValue(a);
  if(v==null)return null;
  // compliance=0 + no paired_event_id means "not paired", not 0% execution.
  if(v===0 && a?.paired_event_id==null)return null;
  return v;
}
function feedbackSummary(days=28){
  const arr=recentActivities(days);
  const rpe=arr.map(a=>n(a,["icu_rpe"])).filter(v=>v!=null);
  const feel=arr.map(a=>n(a,["feel"])).filter(v=>v!=null);
  const execution=arr.map(garminExecutionScoreFromActivity).filter(v=>v!=null);
  const comp=arr.map(pairedIntervalsComplianceValue).filter(v=>v!=null);
  const dec=arr.map(a=>n(a,["decoupling"])).filter(v=>v!=null);
  return{
    activities:arr.length,
    rpe_count:rpe.length,avg_rpe:rpe.length?rpe.reduce((a,b)=>a+b,0)/rpe.length:null,
    feel_count:feel.length,avg_feel:feel.length?feel.reduce((a,b)=>a+b,0)/feel.length:null,
    execution_score_count:execution.length,avg_execution_score:execution.length?execution.reduce((a,b)=>a+b,0)/execution.length:null,
    compliance_count:comp.length,avg_compliance:comp.length?comp.reduce((a,b)=>a+b,0)/comp.length:null,
    decoupling_count:dec.length,avg_decoupling:dec.length?dec.reduce((a,b)=>a+b,0)/dec.length:null
  };
}
function isAerobicActivity(a){
  const t=typeOf(a).toLowerCase();
  return t.includes("run")||t.includes("ski")||t.includes("ride")||t.includes("row");
}
function primaryGoal(){
  const today=iso(new Date());
  const source=(Array.isArray(raceGoals)&&raceGoals.length)?raceGoals:defaultGoals();
  const future=source.filter(g=>g.date&&g.date>=today).sort((a,b)=>a.date.localeCompare(b.date));
  return future.find(g=>g.priority==="A")||future.find(g=>g.priority==="B")||future[0]||defaultGoals()[0];
}
function daysToDate(date){
  if(!date)return null;
  const a=parseDate(iso(new Date())),b=parseDate(date);
  return Math.round((b-a)/86400000);
}
function phaseCalendar(days){
  if(days==null)return"base";
  if(days<0)return days>=-14?"recovery":"base";
  if(days<=7)return"race";
  if(days<=20)return"taper";
  if(days<=55)return"peak";
  if(days<=120)return"specific";
  if(days<=240)return"build";
  return"base";
}
const PHASE_ORDER=["base","build","specific","peak","taper","race"];
function previousPhase(p){
  const i=PHASE_ORDER.indexOf(p);
  return i>0?PHASE_ORDER[i-1]:p;
}
function phaseLabel(p){
  return ({base:"Base",build:"Build",specific:"Specific",peak:"Peak",taper:"Taper",race:"Race",recovery:"Recovery"})[p]||p;
}
function nextPhaseDate(goal,phase){
  if(!goal?.date)return null;
  const thresholds={base:240,build:120,specific:55,peak:20,taper:7};
  const d=thresholds[phase];
  if(d==null)return null;
  const gd=parseDate(goal.date);
  return iso(addDays(gd,-d));
}
function phaseEngine(){
  const goal=primaryGoal(),days=goal?daysToDate(goal.date):null;
  const calendar=phaseCalendar(days);
  const rec=recoveryEngine();
  const b=baseline();
  const fb=feedbackSummary(28);
  let suggested=calendar,reasons=[],holds=[];
  if(goal)reasons.push(`${days} dagar till ${goal.priority}-lopp`);
  else reasons.push("inget framtida lopp med datum");

  if(rec.score!=null&&rec.score<45&&calendar!=="race"){
    suggested="recovery";
    holds.push(`Trail Recovery ${Math.round(rec.score)}`);
  }else if(["specific","peak"].includes(calendar)){
    const minLong=calendar==="specific"?85:110;
    if(b.longMin<minLong){
      suggested=previousPhase(calendar);
      holds.push(`längsta 28d-pass ${Math.round(b.longMin)} min < ${minLong} min`);
    }
  }
  if(fb.compliance_count>=2&&fb.avg_compliance<70&&["build","specific","peak"].includes(suggested)){
    suggested=previousPhase(suggested);
    holds.push(`plan-compliance ${Math.round(fb.avg_compliance)}%`);
  }

  const dataSignals=[
    activities.filter(a=>dateOf(a)>=ago(89)).length>=20,
    wellness.filter(w=>dateOf(w)>=ago(27)).length>=20,
    !!goal,
    feedbackSummary(28).rpe_count>=2,
    goal?.distance_km!=null,
    goal?.elevation_m!=null
  ];
  const confidence=Math.round(45+dataSignals.filter(Boolean).length/6*50);
  if(holds.length)reasons.push(`hålls tillbaka av ${holds.join(", ")}`);
  else reasons.push("träningshistoriken ger inget skäl att hålla tillbaka kalenderfasen");

  return{
    goal,days,calendar_phase:calendar,suggested_phase:suggested,
    confidence:Math.min(95,confidence),
    reason:reasons.join(" · "),
    next_phase:suggested==="recovery"?calendar:PHASE_ORDER[Math.min(PHASE_ORDER.length-1,Math.max(0,PHASE_ORDER.indexOf(suggested)+1))]||null,
    next_phase_date:suggested==="recovery"?null:nextPhaseDate(goal,suggested),
    holds,recovery_score:rec.score
  };
}
function resolvePhase(){
  const selected=$("planPhase")?.value||"auto";
  return selected==="auto"?phaseEngine().suggested_phase:selected;
}
function resolveMode(date){
  const selected=$("planMode")?.value||"auto";
  if(selected!=="auto")return selected;
  const d=date instanceof Date?date:parseDate(date||iso(new Date()));
  const m=d.getMonth();
  return (m===11||m===0||m===1||m===2)?"winter":"trail";
}
function weeklyAerobicSessions(weeks=8){
  const start=weekStart(addDays(new Date(),-(weeks*7-1)));
  const out=Array.from({length:weeks},(_,i)=>({start:iso(addDays(start,i*7)),n:0}));
  activities.forEach(a=>{
    if(!isAerobicActivity(a))return;
    const d=parseDate(dateOf(a));
    const idx=Math.floor((weekStart(d)-start)/(7*86400000));
    if(idx>=0&&idx<weeks)out[idx].n++;
  });
  return out;
}
function zoneHighFraction(days=28){
  const zones=hrZoneSummary(days);
  return zones.filter(z=>z.zone>=3).reduce((q,z)=>q+z.percent,0)/100;
}
function raceReadinessProfile(){
  const goal=primaryGoal(),phase=phaseEngine().suggested_phase,b=baseline();
  const rec=recoveryEngine();
  const longTargets={base:90,build:115,specific:145,peak:150,taper:120,race:120,recovery:75};
  const longScore=clamp(100*b.longMin/(longTargets[phase]||100));
  const weeks=weeklyAerobicSessions(8);
  const consistency=weeks.length?100*weeks.filter(x=>x.n>=3).length/weeks.length:0;
  const strength28=recentActivities(28).filter(isStrength).length;
  const strength=clamp(100*strength28/8);
  const trailRuns=runRecent(56).filter(a=>typeOf(a).toLowerCase().includes("trail")).length;
  const runs56=runRecent(56).length;
  const technical=clamp((runs56?100*trailRuns/runs56:0) * (goal?.technical==="high"?1:0.9));
  const elevWeekly=runRecent(28).reduce((q,a)=>q+elevation(a),0)/4;
  const targetElev=goal?.elevation_m
    ? Math.max(350,Number(goal.elevation_m)*(phase==="specific"||phase==="peak"?0.8:0.5))
    : ({base:450,build:650,specific:900,peak:1000,taper:600,race:500,recovery:300}[phase]||500);
  const vertical=clamp(100*elevWeekly/targetElev);
  const high=zoneHighFraction(28);
  const intensity=clamp(high<=0.35?100:high>=0.65?35:100-(high-0.35)/0.30*65);
  const recovery=rec.score==null?60:rec.score;
  const dimensions=[
    {key:"consistency",label:"Träningskontinuitet",score:consistency},
    {key:"long",label:"Time-on-feet / långpass",score:longScore},
    {key:"vertical",label:"Vertikal kapacitet",score:vertical},
    {key:"strength",label:"Styrkekontinuitet",score:strength},
    {key:"technical",label:"Trail / teknisk exponering",score:technical},
    {key:"intensity",label:"Intensitetsbalans",score:intensity},
    {key:"recovery",label:"Återhämtningsrobusthet",score:recovery}
  ];
  const overall=dimensions.reduce((q,x)=>q+x.score,0)/dimensions.length;
  return{goal,phase,overall,dimensions,long_target_min:longTargets[phase],target_weekly_elevation_m:targetElev};
}



function workoutTargetText(obj){
  if(!obj||typeof obj!=="object")return"";
  const pieces=[];
  for(const key of ["hr","power","pace"]){
    const t=obj[key];
    if(!t||typeof t!=="object")continue;
    const unit=t.units||"";
    if(t.value!=null)pieces.push(`${key.toUpperCase()} ${t.value}${unit?` ${unit}`:""}`);
    else if(t.start!=null||t.end!=null)pieces.push(`${key.toUpperCase()} ${t.start??"?"}–${t.end??"?"}${unit?` ${unit}`:""}`);
  }
  return pieces.join(" · ");
}
function renderWorkoutDocSteps(steps,depth=0){
  if(!Array.isArray(steps)||!steps.length)return"";
  return steps.map((st,i)=>{
    const indent=Math.min(3,depth);
    if(Array.isArray(st?.steps)){
      const reps=Number(st.reps)||1;
      return `<div class="planned-step group" style="--indent:${indent}">
        <div class="planned-step-title">${reps}× block${st.text?` · ${esc(st.text)}`:""}</div>
        <div class="planned-step-children">${renderWorkoutDocSteps(st.steps,depth+1)}</div>
      </div>`;
    }
    const parts=[];
    if(st?.duration!=null)parts.push(duration(Number(st.duration)||0));
    if(st?.distance!=null){
      const m=Number(st.distance)||0;
      parts.push(m>=1000?`${fmt.format(m/1000)} km`:`${Math.round(m)} m`);
    }
    const target=workoutTargetText(st);
    if(target)parts.push(target);
    const text=s(st,["text"],"")||`Steg ${i+1}`;
    return `<div class="planned-step" style="--indent:${indent}">
      <div class="planned-step-title">${esc(text)}</div>
      <div class="planned-step-meta">${parts.length?parts.map(esc).join(" · "):"Strukturerat steg"}</div>
    </div>`;
  }).join("");
}
function closePlannedWorkoutDetail(){
  const dlg=$("plannedWorkoutDialog");
  if(dlg?.open)dlg.close();
}
function renderPlannedWorkoutDetail(e,{loading=false}={}){
  $("plannedWorkoutDate").textContent=dateOf(e)||"—";
  $("plannedWorkoutTitle").textContent=s(e,["name"],"Planerat pass");
  $("plannedWorkoutType").textContent=[typeOf(e),s(e,["target"],"")].filter(Boolean).join(" · ")||"Workout";

  const mins=scheduleEventMinutes(e),load=n(e,["icu_training_load"]);
  const doc=e?.workout_doc;
  const steps=doc?.steps;
  const structured=renderWorkoutDocSteps(steps);
  const desc=s(e,["description"],"").trim();
  const hero=[
    mins?statCard(`${mins} min`,"Planerad tid"):"",
    load!=null?statCard(fmt.format(load),"Planerad load"):"",
    doc?.distance?statCard(`${fmt.format(Number(doc.distance)/1000)} km`,"Strukturerad distans"):"",
    Array.isArray(steps)?statCard(String(steps.length),"Top-level steg"):""
  ].filter(Boolean).join("");

  $("plannedWorkoutBody").innerHTML=`
    ${loading?'<div class="notice">Hämtar full passdefinition från Intervals …</div>':""}
    ${hero?`<div class="activity-detail-hero">${hero}</div>`:""}
    ${structured?`<div class="activity-detail-section"><h3>Strukturerade steg</h3><div class="planned-steps">${structured}</div></div>`:""}
    ${desc?`<div class="activity-detail-section"><h3>Beskrivning / workout syntax</h3><div class="activity-note-box">${esc(desc)}</div></div>`:""}
    ${!structured&&!desc&&!loading?'<div class="notice">Intervals returnerade ingen strukturerad stegdefinition eller beskrivning för passet.</div>':""}
  `;
}
async function openPlannedWorkoutDetail(id){
  if(!id)return;
  const base=(scheduleEvents||[]).find(e=>eventId(e)===String(id))||{id};
  renderPlannedWorkoutDetail(base,{loading:true});
  const dlg=$("plannedWorkoutDialog");
  if(typeof dlg.showModal==="function"){if(!dlg.open)dlg.showModal()}else dlg.setAttribute("open","");
  try{
    const r=await icu(`/athlete/0/events/${encodeURIComponent(id)}`);
    const full=r?.data&&typeof r.data==="object"?r.data:base;
    const idx=scheduleEvents.findIndex(e=>eventId(e)===String(id));
    if(idx>=0)scheduleEvents[idx]={...scheduleEvents[idx],...full};
    renderPlannedWorkoutDetail({...base,...full},{loading:false});
  }catch{
    renderPlannedWorkoutDetail(base,{loading:false});
  }
}

function scheduleWindow(){
  const today=parseDate(iso(new Date()));
  const start=weekStart(today);
  const end=addDays(start,13);
  return{today,start,end,next7End:addDays(today,6)};
}
function isWorkoutEvent(e){
  return s(e,["category"],"").toUpperCase()==="WORKOUT";
}
function eventId(e){return e?.id==null?"":String(e.id)}
function pairedEventId(a){return a?.paired_event_id==null?"":String(a.paired_event_id)}
function sameSportLoose(a,b){
  const ta=typeOf(a).toLowerCase(),tb=typeOf(b).toLowerCase();
  if(!ta||!tb)return true;
  return sportFamily(ta)===sportFamily(tb);
}

function normalizedWorkoutName(name){
  return String(name||"").toLowerCase()
    .replace(/trail coach/g," ")
    .replace(/berg|terränglöpning|löpning/g," ")
    .replace(/[^a-z0-9åäö]+/g," ")
    .trim().replace(/\s+/g," ");
}
function nameTokenSimilarity(a,b){
  const aa=new Set(normalizedWorkoutName(a).split(" ").filter(x=>x.length>2));
  const bb=new Set(normalizedWorkoutName(b).split(" ").filter(x=>x.length>2));
  if(!aa.size||!bb.size)return 0;
  const inter=[...aa].filter(x=>bb.has(x)).length;
  const union=new Set([...aa,...bb]).size;
  return union?inter/union:0;
}
function pairingCandidateScore(a,e){
  if(!a||!e||dateOf(a)!==dateOf(e)||!sameSportLoose(a,e))return 0;
  let score=0.55;
  const an=normalizedWorkoutName(s(a,["name"],"")),en=normalizedWorkoutName(s(e,["name"],""));
  if(an&&en&&(an.includes(en)||en.includes(an)))score+=0.22;
  else score+=0.18*nameTokenSimilarity(an,en);

  const al=load(a),pl=n(e,["icu_training_load"]);
  if(al>0&&pl>0){
    const ratio=al/pl;
    if(ratio>=0.8&&ratio<=1.2)score+=0.18;
    else if(ratio>=0.5&&ratio<=1.5)score+=0.10;
  }
  const am=secs(a)/60,pm=scheduleEventMinutes(e);
  if(am>0&&pm>0){
    const ratio=am/pm;
    if(ratio>=0.8&&ratio<=1.2)score+=0.10;
    else if(ratio>=0.6&&ratio<=1.4)score+=0.05;
  }
  return Math.min(0.99,score);
}
function bestPairingCandidate(a,events=scheduleEvents){
  if(!a||pairedEventId(a))return null;
  const sameDay=(events||[]).filter(isWorkoutEvent).filter(e=>dateOf(e)===dateOf(a)&&sameSportLoose(a,e));
  if(!sameDay.length)return null;
  const ranked=sameDay.map(e=>({event:e,score:pairingCandidateScore(a,e)})).sort((x,y)=>y.score-x.score);
  return ranked[0]?.score>=0.65?ranked[0]:null;
}
function pairingStateForActivity(a,events=scheduleEvents){
  const pid=pairedEventId(a);
  if(pid)return{status:"paired",paired_event_id:pid,candidate:null};
  const c=bestPairingCandidate(a,events);
  if(c)return{
    status:"candidate",
    paired_event_id:null,
    candidate_event_id:eventId(c.event),
    candidate_event_name:s(c.event,["name"],""),
    confidence:Math.round(c.score*100)
  };
  return{status:"unpaired",paired_event_id:null,candidate:null};
}

function scheduleEventMinutes(e){
  return Math.round((n(e,["moving_time","elapsed_time","duration"])||0)/60);
}
function scheduleStatusForActivity(a,eventsSameDay=[]){
  const pid=pairedEventId(a);
  if(pid)return{key:"paired",label:"Utfört · Intervals-parat"};
  const candidate=bestPairingCandidate(a,eventsSameDay);
  if(candidate)return{key:"candidate",label:`Trolig match ${Math.round(candidate.score*100)}% · ej Intervals-parad`};
  return{key:"done",label:"Utfört"};
}
function scheduleActualCard(a,eventsSameDay,eventMap){
  const st=scheduleStatusForActivity(a,eventsSameDay);
  const pid=pairedEventId(a),planned=pid?eventMap.get(pid):null;
  const bits=[];
  if(secs(a))bits.push(duration(secs(a)));
  if(km(a))bits.push(`${fmt.format(km(a))} km`);
  if(load(a))bits.push(`Load ${fmt.format(load(a))}`);
  const rpe=n(a,["icu_rpe"]);
  if(rpe!=null)bits.push(`RPE ${fmt.format(rpe)}`);
  const exec=garminExecutionScoreFromActivity(a);
  if(exec!=null)bits.push(`Exec ${Math.round(exec)}%`);
  const feel=n(a,["feel"]);
  if(feel!=null)bits.push(feelLabel(feel)||`Feel ${feel}`);
  let planHtml="";
  if(planned){
    const pm=scheduleEventMinutes(planned),pl=n(planned,["icu_training_load"]);
    const pbits=[pm?`${pm} min plan`:null,pl!=null?`Load ${fmt.format(pl)}`:null].filter(Boolean).join(" · ");
    planHtml=`<div class="schedule-item-plan">Plan: ${esc(s(planned,["name"],"Planerat pass"))}${pbits?` · ${esc(pbits)}`:""} <button class="schedule-plan-link" data-schedule-event="${esc(eventId(planned))}" type="button">Visa pass</button></div>`;
  }
  return `<div class="schedule-item ${st.key}">
    <div class="schedule-item-top">
      <span class="schedule-item-status ${st.key}">${esc(st.label)}</span>
      <span class="badge ${eventBadge(typeOf(a)||"Other")}">${esc(typeOf(a)||"Aktivitet")}</span>
    </div>
    <div class="schedule-item-name">${esc(s(a,["name"],"Aktivitet"))}</div>
    <div class="schedule-item-meta">${bits.map(x=>`<span>${esc(x)}</span>`).join("")}</div>
    ${planHtml}
  </div>`;
}
function schedulePlannedCard(e,isPast,hasSimilarActual){
  const mins=scheduleEventMinutes(e),pl=n(e,["icu_training_load"]);
  let key="planned",label="Planerat";
  if(isPast){
    key=hasSimilarActual?"unpaired":"unpaired";
    label=hasSimilarActual?"Planerat · trolig match finns":"Planerat · ej utfört";
  }
  const bits=[];
  if(mins)bits.push(`${mins} min`);
  if(pl!=null)bits.push(`Load ${fmt.format(pl)}`);
  const eid=eventId(e);
  return `<div class="schedule-item ${key} schedule-clickable" ${eid?`data-schedule-event="${esc(eid)}" role="button" tabindex="0"`:""}>
    <div class="schedule-item-top">
      <span class="schedule-item-status ${key}">${esc(label)}</span>
      <span class="badge ${eventBadge(typeOf(e)||"Other")}">${esc(typeOf(e)||"Workout")}</span>
    </div>
    <div class="schedule-item-name">${esc(s(e,["name"],"Planerat pass"))}</div>
    <div class="schedule-item-meta">${bits.map(x=>`<span>${esc(x)}</span>`).join("")}</div>
  </div>`;
}
function scheduleDayHtml(d,allEvents,eventMap){
  const date=iso(d),today=iso(new Date());
  const w=scheduleWindow();
  const dayActs=activities.filter(a=>dateOf(a)===date).sort((a,b)=>s(a,["start_date_local"],"").localeCompare(s(b,["start_date_local"],"")));
  const dayEvents=allEvents.filter(e=>dateOf(e)===date);
  const consumed=new Set();
  const cards=[];
  dayActs.forEach(a=>{
    const pid=pairedEventId(a);
    if(pid && eventMap.has(pid))consumed.add(pid);
    cards.push(scheduleActualCard(a,dayEvents,eventMap));
  });
  dayEvents.forEach(e=>{
    const id=eventId(e);
    if(id && consumed.has(id))return;
    const similar=dayActs.some(a=>sameSportLoose(a,e));
    cards.push(schedulePlannedCard(e,date<today,similar));
  });

  const dayNames=["Sön","Mån","Tis","Ons","Tor","Fre","Lör"];
  const next7=date>=today && date<=iso(w.next7End);
  const classes=["schedule-day"];
  if(date===today)classes.push("today");
  if(next7)classes.push("next7");
  return `<div class="${classes.join(" ")}">
    <div class="schedule-day-head">
      <div class="schedule-day-name">${dayNames[d.getDay()]}</div>
      <div class="schedule-day-date">${date.slice(5)}</div>
    </div>
    <div class="schedule-day-items">${cards.length?cards.join(""):`<div class="schedule-day-empty">${date<today?"Ingen registrerad aktivitet":"Inget planerat"}</div>`}</div>
  </div>`;
}
function scheduleWeekBlock(start,title,events,eventMap){
  const days=Array.from({length:7},(_,i)=>addDays(start,i));
  const end=addDays(start,6);
  const weekActs=activities.filter(a=>dateOf(a)>=iso(start)&&dateOf(a)<=iso(end));
  const weekEvents=events.filter(e=>dateOf(e)>=iso(start)&&dateOf(e)<=iso(end));
  const plannedMins=weekEvents.reduce((q,e)=>q+scheduleEventMinutes(e),0);
  return `<section class="schedule-week">
    <div class="schedule-week-head">
      <div class="schedule-week-title">${esc(title)}</div>
      <div class="schedule-week-meta">${weekActs.length} utförda · ${weekEvents.length} planerade · ${plannedMins} planmin</div>
    </div>
    <div class="schedule-days">${days.map(d=>scheduleDayHtml(d,events,eventMap)).join("")}</div>
  </section>`;
}
function renderScheduleOverview(){
  const box=$("scheduleOverview");if(!box)return;
  const w=scheduleWindow(),today=iso(new Date()),next7End=iso(w.next7End);
  const events=(scheduleEvents||[]).filter(isWorkoutEvent).filter(e=>dateOf(e)>=iso(w.start)&&dateOf(e)<=iso(w.end));
  const eventMap=new Map(events.filter(e=>eventId(e)).map(e=>[eventId(e),e]));
  $("scheduleRange").textContent=`${iso(w.start)}–${iso(w.end)} · grönton markerar kommande 7 dagar`;

  const next7=events.filter(e=>dateOf(e)>=today&&dateOf(e)<=next7End);
  const next7Mins=next7.reduce((q,e)=>q+scheduleEventMinutes(e),0);
  const next7Load=next7.map(e=>n(e,["icu_training_load"])).filter(v=>v!=null).reduce((q,v)=>q+v,0);
  const weekDone=activities.filter(a=>dateOf(a)>=iso(w.start)&&dateOf(a)<=iso(addDays(w.start,6))).length;

  $("scheduleNext7Count").textContent=String(next7.length);
  $("scheduleNext7Minutes").textContent=next7Mins?duration(next7Mins*60):"0 min";
  $("scheduleNext7Load").textContent=next7Load?Math.round(next7Load):"0";
  $("scheduleWeekDone").textContent=String(weekDone);

  box.innerHTML=
    scheduleWeekBlock(w.start,"Denna vecka",events,eventMap)+
    scheduleWeekBlock(addDays(w.start,7),"Nästa vecka",events,eventMap);

  box.querySelectorAll("[data-schedule-event]").forEach(el=>{
    const open=ev=>{ev.stopPropagation();openPlannedWorkoutDetail(el.dataset.scheduleEvent)};
    el.addEventListener("click",open);
    el.addEventListener("keydown",ev=>{if(ev.key==="Enter"||ev.key===" "){ev.preventDefault();open(ev)}});
  });
}
async function fetchScheduleOverview({quiet=false}={}){
  if(!apiKey)return false;
  const w=scheduleWindow(),oldest=ago(27),newest=iso(w.end);
  if(!quiet && $("scheduleMsg"))$("scheduleMsg").textContent="Hämtar Intervals-kalender …";
  try{
    const r=await icu(`/athlete/0/events?oldest=${oldest}&newest=${newest}`);
    if(!Array.isArray(r.data))throw new Error("Ogiltigt kalendersvar");
    scheduleEvents=r.data;
    renderScheduleOverview();
    if(!quiet && $("scheduleMsg")){
      const nWork=scheduleEvents.filter(isWorkoutEvent).length;
      $("scheduleMsg").textContent=`Uppdaterat från Intervals · ${nWork} planerade workouts i perioden. Genomförda aktiviteter kommer från aktivitets-API:t.`;
      $("scheduleMsg").className="notice ok";
    }
    return true;
  }catch(e){
    if(!quiet && $("scheduleMsg")){
      $("scheduleMsg").textContent=`Kunde inte hämta kalendern: HTTP ${e?.status||"?"} ${e?.body||e?.message||""}`;
      $("scheduleMsg").className="notice err";
    }
    return false;
  }
}

function recentActivities(days){const cutoff=ago(days-1),today=iso(new Date());return activities.filter(a=>dateOf(a)>=cutoff&&dateOf(a)<=today)}
function runRecent(days){return recentActivities(days).filter(isRun)}

function sumActivities(list){
  const runs=list.filter(isRun),yoga=list.filter(isYoga),strength=list.filter(isStrength);
  return{
    sessions:list.length,
    total_hours:list.reduce((q,a)=>q+secs(a),0)/3600,
    training_load:list.reduce((q,a)=>q+load(a),0),
    run_sessions:runs.length,
    run_km:runs.reduce((q,a)=>q+km(a),0),
    run_hours:runs.reduce((q,a)=>q+secs(a),0)/3600,
    run_elevation_m:runs.reduce((q,a)=>q+elevation(a),0),
    longest_run_min:runs.length?Math.max(...runs.map(a=>secs(a)/60)):0,
    longest_run_km:runs.length?Math.max(...runs.map(km)):0,
    yoga_sessions:yoga.length,
    strength_sessions:strength.length
  };
}
function wellnessSummary(days){
  return{
    days:wellness.filter(w=>dateOf(w)>=ago(days-1)).length,
    avg_hrv:metricAverage("hrv",days),
    avg_hrv_sdnn:metricAverage("hrvSDNN",days),
    avg_resting_hr:metricAverage("restingHR",days),
    avg_systolic:metricAverage("systolic",days),avg_diastolic:metricAverage("diastolic",days),
    avg_sleep_hours:metricAverage("sleepSecs",days),
    avg_readiness:metricAverage("readiness",days),
    avg_sleep_score:metricAverage("sleepScore",days),
    avg_sleep_quality:metricAverage("sleepQuality",days),
    avg_spo2:metricAverage("spO2",days),
    avg_respiration:metricAverage("respiration",days),
    avg_steps:metricAverage("steps",days),
    avg_stress:metricAverage("stress",days),
    avg_sleeping_hr:metricAverage("avgSleepingHR",days),
    avg_weight:metricAverage("weight",days),
    avg_body_battery_max:metricAverage("BodyBatteryMax",days),
    avg_body_battery_min:metricAverage("BodyBatteryMin",days),
    avg_vo2max:metricAverage("vo2max",days)
  };
}
function hrZoneSummary(days){
  const runs=runRecent(days),z=[];
  runs.forEach(a=>(a.icu_hr_zone_times||[]).forEach((v,i)=>z[i]=(z[i]||0)+(Number(v)||0)));
  const total=z.reduce((a,b)=>a+b,0);
  return z.map((secs,i)=>({zone:i+1,minutes:secs/60,percent:total?100*secs/total:0}));
}

function clamp(v,min=0,max=100){return Math.max(min,Math.min(max,v))}
function linearScore(v,x1,s1,x2,s2){
  if(v==null)return null;
  if(x1===x2)return s1;
  const t=(v-x1)/(x2-x1);
  return clamp(s1+t*(s2-s1));
}
function recoveryEngine(){
  const pieces=[],signals=[],staleSignals=[];
  const add=(key,score,baseWeight,note,metric=null)=>{
    if(score==null||!Number.isFinite(score))return;
    const freshness=metric?metricFreshnessFactor(key,metric):1;
    const ageDays=metric?metricAgeDays(metric):0;
    const weight=baseWeight*freshness;
    if(metric && ageDays>0)staleSignals.push(`${WELLNESS_METRICS[key]?.label||key}: ${metric.date}`);
    pieces.push({
      key,score:clamp(score),weight,base_weight:baseWeight,
      freshness,age_days:ageDays,date:metric?.date||wellnessAnchorDate(),note
    });
  };

  const hrv=latestMetric("hrv"),hrv28=metricAverage("hrv",28);
  if(hrv&&hrv28){
    const ratio=hrv.value/hrv28;
    add("hrv",linearScore(ratio,0.75,20,1.15,100),3,`HRV ${Math.round(ratio*100)}% av 28d-snitt`,hrv);
    if(ratio<0.90)signals.push("HRV under normalnivå");
  }

  const rhr=latestMetric("restingHR"),rhr28=metricAverage("restingHR",28);
  if(rhr&&rhr28){
    const delta=rhr.value-rhr28;
    add("restingHR",linearScore(delta,8,20,-5,100),2.5,`Vilopuls ${delta>=0?"+":""}${delta.toFixed(1)} mot 28d`,rhr);
    if(delta>5)signals.push("Vilopuls förhöjd");
  }

  const sleep=latestMetric("sleepSecs"),sleep28=metricAverage("sleepSecs",28);
  if(sleep){
    const abs=linearScore(sleep.value,5,15,8.5,100);
    const rel=sleep28?linearScore(sleep.value/sleep28,0.75,25,1.1,100):abs;
    add("sleepSecs",(abs+rel)/2,2,`Sömn ${sleep.value.toFixed(1)} h`,sleep);
    if(sleep.value<6.5)signals.push("Kort sömn");
  }

  const ss=latestMetric("sleepScore");
  if(ss){
    add("sleepScore",linearScore(ss.value,50,20,95,100),1.5,`Sleep Score ${Math.round(ss.value)}`,ss);
    if(ss.value<70)signals.push("Lågt Sleep Score");
  }


  const ready=latestMetric("readiness");
  if(ready){
    add("readiness",linearScore(ready.value,40,20,90,100),1,`Intervals readiness ${Math.round(ready.value)}`,ready);
  }

  const ci=todaysCheckin();
  if(ci){
    if(ci.energy!=null)add("subjective_energy",linearScore(ci.energy,1,15,5,100),1,`Energi ${ci.energy}/5`);
    if(ci.body!=null)add("subjective_body",linearScore(ci.body,1,15,5,100),1.2,`Ben/kropp ${ci.body}/5`);
    if(ci.motivation!=null)add("subjective_motivation",linearScore(ci.motivation,1,25,5,100),0.5,`Motivation ${ci.motivation}/5`);
    if(ci.stress!=null)add("subjective_stress",linearScore(ci.stress,5,15,1,100),0.7,`Subjektiv stress ${ci.stress}/5`);
    if(ci.pain!=null){
      add("subjective_pain",linearScore(ci.pain,10,0,0,100),1.5,`Smärta ${ci.pain}/10`);
      if(ci.pain>=4)signals.push(`smärta ${ci.pain}/10`);
    }
    if(ci.illness===true){
      add("subjective_illness",10,3,"Sjukdomskänsla ja");
      signals.push("sjukdomskänsla");
    }
  }

  const stress=latestMetric("stress");
  if(stress){
    const sc=stress.value<=4?linearScore(stress.value,4,25,1,95):linearScore(stress.value,100,20,20,95);
    add("stress",sc,0.5,`Stress ${stress.value}`,stress);
  }

  const used=pieces.filter(p=>p.weight>0);
  if(!used.some(p=>p.age_days===0&&!p.key.startsWith("subjective_")))return{
    score:null,status:"unknown",coverage:0,fresh_count:0,stale_count:pieces.length,
    pieces,signals,stale_signals:staleSignals,anchor_date:wellnessAnchorDate()
  };
  const totalW=used.reduce((q,p)=>q+p.weight,0);
  const score=used.reduce((q,p)=>q+p.score*p.weight,0)/totalW;
  const status=score>=70?"green":score>=50?"amber":"red";
  const freshCount=used.filter(p=>p.age_days===0).length;
  const staleCount=used.filter(p=>p.age_days>0).length;
  return{
    score,status,coverage:used.length,fresh_count:freshCount,stale_count:staleCount,
    pieces,signals,stale_signals:staleSignals,anchor_date:wellnessAnchorDate()
  };
}
function recoveryAdvice(engine){
  if(!engine||engine.score==null)return"Otillräcklig färsk wellness-data för en sammanvägd återhämtningsbedömning. Synka data och utgå från hur du faktiskt mår.";
  const ci=todaysCheckin();if(ci?.illness||ci?.pain>=4)return "Check-in visar sjukdomskänsla eller smärta. Ett återhämtningsvärde kan inte avgöra om träning är lämplig.";
  let text=engine.status==="green"
    ?"Återhämtningsbilden stödjer planerad träning om kroppen känns normal."
    :engine.status==="amber"
      ?"Återhämtningsbilden är blandad. Prioritera lätt träning och omvärdera kvalitetspass."
      :"Flera återhämtningssignaler är svaga. Prioritera återhämtning eller mycket lätt aktivitet.";
  if(engine.signals.length)text+=` Signal: ${engine.signals.join(", ")}.`;
  if(engine.stale_count>0)text+=` ${engine.stale_count} äldre signal${engine.stale_count===1?"":"er"} har nedviktats.`;
  return text;
}

function currentLoadState(){
  const w=latestWellness();
  if(!w)return{};
  const ctl=n(w,["ctl","fitness"]),atl=n(w,["atl","fatigue"]);
  const vo2Latest=latestMetric("vo2max"),engine=recoveryEngine();
  const metricKeys=["hrv","hrvSDNN","restingHR","sleepSecs","sleepScore","sleepQuality","avgSleepingHR","spO2","respiration","steps","readiness","stress","weight","vo2max","BodyBatteryMax","BodyBatteryMin"];
  const metricDates=Object.fromEntries(metricKeys.map(k=>{
    const m=latestMetric(k);
    return[k,m?{date:m.date,age_days:metricAgeDays(m),freshness:metricFreshnessFactor(k,m)}:null];
  }));
  return{
    date:dateOf(w),ctl,atl,form:(ctl!=null&&atl!=null)?ctl-atl:null,
    ramp_rate:n(w,["rampRate"]),
    hrv:latestMetric("hrv")?.value??null,
    hrv_sdnn:latestMetric("hrvSDNN")?.value??null,
    resting_hr:latestMetric("restingHR")?.value??null,
    sleep_hours:latestMetric("sleepSecs")?.value??null,
    sleep_score:latestMetric("sleepScore")?.value??null,
    sleep_quality:latestMetric("sleepQuality")?.value??null,
    spo2:latestMetric("spO2")?.value??null,
    respiration:latestMetric("respiration")?.value??null,
    steps:latestMetric("steps")?.value??null,
    readiness:latestMetric("readiness")?.value??null,
    stress:latestMetric("stress")?.value??null,
    avg_sleeping_hr:latestMetric("avgSleepingHR")?.value??null,
    weight:latestMetric("weight")?.value??null,
    body_battery_max:latestMetric("BodyBatteryMax")?.value??null,
    body_battery_min:latestMetric("BodyBatteryMin")?.value??null,
    vo2max:vo2Latest?vo2Latest.value:null,
    vo2max_date:vo2Latest?vo2Latest.date:null,
    metric_dates:metricDates,
    wellness_anchor_date:wellnessAnchorDate(),
    trail_recovery_score:engine.score,
    trail_recovery_status:engine.status,
    trail_engine:trailEngineAt(new Date())
  };
}
function planWeekNumber(p){
  if(p.week)return Number(p.week);
  if(!localPlan.length)return 0;
  const first=parseDate([...localPlan].sort((a,b)=>a.date.localeCompare(b.date))[0].date);
  const d=parseDate(p.date);
  return Math.floor((weekStart(d)-weekStart(first))/(7*86400000))+1;
}



function storageAvailable(){
  try{
    const x="__idre_test__";localStorage.setItem(x,"1");localStorage.removeItem(x);return true;
  }catch{return false}
}
function updateSavedKeyHint(){
  const saved=storageAvailable()?localStorage.getItem(KEY_STORE):null;
  $("savedKeyHint").textContent=saved?"API-nyckel sparad på denna enhet.":"Ingen nyckel sparad på denna enhet.";
}
function saveKeyIfRequested(){
  if(!storageAvailable())return;
  if($("rememberKey").checked && apiKey){
    localStorage.setItem(KEY_STORE,apiKey);
    localStorage.setItem(REMEMBER_STORE,"1");
  }else{
    localStorage.removeItem(KEY_STORE);
    localStorage.setItem(REMEMBER_STORE,"0");
  }
  updateSavedKeyHint();
}
function forgetSavedKey(){
  if(storageAvailable()){
    localStorage.removeItem(KEY_STORE);
    localStorage.removeItem(REMEMBER_STORE);
  }
  apiKey="";
  $("key").value="";
  $("rememberKey").checked=false;
  updateSavedKeyHint();
  msg("Sparad API-nyckel har tagits bort från denna enhet.","ok");
}

function migrateLegacySavedKey(){
  if(!storageAvailable())return;
  if(!localStorage.getItem(KEY_STORE)){
    const old=localStorage.getItem("idre2027_intervals_api_key_v1");
    if(old){
      localStorage.setItem(KEY_STORE,old);
      localStorage.setItem(REMEMBER_STORE,localStorage.getItem("idre2027_remember_key_v1")||"1");
    }
  }
}

function restoreSavedKey(){
  if(!storageAvailable()){updateSavedKeyHint();return false}
  const remember=localStorage.getItem(REMEMBER_STORE)!=="0";
  const saved=localStorage.getItem(KEY_STORE);
  $("rememberKey").checked=remember;
  if(remember && saved){
    $("key").value=saved;
    updateSavedKeyHint();
    return true;
  }
  updateSavedKeyHint();
  return false;
}
function showInstallHint(){
  const standalone=window.matchMedia && window.matchMedia("(display-mode: standalone)").matches;
  const ios=/iPhone|iPad|iPod/i.test(navigator.userAgent);
  $("installBox").classList.toggle("show",ios && !standalone);
}


function formatRefreshTime(ts){
  if(!ts)return"Ej uppdaterad";
  const d=new Date(ts);
  const today=new Date();
  const same=d.toDateString()===today.toDateString();
  return same
    ? `Uppdaterad ${d.toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"})}`
    : `Uppdaterad ${d.toLocaleDateString("sv-SE",{month:"short",day:"numeric"})} ${d.toLocaleTimeString("sv-SE",{hour:"2-digit",minute:"2-digit"})}`;
}
function updateRefreshUI(state="idle",text=null){
  const h=$("lastUpdatedHeader"),s=$("autoSyncStatus");
  const base=formatRefreshTime(lastRefreshAt);
  if(h){
    h.textContent=text||(state==="refreshing"?"Uppdaterar …":base);
    h.classList.toggle("sync-live",state==="ok");
    h.classList.toggle("sync-refreshing",state==="refreshing");
  }
  if(s){
    if(text)s.textContent=text;
    else if(state==="refreshing")s.textContent="Hämtar senaste data från Intervals.icu …";
    else if(state==="ok")s.textContent=`Automatisk synk aktiv · ${base}.`;
    else if(!$("autoRefresh")?.checked)s.textContent="Automatisk uppdatering är avstängd.";
    else s.textContent=`Automatisk synk aktiv · ${base}.`;
    s.className="notice"+(state==="ok"?" ok":state==="error"?" err":"");
  }
}
function saveRefreshTime(ts=Date.now()){
  lastRefreshAt=ts;
  try{localStorage.setItem(LAST_REFRESH_STORE,String(ts))}catch{}
  updateRefreshUI("ok");
}
function restoreRefreshSettings(){
  try{
    const ar=localStorage.getItem(AUTO_REFRESH_STORE);
    if($("autoRefresh"))$("autoRefresh").checked=ar!=="0";
    lastRefreshAt=Number(localStorage.getItem(LAST_REFRESH_STORE)||0)||0;
  }catch{
    if($("autoRefresh"))$("autoRefresh").checked=true;
  }
  updateRefreshUI(lastRefreshAt?"ok":"idle");
}
function autoRefreshEnabled(){
  return $("autoRefresh")?.checked!==false;
}
function isRefreshStale(){
  return !lastRefreshAt || (Date.now()-lastRefreshAt)>=AUTO_REFRESH_STALE_MS;
}
function scheduleAutoRefresh(){
  if(autoRefreshTimer)clearInterval(autoRefreshTimer);
  autoRefreshTimer=setInterval(()=>{
    if(document.visibilityState==="visible" && autoRefreshEnabled() && apiKey && isRefreshStale()){
      refreshData({reason:"periodic",quiet:true});
    }
  },AUTO_REFRESH_INTERVAL_MS);
}
async function refreshData({reason="manual",quiet=false}={}){
  if(refreshInFlight||publishInFlight)return false;
  if(!apiKey)return false;
  refreshInFlight=true;const keyAtStart=apiKey;
  updateRefreshUI("refreshing");
  try{
    const newest=iso(new Date()),days=Number($("days").value),oldest=ago(days-1);
    const [a,w]=await Promise.all([
      icu(`/athlete/0/activities?oldest=${oldest}&newest=${newest}`),
      icu(`/athlete/0/wellness?oldest=${oldest}&newest=${newest}`)
    ]);
    if(!Array.isArray(a.data)||!Array.isArray(w.data))throw new Error("Intervals returnerade oväntad data; tidigare värden behålls.");
    if(keyAtStart!==apiKey)return false;
    activities=a.data.filter(x=>x&&typeof x==="object"&&TrailHealth.day(dateOf(x)));
    const dated=new Map();for(const row of w.data){const d=TrailHealth.day(dateOf(row));if(!d||d<oldest||d>newest)continue;const prev=dated.get(d)||{};const merged={...prev};for(const [k,v] of Object.entries(row)){if(v!=null&&v!=="")merged[k]=k==="customFields"?{...prev.customFields,...v}:v;}dated.set(d,merged);}wellness=[...dated.values()];
    tc3LoadedWellnessDays=days;tc3InvalidateExports();
    try{
      const ap=await icu(`/athlete/0`);
      athleteProfile=ap?.data&&typeof ap.data==="object"?ap.data:{};
    }catch{
      athleteProfile={};
    }
    await hydrateGarminExecutionScores(28);
    await fetchScheduleOverview({quiet:true});
    if(keyAtStart!==apiKey)return false;
    saveRefreshTime();enableConnected(true);renderAll();
    setStatus(true,"Ansluten");
    if(!quiet){
      msg(`Uppdaterad. ${activities.length} aktiviteter och ${wellness.length} wellness-dagar hämtade.`,"ok");
      diag(`API OK · aktiviteter HTTP ${a.status} · wellness HTTP ${w.status}\nAutomatisk synk aktiv. Training Load visas enligt de värden Intervals.icu returnerar.`,"ok");
    }
    return true;
  }catch(e){
    if(keyAtStart!==apiKey)return false;
    updateRefreshUI("error",`Uppdatering misslyckades · ${formatRefreshTime(lastRefreshAt)}`);
    if(!quiet){
      if(e?.kind==="http")msg(`Intervals.icu returnerade HTTP ${e.status}.\n${e.body||""}`,"err");
      else msg(`Uppdateringen misslyckades: ${e?.message||JSON.stringify(e)}`,"err");
    }
    return false;
  }finally{
    refreshInFlight=false;
  }
}
async function maybeAutoRefresh(reason="resume"){
  if(!autoRefreshEnabled()||!apiKey||document.visibilityState!=="visible")return;
  if(isRefreshStale())await refreshData({reason,quiet:true});
  else updateRefreshUI("ok");
}

async function connect(){
  if(refreshInFlight||publishInFlight)return;
  const nextKey=$("key").value.trim();if(apiKey&&apiKey!==nextKey){msg("Koppla från den aktuella anslutningen innan du byter API-nyckel.","warn");return;}
  apiKey=nextKey;
  if(!apiKey){msg("Klistra in API-nyckeln först.","err");return}
  if(refreshInFlight)return;
  $("connect").disabled=true;hideDiag();setStatus(false,"Ansluter …");msg("Testar autentisering …");
  try{
    const newest=iso(new Date()),testOld=ago(2);
    await icu(`/athlete/0/activities?oldest=${testOld}&newest=${newest}&limit=1`);
    setStatus(true,"API godkänd");
    saveKeyIfRequested();
    const ok=await refreshData({reason:"connect",quiet:false});
    if(!ok)throw new Error("Datahämtningen misslyckades.");
    scheduleAutoRefresh();
  }catch(e){
    if(!activities.length&&!wellness.length){
      enableConnected(false);setStatus(false,"Inte ansluten");
    }
    if(e?.kind==="http")msg(`Intervals.icu returnerade HTTP ${e.status}.\n${e.body||""}`,"err");
    else if(!String(e?.message||"").includes("Datahämtningen"))msg(`Anslutningen misslyckades: ${e?.message||JSON.stringify(e)}`,"err");
  }finally{$("connect").disabled=false}
}
async function refreshAll(){
  if(!apiKey)return;
  $("refresh").disabled=true;
  try{
    const ok=await refreshData({reason:"manual",quiet:false});
    if(ok)planMsg("Data uppdaterad.","ok");
  }finally{$("refresh").disabled=false}
}
function disconnect(){
  if(publishInFlight){msg("Vänta tills publiceringen har verifierats.","warn");return;}
  tc3LoadedWellnessDays=null;tc3InvalidateExports();
  apiKey="";activities=[];wellness=[];calendarEvents=[];scheduleEvents=[];localPlan=[];importedCoachPlan=null;athleteProfile={};
  if(autoRefreshTimer){clearInterval(autoRefreshTimer);autoRefreshTimer=null;}
  if(!(storageAvailable() && localStorage.getItem(KEY_STORE)))$("key").value="";
  enableConnected(false);setStatus(false,"Inte ansluten");
  msg("Frånkopplad. En eventuell sparad API-nyckel ligger kvar på denna enhet.");
  updateRefreshUI("idle","Automatisk synk väntar på anslutning.");
  renderAll();renderPlan();renderScheduleOverview();renderCoachImport();
}
function enableConnected(on){
  ["exportData","refresh","generatePlan","fetchPlan","refreshSchedule","sendGarminTest","exportSnapshot","copyCoachPrompt","sendGarminStrengthTest","createDraftQuick"].forEach(id=>$(id).disabled=!on);
  if(!on){$("pushWeek1").disabled=true;$("pushAll4").disabled=true;$("verifyGarminTest").disabled=true;if($("verifyGarminStrengthTest"))$("verifyGarminStrengthTest").disabled=true;}
  updateManualPublishButton();
}


const PLAN_SELECTED_WEEK_STORE="trailcoach_selected_plan_week_v1";
let selectedPlanWeekStart=safeLocalGet(PLAN_SELECTED_WEEK_STORE,null);
function planWeekStarts(){
  if(!localPlan.length)return[];
  return [...new Set(localPlan.map(p=>iso(weekStart(parseDate(p.date)))))].sort();
}
function chooseDefaultPlanWeek(){
  const starts=planWeekStarts();
  if(!starts.length)return null;
  if(selectedPlanWeekStart&&starts.includes(selectedPlanWeekStart))return selectedPlanWeekStart;
  const readyStarts=[...new Set(localPlan.filter(p=>p.status==="READY").map(p=>iso(weekStart(parseDate(p.date)))))].sort();
  const todayWeek=iso(weekStart(new Date()));
  return readyStarts.find(x=>x>=todayWeek)||readyStarts[0]||starts.find(x=>x>=todayWeek)||starts[0];
}
function setSelectedPlanWeek(start){
  selectedPlanWeekStart=start||null;
  safeLocalSet(PLAN_SELECTED_WEEK_STORE,selectedPlanWeekStart);
  renderPlanWeekSelector();renderPlanCockpit();renderPlanCommandCenter();
}
function activeLocalWeekItems(){
  if(!localPlan.length)return[];
  const start=chooseDefaultPlanWeek();
  if(!start)return[];
  selectedPlanWeekStart=start;
  return localPlan.filter(p=>iso(weekStart(parseDate(p.date)))===start);
}



function organizePlanPanels(){
  const body=$("tcPlanAnalysisBody");if(!body)return;
  const candidates=[...$("planning").querySelectorAll(":scope > .grid > section")];
  const moveTitles=new Set([
    "Mål & automatisk träningsfas","Baseline för planering","Race Readiness · profil",
    "Styrkeupplägg","Planöversikt","Lägg till eget pass"
  ]);
  for(const sec of candidates){
    const title=sec.querySelector("h2")?.textContent?.trim();
    if(moveTitles.has(title)){sec.classList.add("tc-moved-panel");body.appendChild(sec);}
  }
  const c=$("tcConstraintPanel");
  if(c){c.classList.add("tc-hidden-secondary");const active=typeof constraintIsActive==="function"&&constraintIsActive();c.classList.toggle("tc-force-show",active);}
}

function renderPlanWeekSelector(){
  const sel=$("tcPlanWeekSelect");if(!sel)return;
  const starts=planWeekStarts();
  const chosen=chooseDefaultPlanWeek();
  sel.innerHTML=starts.length?starts.map((ws,i)=>{
    const end=iso(addDays(parseDate(ws),6));
    const label=`Vecka ${planWeekNumber({date:ws})||i+1} · ${ws.slice(5)}–${end.slice(5)}`;
    return `<option value="${ws}" ${ws===chosen?"selected":""}>${label}</option>`;
  }).join(""):`<option value="">Ingen lokal plan</option>`;
  sel.disabled=!starts.length;
}
function localWeekDayCards(list){
  if(!list.length)return'<div class="small">Ingen lokal plan för vald vecka.</div>';
  const start=parseDate(selectedPlanWeekStart||chooseDefaultPlanWeek());
  const dayNames=["Mån","Tis","Ons","Tor","Fre","Lör","Sön"];
  return Array.from({length:7},(_,i)=>{
    const d=iso(addDays(start,i)),items=list.filter(p=>p.date===d);
    const today=d===iso(new Date());
    return `<div class="tc-week-day ${today?"today":""}">
      <div class="tc-week-day-head"><strong>${dayNames[i]}</strong><span>${d.slice(5)}</span></div>
      ${items.length?items.map(p=>{
        const st=p.status||"READY";
        return `<div class="tc-week-item ${st.toLowerCase()}">
          <div class="tc-week-item-name">${esc(p.name)}</div>
          <div class="tc-week-item-meta">${esc(p.type)} · ${Math.round(Number(p.mins)||0)} min · ${st==="PUBLISHED"?"Publicerad":st==="READY"?"Ändrad":"Roadmap"}</div>
        </div>`;
      }).join(""):'<div class="tc-week-empty">Vilodag</div>'}
    </div>`;
  }).join("");
}
function rhythmSummaryText(){
  const p=planPreferencesFromUi();
  const gyms=["A","B","C"].slice(0,p.gym_count).map(x=>`${x} ${dayName(p.gym_days[x])}`).join(" · ")||"ingen styrka";
  const yoga=p.yoga_days.slice(0,p.yoga_count).map(d=>dayName(d)).join(" · ")||"ingen yoga";
  return `Gym ${p.gym_count}: ${gyms} · Yoga ${p.yoga_count}: ${yoga}`;
}
function constraintSummaryText(){
  const c=constraintFromUi();
  if(!constraintIsActive(c))return"Normal träning";
  const base=c.run_restriction==="no_running"?"Pausa löpning":"Undvik teknisk trail";
  const repl=c.replacement_primary==="Rowing"?"rodd":"cykel";
  return `${base}${c.until?` till ${c.until}`:""} · ${repl}`;
}
function renderPlanCockpit(){
  if(!$("tcPlanHome"))return;
  renderPlanWeekSelector();
  const list=activeLocalWeekItems();
  const published=list.length&&list.every(p=>p.status==="PUBLISHED");
  const changes=list.filter(p=>p.status!=="PUBLISHED").length;
  const mins=list.reduce((q,p)=>q+(Number(p.mins)||0),0);
  $("tcPlanCount").textContent=String(list.length);
  $("tcPlanMinutes").textContent=mins?duration(mins*60):"0 min";
  $("tcPlanChanges").textContent=String(changes);
  $("tcPlanSource").textContent=importedCoachPlan?"Coach":list.length&&list.every(p=>p.source==="Intervals")?"Intervals":"Trail Coach";
  $("tcRhythmSummary").textContent=rhythmSummaryText();
  $("tcConstraintSummary").textContent=constraintSummaryText();
  $("tcLocalWeekSchedule").innerHTML=localWeekDayCards(list);
  $("tcPlanPublish").disabled=publishInFlight||!apiKey||!list.length||published||changes===0;
  $("tcPlanStatus").textContent=published?"VERIFIERAD":changes?"UTKAST":"SYNCAD";
  $("tcPlanStatus").className=`training-status ${published?"done":changes?"candidate":"idle"}`;
}
function openAdvancedPlannerAt(selector){
  const details=$("advancedPlannerDetails");if(details)details.open=true;
  setTimeout(()=>document.querySelector(selector)?.scrollIntoView({behavior:"smooth",block:"center"}),50);
}

function renderPlanCommandCenter(){
  if(!$("planHeroTitle"))return;
  const list=activeLocalWeekItems();
  if(!list.length){
    $("planHeroTitle").textContent="Intervals är din aktiva träningsplan";
    $("planHeroText").textContent="Ingen lokal ändring väntar. Skapa ett utkast eller importera en CoachPlan när veckan behöver justeras.";
    $("planHeroBadge").textContent="SYNCAD VY";
    $("planHeroBadge").className="command-badge idle";
    $("planHeroWeek").textContent="—";$("planHeroCount").textContent="0";
    $("planHeroSource").textContent="Intervals";$("planHeroDecision").textContent="—";
    $("publishReady").disabled=true;
    return;
  }
  const dates=list.map(x=>x.date).sort(),start=dates[0],end=dates.at(-1);
  const coach=!!importedCoachPlan;
  const published=list.every(p=>p.status==="PUBLISHED");
  $("planHeroTitle").textContent=published?"Aktiv vecka publicerad":coach?"CoachPlan redo att publiceras":"Planutkast redo";
  $("planHeroText").textContent=published
    ?"Trail Coach har verifierat att passen finns i Intervals."
    :"Granska veckan nedan. Publicering skriver endast den aktiva veckan och verifierar därefter varje pass mot Intervals.";
  $("planHeroBadge").textContent=published?"VERIFIERAD":coach?"COACHPLAN":"UTKAST";
  $("planHeroBadge").className=`command-badge ${published?"published":coach?"coach":"ready"}`;
  $("planHeroWeek").textContent=`${start.slice(5)}–${end.slice(5)}`;
  $("planHeroCount").textContent=String(list.length);
  $("planHeroSource").textContent=coach?"Coach":"Trail Coach";
  $("planHeroDecision").textContent=String(importedCoachPlan?.decision||"—").toUpperCase();
  $("publishReady").disabled=publishInFlight||!apiKey||published||!list.length;
}
function renderCoachFlow(){
  if(!$("coachStep1"))return;
  const imported=!!importedCoachPlan;
  $("coachStep1").className="coach-step-v2 "+(imported?"done":"active");
  $("coachStep2").className="coach-step-v2 "+(imported?"done":"");
  $("coachStep3").className="coach-step-v2 "+(imported?"active":"");
  $("coachGoPlan").disabled=!imported;
  $("coachFlowTitle").textContent=imported
    ?`Coachbeslut: ${String(importedCoachPlan.decision||"modify").toUpperCase()}`
    :"Tre steg · ett beslut";
  $("coachFlowText").textContent=imported
    ?`${activeLocalWeekItems().length} pass är importerade som lokalt utkast. Nästa steg är att granska och publicera från Plan.`
    :"Exportera snapshot, låt ChatGPT analysera och importera CoachPlan. Publicering sker först efter din granskning.";
}

function todayWorkoutMatches(events,acts){
  const result=new Map(),usedActs=new Set();

  // Official Intervals pairing first.
  for(const e of events){
    const eid=eventId(e);
    const a=acts.find(x=>!usedActs.has(String(x.id)) && pairedEventId(x)===eid);
    if(a){
      result.set(eid,{activity:a,status:"paired",confidence:100});
      usedActs.add(String(a.id));
    }
  }

  // Conservative Trail Coach candidate only if official pair is missing.
  const candidates=[];
  for(const e of events){
    const eid=eventId(e);
    if(result.has(eid))continue;
    for(const a of acts){
      if(usedActs.has(String(a.id)))continue;
      const score=pairingCandidateScore(a,e);
      if(score>=0.65)candidates.push({e,a,score});
    }
  }
  candidates.sort((x,y)=>y.score-x.score);
  for(const c of candidates){
    const eid=eventId(c.e),aid=String(c.a.id);
    if(result.has(eid)||usedActs.has(aid))continue;
    result.set(eid,{activity:c.a,status:"candidate",confidence:Math.round(c.score*100)});
    usedActs.add(aid);
  }
  return result;
}
function executionScoreClass(v){
  if(v==null)return"";
  if(v>=80)return"training-execution-good";
  if(v>=60)return"training-execution-mid";
  return"training-execution-low";
}
function plannedTrainingSide(e){
  const mins=scheduleEventMinutes(e),pl=n(e,["icu_training_load"]);
  return `<div class="training-side">
    <div class="training-side-label">Plan</div>
    <div class="training-side-value">${esc(s(e,["name"],"Planerat pass"))}</div>
    <div class="training-side-meta">
      ${mins?`<span><strong>${mins}</strong> min</span>`:""}
      ${pl!=null?`<span>Load <strong>${Math.round(pl)}</strong></span>`:""}
      ${typeOf(e)?`<span>${esc(typeOf(e))}</span>`:""}
    </div>
  </div>`;
}
function actualTrainingSide(a,match){
  const score=garminExecutionScoreFromActivity(a);
  const rpe=n(a,["icu_rpe"]),feel=n(a,["feel"]);
  const compliance=pairedIntervalsComplianceValue(a);
  const matchText=match?.status==="paired"
    ?"Intervals-parat"
    :match?.status==="candidate"
      ?`Trolig match ${match.confidence}%`
      :"Utfört";
  return `<div class="training-side actual">
    <div class="training-side-label">Utförande · ${esc(matchText)}</div>
    <div class="training-side-value">${duration(secs(a))}${km(a)?` · ${fmt.format(km(a))} km`:""}</div>
    <div class="training-side-meta">
      ${load(a)?`<span>Intervals Load <strong>${fmt.format(load(a))}</strong></span>`:""}
      ${isStrength(a)&&n(a,["kg_lifted"])!=null?`<span>Lyft <strong>${Math.round(n(a,["kg_lifted"]))} kg</strong></span>`:""}
      ${score!=null?`<span>Execution <strong class="${executionScoreClass(score)}">${Math.round(score)}%</strong></span>`:""}
      ${rpe!=null?`<span>RPE <strong>${fmt.format(rpe)}</strong></span>`:""}
      ${feel!=null?`<span>${esc(feelLabel(feel)||`Feel ${feel}`)}</span>`:""}
      ${compliance!=null?`<span>Intervals <strong>${Math.round(compliance)}%</strong></span>`:""}
    </div>
  </div>`;
}

function renderNextUp(){
  if(!$("nextUpTitle"))return;
  const today=iso(new Date());
  const events=(scheduleEvents||[]).filter(isWorkoutEvent).sort((a,b)=>dateOf(a).localeCompare(dateOf(b)));
  const todayEvents=events.filter(e=>dateOf(e)===today);
  const todayActs=(activities||[]).filter(a=>dateOf(a)===today);
  const matches=todayWorkoutMatches(todayEvents,todayActs);

  const planBtn=$("nextUpPlanAction"),execBtn=$("nextUpExecutionAction"),openPlanBtn=$("nextUpAction");
  planBtn.style.display="none";execBtn.style.display="none";
  planBtn.dataset.eventId="";execBtn.dataset.activityId="";openPlanBtn.dataset.eventId="";
  $("todayTrainingComparison").style.display="none";
  $("todayTrainingComparison").innerHTML="";
  $("todayTrainingFollowing").style.display="none";
  $("todayTrainingFollowing").innerHTML="";

  if(todayEvents.length){
    // Prioritize an unfinished workout; otherwise show the latest/primary completed workout.
    let event=todayEvents.find(e=>!matches.has(eventId(e))) || todayEvents[0];
    let match=matches.get(eventId(event))||null;

    // If all are done, choose the one with the most substantial actual duration.
    if(todayEvents.every(e=>matches.has(eventId(e)))){
      event=[...todayEvents].sort((a,b)=>{
        const aa=matches.get(eventId(a))?.activity,bb=matches.get(eventId(b))?.activity;
        return (secs(bb)||0)-(secs(aa)||0);
      })[0];
      match=matches.get(eventId(event));
    }

    $("todayTrainingEyebrow").textContent="DAGENS TRÄNING";
    $("nextUpTitle").textContent=s(event,["name"],"Planerat pass");
    const mins=scheduleEventMinutes(event),pl=n(event,["icu_training_load"]);
    $("nextUpMeta").textContent=[mins?`${mins} min plan`:null,pl!=null?`Load ${Math.round(pl)}`:null,typeOf(event)].filter(Boolean).join(" · ");

    planBtn.style.display="";
    planBtn.dataset.eventId=eventId(event);
    openPlanBtn.textContent="Öppna Plan";
    openPlanBtn.dataset.eventId="";

    if(match?.activity){
      const a=match.activity,score=garminExecutionScoreFromActivity(a);
      $("todayTrainingStatus").textContent=match.status==="paired"?"GENOMFÖRT":`UTFÖRT · MATCH ${match.confidence}%`;
      $("todayTrainingStatus").className=`training-status ${match.status==="paired"?"done":"candidate"}`;
      $("todayTrainingComparison").style.display="grid";
      $("todayTrainingComparison").innerHTML=plannedTrainingSide(event)+actualTrainingSide(a,match);
      execBtn.style.display="";
      execBtn.dataset.activityId=String(a.id);
      $("nextUpMeta").textContent=[
        `Utfört ${duration(secs(a))}`,
        load(a)?`Load ${fmt.format(load(a))}`:null,
        score!=null?`Execution ${Math.round(score)}%`:null
      ].filter(Boolean).join(" · ");
    }else{
      $("todayTrainingStatus").textContent="PLANERAT";
      $("todayTrainingStatus").className="training-status planned";
      $("todayTrainingComparison").style.display="grid";
      $("todayTrainingComparison").innerHTML=plannedTrainingSide(event);
    }

    const remaining=todayEvents.filter(e=>eventId(e)!==eventId(event));
    if(remaining.length){
      const done=remaining.filter(e=>matches.has(eventId(e))).length;
      $("todayTrainingFollowing").style.display="";
      $("todayTrainingFollowing").textContent=`Ytterligare ${remaining.length} pass idag · ${done} genomförda. Se Plan för hela dagen.`;
    }else if(match?.activity){
      const next=events.find(e=>dateOf(e)>today);
      if(next){
        const d=dateOf(next),diff=Math.round((parseDate(d)-parseDate(today))/86400000);
        const when=diff===1?"Imorgon":d;
        $("todayTrainingFollowing").style.display="";
        $("todayTrainingFollowing").textContent=`Nästa planerade: ${when} · ${s(next,["name"],"Pass")}`;
      }
    }
    return;
  }

  // No planned workout today. Show completed unplanned work first, otherwise next future workout.
  if(todayActs.length){
    const a=[...todayActs].sort((x,y)=>(secs(y)||0)-(secs(x)||0))[0];
    $("todayTrainingEyebrow").textContent="TRÄNING IDAG";
    $("nextUpTitle").textContent=s(a,["name"],"Genomfört pass");
    $("nextUpMeta").textContent=[duration(secs(a)),km(a)?`${fmt.format(km(a))} km`:null,load(a)?`Load ${fmt.format(load(a))}`:null].filter(Boolean).join(" · ");
    $("todayTrainingStatus").textContent="GENOMFÖRT · EJ PLANERAT";
    $("todayTrainingStatus").className="training-status done";
    $("todayTrainingComparison").style.display="grid";
    $("todayTrainingComparison").innerHTML=actualTrainingSide(a,{status:"unplanned"});
    execBtn.style.display="";
    execBtn.dataset.activityId=String(a.id);
    return;
  }

  const next=events.find(e=>dateOf(e)>today);
  if(!next){
    $("todayTrainingEyebrow").textContent="NÄSTA PASS";
    $("nextUpTitle").textContent="Inget planerat pass";
    $("nextUpMeta").textContent="Intervals-kalendern innehåller inget framtida workout i den hämtade perioden.";
    $("todayTrainingStatus").textContent="—";
    $("todayTrainingStatus").className="training-status idle";
    return;
  }

  const d=dateOf(next),mins=scheduleEventMinutes(next),pl=n(next,["icu_training_load"]);
  const diff=Math.round((parseDate(d)-parseDate(today))/86400000);
  const when=diff===1?"Imorgon":d;
  $("todayTrainingEyebrow").textContent="NÄSTA PASS";
  $("nextUpTitle").textContent=s(next,["name"],"Planerat pass");
  $("nextUpMeta").textContent=[when,mins?`${mins} min`:null,pl!=null?`Load ${Math.round(pl)}`:null,typeOf(next)].filter(Boolean).join(" · ");
  $("todayTrainingStatus").textContent="KOMMANDE";
  $("todayTrainingStatus").className="training-status planned";
  planBtn.style.display="";
  planBtn.dataset.eventId=eventId(next);
  openPlanBtn.dataset.eventId=eventId(next);
}

function renderAll(){
  renderDashboard();renderCheckin();renderDashboardActivities();renderTrends();renderActivities();renderBaseline();renderGoals();renderPhaseEngine();renderRaceReadiness();renderStrengthReference();renderScheduleOverview();renderWellnessInventory();renderActivityApiInventory();renderHealthDataAudit();renderPlanCommandCenter();renderPlanCockpit();renderCoachFlow();renderNextUp();renderConstraintState();renderVo2Reference();tc3Readings();tc3RenderHealth();
}

function renderCheckin(){
  const ci=todaysCheckin();
  if(!ci){
    $("checkinSaved").textContent="Ej sparad";$("checkinSaved").className="checkin-saved";
    $("checkinImpact").textContent="Check-in påverkar Trail Recovery först när du sparar den.";
    return;
  }
  const set=(id,v)=>{if($(id))$(id).value=v==null?"":String(v)};
  set("ciEnergy",ci.energy);set("ciBody",ci.body);set("ciMotivation",ci.motivation);set("ciStress",ci.stress);set("ciPain",ci.pain??0);
  $("ciIllness").value=ci.illness?"yes":"no";$("ciNote").value=ci.note||"";
  $("checkinSaved").textContent="Sparad idag";$("checkinSaved").className="checkin-saved ok";
  const eng=recoveryEngine();
  $("checkinImpact").textContent=`Subjektiv data ingår nu i Trail Recovery${eng.score!=null?` · score ${Math.round(eng.score)}`:""}.`;
}
function saveDailyCheckin(){
  const key=iso(new Date());
  dailyCheckins[key]={
    date:key,
    energy:numericOrNull($("ciEnergy").value),
    body:numericOrNull($("ciBody").value),
    motivation:numericOrNull($("ciMotivation").value),
    stress:numericOrNull($("ciStress").value),
    pain:Math.max(0,Math.min(10,numericOrNull($("ciPain").value)??0)),
    illness:$("ciIllness").value==="yes",
    note:$("ciNote").value.trim(),
    saved_at:new Date().toISOString()
  };
  saveCheckins();renderDashboard();renderCheckin();renderPhaseEngine();renderRaceReadiness();
}
function renderGoals(){
  const box=$("raceGoalList");if(!box)return;
  const goals=[...raceGoals].sort((a,b)=>(a.date||"9999").localeCompare(b.date||"9999"));
  box.innerHTML=goals.length?goals.map(g=>{
    const days=daysToDate(g.date);
    const meta=[
      g.date||"utan datum",
      days!=null&&days>=0?`${days} dagar kvar`:days!=null?`${Math.abs(days)} dagar sedan`:null,
      g.distance_km?`${g.distance_km} km`:null,
      g.elevation_m?`${g.elevation_m} hm`:null,
      g.technical?`teknisk ${g.technical}`:null
    ].filter(Boolean).join(" · ");
    return `<div class="race-goal">
      <div class="goal-priority ${esc(g.priority||"C")}">${esc(g.priority||"C")}</div>
      <div><div class="race-goal-name">${esc(g.name||"Mål")}</div><div class="race-goal-meta">${esc(meta)}</div>${g.note?`<div class="race-goal-meta">${esc(g.note)}</div>`:""}</div>
      <div class="race-goal-actions"><button class="secondary" data-goal-edit="${esc(g.id)}">Redigera</button><button class="danger" data-goal-remove="${esc(g.id)}">Ta bort</button></div>
    </div>`;
  }).join(""):'<div class="small">Inga mål ännu.</div>';
  box.querySelectorAll("[data-goal-remove]").forEach(b=>b.addEventListener("click",()=>{
    raceGoals=raceGoals.filter(g=>g.id!==b.dataset.goalRemove);
    if(!raceGoals.length)raceGoals=defaultGoals();
    saveGoals();renderGoals();renderPhaseEngine();renderRaceReadiness();
  }));
  box.querySelectorAll("[data-goal-edit]").forEach(b=>b.addEventListener("click",()=>{
    const g=raceGoals.find(x=>x.id===b.dataset.goalEdit);if(!g)return;
    $("goalName").value=g.name||"";$("goalDate").value=g.date||"";$("goalPriority").value=g.priority||"C";
    $("goalDistance").value=g.distance_km??"";$("goalElevation").value=g.elevation_m??"";$("goalTechnical").value=g.technical||"medium";
    $("goalTargetTime").value=g.target_time||"";$("goalNote").value=g.note||"";
    raceGoals=raceGoals.filter(x=>x.id!==g.id);saveGoals();renderGoals();renderPhaseEngine();renderRaceReadiness();
    document.querySelector(".goal-editor")?.setAttribute("open","");
  }));
}
function addGoal(){
  const name=$("goalName").value.trim(),date=$("goalDate").value;
  if(!name||!date){planMsg("Målet behöver namn och datum.","warn");return}
  raceGoals.push({
    id:`goal-${Date.now()}`,name,date,priority:$("goalPriority").value,
    distance_km:numericOrNull($("goalDistance").value),
    elevation_m:numericOrNull($("goalElevation").value),
    technical:$("goalTechnical").value,
    target_time:$("goalTargetTime").value.trim(),
    note:$("goalNote").value.trim()
  });
  saveGoals();
  ["goalName","goalDate","goalDistance","goalElevation","goalTargetTime","goalNote"].forEach(id=>$(id).value="");
  renderGoals();renderPhaseEngine();renderRaceReadiness();
}

function renderStrengthReference(){
  const mode=$("strengthMode")?.value||"home";
  if(!$("strengthReference"))return;
  $("strengthReference").innerHTML=mode==="gym"
    ? `<b>Fullt gym · flexibel veckorytm</b><br>${esc(strengthScheduleLabel())}<br><br><b>A:</b> knäböj/RDL/unilateralt/vad/rodd/Pallof.<br><b>B:</b> marklyft/step-up/lårcurl/vad/press/carry.<br><b>C:</b> överkropp + bål/stabilitet (latsdrag, lutande press, rodd, axelpress, face pull, Pallof/carry).<br><span class="strength-garmin-ready">✓ A/B/C genereras som Garmin-steg med LAP-styrning</span><br>RPE 6–7 · lämna 2–4 reps i reserv.`
    : `<b>Hemgym · flexibel veckorytm</b><br>${esc(strengthScheduleLabel())}<br>A/B/C anpassas till tillgänglig utrustning.<br><span class="strength-garmin-ready">✓ A/B/C genereras som Garmin-steg</span>`;
}

function renderPhaseEngine(){
  const e=phaseEngine();
  $("phaseName").textContent=phaseLabel(e.suggested_phase);
  $("phaseBadge").textContent=e.suggested_phase==="recovery"?"TEMP RECOVERY":"AUTO";
  $("phaseBadge").className=`phase-badge ${e.suggested_phase}`;
  $("phaseDays").textContent=e.days==null?"—":e.days;
  $("phaseConfidence").textContent=`${e.confidence}%`;
  $("phaseNext").textContent=e.next_phase?phaseLabel(e.next_phase):"—";
  $("phaseReason").textContent=e.reason+(e.next_phase_date?` · nästa fas ungefär ${e.next_phase_date}`:"");
}
function renderRaceReadiness(){
  const box=$("raceReadinessBars");if(!box)return;
  const p=raceReadinessProfile();
  $("readinessGoalName").textContent=p.goal?p.goal.name:"Inget A/B-lopp";
  box.innerHTML=p.dimensions.map(x=>`<div class="readiness-row">
    <div class="readiness-label">${esc(x.label)}</div>
    <div class="readiness-track"><div class="readiness-fill" style="width:${Math.round(clamp(x.score))}%"></div></div>
    <div class="readiness-value">${Math.round(clamp(x.score))}</div>
  </div>`).join("");
  const weakest=[...p.dimensions].sort((a,b)=>a.score-b.score).slice(0,2).map(x=>x.label.toLowerCase()).join(" och ");
  $("raceReadinessNote").textContent=`Profil ${Math.round(p.overall)}/100 · aktuell fas ${phaseLabel(p.phase)}. Störst utvecklingsbehov just nu: ${weakest}. Långpassmål för fasen ≈ ${p.long_target_min} min; riktvärde vertikal träning ≈ ${Math.round(p.target_weekly_elevation_m)} hm/vecka.`;
}
const ACTIVITY_API_FIELDS=[
  ["icu_rpe","Garmin/Intervals RPE"],["feel","Garmin/Intervals Feel"],["ExecutionScore","Garmin Execution Score (FIT 185)"],["compliance","Intervals plan-compliance (requires pair)"],
  ["session_rpe","Session RPE"],["decoupling","Decoupling"],["icu_intensity","Intensity"],
  ["icu_variability_index","Variability index"],["average_stride","Stride length"],
  ["icu_efficiency_factor","Efficiency factor"],["hr_load","HR load"],["pace_load","Pace load"],
  ["power_load","Power load"],["source","Source"],["device_name","Device"]
];
function renderActivityApiInventory(){
  const box=$("activityApiInventory");if(!box)return;
  const arr=recentActivities(28);
  box.innerHTML=ACTIVITY_API_FIELDS.map(([key,label])=>{
    const count=arr.filter(a=>a&&a[key]!=null).length;
    return `<div class="wellness-field-card">
      <div class="wellness-field-top"><div class="wellness-field-name">${esc(label)}</div><div class="wellness-field-status ${count?"ok":""}">${count?"Tillgänglig":"Ej i summary"}</div></div>
      <div class="wellness-field-meta">${count?`${count}/${arr.length} aktiviteter · API-fält ${esc(key)}`:`Kan fortfarande finnas i GET /activity/{id} · ${esc(key)}`}</div>
    </div>`;
  }).join("");
}


function renderHealthDataAudit(){
  const box=$("healthDataDiagnostics");
  if(!box)return;
  const diagItems=healthDataDiagnostics();
  box.innerHTML=diagItems.map(x=>`<div class="wellness-field-card">
    <div class="wellness-field-top">
      <div class="wellness-field-name">${esc(x.label)}</div>
      <div class="wellness-field-status ${x.status==="available"?"ok":x.status==="upstream"?"warn":""}">${esc(auditStatusLabel(x.status))}</div>
    </div>
    <div class="wellness-field-meta">${esc(x.detail)}</div>
  </div>`).join("");

  const raw=$("rawWellnessAudit");
  if(raw){
    const items=rawWellnessAudit(28);
    raw.innerHTML=items.length?items.map(x=>{
      const known=INTERVALS_WELLNESS_STANDARD[x.key]||WELLNESS_METRICS[x.key]?.label;
      return `<div class="wellness-field-card">
        <div class="wellness-field-top">
          <div class="wellness-field-name">${esc(known||x.key)}</div>
          <div class="wellness-field-status ${known?"ok":""}">${x.kind==="custom"?"Custom":x.kind==="unknown"?"Nytt/okänt":"Standard"}</div>
        </div>
        <div class="wellness-field-meta">API: ${esc(x.kind==="custom"?`customFields.${x.key}`:x.key)} · ${x.count}/28 dagar · senaste ${esc(x.last_date||"—")} · värde ${esc(String(x.last_value))}</div>
      </div>`;
    }).join(""):'<div class="small">Inga populära råfält hittades.</div>';
  }

  const act=$("activityCustomAudit");
  if(act){
    const items=activityCustomFieldAudit(28);
    act.innerHTML=items.length?items.map(x=>`<div class="wellness-field-card">
      <div class="wellness-field-top">
        <div class="wellness-field-name">${esc(x.key)}</div>
        <div class="wellness-field-status ok">Custom activity</div>
      </div>
      <div class="wellness-field-meta">${x.count} aktiviteter · senaste ${esc(x.last_date||"—")} · ${esc(String(x.last_value))}</div>
    </div>`).join(""):'<div class="small">Inga scalar customFields hittades i aktiviteter senaste 28 dagarna.</div>';
  }

  const selected=Array.isArray(athleteProfile?.icu_wellness_keys)?athleteProfile.icu_wellness_keys:[];
  $("wellnessSelectedFields").textContent=selected.length
    ?`Intervals icu_wellness_keys: ${selected.join(", ")}`
    :"Athlete-endpointen gav inga icu_wellness_keys. Råfältsauditen ovan är fortfarande aktiv.";
}


function dateAtOffset(daysAgo=0){
  const d=new Date();d.setHours(12,0,0,0);d.setDate(d.getDate()-daysAgo);return d;
}
function activityWindow(endDate,days){
  const end=iso(endDate),start=iso(addDays(endDate,-(days-1)));
  return activities.filter(a=>dateOf(a)>=start&&dateOf(a)<=end);
}
function wellnessWindow(endDate,days){
  const end=iso(endDate),start=iso(addDays(endDate,-(days-1)));
  return wellness.filter(w=>dateOf(w)>=start&&dateOf(w)<=end);
}
function metricAverageAt(key,days,endDate){
  const vals=[];
  for(const row of wellnessWindow(endDate,days)){
    const v=wellnessMetricValue(row,key);
    if(v!=null&&Number.isFinite(Number(v)))vals.push(Number(v));
  }
  return vals.length?vals.reduce((a,b)=>a+b,0)/vals.length:null;
}
function latestMetricAt(key,endDate,lookback=5){
  const rows=wellnessWindow(endDate,lookback).sort((a,b)=>dateOf(b).localeCompare(dateOf(a)));
  for(const row of rows){
    const v=wellnessMetricValue(row,key);
    if(v!=null)return{value:Number(v),date:dateOf(row)};
  }
  return null;
}
function linearClamp(value,low,high,lowScore=0,highScore=100){
  if(value==null||!Number.isFinite(Number(value)))return null;
  if(high===low)return highScore;
  const t=Math.max(0,Math.min(1,(Number(value)-low)/(high-low)));
  return lowScore+t*(highScore-lowScore);
}
function historicalRecoveryAt(endDate){
  const h=latestMetricAt("hrv",endDate),r=latestMetricAt("restingHR",endDate),
        sl=latestMetricAt("sleepSecs",endDate),ss=latestMetricAt("sleepScore",endDate);
  const h28=metricAverageAt("hrv",28,endDate),r28=metricAverageAt("restingHR",28,endDate);
  const pieces=[];
  if(h&&h28)pieces.push({v:linearClamp(h.value/h28,.80,1.15,25,100),w:3});
  if(r&&r28)pieces.push({v:linearClamp(r.value-r28,7,-5,25,100),w:2.5});
  if(sl)pieces.push({v:linearClamp(sl.value,5.5,8.5,30,100),w:2});
  if(ss)pieces.push({v:linearClamp(ss.value,55,95,30,100),w:1.5});
  if(!pieces.length)return null;
  return pieces.reduce((q,x)=>q+x.v*x.w,0)/pieces.reduce((q,x)=>q+x.w,0);
}
function aerobicForTrail(a){
  const f=sportFamily(typeOf(a));
  return f==="run"||f==="ski"||f==="hike";
}
function aerobicBaseWeight(a){
  const f=sportFamily(typeOf(a));
  if(f==="run"||f==="ski"||f==="hike")return 1;
  // Rowing/cycling can preserve central aerobic work during an injury, but are less trail-specific.
  if(f==="row"||f==="ride")return .85;
  return 0;
}
function trailEngineAt(endDate){
  const a28=activityWindow(endDate,28),a42=activityWindow(endDate,42);
  const aero=a28.filter(aerobicForTrail);
  const baseAero=a28.filter(a=>aerobicBaseWeight(a)>0);
  const weeklyAerobicMinutes=baseAero.reduce((q,a)=>q+(secs(a)/60)*aerobicBaseWeight(a),0)/4;
  const base=linearClamp(weeklyAerobicMinutes,120,330,35,100);

  // Durability remains trail-specific: row/bike do not inflate long-trail durability.
  const longCandidates=aero.filter(a=>secs(a)>=45*60);
  const longest=longCandidates.length?Math.max(...longCandidates.map(a=>secs(a)/60)):0;
  const longScore=linearClamp(longest,45,100,35,100);
  const decVals=a42.filter(a=>sportFamily(typeOf(a))==="run"&&secs(a)>=50*60)
    .map(a=>Math.abs(n(a,["decoupling"]))).filter(v=>v!=null&&Number.isFinite(v)&&v<=40);
  const medDec=median(decVals);
  const driftScore=medDec==null?65:linearClamp(medDec,15,3,30,100);
  const durability=.62*longScore+.38*driftScore;

  const activeDays=new Set(baseAero.map(a=>dateOf(a))).size;
  const freqScore=linearClamp(activeDays,6,16,35,100);
  const endMonday=weekStart(endDate),weekMins=[];
  for(let i=0;i<4;i++){
    const ws=addDays(endMonday,-7*i),we=addDays(ws,6);
    const list=baseAero.filter(a=>dateOf(a)>=iso(ws)&&dateOf(a)<=iso(we));
    weekMins.push(list.reduce((q,a)=>q+(secs(a)/60)*aerobicBaseWeight(a),0));
  }
  const mean=weekMins.reduce((a,b)=>a+b,0)/Math.max(1,weekMins.length);
  const sd=Math.sqrt(weekMins.reduce((q,x)=>q+(x-mean)*(x-mean),0)/Math.max(1,weekMins.length));
  const cv=mean>0?sd/mean:1;
  const stability=linearClamp(cv,.75,.20,35,100);
  const consistency=.65*freqScore+.35*stability;

  const recovery=historicalRecoveryAt(endDate) ?? 65;

  const h28=metricAverageAt("hrv",28,endDate),h90=metricAverageAt("hrv",90,endDate);
  const r28=metricAverageAt("restingHR",28,endDate),r90=metricAverageAt("restingHR",90,endDate);
  const hScore=(h28&&h90)?linearClamp(h28/h90,.90,1.10,40,100):65;
  const rScore=(r28&&r90)?linearClamp(r28-r90,4,-4,40,100):65;
  const physiology=.55*hScore+.45*rScore;

  const score=.26*base+.28*durability+.20*consistency+.16*recovery+.10*physiology;
  const garminVo2=latestMetricAt("vo2max",endDate,30)?.value??null;
  return{
    score:Math.round(Math.max(0,Math.min(100,score))),
    components:{
      aerobic_base:Math.round(base),
      durability:Math.round(durability),
      consistency:Math.round(consistency),
      recovery:Math.round(recovery),
      physiology_trend:Math.round(physiology)
    },
    inputs:{
      weekly_aerobic_minutes:Math.round(weeklyAerobicMinutes),
      longest_aerobic_min:Math.round(longest),
      median_run_decoupling_percent:medDec==null?null:Number(medDec.toFixed(1)),
      aerobic_active_days_28d:activeDays,
      cross_training_note:"Rowing/Ride count 85% toward aerobic base/consistency, not durability",
      garmin_vo2max:garminVo2
    },
    note:"Trail Engine är Trail Coach egen 0–100-heuristik för hållbar aerob kapacitet. Den är inte VO₂max i ml/kg/min och är inte medicinskt validerad."
  };
}
function trailEngineLabel(score){
  if(score==null)return"DATA";
  if(score>=85)return"STARK";
  if(score>=70)return"STABIL";
  if(score>=55)return"BYGGER";
  return"FÖRSIKTIG";
}

function trailEngineDailySeries(days=28){
  const out=[];
  for(let ago=days-1;ago>=0;ago--){
    const d=dateAtOffset(ago);
    const x=trailEngineAt(d);
    if(x&&Number.isFinite(x.score))out.push({
      date:iso(d),
      score:x.score,
      recovery:x.components.recovery,
      durability:x.components.durability,
      aerobic_base:x.components.aerobic_base,
      consistency:x.components.consistency
    });
  }
  return out;
}
function trailEngineWeeklySeries(weeks=8){
  const out=[];
  for(let ago=(weeks-1)*7;ago>=0;ago-=7){
    const d=dateAtOffset(ago);
    const x=trailEngineAt(d);
    if(x&&Number.isFinite(x.score))out.push({
      date:iso(d),
      score:x.score,
      recovery:x.components.recovery,
      durability:x.components.durability,
      aerobic_base:x.components.aerobic_base,
      consistency:x.components.consistency
    });
  }
  return out;
}
function prepCanvas(canvas,cssHeight){
  if(!canvas)return null;
  const rect=canvas.getBoundingClientRect();
  // A canvas inside display:none has width 0. Drawing it at 10px and then
  // stretching it to full width on iOS caused the blurred/streaked chart bug.
  if(!rect.width || rect.width<80)return null;
  const dpr=Math.max(1,Math.min(3,window.devicePixelRatio||1));
  const w=Math.round(rect.width);
  const h=Math.round(cssHeight||Math.max(10,rect.height));
  canvas.width=Math.round(w*dpr);
  canvas.height=Math.round(h*dpr);
  canvas.style.height=h+"px";
  const ctx=canvas.getContext("2d");
  ctx.setTransform(dpr,0,0,dpr,0,0);
  return{ctx,w,h};
}
function cssColor(name,fallback){
  const v=getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v||fallback;
}
function drawMiniSparkline(canvas,data,key="score"){
  const c=prepCanvas(canvas,30);if(!c||!data.length)return;
  const {ctx,w,h}=c;
  ctx.clearRect(0,0,w,h);
  const vals=data.map(x=>Number(x[key])).filter(Number.isFinite);
  if(vals.length<2)return;
  let lo=Math.min(...vals),hi=Math.max(...vals);
  if(hi-lo<6){const mid=(hi+lo)/2;lo=mid-3;hi=mid+3}
  const pad=2;
  const px=i=>pad+(w-2*pad)*(i/(data.length-1));
  const py=v=>h-pad-(h-2*pad)*((v-lo)/(hi-lo));
  ctx.beginPath();
  data.forEach((x,i)=>{
    const y=py(Number(x[key]));
    if(i===0)ctx.moveTo(px(i),y);else ctx.lineTo(px(i),y);
  });
  ctx.strokeStyle=cssColor("--good","#5ee6a8");
  ctx.lineWidth=1.6;
  ctx.lineJoin="round";ctx.lineCap="round";
  ctx.stroke();
  const last=data.at(-1);
  ctx.beginPath();ctx.arc(px(data.length-1),py(Number(last[key])),2.4,0,Math.PI*2);
  ctx.fillStyle=cssColor("--good","#5ee6a8");ctx.fill();
}

function engineSvgPolyline(data,key,minV,maxV,w=900,h=220,pad={l:50,r:20,t:15,b:35}){
  if(!data?.length)return"";
  const x=i=>pad.l+(w-pad.l-pad.r)*(i/Math.max(1,data.length-1));
  const y=v=>pad.t+(h-pad.t-pad.b)*(1-(Number(v)-minV)/(maxV-minV));
  return data.map((d,i)=>`${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(" ");
}
function renderEngineSvg(svg,data,{support=false,height=220}={}){
  if(!svg||!data?.length)return;
  const w=900,h=height;
  const vals=data.flatMap(d=>support?[Number(d.score),Number(d.recovery),Number(d.durability)]:[Number(d.score)]).filter(Number.isFinite);
  let lo=Math.max(0,Math.floor((Math.min(...vals)-5)/5)*5),hi=Math.min(100,Math.ceil((Math.max(...vals)+5)/5)*5);
  if(hi-lo<20){const mid=(hi+lo)/2;lo=Math.max(0,Math.floor((mid-10)/5)*5);hi=Math.min(100,Math.ceil((mid+10)/5)*5)}
  const ticks=[lo,Math.round((lo+hi)/2),hi],pad={l:50,r:20,t:15,b:35};
  const y=v=>pad.t+(h-pad.t-pad.b)*(1-(v-lo)/(hi-lo));
  const x=i=>pad.l+(w-pad.l-pad.r)*(i/Math.max(1,data.length-1));
  let parts=ticks.map(v=>`<line class="tc-engine-grid" x1="${pad.l}" y1="${y(v)}" x2="${w-pad.r}" y2="${y(v)}"/><text class="tc-engine-axis-label" x="4" y="${y(v)+7}">${v}</text>`).join("");
  if(support){
    parts+=`<polyline class="tc-engine-recovery" points="${engineSvgPolyline(data,"recovery",lo,hi,w,h,pad)}"/>`;
    parts+=`<polyline class="tc-engine-durability" points="${engineSvgPolyline(data,"durability",lo,hi,w,h,pad)}"/>`;
  }
  parts+=`<polyline class="tc-engine-line" points="${engineSvgPolyline(data,"score",lo,hi,w,h,pad)}"/>`;
  parts+=data.map((d,i)=>`<circle class="tc-engine-dot" cx="${x(i)}" cy="${y(d.score)}" r="4"/>`).join("");
  parts+=data.map((d,i)=>(i===0||i===data.length-1||i%2===1)?`<text class="tc-engine-axis-label" x="${Math.max(0,x(i)-24)}" y="${h-7}">${d.date.slice(5)}</text>`:"").join("");
  svg.setAttribute("viewBox",`0 0 ${w} ${h}`);svg.innerHTML=parts;
}

function drawTodayTrailEngineChart(){
  const svg=$("todayTrailEngineChart");if(!svg)return;
  const data=trailEngineWeeklySeries(8);if(data.length<2){svg.innerHTML="";return;}
  renderEngineSvg(svg,data,{support:false,height:180});
  const first=data[0],last=data.at(-1),delta=last.score-first.score;
  $("todayTrailEngineDelta").textContent=`${delta>=0?"+":""}${delta} · 8v`;
  $("todayTrailEngineDelta").className=`training-status ${delta>1?"done":delta<-1?"candidate":"idle"}`;
  $("todayTrailEngineChartNote").textContent=`Nu ${last.score} · 8 veckor sedan ${first.score}. SVG-graf med veckopunkter.`;
}

function drawTrailEngineChart(){
  const svg=$("trailEngineChart");if(!svg)return;
  const data=trailEngineWeeklySeries(8);if(data.length<2){svg.innerHTML="";return;}
  renderEngineSvg(svg,data,{support:true,height:240});
  const first=data[0],last=data.at(-1),delta=last.score-first.score;
  $("trailEngine8wDelta").textContent=`${delta>=0?"+":""}${delta} · 8v`;
  $("trailEngine8wDelta").className=`training-status ${delta>1?"done":delta<-1?"candidate":"idle"}`;
  $("trailEngineChartNote").textContent=`Nu ${last.score}. För 8 veckor sedan ${first.score}. Durability ${last.durability}, återhämtning ${last.recovery}.`;
}

function renderTrailEngine(){
  if(!$("trailEngine"))return;
  const current=trailEngineAt(new Date()),past=trailEngineAt(dateAtOffset(28));
  const delta=(current&&past)?current.score-past.score:null;
  $("trailEngine").textContent=current?.score??"—";
  if($("trailEngineMiniDelta")){
    $("trailEngineMiniDelta").textContent=delta==null?"—":`${delta>=0?"+":""}${delta} på 28 dagar`;
    $("trailEngineMiniDelta").className=`trail-engine-mini-delta ${delta>1?"up":delta<-1?"down":""}`;
  }
  const gv=current?.inputs?.garmin_vo2max;
  $("trailEngineSub").textContent=current?`0–100 · Garmin VO₂max ${gv!=null?fmt.format(gv):"—"}`:"hållbar aerob kapacitet";

  if($("trailEngineTrendScore")){
    $("trailEngineTrendScore").textContent=current?.score??"—";
    $("trailEngineDelta28").textContent=delta==null?"—":`${delta>=0?"+":""}${delta}`;
    $("trailEngineDelta28").className=`trail-engine-delta ${delta>1?"training-execution-good":delta<-1?"training-execution-low":""}`;
    $("trailEngineBadge").textContent=trailEngineLabel(current?.score);
    $("trailEngineBadge").className=`training-status ${current?.score>=70?"done":current?.score>=55?"candidate":"idle"}`;
    const comps=[
      ["Aerob bas",current?.components?.aerobic_base],
      ["Durability",current?.components?.durability],
      ["Kontinuitet",current?.components?.consistency],
      ["Återhämtning",current?.components?.recovery],
      ["Fysiologisk trend",current?.components?.physiology_trend]
    ];
    $("trailEngineComponents").innerHTML=comps.map(([label,v])=>`<div class="trail-engine-component">
      <div class="trail-engine-component-label">${esc(label)}</div>
      <div class="trail-engine-component-track"><div class="trail-engine-component-fill" style="width:${Math.max(0,Math.min(100,v??0))}%"></div></div>
      <div class="trail-engine-component-value">${v??"—"}</div>
    </div>`).join("");
    const i=current?.inputs||{};
    $("trailEngineNote").textContent=current
      ? `Bygger på ${i.weekly_aerobic_minutes} aerobmin/vecka, längsta aeroba pass ${i.longest_aerobic_min} min${i.median_run_decoupling_percent!=null?`, median decoupling ${i.median_run_decoupling_percent}%`:""}, ${i.aerobic_active_days_28d} aktiva aerobdagar/28d samt HRV, vilopuls och sömn. Garmin VO₂max visas separat och ingår inte i Trail Engine-poängen.`
      :"Otillräcklig data.";
  }
}

function renderDashboard(){
  const w=latestWellness();
  const ctl=w?n(w,["ctl","fitness"]):null,atl=w?n(w,["atl","fatigue"]):null;
  const form=(ctl!=null&&atl!=null)?ctl-atl:(w?n(w,["form","tsb"]):null);
  $("fitness").textContent=ctl==null?"—":fmt.format(ctl);
  $("fatigue").textContent=atl==null?"—":fmt.format(atl);
  $("form").textContent=form==null?"—":fmt.format(form);
  renderTrailEngine();
  drawTodayTrailEngineChart();
  const healthMap=[
    ["hrv","hrv","hrvBase"],["restingHR","rhr","rhrBase"],["sleepSecs","sleep","sleepBase"],
    ["sleepScore","sleepScoreToday","sleepScoreBase"],["spO2","spo2Today","spo2Base"],
    ["respiration","respToday","respBase"],["steps","stepsToday","stepsBase"],["readiness","readiness","readinessBase"]
  ];
  for(const [key,valueId,baseId] of healthMap){
    const latest=latestMetric(key),avg28=metricAverage(key,28);
    $(valueId).textContent=latest?metricFormat(key,latest.value):"—";
    const freshness=latest?metricFreshnessLabel(latest):"data saknas";
    $(baseId).textContent=avg28!=null?`28d ${metricFormat(key,avg28)} · ${freshness}`:freshness;
    const card=document.querySelector(`.health-metric[data-health="${key}"]`);
    if(card){
      card.classList.toggle("missing",!latest);
      card.classList.toggle("stale",!!latest && metricAgeDays(latest)>0);
    }
  }
  const engine=recoveryEngine();
  $("trailRecovery").textContent=engine.score==null?"—":Math.round(engine.score);
  $("recoveryBadge").textContent=engine.status==="unknown"?"DATA":engine.status;
  $("recoveryBadge").className=`recovery-badge ${engine.status==="unknown"?"":engine.status}`;
  $("recoveryCoverage").textContent=engine.score==null?"för få färska signaler":`${engine.fresh_count} färska${engine.stale_count?` + ${engine.stale_count} äldre`:""} signaler`;

  const a28=recentActivities(28),r28=a28.filter(isRun);
  const rkm=r28.reduce((q,a)=>q+km(a),0),rhrs=r28.reduce((q,a)=>q+secs(a),0)/3600;
  const re=r28.reduce((q,a)=>q+elevation(a),0),longest=[...r28].sort((a,b)=>secs(b)-secs(a))[0];
  $("runKm28").textContent=fmt.format(rkm);
  $("runHours28").textContent=fmt.format(rhrs);
  $("elev28").textContent=Math.round(re).toLocaleString("sv-SE");
  $("longest28").textContent=longest?`${Math.round(secs(longest)/60)} min`:"—";
  $("sessions28").textContent=a28.length;
  $("totalHours28").textContent=fmt.format(a28.reduce((q,a)=>q+secs(a),0)/3600);
  $("strength28").textContent=a28.filter(isStrength).length;
  $("strengthKg28").textContent=Math.round(strengthVolumeSummary(28).total_volume_kg||0).toLocaleString("sv-SE");
  $("yoga28").textContent=a28.filter(isYoga).length;
  $("load28").textContent=Math.round(a28.reduce((q,a)=>q+load(a),0)).toLocaleString("sv-SE");

  let advice=recoveryAdvice(engine);
  const hrvNow=latestMetric("hrv"),rhrNow=latestMetric("restingHR");
  if(hrvNow&&rhrNow)advice+=` HRV ${metricFormat("hrv",hrvNow.value)} och vilopuls ${metricFormat("restingHR",rhrNow.value)}.`;
  $("coachToday").textContent=advice;
  drawFitnessChart();
}
function renderTrends(){
  drawWeeklyChart();drawRecoveryChart();renderTrailEngine();drawTrailEngineChart();drawVO2Chart();renderFeedbackTrends();renderHealthTrends();renderZones();renderSportMix();renderFocus();
}
function weekStart(d){
  const x=new Date(d);x.setHours(12,0,0,0);const day=x.getDay(),diff=(day+6)%7;x.setDate(x.getDate()-diff);return x;
}
function weeklyData(count=8){
  const start=weekStart(new Date()),weeks=[];
  for(let i=count-1;i>=0;i--){
    const ws=addDays(start,-7*i),we=addDays(ws,6);
    const list=activities.filter(a=>{const d=parseDate(dateOf(a));return d&&d>=ws&&d<=we});
    const runs=list.filter(isRun);
    weeks.push({
      start:iso(ws),label:`${String(ws.getDate()).padStart(2,"0")}/${String(ws.getMonth()+1).padStart(2,"0")}`,
      runKm:runs.reduce((q,a)=>q+km(a),0),
      runMin:runs.reduce((q,a)=>q+secs(a),0)/60,
      elev:runs.reduce((q,a)=>q+elevation(a),0),
      longKm:runs.length?Math.max(...runs.map(km)):0,
      longMin:runs.length?Math.max(...runs.map(a=>secs(a)/60)):0,
      totalHours:list.reduce((q,a)=>q+secs(a),0)/3600,
      load:list.reduce((q,a)=>q+load(a),0)
    });
  }
  return weeks;
}
function drawFitnessChart(){
  const svg=$("fitnessChart");
  const data=[...wellness].sort((a,b)=>dateOf(a).localeCompare(dateOf(b))).slice(-56).map(w=>{
    const c=n(w,["ctl","fitness"]),a=n(w,["atl","fatigue"]);return{c,a,f:c!=null&&a!=null?c-a:n(w,["form","tsb"])};
  });
  drawLines(svg,data,[["c","#8fc7ff",3],["a","#f4c95d",2.5],["f","#73e2a7",2]]);
}
function drawWeeklyChart(){
  const svg=$("weeklyChart"),wd=weeklyData(8).map(w=>({km:w.runKm,long:w.longKm}));
  drawLines(svg,wd,[["km","#8fc7ff",3],["long","#73e2a7",2.5]],true);
  const cards=weeklyData(4).map((w,i)=>`<div class="weekcard"><div class="weektitle">Vecka ${i+1} · ${esc(w.label)}</div><div class="weekstat">${fmt.format(w.runKm)} km löpning<br>${Math.round(w.runMin)} min löpning<br>${Math.round(w.elev)} hm<br>Längsta ${Math.round(w.longMin)} min</div></div>`).join("");
  $("weekCards").innerHTML=cards;
}
function drawRecoveryChart(){
  const svg=$("recoveryChart");
  const d=tc3History(28).daily.map(w=>({hrv:w.values.hrv_rmssd,rhr:w.values.resting_hr}));
  drawLines(svg,d,[["hrv","#8fc7ff",3],["rhr","#f4c95d",2.5]],true);
}
function drawLines(svg,data,series,zeroFloor=false){
  const vals=data.flatMap(d=>series.map(x=>d[x[0]])).filter(v=>v!=null&&Number.isFinite(v));
  if(data.length<2||!vals.length){svg.innerHTML='<text x="20" y="115" fill="#8e9aa5" font-size="14">Ingen data att rita.</text>';return}
  const W=900,H=230,P=20;let mn=zeroFloor?0:Math.min(...vals),mx=Math.max(...vals);
  if(mn===mx){mn-=1;mx+=1}
  const X=i=>P+i*(W-2*P)/(data.length-1),Y=v=>H-P-(v-mn)*(H-2*P)/(mx-mn);
  const grid=[0,.25,.5,.75,1].map(t=>{const y=P+t*(H-2*P),v=mx-t*(mx-mn);return `<line x1="${P}" y1="${y}" x2="${W-P}" y2="${y}" stroke="#27313a" stroke-width="1"/><text x="${P+3}" y="${y-4}" fill="#65717c" font-size="10">${Math.round(v)}</text>`}).join("");
  svg.innerHTML=grid+series.map(([k,c,w])=>{return TrailHealth.segments(data.map(d=>d[k])).map(seg=>seg.length===1?`<circle cx="${X(seg[0].i)}" cy="${Y(seg[0].v)}" r="3" fill="${c}"/>`:`<polyline fill="none" stroke="${c}" stroke-width="${w}" points="${seg.map(p=>[X(p.i),Y(p.v)].join(",")).join(" ")}" vector-effect="non-scaling-stroke"/>`).join("")}).join("");
}


function externalVo2RefFromUi(){
  const source=$("externalVo2Source")?.value||"",raw=Number($("externalVo2Value")?.value);
  return{source,value:source&&Number.isFinite(raw)&&raw>=20&&raw<=80?raw:null};
}
function saveExternalVo2Ref(){const ref=externalVo2RefFromUi();safeLocalSet(VO2_REF_STORE,ref);renderVo2Reference()}
function restoreExternalVo2Ref(){
  const ref=safeLocalGet(VO2_REF_STORE,null);
  if(ref){$("externalVo2Source").value=ref.source||"";$("externalVo2Value").value=ref.value??""}
  renderVo2Reference();
}
function currentExternalVo2Ref(){
  const saved=safeLocalGet(VO2_REF_STORE,null);
  if(saved?.source&&Number.isFinite(Number(saved.value)))return{source:saved.source,value:Number(saved.value)};
  return externalVo2RefFromUi();
}
function renderVo2Reference(){
  const ref=currentExternalVo2Ref(),g=latestWellnessValue(["vo2max"]);
  if($("vo2RefSummary")){$("vo2RefSummary").textContent=ref?.value?`${ref.source} ${fmt.format(ref.value)}`:"INGEN EXTERN";$("vo2RefSummary").className=`training-status ${ref?.value?"done":"idle"}`}
  if($("vo2RefNote"))$("vo2RefNote").textContent=ref?.value?`Garmin ${g?fmt.format(g.value):"—"} · ${ref.source} ${fmt.format(ref.value)}. Skillnaden behandlas som skillnad mellan estimat/modeller – inte automatiskt som fitnessförändring. Trail Engine är separat.`:"Ingen extern VO₂-referens sparad. Du kan lägga in t.ex. WHOOP eller laboratorievärde lokalt.";
  if($("vo2ContextNote")){const ext=ref?.value?` · ${ref.source} ${fmt.format(ref.value)}`:"";$("vo2ContextNote").textContent=`Garmin senaste ${g?fmt.format(g.value):"—"}${ext}. En förändring på 1 punkt kan vara normal variation i ett passbaserat estimat. Trail Engine används separat för bas/durability/återhämtning och påverkas inte av Garmin VO₂max.`}
}

function drawVO2Chart(){
  const svg=$("vo2Chart");
  const vals=datedWellnessValues(["vo2max"],90);
  if(vals.length<2){
    svg.innerHTML='<text x="20" y="115" fill="#8e9aa5" font-size="14">För få VO₂max-värden för trend.</text>';
    $("vo2CurrentTrend").textContent=vals.length?fmt.format(vals.at(-1).value):"—";
    $("vo2Delta28").textContent="—";
    $("vo2Delta90").textContent="—";
    $("vo2Samples90").textContent=vals.length;
    return;
  }
  drawLines(svg,vals.map(x=>({vo2:x.value})),[["vo2","#8fc7ff",3]],false);
  const d28=trendDelta(["vo2max"],28),d90=trendDelta(["vo2max"],90);
  $("vo2CurrentTrend").textContent=fmt.format(vals.at(-1).value);
  $("vo2Delta28").textContent=d28==null?"—":`${d28>=0?"+":""}${fmt.format(d28)}`;
  $("vo2Delta90").textContent=d90==null?"—":`${d90>=0?"+":""}${fmt.format(d90)}`;
  $("vo2Samples90").textContent=vals.length;
}



function renderFeedbackTrends(){
  const fb=feedbackSummary(28);
  $("feedbackRpe").textContent=fb.avg_rpe==null?"—":fmt.format(fb.avg_rpe);
  $("feedbackRpeCount").textContent=fb.rpe_count?`${fb.rpe_count} pass med RPE`:"ingen RPE-data";

  $("feedbackFeel").textContent=fb.avg_feel==null?"—":fmt.format(fb.avg_feel);
  $("feedbackFeelCount").textContent=fb.feel_count?`${fb.feel_count} pass · 1 bäst / 5 sämst`:"ingen Feel-data";

  $("feedbackCompliance").textContent=fb.avg_execution_score==null?"—":`${Math.round(fb.avg_execution_score)}%`;
  $("feedbackComplianceCount").textContent=fb.execution_score_count?`${fb.execution_score_count} pass med validerat Garmin-score`:"inget validerat Execution Score";

  $("feedbackDecoupling").textContent=fb.avg_decoupling==null?"—":`${fmt.format(fb.avg_decoupling)}%`;
  $("feedbackDecouplingCount").textContent=fb.decoupling_count?`${fb.decoupling_count} pass med värde`:"ingen decoupling-data";

  const available=[
    fb.rpe_count?"RPE":null,fb.feel_count?"Feel":null,
    fb.execution_score_count?"Garmin Execution Score":null,
    fb.compliance_count?"parad Intervals-compliance":null,fb.decoupling_count?"decoupling":null
  ].filter(Boolean);
  $("feedbackTrendNote").textContent=available.length
    ? `Tillgängligt från Intervals senaste 28 dagar: ${available.join(", ")}. Feel: 1 = stark/bäst, 5 = svag/sämst. Plan-compliance är Intervals-måttet, inte Garmin Execution Score.`
    : "Post-workout feedback saknas ännu i sammanfattningsdatan. Öppna aktiviteter för full API-detalj.";
}

function renderHealthTrends(){
  const tbody=$("healthTrendRows");
  if(!tbody)return;
  const keys=["hrv","hrvSDNN","restingHR","systolic","diastolic","sleepSecs","sleepScore","sleepQuality","avgSleepingHR","spO2","respiration","steps","readiness","weight"];
  const rows=[];
  for(const key of keys){
    const latest=latestMetric(key);
    const a7=metricAverage(key,7),a28=metricAverage(key,28),a90=metricAverage(key,90);
    if(!latest&&a7==null&&a28==null&&a90==null)continue;
    const def=WELLNESS_METRICS[key];
    rows.push(`<tr>
      <td class="health-name">${esc(def.label)}</td>
      <td class="num">${latest?esc(metricFormat(key,latest.value)):"—"}</td>
      <td class="num">${a7!=null?esc(metricFormat(key,a7)):"—"}</td>
      <td class="num">${a28!=null?esc(metricFormat(key,a28)):"—"}</td>
      <td class="num">${a90!=null?esc(metricFormat(key,a90)):"—"}</td>
    </tr>`);
  }
  tbody.innerHTML=rows.length?rows.join(""):'<tr><td colspan="5" class="small">Inga relevanta wellnessfält hittades.</td></tr>';
  const available=wellnessInventory(28).filter(x=>x.available).length;
  $("healthTrendNote").textContent=`${available} relevanta wellnessfält hittades de senaste 28 dagarna. Sleep Quality visas separat från Sleep Score och dubbelräknas inte i Recovery. Readiness behandlas som ett generellt Intervals-fält.`;
}
function renderWellnessInventory(){
  const box=$("wellnessInventory");
  if(!box)return;
  const items=wellnessInventory(28);
  box.innerHTML=items.map(x=>`<div class="wellness-field-card">
    <div class="wellness-field-top">
      <div class="wellness-field-name">${esc(x.label)}</div>
      <div class="wellness-field-status ${x.available?"ok":""}">${x.available?"Tillgänglig":"Saknas"}</div>
    </div>
    <div class="wellness-field-meta">${x.available?`${x.count}/28 dagar · senaste ${x.last?.date||"—"} · fält ${esc(x.resolvedAlias||x.key)}`:`Sökte ${esc((WELLNESS_METRICS[x.key]?.aliases||[]).join(", "))}`}</div>
  </div>`).join("");
}

function renderZones(){
  const runs=runRecent(28);let zones=[];
  runs.forEach(a=>(a.icu_hr_zone_times||[]).forEach((v,i)=>zones[i]=(zones[i]||0)+(Number(v)||0)));
  const total=zones.reduce((q,v)=>q+v,0),colors=["#315f87","#477ea9","#63a4c8","#73e2a7","#f4c95d","#ee9a62","#ff7b7b"];
  $("zoneBar").innerHTML=zones.map((v,i)=>`<span title="Z${i+1}" style="width:${total?100*v/total:0}%;background:${colors[i%colors.length]}"></span>`).join("");
  $("zoneLegend").innerHTML=zones.map((v,i)=>`<div><b>Z${i+1}</b> ${total?fmt.format(100*v/total):0}% · ${Math.round(v/60)} min</div>`).join("")||'<div>Ingen zondata.</div>';
}
function renderSportMix(){
  const map={};recentActivities(28).forEach(a=>{const t=typeOf(a)||"Other";map[t]??={n:0,sec:0,load:0};map[t].n++;map[t].sec+=secs(a);map[t].load+=load(a)});
  $("sportRows").innerHTML=Object.entries(map).sort((a,b)=>b[1].sec-a[1].sec).map(([t,v])=>`<tr><td>${esc(t)}</td><td class="num">${v.n}</td><td class="num">${duration(v.sec)}</td><td class="num">${Math.round(v.load)}</td></tr>`).join("")||'<tr><td colspan="4">Ingen data.</td></tr>';
}
function renderFocus(){
  const r28=runRecent(28),km28=r28.reduce((q,a)=>q+km(a),0),long=r28.length?Math.max(...r28.map(a=>secs(a)/60)):0,str=recentActivities(28).filter(isStrength).length,yog=recentActivities(28).filter(isYoga).length;
  let bullets=[];
  if(long<90)bullets.push(`Långpasskapacitet är huvudprioritet: längsta löppasset senaste 28 dagar är ${Math.round(long)} min.`);
  else bullets.push(`Långpasskapaciteten är på väg upp: längsta löppasset senaste 28 dagar är ${Math.round(long)} min.`);
  bullets.push(`Nuvarande löpvolym motsvarar cirka ${fmt.format(km28/4)} km/vecka.`);
  const prefs=planPreferencesFromUi();
  bullets.push(`Yoga: ${yog} pass/28 dagar. Vald veckorytm är ${prefs.yoga_count} yoga/vecka; yoga används primärt för återhämtning/stretch.`);
  bullets.push(`Styrka: ${str} pass/28 dagar. Vald veckorytm är ${prefs.gym_count} gympass/vecka (${strengthSchedule().map(x=>`${x.letter} ${dayName(x.offset)}`).join(" · ")||"inga"}).`);
  const expectedStrength28=prefs.gym_count*4;
  if(expectedStrength28>0 && str<Math.max(2,expectedStrength28*.5))bullets.push(`Styrkekontinuiteten är låg jämfört med vald rytm (${str} av cirka ${expectedStrength28} pass/28 dagar).`);
  bullets.push("Ökning sker främst via lätt Z1–Z2-volym och längre tid på benen, inte genom fler hårda pass.");
  $("focusBox").innerHTML=bullets.map(x=>`• ${esc(x)}`).join("<br>");
}

function renderDashboardActivities(){
  const list=$("activities28List"),count=$("activities28Count");
  if(!list||!count)return;
  const arr=[...recentActivities(28)].sort((a,b)=>{
    const db=dateOf(b).localeCompare(dateOf(a));
    if(db!==0)return db;
    return s(b,["start_date_local","start_date"],"").localeCompare(s(a,["start_date_local","start_date"],""));
  });
  count.textContent=arr.length;
  if(!arr.length){
    list.innerHTML='<div class="small">Ingen aktivitet de senaste 28 dagarna.</div>';
    return;
  }
  list.innerHTML=arr.map((a,i)=>{
    const meta=[];
    if(secs(a))meta.push(duration(secs(a)));
    if(km(a))meta.push(`${fmt.format(km(a))} km`);
    if(elevation(a))meta.push(`${Math.round(elevation(a))} hm`);
    const rpe=n(a,["icu_rpe"]),feel=n(a,["feel"]);
    if(rpe!=null)meta.push(`RPE ${fmt.format(rpe)}`);
    if(feel!=null)meta.push(feelLabel(feel)||`Feel ${feel}`);
    const t=activityTypeClass(a);
    return `<button class="activity-feed-item" type="button" data-activity28="${i}">
      <div class="activity-feed-date">${esc(dateOf(a))} · ${esc(typeOf(a)||"Aktivitet")}</div>
      <div class="activity-feed-load">${load(a)?`Load ${fmt.format(load(a))}`:""}</div>
      <div class="activity-feed-name">${esc(s(a,["name"],"Aktivitet"))}</div>
      <div class="activity-feed-meta"><span class="activity-type-dot ${t}"></span><span>${esc(meta.join(" · ")||"Visa statistik")}</span></div>
      <div class="activity-feed-arrow">›</div>
    </button>`;
  }).join("");
  list.querySelectorAll("[data-activity28]").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const idx=Number(btn.dataset.activity28);
      openActivityDetail(arr[idx]);
    });
  });
}

function detailRow(label,value){
  if(value==null||value==="—"||value==="")return"";
  return `<div class="activity-detail-row"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
}
function statCard(value,label){
  if(value==null||value==="—"||value==="")return"";
  return `<div class="activity-stat"><div class="av">${esc(value)}</div><div class="al">${esc(label)}</div></div>`;
}

function activityIntervalHtml(intervals){
  if(!Array.isArray(intervals)||!intervals.length)return"";
  return intervals.slice(0,14).map((it,i)=>{
    const sec=n(it,["moving_time","elapsed_time"])||0;
    const hr=n(it,["average_heartrate"]);
    const sp=n(it,["average_speed"]);
    const pace=sp&&sp>0?paceText(1000/sp):null;
    const meta=[sec?duration(sec):null,hr?`${Math.round(hr)} bpm`:null,pace].filter(Boolean).join(" · ");
    const rawType=s(it,["type"],`#${i+1}`);
    const typeLabel=String(rawType||"").replaceAll("_"," ").replace(/\w/g,c=>c.toUpperCase());
    return `<div class="interval-row">
      <div class="interval-type">${esc(typeLabel)}</div>
      <div class="interval-main">${esc(meta||"Intervall")}</div>
      <div class="interval-meta">${n(it,["training_load"])!=null?`Load ${fmt.format(n(it,["training_load"]))}`:""}</div>
    </div>`;
  }).join("");
}

function strengthSetTableHtml(data){
  if(!data?.sets?.length)return"";
  const active=data.sets.filter(x=>x.set_type==="ACTIVE");
  if(!active.length)return"";
  return `<div class="strength-set-table-wrap"><table class="strength-set-table">
    <thead><tr><th>Set</th><th>Övning</th><th class="num">Reps</th><th class="num">Vikt</th><th class="num">Volym</th></tr></thead>
    <tbody>${active.map((x,i)=>`<tr>
      <td>${i+1}</td>
      <td>${esc(x.exercise||"Övning")}</td>
      <td class="num">${x.repetitions??"—"}</td>
      <td class="num">${x.weight_kg!=null?`${fmt.format(x.weight_kg)} kg`:"—"}</td>
      <td class="num">${x.volume_kg?`${Math.round(x.volume_kg)} kg`:"—"}</td>
    </tr>`).join("")}</tbody>
  </table></div>`;
}
function strengthActivitySection(a){
  if(!isStrength(a))return"";
  const d=a._strength_fit||strengthFitCache[String(a.id)]||null;
  const kg=n(a,["kg_lifted"])??d?.volume_kg??null;
  const rpe=n(a,["icu_rpe"]);
  const srpe=rpe!=null?Math.round((secs(a)/60)*rpe):null;
  const cards=[
    kg!=null?statCard(`${Math.round(kg)} kg`,"Extern volym"):null,
    d?.active_sets!=null?statCard(String(d.active_sets),"Aktiva set"):null,
    d?.total_reps!=null?statCard(String(d.total_reps),"Repetitioner"):null,
    d?.max_weight_kg?statCard(`${fmt.format(d.max_weight_kg)} kg`,"Tyngsta registrerade vikt"):null,
    srpe!=null?statCard(String(srpe),"Session-RPE load"):null
  ].filter(Boolean).join("");
  const table=strengthSetTableHtml(d);
  return `<div class="activity-detail-section strength-detail-section">
    <h3>Styrkebelastning · Garmin FIT</h3>
    ${cards?`<div class="activity-detail-feedback">${cards}</div>`:""}
    ${table}
    <div class="activity-raw-note">Intervals Training Load/HR-load visas separat. För styrketräning följer Trail Coach även extern volym (reps × vikt), set och session-RPE eftersom puls ensam underskattar den lokala muskulära belastningen. Exakta övningsnamn kommer från FIT-kategori/subtyp när Garmin loggat dem.</div>
  </div>`;
}

function renderActivityDetail(a,{loading=false,messages=null}={}){
  $("activityDetailDate").textContent=dateOf(a)||"—";
  $("activityDetailTitle").textContent=s(a,["name"],"Aktivitet");
  $("activityDetailType").textContent=[typeOf(a)||"Aktivitet",s(a,["device_name"],""),s(a,["source"],"")].filter(Boolean).join(" · ");

  const hero=[];
  if(secs(a))hero.push(statCard(duration(secs(a)),"Tid"));
  if(km(a))hero.push(statCard(`${fmt.format(km(a))} km`,"Distans"));
  if(elevation(a))hero.push(statCard(`${Math.round(elevation(a))} m`,"Höjdmeter"));
  if(load(a))hero.push(statCard(fmt.format(load(a)),"Intervals Load"));
  if(isStrength(a)&&n(a,["kg_lifted"])!=null)hero.push(statCard(`${Math.round(n(a,["kg_lifted"]))} kg`,"Lyft volym"));

  const avgHr=n(a,["average_heartrate","avg_hr"]);
  const maxHr=n(a,["max_heartrate","max_hr"]);
  const avgPower=n(a,["average_watts","avg_power","icu_average_watts"]);
  const np=n(a,["normalized_power","icu_weighted_avg_watts","weighted_average_watts"]);
  const cadence=n(a,["average_cadence","avg_cadence"]);
  const calories=n(a,["calories"]);
  const pace=pacePerKm(a),speed=speedKmh(a);
  const rpe=n(a,["icu_rpe"]);
  const feel=n(a,["feel"]);
  const executionScore=garminExecutionScoreFromActivity(a);
  const intervalsCompliance=intervalsComplianceDisplay(a);
  const sessionRpe=n(a,["session_rpe"]);
  const dec=n(a,["decoupling"]);
  const intensity=n(a,["icu_intensity","intensity"]);
  const vi=n(a,["icu_variability_index"]);
  const stride=n(a,["average_stride"]);
  const ef=n(a,["icu_efficiency_factor","efficiency_factor"]);
  const ftp=n(a,["icu_ftp","ftp"]);
  const hrLoad=n(a,["hr_load"]),paceLoad=n(a,["pace_load"]),powerLoad=n(a,["power_load"]);
  const kg=n(a,["kg_lifted"]);

  let rows="";
  rows+=detailRow("Snittpuls",avgHr!=null?`${Math.round(avgHr)} bpm`:null);
  rows+=detailRow("Maxpuls",maxHr!=null?`${Math.round(maxHr)} bpm`:null);
  if(pace!=null)rows+=detailRow("Snittempo",paceText(pace));
  else if(speed!=null&&km(a))rows+=detailRow("Snitthastighet",`${fmt.format(speed)} km/h`);
  rows+=detailRow("Snitteffekt",avgPower!=null?`${Math.round(avgPower)} W`:null);
  rows+=detailRow("Normalized power",np!=null?`${Math.round(np)} W`:null);
  rows+=detailRow("Kadens",cadence!=null?`${Math.round(cadence)} rpm`:null);
  rows+=detailRow("Stride length",stride!=null?`${Number(stride).toFixed(2)} m`:null);
  rows+=detailRow("Kalorier",calories!=null?`${Math.round(calories)} kcal`:null);
  rows+=detailRow("Decoupling",dec!=null?`${fmt.format(dec)}%`:null);
  rows+=detailRow("Intensity",intensity!=null?`${fmt.format(intensity)}%`:null);
  rows+=detailRow("Variability index",vi!=null?Number(vi).toFixed(3):null);
  rows+=detailRow("Efficiency factor",ef!=null?fmt.format(ef):null);
  rows+=detailRow("FTP vid passet",ftp!=null?`${Math.round(ftp)} W`:null);
  rows+=detailRow("HR load",hrLoad!=null?fmt.format(hrLoad):null);
  rows+=detailRow("Pace load",paceLoad!=null?fmt.format(paceLoad):null);
  rows+=detailRow("Power load",powerLoad!=null?fmt.format(powerLoad):null);
  rows+=detailRow("Lyft vikt",kg!=null?`${Math.round(kg)} kg`:null);

  const feedback=[];
  if(rpe!=null)feedback.push(statCard(fmt.format(rpe),"RPE · 1–10"));
  if(feel!=null)feedback.push(statCard(feelLabel(feel)||String(feel),"Feel · 1 bäst, 5 sämst"));
  if(executionScore!=null)feedback.push(statCard(`${Math.round(executionScore)}%`,"Garmin Execution Score"));
  if(intervalsCompliance!=null)feedback.push(statCard(intervalsCompliance.label,"Intervals plan-compliance"));
  if(sessionRpe!=null)feedback.push(statCard(fmt.format(sessionRpe),"Session RPE"));

  const zones=(a.icu_hr_zone_times||[]).map(x=>Number(x)||0);
  const zoneTotal=zones.reduce((q,x)=>q+x,0);
  let zonesHtml="";
  if(zoneTotal>0){
    zonesHtml=zones.map((z,i)=>{
      if(!z)return"";
      const pct=100*z/zoneTotal;
      return `<div class="activity-zone-row"><strong>Z${i+1}</strong><div class="activity-zone-track"><div class="activity-zone-fill" style="width:${Math.max(1,pct)}%"></div></div><div class="activity-zone-value">${Math.round(z/60)} min · ${Math.round(pct)}%</div></div>`;
    }).join("");
  }

  const intervals=a.icu_intervals||a.laps||[];
  const intervalHtml=activityIntervalHtml(intervals);
  const desc=s(a,["description"],"").trim();
  let msgText="";
  if(Array.isArray(messages)){
    msgText=messages.map(m=>s(m,["message","text","body","content"],"")).filter(Boolean).join("\n");
  }

  $("activityDetailBody").innerHTML=`
    ${loading?'<div class="notice">Hämtar full aktivitetsdetalj och Intervals-segment …</div>':""}
    <div class="activity-detail-hero">${hero.join("")||statCard("—","Ingen sammanfattning")}</div>
    ${feedback.length?`<div class="activity-detail-section"><h3>Garmin / post-workout feedback</h3><div class="activity-detail-feedback">${feedback.join("")}</div></div>`:""}
    ${rows?`<div class="activity-detail-section"><h3>Statistik</h3><div class="activity-detail-grid">${rows}</div></div>`:""}
    ${strengthActivitySection(a)}
    ${zonesHtml?`<div class="activity-detail-section"><h3>Pulszoner</h3><div class="activity-zones">${zonesHtml}</div></div>`:""}
    ${intervalHtml?`<div class="activity-detail-section"><h3>Intervaller / laps</h3><div class="interval-list">${intervalHtml}</div></div>`:""}
    ${desc?`<div class="activity-detail-section"><h3>Beskrivning</h3><div class="activity-note-box">${esc(desc)}</div></div>`:""}
    ${msgText?`<div class="activity-detail-section"><h3>Noteringar / meddelanden</h3><div class="activity-note-box">${esc(msgText)}</div></div>`:""}
    <div class="activity-detail-section"><div class="activity-raw-note">Garmin Execution Score läses från original-FIT-filens session field 185 när den finns. Intervals plan-compliance är ett annat mått baserat på faktisk load/tid mot planerad load/tid och kräver normalt att aktiviteten är parad med ett planerat pass. RPE och Feel läses från Intervals aktivitetsdata.</div></div>`;
}
async function openActivityDetail(a){
  if(!a)return;
  renderActivityDetail(a,{loading:!!(apiKey&&a.id)});
  const dlg=$("activityDetailDialog");
  if(typeof dlg.showModal==="function"){if(!dlg.open)dlg.showModal()}else dlg.setAttribute("open","");
  if(!apiKey||!a.id)return;
  try{
    const id=encodeURIComponent(a.id);
    const detailR=await icu(`/activity/${id}?intervals=true`);
    let messages=null;
    try{
      const mr=await icu(`/activity/${id}/messages`);
      messages=Array.isArray(mr.data)?mr.data:null;
    }catch{}
    const detail=detailR?.data&&typeof detailR.data==="object"?detailR.data:{};
    const merged={...a,...detail};
    const score=garminExecutionScoreFromActivity(merged) ?? await fetchGarminExecutionScore(merged);
    if(score!=null)merged.ExecutionScore=score;
    if(isStrength(merged)){
      const sd=await fetchGarminStrengthData(merged).catch(()=>null);
      if(sd)merged._strength_fit=sd;
    }
    renderActivityDetail(merged,{loading:false,messages});
  }catch(e){
    const score=await fetchGarminExecutionScore(a).catch(()=>null);
    const merged=score!=null?{...a,ExecutionScore:score}:{...a};
    if(isStrength(merged)){
      const sd=await fetchGarminStrengthData(merged).catch(()=>null);
      if(sd)merged._strength_fit=sd;
    }
    renderActivityDetail(merged,{loading:false});
  }
}
function closeActivityDetail(){
  const dlg=$("activityDetailDialog");
  if(!dlg)return;
  if(typeof dlg.close==="function"&&dlg.open)dlg.close();
  else dlg.removeAttribute("open");
}

function renderActivities(){
  $("activityRows").innerHTML=[...activities].sort((a,b)=>dateOf(b).localeCompare(dateOf(a))).slice(0,80).map(a=>`<tr><td>${esc(dateOf(a))}</td><td>${esc(s(a,["name"],"Pass"))}</td><td><span class="badge">${esc(typeOf(a)||"—")}</span></td><td class="num">${duration(secs(a))}</td><td class="num">${km(a)?fmt.format(km(a))+" km":"—"}</td><td class="num">${elevation(a)?Math.round(elevation(a))+" m":"—"}</td><td class="num">${load(a)?fmt.format(load(a)):"—"}</td></tr>`).join("")||'<tr><td colspan="7">Ingen data.</td></tr>';
}

function baseline(){
  const r28=runRecent(28),a28=recentActivities(28),fb=feedbackSummary(28);
  return{
    weeklyKm:r28.reduce((q,a)=>q+km(a),0)/4,
    weeklyMin:r28.reduce((q,a)=>q+secs(a),0)/60/4,
    longMin:r28.length?Math.max(...r28.map(a=>secs(a)/60)):60,
    strengthPerWeek:a28.filter(isStrength).length/4,
    yogaPerWeek:a28.filter(isYoga).length/4,
    aerobicPerWeek:a28.filter(isAerobicActivity).length/4,
    elevationPerWeek:r28.reduce((q,a)=>q+elevation(a),0)/4,
    readiness:latestMetric("readiness")?.value??null,
    avgRpe:fb.avg_rpe,avgFeel:fb.avg_feel,avgCompliance:fb.avg_compliance
  };
}
function renderBaseline(){
  const b=baseline();
  $("baseWeeklyKm").textContent=activities.length?fmt.format(b.weeklyKm):"—";
  $("baseWeeklyMin").textContent=activities.length?Math.round(b.weeklyMin):"—";
  $("baseLongMin").textContent=activities.length?Math.round(b.longMin):"—";
  $("baseStrength").textContent=activities.length?fmt.format(b.strengthPerWeek):"—";
  $("baseYoga").textContent=activities.length?fmt.format(b.yogaPerWeek):"—";
  if(activities.length){
    const sm=$("strengthMode")?.value||"home";
    $("planCoachNote").textContent=`Planmotorn utgår från cirka ${Math.round(b.weeklyMin)} löpmin/vecka och ett längsta pass på ${Math.round(b.longMin)} min. Veckorytm: ${strengthScheduleLabel()}. Yoga räknas primärt som återhämtning/stretch. Vecka 4 blir återhämtningsvecka.`;
  }
  else $("planCoachNote").textContent="Ingen baseline ännu.";
}



function strengthKindFromName(name){
  const x=String(name||"").toLowerCase();
  if(x.includes("styrka a")||x.includes("strength a"))return"strengthA";
  if(x.includes("styrka b")||x.includes("strength b"))return"strengthB";
  if(x.includes("styrka c")||x.includes("strength c"))return"strengthC";
  return null;
}
function canonicalStrengthBase(kind,mode="gym"){
  if(mode==="gym" && kind==="strengthA")return[
    {exercise:"Knäböj med skivstång",reps:6,reps_per_side:false,seconds:60,rest_seconds:90,notes:"RPE 6–7"},
    {exercise:"Rumänska marklyft med skivstång",reps:8,reps_per_side:false,seconds:60,rest_seconds:90,notes:"kontrollerad excentrisk fas"},
    {exercise:"Bulgarian split squat med hantlar",reps:8,reps_per_side:true,seconds:60,rest_seconds:60,notes:"per ben"},
    {exercise:"Sittande vadpress",reps:12,reps_per_side:false,seconds:50,rest_seconds:45,notes:"full rörelse"},
    {exercise:"Kabelrodd eller sittande rodd",reps:12,reps_per_side:false,seconds:50,rest_seconds:45,notes:""},
    {exercise:"Pallof press",reps:10,reps_per_side:true,seconds:45,rest_seconds:45,notes:"per sida"}
  ];
  if(mode==="gym" && kind==="strengthB")return[
    {exercise:"Trap bar-marklyft eller marklyft",reps:6,reps_per_side:false,seconds:60,rest_seconds:90,notes:"RPE 6–7"},
    {exercise:"Step-up med hantlar",reps:8,reps_per_side:true,seconds:60,rest_seconds:60,notes:"per ben"},
    {exercise:"Lårcurl",reps:10,reps_per_side:false,seconds:50,rest_seconds:45,notes:"kontrollerat"},
    {exercise:"Stående vadpress",reps:12,reps_per_side:false,seconds:50,rest_seconds:45,notes:"full rörelse"},
    {exercise:"Hantelpress eller bänkpress",reps:8,reps_per_side:false,seconds:50,rest_seconds:45,notes:""},
    {exercise:"Farmers carry",reps:0,reps_per_side:false,seconds:40,rest_seconds:60,notes:"stabil bål och hållning"}
  ];
  if(mode==="gym" && kind==="strengthC")return[
    {exercise:"Latsdrag eller assisterad pull-up",reps:8,reps_per_side:false,seconds:50,rest_seconds:60,notes:"RPE 6–7"},
    {exercise:"Lutande hantelpress",reps:8,reps_per_side:false,seconds:50,rest_seconds:60,notes:""},
    {exercise:"Enarms kabelrodd",reps:10,reps_per_side:true,seconds:50,rest_seconds:45,notes:"per sida"},
    {exercise:"Hantelpress över huvudet",reps:8,reps_per_side:false,seconds:50,rest_seconds:60,notes:""},
    {exercise:"Face pull",reps:12,reps_per_side:false,seconds:45,rest_seconds:45,notes:""},
    {exercise:"Pallof press",reps:10,reps_per_side:true,seconds:45,rest_seconds:45,notes:"per sida"},
    {exercise:"Farmers carry",reps:0,reps_per_side:false,seconds:40,rest_seconds:60,notes:"stabil bål"}
  ];
  if(mode==="home" && kind==="strengthA")return[
    {exercise:"Split squat",reps:8,reps_per_side:true,seconds:50,rest_seconds:40,notes:"per ben"},
    {exercise:"Enbens RDL",reps:8,reps_per_side:true,seconds:50,rest_seconds:40,notes:"per ben"},
    {exercise:"Enbens tåhävning",reps:12,reps_per_side:true,seconds:45,rest_seconds:30,notes:"per ben"},
    {exercise:"Soleus",reps:15,reps_per_side:true,seconds:45,rest_seconds:30,notes:"per ben"},
    {exercise:"Sidoplanka",reps:0,reps_per_side:true,seconds:60,rest_seconds:45,notes:"30 s per sida"}
  ];
  if(mode==="home" && kind==="strengthC")return[
    {exercise:"Armhävning",reps:10,reps_per_side:false,seconds:45,rest_seconds:40,notes:""},
    {exercise:"Skivstångsrodd",reps:10,reps_per_side:false,seconds:50,rest_seconds:45,notes:""},
    {exercise:"Axelpress",reps:8,reps_per_side:false,seconds:45,rest_seconds:45,notes:""},
    {exercise:"Sidoplanka",reps:0,reps_per_side:true,seconds:60,rest_seconds:40,notes:"30 s per sida"},
    {exercise:"Dead bug",reps:8,reps_per_side:true,seconds:45,rest_seconds:30,notes:"per sida"},
    {exercise:"Suitcase carry",reps:0,reps_per_side:true,seconds:50,rest_seconds:45,notes:"per sida"}
  ];
  return[
    {exercise:"Step-up",reps:8,reps_per_side:true,seconds:50,rest_seconds:40,notes:"per ben"},
    {exercise:"Bakåtutfall",reps:8,reps_per_side:true,seconds:50,rest_seconds:40,notes:"per ben"},
    {exercise:"Höftlyft",reps:12,reps_per_side:false,seconds:45,rest_seconds:30,notes:""},
    {exercise:"Långsam step-down",reps:8,reps_per_side:true,seconds:50,rest_seconds:40,notes:"per ben"},
    {exercise:"Rodd eller armhävning",reps:0,reps_per_side:false,seconds:45,rest_seconds:45,notes:"kontrollerat"}
  ];
}
function canonicalStrengthSteps(kind,mode="gym",sets=2){
  const base=canonicalStrengthBase(kind,mode);
  const count=Math.max(1,Math.min(4,Number(sets)||2));
  const out=[];
  for(let set=1;set<=count;set++){
    for(const st of base){
      out.push({...st,notes:[`set ${set}/${count}`,st.notes].filter(Boolean).join(" · ")});
    }
  }
  return out;
}
function strengthStepDisplay(st){
  const reps=Number(st?.reps)||0;
  const side=!!st?.reps_per_side;
  const exercise=String(st?.exercise||"Övning");
  if(reps)return `${exercise} · ${reps}${side?"/sida":""} reps`;
  return `${exercise}${side?" · per sida":""}`;
}
function strengthStepsToGarminDescription(name,steps){
  if(!Array.isArray(steps)||!steps.length)return null;
  const lines=[`${name} · Garmin-guidat`];
  let lastSet=null;
  for(const st of steps){
    if(!st||!st.exercise)continue;
    const note=String(st.notes||"");
    const m=note.match(/set\s+(\d+)\/(\d+)/i);
    if(m && m[1]!==lastSet){
      lastSet=m[1];
      lines.push("");
      lines.push(`Set ${m[1]} av ${m[2]}`);
    }
    const secs=Math.max(10,Number(st.seconds)||45);
    const rest=Math.max(0,Number(st.rest_seconds)||0);
    lines.push(`- ${strengthStepDisplay(st)} ${secs}s press lap`);
    if(rest)lines.push(`- Vila ${rest}s`);
  }
  lines.push("");
  lines.push("Tryck LAP när arbetssteget är klart. Lämna 2–4 repetitioner i reserv.");
  return lines.join("\n");
}
function ensureStrengthPlanStructure(p,defaultSets=2){
  if(!p || sportFamily(p.type)!=="strength")return p;
  const mode=p.strength_mode || (String(p.name||"").toLowerCase().includes("gym")?"gym":"home");
  const kind=["strengthA","strengthB","strengthC"].includes(p.kind) ? p.kind : strengthKindFromName(p.name);
  if(!kind)return p;
  if(!Array.isArray(p.strength_steps)||!p.strength_steps.length)p.strength_steps=canonicalStrengthSteps(kind,mode,defaultSets);
  p.strength_mode=mode;
  p.description=strengthStepsToGarminDescription(p.name,p.strength_steps) || p.description;
  return p;
}
function workoutDocLeafCount(doc){
  const walk=steps=>(Array.isArray(steps)?steps.reduce((q,st)=>q+(Array.isArray(st?.steps)?walk(st.steps):1),0):0);
  return walk(doc?.steps);
}
function strengthWorkoutStructured(e){
  return sportFamily(typeOf(e))!=="strength" || workoutDocLeafCount(e?.workout_doc)>=4;
}

function homeStrengthDescriptionA(sets=3){
  const s=Math.max(1,Math.min(4,Number(sets)||3));
  return `Hemstyrka A · Garmin-guidat
${s}x
- 8x Split squat per ben 50s press lap
- Vila 40s
- 8x Enbens RDL per ben 50s press lap
- Vila 40s
- 12x Enbens tåhävning per ben 45s press lap
- Vila 30s
- 15x Soleus per ben 45s press lap
- Vila 30s
- Sidoplanka 30s per sida 60s press lap
- Vila 45s

Teknik: kontrollerat tempo, cirka RPE 6–7. Tryck LAP när ett arbetssteg är klart.`;
}
function homeStrengthDescriptionB(sets=3){
  const s=Math.max(1,Math.min(4,Number(sets)||3));
  return `Hemstyrka B · Garmin-guidat
${s}x
- 8x Step-up per ben 50s press lap
- Vila 40s
- 8x Bakåtutfall per ben 50s press lap
- Vila 40s
- 12x Höftlyft 45s press lap
- Vila 30s
- 8x Långsam step-down per ben 50s press lap
- Vila 40s
- Rodd eller armhävning 45s press lap
- Vila 45s

Teknik: kontrollerat tempo, cirka RPE 6–7. Tryck LAP när ett arbetssteg är klart.`;
}

function gymStrengthDescriptionA(sets=3){
  const s=Math.max(1,Math.min(4,Number(sets)||3));
  return `Gymstyrka A · knädominant + posterior chain · Garmin-guidat
${s}x
- 6x Knäböj med skivstång 60s press lap
- Vila 90s
- 8x Rumänska marklyft med skivstång 60s press lap
- Vila 90s
- 8x Bulgarian split squat per ben med hantlar 60s press lap
- Vila 60s
- 12x Sittande vadpress 50s press lap
- Vila 45s
- 12x Kabelrodd eller sittande rodd 50s press lap
- Vila 45s
- 10x Pallof press per sida 45s press lap
- Vila 45s

Belastning: RPE 6–7. Lämna 2–4 repetitioner i reserv. Teknik före vikt.`;
}
function gymStrengthDescriptionB(sets=3){
  const s=Math.max(1,Math.min(4,Number(sets)||3));
  return `Gymstyrka B · höft + unilateral + bål · Garmin-guidat
${s}x
- 6x Trap bar-marklyft eller marklyft 60s press lap
- Vila 90s
- 8x Step-up per ben med hantlar 60s press lap
- Vila 60s
- 10x Lårcurl 50s press lap
- Vila 45s
- 12x Stående vadpress 50s press lap
- Vila 45s
- 8x Hantelpress eller bänkpress 50s press lap
- Vila 45s
- Farmers carry 40s press lap
- Vila 60s

Belastning: RPE 6–7. Lämna 2–4 repetitioner i reserv. Kontrollerad excentrisk fas.`;
}
function strengthDescriptionForMode(kind,sets=3,mode="home"){
  const letter=kind==="strengthA"?"A":kind==="strengthB"?"B":"C";
  return strengthStepsToGarminDescription(
    `Trail Coach · ${mode==="gym"?"Gymstyrka":"Hemstyrka"} ${letter}`,
    canonicalStrengthSteps(kind,mode,sets)
  );
}

function strengthDescriptionFromName(name,sets=2,preferredMode=null){
  const x=String(name||"").toLowerCase();
  const mode=preferredMode || (x.includes("gymstyrka")||x.includes("fullt gym") ? "gym" : "home");
  if(x.includes("styrka a")||x.includes("hemstyrka a")||x.includes("gymstyrka a"))return strengthDescriptionForMode("strengthA",sets,mode);
  if(x.includes("styrka b")||x.includes("hemstyrka b")||x.includes("gymstyrka b"))return strengthDescriptionForMode("strengthB",sets,mode);
  if(x.includes("styrka c")||x.includes("hemstyrka c")||x.includes("gymstyrka c"))return strengthDescriptionForMode("strengthC",sets,mode);
  return null;
}

function median(values){
  const a=values.filter(Number.isFinite).sort((x,y)=>x-y);
  if(!a.length)return null;
  const m=Math.floor(a.length/2);
  return a.length%2?a[m]:(a[m-1]+a[m])/2;
}
function sportFamily(type){
  const t=String(type&&typeof type==="object"?typeOf(type):type||"").toLowerCase();
  if(t.includes("run"))return"run";
  if(t.includes("ski"))return"ski";
  if(t.includes("weight")||t.includes("strength"))return"strength";
  if(t.includes("yoga"))return"yoga";
  if(t.includes("hike")||t.includes("walk"))return"hike";
  if(t.includes("ride")||t.includes("bike"))return"ride";
  if(t.includes("row"))return"row";
  return t||"other";
}
function historicalLoadRate(type,days=42){
  const family=sportFamily(type),cutoff=ago(days-1),rates=[];
  for(const a of activities){
    if(dateOf(a)<cutoff || sportFamily(typeOf(a))!==family)continue;
    const mins=secs(a)/60;
    if(!Number.isFinite(mins)||mins<15)continue;
    let l=null;
    // Running load priority in Trail Coach is HR-oriented: HR load best predicts the
    // load the completed Garmin activity will receive in Intervals.
    if(family==="run"||family==="ski"||family==="row"||family==="ride")l=n(a,["hr_load"]);
    if(l==null||l<=0)l=n(a,["icu_training_load","training_load","load"]);
    if(l==null||l<=0)continue;
    const rate=l/mins;
    if(rate>=0.15&&rate<=2.2)rates.push(rate);
  }
  const med=median(rates);
  if(med!=null)return{rate:med,samples:rates.length,source:family==="run"||family==="ski"?"historisk HR-load":"historisk load"};
  const fallback={run:.86,ski:.82,strength:.12,yoga:.04,hike:.35,ride:.75,row:.72}[family];
  return fallback!=null?{rate:fallback,samples:0,source:"fallback"}:null;
}
function plannedIntensityFactor(p){
  const x=`${p?.kind||""} ${p?.name||""} ${p?.target||""} ${p?.description||""}`.toLowerCase();
  if(x.includes("återhämt")||x.includes("recovery"))return .70;
  if(x.includes("lång")||x.includes("long"))return 1.06;
  if(x.includes("back")||x.includes("hill")||x.includes("z3")||x.includes("interval"))return 1.12;
  if(x.includes("lugn")||x.includes("easy")||x.includes("z2"))return .94;
  return 1.0;
}
function estimatePlannedTrainingLoad(p){
  const explicit=n(p,["planned_load","icu_training_load","training_load"]);
  if(explicit!=null&&explicit>0)return Math.round(explicit);
  const mins=Number(p?.mins)||0;
  if(mins<=0)return null;
  const hist=historicalLoadRate(p?.type,42);
  if(!hist)return null;
  const family=sportFamily(p?.type);
  // First strength/yoga sessions: avoid inventing an endurance load. Duration + sport
  // still help pairing, and once history exists this will calibrate automatically.
  if((family==="strength"||family==="yoga")&&hist.samples===0)return null;
  return Math.max(1,Math.round(hist.rate*mins*plannedIntensityFactor(p)));
}
function pairingTargetForType(type){
  const f=sportFamily(type);
  return(f==="run"||f==="ski"||f==="row"||f==="ride")?"HR":null;
}
function pairingEstimate(p){
  const hist=historicalLoadRate(p?.type,42);
  const load=estimatePlannedTrainingLoad(p);
  return{
    moving_time:Math.max(60,Math.round((Number(p?.mins)||0)*60)),
    icu_training_load:load,
    load_source:hist?hist.source:null,
    load_samples:hist?hist.samples:0,
    target:pairingTargetForType(p?.type)
  };
}
function sameSportForPairing(a,b){return sportFamily(a)===sportFamily(b)}

function tinyHash(text){
  let h=2166136261;
  for(const ch of String(text||"")){h^=ch.charCodeAt(0);h=Math.imul(h,16777619)}
  return (h>>>0).toString(36).slice(0,7);
}
function stablePlanExternalId(p){
  if(p?.external_id && String(p.external_id).startsWith("tc2-"))return String(p.external_id);
  const stableKind=p?.kind&&!['coach','custom','external'].includes(p.kind)?p.kind:normalizedWorkoutName(p?.name||"");
  const key=[
    p?.date||"",
    sportFamily(p?.type||""),
    stableKind
  ].join("|");
  return `tc2-${p?.date||"date"}-${sportFamily(p?.type||"other")}-${tinyHash(key)}`;
}
function resolveExistingPlannedEvent(existing,p){
  const workouts=(existing||[]).filter(isWorkoutEvent);
  if(p?.event_id!=null){
    const byId=workouts.find(e=>String(e.id)===String(p.event_id));
    if(byId)return byId;
  }
  const ext=String(p?.external_id||"");
  if(ext){
    const byExt=workouts.find(e=>s(e,["external_id"],"")===ext);
    if(byExt)return byExt;
  }
  const stable=stablePlanExternalId(p),byStable=workouts.find(e=>s(e,["external_id"],"")===stable);if(byStable)return byStable;
  const exact=workouts.filter(e=>dateOf(e)===p.date&&sameSportForPairing(e,p)&&s(e,["name"],"")===p.name);
  if(exact.length===1)return exact[0];
  if(exact.length>1)throw new Error("Flera identiska pass finns i Intervals; granska kalendern först.");
  return null;
}
function planExpectedForVerification(p){
  return{
    date:p.date,
    name:p.name,
    type:p.type,
    minutes:Math.round(Number(p.mins)||0)
  };
}
function verifyPlanItemAgainstEvent(p,e){
  if(!e)return{ok:false,reason:"event saknas efter skrivning"};
  const reasons=[];
  if(dateOf(e)!==p.date)reasons.push(`datum ${dateOf(e)} ≠ ${p.date}`);
  if(!sameSportForPairing(e,p))reasons.push(`sport ${typeOf(e)} ≠ ${p.type}`);
  if(s(e,["name"],"")!==p.name)reasons.push("namn skiljer");
  const pm=Math.round(Number(p.mins)||0),em=scheduleEventMinutes(e);
  if(pm&&(!em||Math.abs(pm-em)>2))reasons.push(`tid ${em} ≠ ${pm} min${sportFamily(p.type)==="strength"?" (strukturerad styrketid)":""}`);
  return{ok:reasons.length===0,reason:reasons.join(", "),event:e};
}

function findExistingPlannedEvent(existing,p){
  return resolveExistingPlannedEvent(existing,p);
}

function strengthStepCycleSeconds(steps){
  if(!Array.isArray(steps))return 0;
  return steps.reduce((q,st)=>q+Math.max(10,Number(st?.seconds)||45)+Math.max(0,Number(st?.rest_seconds)||0),0);
}
function normalizedStrengthDescription(p){
  if(sportFamily(p?.type)!=="strength")return p?.description||"";
  const steps=Array.isArray(p?.strength_steps)?p.strength_steps:[];
  if(!steps.length)return p?.description||"";
  const target=Math.max(5,Math.round(Number(p?.mins)||0))*60;
  const cycle=strengthStepCycleSeconds(steps);
  if(!cycle||!target)return strengthStepsToGarminDescription(p.name,steps)||p.description||"";

  // Repeat the complete programmed exercise cycle, then use a short warm-up filler
  // so Intervals Workout Builder's parsed duration matches the planned minutes.
  let reps=Math.max(1,Math.min(4,Math.floor((target-180)/cycle)));
  if(reps<1)reps=1;
  while(reps>1 && cycle*reps>target+120)reps--;
  let filler=Math.max(0,target-cycle*reps);
  // If the remainder is tiny, distribute it as an explicit easy transition instead
  // of changing exercise prescription.
  const lines=[`${p.name} · Garmin-guidat`];
  if(filler>=30)lines.push(`- ${Math.round(filler)}s Lugn uppvärmning`);
  if(reps>1)lines.push(`${reps}x`);
  for(const st of steps){
    if(!st?.exercise)continue;
    const repsTxt=Number(st.reps)>0?`${Number(st.reps)}x `:"";
    const side=st.reps_per_side?" per sida":"";
    const sec=Math.max(10,Number(st.seconds)||45);
    const rest=Math.max(0,Number(st.rest_seconds)||0);
    lines.push(`- ${repsTxt}${st.exercise}${side} ${sec}s press lap`);
    if(rest)lines.push(`- Vila ${rest}s`);
  }
  lines.push("","Tryck LAP när arbetssteget är klart. Belastning: RPE 6–7 om inget annat anges.");
  p._tc_strength_cycle_repeats=reps;
  p._tc_strength_parsed_seconds=cycle*reps+filler;
  return lines.join("\n");
}
function preparePlanItemForPublish(p){
  if(!p)return p;
  if(sportFamily(p.type)==="strength"){
    ensureStrengthPlanStructure(p,2);
    p.description=normalizedStrengthDescription(p);
  }
  return p;
}

function plannedEventPayload(p,externalId=null){
  preparePlanItemForPublish(p);
  const pe=pairingEstimate(p);
  const payload={
    start_date_local:p.date+"T00:00:00",
    category:"WORKOUT",
    type:p.type,
    name:p.name,
    description:p.description,
    moving_time:pe.moving_time,
    external_id:externalId||stablePlanExternalId(p)
  };
  if(pe.icu_training_load!=null)payload.icu_training_load=pe.icu_training_load;
  if(pe.target)payload.target=pe.target;
  return payload;
}

function makeDescription(kind,mins,mode){
  const m=Math.round(mins);
  if(kind==="easy")return `Lugn trail · Z2-dominant\n- 10m Z1 HR intensity=warmup\n- ${Math.max(10,m-15)}m Z2 HR intensity=active\n- 5m Z1 HR intensity=cooldown\n\nKorta inslag i nedre Z3 är okej i backar. Power hike i branta partier.`;
  if(kind==="hills")return `Kontrollerad backuthållighet\n- 15m Z1-Z2 HR\n6x\n- 2m Z3 HR\n- 2m Z1 HR\n- ${Math.max(5,m-39)}m Z1-Z2 HR`;
  if(kind==="long")return `Långpass i terräng\n- ${m}m Z1-Z2 HR intensity=active\n\nZ2-dominant. Kort nedre Z3 i backar är okej. Power hike i branta partier. Fokus: tid på benen, inte fart.`;
  if(kind==="recovery")return `Återhämtning\n- ${m}m Z1 HR`;
  if(kind==="ski_easy")return `${m} min lugn längdskidåkning. Håll huvuddelen i Z1-Z2, teknik och avslappnad åkning.`;
  if(kind==="ski_quality")return `${m} min längd. 15 min lugnt, därefter 6 x 3 min kontrollerat Z3 med 2 min lätt mellan, lugn avslutning.`;
  if(kind==="ski_long")return `${m} min lugn längdskidåkning Z1-Z2. Fokus på jämn aerob belastning och energiintag.`;
  if(kind==="yoga")return `Yoga · ${m} min\nÅterhämtning, stretch, rörlighet och lugn bål/balans. Håll passet återhämtande.`;
  if(kind==="strengthA")return strengthDescriptionForMode("strengthA",3,$("strengthMode")?.value||"home");
  if(kind==="strengthB")return strengthDescriptionForMode("strengthB",3,$("strengthMode")?.value||"home");
  if(kind==="strengthC")return strengthDescriptionForMode("strengthC",3,$("strengthMode")?.value||"home");
  return `${m} min planerat pass.`;
}
function eventType(kind,mode){
  if(kind.startsWith("strength"))return "WeightTraining";
  if(kind==="yoga")return "Yoga";
  if(kind.startsWith("ski"))return "NordicSki";
  if(mode==="trail" && ["easy","hills","long","recovery"].includes(kind))return "TrailRun";
  return "Run";
}
function eventBadge(type){
  const t=type.toLowerCase();if(t.includes("run"))return"run";if(t.includes("weight")||t.includes("strength"))return"strength";if(t.includes("ski"))return"ski";if(t.includes("row")||t.includes("ride")||t.includes("bike"))return"run";if(t.includes("yoga"))return"recovery";return"recovery";
}
function targetLabel(kind){
  if(kind==="easy")return"Z2-dominant HR";if(kind==="hills")return"6×2 min Z3 HR";if(kind==="long")return"Z1–Z2 HR";
  if(kind==="recovery")return"Z1 HR";if(kind==="yoga")return"Återhämtning/stretch";if(kind.startsWith("strength"))return"Teknik/RPE 6–7";if(kind.startsWith("ski"))return kind==="ski_quality"?"Z3-block":"Z1–Z2";return"—";
}

function dayName(offset){
  return["mån","tis","ons","tor","fre","lör","sön"][Number(offset)]||"—";
}
function planPreferencesFromUi(){
  return{
    gym_count:Math.max(0,Math.min(3,Number($("gymCount")?.value||2))),
    gym_days:{A:Number($("gymDayA")?.value||1),B:Number($("gymDayB")?.value||4),C:Number($("gymDayC")?.value||2)},
    yoga_count:Math.max(0,Math.min(3,Number($("yogaCount")?.value||2))),
    yoga_days:[Number($("yogaDay1")?.value||0),Number($("yogaDay2")?.value||5),Number($("yogaDay3")?.value||2)]
  };
}
function savePlanPreferences(){
  const p=planPreferencesFromUi();safeLocalSet(PLAN_PREFS_STORE,p);syncTrainingPreferenceUi();renderStrengthReference();renderBaseline();return p;
}
function restorePlanPreferences(){
  const p=safeLocalGet(PLAN_PREFS_STORE,null);
  if(p){
    $("gymCount").value=String(p.gym_count??2);
    $("gymDayA").value=String(p.gym_days?.A??1);$("gymDayB").value=String(p.gym_days?.B??4);$("gymDayC").value=String(p.gym_days?.C??2);
    $("yogaCount").value=String(p.yoga_count??2);
    $("yogaDay1").value=String(p.yoga_days?.[0]??0);$("yogaDay2").value=String(p.yoga_days?.[1]??5);$("yogaDay3").value=String(p.yoga_days?.[2]??2);
  }
  syncTrainingPreferenceUi();
}
function syncTrainingPreferenceUi(){
  const p=planPreferencesFromUi();
  document.querySelectorAll("[data-gym-slot]").forEach(el=>{const n=Number(el.dataset.gymSlot),off=n>p.gym_count;el.classList.toggle("slot-disabled",off);const s=el.querySelector("select");if(s)s.disabled=off});
  document.querySelectorAll("[data-yoga-slot]").forEach(el=>{const n=Number(el.dataset.yogaSlot),off=n>p.yoga_count;el.classList.toggle("slot-disabled",off);const s=el.querySelector("select");if(s)s.disabled=off});
}
function strengthSchedule(){
  const p=planPreferencesFromUi(),letters=["A","B","C"];
  return letters.slice(0,p.gym_count).map(letter=>({kind:`strength${letter}`,letter,offset:Number(p.gym_days[letter])}));
}
function yogaSchedule(){const p=planPreferencesFromUi();return p.yoga_days.slice(0,p.yoga_count).map(Number)}
function strengthScheduleLabel(){
  const p=planPreferencesFromUi();
  const gyms=strengthSchedule().map(x=>`${x.letter} ${dayName(x.offset)}`).join(" · ")||"inga gympass";
  const yog=yogaSchedule().map((d,i)=>`${i+1} ${dayName(d)}`).join(" · ")||"ingen yoga";
  return `${p.gym_count} gym/vecka (${gyms}) · ${p.yoga_count} yoga/vecka (${yog})`;
}


function constraintFromUi(){
  return{
    run_restriction:$("runRestriction")?.value||"normal",
    replacement_primary:$("replacementPrimary")?.value||"Rowing",
    replacement_secondary:$("replacementSecondary")?.value||"Ride",
    until:$("constraintUntil")?.value||"",
    note:$("constraintNote")?.value?.trim()||""
  };
}
function constraintIsActive(c=constraintFromUi()){
  if(!c||c.run_restriction==="normal")return false;
  if(c.until&&c.until<iso(new Date()))return false;
  return true;
}
function saveConstraintPrefs({message=true}={}){
  const c=constraintFromUi();safeLocalSet(TEMP_CONSTRAINT_STORE,c);renderConstraintState();
  if(message)$("constraintMsg").textContent=constraintIsActive(c)?`Begränsning sparad${c.until?` till ${c.until}`:""}. Tillämpa på ett lokalt utkast innan publicering.`:"Normal träning sparad.";
  return c;
}
function restoreConstraintPrefs(){
  const c=safeLocalGet(TEMP_CONSTRAINT_STORE,null);
  if(c){
    $("runRestriction").value=c.run_restriction||"normal";$("replacementPrimary").value=c.replacement_primary||"Rowing";
    $("replacementSecondary").value=c.replacement_secondary||"Ride";$("constraintUntil").value=c.until||"";$("constraintNote").value=c.note||"";
  }
  renderConstraintState();
}
function renderConstraintState(){
  if(!$("constraintBadge"))return;
  const c=constraintFromUi(),active=constraintIsActive(c),panel=document.querySelector(".constraint-panel");
  panel?.classList.toggle("active",active);
  panel?.classList.toggle("tc-force-show",active||panel?.classList.contains("tc-force-show"));
  $("constraintBadge").textContent=active?(c.run_restriction==="no_running"?"PAUSA LÖPNING":"INGEN TEKNISK TRAIL"):"NORMAL";
  $("constraintBadge").className=`training-status ${active?"candidate":"idle"}`;
  $("applyConstraint").disabled=!localPlan.length||!active;
  if(active){
    const p=c.replacement_primary==="Rowing"?"roddmaskin":"inomhuscykel",s=c.replacement_secondary==="Rowing"?"roddmaskin":"inomhuscykel";
    $("constraintMsg").textContent=`Aktiv${c.until?` till ${c.until}`:""} · primärt ${p}, alternativ ${s}. Använd bara alternativ som är smärtfria.`;
  }
  if($("tcPlanHome"))renderPlanCockpit();
}
function replacementWorkoutDescription(p,secondary){
  const m=Math.round(Number(p.mins)||0),secondaryLabel=secondary==="Rowing"?"roddmaskin":"inomhuscykel";
  const base=`Tillfällig låg-impact-ersättning för: ${p.original_name||p.name}\nAlternativ om detta inte känns bra: ${secondaryLabel}.\nAvbryt/byt om smärta ökar.`;
  if(p.kind==="hills")return `${base}\n\n- 10m Z1-Z2 HR\n5x\n- 2m Z3 HR\n- 2m Z1 HR\n- ${Math.max(5,m-30)}m Z1-Z2 HR`;
  return `${base}\n\n- ${m}m Z1-Z2 HR intensity=active`;
}
function convertRunPlanEvent(p,c){
  if(sportFamily(p.type)!=="run")return false;
  if(c.run_restriction==="no_trail"){
    p.original_name=p.original_name||p.name;p.original_type=p.original_type||p.type;p.type="Run";
    p.name=p.name.replace(/trail/ig,"platt/löpband").replace(/Backuthållighet/ig,"Löpband · kontrollerat");
    p.description=`Undvik teknisk trail tillfälligt.\n\n${p.description}`;
    p.source="Trail Coach · omprioritering";p.status=p.week===1||p.status==="PUBLISHED"?"READY":p.status;p.target="HR · platt/löpband";
    return true;
  }
  if(c.run_restriction==="no_running"){
    const primary=c.replacement_primary||"Rowing",secondary=c.replacement_secondary||"Ride";
    p.original_name=p.original_name||p.name;p.original_type=p.original_type||p.type;
    p.type=primary;p.name=`Trail Coach · ${primary==="Rowing"?"Rodd":"Inomhuscykel"} · ersätter ${p.kind||"löpning"}`;
    p.mins=primary==="Rowing"?Math.min(Number(p.mins)||45,p.kind==="long"?60:50):Math.min(Number(p.mins)||45,p.kind==="long"?90:60);
    p.description=replacementWorkoutDescription(p,secondary);p.source="Trail Coach · omprioritering";
    p.status=p.week===1||p.status==="PUBLISHED"?"READY":p.status;p.target="Z1–Z2 HR · låg impact";p.planned_load=null;
    return true;
  }
  return false;
}
function applyConstraintToLocalPlan({quiet=false}={}){
  const c=constraintFromUi();
  if(!constraintIsActive(c)){if(!quiet)$("constraintMsg").textContent="Ingen aktiv begränsning att tillämpa.";renderConstraintState();return 0}
  let changed=0;for(const p of localPlan)if(convertRunPlanEvent(p,c))changed++;
  if(changed){localPlan.sort((a,b)=>a.date.localeCompare(b.date));renderPlan();renderPlanCommandCenter();$("pushWeek1").disabled=!apiKey;$("pushAll4").disabled=!apiKey}
  if(!quiet)$("constraintMsg").textContent=changed?`${changed} löppass i det lokala utkastet har omprioriterats. Granska innan publicering.`:"Inga löppass i utkastet behövde ändras.";
  renderConstraintState();return changed;
}
function clearConstraintPrefs(){
  $("runRestriction").value="normal";$("constraintUntil").value="";$("constraintNote").value="";saveConstraintPrefs({message:false});
  $("constraintMsg").textContent="Tillfällig begränsning återställd. Befintligt utkast återställs inte automatiskt – bygg/hämta planen igen vid behov.";renderConstraintState();
}

function buildPlan(){
  if(!activities.length)return planMsg("Ingen träningsdata är laddad.","err");
  const start=parseDate($("planStart").value);if(!start)return planMsg("Välj startdatum.","err");
  const mode=resolveMode(start),phase=resolvePhase(),strengthMode=$("strengthMode")?.value||"home",longDow=Number($("longDay").value),b=baseline();
  const baseLong=Math.max(60,Math.min(90,Math.round(b.longMin/5)*5));
  let longProg=[baseLong+5,baseLong+15,baseLong+25,baseLong];
  let easyProg=[40,45,45,35],qualityProg=[40,45,50,35],recProg=[25,30,30,25];
  let strengthSets=3,yogaDays=yogaSchedule(),strengthSlots=strengthSchedule();

  if(phase==="build"){
    longProg=longProg.map((x,i)=>x+(i<3?10:0));easyProg=[45,50,50,40];qualityProg=[45,50,55,40];
  }
  if(phase==="specific"){
    longProg=[baseLong+15,baseLong+25,baseLong+35,baseLong+5];easyProg=[45,50,55,40];qualityProg=[50,55,60,40];
  }
  if(phase==="peak"){
    longProg=[baseLong+20,baseLong+30,baseLong+20,baseLong];easyProg=[45,45,40,35];qualityProg=[55,55,45,35];
  }
  if(phase==="taper"){
    longProg=[Math.max(60,baseLong-5),Math.max(55,baseLong-15),50,40];
    easyProg=[35,30,30,25];qualityProg=[40,35,30,25];recProg=[20,20,20,15];
    strengthSets=2;yogaDays=yogaSchedule().slice(0,Math.min(2,yogaSchedule().length));strengthSlots=strengthSchedule().slice(0,Math.min(1,strengthSchedule().length));
  }
  if(phase==="recovery"){
    longProg=[Math.max(55,baseLong-10),Math.max(55,baseLong-10),baseLong,Math.max(50,baseLong-15)];
    easyProg=[30,35,35,30];qualityProg=[30,35,35,30];recProg=[20,20,25,20];
    strengthSets=2;yogaDays=yogaSchedule().slice(0,Math.min(2,yogaSchedule().length));strengthSlots=strengthSchedule().slice(0,Math.min(1,strengthSchedule().length));
  }
  if(phase==="race"){
    longProg=[50,45,35,30];easyProg=[30,30,25,20];qualityProg=[35,30,25,20];recProg=[20,20,15,15];
    strengthSets=1;yogaDays=yogaSchedule().slice(0,Math.min(1,yogaSchedule().length));strengthSlots=[];
  }

  const startMonday=weekStart(start);localPlan=[];
  for(let w=0;w<4;w++){
    const ws=addDays(startMonday,w*7);
    const longOffset=(longDow+6)%7;
    const longDate=addDays(ws,longOffset);
    const sunday=addDays(ws,6);
    const recoveryDate=(iso(sunday)===iso(longDate))?addDays(ws,5):sunday; // Saturday if long run is Sunday

    yogaDays.forEach(offset=>localPlan.push(makePlanEvent(addDays(ws,offset),"yoga",phase==="taper"||phase==="recovery"?25:30,"Trail Coach · Yoga",mode,w+1,"Coach")));
    strengthSlots.forEach(slot=>{
      const kind=slot.kind,offset=slot.offset,letter=slot.letter;
      const isGym=strengthMode==="gym";
      const name=`Trail Coach · ${isGym?"Gymstyrka":"Hemstyrka"} ${letter}`;
      const mins=(phase==="taper"||phase==="recovery")?(isGym?30:20):(isGym?40:25);
      const ev=makePlanEvent(addDays(ws,offset),kind,mins,name,mode,w+1,"Coach");
      ev.strength_mode=strengthMode;
      ev.strength_steps=canonicalStrengthSteps(kind,strengthMode,strengthSets);
      ev.description=strengthStepsToGarminDescription(name,ev.strength_steps);
      localPlan.push(ev);
    });

    localPlan.push(makePlanEvent(addDays(ws,1),mode==="winter"?"ski_easy":"easy",easyProg[w],mode==="winter"?"Trail Coach · Lugn längd":"Trail Coach · Lugn trail",mode,w+1,"Coach"));
    localPlan.push(makePlanEvent(addDays(ws,3),mode==="winter"?"ski_quality":"hills",qualityProg[w],mode==="winter"?"Trail Coach · Längd Z3-block":"Trail Coach · Backuthållighet",mode,w+1,"Coach"));
    const longKind=mode==="winter"?"ski_long":"long";
    localPlan.push(makePlanEvent(longDate,longKind,longProg[w],mode==="winter"?"Trail Coach · Långpass längd":"Trail Coach · Lång trail",mode,w+1,"Coach"));
    localPlan.push(makePlanEvent(recoveryDate,"recovery",recProg[w],mode==="winter"?"Trail Coach · Kort återhämtningslöpning":"Trail Coach · Återhämtningslöpning",mode,w+1,"Coach"));
  }
  localPlan.sort((a,b)=>a.date.localeCompare(b.date));
  applyConstraintToLocalPlan({quiet:true});
  renderPlan();$("pushWeek1").disabled=false;$("pushAll4").disabled=false;
  const engine=phaseEngine();
  planMsg(`4 veckor byggda · fas ${phaseLabel(phase)} · läge ${mode==="winter"?"längdskidor":"trail"} · styrka ${strengthMode==="gym"?"fullt gym":"hemgym"} · ${strengthScheduleLabel()}. ${localPlan.length} pass lokalt. ${$("planPhase").value==="auto"?`Auto confidence ${engine.confidence}%.`:"Manuell fas."} Detta är ett lokalt utkast. Inget skrivs till Intervals förrän du väljer Publicera aktiv vecka.`,"ok");
}
function makePlanEvent(date,kind,mins,name,mode,week,source){
  return{
    date:iso(date),kind,mins:Math.round(mins),name,type:eventType(kind,mode),target:targetLabel(kind),
    description:makeDescription(kind,mins,mode),week,source,status:week===1?"READY":"ROADMAP",
    external_id:`tc2-${iso(date)}-${kind}`
  };
}
async function fetchPlan(){
  if(!apiKey)return;
  const start=parseDate($("planStart").value)||new Date(),oldest=iso(start),newest=iso(addDays(start,27));
  $("fetchPlan").disabled=true;planMsg("Hämtar kalenderhändelser från Intervals.icu …");
  try{
    const r=await icu(`/athlete/0/events?oldest=${oldest}&newest=${newest}`);
    if(!Array.isArray(r.data))throw new Error("Ogiltigt kalendersvar; det lokala utkastet behålls.");
    calendarEvents=r.data;
    const planned=calendarEvents.filter(e=>s(e,["category"],"")==="WORKOUT").map(e=>({
      id:e.id,event_id:e.id,date:dateOf(e),kind:"external",mins:Math.round((n(e,["moving_time"])||0)/60),
      name:s(e,["name"],"Planerat pass"),type:s(e,["type"],"Other"),target:"Intervals.icu",
      description:s(e,["description"],""),planned_load:n(e,["icu_training_load"]),week:0,source:"Intervals",status:"PUBLISHED",external_id:s(e,["external_id"],"")
    }));
    localPlan=planned;renderPlan();$("pushWeek1").disabled=true;$("pushAll4").disabled=true;
    planMsg(`${planned.length} planerade WORKOUT-händelser hämtade för perioden ${oldest}–${newest}.`,"ok");
  }catch(e){planMsg(`Kunde inte hämta planen: HTTP ${e?.status||"?"} ${e?.body||e?.message||""}`,"err")}
  finally{$("fetchPlan").disabled=false}
}
function defaultManualWorkoutName(type){
  const f=sportFamily(type);
  return f==="row"?"Roddmaskin":f==="ride"?"Inomhuscykel":f==="run"?"Eget löppass":f==="strength"?"Eget styrkepass":f==="ski"?"Eget skidpass":f==="yoga"?"Yoga":f==="hike"?"Vandring":"Eget pass";
}
function manualWorkoutDescription(type,mins,name){
  const m=Math.max(5,Math.round(Number(mins)||0)),f=sportFamily(type);
  if(f==="row"||f==="ride"){
    const label=f==="row"?"Roddmaskin":"Inomhuscykel";
    if(m<15)return `${label} · ${m} min\n- ${m}m Z1-Z2 HR intensity=active`;
    const warm=Math.min(5,Math.floor(m/4)),cool=warm,main=Math.max(5,m-warm-cool);
    return `${label} · ${m} min · låg impact\n- ${warm}m Z1 HR intensity=warmup\n- ${main}m Z2 HR intensity=active\n- ${cool}m Z1 HR intensity=cooldown`;
  }
  return `${m} min ${name}`;
}
function markPlanItemDirty(p,reason="edited"){
  if(!p)return;
  if(p.status==="PUBLISHED")p.status="READY";
  p._tc_dirty_reason=reason;
}
function publishablePlanItems(scope="week1",explicitItems=null){
  const raw=Array.isArray(explicitItems)?explicitItems:(scope==="all"?[...localPlan]:activeLocalWeekItems());
  return raw.filter(p=>p && p.status!=="PUBLISHED");
}

async function pushPlanScope(scope="week1",explicitItems=null){
  if(publishInFlight||refreshInFlight){planMsg("En synk eller publicering pågår redan.","warn");return false;}
  if(!apiKey){
    const t="Inte ansluten till Intervals.";
    planMsg(t,"warn");if($("publishResult"))$("publishResult").textContent=t;return false;
  }
  const selected=publishablePlanItems(scope,explicitItems);
  if(selected.some(p=>!TrailHealth.day(p.date)||!Number.isFinite(Number(p.mins))||Number(p.mins)<5||Number(p.mins)>360||!p.name?.trim())){planMsg("Utkastet innehåller ett ogiltigt pass. Kontrollera datum, namn och längd.","err");return false;}
  if(!selected.length){
    const t="Det finns inga opublicerade ändringar i den valda omfattningen.";
    planMsg(t,"warn");if($("publishResult"))$("publishResult").textContent=t;return false;
  }

  const manual=Array.isArray(explicitItems);publishInFlight=true;
  const buttons=["addCustom","pushAll4","pushWeek1","publishReady","tcPlanPublish","tcPlanRefresh","fetchPlan","connect","disconnect","refresh","generatePlan","createDraftQuick","clearPlan","importCoachPlan"].map($).filter(Boolean);const previous=buttons.map(b=>b.disabled);
  buttons.forEach(b=>b.disabled=true);
  const resultBox=$("publishResult"),cockpitBox=$("tcPlanActionMsg");
  const range=selected.map(x=>x.date).sort();
  const oldest=range[0],newest=range.at(-1);
  const progress=[];

  const showProgress=()=>{
    if(!resultBox)return;
    resultBox.innerHTML=`<b>Publicerar till Intervals …</b><div class="publish-checks">${
      progress.map(x=>`<div class="publish-check ${x.kind||""}">${esc(x.text)}</div>`).join("")
    }</div>`;
    resultBox.className="notice";if(cockpitBox){cockpitBox.innerHTML=resultBox.innerHTML;cockpitBox.className=resultBox.className;}
  };
  progress.push({text:`Förbereder ${selected.length} pass · ${oldest}–${newest}`});showProgress();

  try{
    // 1. Read current server state first.
    const existingR=await icu(`/athlete/0/events?oldest=${oldest}&newest=${newest}`);
    if(!Array.isArray(existingR.data))throw new Error("Ogiltigt kalendersvar före skrivning.");
    const existing=existingR.data.filter(isWorkoutEvent);
    progress.push({kind:"ok",text:`Läste ${existing.length} befintliga workouts från Intervals`});showProgress();

    let created=0,updated=0,writeErrors=0,pushWarnings=0;
    const touched=[];

    // 2. Deterministic writes: PUT known/matched event, POST new event.
    for(let i=0;i<selected.length;i++){
      const p=selected[i];
      try{
        const ex=resolveExistingPlannedEvent(existing,p);
        let response;
        if(ex){
          const ext=s(ex,["external_id"],"")||stablePlanExternalId(p);
          const payload=plannedEventPayload(p,ext);
          response=await icu(`/athlete/0/events/${encodeURIComponent(ex.id)}`,{method:"PUT",body:payload});
          updated++;
          progress.push({kind:"ok",text:`Uppdaterad: ${p.date} · ${p.name}`});
        }else{
          p.external_id=stablePlanExternalId(p);
          const payload=plannedEventPayload(p,p.external_id);
          response=await icu(`/athlete/0/events`,{method:"POST",body:payload});
          created++;
          progress.push({kind:"ok",text:`Skapad: ${p.date} · ${p.name}`});
        }
        const ev=response?.data&&typeof response.data==="object"?response.data:null;
        if(ev){
          p.event_id=ev.id??p.event_id;
          p.external_id=s(ev,["external_id"],"")||p.external_id||stablePlanExternalId(p);
          if(ev.push_errors){pushWarnings++;progress.push({kind:"warn",text:`Garmin push-varning: ${p.name}`})}
          touched.push({p,eventId:ev.id});
          if(!existing.some(x=>String(x.id)===String(ev.id)))existing.push(ev);
        }else{
          writeErrors++;progress.push({kind:"err",text:`Intervals returnerade inget event för ${p.name}`});
        }
      }catch(e){
        writeErrors++;
        progress.push({kind:"err",text:`Skrivfel ${p.date} · ${p.name}: HTTP ${e?.status||"?"} ${e?.body||e?.message||""}`});
      }
      showProgress();
    }

    // 3. Mandatory read-back. Never mark PUBLISHED before this succeeds.
    const verifyR=await icu(`/athlete/0/events?oldest=${oldest}&newest=${newest}`);
    if(!Array.isArray(verifyR.data))throw new Error("Ogiltigt verifieringssvar.");
    const server=verifyR.data.filter(isWorkoutEvent);
    let verified=0,failed=0;

    for(const p of selected){
      let ev=null;
      if(p.event_id!=null)ev=server.find(x=>String(x.id)===String(p.event_id));
      if(!ev&&p.external_id)ev=server.find(x=>s(x,["external_id"],"")===p.external_id);
      if(!ev){try{ev=resolveExistingPlannedEvent(server,p)}catch{ev=null}}
      let check=verifyPlanItemAgainstEvent(p,ev);

      if(check.ok && sportFamily(p.type)==="strength" && ev?.id!=null){
        let detail=ev;
        if(!strengthWorkoutStructured(detail)){
          try{
            const dr=await icu(`/athlete/0/events/${encodeURIComponent(ev.id)}`);
            if(dr?.data&&typeof dr.data==="object")detail={...ev,...dr.data};
          }catch{}
        }
        if(!strengthWorkoutStructured(detail)){
          check={ok:false,reason:"styrkepasset saknar strukturerade workout_doc-steg för Garmin"};
        }else{
          const leaves=workoutDocLeafCount(detail.workout_doc);
          progress.push({kind:"ok",text:`Garmin-steg verifierade: ${p.name} · ${leaves} strukturerade steg`});
          ev=detail;
        }
      }

      if(check.ok){
        verified++;p.status="PUBLISHED";
        p.event_id=ev.id??p.event_id;
        p.external_id=s(ev,["external_id"],"")||p.external_id;
      }else{
        failed++;p.status="READY";
        progress.push({kind:"err",text:`Verifiering misslyckad: ${p.date} · ${p.name}${check.reason?` · ${check.reason}`:""}`});
      }
    }

    // 4. Refresh visible Intervals view immediately.
    await fetchScheduleOverview({quiet:true});
    renderPlan();renderPlanCommandCenter();renderPlanCockpit();renderNextUp();

    const ok=failed===0&&writeErrors===0&&verified===selected.length;
    const summary=`${verified}/${selected.length} verifierade i Intervals · ${created} skapade · ${updated} uppdaterade`+
      (pushWarnings?` · ${pushWarnings} Garmin push-varning${pushWarnings===1?"":"ar"}`:"")+
      (failed||writeErrors?` · ${failed+writeErrors} fel`:"");
    progress.unshift({kind:ok?"ok":"err",text:summary});
    showProgress();
    if(resultBox)resultBox.className=`notice ${ok?"ok":"err"}`;if(cockpitBox){cockpitBox.innerHTML=resultBox?.innerHTML||summary;cockpitBox.className=`notice ${ok?"ok":"err"}`;}
    planMsg(ok?`Publicering verifierad. ${summary}`:`Publiceringen blev inte komplett. ${summary}` ,ok?"ok":"err");
    return ok;
  }catch(e){
    const text=`Publicering misslyckades före verifiering: HTTP ${e?.status||"?"} ${e?.body||e?.message||""}`;
    planMsg(text,"err");
    if(resultBox){resultBox.textContent=text;resultBox.className="notice err"}if(cockpitBox){cockpitBox.textContent=text;cockpitBox.className="notice err"}
    return false;
  }finally{
    publishInFlight=false;buttons.forEach((b,i)=>b.disabled=previous[i]);
    renderPlan();renderPlanCommandCenter();renderPlanCockpit();updateManualPublishButton();
  }
}

function garminTestMsg(text,kind=""){
  $("garminTestMsg").textContent=text;
  $("garminTestMsg").className="notice"+(kind?" "+kind:"");
}

async function sendGarminTest(){
  if(publishInFlight||refreshInFlight)return garminTestMsg("Vänta tills pågående synk/publicering är klar.","warn");
  if(!apiKey)return garminTestMsg("Anslut till Intervals.icu först.","err");
  const d=$("garminTestDate").value;
  if(!d)return garminTestMsg("Välj ett testdatum.","err");

  const event={
    start_date_local:d+"T00:00:00",
    category:"WORKOUT",
    type:"Run",
    name:"Garmin Sync Test · Lugn HR",
    description:"Garmin sync test\n- Uppvärmning 10m Z1 HR intensity=warmup\n- Lugn löpning 20m Z2 HR intensity=active\n- Nedvarvning 5m Z1 HR intensity=cooldown",
    moving_time:35*60,
    icu_training_load:Math.round((historicalLoadRate("TrailRun",42)?.rate||.86)*35*.94),
    target:"HR",
    external_id:`tc2-garmin-test-${d}`
  };

  $("sendGarminTest").disabled=true;
  garminTestMsg("Skapar testpasset i Intervals.icu …");
  try{
    const r=await icu("/athlete/0/events/bulk?upsert=true",{method:"POST",body:[event]});
    const e=Array.isArray(r.data)?r.data[0]:null;
    if(!e)throw new Error("Intervals returnerade inget event.");
    const structured=!!(e.workout_doc&&Array.isArray(e.workout_doc.steps)&&e.workout_doc.steps.length);
    const steps=structured?e.workout_doc.steps.length:0;
    const pushErrors=e.push_errors;
    garminTestMsg(
      `Intervals.icu tog emot testpasset. Event ID ${e.id||"—"}. `+
      `${structured?`Workout Builder tolkade det som strukturerat (${steps} steg).`:"VARNING: workout_doc saknar strukturerade steg."}`+
      `${pushErrors?`\nPush errors: ${JSON.stringify(pushErrors)}`:"\nInga push_errors rapporterades i API-svaret."}`+
      `\n\nNästa kontroll: öppna Garmin Connect → Kalender på ${d}. Om “Upload planned workouts” är aktiverat ska passet synas där och därefter på Enduro 3 efter synk.`,
      structured?"ok":"warn"
    );
    $("verifyGarminTest").disabled=false;
  }catch(e){
    garminTestMsg(`Testet misslyckades: HTTP ${e?.status||"?"} ${e?.body||e?.message||String(e)}`,"err");
  }finally{
    $("sendGarminTest").disabled=false;
  }
}


function garminStrengthTestMsg(text,kind=""){
  $("garminStrengthTestMsg").textContent=text;
  $("garminStrengthTestMsg").className="notice"+(kind?" "+kind:"");
}

async function sendGarminStrengthTest(){
  if(!apiKey)return garminStrengthTestMsg("Anslut till Intervals.icu först.","err");
  const d=$("garminTestDate").value;
  if(!d)return garminStrengthTestMsg("Välj ett testdatum.","err");

  const event={
    start_date_local:d+"T00:00:00",
    category:"WORKOUT",
    type:"WeightTraining",
    name:"Trail Coach · Garmin Styrketest",
    description:`Garmin styrketest 1x
- 8x Split squat per ben 50s press lap
- Vila 30s
- 8x Enbens RDL per ben 50s press lap
- Vila 30s
- 12x Enbens tåhävning per ben 45s press lap
- Vila 30s
- Sidoplanka 30s per sida 60s press lap

Tryck LAP när varje arbetssteg är klart.`,
    external_id:`tc2-garmin-strength-test-${d}`
  };

  $("sendGarminStrengthTest").disabled=true;
  garminStrengthTestMsg("Skapar styrketestet i Intervals.icu …");
  try{
    const r=await icu("/athlete/0/events/bulk?upsert=true",{method:"POST",body:[event]});
    const e=Array.isArray(r.data)?r.data[0]:null;
    if(!e)throw new Error("Intervals returnerade inget event.");
    const structured=!!(e.workout_doc&&Array.isArray(e.workout_doc.steps)&&e.workout_doc.steps.length);
    const steps=structured?e.workout_doc.steps.length:0;
    const pushErrors=e.push_errors;
    garminStrengthTestMsg(
      `Intervals.icu tog emot styrketestet. ${structured?`Strukturerat: ${steps} steg.`:"Workout_doc saknar strukturerade steg."}`+
      `${pushErrors?`\nPush errors: ${JSON.stringify(pushErrors)}`:"\nInga push_errors rapporterades."}`+
      `\n\nKontrollera Garmin Connect och sedan Enduro 3. Övningsnamn/reps ska visas som stegtext; LAP går vidare.`,
      structured&&!pushErrors?"ok":"warn"
    );
    $("verifyGarminStrengthTest").disabled=false;
  }catch(e){
    garminStrengthTestMsg(`Styrketestet misslyckades: HTTP ${e?.status||"?"} ${e?.body||e?.message||String(e)}`,"err");
  }finally{
    $("sendGarminStrengthTest").disabled=false;
  }
}

async function verifyGarminStrengthTest(){
  if(!apiKey)return;
  const d=$("garminTestDate").value;
  $("verifyGarminStrengthTest").disabled=true;
  garminStrengthTestMsg("Läser tillbaka styrketestet från Intervals.icu …");
  try{
    const r=await icu(`/athlete/0/events?oldest=${d}&newest=${d}`);
    const ev=Array.isArray(r.data)?r.data:[];
    const e=ev.find(x=>s(x,["external_id"],"")===`tc2-garmin-strength-test-${d}` || s(x,["name"],"")==="Trail Coach · Garmin Styrketest");
    if(!e)return garminStrengthTestMsg("Styrketestet hittades inte i Intervals.icu.","err");
    const structured=!!(e.workout_doc&&Array.isArray(e.workout_doc.steps)&&e.workout_doc.steps.length);
    garminStrengthTestMsg(
      `Styrketestet finns i Intervals.icu. ${structured?`${e.workout_doc.steps.length} strukturerade steg.`:"Ej strukturerat."}`+
      `${e.push_errors?`\nPush errors: ${JSON.stringify(e.push_errors)}`:"\nInga push_errors rapporteras."}`,
      structured&&!e.push_errors?"ok":"warn"
    );
  }catch(e){
    garminStrengthTestMsg(`Kontrollen misslyckades: HTTP ${e?.status||"?"} ${e?.body||e?.message||""}`,"err");
  }finally{
    $("verifyGarminStrengthTest").disabled=false;
  }
}

async function verifyGarminTest(){
  if(!apiKey)return;
  const d=$("garminTestDate").value;
  $("verifyGarminTest").disabled=true;
  garminTestMsg("Läser tillbaka testpasset från Intervals.icu …");
  try{
    const r=await icu(`/athlete/0/events?oldest=${d}&newest=${d}`);
    const ev=Array.isArray(r.data)?r.data:[];
    const e=ev.find(x=>s(x,["external_id"],"")===`tc2-garmin-test-${d}` || s(x,["name"],"")==="Garmin Sync Test · Lugn HR");
    if(!e){
      garminTestMsg("Testpasset hittades inte i Intervals.icu-kalendern på valt datum.","err");
      return;
    }
    const structured=!!(e.workout_doc&&Array.isArray(e.workout_doc.steps)&&e.workout_doc.steps.length);
    const pushErrors=e.push_errors;
    garminTestMsg(
      `Testpasset finns kvar i Intervals.icu. Event ID ${e.id||"—"}. `+
      `${structured?`Strukturerat workout_doc: ${e.workout_doc.steps.length} steg.`:"Workout_doc är inte strukturerat."}`+
      `${pushErrors?`\nPush errors: ${JSON.stringify(pushErrors)}`:"\nInga push_errors rapporteras av Intervals."}`+
      `\n\nAppen kan verifiera Intervals-sidan av kedjan men har inte direkt åtkomst till ditt Garmin Connect-konto. Kontrollera därför Garmin Connect-kalendern och Enduro 3.`,
      structured&&!pushErrors?"ok":"warn"
    );
  }catch(e){
    garminTestMsg(`Kontrollen misslyckades: HTTP ${e?.status||"?"} ${e?.body||e?.message||""}`,"err");
  }finally{
    $("verifyGarminTest").disabled=false;
  }
}

async function addCustom(){
  const d=$("customDate").value;
  let name=$("customName").value.trim();
  const mins=Number($("customMins").value),type=$("customType").value;
  if(publishInFlight||refreshInFlight)return planMsg("Vänta tills pågående synk/publicering är klar.","warn");
  if(!TrailHealth.day(d)||!Number.isFinite(mins)||mins<5||mins>360)return planMsg("Fyll i giltigt datum och 5–360 minuter för eget pass.","warn");
  if(!name)name=defaultManualWorkoutName(type);

  const item={
    date:d,kind:"custom",mins:Math.round(mins),name,type,
    target:["row","ride"].includes(sportFamily(type))?"Z1–Z2 HR":"Eget",
    description:manualWorkoutDescription(type,mins,name),
    source:"Eget",status:"READY"
  };
  item.external_id=stablePlanExternalId(item);
  localPlan.push(item);
  localPlan.sort((a,b)=>a.date.localeCompare(b.date));

  const ws=iso(weekStart(parseDate(d)));
  setSelectedPlanWeek(ws);
  renderPlan();renderPlanCommandCenter();renderPlanCockpit();
  $("pushWeek1").disabled=!apiKey;$("pushAll4").disabled=!apiKey;

  if(!apiKey){
    planMsg(`${name} sparat lokalt på ${d}. Anslut till Intervals och publicera vald vecka när du vill.`,"warn");
    updateManualPublishButton();
    return false;
  }

  const btn=$("addCustom");
  btn.disabled=true;btn.textContent="Publicerar …";
  planMsg(`Publicerar ${name} till Intervals …`,"");
  try{
    const ok=await pushPlanScope("manual",[item]);
    if(ok){
      planMsg(`${name} publicerad och verifierad i Intervals.`,"ok");
      $("customName").value="";
      return true;
    }
    planMsg(`${name} ligger kvar som lokalt utkast. Se publiceringsloggen för Intervals-felet.`,"err");
    return false;
  }finally{
    btn.disabled=false;updateManualPublishButton();
  }
}
function updateManualPublishButton(){
  const btn=$("addCustom");if(!btn)return;
  btn.textContent=apiKey?"Lägg till & publicera":"Spara lokalt";
}
function renderPlan(){
  const tbody=$("planRows"),cards=$("planCards");
  if(!localPlan.length){
    tbody.innerHTML='<tr><td colspan="8" class="small">Ingen plan ännu.</td></tr>';
    if(cards)cards.innerHTML='<div class="small">Ingen plan ännu.</div>';
    $("planSummary").innerHTML="";
    return
  }
  tbody.innerHTML=localPlan.map((p,i)=>{
    const st=p.status||((planWeekNumber(p)===1)?"READY":"ROADMAP");
    const stClass=st==="PUBLISHED"?"positive":st==="READY"?"":"small";
    const stLabel=st==="PUBLISHED"?"Publicerad":st==="READY"?"Nästa vecka":"Roadmap";
    return `<tr class="planrow">
    <td><input class="dateinput" type="date" value="${esc(p.date)}" data-i="${i}" data-field="date"></td>
    <td class="${stClass}">${stLabel}</td>
    <td><span class="badge ${eventBadge(p.type)}">${esc(p.type)}</span></td>
    <td><input value="${esc(p.name)}" data-i="${i}" data-field="name"></td>
    <td class="num"><input class="minsinput" type="number" min="5" max="360" value="${p.mins||0}" data-i="${i}" data-field="mins"></td>
    <td>${esc(p.target)}${estimatePlannedTrainingLoad(p)!=null?`<div class="pairing-load">Pair load ~${estimatePlannedTrainingLoad(p)}</div>`:""}</td><td>${esc(p.source)}</td>
    <td>${st==="PUBLISHED"?`<span class="small">Hantera i Intervals</span>`:`<button class="danger" data-remove="${i}">×</button>`}</td></tr>`;
  }).join("");

  if(cards){
    cards.innerHTML=localPlan.map((p,i)=>{
      const st=p.status||((planWeekNumber(p)===1)?"READY":"ROADMAP");
      const stLabel=st==="PUBLISHED"?"Publicerad":st==="READY"?"Nästa vecka":"Roadmap";
      const stClass=st==="PUBLISHED"?"positive":st==="READY"?"":"small";
      const d=parseDate(p.date),weekMin=iso(weekStart(d)),weekMax=iso(addDays(weekStart(d),6));
      return `<div class="plan-mobile-card">
        <div class="plan-mobile-top">
          <div class="plan-mobile-date-editor">
            <input type="date" value="${esc(p.date)}" min="${weekMin}" max="${weekMax}" data-mobile-date="${i}" aria-label="Flytta ${esc(p.name)} inom veckan">
            <div class="plan-mobile-date-help">Flytta inom ${weekMin}–${weekMax}</div>
          </div>
          <div class="plan-mobile-status ${stClass}">${stLabel}</div>
        </div>
        <div class="plan-mobile-name">${esc(p.name)}</div>
        <div class="plan-mobile-meta">
          <span class="badge ${eventBadge(p.type)}">${esc(p.type)}</span>
          <span>${Math.round(p.mins||0)} min</span>
          <span>${esc(p.target)}</span>
          ${estimatePlannedTrainingLoad(p)!=null?`<span class="pairing-load">Load ~${estimatePlannedTrainingLoad(p)}</span>`:""}
          <span>${esc(p.source)}</span>
        </div>
        <div class="plan-mobile-actions">${st==="PUBLISHED"?`<span class="small">Hantera borttagning i Intervals</span>`:`<button class="danger" data-mobile-remove="${i}">Ta bort</button>`}</div>
      </div>`;
    }).join("");
    cards.querySelectorAll("input[data-mobile-date]").forEach(el=>el.addEventListener("change",e=>{
      if(publishInFlight){renderPlan();return;}
      const i=Number(e.currentTarget.dataset.mobileDate);
      const current=localPlan[i];
      if(!current)return;
      const oldWeek=iso(weekStart(parseDate(current.date)));
      const newDate=String(e.currentTarget.value||"").slice(0,10);
      const newWeek=newDate?iso(weekStart(parseDate(newDate))):"";
      if(!newDate||oldWeek!==newWeek){
        planMsg("Passet kan flyttas måndag–söndag inom samma vecka. För flytt till annan vecka: använd Intervals eller bygg om roadmapen.","warn");
        renderPlan();
        return;
      }
      current.date=newDate;
      markPlanItemDirty(current,"date");
      localPlan.sort((a,b)=>a.date.localeCompare(b.date));
      renderPlan();
      planMsg(`Pass flyttat till ${newDate}. Ändringen följer med när veckan skickas till Intervals.`,"ok");
    }));

    cards.querySelectorAll("button[data-mobile-remove]").forEach(el=>el.addEventListener("click",e=>{
      if(publishInFlight)return;
      const i=Number(e.currentTarget.dataset.mobileRemove),p=localPlan[i];
      if(p?.status==="PUBLISHED")return planMsg("Publicerade pass tas inte bort lokalt. Ta bort dem i Intervals eller ändra dem och publicera på nytt.","warn");
      localPlan.splice(i,1);
      renderPlan();
      $("pushWeek1").disabled=!localPlan.length||!apiKey;
      $("pushAll4").disabled=!localPlan.length||!apiKey;
    }));
  }

  tbody.querySelectorAll("input[data-field]").forEach(el=>el.addEventListener("change",e=>{
    if(publishInFlight){renderPlan();return;}
    const i=Number(e.target.dataset.i),f=e.target.dataset.field,v=f==="mins"?Number(e.target.value):e.target.value,p=localPlan[i];
    if(!p||(f==="date"&&!TrailHealth.day(v))||(f==="mins"&&(!Number.isFinite(v)||v<5||v>360))||(f==="name"&&!v.trim())){planMsg("Ogiltig ändring. Kontrollera fältet.","warn");renderPlan();return;}
    p[f]=v;if(f==="mins")p.description=makeDescription(p.kind,v,resolveMode(p.date));
    markPlanItemDirty(p,f);
    localPlan.sort((a,b)=>a.date.localeCompare(b.date));renderPlan();
  }));
  tbody.querySelectorAll("button[data-remove]").forEach(el=>el.addEventListener("click",e=>{
    if(publishInFlight)return;
    const i=Number(e.currentTarget.dataset.remove),p=localPlan[i];
    if(p?.status==="PUBLISHED")return planMsg("Publicerade pass tas inte bort lokalt. Ta bort dem i Intervals eller ändra dem och publicera på nytt.","warn");
    localPlan.splice(i,1);renderPlan();$("pushWeek1").disabled=!localPlan.length||!apiKey;$("pushAll4").disabled=!localPlan.length||!apiKey;
  }));
  const start=localPlan.map(x=>x.date).sort()[0],ws=weekStart(parseDate(start));
  const sums=[1,2,3,4].map(w=>{
    const list=localPlan.filter(p=>{const d=parseDate(p.date),wStart=addDays(ws,(w-1)*7),wEnd=addDays(wStart,7);return d>=wStart&&d<wEnd});
    return{w,n:list.length,mins:list.reduce((q,p)=>q+(Number(p.mins)||0),0),long:list.filter(p=>p.kind==="long"||p.kind==="ski_long").reduce((m,p)=>Math.max(m,p.mins||0),0)}
  });
  $("planSummary").innerHTML=sums.map(x=>`<div class="mini"><div class="v">${Math.round(x.mins)} min</div><div class="l">Vecka ${x.w} · ${x.n} pass${x.long?` · lång ${x.long}m`:""} · ${x.w===1?"AKTIV":"ROADMAP"}</div></div>`).join("");
  const weekDirty=activeLocalWeekItems().some(x=>x.status!=="PUBLISHED");
  const anyDirty=localPlan.some(x=>x.status!=="PUBLISHED");
  if($("pushWeek1"))$("pushWeek1").disabled=!apiKey||!weekDirty;
  if($("pushAll4"))$("pushAll4").disabled=!apiKey||!anyDirty;
  renderPlanCommandCenter();
  renderPlanCockpit();
}
function clearPlan(){localPlan=[];importedCoachPlan=null;renderPlan();renderCoachImport();renderPlanCommandCenter();renderCoachFlow();$("pushWeek1").disabled=true;$("pushAll4").disabled=true;planMsg("Lokal plan rensad.")}


function snapshotMessage(text,kind=""){
  $("snapshotMsg").textContent=text;
  $("snapshotMsg").className="notice"+(kind?" "+kind:"");
}
function importMessage(text,kind=""){
  $("coachImportMsg").textContent=text;
  $("coachImportMsg").className="notice"+(kind?" "+kind:"");
}


function roadmapState(){
  const weeks=[...new Set((localPlan||[]).map(p=>iso(weekStart(parseDate(p.date)))))]
    .sort();
  const count=weeks.length;
  return{
    local_plan_workouts:(localPlan||[]).length,
    weeks_present:count,
    week_starts:weeks,
    has_four_week_roadmap:count>=4,
    status:count===0?"not_created":count===1?"one_week_only":count>=4?"four_week_roadmap":"partial_roadmap",
    note:count===0
      ?"Ingen lokal roadmap har skapats. Intervals-schemaöversikten används för aktuell/kommande träning."
      :count===1
        ?"En aktiv vecka finns lokalt; ingen fyraveckorsroadmap har skapats."
        :count>=4
          ?"Fyra eller fler veckor finns i lokal roadmap."
          :`${count} veckor finns lokalt; roadmapen är ofullständig.`
  };
}

function complianceSummary(){
  const feedback=feedbackSummary(28);
  const w=scheduleWindow(),today=iso(new Date());
  const overviewEvents=(scheduleEvents||[]).filter(isWorkoutEvent)
    .filter(e=>dateOf(e)>=iso(w.start)&&dateOf(e)<=iso(w.end));
  const dueEvents=(scheduleEvents||[]).filter(isWorkoutEvent)
    .filter(e=>dateOf(e)>=ago(27)&&dateOf(e)<=today);
  const eventIds=new Set(dueEvents.map(eventId).filter(Boolean));

  const pairedActivities=recentActivities(28).filter(a=>pairedEventId(a)&&eventIds.has(pairedEventId(a)));
  const pairedEventIds=new Set(pairedActivities.map(pairedEventId));
  const candidates=recentActivities(28)
    .filter(a=>!pairedEventId(a))
    .map(a=>({activity:a,match:bestPairingCandidate(a,dueEvents)}))
    .filter(x=>x.match!=null);

  const candidateEventIds=new Set(candidates.map(x=>eventId(x.match.event)).filter(Boolean));
  const accounted=new Set([...pairedEventIds,...candidateEventIds]);
  const missedPast=dueEvents.filter(e=>dateOf(e)<today&&!accounted.has(eventId(e)));

  return{
    planned_in_schedule_overview:overviewEvents.length,
    planned_due_last_28d:dueEvents.length,
    intervals_paired_count:pairedEventIds.size,
    trailcoach_candidate_match_count:candidateEventIds.size,
    unaccounted_past_planned_count:missedPast.length,
    estimated_plan_coverage_percent:dueEvents.length?100*accounted.size/dueEvents.length:null,
    garmin_execution_score_count:feedback.execution_score_count,
    garmin_avg_execution_score_percent:feedback.avg_execution_score,
    intervals_compliance_count:feedback.compliance_count,
    intervals_avg_compliance_percent:feedback.avg_compliance,
    rpe_count:feedback.rpe_count,avg_rpe:feedback.avg_rpe,
    feel_count:feedback.feel_count,avg_feel:feedback.avg_feel,
    note:"Intervals compliance is only averaged for actually paired activities. Trail Coach candidate matches are reported separately and never treated as official Intervals pairing."
  };
}

function coachSnapshot(){
  const sorted=[...activities].sort((a,b)=>dateOf(b).localeCompare(dateOf(a)));
  return{
    schema:"trailcoach-2026-27-coach-snapshot-v3",
    app_version:APP_VERSION,
    generated_at:new Date().toISOString(),
    training_preferences:planPreferencesFromUi(),
    temporary_constraint:constraintFromUi(),
    external_vo2_reference:currentExternalVo2Ref(),
    trail_engine:{
      current:trailEngineAt(new Date()),
      days_28_ago:trailEngineAt(dateAtOffset(28)),
      interpretation:"Trail Engine is a transparent Trail Coach 0–100 durability/aerobic index, not VO2max ml/kg/min."
    },
    goals:(raceGoals&&raceGoals.length)?raceGoals:defaultGoals(),
    primary_goal:primaryGoal(),
    phase_engine:phaseEngine(),
    race_readiness:raceReadinessProfile(),
    daily_checkins:Object.values(dailyCheckins).filter(x=>x.date>=ago(13)).sort((a,b)=>a.date.localeCompare(b.date)),
    planning_model:"adaptive weekly review + race-goal phase engine + optional 4-week roadmap",
    roadmap_status:roadmapState(),
    current_state:currentLoadState(),
    health_history:tc3History(365),
    health_recovery:{
      engine:recoveryEngine(),
      latest:Object.fromEntries(Object.keys(WELLNESS_METRICS).map(k=>[k,latestMetric(k)])),
      averages:{
        days_7:Object.fromEntries(Object.keys(WELLNESS_METRICS).map(k=>[k,metricAverage(k,7)])),
        days_28:Object.fromEntries(Object.keys(WELLNESS_METRICS).map(k=>[k,metricAverage(k,28)])),
        days_90:Object.fromEntries(Object.keys(WELLNESS_METRICS).map(k=>[k,metricAverage(k,90)]))
      },
      field_inventory_28d:wellnessInventory(28),
      note:"readiness is treated as an Intervals field and is not assumed to equal Garmin Training Readiness"
    },
    data_audit:{
      athlete_wellness_keys:Array.isArray(athleteProfile?.icu_wellness_keys)?athleteProfile.icu_wellness_keys:[],
      diagnostics:healthDataDiagnostics(),
      raw_wellness_fields_28d:rawWellnessAudit(28),
      activity_custom_fields_28d:activityCustomFieldAudit(28),
      note:"Raw and custom field inventories are included so new Intervals/Garmin fields can be detected even before Trail Coach has explicit UI support."
    },
    periods:{
      days_7:sumActivities(recentActivities(7)),
      days_28:sumActivities(recentActivities(28)),
      days_90:sumActivities(recentActivities(90))
    },
    wellness:{
      days_7:wellnessSummary(7),
      days_28:wellnessSummary(28),
      days_90:wellnessSummary(90)
    },
    run_hr_zones_28d:hrZoneSummary(28),
    weekly_8w:weeklyData(8),
    compliance:complianceSummary(),
    pairing_model:{
      strategy:"same sport + explicit moving_time + historical load calibration",
      run_load_rate_42d:historicalLoadRate("TrailRun",42),
      note:"paired_event_id is the only official Intervals pair signal used by Trail Coach. Heuristic candidates are reported separately and never treated as official pairing."
    },
    activity_feedback_28d:feedbackSummary(28),
    strength_28d:strengthVolumeSummary(28),
    recent_activities:sorted.slice(0,60).map(a=>({
      id:a.id,date:dateOf(a),name:s(a,["name"],""),type:typeOf(a),minutes:secs(a)/60,
      distance_km:km(a),elevation_m:elevation(a),training_load:load(a),
      avg_hr:n(a,["average_heartrate"]),max_hr:n(a,["max_heartrate"]),
      hr_zones_minutes:(a.icu_hr_zone_times||[]).map(x=>(Number(x)||0)/60),
      icu_rpe:n(a,["icu_rpe"]),feel:n(a,["feel"]),feel_label:feelLabel(n(a,["feel"])),
      garmin_execution_score_percent:garminExecutionScoreFromActivity(a),
      intervals_plan_compliance_percent:pairedIntervalsComplianceValue(a),
      pairing:pairingStateForActivity(a,scheduleEvents),
      paired_event_id:a.paired_event_id??null,session_rpe:n(a,["session_rpe"]),
      decoupling:n(a,["decoupling"]),icu_intensity:n(a,["icu_intensity"]),
      variability_index:n(a,["icu_variability_index"]),average_stride_m:n(a,["average_stride"]),
      efficiency_factor:n(a,["icu_efficiency_factor"]),
      gap_mps:n(a,["gap"]),average_temp_c:n(a,["average_temp"]),min_temp_c:n(a,["min_temp"]),max_temp_c:n(a,["max_temp"]),
      calories:n(a,["calories"]),hr_recovery:a.icu_hrr??null,
      hr_load:n(a,["hr_load"]),pace_load:n(a,["pace_load"]),power_load:n(a,["power_load"]),
      source:s(a,["source"],""),device_name:s(a,["device_name"],""),kg_lifted:n(a,["kg_lifted"]),
      strength_fit:isStrength(a)?(strengthFitCache[String(a.id)]||null):null,
      custom_fields:a.customFields??null
    })),
    local_plan:localPlan,
    roadmap_4_weeks:roadmapState().has_four_week_roadmap?localPlan:[],
    schedule_overview_events:scheduleEvents.filter(isWorkoutEvent).map(e=>({
      id:e.id,date:dateOf(e),name:s(e,["name"],""),type:typeOf(e),
      minutes:scheduleEventMinutes(e),planned_load:n(e,["icu_training_load"]),
      external_id:s(e,["external_id"],"")
    })),
    calendar_events:calendarEvents.filter(e=>dateOf(e)>=ago(14)).map(e=>({
      id:e.id,date:dateOf(e),category:s(e,["category"],""),type:s(e,["type"],""),
      name:s(e,["name"],""),description:s(e,["description"],""),external_id:s(e,["external_id"],"")
    })),
    requested_coach_output_schema:{
      schema:"trailcoach-2026-27-coach-plan-v1",
      week_start:"YYYY-MM-DD",
      decision:"progress | maintain | deload | modify",
      reason:"short explanation",
      compliance_percent:"number or null",
      load_signal:"green | amber | red",
      notes:["string"],
      allowed_types:["TrailRun","Run","WeightTraining","NordicSki","Yoga","Hike","Rowing","Ride"],
      workouts:[{
        date:"YYYY-MM-DD",type:"Run | TrailRun | WeightTraining | NordicSki | Yoga | Hike | Rowing | Ride",
        name:"string",minutes:"number",target:"string",description:"Intervals workout text",
        planned_load:"optional number; leave null to let Trail Coach estimate pairing load",
        strength_mode:"optional: home | gym",
        strength_steps:"REQUIRED for WeightTraining: [{exercise,reps,reps_per_side,seconds,rest_seconds,notes}]. Include complete steps for every planned Gymstyrka A, B and/or C.", allowed_types:["TrailRun","Run","WeightTraining","Yoga","NordicSki","Hike","Rowing","Ride"]
      }]
    }
  };
}

async function exportSnapshot(){
  if(!activities.length&&!wellness.length&&!tc3BloodPressure.length)return snapshotMessage("Ingen data laddad.","err");
  const btn=$("exportSnapshot");if(btn)btn.disabled=true;
  snapshotMessage("Förbereder snapshot · hämtar Garmin styrkeset från FIT …","warn");
  try{
    await hydrateStrengthFitData(28).catch(()=>0);
    const payload=coachSnapshot();
    if(!payload?.training_preferences||!payload?.temporary_constraint||!payload?.strength_28d||payload.health_history?.daily?.length!==365)throw new Error("Snapshot-kontraktet är ofullständigt.");
    const shortDate=iso(new Date()).replaceAll("-","").slice(2),name=`TC_Snap_${shortDate}.json`;tc3SnapshotFile=tc3MakeFile(payload,name);tc3Download(tc3SnapshotFile,name);$("tc3ShareSnapshot").disabled=!tc3CanShare(tc3SnapshotFile);
    snapshotMessage(`Coach Snapshot ${APP_VERSION} skapad · 365 kalenderdagar, ${payload.health_history.intervals_days_with_record} Intervals-dagar och ${payload.health_history.manual_bp_days} lokala blodtrycksdagar.`,"ok");
  }catch(e){
    snapshotMessage(`Snapshot kunde inte skapas: ${e?.message||String(e)}`,"err");
  }finally{if(btn)btn.disabled=!apiKey;}
}

async function copyCoachPrompt(){
  const text="Analysera bifogad Trail Coach Snapshot. Använd health_history för daterade mätvärden och datatäckning; jämför HRV, vilopuls och sömn över tid, håll rMSSD och SDNN åtskilda och lokala blodtrycksmätningar separata från Intervals. Null betyder saknas, förutsätt inte normalvärde. Gör ingen medicinsk diagnos eller träningsklarering från blodtryck eller Recovery-score. Ignorera gamla signaler som om de vore aktuella. Bedöm mål/A-lopp, automatisk fas, Race Readiness, genomförande, CTL/ATL/Form, Trail Recovery, Trail Engine, Garmin VO₂max och eventuell extern VO₂-referens som separata estimat, HRV, vilopuls, sömn, subjektiv check-in, löpvolym, höjdmeter, zonfördelning, långpass, yoga och styrka. För styrka: använd strength_28d, kg_lifted, strength_fit set/reps/vikt och session-RPE när de finns; bedöm inte styrkebelastning enbart från puls/HR-load. Respektera training_preferences för antal/dagar för Gym A/B/C och yoga. Yoga är primärt återhämtning/stretch. Respektera temporary_constraint strikt: vid no_running ska inga löppass ordineras förrän begränsningen löpt ut; använd låg-impact-alternativ som rodd/inomhuscykel endast om de är smärtfria. Vid no_trail ska teknisk trail undvikas. Använd Garmin/Intervals post-workout feedback när den finns: icu_rpe, feel, validerat Garmin Execution Score, officiell Intervals-parning via paired_event_id och Trail Coach pairing candidates som separata mått, session_rpe och decoupling. Skilj på faktiska Intervals-fält och härledda Trail Coach-signaler. Justera nästa vecka. Om roadmap_status visar att ingen 4-veckorsroadmap skapats ska du inte anta att vecka 2–4 finns. För varje WeightTraining-pass ska strength_steps alltid fyllas i. Om Gymstyrka A/B/C planeras ska varje valt pass ha kompletta steg. Skapa en CoachPlan.json enligt requested_coach_output_schema.";
  try{
    await navigator.clipboard.writeText(text);
    snapshotMessage("Instruktionen är kopierad. Ladda upp snapshot-filen i ChatGPT och klistra in instruktionen.","ok");
  }catch{
    snapshotMessage(text,"warn");
  }
}

function renderCoachImport(){
  if(!importedCoachPlan){
    $("coachDecision").textContent="—";$("coachWeek").textContent="—";$("coachCompliance").textContent="—";$("coachRisk").textContent="—";
    $("coachReason").textContent="Ingen coachanalys importerad.";return;
  }
  $("coachDecision").textContent=s(importedCoachPlan,["decision"],"—");
  $("coachWeek").textContent=s(importedCoachPlan,["week_start"],"—");
  const cp=n(importedCoachPlan,["compliance_percent"]);
  $("coachCompliance").textContent=cp==null?"—":`${Math.round(cp)}%`;
  $("coachRisk").textContent=s(importedCoachPlan,["load_signal"],"—");
  $("coachReason").textContent=s(importedCoachPlan,["reason"],"Ingen motivering.");
}


function strengthStepsToDescription(name,steps){
  return strengthStepsToGarminDescription(name,steps);
}

function validateCoachWorkouts(workouts,weekStartValue){
  if(!Array.isArray(workouts)||!workouts.length||workouts.length>100)return {error:"CoachPlan måste innehålla 1–100 träningspass."};
  const types=new Set(["TrailRun","Run","WeightTraining","NordicSki","Yoga","Hike","Rowing","Ride"]),keys=new Set(),out=[];
  const ws=weekStartValue?TrailHealth.day(weekStartValue):null;if(weekStartValue&&!ws)return {error:"CoachPlan har ogiltigt startdatum."};
  for(let i=0;i<workouts.length;i++){const w=workouts[i],date=TrailHealth.day(w?.date),minutes=TrailHealth.number(w?.minutes),name=typeof w?.name==="string"?w.name.trim():"",type=w?.type;
    if(!date||!types.has(type)||!name||name.length>200||minutes==null||minutes<5||minutes>360)return {error:`Pass ${i+1}: ogiltigt datum, sport, namn eller längd (5–360 minuter). Ingen plan har ändrats.`};
    if(ws&&(date<ws||date>TrailHealth.addDay(ws,27)))return {error:`Pass ${i+1}: datum utanför planens fyra veckor.`};
    const key=`${date}|${sportFamily(type)}|${name.toLowerCase()}`;if(keys.has(key))return {error:`Pass ${i+1}: dubblerat pass. Ingen plan har ändrats.`};keys.add(key);out.push({...w,date,name,type,minutes:Math.round(minutes)});
  }
  return {workouts:out};
}
async function importCoachPlan(){
  if(publishInFlight||refreshInFlight)return importMessage("Vänta tills pågående synk/publicering är klar.","warn");
  const input=$("coachPlanFile");
  const file=input.files?.[0];
  if(!file)return importMessage("Välj CoachPlan.json som du fått tillbaka från ChatGPT.","warn");

  if(file.size>5*1024*1024){input.value="";return importMessage("CoachPlan är för stor (max 5 MB).","err");}
  let obj;
  try{
    obj=JSON.parse(await file.text());
  }catch{
    input.value="";
    return importMessage("Filen är inte giltig JSON.","err");
  }

  const schema=String(obj?.schema||"");
  const isSnapshot=schema.startsWith("trailcoach-2026-27-coach-snapshot-");
  const isFullExport=schema.startsWith("trailcoach-2026-27-export-");
  const acceptedPlanSchemas=new Set([
    "trailcoach-2026-27-coach-plan-v1",
    "trailcoach-2026-27-coach-plan-v2"
  ]);

  if(isSnapshot){
    input.value="";
    return importMessage(
      `Du valde en Coach Snapshot (${schema}). Det är exportfilen FRÅN Trail Coach. `+
      `Ladda upp den i ChatGPT för analys och importera sedan filen CoachPlan.json som du får tillbaka.`,
      "warn"
    );
  }
  if(isFullExport){
    input.value="";
    return importMessage(
      `Du valde en full dataexport (${schema}), inte en CoachPlan. `+
      `Exportera Coach Snapshot under steg 1, analysera den i ChatGPT och importera CoachPlan.json här.`,
      "warn"
    );
  }
  if(!acceptedPlanSchemas.has(schema)){
    input.value="";
    return importMessage(
      `Okänd Coach-fil: ${schema||"schema saknas"}. `+
      `Förväntar CoachPlan från ChatGPT (${[...acceptedPlanSchemas].join(" eller ")}).`,
      "err"
    );
  }
  if(!Array.isArray(obj.workouts)){
    input.value="";
    return importMessage("CoachPlan känns igen men saknar workouts-array.","err");
  }

  const validated=validateCoachWorkouts(obj.workouts,obj.week_start);
  if(validated.error){input.value="";return importMessage(validated.error,"err");}
  const normalized=[];
  for(const w of validated.workouts){
    const isStrength=String(w.type).toLowerCase().includes("weight")||String(w.type).toLowerCase().includes("strength");
    const mode=String(w.strength_mode||"") || (String(w.name).toLowerCase().includes("gym")?"gym":"home");
    const skind=strengthKindFromName(w.name);
    const suppliedSteps=Array.isArray(w.strength_steps)&&w.strength_steps.length?w.strength_steps:null;
    const strengthSteps=isStrength ? (suppliedSteps || (skind?canonicalStrengthSteps(skind,mode,2):null)) : null;
    const item={
      date:String(w.date).slice(0,10),
      kind:skind||"coach",
      mins:Number(w.minutes),
      name:String(w.name),
      type:String(w.type),
      target:String(w.target||"Coach"),
      planned_load:n(w,["planned_load","icu_training_load","training_load"]),
      strength_mode:isStrength?mode:null,
      strength_steps:strengthSteps,
      description:isStrength
        ? (strengthStepsToGarminDescription(String(w.name),strengthSteps) || strengthDescriptionFromName(String(w.name),2,mode) || String(w.description||`${w.minutes} min ${w.name}`))
        : String(w.description||`${w.minutes} min ${w.name}`),
      week:1,source:"ChatGPT Coach",status:"READY",
      external_id:null,event_id:null
    };
    if(isStrength)ensureStrengthPlanStructure(item,2);
    normalized.push(item);
  }

  if(!normalized.length){
    input.value="";
    return importMessage("CoachPlan innehåller inga giltiga träningspass.","err");
  }

  // Link imported coach changes to already published Intervals events when possible.
  for(const p of normalized){
    let ex;try{ex=resolveExistingPlannedEvent(scheduleEvents,p);}catch(e){input.value="";return importMessage(e.message||"Flera matchande kalenderpass; granska först.","err");}
    if(ex){
      p.event_id=ex.id;
      p.external_id=s(ex,["external_id"],"")||stablePlanExternalId(p);
    }else{
      p.external_id=stablePlanExternalId(p);
    }
  }

  if(publishInFlight||refreshInFlight){input.value="";return importMessage("Synk pågår; importera filen när den är klar.","warn");}
  importedCoachPlan=obj;

  // Replace only next-week / READY items; keep week 2–4 as roadmap.
  const futureRoadmap=localPlan.filter(p=>planWeekNumber(p)>1 && p.status!=="READY");
  localPlan=[...normalized,...futureRoadmap].sort((a,b)=>a.date.localeCompare(b.date));
  applyConstraintToLocalPlan({quiet:true});
  selectedPlanWeekStart=null;
  renderPlan();renderCoachImport();renderPlanCommandCenter();renderPlanCockpit();renderCoachFlow();
  $("pushWeek1").disabled=!apiKey;
  $("pushAll4").disabled=!apiKey;
  input.value="";
  importMessage(
    `CoachPlan importerad: ${normalized.length} pass är redo som lokalt utkast. `+
    `Gå till Plan och välj Publicera aktiv vecka när du har granskat ändringarna.`,
    "ok"
  );
}

function exportData(){
  const payload={
    schema:"trailcoach-2026-27-export-v1",
    generated_at:new Date().toISOString(),
    source:"Intervals.icu",
    loaded_range_days:Number($("days").value),
    activities_count:activities.length,
    wellness_count:wellness.length,
    activities,wellness,
    health_history:tc3History(365),
    athlete_profile:athleteProfile,
    data_audit:{diagnostics:healthDataDiagnostics(),raw_wellness_fields_28d:rawWellnessAudit(28),activity_custom_fields_28d:activityCustomFieldAudit(28)},
    calendar_events:calendarEvents,
    local_4_week_plan:localPlan,
    imported_coach_plan:importedCoachPlan,
    baseline:baseline()
  };
  const blob=new Blob([JSON.stringify(payload,null,2)],{type:"application/json"});
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download=`TrailCoach_2026_27_Export_${iso(new Date())}.json`;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
  msg("Export skapad. API-nyckeln är inte med i filen.","ok");
}

/* ---------- Trail Coach 3.0: iPhone health experience ---------- */
const TC3_BP_STORE="trailcoach_v3_manual_bp_v1";
let tc3BloodPressure=[],tc3HealthDays=28,tc3HealthKey="hrv_rmssd",tc3SelectedDay=null,tc3WeekDay=null,tc3LoadedWellnessDays=null,tc3HealthFile=null,tc3SnapshotFile=null;
const tc3Format=(value,digits=1)=>value==null?"—":new Intl.NumberFormat("sv-SE",{maximumFractionDigits:digits}).format(value);
function tc3History(days=365){return TrailHealth.buildHistory(wellness,tc3BloodPressure,{end:iso(new Date()),days,loadedDays:tc3LoadedWellnessDays,lastSync:tc3LoadedWellnessDays!=null&&lastRefreshAt?new Date(lastRefreshAt).toISOString():null});}
function tc3MetricDisplay(key,value){const d=TrailHealth.metrics[key];return value==null?"—":`${tc3Format(value,d?.digits??1)}${d?.unit?` ${d.unit}`:""}`;}
function tc3BpLabel(pair){return pair?`${tc3Format(pair.systolic,0)}/${tc3Format(pair.diastolic,0)}`:"—";}
function tc3LatestBP(h){const synced=TrailHealth.recentPair(h),manual=h.daily.filter(d=>d.manual_blood_pressure).at(-1)?.manual_blood_pressure??null;return manual&&(!synced||manual.date>synced.date)?{...manual,source:"Manuell"}:synced;}
function tc3DateLabel(date){return date?new Intl.DateTimeFormat("sv-SE",{day:"numeric",month:"short"}).format(parseDate(date)):"—";}
function tc3Readings(){
 const h=tc3History(365),today=iso(new Date());$("tc3Date").textContent=new Intl.DateTimeFormat("sv-SE",{weekday:"long",day:"numeric",month:"long"}).format(new Date());
 const latestRow=[...h.daily].reverse().find(d=>d.intervals_record_present);const sync=$("tc3Sync");sync.textContent=latestRow?`Wellness ${tc3DateLabel(latestRow.date)}`:"Ingen synk";sync.classList.toggle("fresh",latestRow?.date===today);
 const defs=[["hrv_rmssd","HRV"],["resting_hr","Vilopuls"],["sleep_hours","Sömn"]];
 const cards=defs.map(([k,label])=>{const s=h.summary[k],v=s.latest,d=TrailHealth.metrics[k];return `<button class="tc3-reading" type="button" data-health-key="${k}"><span>${label}</span><strong>${v?tc3Format(v.value,d.digits):"—"} <em>${esc(d.unit)}</em></strong><small>${v?`${tc3DateLabel(v.date)} · ${s.windows[28].count}/28 dagar`:"Ingen mätning"}</small></button>`;});
 const pair=tc3LatestBP(h);cards.push(`<button class="tc3-reading" type="button" data-health-key="blood_pressure"><span>Blodtryck</span><strong>${tc3BpLabel(pair)} <em>mmHg</em></strong><small>${pair?`${esc(tc3DateLabel(pair.date))} · ${esc(pair.source)}`:"Ingen mätning"}</small></button>`);$("tc3Readings").innerHTML=cards.join("");
 const start=iso(weekStart(new Date())),days=Array.from({length:7},(_,i)=>TrailHealth.addDay(start,i));if(!days.includes(tc3WeekDay))tc3WeekDay=today;
 const byDay=days.map(date=>({date,items:activities.filter(a=>dateOf(a)===date),minutes:activities.filter(a=>dateOf(a)===date).reduce((sum,a)=>sum+secs(a)/60,0)}));const max=Math.max(1,...byDay.map(x=>x.minutes));
 $("tc3WeekTotal").textContent=tc3LoadedWellnessDays==null?"Ingen synk":`${tc3Format(byDay.reduce((n,x)=>n+x.minutes,0)/60,1)} h genomfört`;
 const weekdays=["Mån","Tis","Ons","Tor","Fre","Lör","Sön"];$("tc3WeekStrip").innerHTML=byDay.map((x,i)=>`<button type="button" data-week-date="${x.date}" class="${x.date===today?"today":""}" aria-pressed="${x.date===tc3WeekDay}" aria-label="${weekdays[i]} ${x.date}, ${Math.round(x.minutes)} träningsminuter"><span>${weekdays[i]}</span><span class="tc3-bar" aria-hidden="true"><i style="height:${x.minutes/max*100}%"></i></span><span>${tc3LoadedWellnessDays==null?"—":x.date>today?"·":Math.round(x.minutes)}</span></button>`).join("");
 const selected=byDay.find(x=>x.date===tc3WeekDay);$("tc3DayDetail").textContent=tc3LoadedWellnessDays==null?"Anslut för att se veckans genomförda aktiviteter.":selected?.items.length?`${tc3DateLabel(selected.date)} · ${selected.items.map(a=>`${s(a,["name"],typeOf(a)||"Aktivitet")} (${Math.round(secs(a)/60)} min)`).join(" · ")}`:`${tc3DateLabel(tc3WeekDay)} · ${tc3WeekDay>today?"Kommande dag":"Ingen registrerad aktivitet"}`;
}
function tc3OpenHealth(key){if(key&&($("tc3Metric").querySelector(`option[value="${key}"]`))){tc3HealthKey=key;$("tc3Metric").value=key;}activateTab("trends");tc3RenderHealth();requestAnimationFrame(()=>$("tc3HealthStudio").scrollIntoView({block:"start"}));}
function tc3RenderHealth(){
 const h=tc3History(tc3HealthDays),metric=TrailHealth.metrics[tc3HealthKey],bp=tc3HealthKey==="blood_pressure",series=TrailHealth.chartSeries(h,tc3HealthKey),lastDate=h.date_to;
 const count=bp?h.daily.filter(d=>d.values.systolic!=null||d.values.diastolic!=null||d.manual_blood_pressure).length:h.daily.filter(d=>d.values[tc3HealthKey]!=null).length;
 $("tc3HealthCoverage").textContent=`${count}/${h.requested_days} dagar`;$("tc3HealthCoverage").classList.toggle("fresh",count>0);
 const v=bp?tc3LatestBP(h):h.summary[tc3HealthKey]?.latest;$("tc3Latest").innerHTML=v?`${bp?tc3BpLabel(v):tc3Format(v.value,metric.digits)} <span>${esc(bp?"mmHg":metric.unit)}</span>`:"—";
 $("tc3LatestDate").textContent=v?`Senast ${v.date}${bp?` · ${v.source}`:""}`:"Ingen mätning i perioden";
 let avg=bp?null:h.summary[tc3HealthKey]?.windows[tc3HealthDays]?.mean; if(bp){const paired=h.daily.filter(d=>d.values.systolic!=null&&d.values.diastolic!=null);if(paired.length){avg=`${tc3Format(paired.reduce((n,d)=>n+d.values.systolic,0)/paired.length,0)}/${tc3Format(paired.reduce((n,d)=>n+d.values.diastolic,0)/paired.length,0)}`;}}
 $("tc3Mean").textContent=bp?(avg??"—"):tc3Format(avg,metric?.digits??1);$("tc3Count").textContent=bp?"Intervals · parade värden":`${count} mätningar`;
 const picker=$("tc3DayPicker");picker.max=String(h.daily.length-1);if(!tc3SelectedDay||tc3SelectedDay<h.date_from||tc3SelectedDay>lastDate)tc3SelectedDay=lastDate;const cursor=Math.max(0,h.daily.findIndex(d=>d.date===tc3SelectedDay));picker.value=String(cursor);
 $("tc3CursorDate").textContent=h.daily[cursor].date;const d=h.daily[cursor];let labels=[];if(bp){if(d.values.systolic!=null||d.values.diastolic!=null)labels.push(`Intervals: ${tc3Format(d.values.systolic,0)}/${tc3Format(d.values.diastolic,0)} mmHg`);if(d.manual_blood_pressure)labels.push(`Manuell: ${tc3BpLabel(d.manual_blood_pressure)} mmHg`);}else if(d.values[tc3HealthKey]!=null)labels.push(`${tc3MetricDisplay(tc3HealthKey,d.values[tc3HealthKey])} · Intervals`);$("tc3CursorValues").textContent=labels.join("  ·  ")||"Ingen mätning den här dagen.";
 tc3DrawChart(h,series,cursor,bp?"mmHg":metric?.unit??"");$("tc3Legend").innerHTML=series.map(x=>`<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`).join("");
 $("tc3HealthNote").textContent=`${tc3LoadedWellnessDays==null?"Intervals ej synkat i denna session.":`Intervals: ${tc3LoadedWellnessDays} dagar hämtade.`} Avbrott i grafen betyder att mätvärden saknas. ${bp?"Manuella värden visas separat; snittet gäller parade Intervals-mätningar.":"Inga saknade värden uppskattas."}`;
 $("tc3HealthExport").disabled=tc3LoadedWellnessDays==null&&!tc3BloodPressure.length;
 tc3RenderBP();
}
function tc3DrawChart(h,series,cursor,unit){
 const svg=$("tc3HealthChart"),vals=series.flatMap(x=>x.values).filter(v=>v!=null&&Number.isFinite(v));const L=36,R=328,T=15,B=142,W=R-L,H=B-T;
 if(!vals.length){svg.innerHTML='<text x="170" y="87" text-anchor="middle" fill="#a9c1b4" font-size="12">Inga mätvärden i perioden</text>';return;}
 let lo=Math.min(...vals),hi=Math.max(...vals);const margin=Math.max((hi-lo)*.10,Math.abs(hi)*.015,.15);lo-=margin;hi+=margin;const X=i=>L+W*(h.daily.length===1?.5:i/(h.daily.length-1)),Y=v=>B-H*(v-lo)/(hi-lo);let bits=[];
 for(let i=0;i<4;i++){const value=lo+(hi-lo)*i/3,y=Y(value);bits.push(`<path d="M${L} ${y.toFixed(2)}H${R}" stroke="#2b4239" stroke-width=".7"/><text x="${L-5}" y="${y+3}" text-anchor="end" font-size="8.5" fill="#a9c1b4">${esc(tc3Format(value,Math.abs(hi-lo)<8?1:0))}</text>`);}
 if(unit)bits.push(`<text x="${L}" y="9" font-size="8" fill="#a9c1b4">${esc(unit)}</text>`);
 for(const a of series){for(const seg of TrailHealth.segments(a.values)){if(seg.length>1&&!a.points)bits.push(`<polyline points="${seg.map(p=>`${X(p.i).toFixed(2)},${Y(p.v).toFixed(2)}`).join(" ")}" fill="none" stroke="${a.color}" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"/>`);for(const p of seg)if(a.points||seg.length===1||h.daily.length<=28||p.i===cursor)bits.push(`<circle cx="${X(p.i).toFixed(2)}" cy="${Y(p.v).toFixed(2)}" r="${p.i===cursor?3.5:a.points?2.3:1.55}" fill="${a.color}"/>`);}}
 bits.push(`<path d="M${X(cursor)} ${T}V${B}" stroke="#d5e6db" stroke-opacity=".6" stroke-dasharray="3 3"/>`);
 for(const i of [0,Math.floor((h.daily.length-1)/2),h.daily.length-1])bits.push(`<text x="${X(i)}" y="163" text-anchor="${i===0?"start":i===h.daily.length-1?"end":"middle"}" font-size="9" fill="#a9c1b4">${esc(h.daily[i].date.slice(5))}</text>`);
 svg.innerHTML=bits.join("");svg.setAttribute("aria-label",`${tc3HealthKey==="blood_pressure"?"Blodtryck":TrailHealth.metrics[tc3HealthKey]?.label}, ${h.date_from}–${h.date_to}, välj dag med reglaget.`);
}
function tc3RenderBP(){const list=$("tc3BpList");list.innerHTML=[...tc3BloodPressure].sort((a,b)=>b.date.localeCompare(a.date)).map(rec=>`<div class="tc3-bp-row"><div><strong>${tc3BpLabel(rec)} mmHg</strong>${esc(rec.date)} · manuell</div><button type="button" class="danger" data-remove-bp="${rec.date}" aria-label="Ta bort blodtryck ${rec.date}">Ta bort</button></div>`).join("")||'<p class="small">Inga lokalt loggade mätningar.</p>';}
function tc3SaveBP(){const rec=TrailHealth.validateBP({date:$("tc3BpDate").value,systolic:$("tc3BpSys").value,diastolic:$("tc3BpDia").value},iso(new Date()));if(!rec||rec.date<ago(364)){$("tc3BpStatus").textContent="Ange datum inom senaste 365 dagar och två positiva heltal; systoliskt ska vara högre än diastoliskt. Inget har sparats.";return;}
 if(tc3BloodPressure.some(d=>d.date===rec.date)&&!confirm("Ersätta den tidigare lokala mätningen för detta datum?"))return;const next=[...tc3BloodPressure.filter(d=>d.date!==rec.date),rec].sort((a,b)=>a.date.localeCompare(b.date));if(!safeLocalSet(TC3_BP_STORE,next)){$("tc3BpStatus").textContent="Mätningen kunde inte sparas lokalt. Kontrollera Safari-lagring.";return;}tc3BloodPressure=next;tc3InvalidateExports();$("tc3BpStatus").textContent=`Mätning sparad lokalt för ${rec.date}.`;$("tc3BpSys").value="";$("tc3BpDia").value="";tc3HealthKey="blood_pressure";$("tc3Metric").value=tc3HealthKey;tc3SelectedDay=rec.date;tc3Readings();tc3RenderHealth();}
function tc3RemoveBP(date){if(!confirm(`Ta bort den lokala blodtrycksmätningen för ${date}?`))return;const next=tc3BloodPressure.filter(d=>d.date!==date);if(!safeLocalSet(TC3_BP_STORE,next)){$("tc3BpStatus").textContent="Kunde inte spara ändringen.";return;}tc3BloodPressure=next;tc3InvalidateExports();$("tc3BpStatus").textContent="Mätningen har tagits bort.";tc3Readings();tc3RenderHealth();}
function tc3MakeFile(data,name){const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});return typeof File==="function"?new File([blob],name,{type:"application/json"}):blob;}
function tc3Download(file,name){const url=URL.createObjectURL(file),a=document.createElement("a");a.href=url;a.download=file.name||name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
function tc3CanShare(file){try{return !!(file&&typeof File==="function"&&file instanceof File&&navigator.share&&(!navigator.canShare||navigator.canShare({files:[file]})));}catch{return false;}}
async function tc3ShareFile(file,status){if(!tc3CanShare(file)){status.textContent="Fildelning stöds inte här. Använd den nedladdade JSON-filen i Filer.";return;}try{await navigator.share({files:[file]});status.textContent="Delningsbladet slutfördes.";}catch(e){if(e?.name!=="AbortError")status.textContent="Kunde inte öppna delning. Använd filen i Filer.";}}
function tc3InvalidateExports(){tc3HealthFile=null;tc3SnapshotFile=null;if($("tc3ShareHealth"))$("tc3ShareHealth").disabled=true;if($("tc3ShareSnapshot"))$("tc3ShareSnapshot").disabled=true;}
function tc3ExportHealth(){const data=tc3History(365),name=`TC_Health_${iso(new Date())}.json`;tc3HealthFile=tc3MakeFile(data,name);tc3Download(tc3HealthFile,name);$("tc3ShareHealth").disabled=!tc3CanShare(tc3HealthFile);$("tc3HealthNote").textContent=`Hälsoexport skapad: ${data.requested_days} kalenderdagar, ${data.intervals_days_with_record} Intervals-dagar, ${data.manual_bp_days} lokala blodtrycksdagar. Dela endast om du vill.`;}
function tc3Init(){const stored=safeLocalGet(TC3_BP_STORE,[]);tc3BloodPressure=(Array.isArray(stored)?stored:[]).map(x=>TrailHealth.validateBP(x,iso(new Date()))).filter(Boolean);$("tc3BpDate").value=iso(new Date());$("tc3BpDate").max=iso(new Date());$("tc3BpDate").min=ago(364);const select=$("tc3Metric");const preferred=["hrv_rmssd","resting_hr","blood_pressure","sleep_hours","hrv_sdnn"];select.innerHTML=[...preferred,...Object.keys(TrailHealth.metrics).filter(k=>!preferred.includes(k)&&k!=="systolic"&&k!=="diastolic")].map(k=>`<option value="${k}">${esc(k==="blood_pressure"?"Blodtryck · Intervals & manuell":TrailHealth.metrics[k].label)}</option>`).join("");select.value=tc3HealthKey;
 $("tc3OpenHealth").onclick=()=>tc3OpenHealth();$("tc3OpenCheckin").onclick=()=>$("saveCheckin").closest("section").scrollIntoView({block:"start",behavior:"smooth"});$("tc3Readings").onclick=e=>{const b=e.target.closest("[data-health-key]");if(b)tc3OpenHealth(b.dataset.healthKey);};$("tc3WeekStrip").onclick=e=>{const b=e.target.closest("[data-week-date]");if(b){tc3WeekDay=b.dataset.weekDate;tc3Readings();$("tc3WeekStrip").querySelector(`[data-week-date="${tc3WeekDay}"]`)?.focus({preventScroll:true});}};
 $("tc3Period").onclick=e=>{const b=e.target.closest("[data-period]");if(!b)return;tc3HealthDays=Number(b.dataset.period);$("tc3Period").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",String(x===b)));tc3SelectedDay=null;tc3RenderHealth();};select.onchange=()=>{tc3HealthKey=select.value;tc3RenderHealth();};$("tc3DayPicker").oninput=e=>{tc3SelectedDay=TrailHealth.addDay(iso(new Date()),1-tc3HealthDays+Number(e.target.value));tc3RenderHealth();};$("tc3BpSave").onclick=tc3SaveBP;$("tc3BpList").onclick=e=>{const b=e.target.closest("[data-remove-bp]");if(b)tc3RemoveBP(b.dataset.removeBp);};$("tc3HealthExport").onclick=tc3ExportHealth;$("tc3ShareHealth").onclick=()=>tc3ShareFile(tc3HealthFile,$("tc3HealthNote"));$("tc3ShareSnapshot").onclick=()=>tc3ShareFile(tc3SnapshotFile,$("snapshotMsg"));}


document.querySelectorAll(".tabbtn").forEach(b=>b.addEventListener("click",()=>activateTab(b.dataset.tab)));
$("connect").onclick=connect;$("disconnect").onclick=disconnect;$("refresh").onclick=refreshAll;$("forgetKey").onclick=forgetSavedKey;
$("refreshSchedule").onclick=()=>fetchScheduleOverview({quiet:false});
$("saveCheckin").onclick=saveDailyCheckin;
$("addGoal").onclick=addGoal;
$("planPhase").addEventListener("change",()=>{renderPhaseEngine();renderRaceReadiness();});
$("planMode").addEventListener("change",()=>renderPhaseEngine());
$("strengthMode").addEventListener("change",()=>{renderStrengthReference();renderBaseline();});
$("tcPlanWeekSelect").addEventListener("change",e=>setSelectedPlanWeek(e.target.value));
$("tcPlanPublish").onclick=()=>pushPlanScope("week1");
$("tcPlanRefresh").onclick=async()=>{
  const hasDraft=localPlan.some(p=>p.status!=="PUBLISHED" && p.source!=="Intervals");
  if(hasDraft && !window.confirm("Det finns lokala ändringar. Läsa in Intervals-planen och ersätta det lokala utkastet?"))return;
  const ws=selectedPlanWeekStart||iso(weekStart(new Date()));
  if($("planStart"))$("planStart").value=ws;
  await fetchPlan();
  selectedPlanWeekStart=chooseDefaultPlanWeek();
  safeLocalSet(PLAN_SELECTED_WEEK_STORE,selectedPlanWeekStart);
  await fetchScheduleOverview({quiet:true});
  renderPlanCockpit();
};
$("tcOpenRhythm").onclick=()=>openAdvancedPlannerAt("#gymCount");
$("tcOpenConstraint").onclick=()=>{const c=$("tcConstraintPanel");if(c){c.classList.add("tc-force-show");c.scrollIntoView({behavior:"smooth",block:"start"});}};

["gymCount","gymDayA","gymDayB","gymDayC","yogaCount","yogaDay1","yogaDay2","yogaDay3"].forEach(id=>{
  if($(id))$(id).addEventListener("change",()=>{savePlanPreferences();renderPlanCockpit();});
});
["runRestriction","replacementPrimary","replacementSecondary","constraintUntil","constraintNote"].forEach(id=>{
  if($(id))$(id).addEventListener("change",()=>renderConstraintState());
});
$("saveConstraint").onclick=()=>saveConstraintPrefs();
$("applyConstraint").onclick=()=>applyConstraintToLocalPlan();
$("clearConstraint").onclick=clearConstraintPrefs;
$("saveVo2Ref").onclick=saveExternalVo2Ref;
$("activityDetailClose").onclick=closeActivityDetail;
$("plannedWorkoutClose").onclick=closePlannedWorkoutDetail;
$("activityDetailDialog").addEventListener("click",e=>{
  if(e.target===$("activityDetailDialog"))closeActivityDetail();
});
$("activityDetailDialog").addEventListener("cancel",e=>{
  e.preventDefault();closeActivityDetail();
});
$("generatePlan").onclick=buildPlan;$("fetchPlan").onclick=fetchPlan;$("pushWeek1").onclick=()=>pushPlanScope("week1");$("pushAll4").onclick=()=>pushPlanScope("all");
$("publishReady").onclick=()=>pushPlanScope("week1");
$("createDraftQuick").onclick=()=>{
  if($("advancedPlannerDetails"))$("advancedPlannerDetails").open=true;
  buildPlan();
  renderPlanCommandCenter();
};
$("openAdvancedPlanner").onclick=()=>{
  const d=$("advancedPlannerDetails");if(d)d.open=true;
  $("advancedPlanner")?.scrollIntoView({behavior:"smooth",block:"start"});
};
$("coachGoPlan").onclick=()=>activateTab("planning");
$("nextUpAction").onclick=()=>activateTab("planning");
$("nextUpPlanAction").onclick=()=>{
  const id=$("nextUpPlanAction").dataset.eventId;
  if(id)openPlannedWorkoutDetail(id);
};
$("nextUpExecutionAction").onclick=()=>{
  const id=$("nextUpExecutionAction").dataset.activityId;
  const a=(activities||[]).find(x=>String(x.id)===String(id));
  if(a)openActivityDetail(a);
};
$("clearPlan").onclick=clearPlan;$("addCustom").onclick=addCustom;$("exportData").onclick=exportData;
$("sendGarminTest").onclick=sendGarminTest;$("verifyGarminTest").onclick=verifyGarminTest;
$("sendGarminStrengthTest").onclick=sendGarminStrengthTest;$("verifyGarminStrengthTest").onclick=verifyGarminStrengthTest;
$("exportSnapshot").onclick=exportSnapshot;$("copyCoachPrompt").onclick=copyCoachPrompt;$("importCoachPlan").onclick=importCoachPlan;
$("key").addEventListener("keydown",e=>{if(e.key==="Enter")connect()});
$("rememberKey").addEventListener("change",()=>{
  if(!$("rememberKey").checked && storageAvailable()){
    localStorage.removeItem(KEY_STORE);localStorage.setItem(REMEMBER_STORE,"0");updateSavedKeyHint();
  }
});
$("autoRefresh").addEventListener("change",()=>{
  try{localStorage.setItem(AUTO_REFRESH_STORE,$("autoRefresh").checked?"1":"0")}catch{}
  if($("autoRefresh").checked){
    scheduleAutoRefresh();
    maybeAutoRefresh("setting-enabled");
  }else{
    if(autoRefreshTimer){clearInterval(autoRefreshTimer);autoRefreshTimer=null;}
    updateRefreshUI("idle","Automatisk uppdatering är avstängd.");
  }
});

if($("appVersion"))$("appVersion").textContent=APP_VERSION;
if($("appBuild"))$("appBuild").textContent=APP_BUILD;


restorePlanPreferences();
restoreConstraintPrefs();
restoreExternalVo2Ref();
organizePlanPanels();
renderPlanCockpit();
restoreCoachLocalState();
tc3Init();
const nm=nextMonday();$("planStart").value=iso(nm);$("customDate").value=iso(new Date());$("garminTestDate").value=iso(addDays(new Date(),1));updateManualPublishButton();
$("goalDate").value="2027-08-28";
renderAll();renderPlan();renderCoachImport();showInstallHint();
try{
  const savedTab=localStorage.getItem("trailcoach_active_tab");
  if(savedTab && $(savedTab)){
    const btn=document.querySelector(`.tabbtn[data-tab="${savedTab}"]`);
    if(btn){document.querySelectorAll(".tabbtn").forEach(x=>x.classList.remove("active"));document.querySelectorAll(".tab").forEach(x=>x.classList.remove("active"));btn.classList.add("active");$(savedTab).classList.add("active");}
  }
}catch{}

if("serviceWorker" in navigator && location.protocol.startsWith("http")){
  navigator.serviceWorker.register("./sw.js").catch(()=>{});
}

migrateLegacySavedKey();
restoreRefreshSettings();
const restored=restoreSavedKey();
if(restored){
  setTimeout(()=>connect(),250);
}

document.addEventListener("visibilitychange",()=>{
  if(document.visibilityState==="visible")maybeAutoRefresh("foreground");
});
window.addEventListener("pageshow",e=>{
  if(e.persisted)setTimeout(()=>maybeAutoRefresh("pageshow"),100);
});
window.addEventListener("focus",()=>maybeAutoRefresh("focus"));
window.addEventListener("online",()=>maybeAutoRefresh("online"));
scheduleAutoRefresh();

})();
