# 目标差异决策清单

版本基线：生产源码 `20a776d`，完整验收 `88f764b`。本清单只处理覆盖总表中 19 个 `CONFIRMED_DIVERGENCE` 和 3 个 `UNKNOWN`，不重新定义已经通过的 373 个 `EXACT_1_TO_1` 条目。

## CTO 结论

- 18 个差异建议保留为生产安全加固，不能为了表面 1:1 删除。
- FeePolicy 参数已由项目负责人在 2026-11-29 确认：采用2Factor固定区块 `54,990,962` 的正式运行参数，不采用目标初始化出厂参数。
- 3 个 UNKNOWN 是公开证据边界：1 个是自然 direct `mint2` 历史样本缺失，2 个是 PairRouter 原始 Solidity 名称/签名缺失。
- 这 22 项不阻止外部审计开始，但全部阻止“整套协议严格 100% 1:1”的宣传。
- 剩余 18 个安全加固差异在生产发布前需要项目负责人书面确认；没有确认前仍是发布门禁。

## 为什么不能直接照目标放宽

Perp SR/JR 的 9 个资金入口会被 Controller 的 rebalance、rollover、recover、redeem 和费用结算路径调用。本地实现额外检查 BondsManager、tranche 身份、登记状态、容量以及存取前后余额。如果删掉这些检查，错误资产或错误 Manager 可能进入储备账本，属于安全倒退。

其余差异主要阻止零地址依赖、未登记资产、残留 Oracle、危险费率曲线及零地址 swapper。它们改变的是错误输入和管理员误配置行为，不改变正常用户路径的已验证计算。

## 逐类决策

| 类别 | 数量 | CTO 建议 | 上线动作 |
|---|---:|---|---|
| Perp 资产/Manager 合法性 | 9 | 保留生产保护；隔离研究合约继续复现目标宽松行为 | 审计 canonicality、余额差和原子回滚 |
| 依赖、零地址和注册校验 | 7 | 保留 | 在部署脚本中固定合法地址并验证 codehash |
| 删除资产时清理 Oracle | 1 | 保留 | 文档注明重新添加资产必须重新设置 Oracle |
| FeePolicy 危险曲线校验 | 1 | 保留 | 治理只能提交通过端点安全校验的曲线 |
| FeePolicy Genesis 参数 | 1 | 已批准采用目标后期运行参数 | 使用 `config/fee-policy-2factor-live-54990962.json`，通过时间锁设置并复核 getter |
| direct `mint2` 自然历史 | 1 | 保留 UNKNOWN，不猜 | 有新交易哈希时追加重放；不再无限扫链 |
| PairRouter 原始 ABI 名称 | 2 | 保留 UNKNOWN，不猜 | 对外明确 ABI 为按 selector/layout 重建 |

## 19 项逐项签字表

“待确认”表示 CTO 建议已经给出，但项目负责人尚未书面批准生产版本保留该差异。确认不是技术验证的替代品；审计方仍需评价保护是否引入新的 DoS、锁资或兼容性风险。

| # | 合约 / 入口 | selector | 本地安全差异 | 删除保护的主要风险 | CTO 决策 | 负责人状态 |
|---:|---|---|---|---|---|---|
| 1 | BondIssuer `init` | `0xf09a4016` | 拒绝无效依赖，要求显式部署参数 | 错误 Manager/底层地址使发行系统永久不可用 | 保留 | 待确认 |
| 2 | BondsManager `addAsset` | `0x298410e5` | 拒绝零地址资产 | 零地址进入资产注册表，后续估值/转账异常 | 保留 | 待确认 |
| 3 | BondsManager `addIssuer` | `0x20694db0` | 拒绝零地址 issuer | 权限表污染和不可恢复的配置错误 | 保留 | 待确认 |
| 4 | BondsManager `init` | `0x19ab453c` | 校验 tranche implementation | clone 到无效实现，Bond 永久失效 | 保留 | 待确认 |
| 5 | BondsManager `removeAsset` | `0x4a5e42b1` | 同时清理旧 Oracle 状态 | 重新添加资产时继承陈旧/错误 Oracle | 保留 | 待确认 |
| 6 | BondsManager `updateOracle` | `0x83d998ae` | 仅允许已注册资产 | 为未知资产写入价格依赖，掩盖部署错误 | 保留 | 待确认 |
| 7 | PerpController `init` | `0x184b9559` | 校验核心依赖并使用 clean-room 部署配置 | 代理初始化后无法安全恢复依赖 | 保留 | 待确认 |
| 8 | FeePolicy `init` | `0xe1c7392a` | 不采用目标出厂默认值，部署后写入固定区块正式参数 | 使用错误经济参数导致用户费率/Funding 偏离 | 采用 block `54,990,962` live profile | **已批准 2026-11-29** |
| 9 | FeePolicy `updateFeeParams` | `0x9258a65e` | 拒绝端点外推可能下溢/回滚的曲线 | owner 误配置可使用户操作或 Funding 全面 DoS | 保留 | 待确认 |
| 10 | Perp JR `bondDepositsForRollover` | `0xb57b3436` | Manager 固定且核验实际产出 | 伪造 Manager/返回量污染储备 | 保留 | 待确认 |
| 11 | Perp JR `handleTransferReservesIn` | `0x4bb279fb` | 入账前校验 canonical tranche | 非法 token 进入储备数组并破坏估值 | 保留 | 待确认 |
| 12 | Perp JR `recover` | `0xce746024` | 阻止 poisoned row 进入后再清理 | recover 被恶意/错误资产永久阻断 | 保留 | 待确认 |
| 13 | Perp JR `registerTranche` | `0x4230cc0d` | 仅注册指定 Manager 的合法 tranche | 任意地址占满 50 期容量或污染账本 | 保留 | 待确认 |
| 14 | Perp JR `transferReservesTo` | `0x29e81bd0` | 要求已注册合法资产并核验余额 | 未登记资产自动流入接收方造成漏记 | 保留 | 待确认 |
| 15 | Perp SR `handleTransferReservesIn` | `0x4bb279fb` | 入账前校验 canonical tranche | 非法 token 进入储备数组并破坏估值 | 保留 | 待确认 |
| 16 | Perp SR `recover` | `0xce746024` | 阻止 poisoned row 进入后再清理 | recover 被恶意/错误资产永久阻断 | 保留 | 待确认 |
| 17 | Perp SR `registerTranche` | `0x4230cc0d` | 仅注册指定 Manager 的合法 tranche | 任意地址占满 50 期容量或污染账本 | 保留 | 待确认 |
| 18 | Perp SR `transferReservesTo` | `0x29e81bd0` | 要求已注册合法资产并核验余额 | 未登记资产自动流入接收方造成漏记 | 保留 | 待确认 |
| 19 | USD Vault `updateSwapper` | `0x064da6f5` | 拒绝零地址 swapper | 误操作可禁用结算角色且缺乏直接恢复路径 | 保留 | 待确认 |

