/* Selani Owner Reports V2 — complete source installer.
 * Save as tools/install-owner-reports-v2.cjs in selani-owner-portal.
 * Run: node tools/install-owner-reports-v2.cjs
 * Updates source only. Does not read .env files or change financial records.
 */
const fullSources = {};

// FILE: server/dashboard.mjs
fullSources["server/dashboard.mjs"] = `const STORE = "selani-main";
const DAY = 86400000;
const PAGE_SIZE = 20;
const EXPORT_LIMIT = 10000;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
class ReportError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function json(body, status = 200) {
  return Response.json(body, {status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
export function sriLankaToday() {
  const values = Object.fromEntries(new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Colombo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(p=>[p.type,p.value]));
  return \`\${values.year}-\${values.month}-\${values.day}\`;
}
function calendar(value) {
  if (typeof value !== "string" || !/^20\\d{2}-\\d{2}-\\d{2}$/.test(value)) throw new ReportError("Choose a valid date between 2000 and 2099.");
  const parsed = new Date(value+"T00:00:00Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10) !== value) throw new ReportError("Choose a valid calendar date.");
  return value;
}
export function parseFilters(url) {
  const p = url.searchParams;
  const from = calendar(p.get("from") || sriLankaToday());
  const to = calendar(p.get("to") || from);
  const start = new Date(from+"T00:00:00+05:30");
  const last = new Date(to+"T00:00:00+05:30");
  if (last < start || last-start > 30*DAY) throw new ReportError("Choose a date range of up to 31 days.");
  const page = Number(p.get("page") || 1);
  if (!Number.isSafeInteger(page) || page < 1 || page > 50000) throw new ReportError("Invalid report page.");
  function choice(name, allowed, fallback) {
    const value = p.get(name) || fallback;
    if (!allowed.includes(value)) throw new ReportError("Invalid "+name+" filter.");
    return value;
  }
  const search = (p.get("search") || "").trim();
  if (search.length > 100) throw new ReportError("Search must be 100 characters or fewer.");
  return {from,to,start,end:new Date(last.getTime()+DAY),page,search,
    section:choice("section",["overview","orders","credits","collections","detail"],"overview"),
    kind:choice("kind",["all","upfront","credit"],"all"),
    method:choice("method",["all","cash","card"],"all"),
    status:choice("status",["all","outstanding","settled","overdue"],"outstanding"),
    scope:choice("scope",["all","range"],"all"),
    format:choice("format",["json","csv"],"json"),
    orderType:choice("orderType",["all","Dine-in","Takeaway","Delivery"],"all")};
}
const asDate = input => ({$convert:{input,to:"date",onError:null,onNull:null}});
const dateGroup = field => ({$dateToString:{date:field,format:"%Y-%m-%d",timezone:"Asia/Colombo"}});
const normalRange = f => ({storeId:STORE,kind:{$ne:"credit"},paidAt:{$gte:f.start,$lt:f.end}});
const creditRange = f => ({storeId:STORE,kind:"credit",issuedAt:{$gte:f.start.toISOString(),$lt:f.end.toISOString()}});
function invoiceMatch(f) {
  let query = f.kind === "upfront" ? normalRange(f) : f.kind === "credit" ? creditRange(f) : {storeId:STORE,$or:[{kind:{$ne:"credit"},paidAt:{$gte:f.start,$lt:f.end}},{kind:"credit",issuedAt:{$gte:f.start.toISOString(),$lt:f.end.toISOString()}}]};
  if (f.orderType !== "all") query.orderType=f.orderType;
  return query;
}
function searchMatch(search) {
  if (!search) return {};
  const safe = search.replace(/^#/,'').replace(/[.*+?^\${}()|[\\]\\\\]/g,'\\\\$&');
  return {$or:[{customerName:{$regex:safe,$options:"i"}},{customerPhone:{$regex:safe}},{orderNumber:{$regex:safe,$options:"i"}}]};
}
function invoicePipeline(f) {
  return [{$match:invoiceMatch(f)},{$set:{
    eventAt:asDate({$cond:[{$eq:["$kind","credit"]},"$issuedAt","$paidAt"]}),
    isCredit:{$eq:["$kind","credit"]},
    receivedCents:{$cond:[{$eq:["$kind","credit"]},{$ifNull:["$receivedCents",0]},"$totalCents"]},
    balanceCents:{$cond:[{$eq:["$kind","credit"]},{$ifNull:["$balanceCents",0]},0]},
  }}];
}
function collectionsPipeline(f) {
  const fields = { _id:0,clientId:1,orderId:1,orderNumber:1,orderDate:1,dailyNumber:1,orderType:1,customerName:1,customerPhone:1 };
  const normal = [{$match:normalRange(f)},{$project:{...fields,eventId:"$clientId",eventAt:asDate("$paidAt"),method:1,origin:{$literal:"upfront"},amountCents:"$totalCents"}}];
  const credit = [{$match:{storeId:STORE,kind:"credit",payments:{$elemMatch:{paidAt:{$gte:f.start.toISOString(),$lt:f.end.toISOString()}}}}},{$unwind:"$payments"},{$match:{"payments.paidAt":{$gte:f.start.toISOString(),$lt:f.end.toISOString()}}},{$project:{...fields,eventId:"$payments.clientId",eventAt:asDate("$payments.paidAt"),method:"$payments.method",origin:{$literal:"credit"},amountCents:"$payments.amountCents"}}];
  let result = f.kind === "upfront" ? normal : f.kind === "credit" ? credit : [...normal,{$unionWith:{coll:"sales",pipeline:credit}}];
  if (f.method !== "all") result.push({$match:{method:f.method}});
  if (f.orderType !== "all") result.push({$match:{orderType:f.orderType}});
  return result;
}
function creditMatch(f) {
  const query={storeId:STORE,kind:"credit",...searchMatch(f.search)};
  if(f.scope === "range") query.issuedAt={$gte:f.start.toISOString(),$lt:f.end.toISOString()};
  if(f.status === "settled") query.balanceCents=0;
  if(f.status === "outstanding" || f.status === "overdue") query.balanceCents={$gt:0};
  if(f.status === "overdue") query.dueDate={$type:"string",$lt:sriLankaToday()};
  return query;
}
const billProjection = {_id:0,clientId:1,orderId:1,orderNumber:1,orderDate:1,dailyNumber:1,orderType:1,eventAt:1,kind:1,method:1,customerName:1,customerPhone:1,dueDate:1,totalCents:1,receivedCents:1,balanceCents:1,isCredit:1};
async function listRows(db,f,exporting=false) {
  let pipeline,sort,projection;
  if(f.section === "orders") {
    pipeline=[...invoicePipeline(f),{$match:searchMatch(f.search)}];
    sort={eventAt:-1,clientId:1};projection=billProjection;
  } else if(f.section === "collections") {
    pipeline=[...collectionsPipeline(f),{$match:searchMatch(f.search)}];
    sort={eventAt:-1,eventId:1};
    projection={_id:0,eventId:1,eventAt:1,clientId:1,orderNumber:1,dailyNumber:1,orderType:1,customerName:1,customerPhone:1,method:1,origin:1,amountCents:1};
  } else {
    pipeline=[{$match:creditMatch(f)},{$set:{eventAt:asDate("$issuedAt"),isCredit:{$literal:true}}}];
    sort={eventAt:-1,clientId:1};projection=billProjection;
  }
  const rowsPipeline=[{$sort:sort},...(!exporting?[{$skip:(f.page-1)*PAGE_SIZE}]:[]),{$limit:exporting?EXPORT_LIMIT+1:PAGE_SIZE},{$project:projection}];
  const [result] = await db.collection("sales").aggregate([...pipeline,{$facet:{rows:rowsPipeline,meta:[{$count:"count"}]}}]).toArray();
  const rows=result?.rows || [],count=result?.meta?.[0]?.count || 0;
  if(exporting && (count>EXPORT_LIMIT || rows.length>EXPORT_LIMIT)) throw new ReportError("This export exceeds 10,000 rows. Narrow the dates or filters.",413);
  return {rows,count,page:f.page,pageSize:PAGE_SIZE,pages:Math.max(1,Math.ceil(count/PAGE_SIZE))};
}
export async function overview(db,f) {
  // Summary always describes the full selected date range, independently of table filters.
  const all={...f,kind:"all",method:"all",orderType:"all"};
  const [invoiceResults,collectionResults,balanceResults,sync] = await Promise.all([
    db.collection("sales").aggregate([...invoicePipeline(all),{$facet:{
      summary:[{$group:{_id:null,count:{$sum:1},salesCents:{$sum:"$totalCents"},creditCount:{$sum:{$cond:["$isCredit",1,0]}},creditIssuedCents:{$sum:{$cond:["$isCredit","$totalCents",0]}}}}],
      daily:[{$group:{_id:dateGroup("$eventAt"),salesCents:{$sum:"$totalCents"},count:{$sum:1}}},{$sort:{_id:1}}],
      orderTypes:[{$group:{_id:"$orderType",salesCents:{$sum:"$totalCents"},count:{$sum:1}}}],
      topItems:[{$unwind:"$items"},{$group:{_id:{name:"$items.name",variant:"$items.variantLabel"},quantity:{$sum:"$items.quantity"},salesCents:{$sum:{$multiply:["$items.priceCents","$items.quantity"]}}}},{$sort:{salesCents:-1,"_id.name":1}},{$limit:8}],
    }}]).toArray(),
    db.collection("sales").aggregate([...collectionsPipeline(all),{$facet:{
      summary:[{$group:{_id:null,collectionCount:{$sum:1},collectedCents:{$sum:"$amountCents"},cashCents:{$sum:{$cond:[{$eq:["$method","cash"]},"$amountCents",0]}},cardCents:{$sum:{$cond:[{$eq:["$method","card"]},"$amountCents",0]}},creditCollectedCents:{$sum:{$cond:[{$eq:["$origin","credit"]},"$amountCents",0]}}}}],
      daily:[{$group:{_id:dateGroup("$eventAt"),collectedCents:{$sum:"$amountCents"}}},{$sort:{_id:1}}],
    }}]).toArray(),
    db.collection("sales").aggregate([{$match:{storeId:STORE,kind:"credit",balanceCents:{$gt:0}}},{$facet:{
      outstanding:[{$group:{_id:null,count:{$sum:1},totalCents:{$sum:"$balanceCents"}}}],
      overdue:[{$match:{dueDate:{$type:"string",$lt:sriLankaToday()}}},{$group:{_id:null,count:{$sum:1},totalCents:{$sum:"$balanceCents"}}}],
    }}]).toArray(),
    db.collection("sync_state").findOne({_id:STORE},{projection:{lastSyncedAt:1,lastCreditSyncedAt:1,lastContactAt:1}}),
  ]);
  const invoices=invoiceResults[0] || {},collections=collectionResults[0] || {},balances=balanceResults[0] || {};
  const sales={count:0,salesCents:0,creditCount:0,creditIssuedCents:0,...invoices.summary?.[0]};
  const money={collectionCount:0,collectedCents:0,cashCents:0,cardCents:0,creditCollectedCents:0,...collections.summary?.[0]};
  const outstanding=balances.outstanding?.[0] || {count:0,totalCents:0};
  const overdue=balances.overdue?.[0] || {count:0,totalCents:0};
  const days=[];
  for(let cursor=new Date(f.from+"T00:00:00Z");cursor<=new Date(f.to+"T00:00:00Z");cursor=new Date(cursor.getTime()+DAY)){
    const date=cursor.toISOString().slice(0,10);
    days.push({date,salesCents:invoices.daily?.find(r=>r._id===date)?.salesCents||0,collectedCents:collections.daily?.find(r=>r._id===date)?.collectedCents||0});
  }
  return {summary:{...sales,...money,upfrontCount:sales.count-sales.creditCount,averageBillCents:sales.count?Math.round(sales.salesCents/sales.count):0,outstandingCents:outstanding.totalCents,outstandingCount:outstanding.count,overdueCents:overdue.totalCents,overdueCount:overdue.count},days,
    orderTypes:["Dine-in","Takeaway","Delivery"].map(type=>({type,...(invoices.orderTypes?.find(r=>r._id===type)||{salesCents:0,count:0})})),
    topItems:(invoices.topItems||[]).map(row=>({name:row._id.name,variant:row._id.variant||"",quantity:row.quantity,salesCents:row.salesCents})),
    sync:{upfrontAt:sync?.lastSyncedAt||null,creditAt:sync?.lastCreditSyncedAt||null,contactAt:sync?.lastContactAt||null}};
}
export function csvCell(value) {
  let text=String(value??"");
  if(/^[\\s]*[=+\\-@]/.test(text) || /^[\\t\\r\\n]/.test(text)) text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}
function time(value) {return value?new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Colombo",dateStyle:"short",timeStyle:"short"}).format(new Date(value)):"";}
export function exportCsv(section,rows) {
  const amount=n=>((n||0)/100).toFixed(2);
  const number=r=>r.dailyNumber?"#"+String(r.dailyNumber).padStart(5,"0"):r.orderNumber||"";
  const header=section==="collections"?["Bill","Received at (Sri Lanka)","Customer","Phone","Source","Method","Received LKR"]:["Bill","Invoice date (Sri Lanka)","Type","Customer","Phone","Payment basis","Invoice LKR","Received to date LKR","Balance now LKR","Due date"];
  const body=rows.map(r=>section==="collections"?[number(r),time(r.eventAt),r.customerName,r.customerPhone,r.origin==="credit"?"Credit collection":"Upfront payment",r.method,amount(r.amountCents)]:[number(r),time(r.eventAt),r.orderType,r.customerName,r.customerPhone,r.isCredit?"Credit":"Upfront",amount(r.totalCents),amount(r.receivedCents),amount(r.balanceCents),r.dueDate]);
  return [header,...body].map(row=>row.map(csvCell).join(",")).join("\\r\\n");
}
export async function handleDashboard(request,db) {
  try {
    if(request.method!=="GET") return json({error:"Use GET."},405);
    const url=new URL(request.url),f=parseFilters(url);
    const common={reportVersion:2,from:f.from,to:f.to,timeZone:"Asia/Colombo",generatedAt:new Date().toISOString()};
    if(f.section==="detail"){
      const clientId=url.searchParams.get("clientId");
      if(!UUID.test(clientId||""))throw new ReportError("Invalid bill identifier.");
      const row=await db.collection("sales").findOne({storeId:STORE,clientId},{projection:{_id:0,clientId:1,orderId:1,orderNumber:1,orderDate:1,dailyNumber:1,orderType:1,kind:1,method:1,paidAt:1,issuedAt:1,customerName:1,customerPhone:1,dueDate:1,totalCents:1,receivedCents:1,balanceCents:1,items:1,payments:1}});
      return row?json({...common,order:row}):json({error:"This bill is no longer available. Refresh the report."},404);
    }
    if(f.section==="overview"){
      if(f.format==="csv")throw new ReportError("Open Bills, Credit Accounts or Collections to export rows.");
      return json({...common,...await overview(db,f)});
    }
    const result=await listRows(db,f,f.format==="csv");
    if(f.format==="csv"){
      const csv=exportCsv(f.section,result.rows);
      if(Buffer.byteLength(csv)>3000000)throw new ReportError("Export is too large. Narrow the dates or filters.",413);
      return json({...common,filename:\`Selani-\${f.section}-\${f.from}-to-\${f.to}.csv\`,csv,count:result.count});
    }
    return json({...common,...result});
  }catch(error){if(error instanceof ReportError)return json({error:error.message},error.status);throw error;}
}
`;

