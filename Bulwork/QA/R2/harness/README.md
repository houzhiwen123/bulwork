# 运行约束

run.py 已启动本轮，禁止再次初始化。run2/runner.lock 由操作系统锁定，同一时刻只允许一个采样进程。只在独立副本用 python3 -B harness/audit.py --save 查看。若确认本机、其他环境及调度均无运行者，原进程退出，且有完整最新状态，才可运行 python3 -Bu harness/resume.py。丢失检查点以后的状态无法排除成交时只用 python3 -Bu harness/readonly.py。停止时间不延长。异常不得清理 PENDING、HALT 或更改余额、时钟、序号。

checkpoint 由 python3 -B harness/backup.py /新的独立路径/BaseP0_R2_checkpoint.zip 生成，需在轮次完成后执行。备份仅含 run2、状态汇总及清单，每组保留最新完整链状态和全部逐轮记录。把代码包与检查点分别解压到新目录并各自校验 sha256sum -c SHA256SUMS.txt 后，把检查点中的 run2 放在代码包根目录。不要复制到旧目录或有进程运行的目录。只读备份不验证旧主机已停。

Anvil 1.9.0 本机可执行文件 SHA256 为 cc6b5239d4c0cacc6a5086619eee1e4a9ec6aa7a21bf1df631ebaa7816139d16。Python 3 需 requests，Node 24 用于离线 JS 复算，Forge 和 solc-0.8.24-verified 仅用于本地测试。新环境若无相同工具不要绕过检查。
