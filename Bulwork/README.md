# Bulwork · Base

2026 年 12 月 22 日的私有源码快照。以 12 月 21 日的 Base 独立测试版为基准，保留合约与应用原始文件。归档范围仅限 Base。本版本尚未通过生产验收。

| 从哪里开始 | 内容 |
| --- | --- |
| [Base](Base/) | 合约、产品前端、Keeper、配置、部署与测试代码 |
| [项目架构与验收](ARCHITECTURE_ZH.md) | 用户拿到的资产、资金路径、调仓与上线限制 |
| [验证记录](Verification/) | 这次复跑的编译、存储、前端、后台、故障和退出记录 |
| [测试工具](QA/) | 第二轮原始脚本、第三轮独立测试改动与未采用的候选实现 |
| [文件清单](FILES.tsv) | 文件路径、大小、模块和 SHA-256 |
| [完整性校验](SHA256SUMS.txt) | 从本目录执行 `sha256sum -c SHA256SUMS.txt` |

## 版本

基线包 `BaseP0_R2_20261221.zip` 的 SHA-256 为 `084ee0f7a13c156d0b07b7337c57446525dcc083ca685d6c2b079455fc680c55`。原包的 project 目录映射到 Base。1,321 个项目文件逐一与原包匹配，排除 90 份历史运行日志和 1 个原始日志压缩包。保留用于回归的证据、前端快照和第三方许可。原始命名、历史对照文档和测试标识保持原貌。

Solidity 0.8.24，Node.js 24，Python 3 和 requests。本次本地验证使用 Foundry 1.9.0，仓库的 CI 文件指定 1.10.1。Solidity 依赖已随包提供，前端安装依据 package-lock.json。原 CI 文件位于子目录，归档上传本身不会在 GitHub 根目录启用该流程。

## 本地复查

在本目录验证清单后执行以下命令。只使用本地测试链，运行前请核对依赖。普通检查无需钱包。

```sh
cd Base
forge build src local18 --no-dynamic-test-linking --sizes
python3 script/check_runtime_sizes.py
python3 script/check_controller_storage_layout.py
python3 script/check_usd_vault_storage_layout.py
python3 script/check_underlying_perp_vault_storage_layout.py
python3 script/check_underlying_perp_vault_abi.py
python3 -B -m unittest discover -s keeper_tests -v
cd frontend
npm ci
npm run check
node tests/base-auto.mjs
```

完整合约套件可使用 Base 下的 `python3 script/run_foundry_suites.py` 按文件运行。需要历史节点或单独设置的用例应另记，不能把跳过计入通过。
