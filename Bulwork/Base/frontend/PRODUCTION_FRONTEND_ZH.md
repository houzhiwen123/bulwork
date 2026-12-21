# 生产候选前端说明

## 定位

这是我们自己编写的 clean-room 前端。信息架构和用户操作顺序参考 2Factor 已公开页面，
但不复制对方源码、bundle、Logo、字体或图片，也不连接对方合约。所有可执行交易只读取
我们自己的部署清单。

证据来源：

- `fixtures/target-public-route-observations.json`：公开路由、文字和断开钱包状态；
- `fixtures/local-browser-layout.json`：我们自己的报价与响应式页面；
- `fixtures/local-failure-state-matrix.json`：RPC、清单、余额、回滚和暂停状态；
- `fixtures/local-production-wallet.json`：模拟钱包的授权、提交和确认全过程。
- `fixtures/target-live-visual-baseline.json`：2026-11-29 只读抓取的当前官网 8 路由、桌面/手机结构与截图哈希；
- `fixtures/visual-parity-report.json`：当前官网与本地实现的逐路由结构差分。
- `fixtures/target-chart-semantics.json`：79 条公开 rebalance 记录的图表字段和收益口径推导。
- `fixtures/target-natural-action-flows.json`：5 条自然非零持仓的目标签名前流程。
- `fixtures/target-local-natural-action-differential.json`：上述目标流程与本地执行计划的逐项差分。

## 1:1 的准确边界

本轮“1:1”指当前公开、未连接钱包页面的可观察信息架构、主要控件顺序、桌面/手机
响应式结构和外壳尺寸对齐。16 个路由/视口已经自动核验：侧栏、顶部栏、路由、关键
标签和横向溢出均通过。Markets、Junior/Senior、Portfolio、Dashboard 和 Keepers 三页
都保存了目标/本地成对截图。

以下内容不会伪称已经 1:1：

1. 我们使用自己的 Factor 品牌、图标和 clean-room 图表，不复制 2Factor Logo、图片或前端 bundle；
2. 图表序列和数值来自本地合约/固定 clean-room fixture，不冒充目标生产数据；
3. 已闭环 5 条自然持仓的签名前操作，其中 4 条本地匹配；签名、广播和完成态继续标记 `UNKNOWN`；
4. 本地所有交易只指向我们自己的部署清单，不连接目标合约。

## 连接态与公开数据的新证据

2026-11-29 的新探针已经确认目标的公开 AppKit 钱包选择器，并用一个没有私钥的只读
合成 EIP-1193 provider 观察了连接后的零仓位 Portfolio。provider 只返回 `eth_accounts`
与 `eth_chainId` 等读取结果，所有签名和发送交易方法都会拒绝。

目标连接后的 Portfolio 会显示总 USD 价值、总 BTC claim、JR/SR 的 Balance / BTC Claim /
USD Value，以及 Fixed-term Tranches 表。本地页面已经采用相同结构，但所有数值只来自
本地 clean-room Controller、Perp 储备和本地 Oracle，不读取目标用户数据。

目标公开页面还确认使用 Bonds、Perp、Controller、reserve tranches、transactions 和
rebalance-events 等公开数据接口。当前快照的 Senior 7 天年化收益已用公开数据精确重建：
SR 美元指数为 `perpSrPrice × underlyingPrice`，再按首末点真实时间间隔用 365.25 天复利年化，
得到 `9.619699...%`，页面显示 `9.62%`。当前 `9.00% APY` 只能由最新 Funding 候选值经整百分比
显示解释，尚无第二状态排除其他平滑/取整规则，因此仍明确标为候选。

本地新增 `/api/history`，只接受明确标记为 `LOCAL-CLEANROOM` 的本地历史文件。页面可以据此
显示本地 Junior/Senior 曲线和范围切换，但不会把目标生产历史冒充为用户自己的数据。
Junior 7 天聚合已按分段常数 VM 的七天时间加权平均闭环；范围边界使用以最新事件为锚点、
包含临界点的 JavaScript 日历减法语义。

## 两种运行模式

| 模式 | 默认 | 能力 |
|---|---:|---|
| `preview` | 是 | 本地状态读取、报价、calldata、revert selector、minOut 边界；不访问钱包 |
| `enabled` | 否 | 注入式 EIP-1193 钱包、Base 网络校验、授权、最终模拟、gas 估算、提交、canonical receipt 确认和刷新恢复 |

交易模式必须由服务器显式设置 `FRONTEND_TRANSACTION_MODE=enabled`。页面不会读取私钥、
助记词或服务器 signer。每个授权和主交易都由用户在钱包内确认。

## 用户调用矩阵

| 页面选择 | Mint | Redeem | 链上保护 |
|---|---|---|---|
| Direct | cbBTC → Controller `flashMint2` | Perp → Controller `flashRedeem2` | 合约 `minOut` |
| Vault | cbBTC + Perp → Vault `deposit` | Notes → Vault `redeem` | ABI 无 `minOut`；发送前强制模拟并明确告警 |
| Router | cbBTC → SingleAsset Router | Notes → SingleAsset Router → Controller | 合约 `minOut` + `maxIters` |

