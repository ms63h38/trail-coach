/* Trail Coach 3.0 — pure health history model; no network or storage access. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.TrailHealth=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const metrics={
 hrv_rmssd:{label:'HRV · rMSSD',unit:'ms',aliases:['hrv','hrvRMSSD','hrv_rmssd'],digits:1},
 hrv_sdnn:{label:'HRV · SDNN',unit:'ms',aliases:['hrvSDNN','hrv_sdnn','SDNN'],digits:1},
 resting_hr:{label:'Vilopuls',unit:'bpm',aliases:['restingHR','resting_hr'],digits:0},
 systolic:{label:'Systoliskt blodtryck',unit:'mmHg',aliases:['systolic','bloodPressureSystolic','systolicBP'],digits:0,positive:true},
 diastolic:{label:'Diastoliskt blodtryck',unit:'mmHg',aliases:['diastolic','bloodPressureDiastolic','diastolicBP'],digits:0,positive:true},
 sleep_hours:{label:'Sömn',unit:'h',aliases:['sleepSecs','sleep_secs'],factor:1/3600,digits:1},
 sleep_score:{label:'Sleep Score',unit:'',aliases:['sleepScore','sleep_score'],digits:0},
 sleep_quality:{label:'Sömnkvalitet (Intervals)',unit:'',aliases:['sleepQuality','sleep_quality'],digits:1},
 sleeping_hr:{label:'Sömnpuls',unit:'bpm',aliases:['avgSleepingHR','averageSleepingHR','avg_sleep_hr','sleepingHR','sleep_hr'],digits:0},
 spo2:{label:'SpO₂',unit:'%',aliases:['spO2','spo2','SpO2'],digits:1},
 respiration:{label:'Andningsfrekvens',unit:'/min',aliases:['RespRate','respRate','respiration','respirationRate','avgRespiration'],digits:1},
 stress:{label:'Stress (Intervals)',unit:'',aliases:['stress'],digits:1},
 steps:{label:'Steg',unit:'steg',aliases:['steps','Steps','stepCount','StepCount'],digits:0},
 readiness:{label:'Intervals readiness',unit:'',aliases:['readiness'],digits:0},
 weight:{label:'Vikt',unit:'kg',aliases:['weight'],digits:1},
 body_fat:{label:'Kroppsfett (Intervals)',unit:'%',aliases:['bodyFat','body_fat'],digits:1},
 vo2max:{label:'VO₂max',unit:'ml/kg/min',aliases:['vo2max'],digits:1},
 body_battery_max:{label:'Body Battery max',unit:'',aliases:['BodyBatteryMax','bodyBatteryMax','body_battery_max'],digits:0},
 body_battery_min:{label:'Body Battery min',unit:'',aliases:['BodyBatteryMin','bodyBatteryMin','body_battery_min'],digits:0},
 fatigue:{label:'Trötthet (Intervals)',unit:'',aliases:['fatigue'],digits:1},
 soreness:{label:'Muskelömhet (Intervals)',unit:'',aliases:['soreness'],digits:1},
 mood:{label:'Humör (Intervals)',unit:'',aliases:['mood'],digits:1},
 motivation:{label:'Motivation (Intervals)',unit:'',aliases:['motivation'],digits:1},
 hydration:{label:'Hydreringsstatus (Intervals)',unit:'',aliases:['hydration'],digits:1},
};
function day(value){const x=String(value??'').slice(0,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(x))return null;const t=Date.parse(x+'T00:00:00Z');return Number.isFinite(t)&&new Date(t).toISOString().slice(0,10)===x?x:null;}
function addDay(d,n){return new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);}
function dayDistance(a,b){return Math.round((Date.parse(a+'T00:00:00Z')-Date.parse(b+'T00:00:00Z'))/86400000);}
function number(v){if(typeof v!=='number'&&typeof v!=='string')return null;if(typeof v==='string'&&!v.trim())return null;const n=Number(v);return Number.isFinite(n)?n:null;}
function extract(row,def){for(const [obj,prefix] of [[row,''],[row?.customFields,'customFields.']]){if(!obj||typeof obj!=='object')continue;for(const alias of def.aliases){const x=number(obj[alias]);if(x!=null&&(!def.positive||x>0))return {value:x*(def.factor??1),field:prefix+alias};}}return null;}
function validateBP(input,today){const date=day(input?.date),systolic=number(input?.systolic),diastolic=number(input?.diastolic);if(!date||!today||date>today||systolic==null||diastolic==null||!Number.isInteger(systolic)||!Number.isInteger(diastolic)||diastolic<=0||systolic<=diastolic||systolic>999)return null;return {date,systolic,diastolic,source:'manual_local'};}
function buildHistory(rows,manual,{end,days=365,loadedDays=null,lastSync=null,includeManual=true}={}){
 if(!day(end))throw Error('Valid end date required');days=Math.max(1,Math.min(365,Math.floor(Number(days)||365)));const start=addDay(end,1-days),map=new Map();
 for(const row of Array.isArray(rows)?rows:[]){const d=day(row?.start_date_local??row?.date??row?.id);if(!d||d<start||d>end)continue;let values=map.get(d);if(!values){values={values:{},fields:{}};map.set(d,values);}for(const [key,def] of Object.entries(metrics)){const item=extract(row,def);if(item){values.values[key]=item.value;values.fields[key]=item.field;}}}
 const local=new Map();if(includeManual)for(const raw of Array.isArray(manual)?manual:[]){const rec=validateBP(raw,end);if(rec&&rec.date>=start)local.set(rec.date,rec);}
 const daily=Array.from({length:days},(_,i)=>{const date=addDay(start,i),r=map.get(date);return {date,intervals_record_present:!!r,values:Object.fromEntries(Object.keys(metrics).map(k=>[k,r?.values[k]??null])),intervals_fields:r?.fields??{},manual_blood_pressure:local.get(date)??null};});
 const definitions=Object.fromEntries(Object.entries(metrics).map(([k,v])=>[k,{label:v.label,unit:v.unit,source:'Intervals wellness',aliases:v.aliases,digits:v.digits, ...(v.factor?{conversion_factor:v.factor}:{})}]));
 const summary=Object.fromEntries(Object.keys(metrics).map(k=>[k,summarize(daily,k,end)]));
 return {schema:'trailcoach-health-history-v1',date_from:start,date_to:end,requested_days:days,intervals_loaded_days:loadedDays,intervals_last_sync:lastSync,intervals_days_with_record:map.size,manual_bp_days:local.size,definitions,daily,summary,notes:['Null means no measurement; zero is retained when reported. Calendar days without records are included.','Intervals fields and locally entered blood pressure are separate; manual values do not replace synced readings.','HRV rMSSD and SDNN are distinct metrics. Sleep seconds are converted to hours.','No medical interpretation or diagnosis is inferred.']};
}
function stats(values){if(!values.length)return {count:0,mean:null,min:null,max:null};return {count:values.length,mean:values.reduce((a,b)=>a+b,0)/values.length,min:Math.min(...values),max:Math.max(...values)};}
function summarize(daily,key,end){const vals=daily.filter(x=>x.values[key]!=null);const last=vals.at(-1);const windows={};for(const n of [7,28,90,180,365]){const group=vals.filter(x=>x.date>=addDay(end,1-n));windows[n]={...stats(group.map(x=>x.values[key])),expected_days:n};}return {latest:last?{date:last.date,value:last.values[key],field:last.intervals_fields[key],age_days:dayDistance(end,last.date)}:null,windows};}
function chartSeries(history,key){if(key==='blood_pressure')return [{key:'systolic',label:'Systoliskt · Intervals',color:'#9fe6be',values:history.daily.map(d=>d.values.systolic)},{key:'diastolic',label:'Diastoliskt · Intervals',color:'#8fc7ff',values:history.daily.map(d=>d.values.diastolic)},{key:'manual_sys',label:'Systoliskt · manuell',color:'#f9ca76',points:true,values:history.daily.map(d=>d.manual_blood_pressure?.systolic??null)},{key:'manual_dia',label:'Diastoliskt · manuell',color:'#d2b9ff',points:true,values:history.daily.map(d=>d.manual_blood_pressure?.diastolic??null)}];const def=metrics[key];return def?[{key,label:def.label,color:'#9fe6be',values:history.daily.map(d=>d.values[key])}]:[];}
function segments(values){const out=[];let current=[];values.forEach((v,i)=>{if(v==null||!Number.isFinite(v)){if(current.length)out.push(current);current=[];}else current.push({i,v});});if(current.length)out.push(current);return out;}
function recentPair(history){for(const d of [...history.daily].reverse()){if(d.values.systolic!=null&&d.values.diastolic!=null)return {date:d.date,systolic:d.values.systolic,diastolic:d.values.diastolic,source:'Intervals'};}return null;}
return {metrics,day,addDay,dayDistance,number,extract,validateBP,buildHistory,summarize,chartSeries,segments,recentPair};
});
