const STORE = "selani-main";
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
  return `${values.year}-${values.month}-${values.day}`;
}
function calendar(value) {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) throw new ReportError("Choose a valid date between 2000 and 2099.");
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
  const safe = search.replace(/^#/,'').replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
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
  if(/^[\s]*[=+\-@]/.test(text) || /^[\t\r\n]/.test(text)) text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}
function time(value) {return value?new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Colombo",dateStyle:"short",timeStyle:"short"}).format(new Date(value)):"";}
export function exportCsv(section,rows) {
  const amount=n=>((n||0)/100).toFixed(2);
  const number=r=>r.dailyNumber?"#"+String(r.dailyNumber).padStart(5,"0"):r.orderNumber||"";
  const header=section==="collections"?["Bill","Received at (Sri Lanka)","Customer","Phone","Source","Method","Received LKR"]:["Bill","Invoice date (Sri Lanka)","Type","Customer","Phone","Payment basis","Invoice LKR","Received to date LKR","Balance now LKR","Due date"];
  const body=rows.map(r=>section==="collections"?[number(r),time(r.eventAt),r.customerName,r.customerPhone,r.origin==="credit"?"Credit collection":"Upfront payment",r.method,amount(r.amountCents)]:[number(r),time(r.eventAt),r.orderType,r.customerName,r.customerPhone,r.isCredit?"Credit":"Upfront",amount(r.totalCents),amount(r.receivedCents),amount(r.balanceCents),r.dueDate]);
  return [header,...body].map(row=>row.map(csvCell).join(",")).join("\r\n");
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
      return json({...common,filename:`Selani-${f.section}-${f.from}-to-${f.to}.csv`,csv,count:result.count});
    }
    return json({...common,...result});
  }catch(error){if(error instanceof ReportError)return json({error:error.message},error.status);throw error;}
}
