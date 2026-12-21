# 代码冻结记录 — 2026-12-01

## 冻结结论

本仓库自本记录对应的本地 Git 标签起进入审计冻结：不再增加生产功能，不再改变
已冻结 ABI、代理存储布局或经济参数。后续生产源码修改只能用于外部审计发现、明确的
目标兼容性错误或发布阻断缺陷，并且必须使用独立提交重新执行全部门禁。

本次冻结不表示代码可以接入真实资金。它表示当前版本已经形成可回退、可复现、可交给
独立审计方的候选基线。

## 版本身份

- 冻结标签：`twofactor-audit-candidate-2026-12-01`
- 冻结前审计与证据提交：`6f2ba0118794ab0457a4f436fdd50e4c0e6ab9e4`
- 最新生产 Solidity 修改：`1957d2b9eb90ec576e27929698c212d347598139`
- 分支：`codex/target-admin-abi-closure`
- 冻结前完整仓库 tree：`10c7239f4f457d03336dfb368b154e702e67afa9`
- `src/` tree：`6ea6f349e5fbfd294d6bb0828001fc634f52a98b`
- `frontend/` tree：`ce6b0597530d2116a3994454886bb9776cbe1d62`
- `keeper/` tree：`5f378c386ddd2d9c4e7188cc7132fadfe86062a7`
- `script/` tree：`df686bb6f07eb2a579ea56e468ef0bfe658a47a3`

冻结元数据提交只增加本报告和机器清单，不改变 `src/`、`frontend/`、`keeper/` 或
`script/`。标签指向冻结元数据提交；以上 tree ID 是审计方判断可执行代码是否漂移的
权威值。

## 依赖和工具链

| 项目 | 冻结版本 |
|---|---|
| Solidity | `0.8.24`，optimizer + `via_ir` |
| Forge | `1.6.0-v1.7.0`，commit `f83bad912a9dba7bf0371def1e70bb1896048356` |
| Node.js | `v24.14.0` |
| npm | `11.9.0` |
| Python | `3.9.6` |
| forge-std | `77041d2ce690e692d6e03cc812b57d1ddaa4d505` (`v1.9.7`) |
| OpenZeppelin Contracts | `c64a1edb67b6e3f4a15cca8909c9482ad33a02b0` |
| OpenZeppelin Upgradeable | `e725abddf1e01cf05ace496e950fc8e243cc7cab` (`v5.4.0`) |

关键文件 SHA-256 记录在 `evidence/code-freeze-20261201.json`。

## 本轮重新执行的冻结门禁

以下检查在冻结前使用当前追踪代码重新执行并通过：

- `forge build --offline --skip test --sizes`；
- `script/check_runtime_sizes.py`；
- Controller、USD Vault、Underlying Vault 存储布局检查；
- Underlying Vault 完整 ABI 冻结检查；
- 19 项目标差异与 3 项 UNKNOWN 的机器账本一致性检查；
- `forge fmt --check`；
- `git diff --check`；
- 前端 `npm run rc-check`：8 个路由、16 个浏览器状态、视觉/失败/钱包/WalletConnect
  合成生命周期和全部静态检查通过；
- Keeper：43 项执行，41 项通过，2 项需要显式本地集成开关而跳过；对应完整本地集成
  已有保存证据。

关键运行时代码尺寸：

| 合约 | runtime bytes | 项目上限 | 余量 |
|---|---:|---:|---:|
| `PerpController` | 22,461 | 22,500 | 39 |
| `UsdVault` | 23,832 | 24,000 | 168 |
| `UnderlyingPerpVault` | 11,806 | 18,000 | 6,194 |

Controller 和 USD Vault 已没有继续堆入功能的安全空间。任何后续修复必须先测量并优先把
纯计算或辅助逻辑外移。

## 继承的验收证据

- 审计候选基线：483 次验收调用通过，0 失败，所有 RPC/调查门禁均有独立执行记录；
- 审计前高强度状态测试：180,224 次状态调用，0 不变量失败、0 回滚、0 discard；
- 长时间本地发布演练：98,304 次协议状态调用、30,000 个 Keeper 混沌周期、2 次全新
  24 组件部署；
- 最新 USD Vault `upkeep()` 修复：目标探针 7/7、本地 USD Vault 87/87、PairRouter/Genesis
  27/27、Inventory 3/3、全协议不变量 5/5，并完成健康 Keeper/Anvil 复演。

本轮没有把历史验收数字重新描述为新执行。详细边界见：

- `evidence/AUDIT_CANDIDATE_ACCEPTANCE_20261129.md`；
- `evidence/PRE_AUDIT_SECURITY_CLOSURE_20261201.md`；
- `evidence/LONG_DURATION_RELEASE_SOAK.md`；
- `evidence/USD_VAULT_UPKEEP_MIN_SIZE_CLOSURE_ZH.md`。

## 明确保留的发布阻断项

冻结不关闭以下事项：

1. 独立专业智能合约审计及修复复审；
2. 项目负责人书面确认 18 项生产安全加固差异；
3. 继续明确披露 3 项目标公开证据 UNKNOWN；
4. 真实 WalletConnect、移动钱包和硬件钱包 20 项人工验收；
5. 生产 Safe、Timelock、Signer、RPC、Keeper、告警渠道和事故演练；
6. 单币退出高费、tranche 外部流动性和 DEX/Oracle 故障下退出可用性的产品决策；
7. 限额 canary 部署和明确的紧急停止方案。

## 工作区完整性

冻结前追踪文件无未提交修改。用户自有的未跟踪目录 `docs/diagrams/` 未被读取为冻结输入、
未被修改、未被暂存，也不属于冻结标签。

