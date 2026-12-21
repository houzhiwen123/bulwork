# TwoFactor clean-room 外部审计包

## 1. 审计基线

- 生产 Solidity 冻结提交：`20a776dc877ee21c234d6e2e8246a63a9e5d2c65`
- 当前审计证据父提交：`1369ab0a8f89a8eeed35dd9de51d5326c752f8a3`
- USD Vault 兼容性修复提交：`1957d2b9eb90ec576e27929698c212d347598139`
- 分支：`codex/target-admin-abi-closure`
- Solidity：`0.8.24`，optimizer + `via_ir`
- Forge：`1.6.0-v1.7.0`，commit `f83bad912a9dba7bf0371def1e70bb1896048356`

冻结依赖：

- `forge-std`: `77041d2ce690e692d6e03cc812b57d1ddaa4d505`（tag `v1.9.7`）
- `openzeppelin-contracts`: `c64a1edb67b6e3f4a15cca8909c9482ad33a02b0`
- `openzeppelin-contracts-upgradeable`: `e725abddf1e01cf05ace496e950fc8e243cc7cab`（tag `v5.4.0`）

原生产基线之后只有一项已验收的生产源码变化：提交 `1957d2b` 调整 USD Vault
`upkeep()` 的 mint-direction/minimum-size 错误优先级，不改变外部 ABI、存储布局、权限或
Keeper 白名单。审计人员应以该修复提交审查最新合约，并以当前分支读取后续报告和机器
证据。任何新的 `src/` 修改必须单独提交，并重新执行本包全部门禁。

## 2. 审计范围

智能合约主范围：

- `src/bond/`
- `src/controller/`
- `src/perp/`
- `src/policy/`
- `src/oracle/`
- `src/vault/`
- `src/router/`
- `src/strategy/`
- `src/inventory/`
- `src/governance/`
- `src/deploy/`

辅助审查范围：

- `script/`：部署和静态门禁；
- `test/`：本地、差分、不变量、治理和攻击回归；
- `keeper/` 与 `keeper_tests/`：独立运维安全审查；
- `frontend/`：独立前端/钱包安全审查，不属于 Solidity 审计结论。

明确不在“严格 2Factor 1:1”声明内：

- `GenesisSeeder`、`ProtocolTimelock`、`RolloverPlanGuard`、`PerpMath`、Python Keeper；
- 19 项已确认目标差异；
- 3 项公开证据仍不足的 `UNKNOWN`；
- 目标源码、字节码、代理存储和内部架构等同性。

## 3. 必读顺序

1. `docs/EXTERNAL_AUDIT_HANDOFF_ZH.md`：范围、风险假设和复现入口。
2. `evidence/AUDIT_CANDIDATE_ACCEPTANCE_20261129.md`：完整 483 次分组验收。
3. `evidence/PRE_AUDIT_SECURITY_CLOSURE_20261201.md`：180,224 次高强度状态调用和本轮安全闭环。
4. `docs/TARGET_DIVERGENCE_DECISIONS_ZH.md`：19 项已知差异、3 项 UNKNOWN 和负责人确认状态。
5. `evidence/target-divergence-decisions.json`：机器可读决策账本。
6. `evidence/target-final-function-coverage.json`：395 个目标公开函数覆盖账本。
7. `evidence/GOVERNANCE_MONITORING_REHEARSAL_20261201.md`：治理、Keeper、故障注入与监控演练。
8. `docs/GOVERNANCE_HANDOVER.md` 与 `keeper/OPERATIONS.md`：生产交接和事故响应边界。

## 4. 最高优先级审计问题

1. Controller、PerpToken、BondsManager 跨合约资金移动是否在任意失败点原子回滚。
2. RolloverPlanGuard 是否既不放过非法计划，也不拒绝 canonical Planner 的合法计划。
3. recover、swap-pop、50 期容量和零额条目是否可能漏记资产或锁死退出。
4. 动态费率、valueCap、单边退出和 minOut 是否能被组合绕过。
5. Vault 的首次存款、捐赠、零供应、部分退出和最终退出是否保持每个用户权益。
6. DEX 部分成交、Inventory 回调、Router 退款和 dust 是否可跨用户串账。
7. Oracle stale、sequencer、调用失败和缓存清理是否有旧价状态变化窗口。
8. Safe、Timelock、ProxyAdmin、owner、keeper 和 swapper 是否存在权限组合绕过。
9. 19 项安全差异是否真的提高安全性，是否引入新的 DoS 或兼容性风险。
10. Controller 仅余 39 字节内部尺寸余量，任何修复是否需要进一步拆分。

## 5. 复现门禁

```sh
forge build --offline --sizes
python3 script/check_runtime_sizes.py
python3 script/check_controller_storage_layout.py
python3 script/check_usd_vault_storage_layout.py
python3 script/check_underlying_perp_vault_storage_layout.py
python3 script/check_underlying_perp_vault_abi.py
python3 script/check_target_divergence_decisions.py
forge fmt --check
git diff --check
```

治理与 Keeper：

```sh
forge test --offline --match-path 'test/Governance*.t.sol' -vv
python3 -m unittest discover -s keeper_tests -v
python3 -m keeper.soak --cycles 1000 --seed 20261201 --output .keeper/soak-result.json
RUN_KEEPER_ANVIL_E2E=1 python3 -m unittest \
  keeper_tests.test_local_anvil.LocalAnvilIntegrationTest.test_complete_local_keeper_lifecycle -v
```

高强度不变量：

```sh
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=64 forge test --offline \
  --match-path test/FullProtocolStatefulInvariant.t.sol -vv
FOUNDRY_INVARIANT_RUNS=256 FOUNDRY_INVARIANT_DEPTH=64 forge test --offline \
  --match-path test/OperationalStatefulInvariant.t.sol -vv
```

公开 Base 差分只允许只读 archive RPC，不得使用钱包、私钥、签名或广播。完整互斥测试分组以验收报告为准，不能把 RPC 缺失或单进程编译资源不足误报成合约失败。

## 6. 当前发布门禁

审计可以开始，但真实资金发布仍被以下事项阻止：

- 独立专业审计及修复回归尚未完成；
- 18 项安全差异仍待项目负责人书面确认；
- 3 项 UNKNOWN 仍阻止严格 100% 1:1 宣传；
- 生产 Safe、Timelock、ProxyAdmin、Keeper signer、RPC 和监控地址尚未填写和双人复核；
- USD Vault `upkeep()` 的 `min size` 错误优先级已由固定区块目标探针闭环并修复；重复本地监控演练为 `healthy`、0 硬错误、0 告警，详见 `evidence/USD_VAULT_UPKEEP_MIN_SIZE_CLOSURE_ZH.md`；
- 未执行限额公开测试部署、真实告警通道和事故桌面演练。

本包的结论是“可以交给独立审计”，不是“可以接入真实资金”。

## 7. 完整性

`audit-package/MANIFEST.sha256` 固定了合约、测试、部署/Keeper 代码及本索引引用的关键文档与证据。重新生成：

```sh
python3 script/build_audit_package_manifest.py
```

生成后必须执行 `git diff --check`，并由审计方在独立环境重算哈希。manifest 不包含 `.env`、`.keeper/`、私钥、钱包文件、构建缓存或用户自有的 `docs/diagrams/`。