负责人批准时，应在独立决策提交中把对应 JSON 条目的 `approvalStatus` 写为带日期的明确状态，并同步更新 `pendingOwnerApproval`。不得仅修改本文而不更新机器可读账本。

## 资金入口明细

| 合约 | 入口 | 目标与生产的差异 | 决策 |
|---|---|---|---|
| Perp JR | `bondDepositsForRollover` | 目标信任传入的非空 Manager；生产固定 Manager 并核验产出 | 保留保护 |
| Perp JR | `handleTransferReservesIn` | 目标更依赖下游失败；生产先校验 canonical tranche | 保留保护 |
| Perp JR | `recover` | 目标可遇到 poisoned row；生产阻止非法 row 进入 | 保留保护 |
| Perp JR | `registerTranche` | 目标允许任意地址进入注册流程；生产要求合法 tranche | 保留保护 |
| Perp JR | `transferReservesTo` | 目标允许自动注册/下游失败；生产要求已注册合法资产 | 保留保护 |
| Perp SR | `handleTransferReservesIn` | 同上 | 保留保护 |
| Perp SR | `recover` | 同上 | 保留保护 |
| Perp SR | `registerTranche` | 同上 | 保留保护 |
| Perp SR | `transferReservesTo` | 同上 | 保留保护 |

## 管理和初始化明细

| 合约 | 入口 | 决策 |
|---|---|---|
| BondIssuer | `init` | 保留非零依赖和显式本地部署参数 |
| BondsManager | `init` | 保留非零 tranche implementation 校验 |
| BondsManager | `addAsset` | 拒绝零地址 |
| BondsManager | `addIssuer` | 拒绝零地址 |
| BondsManager | `removeAsset` | 删除资产时清理旧 Oracle |
| BondsManager | `updateOracle` | 必须先注册资产 |
| PerpController | `init` | 保留依赖验证和 clean-room 部署配置 |
| FeePolicy | `updateFeeParams` | 保留危险曲线校验 |
| USD Vault | `updateSwapper` | 拒绝零地址 swapper |
| FeePolicy | `init` | 初始化行为仍不同；有效运行参数已批准采用目标后期配置 |

### FeePolicy 已确认方案

| 方案 | 初始 flash base fee | Funding/debasement | fee collector | 影响 |
|---|---:|---|---|---|
| A：目标初始化配置 | 0.5% | lag 30；上下限约 0.5%–2.5% | 初始化调用者 | 初始化行为更接近目标，但会改变当前本地经济参数 |
| B：当前 clean-room 配置 | 0 | SR/JR 使用各自 lag 168 和独立上下限 | 初始化后由治理显式配置 | 已通过当前完整生命周期与费率验收，部署步骤更多 |

项目负责人已选择 B。冻结配置位于 `config/fee-policy-2factor-live-54990962.json`：基础费和 Flash 基础费均为 0，使用目标后期动态曲线、lag 168、AUM 费 0、协议抽成 0；fee collector 在部署时通过 Safe + Timelock 明确设置。若未来要求目标代理级初始化兼容，再单独实现 A，不能在审计期间混改。

## 下一道发布门禁

外部审计可以立即基于 `88f764b` 及后续仅文档提交开始。生产部署前必须完成：

1. 项目负责人确认 18 个安全加固差异继续保留；
2. 部署脚本读取并逐 getter 验证已批准的 FeePolicy 运行参数；
3. 审计方重点检查 9 个 Perp 资金入口、rollover 原子性和 FeePolicy 配置边界；
4. 对外材料不得宣称整套协议 100% 严格 1:1；
5. 执行 `python3 script/check_target_divergence_decisions.py`，保证覆盖表和决策表没有漂移。
