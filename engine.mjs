import fs from 'node:fs'
import {execFileSync} from 'node:child_process'
const now=Date.now()/1000, day=t=>new Date(t*1000).toISOString().slice(0,10)
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'))
const ledger=fs.existsSync('ledger.json')?read('ledger.json'):{days:[]}
const d=read('daily.json'), published=Number(execFileSync('git',['log','-1','--format=%ct','--','daily.json']).toString())
const symbols=[...new Set(d.stocks.map(x=>x[0]).filter(s=>/^[A-Z][A-Z.]{0,8}$/.test(s)))].slice(0,3)
const days=ledger.days
if(d.date===day(now)&&!days.some(x=>x.date===d.date)&&now<=Date.parse(d.date+'T21:00Z')/1000)
 days.push({date:d.date,published,symbols,trades:[]})
function sessionFor(date){
 const base=Date.parse(date+'T12:00Z')
 const hour=Number(new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hourCycle:'h23',hour:'2-digit'}).format(base))
 const start=base/1000+(9.5-hour)*3600
 return {start,end:start+(['2026-12-24','2027-11-26','2028-07-03','2028-11-24'].includes(date)?3.5:6.5)*3600}
}
function pressure(row,s,x,start,end){
 const samples=(row.samples??={})[s]??=[]
 const meta=x?.meta
 const at=meta?.stamp, v=meta?.total, p=meta?.regularMarketPrice
 const last=samples.at(-1)
 if(at>=start&&at<=Math.min(now+60,end)&&v>0&&p>0&&(!last||at>last.at&&v>=last.v))
  samples.push({at,v,p})
 const b=samples.at(-1)
 if(!b||Math.min(end,now)-b.at>1200)return {label:now<start?'等待开盘':'量价数据不足',at:b?.at}
 const parts=samples.slice(1).map((n,i)=>({dt:n.at-samples[i].at,dv:n.v-samples[i].v,price:(n.p+samples[i].p)/2}))
 const vol=b.v-samples[0].v
 const cost=vol>0?parts.reduce((a,k)=>a+k.dv*k.price,0)/vol:null
 const info={at:b.at,from:samples[0].at,cost,p:b.p}
 const blocks=parts.filter(k=>k.dt>=180&&k.dt<=1800&&k.dv>0)
 if(blocks.length<4||blocks.at(-1)!==parts.at(-1))return {...info,label:'积累成交量样本'}
 const curr=blocks.pop(),base=blocks.slice(-6)
 const ratio=curr.dv/curr.dt/(base.reduce((a,k)=>a+k.dv,0)/base.reduce((a,k)=>a+k.dt,0))
 const move=b.p/samples.at(-2).p-1
 const dir=move>=.002&&b.p>cost?1:move<=-.002&&b.p<cost?-1:0
 const label=ratio>=1.5?(dir===1?'放量偏买':dir===-1?'放量偏卖':'放量分歧'):'未见明显放量'
 return {...info,label,ratio,move}
}
function stamp(str,date,start){
 const m=String(str).match(/(\w+ \d+, \d{4})\s+(\d+):(\d+)(?::(\d+))?\s*(AM|PM)/i)
 if(!m||Date.parse(m[1]+' UTC')!==Date.parse(date))return null
 return start+((+m[2]%12+(m[5].toUpperCase()==='PM'?12:0))*60+Number(m[3])-570)*60+Number(m[4]||0)
}
async function quote(s,date){
 try{
 const r=await fetch('https://api.nasdaq.com/api/quote/'+s+'/chart?assetclass='+(s==='SPY'?'etf':'stocks'),{headers:{'User-Agent':'Mozilla/5.0',Accept:'application/json'},signal:AbortSignal.timeout(9000)})
 const x=(await r.json()).data
 const {start,end}=sessionFor(date)
 const buckets=new Map()
 for(const pt of x.chart.sort((a,b)=>a.x-b.x)){
 const m=pt.z.dateTime.match(/(\d+):(\d\d)\s*(AM|PM)/i)
 if(!m||day(pt.x/1000)!==date||!(pt.y>0))continue
 const t=start+((+m[1]%12+(m[3].toUpperCase()==='PM'?12:0))*60+Number(m[2])-570)*60
 if(t<start||t>=end||t>now)continue
 const k=Math.floor(t/300)*300
 if(!buckets.has(k))buckets.set(k,[])
 buckets.get(k).push(Number(pt.y))
 }
 const q={open:[],high:[],low:[],close:[],volume:[]}
 for(const list of buckets.values()){
 q.open.push(list[0]);q.high.push(Math.max(...list));q.low.push(Math.min(...list));q.close.push(list.at(-1));q.volume.push(list.length)
 }
 const price=Number(x.lastSalePrice.replace(/[$,]/g,''))
 if((now<start+300||buckets.size)&&price>0)return {meta:{regularMarketPrice:price,regularMarketTime:x.timeAsOf,provider:'Nasdaq',stamp:stamp(x.timeAsOf,date,start),total:Number(String(x.volume).replaceAll(',',''))},timestamp:[...buckets.keys()],indicators:{quote:[q]}}
 }catch(e){console.warn(s,e.message)}

 for(const host of ['query1','query2']){
 try{
 let r=await fetch('https://'+host+'.finance.yahoo.com/v8/finance/chart/'+s+'?interval=5m&range=5d&includePrePost=false',{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'},signal:AbortSignal.timeout(8000)})
 if(!r.ok)throw Error(r.status)
 const x=(await r.json()).chart.result[0]
 if(x.meta.currency!=='USD'||x.meta.exchangeTimezoneName!=='America/New_York')throw Error('market')
 x.meta.total=x.meta.regularMarketVolume;x.meta.stamp=x.meta.regularMarketTime;return x
 }catch(e){console.warn(s,host,e.message)}
 }
}
function simulate(row,s,x,start,end,order){
 const q=x.indicators.quote[0],ts=x.timestamp||[]
 let trade=row.trades.find(t=>t.s===s)
 const at=order?.buy.at??(start+900)
 for(let t=trade?.next||at;t<end&&t+300<=now;t+=300){
 if(trade?.exit)return
 let i=ts.indexOf(t)
 let [o,h,l,c]=['open','high','low','close'].map(k=>q[k][i])
 if(![o,h,l,c].every(v=>Number.isFinite(v)&&v>0)||!q.volume[i])break
 if(!trade){
 const entry=o*1.0005
 trade={source:x.meta.provider||"Yahoo",s,entry,at,qty:row.capital/row.symbols.length/entry}
 row.trades.push(trade)
 }
 let stop=trade.entry*.97,take=trade.entry*1.05
 let reason=order?.sell?.at===t?'放量偏卖':o<=stop?'止损':o>=take?'止盈':l<=stop?'止损':h>=take?'止盈':t+300===end?'收盘':''
 trade.mark=c;trade.next=t+300
 if(reason){
 trade.exit=(reason==='放量偏卖'?o:reason==='止损'?Math.min(o,stop):reason==='止盈'?Math.max(o,take):c)*.9995
 trade.reason=reason;trade.pnl=(trade.exit-trade.entry)*trade.qty
 return
 }
 }
}
function runSignal(row,quotes,start,end,observed){
 const b=row.signalBook
 if(b.done)return
 for(const [i,s] of row.symbols.entries()){
  const sig=row.signals[s],x=quotes[i],order=b.orders[s]
  if(order&&x)simulate(b,s,x,start,end,order)
  const trade=b.trades.find(t=>t.s===s)
  const at=(Math.floor(observed/300)+1)*300
  if(!x||at>=end||observed<start||!sig.at||observed-sig.at>1200||sig.at>observed||trade?.exit)continue
  const action={...sig,sample:sig.at,observed,at}
  if(!order&&sig.label==='放量偏买') b.orders[s]={buy:action}
  if(order&&!order.sell&&sig.label==='放量偏卖'&&sig.at>order.buy.sample){
   if(!trade&&observed<order.buy.at)delete b.orders[s]
   else order.sell=action
  }
 }
 b.equity=b.capital+b.trades.reduce((a,t)=>a+(t.pnl??(t.mark-t.entry)*t.qty),0)
 const pending=Object.keys(b.orders).length-b.trades.length
 b.done=(now>=end+1800||now>=end&&!pending||b.trades.length===row.symbols.length)&&b.trades.every(t=>t.exit)
 b.status=b.done?(pending?'已结算 · 缺价未成交':b.trades.length?'已结算':'无成交 · 留现金'):now<start?'等待开盘':pending?'等待成交行情':b.trades.some(t=>!t.exit)?'模拟持仓':'等待放量偏买'
}
for(const row of days){
 if(row.done&&row.date!==day(now)&&(!row.signalBook||row.signalBook.done))continue
 if(row.done&&!row.trades.length&&(!row.signalBook||row.signalBook.done))continue
 const prev=days[days.indexOf(row)-1]
 if(prev&&(!prev.done||prev.signalBook&&!prev.signalBook.done)){row.status='等待上一交易日行情补齐';break}
 row.capital=prev?.equity??1000
 if(!row.symbols.length){row.done=true;row.equity=row.capital;row.status='空仓';continue}
 const {start,end}=sessionFor(row.date)
 if(row.date===d.date&&!row.reasons&&row.published===published){
 row.reasons=Object.fromEntries(d.stocks.map(([s,n,f,r,t,x])=>[s,[r,t,x]]))
 row.context=d.title
 }
 if(day(now)>row.date&&!row.trades.length&&!row.signalBook){row.status='休市或无成交数据';row.done=true;row.equity=row.capital;continue}
 if(row.published>=start){row.done=true;row.equity=row.capital;row.status='非盘前发布，跳过';continue}
 row.signalBook??={capital:prev?.signalBook?.equity??days.slice(0,days.indexOf(row)).reverse().find(r=>r.signalBook)?.signalBook.equity??1000,symbols:row.symbols,trades:[],orders:{}}
 const quotes=await Promise.all([...row.symbols,'SPY'].map(s=>quote(s,row.date)))
 const spy=quotes.pop()
 if(spy){
 const ts=spy.timestamp||[],q=spy.indicators.quote[0],i=ts.indexOf(start+900)
 const k=ts.findLastIndex(t=>t>=start+900&&t<end&&t+300<=now)
 if(i>=0&&k>=i&&q.open[i]>0&&q.close[k]>0)row.spy={pct:q.close[k]/q.open[i]-1,at:ts[k]+300,final:ts[k]+300===end}
 }
 row.signals=Object.fromEntries(row.symbols.map((s,i)=>[s,pressure(row,s,quotes[i],start,end)]))
 row.quotes=quotes.map((x,i)=>x?{s:row.symbols[i],source:x.meta.provider||"Yahoo",price:x.meta.regularMarketPrice,time:x.meta.regularMarketTime}:null).filter(Boolean)
 quotes.forEach((x,i)=>{if(x)simulate(row,row.symbols[i],x,start,end)})
 row.equity=row.capital+row.trades.reduce((a,t)=>a+(t.pnl??(t.mark-t.entry)*t.qty),0)
 row.done=(row.trades.length===row.symbols.length||now>=end+1800)&&row.trades.every(t=>t.exit)
 row.status=row.done?(row.trades.length<row.symbols.length?'已结算 · 缺行情标的留现金':'已结算'):now<start?'等待开盘':now<start+1200?'等待首根完整成交 K 线':row.trades.length<row.symbols.length||row.trades.some(t=>!t.exit&&t.next+600<now)?'等待缺失行情补齐':'模拟持仓'
 runSignal(row,quotes,start,end,Date.now()/1000)
 if(!row.done||!row.signalBook.done)break
}
ledger.checked=Math.floor(now)
fs.writeFileSync('ledger.json',JSON.stringify(ledger,null,2)+'\n')
