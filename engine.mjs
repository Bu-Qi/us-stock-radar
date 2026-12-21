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
async function quote(s){
 for(const host of ['query1','query2']){
 try{
 let r=await fetch('https://'+host+'.finance.yahoo.com/v8/finance/chart/'+s+'?interval=5m&range=5d&includePrePost=false',{headers:{'User-Agent':'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'},signal:AbortSignal.timeout(8000)})
 if(!r.ok)throw Error(r.status)
 const x=(await r.json()).chart.result[0]
 if(x.meta.currency!=='USD'||x.meta.exchangeTimezoneName!=='America/New_York')throw Error('market')
 return x
 }catch(e){console.warn(s,host,e.message)}
 }
}
function simulate(row,s,x,start,end){
 const q=x.indicators.quote[0],ts=x.timestamp||[]
 let trade=row.trades.find(t=>t.s===s)
 const at=start+900
 for(let t=trade?.next||at;t<end&&t+300<=now;t+=300){
 if(trade?.exit)return
 let i=ts.indexOf(t)
 let [o,h,l,c]=['open','high','low','close'].map(k=>q[k][i])
 if(![o,h,l,c].every(v=>Number.isFinite(v)&&v>0)||!q.volume[i])break
 if(!trade){
 const entry=o*1.0005
 trade={s,entry,at,qty:row.capital/row.symbols.length/entry}
 row.trades.push(trade)
 }
 let stop=trade.entry*.97,take=trade.entry*1.05
 let reason=o<=stop?'止损':o>=take?'止盈':l<=stop?'止损':h>=take?'止盈':t+300===end?'收盘':''
 trade.mark=c;trade.next=t+300
 if(reason){
 trade.exit=(reason==='止损'?Math.min(o,stop):reason==='止盈'?Math.max(o,take):c)*.9995
 trade.reason=reason;trade.pnl=(trade.exit-trade.entry)*trade.qty
 return
 }
 }
}
for(const row of days){
 if(row.done)continue
 const prev=days[days.indexOf(row)-1]
 if(prev&&!prev.done)break
 row.capital=prev?.equity??1000
 if(!row.symbols.length){row.done=true;row.equity=row.capital;row.status='空仓';continue}
 const ref=await quote('SPY')
 if(!ref){
 for(const url of ['https://api.nasdaq.com/api/quote/SPY/chart?assetclass=etf','https://stockanalysis.com/api/symbol/s/SPY/history?range=1D','https://api.nasdaq.com/api/quote/NVDA/chart?assetclass=stocks','https://api.stockanalysis.com/api/symbol/s/NVDA/history?range=1D','https://api.twelvedata.com/time_series?symbol=SPY&interval=5min&apikey=demo']){
 try{let r=await fetch(url,{headers:{'User-Agent':'Mozilla/5.0','Accept':'application/json'},signal:AbortSignal.timeout(6000)});console.log('SPY',r.status,(await r.text()).slice(0,400))}catch(e){console.log('SPY',e.message)}
 }
row.status='基准行情不可用，暂停';break}
 const periods=[ref.meta.currentTradingPeriod.regular,...(ref.meta.tradingPeriods?.regular||ref.meta.tradingPeriods||[]).flat()]
 const session=periods.find(z=>z&&day(z.start)===row.date)
 if(!session){
 row.status='等待交易时段确认'
 if(!row.trades.length&&day(now)>row.date&&!ref.timestamp?.some(t=>day(t)===row.date)){row.done=true;row.equity=row.capital;row.status='休市或行情缺失，跳过'}
 break
 }
 const {start,end}=session
 if(row.published>=start){row.done=true;row.equity=row.capital;row.status='非盘前发布，跳过';continue}
 const quotes=await Promise.all(row.symbols.map(quote))
 row.quotes=quotes.map((x,i)=>x?{s:row.symbols[i],price:x.meta.regularMarketPrice,time:x.meta.regularMarketTime}:null).filter(Boolean)
 quotes.forEach((x,i)=>{if(x)simulate(row,row.symbols[i],x,start,end)})
 row.equity=row.capital+row.trades.reduce((a,t)=>a+(t.pnl??(t.mark-t.entry)*t.qty),0)
 row.done=row.trades.length===row.symbols.length&&row.trades.every(t=>t.exit)
 row.status=row.done?'已结算':now<start+1200?'等待首根完整成交 K 线':row.trades.length<row.symbols.length||row.trades.some(t=>!t.exit&&t.next+600<now)?'等待缺失行情补齐':'模拟持仓'
 if(!row.done)break
}
ledger.checked=Math.floor(now)
fs.writeFileSync('ledger.json',JSON.stringify(ledger,null,2)+'\n')
