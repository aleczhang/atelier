# atelier

给 DeepSeek Harness 用的通用开发团队模板。装上之后，新的根会话默认打开 Team 模式，Lead 按 playbook 把工作分给五名队友。它不绑定某一个产品或仓库布局：验收命令由这次任务自己指定。

仓库主题请设为 `dsh-plugin`。

## 安装

需要已经能运行的 `dsh`，以及 `pnpm`。当前包声明支持 DSH `>=0.2.2-rc.5 <0.4.0`，包括 0.2.2-rc.5 和 0.3。DSH 0.2.2 自己要求 Node `>=24.9.0`。DSH 0.3 自己要求 Node `^24.22.3` 或 `>=26.13.1`。

在任意目录执行：

```bash
dsh plugin --profile web add github:aleczhang/atelier
```

这条命令会在第一次使用时初始化自带的 `web` profile（`@deepseek-ai/dsh-base` 再加上 `@deepseek-ai/dsh-web-app`），然后把本包加进 profile 的 bundle 列表。包是纯 JavaScript、YAML 和 Markdown，git 安装不会跑构建，也不需要 `pnpm allowBuilds`。

本地目录可以这样装：

```bash
dsh plugin --profile web add "file:/绝对路径/atelier"
```

## 装上了什么

`dsh --profile web --dump-config` 里会出现一层 `atelier`。这一层做两件事：

- 覆盖 `agent-team`：`defaultEnabled: true`，并写回基础层原来的 `maxTasks: 256`。补丁会替换整份 config，所以限额必须一起写上。它只影响还没保存过 `team/mode` 的新根会话；已经存在的会话保持原来的开关。
- 插入插件 `atelier`。它注册 7 个技能、一段稳定的系统提示，以及一个全局工具闸门。

技能通过 `ctx.skills.registerProvider` 注册，这是打包技能的正式入口（和官方的 `dsh-skill-badge` 相同）。Web profile 关掉了宿主上的 `skill-filesystem`，项目里的 `.dsh/skills` 由各个预设自己发现；宿主层注册的 provider 进入全局层，预设里的 `skill` 工具能读到。不要把这些技能抄进目标仓库。

| 技能 | 谁用 |
| --- | --- |
| `atelier-lead` | 根会话 |
| `atelier-flow` | Lead，playbook 和闸门命令 |
| `atelier-architect` | architect |
| `atelier-implementer` | implementer |
| `atelier-verifier` | verifier |
| `atelier-adversary` | adversary |
| `atelier-shipper` | shipper |

目标项目里的状态写在该项目的 `.dsh/atelier/`（`run.json`、`chore.json`、`plan.md`、`decisions.tsv`、`drafts/`）。这是当前工作区的运行记录，不是插件源码的一部分。`run.json` 是唯一的 feature、bug 或 refactor。`chore.json` 单独记下杂务，不占用那一次开发 init。

## 六个角色

常驻六人。最少先启动三人：Lead、Implementer、Verifier。Lead 就是根会话，名字 `lead` 被保留，不要再创建一个叫 lead 的子代理。其余五人由 Lead 用 `subagent` 拉起，名字用 `architect`、`implementer`、`verifier`、`adversary`、`shipper`。

1. **Lead**：拆任务、拉起队友、看任务板、守闸门、汇总。初始化、装依赖、准备环境也由 Lead 自己做。不做大段 diff。
2. **Architect**：改动前定类型、模块边界和状态归属。不实现。
3. **Implementer**：领取任务写代码，并留下可复现的验证入口。
4. **Verifier**：对真实产物跑检查。没有证据就不算完成。有第二个已授权模型时换一个，不要和实现者用同一个。
5. **Adversary**：尝试打坏这次改动。只有复现命令真的成功，缺陷才保留。有另一家已授权供应商时优先换一家。
6. **Shipper**：把 PR 做到可合并（CI、冲突、评审意见）。默认不合并。

临时多问一句可以用额外的 subagent，干完就停。他们不是常驻成员。默认子代理深度通常是 1，所以只有 Lead 负责拉人。

Playbook：

- `feature` 和 `refactor`：先有计划，用户批准后才能改代码。
- `bug`：不要求计划批准，但验证命令必须能说明失败。
- `chore`：初始化、安装依赖、准备部署环境。Lead 自己做，不启动 Implementer，也不需要 Verifier。不要求计划批准。状态在 `chore.json`，可以发生在开发 run 之前或之后。做完后 Lead 自己运行 `chore check`。生产部署、密钥和删除数据只准备，由用户确认并自己执行。构建或部署配置如果更接近功能开发，改走 `feature`。

`write_scopes` 按包或目录拆开。Harness 里的重叠提示只是警告。

## 共享检出

