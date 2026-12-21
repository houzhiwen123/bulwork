"""Exercise the fixed authorized Base path on disposable local Anvil only."""
import time
import json
import tempfile
from collections import Counter
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from keeper.base_inventory import _encode
from keeper.local_anvil import require_loopback_rpc
from keeper.rpc import HttpJsonRpcClient
from keeper.base_maker import BaseMaker


def run():
    manifest = json.loads(Path(os.environ['FRONTEND_DEPLOYMENT_MANIFEST']).read_text())
    address = os.environ['BASE_LOCAL_INVENTORY_ADDRESS']
    url = manifest['rpcUrl']
    require_loopback_rpc(url)
    if manifest['chainId'] != 31337 or not manifest['classification'].startswith('LOCAL-CLEANROOM'):
        raise ValueError('requires an isolated local deployment')
    rpc = HttpJsonRpcClient(url)
    call = rpc.request
    if call('eth_chainId', []) != '0x7a69' or not call('web3_clientVersion', []).lower().startswith('anvil'):
        raise ValueError('local Anvil required')
    c = manifest['contracts']
    admin = manifest["roles"]["admin"]
    budget = 10_000_000_000
    step, hours = 300, 72
    pace = 0.25 if os.getenv("PACED_SOAK") == "1" else 0
    start = time.monotonic()
    def record(**fields):
        print(json.dumps(fields, sort_keys=True), flush=True)

    def send(to, data):
        tx = dict(to=to, data=data, gas="0x989680")
        tx["from"] = admin
        call("eth_call", [tx, "latest"])
        h = call("eth_sendTransaction", [tx])
        call("anvil_mine", [1])
        if call("eth_getTransactionReceipt", [h])["status"] != "0x1":
            raise AssertionError("local setup failed")

    def demand(n, sr):
        send(c["underlying"],"0x40c10f19"+_encode(int(admin,16),n))
        send(c["underlying"],"0x095ea7b3"+_encode(int(c["controller"],16),n))
        args = (n,0,1,0) if sr else (0,n,0,1)
        send(c["controller"],"0x00a9fae0"+_encode(*args))

    def nonce():
        return int(call("eth_call",[dict(to=address,data="0xaffed0e0"),"latest"]),16)

    with tempfile.TemporaryDirectory() as scratch:
        journal = Path(scratch)/"maker.json"
        worker = BaseMaker(rpc,manifest,address,budget,execute_local=True,state_path=journal)
        seen, counts, sides = set(), Counter(), Counter()
        expected = nonce()
        initial = expected
        t0 = int(call("eth_getBlockByNumber", ["latest",False])["timestamp"],16)
        invalid = False
        zero_ticks = resumed_fills = 0
        for tick in range(hours*3600//step+1):
            if tick:
                if pace:
                    time.sleep(pace)
                call("evm_setNextBlockTimestamp", [t0+step*tick])
                call("anvil_mine", [1])
            if tick in (1,241,433,625):
                demand(3_500_000,True)
            if tick in (145,337,529,721):
                demand(10_500_000,False)
            if tick in (42,54,288,300,564,576):
                invalid = tick in (42,288,564)
                send(c["underlyingOracle"],"0x91b7f5ed"+_encode(0 if invalid else 80_000*10**18))
            before = worker.remaining
            out = worker.tick()
            status = out["status"]
            counts[status]+=1
            if invalid:
                assert out == {"status":"deferred","reason":"btc_price_unavailable"}
                zero_ticks += 1
            if status == "settled":
                assert out["txHash"] not in seen and out["nonce"] == expected
                assert 0 <= worker.remaining < before and worker.pending is None
                expected += 1
                seen.add(out["txHash"])
                sides[out["direction"]]+=1
                resumed_fills += int(zero_ticks > 0)
            else:
                assert before == worker.remaining and status in ("idle","deferred","budget_exhausted")
            assert nonce() == expected
            b = call("eth_getBlockByNumber",["latest",False])
            record(tick=tick, block=int(b["number"],16), time=int(b["timestamp"],16),
                   invalid=invalid, remaining=worker.remaining, nextNonce=expected, **out)
        assert set(sides) == {"mint","redeem"} and min(sides.values()) >= 3
        assert zero_ticks == 36 and resumed_fills >= 6
        assert expected-initial == len(seen) and sum(counts.values()) == 865
        assert int(b["timestamp"],16)-t0 >= 72*3600
        record(passed=True, ticks=sum(counts.values()), counts=counts, sides=sides, outageTicks=zero_ticks,
               fillsAfterRecovery=resumed_fills, rawUSDCSpent=budget-worker.remaining,
               rawUSDCRemaining=worker.remaining, observedSeconds=int(b["timestamp"],16)-t0,
               wallSeconds=round(time.monotonic()-start,3))

if __name__ == "__main__":
    run()
