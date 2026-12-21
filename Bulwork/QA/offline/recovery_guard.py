def check(s,verified,now):
    if not verified or s['runnerLocked']: raise RuntimeError('unverified archive or active runner')
    lanes=list(s['lanes'].values())
    if len(lanes)!=3 or len({v['last'] for v in lanes})!=1: raise RuntimeError('inconsistent tips')
    for v in lanes:
        if v['pending'] or v['halted'] or len(set(v['receipts']))!=len(v['receipts']): raise RuntimeError('unsafe ledger')
    w=s['window']
    last=min(w['slots']-1,(int(now)-w['start']-86)//w['step'])
    return max(0,last-lanes[0]['last'])