// FILE: src/OwnerDashboard.jsx
fullSources["src/OwnerDashboard.jsx"] = `import { useCallback, useEffect, useRef, useState } from "react";
import "./OwnerDashboard.css";

const moneyFormat = new Intl.NumberFormat("en-LK", {minimumFractionDigits:2,maximumFractionDigits:2});
const money = cents => moneyFormat.format((cents || 0) / 100);
const count = value => (value || 0).toLocaleString("en-LK");
const time = value => value ? new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Colombo",dateStyle:"medium",timeStyle:"short"}).format(new Date(value)) : "No sync recorded";
const shortDate = value => new Intl.DateTimeFormat("en-GB", {day:"2-digit",month:"short",timeZone:"Asia/Colombo"}).format(new Date(value+"T12:00:00+05:30"));
const billNumber = row => row.dailyNumber ? "#"+String(row.dailyNumber).padStart(5,"0") : row.orderNumber ? "#"+row.orderNumber.replace(/^\\d{8}-/,"") : "Pending reference";
const TABS = [{id:"overview",label:"Overview",icon:"chart"},{id:"orders",label:"Bills",icon:"bill"},{id:"credits",label:"Credit accounts",icon:"wallet"},{id:"collections",label:"Collections",icon:"cash"}];
function today() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Colombo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
  return \`\${p.year}-\${p.month}-\${p.day}\`;
}
function shiftDate(day, amount) {const d=new Date(day+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+amount);return d.toISOString().slice(0,10);}
function Icon({name,size=20}) {
  const paths={chart:"M4 19V5m0 14h16M8 15v-4m5 4V7m5 8V9",bill:"M6 3h12v18l-3-2-3 2-3-2-3 2V3Zm3 5h6m-6 4h6",wallet:"M4 6h15v14H4V6Zm0 0 12-3v3m-1 5h6v5h-6v-5Z",cash:"M3 6h18v12H3V6Zm5 6h.01M16 12h.01M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6",refresh:"M20 7v5h-5M4 17v-5h5M6 6a8 8 0 0 1 13 3M18 18a8 8 0 0 1-13-3",download:"M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5",print:"M7 8V3h10v5M7 17H3V8h18v9h-4M7 14h10v7H7v-7",logout:"M9 4H4v16h5m5-13 5 5-5 5m-6-5h11",search:"m20 20-5-5M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14",arrow:"m9 6 6 6-6 6",clock:"M12 8v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18"};
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]||paths.chart}/></svg>;
}
function Status({at,label}) {
  const fresh = at && Date.now()-Date.parse(at)<180000;
  return <div className="op-sync-row"><span className={"op-dot "+(fresh?"live":"waiting")}/><div><strong>{label}</strong><small>{time(at)}</small></div></div>;
}
function Stat({label,value,note,tone,icon}) {return <article className={"op-stat "+(tone||"")}><div className="op-stat-label"><span>{label}</span><Icon name={icon||"chart"}/></div><strong><small>LKR</small>{money(value)}</strong><p>{note}</p></article>;}
function Empty({title="No matching records",detail="Try another date range or clear the filters."}) {return <div className="op-empty"><span><Icon name="bill" size={27}/></span><h3>{title}</h3><p>{detail}</p></div>;}
function Badge({children,tone="neutral"}) {return <span className={"op-badge "+tone}>{children}</span>;}
function Pagination({data,page,setPage,busy}) {return <div className="op-pagination"><span>{count(data.count)} records · Page {page} of {count(data.pages)}</span><div><button disabled={busy||page<=1} onClick={()=>setPage(page-1)}>Previous</button><button disabled={busy||page>=data.pages} onClick={()=>setPage(page+1)}>Next</button></div></div>;}
function Trend({days}) {
  const [active,setActive]=useState(null);
  const width=760,height=240,left=58,right=14,top=18,bottom=36;
  const maximum=Math.max(100,...days.flatMap(day=>[day.salesCents,day.collectedCents]));
  const plotWidth=width-left-right,plotHeight=height-top-bottom;
  const x=i=>left+(days.length===1?plotWidth/2:i*plotWidth/(days.length-1));
  const y=value=>top+plotHeight-(value/maximum)*plotHeight;
  const points=key=>days.map((day,i)=>\`\${x(i)},\${y(day[key])}\`).join(" ");
  const day=active===null?null:days[active];
  return <section className="op-panel op-trend"><div className="op-panel-heading"><div><span className="op-eyebrow">DAILY PERFORMANCE</span><h2>Sales & money received</h2></div><div className="op-legend"><span className="sales">Sales</span><span className="received">Received</span></div></div>
    <div className="op-trend-detail" aria-live="polite">{day?<><strong>{shortDate(day.date)}</strong><span>Sales LKR {money(day.salesCents)}</span><span>Received LKR {money(day.collectedCents)}</span></>:<span>Hover or focus a day to inspect its totals. Values are in LKR.</span>}</div>
    <svg className="op-chart" viewBox={\`0 0 \${width} \${height}\`} role="group" aria-label="Daily sales and money received in the selected Sri Lanka date range">
      {[0,.25,.5,.75,1].map(fraction=><g key={fraction}><line x1={left} x2={width-right} y1={y(maximum*fraction)} y2={y(maximum*fraction)} stroke="#e8eee8"/><text x={left-10} y={y(maximum*fraction)+4} textAnchor="end" className="op-axis">{new Intl.NumberFormat("en",{notation:"compact",maximumFractionDigits:1}).format(maximum*fraction/100)}</text></g>)}
      <polyline fill="none" stroke="#1b604b" strokeWidth="3" strokeLinejoin="round" points={points("salesCents")}/><polyline fill="none" stroke="#bd9146" strokeWidth="2.5" strokeDasharray="5 4" points={points("collectedCents")}/>
      {days.map((d,i)=><g key={d.date} tabIndex={0} role="button" aria-label={\`\${shortDate(d.date)}. Sales LKR \${money(d.salesCents)}. Received LKR \${money(d.collectedCents)}.\`} onFocus={()=>setActive(i)} onBlur={()=>setActive(null)} onMouseEnter={()=>setActive(i)} onMouseLeave={()=>setActive(null)} onClick={()=>setActive(i)} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setActive(i);}}}>
        <title>{shortDate(d.date)} · Sales {money(d.salesCents)} · Received {money(d.collectedCents)}</title><rect x={x(i)-Math.min(18,plotWidth/Math.max(days.length,1)/2)} y={top} width={Math.min(36,plotWidth/Math.max(days.length,1))} height={plotHeight} fill="transparent"/>
        <circle cx={x(i)} cy={y(d.salesCents)} r={active===i?5:days.length<15?3:2} fill="#1b604b"/><circle cx={x(i)} cy={y(d.collectedCents)} r={active===i?4:2} fill="#bd9146"/>
        {(days.length<=7||i===0||i===days.length-1||i%Math.ceil(days.length/6)===0)&&<text x={x(i)} y={height-10} textAnchor="middle" className="op-axis">{shortDate(d.date)}</text>}
      </g>)}
    </svg>
  </section>;
}
function Overview({report,onCredits}) {
  const s=report.summary,total=s.cashCents+s.cardCents,cashPercent=total?s.cashCents/total*100:0;
  const typeMax=Math.max(1,...report.orderTypes.map(row=>row.salesCents));
  return <>
    <div className="op-small-stats"><article><span>Invoices issued</span><strong>{count(s.count)}</strong><small>{count(s.upfrontCount)} upfront · {count(s.creditCount)} credit</small></article><article><span>Average bill</span><strong><small>LKR </small>{money(s.averageBillCents)}</strong><small>Invoice value ÷ invoice count</small></article><article><span>Credit collected</span><strong><small>LKR </small>{money(s.creditCollectedCents)}</strong><small>Payments received in this period</small></article><article><span>Overdue now</span><strong className={s.overdueCents?"op-negative":""}><small>LKR </small>{money(s.overdueCents)}</strong><small>{count(s.overdueCount)} invoices past their due date</small></article></div>
    <div className="op-analytics-grid"><Trend days={report.days}/><section className="op-panel op-payment-panel"><span className="op-eyebrow">COLLECTIONS</span><h2>How money arrived</h2><strong className="op-payment-total"><small>LKR </small>{money(total)}</strong><div className={"op-payment-bar"+(!total?" empty":"")} role="img" aria-label={\`Cash \${money(s.cashCents)} LKR; card \${money(s.cardCents)} LKR\`}><span style={{width:cashPercent+"%"}}/></div><div className="op-payment-row"><span><i className="cash"/>Cash</span><strong>{money(s.cashCents)}</strong></div><div className="op-payment-row"><span><i className="card"/>Card</span><strong>{money(s.cardCents)}</strong></div><p>Includes upfront payments and collections on credit bills.</p><button className="op-text-button" onClick={onCredits}>View credit accounts <Icon name="arrow" size={15}/></button></section></div>
    <div className="op-bottom-grid"><section className="op-panel"><div className="op-panel-heading"><div><span className="op-eyebrow">SALES CHANNELS</span><h2>By order type</h2></div><span className="op-muted">Invoice value</span></div><div className="op-type-list">{report.orderTypes.map(row=><article key={row.type}><div><strong>{row.type}</strong><span>{count(row.count)} bills</span><b>LKR {money(row.salesCents)}</b></div><div className="op-type-track"><span style={{width:row.salesCents/typeMax*100+"%"}}/></div></article>)}</div></section>
    <section className="op-panel"><div className="op-panel-heading"><div><span className="op-eyebrow">MENU PERFORMANCE</span><h2>Top-selling items</h2></div><span className="op-muted">By sales value</span></div>{report.topItems.length?<div className="op-top-items">{report.topItems.map((item,i)=><article key={item.name+item.variant}><span className="op-rank">{String(i+1).padStart(2,"0")}</span><div><strong>{item.name}</strong><small>{item.variant||"Regular"} · {count(item.quantity)} sold</small></div><b>{money(item.salesCents)}</b></article>)}</div>:<Empty title="No item sales yet" detail="Items appear after invoices sync for this period."/>}</section></div>
  </>;
}
function RowsTable({section,data,busy,onOpen}) {
  if(!data?.rows.length)return <Empty title={section==="credits"?"No matching credit bills":"No matching records"} detail={section==="credits"?"Clear the search, try All credit bills, or check the POS credit sync status.":"Try another date range or clear the filters."}/>;
  return <div className="op-table-scroll" tabIndex={0} role="region" aria-label="Report table; scroll horizontally for all columns"><table><thead><tr><th>Bill / customer</th><th>{section==="collections"?"Received at":"Invoice date"}</th><th>{section==="collections"?"Source":"Order type"}</th>{section==="collections"?<><th>Method</th><th className="op-number">Amount received</th></>:<><th>Payment status</th><th className="op-number">Invoice total</th><th className="op-number">Received to date</th><th className="op-number">Balance now</th></>}<th><span className="op-sr-only">Details</span></th></tr></thead><tbody>{data.rows.map(row=>{
    const credit=row.isCredit||row.kind==="credit",overdue=credit&&row.balanceCents>0&&row.dueDate&&row.dueDate<today();
    return <tr key={row.eventId||row.clientId}><td><strong>{billNumber(row)}</strong><small>{row.customerName||"Walk-in customer"}</small>{row.customerPhone&&<small>{row.customerPhone}</small>}</td><td>{time(row.eventAt)}{credit&&row.dueDate&&<small>Due {shortDate(row.dueDate)}</small>}</td><td>{section==="collections"?<Badge tone={row.origin==="credit"?"gold":"neutral"}>{row.origin==="credit"?"Credit collection":"Upfront payment"}</Badge>:row.orderType}</td>
      {section==="collections"?<><td><Badge>{row.method==="cash"?"Cash":"Card"}</Badge></td><td className="op-number"><strong>{money(row.amountCents)}</strong></td></>:<><td><Badge tone={overdue?"danger":credit&&row.balanceCents>0?"gold":"green"}>{overdue?"Overdue":credit?row.balanceCents>0?"Credit · Outstanding":"Credit · Settled":"Paid · "+(row.method==="cash"?"Cash":"Card")}</Badge></td><td className="op-number">{money(row.totalCents)}</td><td className="op-number">{money(row.receivedCents)}</td><td className="op-number"><strong>{money(row.balanceCents)}</strong></td></>}
      <td><button className="op-row-button" disabled={busy} onClick={()=>onOpen(row.clientId)}>View <Icon name="arrow" size={14}/></button></td></tr>;
  })}</tbody></table></div>;
}
function BillDetails({order,onClose}) {
  const ref=useRef(null);useEffect(()=>{const d=ref.current;d.showModal();return()=>d.close();},[]);
  const credit=order.kind==="credit",payments=order.payments||[];
  return <dialog ref={ref} className="op-detail-dialog" aria-labelledby="op-detail-title" onCancel={e=>{e.preventDefault();onClose();}}><header><div><span className="op-eyebrow">{credit?"CREDIT INVOICE":"PAID INVOICE"}</span><h2 id="op-detail-title">{billNumber(order)}</h2><p>{time(credit?order.issuedAt:order.paidAt)} · {order.orderType}</p></div><button onClick={onClose} aria-label="Close bill details">×</button></header>
    <div className="op-detail-body">{credit&&<section className="op-detail-customer"><strong>{order.customerName}</strong><span>{order.customerPhone}</span>{order.dueDate&&<span>Due {shortDate(order.dueDate)}</span>}</section>}
    <div className="op-table-scroll"><table><thead><tr><th>Item</th><th>Qty</th><th className="op-number">Unit price</th><th className="op-number">Total LKR</th></tr></thead><tbody>{(order.items||[]).map((item,i)=><tr key={i}><td><strong>{item.name}</strong><small>{item.variantLabel}</small></td><td>{item.quantity}</td><td className="op-number">{money(item.priceCents)}</td><td className="op-number">{money(item.priceCents*item.quantity)}</td></tr>)}</tbody></table></div>
    <div className="op-detail-totals"><p><span>Invoice total</span><strong>LKR {money(order.totalCents)}</strong></p><p><span>Received to date</span><strong>LKR {money(credit?order.receivedCents:order.totalCents)}</strong></p><p><span>Balance now</span><strong>LKR {money(credit?order.balanceCents:0)}</strong></p></div>
    {credit&&<section><h3>Payment history</h3>{payments.length?<div className="op-table-scroll"><table><thead><tr><th>Received at</th><th>Method</th><th className="op-number">Amount LKR</th></tr></thead><tbody>{payments.map(p=><tr key={p.clientId}><td>{time(p.paidAt)}</td><td>{p.method==="cash"?"Cash":"Card"}</td><td className="op-number">{money(p.amountCents)}</td></tr>)}</tbody></table></div>:<p className="op-muted">No payments received.</p>}</section>}
    </div><footer><button className="op-button" onClick={onClose}>Close details</button></footer></dialog>;
}

export default function OwnerDashboard({owner,onLogout,api}) {
  const [section,setSection]=useState("overview");
  const [dates,setDates]=useState({from:today(),to:today()});
  const [range,setRange]=useState(dates);
  const [report,setReport]=useState(null),[data,setData]=useState(null);
  const [page,setPage]=useState(1),[search,setSearch]=useState(""),[debounced,setDebounced]=useState("");
  const [kind,setKind]=useState("all"),[method,setMethod]=useState("all"),[status,setStatus]=useState("all"),[scope,setScope]=useState("all"),[orderType,setOrderType]=useState("all");
  const [refresh,setRefresh]=useState(0),[auto,setAuto]=useState(true);
  const [busy,setBusy]=useState(true),[tableBusy,setTableBusy]=useState(false),[exporting,setExporting]=useState(false),[signingOut,setSigningOut]=useState(false);
  const [error,setError]=useState(""),[tableError,setTableError]=useState(""),[actionError,setActionError]=useState("");
  const [details,setDetails]=useState(null),[opening,setOpening]=useState(false);
  const requestRef=useRef(null);
  const fail=useCallback((failure,setter)=>{if(failure.status===401)onLogout();else setter(failure.name==="TimeoutError"?"The report timed out. Refresh or choose fewer days.":failure.message);},[onLogout]);
  useEffect(()=>{const timer=setTimeout(()=>setDebounced(search.trim()),350);return()=>clearTimeout(timer);},[search]);
  useEffect(()=>{if(!auto)return;const timer=setInterval(()=>{if(!document.hidden)setRefresh(n=>n+1);},60000);return()=>clearInterval(timer);},[auto]);
  useEffect(()=>{
    const c=new AbortController();setBusy(true);setError("");setReport(null);
    const signal=AbortSignal.any([c.signal,AbortSignal.timeout(25000)]);
    api("dashboard?"+new URLSearchParams({...range,section:"overview"}),{signal}).then(value=>{if(!c.signal.aborted){if(value.reportVersion!==2)throw Error("Deploy the updated owner report API, then refresh.");setReport(value);}}).catch(f=>{if(!c.signal.aborted)fail(f,setError);}).finally(()=>{if(!c.signal.aborted)setBusy(false);});
    return()=>c.abort();
  },[api,range,refresh,fail]);
  useEffect(()=>{
    if(section==="overview"){setData(null);return;}
    const c=new AbortController();setTableBusy(true);setTableError("");setData(null);
    const params={...range,section,page,search:debounced,kind,method,status,scope,orderType};
    api("dashboard?"+new URLSearchParams(params),{signal:AbortSignal.any([c.signal,AbortSignal.timeout(25000)])}).then(value=>{if(!c.signal.aborted){if(page>value.pages){setPage(value.pages);return;}setData(value);}}).catch(f=>{if(!c.signal.aborted)fail(f,setTableError);}).finally(()=>{if(!c.signal.aborted)setTableBusy(false);});
    return()=>c.abort();
  },[api,range,section,page,debounced,kind,method,status,scope,orderType,refresh,fail]);
  useEffect(()=>()=>requestRef.current?.abort(),[]);
  function navigate(next){setSection(next);setPage(1);setSearch("");setDebounced("");setActionError("");setKind("all");setMethod("all");setOrderType("all");}
  function quick(which){const to=today();const value={from:which==="week"?shiftDate(to,-6):which==="month"?to.slice(0,8)+"01":to,to};setDates(value);setRange(value);setPage(1);}
  function apply(event){event.preventDefault();setActionError("");if(dates.from>dates.to||new Date(dates.to)-new Date(dates.from)>30*86400000){setActionError("Choose a range of up to 31 days, with From before To.");return;}setRange({...dates});setPage(1);}
  async function signOut(){setSigningOut(true);setActionError("");try{await api("logout",{method:"POST",body:"{}"});onLogout();}catch(f){fail(f,setActionError);}finally{setSigningOut(false);}}
  async function openBill(clientId){if(opening)return;setOpening(true);setActionError("");requestRef.current?.abort();const c=new AbortController();requestRef.current=c;try{const value=await api("dashboard?"+new URLSearchParams({...range,section:"detail",clientId}),{signal:AbortSignal.any([c.signal,AbortSignal.timeout(20000)])});if(!c.signal.aborted)setDetails(value.order);}catch(f){if(!c.signal.aborted)fail(f,setActionError);}finally{setOpening(false);}}
  async function exportRows(){if(exporting)return;setExporting(true);setActionError("");try{const value=await api("dashboard?"+new URLSearchParams({...range,section,search:debounced,kind,method,status,scope,orderType,format:"csv"}),{signal:AbortSignal.timeout(28000)});const url=URL.createObjectURL(new Blob(["\\ufeff",value.csv],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=value.filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(f){fail(f,setActionError);}finally{setExporting(false);}}
  const searching=search.trim()!==debounced;
  const s=report?.summary,title=TABS.find(tab=>tab.id===section).label;
  return <div className="op-app">
    <aside className="op-sidebar"><a className="op-brand" href="#" onClick={e=>{e.preventDefault();navigate("overview");}}><img src="/selani-logo.png" alt="Selani"/><span><strong>SELANI</strong><small>OWNER WORKSPACE</small></span></a><span className="op-nav-label">YOUR RESTAURANT</span><nav aria-label="Report sections">{TABS.map(tab=><button key={tab.id} className={section===tab.id?"active":""} aria-current={section===tab.id?"page":undefined} onClick={()=>navigate(tab.id)}><Icon name={tab.icon}/><span>{tab.label}</span>{tab.id==="credits"&&s?.outstandingCount>0&&<b>{count(s.outstandingCount)}</b>}</button>)}</nav><div className="op-sidebar-bottom"><span className="op-nav-label">POS CONNECTION</span><Status at={report?.sync.upfrontAt} label="Upfront bills"/><Status at={report?.sync.creditAt} label="Credit bills"/><p>Reports reflect the latest uploaded data.</p><div className="op-sidebar-credit">Crafted by <strong>CMNexa</strong></div></div></aside>
    <div className="op-workspace"><header className="op-topbar"><div><span className="op-eyebrow">RESTAURANT INTELLIGENCE</span><span className="op-topbar-location">Selani Restaurant <i/> Sri Lanka</span></div><div className="op-account"><span className="op-avatar">{(owner.email||"S")[0].toUpperCase()}</span><span>{owner.email}</span><button title="Sign out" aria-label="Sign out" disabled={signingOut} onClick={signOut}><Icon name="logout"/></button></div></header>
      <main className="op-main"><div className="op-page-heading"><div><span className="op-eyebrow">THE NUMBERS BEHIND YOUR DAY</span><h1>{section==="overview"?"Restaurant overview":title}</h1><p>{section==="credits"?"Customer balances, due dates and the full collection history.":section==="collections"?"Every cash and card payment, including credit installments.":section==="orders"?"Upfront and credit invoices together, with their current payment status.":"Sales, collections and customer credit. Everything in its place."}</p></div><div className="op-heading-actions"><button className="op-button" disabled={busy||tableBusy} onClick={()=>setRefresh(n=>n+1)}><Icon name="refresh" size={16}/>Refresh</button><button className="op-button" disabled={!report||busy||tableBusy||searching} onClick={()=>window.print()}><Icon name="print" size={16}/>Print view</button></div></div>
        <form className="op-filter-panel" onSubmit={apply}><div className="op-date-fields"><label>From<input type="date" required min="2000-01-01" max="2099-12-31" value={dates.from} onChange={e=>setDates(v=>({...v,from:e.target.value}))}/></label><span>—</span><label>To<input type="date" required min="2000-01-01" max="2099-12-31" value={dates.to} onChange={e=>setDates(v=>({...v,to:e.target.value}))}/></label><button className="op-button primary">Apply dates</button></div><div className="op-quick-dates"><button type="button" onClick={()=>quick("today")}>Today</button><button type="button" onClick={()=>quick("week")}>Last 7 days</button><button type="button" onClick={()=>quick("month")}>This month</button><label className="op-auto"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>Auto refresh</label></div></form>
        <div className="op-range-note"><span><Icon name="clock" size={13}/>{shortDate(range.from)} — {shortDate(range.to)} · Sri Lanka time</span><span>{report?"Updated "+time(report.generatedAt):busy?"Loading report…":"Report unavailable"}</span></div>
        {report&&<div className="op-mobile-sync"><Status at={report.sync.upfrontAt} label="Upfront sync"/><Status at={report.sync.creditAt} label="Credit sync"/></div>}
        {(error||actionError)&&<div className="op-alert error" role="alert">{error||actionError}</div>}
        {busy&&!report?<div className="op-stat-grid" aria-label="Loading report">{[1,2,3,4].map(n=><div key={n} className="op-skeleton"/>)}</div>:s&&<><div className="op-stat-grid"><Stat label="Total sales" value={s.salesCents} note={\`\${count(s.count)} invoices in this period\`} tone="featured" icon="chart"/><Stat label="Money received" value={s.collectedCents} note="Cash + card payments in this period" icon="cash"/><Stat label="Credit issued" value={s.creditIssuedCents} note={\`\${count(s.creditCount)} credit invoices in this period\`} icon="bill"/><Stat label="Outstanding now" value={s.outstandingCents} note={\`\${count(s.outstandingCount)} unpaid credit invoices · all dates\`} tone="gold" icon="wallet"/></div><p className="op-accounting-note">Sales include each credit invoice once when issued. Later installments increase money received. Outstanding shows the current balance across all dates.</p></>}
        {report&&!report.sync.creditAt&&<div className="op-alert warning"><strong>Credit sync has not been recorded yet.</strong><span>Keep the updated POS open and online. If credit bills are missing, run the POS credit sync check; normal bill sync is separate.</span></div>}
        {section==="overview"?report&&<Overview report={report} onCredits={()=>navigate("credits")}/>:<section className="op-panel op-records"><div className="op-panel-heading"><div><span className="op-eyebrow">{section==="credits"?"CUSTOMER RECEIVABLES":section==="collections"?"PAYMENT LEDGER":"INVOICE REGISTER"}</span><h2>{title}</h2></div><button className="op-button" disabled={exporting||tableBusy||searching||!data?.count} onClick={exportRows}><Icon name="download" size={16}/>{exporting?"Exporting…":"Export CSV"}</button></div>
          <div className="op-table-filters"><label className="op-search"><Icon name="search" size={17}/><input aria-label="Search bills or customers" maxLength={100} placeholder="Bill number, customer or phone" value={search} onChange={e=>{setSearch(e.target.value);setPage(1);}}/></label>
          {section==="credits"?<><select aria-label="Credit payment status" value={status} onChange={e=>{setStatus(e.target.value);setPage(1);}}><option value="outstanding">Outstanding</option><option value="overdue">Overdue</option><option value="settled">Settled</option><option value="all">All credit bills</option></select><select aria-label="Credit invoice dates" value={scope} onChange={e=>{setScope(e.target.value);setPage(1);}}><option value="all">All invoice dates</option><option value="range">Selected issue dates</option></select></>:<><select aria-label="Payment basis" value={kind} onChange={e=>{setKind(e.target.value);setPage(1);}}><option value="all">All payment sources</option><option value="upfront">Upfront payments</option><option value="credit">Credit {section==="collections"?"collections":"invoices"}</option></select>{section==="collections"&&<select aria-label="Payment method" value={method} onChange={e=>{setMethod(e.target.value);setPage(1);}}><option value="all">Cash & card</option><option value="cash">Cash</option><option value="card">Card</option></select>}<select aria-label="Order type" value={orderType} onChange={e=>{setOrderType(e.target.value);setPage(1);}}><option value="all">All order types</option><option>Dine-in</option><option>Takeaway</option><option>Delivery</option></select></>}
          </div><p className="op-table-note">{section==="credits"?(scope==="all"?"Showing current credit balances across all invoice dates.":"Showing current balances for credit invoices issued in the selected dates."):section==="collections"?"Filtered by the date money was received. Amounts are in LKR.":"Upfront invoices follow payment date; credit invoices follow issue date. Balances are current."} CSV includes all matching rows; print includes this view and the loaded page.</p>
          {tableError&&<div className="op-alert error" role="alert">{tableError}</div>}{tableBusy?<div className="op-loading" role="status">Loading {title.toLowerCase()}…</div>:data&&<><RowsTable section={section} data={data} busy={opening} onOpen={openBill}/><Pagination data={data} page={page} setPage={setPage} busy={tableBusy}/></>}
        </section>}
        <footer className="op-footer"><span>SELANI · OWNER REPORTS</span><span>Powered by CMNexa · Data from paid and credit invoices synced by the POS.</span></footer>
      </main>
    </div>{details&&<BillDetails order={details} onClose={()=>setDetails(null)}/>}
  </div>;
}
`;

