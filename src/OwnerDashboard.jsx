import { useCallback, useEffect, useRef, useState } from "react";
import "./OwnerDashboard.css";
import "./OwnerDashboard.mobile.css";

const moneyFormat = new Intl.NumberFormat("en-LK", {minimumFractionDigits:2,maximumFractionDigits:2});
const money = cents => moneyFormat.format((cents || 0) / 100);
const count = value => (value || 0).toLocaleString("en-LK");
const time = value => value ? new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Colombo",dateStyle:"medium",timeStyle:"short"}).format(new Date(value)) : "No sync recorded";
const shortDate = value => new Intl.DateTimeFormat("en-GB", {day:"2-digit",month:"short",timeZone:"Asia/Colombo"}).format(new Date(value+"T12:00:00+05:30"));
const billNumber = row => row.dailyNumber ? "#"+String(row.dailyNumber).padStart(5,"0") : row.orderNumber ? "#"+row.orderNumber.replace(/^\d{8}-/,"") : "Pending reference";
const TABS = [{id:"overview",label:"Overview",icon:"chart"},{id:"orders",label:"Bills",icon:"bill"},{id:"credits",label:"Credit accounts",icon:"wallet"},{id:"collections",label:"Collections",icon:"cash"}];
function today() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Colombo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(part=>[part.type,part.value]));
  return `${p.year}-${p.month}-${p.day}`;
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
  const points=key=>days.map((day,i)=>`${x(i)},${y(day[key])}`).join(" ");
  const day=active===null?null:days[active];
  return <section className="op-panel op-trend"><div className="op-panel-heading"><div><span className="op-eyebrow">DAILY PERFORMANCE</span><h2>Sales & money received</h2></div><div className="op-legend"><span className="sales">Sales</span><span className="received">Received</span></div></div>
    <div className="op-trend-detail" aria-live="polite">{day?<><strong>{shortDate(day.date)}</strong><span>Sales LKR {money(day.salesCents)}</span><span>Received LKR {money(day.collectedCents)}</span></>:<span>Hover or focus a day to inspect its totals. Values are in LKR.</span>}</div>
    <svg className="op-chart" viewBox={`0 0 ${width} ${height}`} role="group" aria-label="Daily sales and money received in the selected Sri Lanka date range">
      {[0,.25,.5,.75,1].map(fraction=><g key={fraction}><line x1={left} x2={width-right} y1={y(maximum*fraction)} y2={y(maximum*fraction)} stroke="#e8eee8"/><text x={left-10} y={y(maximum*fraction)+4} textAnchor="end" className="op-axis">{new Intl.NumberFormat("en",{notation:"compact",maximumFractionDigits:1}).format(maximum*fraction/100)}</text></g>)}
      <polyline fill="none" stroke="#1b604b" strokeWidth="3" strokeLinejoin="round" points={points("salesCents")}/><polyline fill="none" stroke="#bd9146" strokeWidth="2.5" strokeDasharray="5 4" points={points("collectedCents")}/>
      {days.map((d,i)=><g key={d.date} tabIndex={0} role="button" aria-label={`${shortDate(d.date)}. Sales LKR ${money(d.salesCents)}. Received LKR ${money(d.collectedCents)}.`} onFocus={()=>setActive(i)} onBlur={()=>setActive(null)} onMouseEnter={()=>setActive(i)} onMouseLeave={()=>setActive(null)} onClick={()=>setActive(i)} onKeyDown={e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();setActive(i);}}}>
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
    <div className="op-analytics-grid"><Trend days={report.days}/><section className="op-panel op-payment-panel"><span className="op-eyebrow">COLLECTIONS</span><h2>How money arrived</h2><strong className="op-payment-total"><small>LKR </small>{money(total)}</strong><div className={"op-payment-bar"+(!total?" empty":"")} role="img" aria-label={`Cash ${money(s.cashCents)} LKR; card ${money(s.cardCents)} LKR`}><span style={{width:cashPercent+"%"}}/></div><div className="op-payment-row"><span><i className="cash"/>Cash</span><strong>{money(s.cashCents)}</strong></div><div className="op-payment-row"><span><i className="card"/>Card</span><strong>{money(s.cardCents)}</strong></div><p>Includes upfront payments and collections on credit bills.</p><button className="op-text-button" onClick={onCredits}>View credit accounts <Icon name="arrow" size={15}/></button></section></div>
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
  async function exportRows(){if(exporting)return;setExporting(true);setActionError("");try{const value=await api("dashboard?"+new URLSearchParams({...range,section,search:debounced,kind,method,status,scope,orderType,format:"csv"}),{signal:AbortSignal.timeout(28000)});const url=URL.createObjectURL(new Blob(["\ufeff",value.csv],{type:"text/csv;charset=utf-8"}));const a=document.createElement("a");a.href=url;a.download=value.filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(f){fail(f,setActionError);}finally{setExporting(false);}}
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
        {busy&&!report?<div className="op-stat-grid" aria-label="Loading report">{[1,2,3,4].map(n=><div key={n} className="op-skeleton"/>)}</div>:s&&<><div className="op-stat-grid"><Stat label="Total sales" value={s.salesCents} note={`${count(s.count)} invoices in this period`} tone="featured" icon="chart"/><Stat label="Money received" value={s.collectedCents} note="Cash + card payments in this period" icon="cash"/><Stat label="Credit issued" value={s.creditIssuedCents} note={`${count(s.creditCount)} credit invoices in this period`} icon="bill"/><Stat label="Outstanding now" value={s.outstandingCents} note={`${count(s.outstandingCount)} unpaid credit invoices · all dates`} tone="gold" icon="wallet"/></div><p className="op-accounting-note">Sales include each credit invoice once when issued. Later installments increase money received. Outstanding shows the current balance across all dates.</p></>}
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
