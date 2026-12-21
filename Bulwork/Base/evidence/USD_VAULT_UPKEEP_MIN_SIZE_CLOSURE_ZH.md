# USD Vault `upkeep()` 最小金额错误优先级闭环

## 结论

本轮确认并修复了一项目标兼容性错误：在“当前方向为增持 Perp、但可执行金额低于
`minOpUsdVal`”的状态下，目标 2Factor 的 `upkeep()` 返回 `NoOp()`，而修复前本地实现
返回 `OpUnavailable("min size")`。

修复后：

- `upkeep()` 精确返回 `NoOp()`；
- 同一状态下直接调用 `rebalance()` 仍返回 `OpUnavailable("min size")`；
- Keeper 继续只把 USD Vault `upkeep()` 的 `NoOp()` 当作正常无工作结果；
- 没有把整个 `OpUnavailable(string)` selector 加入无害白名单；
- 本地完整 Anvil 演练从 `degraded` 恢复为 `healthy`，硬错误和告警均为零。

生产修复提交：`1957d2b9eb90ec576e27929698c212d347598139`。

## 安全与证据边界

- 目标证据使用公开 Base 链固定区块的只读 Foundry fork。
- 未使用钱包、私钥、签名、广播、`deal` 或 `store` 修改目标余额/存储。
- 目标实现锁定为 `0xF85EE52a320F2B8CF4E670cd40D8218519FDaACF`。
- 目标 Vault 代理为 `0xe356D1Ed9AD82cCc79E70F50aBCE08057e8d75F3`。
- 固定区块为 `53,526,143`，chain ID 为 `8453`。

## 初始假设及反证

初始假设是：目标 `upkeep()` 会与目标 `rebalance()` 一样，在该状态返回
`OpUnavailable("min size")`。固定区块探针直接反驳了这个假设：

| 同一目标状态 | 精确结果 |
|---|---|
| `rebalance()` | `OpUnavailable("min size")` / `0xf0b62b3b` |
| `upkeep()` | `NoOp()` / `0x00219cf1` |

目标 `upkeep()` 回滚后，以下值逐项不变：

- `sessionBudgetUsdVal`；
- `sessionOpenedAtSec`；
- `sessionIsMintingPerp`；
- Vault 的 USDC 余额；
- Vault 的 cbBTC 余额。

因此，这不是“Keeper 应忽略 min-size 错误”，而是本地 Vault 的错误优先级与目标不一致。

## 根因

修复前本地 `upkeep()` 先调用 `_loadExecutionContext(true)`。该函数在返回方向前会调用
`_validatedRebalancePlan()`，后者先执行 session/minimum 检查，因此 `min size` 抢在
`upkeep()` 的 mint-direction `NoOp` 判断之前返回。

目标证据说明，`upkeep()` 的 mint-direction no-work 判断应位于 minimum-size guard 之前，
但健康检查与 Oracle 检查仍应保留在此前，不能通过一个未经健康验证的快速返回绕开依赖检查。

## 最小修复

`UsdVault` 的内部计划校验新增 `mintIsNoOp` 上下文参数：

- `upkeep()` 使用 `mintIsNoOp=true`；
- `rebalance()`、`swap()` 使用 `false`；
- 健康检查、USD Oracle、underlying Oracle 和 DEX/reference-price 检查顺序不变；
- 只有确认 raw capacity 非零且当前为 mint 方向后，`upkeep()` 提前返回 `NoOp()`；
- redeem-side idle-underlying settlement 行为保持不变。

外部 ABI、事件、权限和存储布局均未改变。

## 回归结果

| 验收项 | 结果 |
|---|---:|
| 完整目标 Phase 4 固定区块探针 | 7 passed / 0 failed |
| 本地 USD Vault 全部分组 | 87 passed / 0 failed |
| PairRouter 主体、Genesis 与真实核心集成 | 27 passed / 0 failed |
| Inventory USD Vault 报价边界 | 3 passed / 0 failed |
| 全协议状态不变量 | 5 passed / 0 failed；10,240 calls；0 reverts/discards |
| Keeper 离线测试 | 41 passed / 0 failed；2 opt-in skipped |
| 本地 Keeper/Anvil 完整集成 | 1 passed / 0 failed |
| Keeper 最终健康状态 | `healthy` |
| Keeper hard errors / alerts | `0 / 0` |
| 已确认维护交易 | 4 |
| `UsdVault` runtime | `23,832 / 24,000` bytes；168 bytes headroom |

新增本地回归在完全相同的 Vault 状态上同时断言：

1. `upkeep()` 返回 `NoOp()` 且状态指纹不变；
2. `rebalance()` 返回 `OpUnavailable("min size")` 且状态指纹不变。
3. 同一低金额状态下 DEX unhealthy 仍先于 `NoOp()` 返回，健康检查未被快速路径绕过。

单进程全仓 via-IR 编译以及单独的 `FullProtocolThreeVaultLifecycle` 编译在本机超过10分钟
资源容忍线后被主动停止，没有产生编译或测试失败。当前修改涉及的 USD Vault 全部分组、
PairRouter、Inventory、完整 Keeper/Anvil 部署和全协议状态不变量均使用修改后的源码独立通过。
该环境限制不被表述为测试通过，也不被误报为代码失败。

尺寸门禁仍通过，但 `UsdVault` 只剩168字节余量，后续功能不得继续直接堆入该合约；任何
新增生产逻辑都必须先重新测量并优先外移纯规划/辅助逻辑。

## 运维处理

Keeper 的 USD Vault `upkeep()` 无害 selector 集合仍只有 `NoOp()`。这点非常重要：
`OpUnavailable(string)` 还承载 unhealthy DEX、Oracle divergence、flash fee 等真实故障，
不能因为本次问题把 `0xf0b62b3b` 整体静默处理。

修复后的完整本地部署演练记录：

| Artifact | SHA-256 |
|---|---|
| `audit-drill-20261201-upkeep-fix/anvil-result.json` | `d926aa01fb716cdb1ae591dd7421c21e804522dbce198120c6501fcfdd935130` |
| `audit-drill-20261201-upkeep-fix/keeper-health.json` | `b4e55dc80906270d27559dd38471162f6a783206dcba97651f7c886d790e231f` |
| `audit-drill-20261201-upkeep-fix/keeper-metrics.prom` | `eb571d1e1dd3449fece71dd8cd23dbb02916c795f0a6e168d27deb92b6b22196` |
| `audit-drill-20261201-upkeep-fix/keeper-events.jsonl` | `475aa711f52a6f121c212c74773ba4ab6323ec26cfdeda8509dd80c967d4aa52` |

## 状态

该 `degraded` 项已经闭环，不再是发布阻断项。真实资金发布仍被独立专业审计、18 项安全
差异书面确认、生产 Safe/signer/RPC/告警通道配置、部署级 attestation 和事故桌面演练阻止。

