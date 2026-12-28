# dsh-dingtalk-monitor

DeepSeek Harness（DSH）插件：在会话输入框下方显示钉钉监听状态，并提供一个总开关。

插件通过本机已登录的钉钉 Workspace CLI（`dws`）监听当前账号收到的**单聊消息**和**群聊 @我**，把收到的事件追加写入本地 NDJSON 文件。状态条让你随时看到两路监听是否正常，并可在不退出 DSH 的情况下停止或恢复监听。

![icon](icon.svg)

## 功能

- 状态条显示「单聊」和「群聊 @我」两路监听的状态：监听中 / 连接中 / 重连中 / 异常 / 已关闭。
- 右侧开关同时控制两路监听；开关状态保存在本机，重启 DSH 后自动恢复。
- 打开时由 Host 侧启动两个 `dws event +listen-im` 进程：
  - `--kind all-direct`：收到的单聊消息
  - `--kind at-me`：群聊中 @ 我的消息
- 收到的消息事件追加写入 `incoming-all-direct.ndjson` / `incoming-at-me.ndjson`（每行一条 `dws` 原始事件 JSON）。
- 可配置忽略自己发出的消息，以及指定单聊会话（例如自动化通知账号）。
- 监听进程意外退出时自动重连；连续稳定连接后重置重连退避；插件停用或 DSH 退出时清理子进程。
- 中英文界面，跟随 DSH 界面语言。

## 环境要求

- DeepSeek Harness `^0.4.0-rc.1`（在 DSH `0.4.0-rc.1` + `desktop` profile + Windows 上开发与验证；其他版本和平台未验证）。
- 本机已安装并登录 `dws`（钉钉 Workspace CLI）。登录方式以 `dws` 自身文档为准，常用命令是 `dws auth login`。
- 当前登录的钉钉账号需要有接收「单聊消息」「群聊 @我」事件的权限。事件监听能力由 `dws event +listen-im` 提供。
- 无需 API Key；插件不保存钉钉凭据，直接使用 `dws` 当前登录态。

`dws` 可执行文件的查找顺序（先找到先用）：

1. 插件配置 `dwsPath`
2. 环境变量 `DINGTALK_DWS_EXE`
3. `PATH` 中的 `dws.exe` / `dws`
4. DSH 缓存的 `dws`：`<DSH_HOME>/cache/dingtalk/desktop/dws-*/dws.exe`（兼容 `~/.dsh/cache/...`）
5. `~/.local/bin/dws(.exe)`

都找不到时，状态条会显示异常并记录 `dws executable not found`。

## 安装

在已安装 `dsh` CLI 的终端里执行：

```powershell
dsh plugin --profile desktop add github:yanchhe/dsh-dingtalk-monitor
```

`desktop` 是 DeepSeek Harness 桌面端使用的 profile；Web 版可把 `--profile desktop` 换成 `--profile web`（该 profile 未验证）。也可以直接给 HTTPS 仓库地址：

```powershell
dsh plugin --profile desktop add https://github.com/yanchhe/dsh-dingtalk-monitor
```

安装完成后重启 DeepSeek Harness，打开任意会话，输入框下方会出现「钉钉监听」。

> 本机如果配置过 `url.git@github.com:.insteadof=https://github.com/` 之类的 Git URL 改写，安装前需要先临时覆盖 Git 配置，否则会走不可用的 SSH。

## 使用

1. 打开任意会话，输入框下方会显示「钉钉监听」状态条。
2. **首次安装后开关默认是关闭的**；点右侧开关打开，两路监听会使用当前 `dws` 登录态启动。
3. 状态含义：`监听中`（已就绪）、`连接中`、`重连中`、`异常`、`已关闭`。
4. 再次点击开关可停止两路监听；关闭后重启 DSH 仍保持关闭。开关状态保存在数据目录的 `monitor-state.json`。
5. 打开期间收到的消息事件会写入数据目录；不会自动回复，也不会把消息发送到别处。

## 配置（可选）

在 profile 的 `cordis.patch.yml` 中给 `dingtalk-monitor` 行添加 `config`：