六个人用同一份工作区。Agent Teams 不提供 worktree、远程成员、合并策略或文件锁。Bash、格式化器和代码生成可以绕过写入范围。Lead 要看最终 diff。

## 闸门

硬条件在脚本里，不只写在提示词里。插件用 `ctx.tools.guard` 调用同一套判断，Web 预设里的工具调用也会走到这里。脚本路径在安装后的包里：`bin/atelier.mjs`。在会话工作区运行，不要给它设 `workdir`。

```bash
node <包路径>/bin/atelier.mjs init --playbook feature --verify "<这个仓库自己的验收命令>"
node <包路径>/bin/atelier.mjs init --playbook chore --verify "<能证明环境可用的命令>"
node <包路径>/bin/atelier.mjs chore check
node <包路径>/bin/atelier.mjs plan save --text "# 标题"
node <包路径>/bin/atelier.mjs plan approve --kage-issue <issue-id>
node <包路径>/bin/atelier.mjs evidence record --task <id> --kind verify
node <包路径>/bin/atelier.mjs status
```

- **计划**：`feature` / `refactor` 在计划批准之前，写入和会改文件的 shell 被拒绝。用户在自己的终端执行 `plan approve`。代理执行不带 `--kage-issue` 的 `plan approve` 会被拒绝。跑在 Kage 上时，Lead 把计划和当前哈希发到 issue，停下来；成员的评论里带上这个哈希并表示批准之后，Lead 执行 `plan approve --kage-issue <issue-id>`。不要用 Kage 的 `issue approve`，那是接受 issue。`author_type` 为 agent 或 system 的评论不算，旧哈希也不算。计划正文一变，旧批准就失效。`bug` 在 `init` 之后可以改代码。`chore` 不需要计划批准，但不会打开一个尚未批准的 feature 或 refactor。
- **杂务**：`chore check` 由 Lead 执行，命令要能说明依赖已装好且测试能跑，或者服务能起来。指纹过期后要重跑。它不代替开发任务的 verifier。
- **证据**：`team_task_update` 的 `complete` 必须先有该任务的成功证据。证据由脚本实际跑验收命令后写入，`true`、`echo`、`node -e` 这类命令会被拒绝。
- **过期**：证据记下当时的 `HEAD`、相对 HEAD 的 diff 和未跟踪文件。工作区变了就不能拿旧证据完成任务。`.dsh/atelier` 自己不计入指纹。
- **对抗**：`adversary record` 只有在复现命令退出码为 0 时才保留缺陷。未解决的缺陷会挡住 `complete`。`adversary recheck` 只有在同一条命令不再成功时才把它标成已解决。
- **危险命令**：`gh pr merge`、在 `main`/`master` 上 merge、把 `main`/`master` 推上去、`git push --force`（含 `--force-with-lease`）、`rm -rf`，以及 PowerShell 的 `Remove-Item -Recurse -Force`。合并仍然要用户明确授权，并且由用户自己执行。

`status` 退出码为 0 且输出 `DONE` 时，计划闸门是开的、没有未关闭的已复现缺陷、CI 证据仍然对得上当前工作区。这不代替任务板上的逐项完成。决策记在 `decisions.tsv`，用 `decision add` 追加。复现过的缺陷应落成回归测试。

Web 把宿主上的 plan mode 关掉了，计划状态在预设里，宿主插件读不到。所以批准用的是上面的脚本，而不是改 plan mode 的配置。

闸门拦的是工具参数和直接写控制目录。它不是操作系统沙箱：一个把路径写在脚本文件里面、命令行上看不到 `.dsh/atelier` 的程序，仍可能改状态。

## 检查安装

```bash
dsh --profile web --dump-config
```

输出里应能看到 `atelier` 这一层、`defaultEnabled: true`，以及 `atelier-lead` 到 `atelier-shipper` 和六个角色名。

仓库里的 `scripts/verify-install.sh` 会用一个空的 `DSH_HOME` 做同样的检查。不带参数时安装当前目录；要核对 GitHub 安装时：

```bash
bash scripts/verify-install.sh github:aleczhang/atelier
```

## 卸载

```bash
dsh plugin --profile web remove atelier
```

这会去掉依赖和 bundle 层。目标项目里的 `.dsh/atelier/` 不会被删。卸掉之后，新的根会话回到 Team 模式默认关闭；已经保存过开关的会话不变。

## 和上游机制不一致的地方

- 队友不是常驻进程。Lead 是根会话，另外五人是按名字拉起的 subagent。
- 技能不靠把文件放进目标仓库的 `.dsh/skills`。那是项目自己的技能目录；这个包用 provider 注册。
- `defaultEnabled` 不改写已有会话的团队开关。
- 不启用实验性的 worktree 包，也不假设有远程队友。
- 不承诺速度倍数。
