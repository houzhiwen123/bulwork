"""Pin only this interval's two public Planner replies. No broadcasts."""
from solve import main as solve
from pin import pin, json, time, R
from audit_quotes import summary
def compare(folder):
    folder=folder.resolve()
    for i in (0,1):
        data=json.loads((folder/f"{i}.json").read_text())
        expected={'underlyingAmtIn':'10000000','usdAmtIn':'0'}
        if i:expected['jrShare']='780000000000000000'
        if data['request']!=expected:raise ValueError("unexpected request")
        pin(data, folder/'vectors',f"{i}.json")
        time.sleep(1.25)
    rows=solve(folder,['orders'],2)
    report=summary(rows)
    (folder/'comparison.json').write_text(json.dumps(report,indent=1))
    print("same-block audit",json.dumps(report,ensure_ascii=False)[:1800])
    if len(rows)!=2 or report['errors']:raise ValueError("unmatched hourly quote")