```yaml
- id: dingtalk-monitor
  name: dsh-dingtalk-monitor
  config:
    dataDir: D:\dingtalk-data
    dwsPath: C:\Tools\dws\dws.exe
    selfOpenDingTalkId: <你自己的 openDingTalkId>
    ignoredConversationIds:
      - <要忽略的单聊 conversation_id>
```

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `dataDir` | string | `$DSH_HOME/dingtalk-monitor`（通常是 `~/.dsh/dingtalk-monitor`） | 存放消息文件、`monitor-state.json` 和 `monitor.log` 的目录，建议填绝对路径 |
| `dwsPath` | string | 空（自动查找） | `dws` 可执行文件路径 |
| `selfOpenDingTalkId` | string | 空（不过滤） | 你自己的 openDingTalkId；设置后忽略该 ID 发出的消息，避免记录自己发出的消息 |
| `ignoredConversationIds` | string[] | `[]` | 要忽略的单聊 conversation_id 列表（只作用于单聊） |

兼容的旧环境变量（`config` 未设置时生效）：`DINGTALK_MONITOR_DATA_DIR` 对应 `dataDir`，`DINGTALK_DWS_EXE` 对应 `dwsPath`。

修改配置后保存；DSH 通常会自动重载该插件，若未生效可重启 DSH。

## 数据文件与隐私

数据目录（默认 `~/.dsh/dingtalk-monitor`）下会生成：

```text
<dataDir>/
├─ incoming-all-direct.ndjson   单聊消息事件（原始 JSON，含消息正文）
├─ incoming-at-me.ndjson        群聊 @我 消息事件（原始 JSON，含消息正文）
├─ monitor-state.json           开关状态 {"enabled": true|false}
└─ monitor.log                  启动 / 连接 / 退出日志，以及发件人、会话 ID、message_id 等元数据
```

- **消息正文会以明文写入本机 NDJSON 文件**。请按你的隐私要求保护这个目录、定期清理，不要把数据目录提交到 Git。
- `monitor.log` 用于排查连接问题，不写消息正文，但会包含发件人、会话 ID、`message_id` 等元数据。
- 关闭开关只会停止监听并清理监听进程，**不会删除**已经写入的消息文件或日志；需要时请手动删除数据目录下的文件。
- 只有在开关打开时才会监听当前登录账号的单聊消息与群聊 @ 消息；关闭后不再产生新数据。
- 插件不会把消息上传到第三方服务；消息由本机 `dws` 从其登录的钉钉账号获取并写到本地文件。
- 状态与开关通过同源本地 HTTP 路由提供（`GET /api/dingtalk-monitor/status`、`POST /api/dingtalk-monitor/toggle`），并校验 Host / Origin，仅允许本机页面访问。
- 不要把多个 DSH 实例/多个 profile 的同一插件指向同一个 `dataDir`，否则状态文件和日志会互相干扰；每个实例建议使用不同的 `dataDir`。

## 限制

- 仅监听「单聊」与「群聊中 @ 我」两类事件；不监听全部群消息，不做自动回复、附件下载或消息内容解析。
- 依赖外部 `dws` CLI 及其事件监听能力；`dws` 未安装、未登录或没有对应权限时监听会失败并自动重试。
- 当前只在 Windows + DSH `0.4.0-rc.1` 上验证，其他平台/版本未测试。
- `monitor.log` 和 NDJSON 不会自动轮转，长时间运行需要自行清理。

## 开发

纯 JavaScript ESM；`client.js` 直接注册 DSH Client 模块，不需要构建，也没有第三方 npm 依赖。`index.js` 在 `apply(ctx, config)` 中直接读取 `cordis.patch.yml` 里该行的 `config`。

```powershell
# 语法检查
node --check index.js
node --check client.js
```

目录结构：

```text
dsh-dingtalk-monitor/
├─ index.js            Host 侧：监听进程管理、状态/开关接口、消息落盘
├─ client.js           Client 侧：输入框下方的状态条与开关
├─ cordis.patch.yml    bundle patch：插入 dingtalk-monitor 行
├─ locale/             中英文插件元信息
├─ icon.svg            插件图标
├─ package.json
└─ README.md
```

## English

A DeepSeek Harness plugin that shows the status of DingTalk direct-message and group `@me` listeners below the message composer, with one switch to start or stop both listeners. It requires the DingTalk Workspace CLI (`dws`) to be installed and logged in on the same machine. Incoming message bodies are appended to local NDJSON files under the plugin data directory (default `~/.dsh/dingtalk-monitor`); the plugin does not auto-reply or upload messages. A fresh install starts with both listeners off.

```powershell
dsh plugin --profile desktop add github:yanchhe/dsh-dingtalk-monitor
```

See the Chinese sections above for configuration (`dataDir`, `dwsPath`, `selfOpenDingTalkId`, `ignoredConversationIds`), data files, and limitations.

## License

[MIT](LICENSE)
