# 2Factor 复原项目：目标 1:1 与本地自研分类总表

> 2026-12-17 的 [Base 双库存取增补](BASE_ALIGNMENT_20261217_ZH.md) 已核对双库两个公开函数签名，并区分新版与旧版 USDC 路由。以下冻结数据保留原状。

本页的数量及 EXACT 分类对应 2026-12-01 冻结候选版。冻结后的资金隔离修复另行验收。PairRouter、两个单币金库路由和 PerpUsdSwapRouter 均限定单笔授权及资金归属。PerpUsdSwapRouter 部分成交时，未使用的输入返还给本笔调用者，和目标留在路由的行为有意不同。下文的旧统计不能作为修复版 1:1 覆盖率。手续费曲线、JR 目标敞口及 Bond 周期未在本次修复中调整。

## 1. 先说清楚“谁写的”

本仓库的 Solidity、Keeper 和前端代码均为本项目独立编写。没有任何一块应描述为“拿到 2Factor
源码后复制”。本报告中的 `1:1` 仅表示：**我们自己写的代码，在已经固定版本并覆盖的公开行为上，与
目标 2Factor 精确一致。**

因此需要同时看两个维度：

1. **代码来源**：全部为本地 clean-room 独立实现。
2. **行为证据**：分为目标已精确验证、目标部分已知、目标未知、本地安全增强和纯本地产品设计。

`1:1` 不表示源代码、编译字节码、内部架构或代理存储布局相同，也不表示所有未来状态都已经穷举。

## 2. 当前总数

本轮基线：本地提交 `e973d2330902ccd13bc632dc64277f8447018845`，目标主参考区块 Base
`54,990,962`。

| 分类 | 数量 | 含义 |
|---|---:|---|
| `EXACT_1_TO_1` | 373 | 目标公开函数已有 ABI 和运行行为证据，本地实现按覆盖向量精确一致 |
| `CONFIRMED_DIVERGENCE` | 19 | 目标行为已经查清，但生产实现故意保留更严格的安全/部署规则 |
| `UNKNOWN` | 3 | 仍缺自然历史或原始 Solidity 签名，不能猜测 |
| 目标公开函数合计 | 395 | 本轮覆盖审计的目标函数总数 |
| `LOCAL_ONLY` | 11 | 本地公开扩展，目标 ABI 中没有，不计入 395 个目标函数 |
| `UNIMPLEMENTED` | 0 | 已知目标函数中已无完全缺失的入口 |

按目标公开函数计算，当前精确行为覆盖率为 `373 / 395 = 94.4%`。这只是**公开函数行为覆盖率**，
不能直接等同于上线准备度或安全审计完成度。

按资金风险分类：

| 风险层 | 已精确验证 | 未闭环 | 覆盖率 |
|---|---:|---:|---:|
| P0：直接影响资产 | 53 | 9 项确认差异、3 项未知 | 81.5% 精确 |
| P1：权限和配置 | 97 | 10 项确认差异、0 项未知 | 90.7% 精确 |
| P2：只读接口 | 223 | 0 | 100% |

机器可读的逐函数依据是 `evidence/target-final-function-coverage.json`；本文件是它的中文解释，
不替代该 JSON。

## 3. 分类标准

| 标记 | 判断标准 | 能否称为 2Factor 1:1 |
|---|---|---|
| `目标已验证` | 固定目标版本，验证 ABI、返回值、错误 selector、状态/余额变化；资金入口还要求事件或调用顺序证据 | 可以，但只限已覆盖分支 |
| `目标部分已知` | 已有一部分历史或 synthetic-fork 证据，但仍缺自然路径、边界或完整 ABI | 不可以 |
| `本地安全增强` | 已知目标更宽松，本地生产代码故意提前拒绝危险输入 | 不可以；这是有意差异 |
| `本地产品设计` | 目标公开协议中没有，或目标的私有运维实现不可观察 | 不可以 |
| `确认差异` | 目标行为已经由固定 fork 证明，但生产实现选择不同规则 | 不可以；但不再是未知 |
| `RESEARCH_ONLY` | 为研究目标宽松行为而写的隔离实现，不进入生产路径 | 只用于说明目标，不代表生产一致 |
| `UNKNOWN` | 没有足够公开证据 | 不可以猜测 |

## 4. 链上模块逐项状态

