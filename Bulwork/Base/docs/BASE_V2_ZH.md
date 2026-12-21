# Base 自动分配与后台做市验收

2026 年 12 月 17 日。独立副本基于 houzhiwen123/twofactor-cleanroom 的 b4167e555ef7d43a6905ca6b16323a05c9ba9bb1 和上一版 Base 检查副本。主仓、远端和线上部署均未改动。本文更新 BASE_REVIEW_ZH.md 中关于自动分配和做市的结论。

**建议继续在隔离环境验收，暂缓接入真实资金。** 本次验证了 17 个自动分配样本和本地做市买入流程。外部做市商的订单调度、真实流动性、反向库存和极端行情仍需单独验证。

## 客户会看到什么变化

- 自动存入按同一区块两边的储备、现金、闲置 BTC、目标比例和兑换报价计算。去掉旧版 72% 至 78% 的建议区间。用户仍可手填增强端预算。
- 同样存 0.001 cbBTC，区块 71474555 的订单只买增强端。区块 71487719 的订单最初全给稳健端，用退款补买增强端后需要再算一次费用。两笔都已按各自区块核对。页面区分初始预算与预计份额价值占比。
- 只有刻意不买的一边允许最低份额为零。双边订单缺一边、报价无效、实际低于最低到账或订单过期时，会拒绝执行。最后一次模拟使用完整待签订单。必须配套使用本版受保护的 PairRouter 和前端。
- 创世阶段若有一侧尚未产生风险敞口，采用配置目标比例分配。退款阈值及修正次数根据样本确定，最多修正两轮。这些规则需要更多市场状态检验。

## 做市资金如何结算

Base 专用资金库先预付 USDC，授权库存合约通过固定兑换适配器买入 cbBTC，再交回资金库并铸造稳健份额，多余 USDC 原路退还。原资金库保留原有付款顺序。做市程序核对链、授权、区块哈希、交易上限、五分钟有效期、订单序号和实际成交回执。成交不完整时合约回滚。发送结果不明确时进程停止，重启前需核对未决交易。运行额度按本次进程累计预付额扣减，重启会重新设置。

| 核验对象 | 预付 USDC | 实付 USDC | 退回 USDC | 买入 cbBTC |
| --- | ---: | ---: | ---: | ---: |
| 本地 Base 模拟成交 | 825.637306 | 825.636960 | 0.000346 | 0.01030793 |
| 公开回执一 | 372.166252 | 368.848863 | 3.317389 | 0.00819271 |
| 公开回执二 | 738.912637 | 733.111754 | 5.800883 | 0.01625616 |

退款不计为费用。两份历史回执均按事件顺序和金额核对，未在公链提交订单。两份历史样本的稳健端铸造费均为零，不能据此推断其他订单费率。本地用固定兑换适配器代替外部做市结算。新增自动工作进程只覆盖 USDC 买入 cbBTC 并补充稳健端的方向，反向库存仍走原有本地路径。公共链只允许预览，自有合约的工作进程不适用对手的合约地址。没有安装常驻任务。

## 复核结果

| 范围 | 结果 | 证据位置 |
| --- | --- | --- |
| 合约全仓 | 65 份测试文件、69 个测试套件，514 项通过，0 失败，0 跳过。内存限制下分 31 组原生执行，第 05 组首次编译中断后单独重跑通过 | checks/solidity-summary.json 和 checks/suite |
| 差分抽样 | 8 项计算各 256 组，共 2048 组无差异，计入合约测试 | checks/tally.log |
| 自动分配 | 17 个不同区块，12 笔 BTC、3 笔 USDC、2 笔混合。6 项订单参数、两边份额、4 类退款、最低份额和比例上下限逐项一致 | evidence/base-auto-orders-v2.json 和 checks/fork |
| 前端 | npm run check 通过，含 40 笔指定比例样本、5 笔成交与 1 笔 USDC 退出核对 | checks/ui.log |
| 后台 | 64 项通过，含新鲜部署、浏览器联测和本地做市保护 | checks/confirmed.log |
| Base 本地 | 一笔做市成交，复扫后无新订单。三个测试钱包均已退出。做市与钱包流程用快照隔离 | checks/three-wallet.log |
| 通用本地流程 | 24 组件，前端 34 笔，后台 4 笔，公共链交易 0 笔。与 Base 专项分开统计 | checks/completed/full-system-acceptance.json |
| 兼容性 | 90 个公开函数签名，两个资金库 24 个存储字段一致。BaseUsdVault 23952 字节，距项目 24000 字节限制仅余 48 字节 | checks/public-abi.log、layout.json、sizes2.log |

自动样本源自 https://api.2factor.finance/2factor/base/keepers/plan/deposit 和同区块的 Base 公开读取。每轮都在历史分叉上用临时测试余额调用原始预览入口。前端测试以相同历史输入重新计算订单，通过对应模拟结果检查最终交易。展示估值、可选手续费查询和未见过的跨价格区间兑换没有包含在这 17 笔的相等结论中。旧工具 script/check_base_auto_quote.py 只用于回看上版估计。

## 如何使用交付包

project 目录含本次完整副本和编译所需库源码，可直接独立使用。patches 目录提供两份可选补丁。在干净的 b4167e5 上用 Base_V2_from_b4167e5.patch，在上一版 Base 检查副本上用 Base_V2_from_review.patch。两份任选其一，完整副本无需打补丁。两种应用结果均与本次项目文件逐字节核对。

从 project 目录运行以下命令。使用 Solidity 0.8.24、Foundry、Node、Python 和本地 Chromium。全量分叉和差分测试需可读历史区块的 BASE_RPC_URL。分组执行时按测试文件去重汇总。

```bash
(cd frontend && npm ci --ignore-scripts --no-fund --no-audit && npm run check)
RUN_FULL_SYSTEM_ACCEPTANCE=1 RUN_KEEPER_ANVIL_E2E=1 python3 -B -m unittest discover -s keeper_tests
DIFF_SURVEY=1 forge test --offline -vv
python3 script/check_usd_vault_storage_layout.py
python3 script/check_base_public_abi.py
bash ../verification/base-local.sh
```

最后一项使用本地 31337 链与回环端口 19783，临时启动 Anvil，退出后关闭。工作进程命令见 python3 -m keeper.base_maker --help。默认只生成交易预览。显式执行仅限本机 Anvil，且要使用本版部署清单与做市合约地址。切勿把本地模拟配置、测试账户或自动代签模式用于真实资金。
