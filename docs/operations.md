# 应用管理与恢复

## 发布与验收

普通推送和拉取请求只运行 [Check menu](../.github/workflows/check.yml)。在 GitHub Actions 选择「部署菜单 → Run workflow → main」才会[发布](../.github/workflows/deploy.yml)。两条流程都执行 `npm run check`。

首次使用部署按钮前，需要自行准备服务器和 GitHub 的 `production` 环境。

- 服务端按 [README](../README.md#正式运行) 配置 HTTPS、独立运行账号和单个 worker。把 `MENU_DATA` 留在版本目录之外。更新时保留 `menu.db`、`operations.db` 和本地 `pictures/`。前者存订单和饭局，管理库另存密码设置、上线状态、备份计划和索引。
- 设置环境变量 `MENU_SSH_HOST`（主机名）、`MENU_SSH_HOST_KEY`（经独立核验的主机公钥，包含算法名，不含主机名）和环境密钥 `MENU_SSH_KEY`（专用部署私钥）。限制环境只允许 main 分支使用。
- 工作流通过 SSH 向 `menudeploy` 发送 `deploy <提交 SHA>`。服务端需自行配置受限命令，校验提交属于目标仓库和允许发布的分支，拉取并构建该版本，切换版本后重启并检查服务。工作流本身不会安装服务、创建账号或配置证书。

### 压缩与缓存

先看首页的网页源代码，再选对应的检查方式。

| 首页标记 | 首屏数据从哪里来 | 正常表现 |
|---|---|---|
| `id="menu-data"` | 同源部署的 HTML | 首屏不再请求一次菜单接口 |
| `name="menu-api"` | [独立静态部署](#可选的独立静态首页与公开菜单)的 `/menu.json` | 首页只下载一次公开菜单。邀请页和厨房页都不预加载它 |

以下规则适用于同源部署和回退后的原站。

- 在 HTTPS 反向代理上开启 Gzip，覆盖 JS、CSS 和 `/api/menu` 的 JSON，按 `Accept-Encoding` 区分响应。不要缓存接口或 HTML，避免复用旧菜单、邀请信息或登录状态。
- 服务为 Vite 输出的带内容指纹的 JS、CSS 和图标设置一年浏览器缓存。入口 HTML 每次重新获取，新版本会引用新文件名。保留 `src/favicon.ico`，它也用于固定地址 `/favicon.ico`，缓存一天。
- 在浏览器网络面板检查首页 HTML 和脚本的压缩。访客页面从 HTML 中的 `#menu-data` 读取首屏数据，无需等脚本再请求一次 `/api/menu`。数据缺失、解析失败或邀请不匹配时自动请求该接口。切换菜单和定时刷新仍查实时数据。页面通过 `If-None-Match` 携带当前版本。菜单或本桌信息未变时，接口返回 304 和空正文。内容变化时返回 200 和新数据。版本只在当前页面内存中保留。
- 首页只用公开菜品，查询串不指定饭局。只有 `/i/{invite}` 会带该桌的实时信息。邀请页、`/admin` 和接口必须保持 `no-store`。排障不要复制邀请地址或带数据的完整 HTML。

### 核对点单

用隔离的演示数据验证下单。正式站可先只读检查首页、既有邀请和厨房登录，避免产生测试饭局或发送邮件。

| 场景 | 预期结果 |
|---|---|
| 首页 `/` 提交 | `POST /api/orders` 同时创建饭局、订单和通知记录。菜品校验失败时整笔回滚。桌名用北京时间，初始用餐时间为空、人数为 0，页面显示待定 |
| 经 `/i/<token>` 加入 | `POST /api/orders/{token}` 只向对应饭局追加点单。邀请无效返回 404，已截止后新点单返回 409 |
| 提交时断网 | 保留原购物袋重试。相同 `proof` 返回原订单，首页开桌全局去重，邀请点单按饭局去重。已受理的点单即使饭局刚截止也能重试 |
| 大厨确认时有新点单 | 带过期 `revision` 的确认请求返回 409（旧版无协同的桌仍兼容 `latest_order`），刷新核对后再确认。生成采购清单后饭局截止，原始点单保留 |

协同饭局使用 `POST /api/tables` 开桌，`POST /api/tables/{token}/join` 恢复或创建本机身份，`POST /api/tables/{token}/selection` 替换本人的选择。编辑凭据只放在请求正文。个人版本防止多标签覆盖，重复请求使用相同 mutation。旧浏览器的单次提交仍可用。厨房只在首次点好时排入邮件通知，之后的变化以厨房界面为准。

邀请页和厨房查看当前桌时使用 `GET /api/tables/{token}/events`。单 worker 运行，反向代理要允许该路径的长连接、关闭响应缓冲、保留跨域凭据和 no-store 配置，读取超时要大于 15 秒心跳。SSE 仅发送全桌统计及最新公开动态，不含单人下单称呼、口味、留言或编辑凭据。断开后客户端自动重连，推送不可用时每 3 秒拉取一次同路径去掉 /events 的摘要。部署后在测试饭局检查两台设备的角标实时变化，核实浏览器没有持续降级轮询。

排查同名饭局时用厨房里的饭局 ID 和订单 ID 对照。不要记录完整邀请路径、查询参数、请求体或去重凭据。浏览器清空记录不会清除服务端订单。

## 图片

按 README 配置 TOS 后，通过桶策略只给匿名用户授予 `apps/menu/dishes/*` 的 `tos:GetObject`。禁止列举桶、写入或读取临时区。保留已有策略，避免打开整个桶的公共读。可参考[授权匿名用户](https://docs.volcengine.com/docs/torch-object-storage/authorizing-anonymous-users?lang=zh)。

- 访问地址默认为 `https://<桶名>.<TOS_ENDPOINT>/apps/menu/dishes/<文件名>.webp`。也可设置 `TOS_PUBLIC_BASE_URL=https://images.example.com`，域名需映射到桶根目录。仅使用没有路径的 HTTPS 来源。
- 图片名与对象不变即可一直使用，已有图片不需要重新上传。删除对象、收回权限、换域名都会影响旧链接。上线前在未登录窗口确认正式图片能读、临时图片不能读。
- 上传仍用 5 分钟签名，先写入私有的 `apps/menu/incoming/`，后端确认后复制到正式区。未配置 TOS 时仍读本地图片，备份仅含链接时无法靠相对路径找回丢失的本地图。

## 用 systemd 加载密钥

生产环境可把两对凭据分别交给 systemd 加密保管。每份明文是一个 JSON 对象，字段为 `access_key`、`secret_key`，使用临时凭据时另加 `session_token`。只通过可信管道交给 `systemd-creds encrypt`，凭据名称与下方一致。勿将明文放入仓库、启动参数或日志。

```ini
[Service]
LoadCredentialEncrypted=menu-tos-images:/etc/credstore.encrypted/menu-tos-images
LoadCredentialEncrypted=menu-tos-backups:/etc/credstore.encrypted/menu-tos-backups
LimitCORE=0
```

桶名、地域、Endpoint 和图片域名仍使用环境变量。服务从 `CREDENTIALS_DIRECTORY` 读取对应凭据，文件存在时整组优先，不混用环境里的令牌。未提供文件时兼容原有环境变量。更换凭据后重启菜单服务，先验证图片上传、备份和下载，再停用旧密钥。主机绑定的密文不能直接搬到新机器，迁移时为新主机重新发放密钥。

## 仅本机管理

可选。给菜单进程配置 `MENU_CONTROL_SOCKET=/run/menu/control.sock`，使用单进程。启动前由服务管理器创建仅应用可写的父目录，目录权限 0750，属主为菜单服务用户，属组为专用管理组。保证套接字继承该组，权限 0660。只把可信管理服务加入此组。能连接它的进程可以重置应用密码和下载备份，禁止映射到公网。

每次连接发送一行 JSON，读取一行结果。字段 `action` 支持以下操作。

| 操作 | 其他字段 | 效果 |
|---|---|---|
| summary | 无 | 返回设置、访问统计和最近 30 条备份记录 |
| profile | name、description | 只改变管理端的名称和说明 |
| mode | mode | online 上线、maintenance 维护、offline 下线 |
| password | password | 设置 12 到 128 字符的厨房密码，清除所有厨房会话 |
| logout | 无 | 退出所有厨房设备 |
| schedule | enabled、days、images | 自动开关、间隔 1 到 365 天、是否包含原件 |
| backup | images | 立即异步备份一次，不改变自动计划 |
| download | filename | 只为备份历史中的文件生成 5 分钟下载地址 |

- 管理端设密后，新密码优先于环境变量。推荐启用管理通道时移除初始密码，避免丢失管理库时回退。管理状态存在 `MENU_DATA/operations.db`，与业务数据分开，不随发布覆盖。访问统计按北京时间计算，访客浏览器使用 30 天随机标识，库里只记摘要、日期、次数，下一次访问时清理超过 30 天的记录。只统计访客页加载，不统计后台或接口。
- `MENU_VPN_CIDR` 指定维护期间允许访问的网段，缺省禁用维护选项。应用只看可信代理传递的客户端地址。仅信任本机反向代理，代理必须覆盖客户端提供的转发头，例如 `proxy_set_header X-Forwarded-For $remote_addr`。请确保所有页面和接口由应用处理，禁用反代缓存。下线时统一返回 503，管理通道和定时备份仍可工作，已经公开的图片仍能访问。

## 自动备份

默认每 15 天备份一次，只存图片引用。需要图片原件时，在管理端对自动计划或单次备份开启 `images`。配置完成后可用管理通道的 `summary` 查看备份记录，通过 `download` 获取临时地址，在浏览器里下载 ZIP。备份文件仅存放在私有 TOS 目录。

1. 配置 `TOS_BACKUP_BUCKET`、`TOS_BACKUP_ACCESS_KEY`、`TOS_BACKUP_SECRET_KEY`。可另配 `TOS_BACKUP_SESSION_TOKEN`。备份身份只授予 `backups/menu/*` 的 `tos:GetObject`、`tos:PutObject`、`tos:AbortMultipartUpload`。图片身份仅能读写两个图片目录。两者都无需列举桶或删除对象。
2. `TOS_BACKUP_REGION`、`TOS_BACKUP_ENDPOINT` 默认取图片桶对应变量，未配置图片桶时需要单独填写。Endpoint 只写外网主机名。服务端和浏览器都应可访问。
3. 首次启用即执行，之后从上次成功的自动备份起每 15 天运行，每分钟检查一次。停机错过时重启补一次，失败后运行期间等待约一小时再试。更改间隔以最近自动成功为基准。手动备份使用本次勾选值。备份默认保留。临时图过期规则仅适用于 `apps/menu/incoming/`。
4. 备份在内存里生成并通过 HTTPS 直接上传，使用 TOS 管理的 AES256 存储加密。服务器仅记录计划和文件元数据。下载后是普通 ZIP，含有效邀请凭据和私人订单，请妥善保管。持有临时链接的人在过期前均可下载。记录来自本地索引，外部删除对象后可能有失效记录。索引丢失请到备份桶的 `backups/menu/` 找回文件。

### 图片和备份共用一个桶

将 `TOS_BACKUP_BUCKET` 显式设为与 `TOS_BUCKET` 相同的桶名，使用两个不同的 IAM 子用户和密钥。保留旧文件对外开放的路径，禁止全桶公开读。上线前从默认域名和自定义域名分别测试正式图片、临时图片和备份。匿名读取应依次返回 200、403、403。

共用桶时，每次备份先在新文件名下写入空对象，再通过 TOS 原始地址匿名读取。只有收到 403 和 `AccessDenied` 后才会写入真实数据。检查或备份失败时可能留下 0 字节占位文件，恢复时跳过。检查无法保护已存档的文件，后续修改策略或接入 CDN 时仍须确认备份目录不对外开放。

## 恢复演练

在空目录解压可信的备份。先用新库演练，避免覆盖线上数据库。

```sh
sqlite3 restored.db < menu.sql
sqlite3 restored.db 'PRAGMA integrity_check; SELECT count(*) FROM orders;'
```

确认结果为 ok，检查菜品、食材、饭局、订单、采购、文案和待发邮件。停服后再切换数据目录，将验证后的库放到 `MENU_DATA/menu.db`。先不配置邮件，避免重发。配回存储、域名和管理员凭据后，确认能打开原邀请链接。

- `menu.sql` 保留业务表、邀请链接及订单去重凭据，不含登录会话。另附 `menu.json` 方便查阅。`operations.db`、服务密钥、访问统计不随业务包恢复。
- `manifest.json` 保存图片名、链接和远程对象位置。默认沿用原桶，勾选包含原件时可从 `pictures/` 按原名恢复本地文件或重新上传到正式前缀，先核对 SHA-256。原件读取失败时整次备份失败。
- 厨房的手动导出用于另存业务资料，会重置邀请和去重凭据，不能代替上述恢复包。

## 部署方式

### 仅加速原站的静态资源

默认仍使用本机的 `dist/`。生产发布可额外执行 `vite build --base https://static.xiong35.cn/apps/menu/ --outDir dist-cdn`。只发布 `dist-cdn/assets/` 下带哈希的 JS、CSS 和图标，保留旧版本至少 30 天。不要上传 HTML、接口、数据库、原图或备份。先验证 CDN 的文件内容、类型和跨域响应头，再在该版本目录建立 `.cdn-ready`。同时存在机器开关 `/etc/menu/cdn.enabled` 时，首页和邀请页才使用 CDN 入口。移走机器开关后，原站页面改用本地资源。这个开关不影响由 CDN 直接提供的独立首页，也不会切换 DNS。在仅加速资源的模式下，厨房、演示环境和 API 仍使用原站。

首道菜同时是首个分类的招牌菜时，CDN 页面会预加载这道菜的 480 像素图片。更换图片域名或 CDN 路径时，同步核对 `server/guest_payload.py` 和 `src/Photo.tsx`。首图以外的菜单照片在接近视口时加载，精选和列表共用同一张精选图。普通列表图和推荐图分别读取 `images/240/` 和 `images/480/` 下同名 WebP。独立任务根据公开菜单补图，图片未就绪时浏览器改读原图。详情和导出仍用原图。新增图片应使用新文件名，以免旧缓存影响展示。

### 可选的独立静态首页与公开菜单

默认部署仍由 FastAPI 提供网页、首屏数据和同域 `/api/`。下面的拆分方式只用于已经配置独立 API 的站点。构建、上传并验证 `dist-cdn/assets/` 后，发布器从当前版本的 `dist-cdn/index.html` 生成两份空页面，均在 head 内加上 `<meta name="menu-api" content="https://api.xiong35.cn/menu/">`。换域名时同步修改 `src/endpoints.ts`、发布器和代理配置。域名固定在代码中，不能让地址参数决定登录凭据发往哪里。

| 路径 | 内容和更新方式 |
| --- | --- |
| `/` | 静态首页，在 head 中加 `<link rel="preload" href="/menu.json" as="fetch" crossorigin="anonymous">`。脚本和数据并行加载，不在网页里嵌入菜品。 |
| `/menu.json` | 只取本机无参数 `GET /api/menu`。校验无饭局、订单、备注和下架菜，增加以秒为单位的 `validUntil`。维护或下线时替换为 `{"available":false}`。 |
| `/admin`、`/i/…` | 只返回无预加载的静态页面，私有内容全部由 API 校验后提供。禁止把带邀请的响应或管理数据作为快照。 |
| 独立 API | 将 `https://api.xiong35.cn/menu/` 映射至原站 `/api/`。仅允许菜单站点跨域携带凭据，保留 Origin 和 X-Menu 校验。管理端首次切换需重新登录。 |

在菜单服务中设置 `MENU_PUBLIC_SNAPSHOT=1`。发布器监听 `MENU_DATA/snapshot.request`，启动、内容变更、手动同步、站点状态变化时重新发布。每分钟检查失败或漏掉的更新，最长五分钟重写一次数据，十分钟后旧数据失效。发布与数据库写入异步，写入后验证 TOS 正文。首页和 JSON 在 CDN 缓存 15 秒，浏览器不持久缓存。更新失败、过期或下载超时，客户端改查实时 API，提交订单始终由服务器重新校验。页面打开时单独上报一次访问。

**排查菜单没更新**

1. 先查不带邀请参数的实时接口。若这里也是旧菜品，先检查保存结果和当前服务版本。
2. 实时接口已更新时，比较 `/menu.json` 与接口内容，忽略快照独有的 `validUntil`。通过管理通道的 `summary` 查看 `snapshot`，必要时用 `sync` 重传。上传完成后，节点仍可能在 15 秒内返回旧版。
3. 文件已更新但页面仍旧时，刷新一次。前台页面每 30 秒检查一次，后台标签页会跳过检查。快照加载超过 3.5 秒、已过期或格式不符时，浏览器会改查实时接口。

维护或下线后，静态页面仍可能返回 200。请以实时接口的访问限制和快照的暂停标记为准。回滚时先验证原站能独立提供页面，再把入口域名切回原站，保留 API 和旧版资源供已打开页面使用。