| 模块 | 主要职责 | 精确 / 目标总数 | 当前分类 | 还差什么 |
|---|---|---:|---|---|
| PerpBalancer | Funding、rollover 和流动性计划计算 | 6 / 6 | 目标公开函数全部已验证 | 无公开函数缺口 |
| Core Router | Bond/tranche 基础路由 | 6 / 6 | 目标公开函数全部已验证 | 无公开函数缺口 |
| UniswapV3DexStrategy | 报价、最大成交、交易和部分成交退款 | 14 / 14 | 目标公开函数全部已验证 | 目标独有错误集合仍不代表源码/字节码相同 |
| Inventory | 库存、闪电贷回调和结算边界 | 19 / 19 | 目标公开函数全部已验证 | 无公开函数缺口 |
| Perp/USD Swap Router | Perp SR 与 USD 路由 | 2 / 2 | 目标公开函数全部已验证 | 无公开函数缺口 |
| USD SingleAssetRouter | USD 单币存取入口 | 2 / 2 | 目标公开函数全部已验证 | 无公开函数缺口 |
| UnderlyingOracle | cbBTC 价格读取与缓存 | 8 / 8 | 目标公开函数全部已验证 | 无公开函数缺口 |
| UnderlyingSingleAssetRouter | JR/SR 单币存取路由 | 2 / 2 | 目标公开函数全部已验证 | 无公开函数缺口 |
| UnderlyingPerpVault | cbBTC+Perp JR/SR 通用 Vault | 49 / 49 | 目标公开函数全部已验证 | 无公开函数缺口 |
| PerpController | 协议中枢：mint/redeem、Funding、rollover、upkeep、cap | 56 / 58 | 1 项确认差异 | 仅自然历史 `mint2` 仍未知；`init` 为已知部署差异 |
| USD Vault | USDC+Perp SR Vault、session、调仓和管理 | 68 / 69 | 1 项确认差异 | `updateSwapper(0, true)` 目标允许、本地拒绝 |
| BondsManager | Bond 创建、存入、提前赎回、到期结算 | 35 / 40 | 5 项确认差异 | 零地址、未注册 oracle、移除后清理规则为生产加固 |
| BondIssuer | 定时发行与到期清理 | 19 / 20 | 1 项确认差异 | setter 已精确；`init` 使用本地安全/部署默认值 |
| FeePolicy | 动态费率、Funding 金额、AUM/协议费 | 18 / 20 | 2 项确认差异 | `init` 配置与危险曲线拒绝规则为本地设计 |
| Perp JR | JR 份额及储备篮子 | 26 / 31 | 5 项确认差异 | 生产保留 manager/tranche 合法性检查 |
| Perp SR | SR 份额及储备篮子 | 24 / 28 | 4 项确认差异 | 同上 |
| Tranche | 每期 Senior/Junior ERC20 份额 | 19 / 19 | 全部目标公开函数已验证 | 名称、符号、动态 decimals 和初始化边界已补齐 |
| PairRouter | JR/SR 或 USD/Perp 成对入口 | 0 / 2 | 两个 selector 的主要运行行为已复原；deposit 已确认 3 地址 + 12 数值 + bool、双输入路径和 caller 结算，但目标 Solidity ABI 名称仍未知 | 两个原始函数签名、部分自然 upkeep 状态 |

“目标公开函数全部已验证”只表示该模块在覆盖表中的所有目标函数行均为 `EXACT_1_TO_1`；不表示
它与目标拥有相同的内部合约拆分、存储槽或字节码。

## 5. 目前只剩 3 个真正 UNKNOWN

| 模块 | 数量 | 入口 | 当前真实情况 |
|---|---:|---|---|
| Controller | 1 | `mint2(...)` | synthetic-fork 边界已测；5.33M 区块的 OpFees 交易子集中没有顶层真实向量，更广的 transfer 扫描受公开 RPC 限制，不能标成完整 1:1 |
| PairRouter | 2 | 观察到的 16-word deposit、15-word redeem selector | calldata 和大量运行行为已解码；deposit 不含 recipient，Notes/退款结算给调用者；仅原始 Solidity 函数名/签名仍未知 |

Perp SR/JR 的 9 个宽松资产入口已经移到 `CONFIRMED_DIVERGENCE`，不是 UNKNOWN：

- `RESEARCH_ONLY` 版本用于证明目标怎样运行；
- 生产 `PerpToken` 保留更严格的 canonical manager/tranche 校验；
- 因此生产代码不能声称这些入口 1:1，但也不应为了数字好看而删除安全保护。

## 6. 管理与 ABI 第一优先已经闭环

固定 fork 新增了所有权 `2/2`、setter `4/4`、initializer `6/6` 探针，并修复四个 ABI：

- BondsManager `bondsData(bytes32)`：十个展开返回字段；
- USD Vault `eqDRRange()`：两个展开的 `uint96`；
- USD Vault `underlyingUnitAmt()`、`usdUnitAmt()`：`view uint96`；
- Tranche 名称、符号、低 16 位 Bond ID 和动态 decimals；
- 36 个所有权函数；
- 11 个精确 setter/initializer 行，另有 10 个已确认生产差异。

详细证据见 `evidence/TARGET_ADMIN_ABI_CLOSURE.md`。

## 7. 明确属于我们自己设计的链上代码

