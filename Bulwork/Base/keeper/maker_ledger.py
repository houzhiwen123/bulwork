"""Crash-safe single-host journal for the disposable Base execution worker."""
from __future__ import annotations

from contextlib import contextmanager
from dataclasses import asdict
import fcntl
import json
import os
from pathlib import Path
import re
import tempfile


def _hash(value):
    if not isinstance(value, str) or not re.fullmatch(r"0x[0-9a-fA-F]{64}", value):
        raise ValueError("missing canonical hash")
    return value.lower()


class MakerLedger:
    def __init__(self, path, worker):
        self.file = Path(path).absolute()
        self.file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.call = worker.rpc.request
        self.limit = worker.remaining
        self.market = worker.market
        self.binding = dict(version=1, limit=self.limit, market=asdict(self.market),
                            pool=worker.c["dexPool"], genesis=self.header("0x0"))
        self.started = False
        with self.locked(worker):
            pass

    def header(self, tag):
        block = self.call("eth_getBlockByNumber", [tag, False])
        if not block or (tag != "latest" and int(block["number"],16) != int(tag,16)):
            raise ValueError("missing journal block")
        return _hash(block["hash"])

    @contextmanager
    def locked(self, worker):
        path = self.file.with_name(self.file.name+".lock")
        with open(path, "a+b") as guard:
            try:
                fcntl.flock(guard, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError as e:
                raise RuntimeError("another inventory worker is active") from e
            if self.file.is_symlink() or self.header("0x0") != self.binding["genesis"]:
                raise ValueError("invalid inventory journal binding")
            if not self.file.exists():
                if self.started or os.fstat(guard.fileno()).st_size:
                    raise RuntimeError("inventory journal missing")
                self.data = dict(binding=self.binding, remaining=self.limit, last=None,
                                 pending=None, anchor=None)
                self.save()
            if not os.fstat(guard.fileno()).st_size:
                guard.write(b"initialized\n")
                guard.flush()
                os.fsync(guard.fileno())
            self.started=True
            data = json.loads(self.file.read_text())
            if data["binding"] != self.binding:
                raise ValueError("inventory, deployment or budget changed")
            amount = data["remaining"]
            last = data["last"]
            if (type(amount) is not int or not 0 <= amount <= self.limit or
                    (last is not None and (type(last) is not int or last < 0)) or
                    ((last is None) != (amount == self.limit)) or
                    (last is not None and not data["anchor"])):
                raise ValueError("invalid inventory journal")
            if data["anchor"] and self.header(data["anchor"]["number"]) != data["anchor"]["hash"]:
                raise RuntimeError("settlement block replaced, reconciliation required")
            intent = data["pending"]
            self.data = data
            worker.remaining, worker.last = amount, last
            worker.pending = intent["plan"]["nonce"] if intent is not None else None
            yield

    def save(self):
        with tempfile.NamedTemporaryFile(mode="w", dir=self.file.parent, delete=False) as f:
            temp = f.name
            try:
                json.dump(self.data, f, sort_keys=True)
                f.flush()
                os.fsync(f.fileno())
                os.replace(temp, self.file)
                fd = os.open(self.file.parent, os.O_DIRECTORY)
                try:
                    os.fsync(fd)
                finally:
                    os.close(fd)
            finally:
                if os.path.exists(temp):
                    os.unlink(temp)

    def prepare(self, plan, tx):
        if self.data["pending"] is not None:
            raise RuntimeError("pending inventory order")
        n = self.call("eth_getTransactionCount", [plan["sender"], "latest"])
        if n != self.call("eth_getTransactionCount", [plan["sender"], "pending"]):
            raise RuntimeError("sender already has an outstanding transaction")
        tx["nonce"] = hex(int(n,16))
        self.data["pending"] = dict(plan=plan, senderNonce=int(n,16), txHash=None)
        self.save()  # Record intent before making the only send attempt.

    def submitted(self, h):
        self.data["pending"]["txHash"] = _hash(h)
        self.save()

    def resolve(self, worker):
        intent=self.data["pending"]
        plan=intent["plan"]
        tag=plan["blockNumber"]
        sender=plan["sender"].lower()
        if (sender != self.market.keeper.lower() or plan["target"].lower()!=self.market.inventory.lower()
                or plan["chainId"]!=self.market.chain or not 0<plan["budgetUsdc"]<=worker.remaining
                or plan["direction"] not in ("mint","redeem")
                or (worker.last is not None and plan["nonce"] != worker.last+1)
                or self.header(tag)!=_hash(plan["blockHash"])):
            raise ValueError("unresolved inventory intent mismatch")
        h=intent["txHash"]
        if not h:
            # Lost send response. Search canonical blocks without rebroadcasting.
            end=int(self.call("eth_blockNumber",[]),16)
            start=int(tag,16)+1
            if end-start>2048:
                raise RuntimeError("recovery range exceeded, reconcile manually")
            for number in range(start,end+1):
                block=self.call("eth_getBlockByNumber",[hex(number),True])
                if not block:
                    raise RuntimeError("incomplete recovery range")
                for tx in block["transactions"]:
                    if tx["from"].lower()==sender and int(tx["nonce"],16)==intent["senderNonce"]:
                        h=_hash(tx["hash"])
                        break
                if h:
                    break
        waiting=dict(status="pending",nonce=worker.pending,txHash=h,remainingUsdc=worker.remaining)
        if not h:
            return waiting
        h=_hash(h)
        receipt=self.call("eth_getTransactionReceipt",[h])
        if not receipt:
            return waiting
        tx=self.call("eth_getTransactionByHash",[h])
        number=receipt["blockNumber"]
        canonical=self.header(number)
        if (not tx or int(number,16)<=int(tag,16) or _hash(tx["hash"])!=h or
                _hash(receipt["transactionHash"])!=h or tx["blockNumber"]!=number or
                _hash(tx["blockHash"])!=canonical or _hash(receipt["blockHash"])!=canonical or
                int(tx["nonce"],16)!=intent["senderNonce"] or int(tx["value"],16)!=0 or
                tx["from"].lower()!=sender or (tx["to"] or "").lower()!=plan["target"].lower() or
                tx["input"].lower()!=plan["calldata"].lower()):
            raise ValueError("receipt does not match inventory intent")
        status=receipt["status"]
        if status not in ("0x0","0x1"):
            raise ValueError("invalid settlement status")
        nonce=int(self.call("eth_call",[{"to":plan["target"],"data":"0xaffed0e0"},number]),16)
        if nonce!=plan["nonce"]+int(status,16) or self.header(number)!=canonical:
            raise ValueError("inventory nonce or block changed")
        if status=="0x0":
            if receipt["logs"]:
                raise ValueError("unexpected reverted logs")
            result=dict(status="reverted",txHash=h,nonce=worker.pending,remainingUsdc=worker.remaining)
        else:
            result=worker._settle(plan,h,receipt,canonical)
        self.data.update(pending=None,remaining=worker.remaining,last=worker.last,
                         anchor={"number":number,"hash":canonical,"txHash":h,"status":status})
        self.save()
        worker.pending=None
        return result
