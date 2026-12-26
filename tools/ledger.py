"""用每个小时的真实仓库增量核对三站，避免把启动库存当作交易收益。"""
import json,sys
from pathlib import Path
from collections import Counter
root=Path(sys.argv[1]) if len(sys.argv)>1 else Path(__file__).resolve().parents[1]/'city/武陵389/交易联测'
data=json.loads((root/'report.json').read_text())
stock=data['stock']
orders={'天王坪':{'重息壤':1556},'心脏修缮站':{'重息壤':158,'灼铜零件':330},'盈天台':{'重息壤':1098,'优质芽针针剂':180}}
goals={'天王坪':42000,'心脏修缮站':27360,'盈天台':33600}
prices={'重息壤':27,'灼铜零件':70,'优质芽针针剂':22}
need=Counter()
for station,items in orders.items():
    assert sum(n*prices[k] for k,n in items.items())>=goals[station]
    need.update(items)
rows=[]
balance=Counter()
last=stock['start']
for hour in range(1,21):
    current=stock[f'hour{hour}']
    delta={item:current.get(item,0)-last.get(item,0) for item in prices}
    # 设备准入口需要手动重置，此处只扣除材料，不假设自动重置功能。
    balance.update(delta)
    balance.subtract(need)
    afterTrade=balance.copy()
    balance.subtract({'重息壤':60,'灼铜零件':30})
    assert min(balance.values())>=0,(hour,balance)
    rows.append(dict(hour=hour,delta=delta,afterTrade=afterTrade,afterReservingGear=dict(balance)))
    last=current
assert data['maintenance']==[7200,7200] and data['productionPass'] and data['powerPass']
assert stock['start']['灼铜装备原件']==stock['end']['灼铜装备原件']==30
result=dict(hours=len(rows),perHour=sum(goals.values()),trade=orders,prices=prices,remains=dict(balance),gearBatchObserved=30,
            assumedHourlyReservation={'重息壤':60,'灼铜零件':30},layoutAccepted=data['pass'],rows=rows)
(root/'三站逐时核算.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
print(result['perHour'],result['remains'])