USDC 做市金库新版提款使用 `previewRedeemInKind` 报价，并在 `redeemInKind` 中分别校验 USDC、SR、cbBTC 的最低到账量。用户按份额直接领取三种储备，无需 DEX 成交。旧金库只支持两种资产时仍显示两项，并沿用原有提款接口。

交易步骤统一为：

```text
报价 → 用户复核 → allowance 检查 → 必要时精确授权
     → 主交易 eth_call → gas 估算 → 钱包确认 → canonical receipt + 确认深度 → 刷新余额
```

浏览器只把交易 hash 视为 `SUBMITTED`，不会直接显示成功。交易 journal 按 chainId 和账户
隔离，并记录 nonce、目标、calldata selector/长度和 receipt 区块；页面刷新后继续检查
`PENDING / CONFIRMED / REVERTED / REPLACED / REORGED / RPC_UNAVAILABLE`。只有首次进入
`CONFIRMED` 才刷新 Portfolio。该机制属于本地生产安全设计，目标 2Factor 的签名后状态仍为
`UNKNOWN`。

## 已实现页面

- Markets、Junior、Senior、Portfolio、Dashboard；
- Keepers 的 Get Started、Manage Vaults、Activity 公开结构，以及本地 Junior/USD Senior 按比例退出复核；
- Junior/Senior 的 Direct、Vault、Router 报价和执行面板；
- 连接钱包后的 cbBTC、SR、JR、Junior Notes、Senior Notes 余额；
- 暂停、RPC 故障、ABI 清单不兼容、余额不足和 revert selector 展示；
- 桌面与移动端布局。

## 安全边界

- 后端只监听 `127.0.0.1`，运行时 RPC 只允许 loopback；
- 服务端只做读取和报价，不持有 signer；
- `eth_sendTransaction`、网络切换和网络添加只存在于 `src/wallet.js`；
- 禁止 raw transaction、`personal_sign`、`eth_signTransaction` 和权限提升请求；
- 每个主交易在发送前用当前钱包地址重新 `eth_call`；
- Direct/Router 使用向下取整的用户 slippage floor；
- Vault ABI 没有 `minOut`，前端不得伪装成有链上滑点保护。

固定期限持仓清单采用本地事件驱动发现：manifest 保留第一期安全种子，后续从配置好的
BondsManager `BondCreated` 日志发现候选，再用 Manager 和两侧 Tranche 元数据重新验证。日志
不能直接注入资产地址；removed 日志忽略、重复 bond 去重、冲突 pair 拒绝。该机制属于我们
自己的 `LOCAL-CLEANROOM/BNB-DESIGN`，不宣称是目标 2Factor 的内部索引架构。

长期运行由服务端 checkpoint 负责：游标绑定 chainId、Manager、underlying、部署块和区块哈希，
正常请求只扫描新增区块。checkpoint 损坏、绑定不一致或游标区块发生重组时，缓存会被拒绝并从
部署块重建；候选在每次读取时仍需通过 Manager 与两侧 Tranche 校验。磁盘文件采用临时文件
原子替换，浏览器不能提交或修改游标。

## 验收

当前自动化覆盖：

- 8 个公开路由 × 桌面/移动端；
- 8 个当前目标路由 × 桌面/移动端的目标/本地结构差分；
- 6 个真实本地合约报价场景；
- 10 个失败状态；
- 6 类交易计划（Direct/Vault/Router × Mint/Redeem）；
- 浏览器内完整模拟钱包流程：授权、提交、确认；
- 本地历史数据的 Junior/Senior 指标、1M/ALL 范围切换及图表点数；
- 全部页面无横向溢出。

另外，5 条自然持仓签名前流程的目标/本地差分现为 **5/5 匹配**：Junior/Senior Keeper
退出、Junior/Senior Perp 赎回和固定期限 tranche 批量赎回均已覆盖。固定期限入口使用
目标已确认的 `redeemAll((bytes32,uint256,uint256)[])` / `0x43027cbf`，本地 manifest 提供
第一期种子，后续 Bond 由事件自动发现；运行时逐对验证 SR/JR tranche 后才构造交易。目标签名后的实际状态变化
仍标为 `UNKNOWN`，不把本地成功写成目标已验证。

运行：

```sh
cd frontend
npm run production-check
npm run transaction-journal-check # 需要本地 chainId 8453 Anvil
npm run visual-check
npm run check
```

## 还不能宣称“真实资金生产就绪”的部分

1. 尚未使用经外部审计并正式部署到 Base 的生产地址；
2. 当前只支持浏览器注入式钱包，尚未接 WalletConnect；
3. 缺少独立的交易仿真供应商、监控、告警和事故开关；
4. 整套协议仍需专业智能合约审计与前端供应链审计；
5. 2Factor 未公开或没有天然历史证据的连接钱包细节仍标记为 `UNKNOWN`，不会猜测。
6. 目标 2Factor 的签名后 receipt、replacement、重组提示和最终余额刷新仍缺公开证据；不得把
   本地 transaction journal 写成目标已确认行为。

因此当前准确名称是“生产候选前端”，不是“已经可以接真实资金的生产前端”。
