"""Extra attestation for the exact local BaseInventory versions emitting a final event."""
from .settlement import INVENTORY_REDEEMED
INVENTORY_SETTLED="0x9fa0324b812ba9336a97e6b13a30f3c2323c394845172d6deeede07a3b9a1fe1"

def verify_inventory_event(receipt,inventory,side,nonce,amounts):
    if side=="mint":
        topic=INVENTORY_SETTLED
        values=[amounts[k] for k in ("grossUsdc","netUsdc","underlyingSats")]
    elif side=="redeem":
        topic=INVENTORY_REDEEMED
        values=[amounts[k] for k in ("underlyingSats","receivedUsdc")]
    else:
        raise ValueError("unknown fill side")
    events=[e for e in receipt["logs"] if e["address"].lower()==inventory.lower()]
    if len(events)!=1:
        raise ValueError("missing or duplicate local inventory event")
    event=events[0]
    if (event.get("removed") or event["topics"]!=[topic,f"0x{nonce:064x}"] or
        event["data"]!="0x"+"".join(f"{v:064x}" for v in values) or
        any(event[k]!=receipt[k] for k in ("transactionHash","blockHash","blockNumber"))):
        raise ValueError("local inventory nonce or amount mismatch")
