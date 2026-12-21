# 外部审计交接范围

## 冻结版本

- 生产源码基线：`20a776dc877ee21c234d6e2e8246a63a9e5d2c65`
- 回归验收提交：`88f764b00c53678d11e508ad2a3825bed49b5612`
- 审计前安全闭环父提交：`1369ab0a8f89a8eeed35dd9de51d5326c752f8a3`
- USD Vault `upkeep()` 兼容性修复：`1957d2b9eb90ec576e27929698c212d347598139`
- 验收结果：483 项通过、0 失败、0 未解决跳过
- 编译器：Solidity 0.8.24，optimizer + `via_ir`

审计开始后，生产源码修改必须另开提交并重新执行全部门禁。证据和文档修正不得与生产逻辑修改混在同一个提交中。

审计包整理后新增一项 USD Vault 兼容性修复：目标固定区块证明 mint-direction 且低于
最小金额时，`upkeep()` 返回 `NoOp()`，而直接 `rebalance()` 返回
`OpUnavailable("min size")`。最新审计应以包含
`evidence/USD_VAULT_UPKEEP_MIN_SIZE_CLOSURE_ZH.md` 的分支 HEAD 为准，并单独复核提交
`1957d2b` 的错误优先级修改；旧 `c000f38` ZIP 仅是修复前审计包。

## 智能合约审计范围

| 层 | 目录/主要合约 | 最高关注点 |
|---|---|---|
| Bond | `src/bond/` | tranche 配对、到期结算、Oracle、资产/issuer 权限 |
| Controller | `src/controller/PerpController.sol` | mint/redeem、valueCap、Funding、rollover、upkeep、原子回滚 |
| Perp 储备 | `src/perp/` | canonical tranche、储备数组、recover、rollover deposit、资产守恒 |
| Policy | `src/policy/` | 动态费率、Planner、取整、危险配置边界、计划校验 |
| Oracle | `src/oracle/` | stale price、sequencer、缓存生命周期、错误优先级 |
| Vault | `src/vault/` | notes 定价、Genesis、session/capacity、rebalance、退出权益 |
| Router | `src/router/` | minOut、recipient、退款/dust、重入、原子性 |
| DEX/Inventory | `src/strategy/`, `src/inventory/` | 部分成交、回调授权、闪电贷状态、余额差、价格保护 |
| Governance/Genesis | `src/governance/`, `src/deploy/` | 初始化重放、角色移交、Timelock、最小锁定流动性 |

`frontend/` 和 Python Keeper 不属于本轮智能合约审计结论；它们需要单独的应用安全和运维审查。

## 审计方必须知道的差异

- 395 个目标公开函数中，373 个在固定证据和测试分支内标为 `EXACT_1_TO_1`。
- 19 个入口明确与目标不同；CTO 建议保留 18 个安全加固，FeePolicy 已批准采用固定区块 `54,990,962` 的目标后期运行参数。
- 3 个入口保留 `UNKNOWN`：自然 direct `mint2` 使用证据，以及两个 PairRouter 原始 Solidity 签名。
- 研究合约可以复现目标较宽松的 Perp 资产行为，但生产合约故意使用 canonical manager/tranche 校验。
- 这些分类不代表源码或字节码相同，也不代表可以替换目标现有代理 implementation。

完整逐入口清单：

- `docs/TARGET_DIVERGENCE_DECISIONS_ZH.md`
- `evidence/target-divergence-decisions.json`
- `evidence/target-final-function-coverage.json`

## 优先审计假设

1. Controller 与 PerpToken 跨合约资产移动在任何失败点都完整回滚。
2. RolloverPlanGuard 不会放过非法计划，也不会拒绝目标 Planner 产生的合法计划。
3. recover、reserve swap-pop 和 50 期容量边界不会漏记、重复记账或锁死退出。
4. 动态费率、valueCap 和单边退出不会绕过用户最小到账保护。
5. USD/Underlying Vault 的 notes 定价在首次存款、捐赠、零供应和最终退出时不可操纵。
6. DEX 部分成交、Inventory 回调和 Router 退款不会把前一用户 dust 结算给后一用户。
7. Oracle stale/sequencer/call failure 的错误优先级不会产生使用旧价的状态变化。
8. owner、keeper、swapper、Controller、Timelock 和 ProxyAdmin 的权限无法越权组合。

## 审计复现入口

核心验收文档：`evidence/AUDIT_CANDIDATE_ACCEPTANCE_20261129.md`。

补充审计入口：

- `audit-package/README_ZH.md`：审计包总索引和复现顺序；
- `evidence/PRE_AUDIT_SECURITY_CLOSURE_20261201.md`：高强度不变量与安全专项；
- `evidence/GOVERNANCE_MONITORING_REHEARSAL_20261201.md`：治理、Keeper 和监控演练。
- `evidence/USD_VAULT_UPKEEP_MIN_SIZE_CLOSURE_ZH.md`：修复前后目标差分、最小生产修改和健康监控复演。

必须执行的静态门禁：

```sh
forge build --offline --skip test --sizes
python3 script/check_runtime_sizes.py
python3 script/check_controller_storage_layout.py
python3 script/check_usd_vault_storage_layout.py
python3 script/check_underlying_perp_vault_storage_layout.py
python3 script/check_underlying_perp_vault_abi.py
python3 script/check_target_divergence_decisions.py
forge fmt --check
git diff --check
```

公开 Base 差分测试只允许只读 RPC，不需要也不得使用钱包或私钥。完整测试按验收报告中的互斥分组执行，不能把单进程 Solc/Yul 资源失败误报成测试失败。

## 审计交付要求

- 按严重度给出可复现问题、受影响资产和最小修复建议；
- 单独评价 19 个已知差异是否确实提升安全性；
- 单独评价已批准 FeePolicy 运行参数、配置 manifest 和治理设置顺序；
- 对每个修复提交重新检查资产守恒、失败原子性、尺寸和存储布局；
- 最终报告明确区分 target compatibility、clean-room safety design 和尚未求证行为。