// FILE: src/OwnerDashboard.css
fullSources["src/OwnerDashboard.css"] = `#root:has(.op-app) { max-width: none; margin: 0; padding: 0; }
body:has(.op-app) { margin: 0; background: #f5f7f3; }
.op-app {
  --op-green: #184b3c;
  --op-ink: #203c32;
  --op-muted: #7b887e;
  --op-line: #e1e8df;
  min-height: 100dvh;
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  color: var(--op-ink);
  background: #f5f7f3;
  font: 14px/1.5 "Segoe UI", Arial, sans-serif;
  text-align: left;
}
.op-app *, .op-app *::before, .op-app *::after { box-sizing: border-box; }
.op-app button, .op-app input, .op-app select { font: inherit; }
.op-app button { cursor: pointer; transition: background .18s, border-color .18s; }
.op-app button:disabled { opacity: .5; cursor: not-allowed; }
.op-app button:focus-visible, .op-app a:focus-visible, .op-app input:focus-visible, .op-app select:focus-visible, .op-app [tabindex]:focus-visible { outline: 2px solid #bd9146; outline-offset: 3px; }
.op-app svg { flex-shrink: 0; }
.op-sidebar { position: sticky; top: 0; height: 100dvh; padding: 30px 19px 20px; background: #153e32; color: #e9f1e5; display: flex; flex-direction: column; }
.op-brand { display: flex; align-items: center; gap: 12px; color: inherit; text-decoration: none; padding: 0 8px 35px; }
.op-brand img { width: 49px; height: 49px; object-fit: contain; background: #fff; border-radius: 50%; padding: 2px; }
.op-brand strong { display: block; font-family: Georgia, serif; font-size: 23px; font-weight: 500; letter-spacing: 4px; }
.op-brand small { display: block; color: #c4be9b; font-size: 7px; letter-spacing: 2px; margin-top: 2px; }
.op-nav-label { display: block; margin: 0 12px 12px; color: #91ac9b; font-size: 9px; letter-spacing: 1.7px; }
.op-sidebar nav { display: flex; flex-direction: column; gap: 7px; }
.op-sidebar nav button { display: flex; align-items: center; gap: 12px; padding: 13px 15px; border: 1px solid transparent; border-radius: 9px; min-height: 47px; color: #c6d6c9; background: transparent; font-size: 13px; text-align: left; }
.op-sidebar nav button:hover { background: #ffffff09; }
.op-sidebar nav button.active { background: #f4f6e9; color: #153e32; box-shadow: inset 3px 0 #c1a567; }
.op-sidebar nav b { margin-left: auto; min-width: 23px; padding: 2px 5px; border-radius: 5px; background: #c4a363; color: #153e32; font-size: 10px; text-align: center; }
.op-sidebar-bottom { margin-top: auto; padding: 24px 8px 0; }
.op-sidebar-bottom .op-nav-label { margin-left: 0; }
.op-sync-row { display: flex; align-items: flex-start; gap: 9px; margin: 14px 0; }
.op-dot { width: 6px; height: 6px; border-radius: 50%; margin-top: 7px; flex-shrink: 0; }
.op-dot.live { background: #94c6a5; box-shadow: 0 0 0 3px #94c6a515; }
.op-dot.waiting { background: #d4b373; }
.op-sync-row strong { display: block; font-size: 10px; font-weight: 500; }
.op-sync-row small { display: block; color: #96af9c; font-size: 9px; margin-top: 3px; line-height: 1.6; }
.op-sidebar-bottom > p { color: #96af9c; font-size: 9px; line-height: 1.7; }
.op-sidebar-credit { border-top: 1px solid #ffffff17; margin-top: 20px; padding-top: 16px; color: #96af9c; font-size: 9px; }
.op-sidebar-credit strong { color: #d0c39d; letter-spacing: .4px; font-weight: 500; }
.op-workspace { min-width: 0; }
.op-topbar { height: 84px; padding: 0 34px; display: flex; align-items: center; justify-content: space-between; gap: 20px; background: #fff; border-bottom: 1px solid var(--op-line); }
.op-eyebrow { display: block; color: #9d8555; font-size: 9px; font-weight: 600; letter-spacing: 1.8px; }
.op-topbar-location { display: flex; align-items: center; gap: 9px; margin-top: 6px; font-size: 12px; }
.op-topbar-location i { height: 3px; width: 3px; border-radius: 50%; background: #b4bfb0; }
.op-account { display: flex; align-items: center; gap: 12px; font-size: 11px; color: var(--op-muted); }
.op-avatar { width: 33px; height: 33px; background: #eef3e9; color: #49614c; border: 1px solid #e0e8d8; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 600; }
.op-account button { display: grid; place-items: center; border: 0; border-left: 1px solid var(--op-line); padding: 8px 0 8px 17px; background: transparent; color: #66806b; }
.op-main { width: 100%; max-width: 1760px; margin: 0 auto; padding: 32px 34px 18px; }
.op-page-heading { display: flex; align-items: center; justify-content: space-between; gap: 24px; margin-bottom: 25px; }
.op-page-heading h1 { margin: 8px 0 7px; font: 500 clamp(27px, 2.55vw, 41px)/1.2 Georgia, "Times New Roman", serif; letter-spacing: -.9px; color: #203e32; }
.op-page-heading p { margin: 0; color: var(--op-muted); font-size: 12px; }
.op-heading-actions { display: flex; gap: 8px; flex-shrink: 0; }
.op-button { display: inline-flex; justify-content: center; align-items: center; gap: 8px; padding: 10px 14px; min-height: 42px; border: 1px solid #d6e1d2; border-radius: 8px; color: #355343; background: #fff; font-size: 11px !important; font-weight: 600 !important; white-space: nowrap; }
.op-button:hover { background: #f1f6ee; border-color: #b7c9b4; }
.op-button.primary { background: #1b5945; color: #fff; border-color: #1b5945; }
.op-button.primary:hover { background: #164b3b; }
.op-filter-panel { display: flex; align-items: center; justify-content: space-between; gap: 18px; background: #fff; border: 1px solid var(--op-line); border-radius: 12px; padding: 15px 18px; }
.op-date-fields { display: flex; align-items: flex-end; gap: 12px; }
.op-date-fields > label { display: flex; flex-direction: column; gap: 5px; color: var(--op-muted); font-size: 10px; }
.op-date-fields > span { padding-bottom: 12px; color: #a7b4a6; }
.op-date-fields input, .op-table-filters input, .op-table-filters select { height: 42px; min-height: 42px; padding: 8px 10px; border: 1px solid #dce5d8; border-radius: 7px; background: #fff; color: var(--op-ink); font-size: 11px; }
.op-date-fields input { width: 147px; font-variant-numeric: tabular-nums; }
.op-quick-dates { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.op-quick-dates > button { padding: 7px 10px; border: 1px solid #e5ebdf; border-radius: 7px; background: #f8faf5; color: #698065; min-height: 35px; font-size: 10px; }
.op-quick-dates > button:hover { background: #edf3e7; }
.op-auto { display: flex; align-items: center; gap: 5px; color: #7d8e78; padding-left: 8px; font-size: 9px; white-space: nowrap; }
.op-auto input { accent-color: #1b5945; }
.op-range-note { display: flex; justify-content: space-between; gap: 10px; margin: 12px 1px 20px; color: #8a9885; font-size: 9px; }
.op-range-note > span:first-child { display: flex; align-items: center; gap: 6px; }
.op-stat-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 15px; }
.op-stat { border: 1px solid #e0e7d9; border-radius: 13px; padding: 19px 20px; background: #fff; min-width: 0; }
.op-stat-label { display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 11px; color: #72866f; }
.op-stat-label svg { color: #8fa586; width: 17px; height: 17px; }
.op-stat > strong { display: block; font-size: clamp(21px, 2.15vw, 36px); line-height: 1.35; letter-spacing: -.9px; font-weight: 500; margin-top: 18px; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.op-stat > strong small { display: block; font-size: 9px; font-weight: 400; letter-spacing: 1.2px; margin-bottom: 4px; color: #8c9a82; }
.op-stat > p { margin: 14px 0 0; font-size: 9px; color: #93a08a; line-height: 1.6; }
.op-stat.featured { background: #1b5542; border-color: #1b5542; color: #f6f6ea; }
.op-stat.featured .op-stat-label, .op-stat.featured small { color: #bdcfb8; }
.op-stat.featured p { color: #a9c1a5; }
.op-stat.featured svg { color: #c3cfad; }
.op-stat.gold { background: #f4f0e3; border-color: #e5dcc2; }
.op-stat.gold .op-stat-label { color: #9a8250; }
.op-accounting-note { margin: 12px 1px 23px; color: #8a9782; font-size: 9px; line-height: 1.7; }
.op-small-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 15px; margin-bottom: 24px; }
.op-small-stats article { border-left: 1px solid #dfe7d8; padding: 1px 18px; }
.op-small-stats article:first-child { border-left: 0; padding-left: 2px; }
.op-small-stats article > span { display: block; color: #7f8d76; font-size: 10px; }
.op-small-stats strong { display: block; margin: 5px 0 4px; font-size: 21px; font-weight: 500; letter-spacing: -.4px; overflow-wrap: anywhere; }
.op-small-stats strong small { font-size: 9px; font-weight: 400; }
.op-small-stats article > small { display: block; color: #9aa48d; font-size: 8px; line-height: 1.6; }
.op-negative { color: #a26143; }
.op-panel { background: #fff; border: 1px solid var(--op-line); border-radius: 13px; padding: 21px 23px; min-width: 0; }
.op-panel h2 { margin: 6px 0 0; color: #294635; font-size: 17px; font-weight: 500; letter-spacing: -.4px; }
.op-panel-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 16px; }
.op-muted { color: #8c9983; font-size: 10px; }
.op-analytics-grid { display: grid; grid-template-columns: minmax(0, 2.4fr) minmax(225px, 1fr); gap: 18px; margin-bottom: 20px; }
.op-legend { display: flex; gap: 13px; color: #85917e; font-size: 9px; }
.op-legend span::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; }
.op-legend .sales::before { background: #1b604b; }
.op-legend .received::before { background: #bd9146; }
.op-trend-detail { display: flex; flex-wrap: wrap; gap: 13px; min-height: 18px; color: #8d9984; font-size: 9px; margin-bottom: 9px; }
.op-trend-detail strong { color: #405a42; font-weight: 500; }
.op-chart { width: 100%; display: block; overflow: visible; }
.op-chart .op-axis { font-family: "Segoe UI", sans-serif; font-size: 10px; fill: #99a48f; }
.op-chart [role="button"] { cursor: crosshair; }
.op-payment-panel { display: flex; flex-direction: column; }
.op-payment-total { display: block; font-size: 28px; font-weight: 500; letter-spacing: -.8px; margin: 22px 0 17px; overflow-wrap: anywhere; }
.op-payment-total small { font-size: 10px; color: #8e9b84; font-weight: 400; }
.op-payment-bar { height: 7px; border-radius: 5px; background: #c9ac6b; overflow: hidden; margin-bottom: 19px; }
.op-payment-bar > span { display: block; height: 100%; background: #225c46; }
.op-payment-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 11px; font-size: 11px; }
.op-payment-row > span { display: flex; align-items: center; gap: 8px; color: #7a8b71; }
.op-payment-row i { width: 6px; height: 6px; border-radius: 50%; }
.op-payment-row i.cash { background: #225c46; }
.op-payment-row i.card { background: #c9ac6b; }
.op-payment-row strong { font-weight: 500; }
.op-payment-panel > p { margin: 8px 0 20px; font-size: 9px; color: #97a18b; line-height: 1.7; }
.op-text-button { display: inline-flex; align-items: center; gap: 9px; align-self: flex-start; margin-top: auto; padding: 0; border: 0; background: none; color: #2e664a; font-size: 10px !important; }
.op-bottom-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr); gap: 18px; }
.op-type-list { display: flex; flex-direction: column; gap: 23px; margin-top: 29px; }
.op-type-list article > div:first-child { display: flex; align-items: baseline; gap: 10px; margin-bottom: 9px; font-size: 11px; }
.op-type-list strong { font-weight: 500; }
.op-type-list b { margin-left: auto; font-size: 11px; font-weight: 500; }
.op-type-list article span { color: #9ca58f; font-size: 9px; }
.op-type-track { height: 5px; background: #f0f4ea; border-radius: 4px; overflow: hidden; }
.op-type-track > span { display: block; height: 100%; background: #739579; border-radius: 4px; }
.op-type-list article:nth-child(2) .op-type-track > span { background: #bca46a; }
.op-type-list article:nth-child(3) .op-type-track > span { background: #a2b1a0; }
.op-top-items article { display: flex; align-items: center; gap: 13px; border-top: 1px solid #edf1e6; padding: 12px 0; }
.op-rank { color: #c2c9b6; font-size: 11px; font-variant-numeric: tabular-nums; }
.op-top-items article > div { flex: 1; min-width: 0; }
.op-top-items strong { font-size: 11px; font-weight: 500; overflow-wrap: anywhere; }
.op-top-items small { display: block; color: #98a38b; font-size: 9px; margin-top: 3px; }
.op-top-items b { font-size: 11px; font-weight: 500; white-space: nowrap; }
.op-records { padding: 22px 0 0; }
.op-records > .op-panel-heading, .op-table-filters, .op-table-note { margin-left: 23px; margin-right: 23px; }
.op-table-filters { display: flex; gap: 9px; flex-wrap: wrap; margin-bottom: 10px; }
.op-search { display: flex; align-items: center; gap: 8px; border: 1px solid #dce5d8; border-radius: 7px; padding-left: 12px; color: #95a18b; flex: 1; min-width: 240px; }
.op-search input { border: 0; width: 100%; outline: 0; background: transparent; }
.op-table-filters select { max-width: 230px; }
.op-table-note { color: #96a089; font-size: 9px; line-height: 1.8; margin-bottom: 18px; }
.op-table-scroll { overflow-x: auto; scrollbar-width: thin; scrollbar-color: #aab9a2 #f0f4ea; padding-bottom: 6px; }
.op-table-scroll::-webkit-scrollbar { height: 9px; }
.op-table-scroll::-webkit-scrollbar-track { background: #f0f4ea; }
.op-table-scroll::-webkit-scrollbar-thumb { background: #aab9a2; border-radius: 8px; }
.op-app table { width: 100%; min-width: 920px; border-collapse: collapse; font-size: 11px; }
.op-app th { font-weight: 500; color: #8f9c85; background: #f9fbf6; font-size: 9px; letter-spacing: .2px; text-align: left; }
.op-app th, .op-app td { padding: 15px 18px; border-bottom: 1px solid #edf1e7; white-space: nowrap; vertical-align: middle; }
.op-app tbody tr:hover { background: #fcfdf9; }
.op-app td > strong { color: #38543e; font-weight: 600; }
.op-app td small { display: block; color: #9aa48e; font-size: 9px; margin-top: 4px; }
.op-app .op-number { text-align: right; font-variant-numeric: tabular-nums; }
.op-badge { display: inline-block; padding: 4px 8px; border-radius: 5px; background: #f0f3ed; color: #7b8c72; font-size: 9px; font-weight: 500; }
.op-badge.green { color: #4e7c51; background: #edf5e8; }
.op-badge.gold { color: #a07e3b; background: #f8f1df; }
.op-badge.danger { color: #ad6748; background: #fbede3; }
.op-row-button { display: inline-flex; align-items: center; gap: 5px; min-height: 33px; padding: 4px 6px; border: 0; border-radius: 4px; background: transparent; color: #5b7b54; font-size: 10px !important; }
.op-row-button:hover { background: #edf3e8; }
.op-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 17px 23px; color: #98a28c; font-size: 10px; }
.op-pagination > div { display: flex; gap: 7px; }
.op-pagination button { min-height: 35px; padding: 6px 11px; border: 1px solid #e1e8da; border-radius: 6px; background: #fff; color: #6d8365; font-size: 10px; }
.op-alert { display: flex; flex-direction: column; gap: 4px; margin: 15px 0; padding: 13px 17px; border: 1px solid #e3dbc0; border-radius: 9px; color: #977e45; background: #faf6e9; font-size: 11px; line-height: 1.7; }
.op-alert strong { font-weight: 600; }
.op-alert.error { border-color: #e8cdbc; background: #fcf1e9; color: #a4583a; }
.op-records > .op-alert { margin-left: 23px; margin-right: 23px; }
.op-empty { text-align: center; padding: 40px 20px; color: #9ca58e; }
.op-empty > span { display: inline-grid; place-items: center; width: 50px; height: 50px; border-radius: 13px; background: #f2f6ed; color: #94ab88; }
.op-empty h3 { margin: 15px 0 5px; font-size: 14px; font-weight: 500; color: #6e8264; }
.op-empty p { margin: 0; font-size: 11px; line-height: 1.7; }
.op-loading { padding: 60px 20px; text-align: center; color: #8fa082; font-size: 12px; }
.op-skeleton { min-height: 167px; background: #edf1e7; border-radius: 13px; animation: op-pulse 1.4s ease-in-out infinite alternate; }
@keyframes op-pulse { to { opacity: .45; } }
.op-footer { display: flex; justify-content: space-between; flex-wrap: wrap; gap: 10px; margin: 30px 0 0; padding-top: 18px; border-top: 1px solid var(--op-line); color: #a3ab96; font-size: 8px; }
.op-footer > span:first-child { letter-spacing: 1.1px; }
.op-sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; }
.op-detail-dialog { width: min(780px, calc(100vw - 28px)); max-height: calc(100dvh - 40px); padding: 0; border: 1px solid #d8e3d1; border-radius: 15px; color: #294635; background: #fff; }
.op-detail-dialog::backdrop { background: #142e2466; }
.op-detail-dialog > header { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; padding: 23px 26px; border-bottom: 1px solid #e5ecdE; }
.op-detail-dialog h2 { margin: 7px 0; font: 500 29px Georgia, serif; }
.op-detail-dialog header p { margin: 0; font-size: 11px; color: #8b9980; }
.op-detail-dialog header button { width: 34px; height: 34px; border: 0; border-radius: 8px; background: #f1f5eb; color: #6d8662; font-size: 24px; }
.op-detail-body { padding: 20px 26px; }
.op-detail-customer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 15px; background: #f5f8ef; border: 1px solid #e3ead8; padding: 14px; border-radius: 8px; margin-bottom: 20px; }
.op-detail-customer strong { width: 100%; font-weight: 600; }
.op-detail-customer span { font-size: 11px; color: #8a9a7e; }
.op-detail-dialog table { min-width: 480px; }
.op-detail-dialog td:first-child { white-space: normal; min-width: 155px; }
.op-detail-totals { width: min(360px, 100%); margin: 18px 0 24px auto; }
.op-detail-totals p { display: flex; justify-content: space-between; gap: 18px; font-size: 12px; }
.op-detail-totals p:last-child { border-top: 1px solid #dfe7d4; padding-top: 12px; }
.op-detail-totals strong { font-weight: 600; }
.op-detail-dialog h3 { font-size: 14px; font-weight: 500; }
.op-detail-dialog > footer { display: flex; justify-content: flex-end; padding: 16px 26px; border-top: 1px solid #e4ebda; }
@media (min-width: 1700px) { .op-main { padding-top: 40px; } .op-stat > strong { font-size: 36px; } }
@media (max-width: 1300px) { .op-app { grid-template-columns: 210px minmax(0, 1fr); } .op-main { padding: 26px 23px 18px; } .op-topbar { padding: 0 23px; } .op-filter-panel { flex-wrap: wrap; } .op-quick-dates { margin-left: auto; } .op-stat { padding: 17px; } .op-stat > strong { font-size: 25px; } .op-analytics-grid { grid-template-columns: minmax(0, 1.8fr) minmax(220px, 1fr); } }
@media (max-width: 1050px) { .op-app { grid-template-columns: 184px minmax(0, 1fr); } .op-sidebar { padding: 25px 12px 17px; } .op-brand { padding-left: 0; gap: 8px; } .op-brand img { width: 41px; height: 41px; } .op-brand strong { font-size: 21px; } .op-brand small { font-size: 6px; } .op-sidebar nav button { font-size: 11px; gap: 9px; padding: 12px 10px; } .op-stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .op-stat > strong { font-size: 29px; } .op-stat-grid { gap: 12px; } .op-page-heading { align-items: flex-start; } .op-heading-actions { flex-direction: column; } .op-analytics-grid, .op-bottom-grid { grid-template-columns: minmax(0, 1fr); } .op-payment-panel { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 0 30px; } .op-payment-panel > .op-eyebrow, .op-payment-panel > h2, .op-payment-bar, .op-payment-panel > p, .op-payment-panel > button { grid-column: 1 / -1; } .op-payment-total { grid-column: 1 / -1; margin: 14px 0; } }
@media (max-width: 760px) { .op-app { display: block; } .op-sidebar { position: static; height: auto; padding: 15px 16px 10px; } .op-brand { padding: 0 0 15px; justify-content: center; } .op-brand img { width: 39px; height: 39px; } .op-sidebar > .op-nav-label, .op-sidebar-bottom { display: none; } .op-sidebar nav { flex-direction: row; justify-content: center; gap: 5px; } .op-sidebar nav button { flex: 1; justify-content: center; flex-direction: column; gap: 5px; padding: 10px 5px; border-radius: 7px; font-size: 9px; position: relative; min-width: 0; } .op-sidebar nav button.active { box-shadow: none; } .op-sidebar nav b { position: absolute; right: 3px; top: 4px; font-size: 8px; min-width: 15px; padding: 1px 3px; } .op-sidebar nav svg { width: 17px; height: 17px; } .op-topbar { padding: 0 17px; height: 63px; } .op-topbar > div:first-child .op-eyebrow { display: none; } .op-topbar-location { font-size: 10px; margin: 0; } .op-account { gap: 8px; } .op-account > span:not(.op-avatar) { display: none; } .op-account button { padding-left: 10px; } .op-main { padding: 23px 16px 16px; } .op-page-heading { gap: 13px; flex-direction: column; margin-bottom: 19px; } .op-page-heading h1 { font-size: 31px; max-width: 340px; } .op-page-heading p { font-size: 11px; line-height: 1.8; } .op-heading-actions { flex-direction: row; align-self: flex-end; } .op-filter-panel { padding: 13px; gap: 13px; } .op-date-fields { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); width: 100%; gap: 10px; } .op-date-fields > span { display: none; } .op-date-fields input { width: 100%; min-width: 0; } .op-date-fields .op-button { grid-column: 1 / -1; } .op-quick-dates { width: 100%; justify-content: space-between; gap: 5px; } .op-quick-dates > button { font-size: 9px; padding: 7px 8px; } .op-auto { padding-left: 0; font-size: 8px; } .op-range-note { flex-direction: column; font-size: 8px; margin-bottom: 15px; } .op-stat { padding: 15px; } .op-stat > strong { font-size: clamp(20px, 5.7vw, 30px); margin-top: 13px; } .op-stat-label { font-size: 10px; } .op-stat-label svg { width: 14px; height: 14px; } .op-stat p { font-size: 8px; margin-top: 11px; } .op-small-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px 10px; } .op-small-stats article:nth-child(3) { border-left: 0; padding-left: 2px; } .op-small-stats strong { font-size: 20px; } .op-panel { padding: 18px; } .op-panel h2 { font-size: 16px; } .op-eyebrow { font-size: 8px; letter-spacing: 1.4px; } .op-panel-heading .op-muted { font-size: 8px; } .op-legend { gap: 8px; font-size: 8px; } .op-trend { padding: 18px 12px; } .op-trend .op-panel-heading, .op-trend-detail { margin-left: 5px; margin-right: 5px; } .op-trend-detail { font-size: 8px; gap: 7px; } .op-records { padding: 18px 0 0; } .op-records > .op-panel-heading, .op-table-filters, .op-table-note { margin-left: 15px; margin-right: 15px; } .op-table-filters { flex-direction: column; } .op-table-filters select { width: 100%; max-width: none; } .op-search { min-width: 0; } .op-pagination { font-size: 9px; padding: 15px; } .op-footer { flex-direction: column; font-size: 8px; } .op-detail-dialog > header, .op-detail-body { padding: 18px; } }
@media print { body:has(.op-app) { background: #fff; } .op-app { display: block; background: #fff; color: #000; font-size: 10px; } .op-sidebar, .op-account, .op-heading-actions, .op-filter-panel, .op-table-filters, .op-auto, .op-row-button, .op-pagination button, .op-panel-heading > button, .op-text-button, .op-detail-dialog { display: none !important; } .op-topbar { height: auto; padding: 0 0 12px; background: #fff; } .op-main { max-width: none; padding: 18px 0; } .op-page-heading h1 { font-size: 27px; } .op-stat-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); } .op-stat { padding: 12px; background: #fff !important; color: #000 !important; border-color: #aaa; } .op-stat > strong { font-size: 20px; } .op-stat * { color: #000 !important; } .op-panel { border-color: #aaa; break-inside: avoid; } .op-records { break-inside: auto; } .op-table-scroll { overflow: visible; } .op-app table { min-width: 0; table-layout: auto; font-size: 8px; } .op-app th, .op-app td { padding: 8px 5px; white-space: normal; } .op-app tr { break-inside: avoid; } .op-app thead { display: table-header-group; } .op-badge { padding: 0; background: none; color: #000; } .op-bottom-grid, .op-analytics-grid { display: block; } .op-bottom-grid > *, .op-analytics-grid > * { margin-bottom: 15px; } .op-chart { max-height: 240px; } .op-alert.warning { color: #000; background: #fff; border-color: #aaa; } @page { size: A4 landscape; margin: 12mm; } }
@media (prefers-reduced-motion: reduce) { .op-skeleton { animation: none; } .op-app button { transition: none; } }

.op-mobile-sync { display: none; }
.op-payment-bar.empty { background: #edf1e7; }
@media(max-width:760px), print { .op-mobile-sync { display: flex; gap: 20px; margin: -5px 0 16px; flex-wrap: wrap; } .op-mobile-sync .op-sync-row { margin: 0; } .op-mobile-sync strong { color: #65805a; } .op-mobile-sync small { color: #8e9d81; } }
`;

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {spawnSync} = require("node:child_process");
const {randomUUID} = require("node:crypto");
const MARKER = "// SELANI_OWNER_REPORTS_V2";
const clean = text => text.replace(/^\uFEFF/,"").replace(/\r\n/g,"\n");
function one(source,pattern,replacement,name){const matches=[...source.matchAll(new RegExp(pattern.source,pattern.flags.includes("g")?pattern.flags:pattern.flags+"g"))];if(matches.length!==1)throw Error("Could not locate "+name+". Application source was not changed.");return source.replace(pattern,replacement);}
function prepareSources(root) {
  const result = new Map();
  const read = name => clean(fs.readFileSync(path.join(root,name),"utf8"));
  let main=read("src/main.jsx");
  if(!main.includes(MARKER)){
    const start=[...main.matchAll(/function\s+Dashboard\s*\(/g)];
    const end=[...main.matchAll(/function\s+App\s*\(/g)];
    if(start.length!==1||end.length!==1||end[0].index<=start[0].index)throw Error("Could not locate Dashboard and App in src/main.jsx. Application source was not changed.");
    main=main.slice(0,start[0].index)+`function Dashboard({ owner, onLogout }) {
  return <OwnerDashboard owner={owner} onLogout={onLogout} api={api} />;
}

`+main.slice(end[0].index);
    main=main.replace(/import\s+CreditReports\s+from\s*["']\.\/CreditReports["'];?\s*/g,"");
    main='import OwnerDashboard from "./OwnerDashboard";\n'+main.trimEnd()+"\n\n"+MARKER+"\n";
    result.set("src/main.jsx",main);
  }
  let api=read("server/api.mjs");
  if(!api.includes(MARKER)){
    const route=/if\s*\(\s*route\s*===\s*["']\/api\/reports["']/;
    const anchor=api.search(route),auth=api.search(/if\s*\(\s*!session\s*\)/);
    if(anchor<0||auth<0||auth>=anchor)throw Error("Could not verify the owner-session boundary in server/api.mjs. Application source was not changed.");
    api=one(api,route,value=>`if (route === "/api/dashboard") {
      return handleDashboard(request, db);
    }

    `+value,"authenticated reports route");
    api='import { handleDashboard } from "./dashboard.mjs";\n'+api.trimEnd()+"\n\n"+MARKER+"\n";
    result.set("server/api.mjs",api);
  }
  let handler=read("api/handler.mjs");
  if(!handler.includes(MARKER)){
    handler=one(handler,/const\s+routes\s*=\s*new\s+Set\s*\(\s*\[/,value=>value+'"dashboard","credits","data-admin",',"Vercel route allowlist");
    result.set("api/handler.mjs",handler.trimEnd()+"\n\n"+MARKER+"\n");
  }
  for(const[name,source]of Object.entries(fullSources))result.set(name,source);
  const ignore=fs.existsSync(path.join(root,".gitignore"))?read(".gitignore"):"";
  if(!ignore.includes(".selani-owner-report-backups/"))result.set(".gitignore",ignore.trimEnd()+"\n.selani-owner-report-backups/\n");
  return result;
}
function main(){
  const root=process.cwd();
  if(!fs.existsSync(path.join(root,"package.json"))||!fs.existsSync(path.join(root,"server/api.mjs")))throw Error("Run this in the selani-owner-portal project folder.");
  const candidates=prepareSources(root),changes=[];
  for(const[name,source]of candidates){
    const filename=path.join(root,name),before=fs.existsSync(filename)?fs.readFileSync(filename):null;
    if(before&&clean(before.toString("utf8"))===clean(source))continue;
    if(name.endsWith(".cjs"))new vm.Script(source,{filename:name});
    if(name.endsWith(".mjs")){const check=spawnSync(process.execPath,["--check","--input-type=module"],{input:source,encoding:"utf8",windowsHide:true});if(check.status!==0||check.error)throw Error("Syntax check failed in "+name+": "+(check.error?.message||check.stderr));}
    changes.push({name,source,before});
  }
  if(!changes.length){console.log("[OK] Owner Reports V2 is already installed.");return;}
  const backup=path.join(root,".selani-owner-report-backups",new Date().toISOString().replace(/[:.]/g,"-")+"-"+randomUUID().slice(0,8));
  fs.mkdirSync(backup,{recursive:true});
  for(const{name,before,source}of changes){
    const original=path.join(backup,"original",name),stage=path.join(backup,"staged",name);
    fs.mkdirSync(path.dirname(stage),{recursive:true});fs.writeFileSync(stage,source,"utf8");
    if(before){fs.mkdirSync(path.dirname(original),{recursive:true});fs.writeFileSync(original,before);}
  }
  fs.writeFileSync(path.join(backup,"manifest.json"),JSON.stringify(changes.map(({name,before})=>({name,existed:before!==null})),null,2));
  const written=[];
  try{for(const change of changes){const target=path.join(root,change.name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.renameSync(path.join(backup,"staged",change.name),target);written.push(change);}}
  catch(error){let failed=false;for(const{name,before}of written.reverse()){try{if(before)fs.writeFileSync(path.join(root,name),before);else fs.rmSync(path.join(root,name),{force:true});}catch{failed=true;}}throw Error("Update failed. "+(failed?"Recover source from "+backup:"Previous source files were restored.")+" "+error.message);}
  console.log("[OK] Owner Reports V2 installed ("+changes.length+" source files).");
  console.log("[OK] Previous source: "+backup);
  console.log("Next: npm run build, then commit/push the portal files and wait for Vercel Ready.");
  console.log("On the POS computer run tools/check-credit-sync.cjs to diagnose and upload pending credit bills.");
}
try{main();}catch(error){console.error("[ERROR] "+error.message);process.exitCode=1;}