| 本地模块/入口 | 用途 | 与目标关系 |
|---|---|---|
| `GenesisSeeder` | 首次注资、锁定最小份额、JR VM top-up 和防重复初始化 | `LOCAL-CLEANROOM/BNB-DESIGN`；不是目标 Genesis 复刻 |
| `ProtocolTimelock` | Safe 多签提案、至少一天延迟、无零延迟管理员后门 | `BNB-DESIGN`；目标公开行为未用于证明该治理拓扑 |
| `RolloverPlanGuard` | 在 Controller 执行 planner 输出前做资产、配对和额度防御校验 | 本地安全增强；不是目标独立模块 |
| `PerpMath` 外部拆分 | 把 Controller 纯计算搬出以控制 EIP-170 尺寸 | 架构是本地设计；内部公式可来自目标已验证行为 |
| USD Vault `initLocal` | 旧本地部署的六参数初始化 | `LOCAL_ONLY` |
| USD Vault `initExecution` | 带 DEX/Oracle/Swapper 的本地部署初始化 | `LOCAL_ONLY` |
| Perp 的 `bondsManager`、`isJunior`、`trancheTokens` getter | 本地部署和检查便利接口 | `LOCAL_ONLY` |
| Perp `handleMint2TrancheIn` | 本地 Controller/Perp 协作扩展 | `LOCAL_ONLY` |
| SR 暴露的 `bondDepositsForRollover` | 基类带出的本地公开入口，目标 SR ABI 没有 | `LOCAL_ONLY` |

以上共形成覆盖表中的 11 个 `LOCAL_ONLY` 公开函数。它们可以是好设计，但不能算作 2Factor 复原度。

## 8. 明确属于我们自己设计的链下产品

| 模块 | 已经完成什么 | 证据边界 |
|---|---|---|
| Python Keeper | 固定区块模拟、任务排序、RPC 故障切换、单飞提交、receipt 对账、部署 codehash 校验、混沌测试 | 维护函数 selector 和 permissionless 事实可来自目标；调度、重试、监控、签名适配器全部是我们的设计 |
| 前端 | 8 个研究路由、响应式布局、只读报价、失败 selector、固定公开快照 | 路由文字/公开字段可标目标观察；HTML/CSS/JS、布局实现、模拟状态和所有交互逻辑都是本地实现 |
| 本地一键部署 | 24 个组件、Anvil 生命周期、manifest 和 Keeper 联调 | 全部是 `LOCAL-CLEANROOM/BNB-DESIGN` |
| Mock、fixture、probe | 复现边界、差分和失败路径 | 测试/证据工具，不是生产协议，也不是目标模块 |

当前前端是只读研究界面，不连接钱包、不签名、不广播。因此它既不是目标 2Factor 前端的 1:1
复制，也不是可供真实用户交易的生产前端。

## 9. 一个容易误解的特殊点：USD Vault 存储

USD Vault 的公开管理行为现在已经大范围对齐目标，但早期本地版本把 `perpSr` 与 `underlying` 的应用
存储顺序冻结成了与目标相反的顺序。本轮没有破坏本地旧槽位，而是继续兼容本项目部署。

结论：

- 对本项目**全新部署**和已覆盖公开调用，可以使用当前 clean-room 实现；
- 不能把它当作目标线上 USD Vault 代理的直接升级 implementation；
- “函数行为一致”与“代理存储可直接替换”必须分开表达。

## 10. 以后什么条件下才能改成 1:1

任何 `UNKNOWN` 只有同时满足以下条件，才能改为 `EXACT_1_TO_1`：

1. 固定 chainId、区块、代理、implementation 和 codehash；
2. 固定目标 ABI 或至少固定 selector 和完整 calldata/returndata；
3. 覆盖成功、失败、权限、零值、边界和一单位取整；
4. 比较返回值、错误 selector、事件顺序、外部调用顺序、余额、供应量和存储状态；
5. 本地实现存在对应回归测试，并与目标逐单位一致；
6. 证据报告明确区分自然历史、synthetic fork 和纯本地构造。

不满足这些条件时，即使本地代码已经能运行，也只能标为“本地实现”或 `UNKNOWN`。

## 11. 下一步优先级

如果目标仍是尽量接近 2Factor，顺序应为：

1. 对剩余 3 个 UNKNOWN 继续做有上限的自然历史取证；没有公开证据就保留 UNKNOWN；
2. 不为追求百分比移除 19 个已确认的生产安全差异；
3. 完成全量回归、尺寸、存储、ABI 和部署生命周期验收；
4. 冻结审计候选版本，再推进生产前端、Signer、多签治理、监控和外部安全审计。

## 12. 权威资料顺序

发生文档冲突时按以下顺序判断：

1. `evidence/target-final-function-coverage.json`：逐函数机器可读状态；
2. `evidence/TARGET_FINAL_FUNCTION_COVERAGE.md`：当前覆盖总表；
3. 各专项 `evidence/*.md` 和固定 Foundry probe；
4. 本文件：面向项目管理的中文分类；
5. 旧 Phase/Round 报告：仅代表当时阶段，不应覆盖更新后的证据。


### 544ddfb 之后的金库结算修复

组合路由保留原有存入、赎回签名及返回顺序。安全差异是只按本次到账数量发放份额与退款，并在每一步完成后撤销剩余额度。普通连续交易均应释放重入锁。历史路由余额不计入新订单。

美元金库的 `upkeep()` 可在调仓额度为零、均衡区或铸造方向清理已持有的 cbBTC。它仍检查暂停、预言机、DEX 健康和最低成交价，不修改调仓预算。此行为是本地退出可用性修复。用户按比例领取 USDC 与 SR，DEX 未能足额清理闲置 cbBTC 时，直接赎回仍会回滚以保留其资产权益。
