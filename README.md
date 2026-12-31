# 熊猫大酒楼

给朋友和家人来家里吃饭时用的点菜网页。客人可以直接点菜开桌，也可以通过邀请链接加入同一桌，主人根据大家的偏好定份量、列采购清单。也可以用电脑维护菜谱。

<table><tr><td width="50%"><img src="docs/mobile.png" alt="手机点菜菜单"></td><td width="50%"><img src="docs/options.png" alt="选择口味和忌口"></td></tr></table>

[电脑端预览](docs/desktop.png) · MIT · React + TypeScript + FastAPI + SQLite

默认部署把菜单随网页送到浏览器。独立静态部署会并行加载首页和公开的 `menu.json`，修改菜品无需重新编译前端。饭局、下单和管理操作仍走实时接口。部署时请留意[首屏和缓存检查](docs/operations.md#压缩与缓存)。

## 先在本机体验

建议使用 Node.js 22 的最新补丁版和 Python 3.11 或 3.12。以下命令适用于 macOS 和 Linux。

```sh
npm ci
npm run build
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -U pip
python -m pip install -r requirements.txt
MENU_DEMO=1 python -m uvicorn server:app --host 127.0.0.1 --port 8787 --no-access-log
```

打开 [点菜页](http://127.0.0.1:8787/) 和 [厨房管理](http://127.0.0.1:8787/admin)。本机演示模式带[示例饭局](http://127.0.0.1:8787/i/demo)和 12 道卡通菜品，点「进入厨房」免密体验。本机演示模式不限制接口请求频率，正式模式仍启用限流。**演示模式仅用于本机，请勿通过端口转发、隧道或反向代理公开它。**

### 试一次多人点菜

1. 首页打开「我的点菜单」后点「邀请朋友一起点」，会把已选菜带入新饭局。空菜单也能开桌。也可以先直接提交。两种方式都会自动进入新饭局。点「去新饭局点菜」或直接关闭弹窗，之后选的菜都会同步给同桌。
2. 复制邀请链接，用另一个浏览器或无痕窗口打开。同一浏览器的多个标签页会共用一份选择。连续 10 分钟没有活动的顾客会暂时离席，从参与人数和厨房点菜进度中移除。已选的菜、口味、留言和点好状态都会保留。在原浏览器重新打开饭局、恢复连接或继续操作即可回到原桌。
3. 在两边都选糖醋排骨，图片角标会变成 2。点顶部的双人图标，可以看到每道菜都有谁点了，也可以按「我选的」「还没选的」筛选。旧版点单显示当时填写的称呼，未填写的显示「匿名客人」。每人只编辑自己的选择。同桌加菜时，菜单右下角会短暂显示提示，连续加菜会合并显示。
4. 首次打开点菜单或加入饭局时，浏览器会随机组合一个前词和一种上架菜品的食材作为昵称。可以在点菜单中点「换一个」重新生成，也可以手动输入，最多 24 个字符。之后开桌或加入新饭局会沿用本机记住的昵称。同桌重名时自动加数字，仅这桌生效。点「我点好了」后仍能加菜、移除或修改口味，修改后需要重新点好。顾客不必等其他人完成。厨房可以提前截止，也可以重新开放。
5. 进入厨房，选择该桌查看参与进度，补填用餐时间和人数。查看菜单和采购时可随时刷新，核对新的口味和忌口。

有预约的饭局在用餐开始 2 小时后截止。没有预约的饭局点过菜后，最后一次有效修改满 72 小时截止，点菜记录保留。未预约、从未点菜也没有留言的新空桌，顾客创建的保留 24 小时，大厨创建的保留 7 天。详见[饭局截止与清理](docs/operations.md#饭局截止与清理)。

**想在同一桌加菜，请用邀请链接。** 可从「订单」找回本机保存的链接。从首页重新开桌会创建另一桌。浏览器按饭局保存匿名编辑凭据和待同步草稿。更换设备或删除站点数据后会以新身份加入。旧版点单保留原样，不会因为打开邀请链接就获得旧单编辑权。同桌和大厨看到同一个昵称。口味、忌口和留言仅本人和大厨可见。邀请链接只发给同桌朋友。

### 定菜单和采购

- 厨房优先打开上次处理的有效饭局，其次是最近的预约。点「换桌」可选其他桌、刷新列表或新建饭局。点「管理」可修改预约、截止、重开或删除饭局。
- 「点单」可按人或按菜查看。暂时离席和旧版的点单仍计入汇总。
- 「菜单」默认每道客人想吃的菜做一份。点击加减直接保存份数，点菜名编辑做法和备注，支持拆分多种做法。过敏、忌口提示依赖关键词，请核对原始点单。
- 大厨加菜或调整过的菜会保留，客人取消也不自动删除。「暂不做」的菜再次有人点仍不会加入，「恢复自动」可重新跟随点单。管理里的截止与重开只影响客人。
- 「采购」按当前菜单份数汇总基础菜谱，口味、配菜不自动改变用量。勾选记录实际已购数量，调整菜单后可查看补买差额或多余食材。未填数量按适量处理。

### 菜品和分类

在「菜谱 → 菜品」里按分类查看、上下架和编辑菜品，切到「分类」维护分类。编辑时可以设置必填或选填的单选、多选和文字备注。食材可留空，没填数量的按适量列出。历史菜谱中的千克和升会换算为克和毫升。

### 食材库

升级时会自动从旧菜谱整理食材。厨房的「菜谱 → 食材」可以搜索、新增、改名、设默认单位，查看哪些菜正在用，也可以删除未使用的食材。改名会同步到当前菜谱。改默认单位只影响下次添加，现有用量和单位保持原样。历史订单和已保存的做法保留原食材快照，自动加入的菜使用当前菜谱。

编辑菜品时可以连续点选常用食材，也可以搜名字，找不到就点「新增并选用」。在下方填写每份用量和单位，保存菜品时一起入库。取消编辑不会留下新食材。也可以用「批量粘贴」一次录入多行，例如 `山药 500克`、`蘑菇 4朵`，点「加入食材」核对后再保存。

### 熊猫大厨语录

升级时会自动初始化内置搞笑语录。厨房的「设置 → 大厨语录」支持新增、编辑、搜索、启用/停用和删除，客人进入菜单或点击「换一句」时会随机展示启用中的语录，并随完整数据包一并导出。

## 数据放在哪里

| 内容 | 位置 |
|---|---|
| 分类、菜谱、食材库、语录、饭局、订单和点菜时的菜名与选项快照、大厨调整、采购记录、发信队列 | `MENU_DATA/menu.db`，默认演示用 `data/demo`，正式用 `data/live` |
| 应用设置、管理端设置的密码摘要、访问统计和备份索引 | `MENU_DATA/operations.db`，独立于菜单业务数据 |
| 购物袋和「订单」回执 | 浏览器 localStorage。首页保存购物袋，各邀请链接分别保存编辑凭据和未同步选择，同一浏览器保留最近 80 份回执。清空本机记录不会取消服务器订单 |
| 菜品图片 | 默认 `MENU_DATA/pictures`，可配置 TOS。示例插画由 `src/DishIllustration.tsx` 按需加载 |
| 数据导出 | 厨房「设置 → 导出数据」可下载完整 ZIP（`/api/admin/export.zip`）或仅下载 JSON（`/api/admin/export`） |

ZIP 包含同一时刻的 SQLite 副本、业务数据 JSON、当前菜品引用的本地或 TOS 图片文件，以及带图片校验值的 `manifest.json`。内置插画和图片组件的源码放在 `illustrations/`。读取图片失败会终止打包。未关联的旧图、访客浏览器里的回执和购物袋、服务器密钥不在导出范围内。

导出的数据库已清空登录会话并重置邀请口令、订单防重复提交凭据和协同编辑凭据，原站不受影响。恢复副本后需要重新分享邀请链接，并先核对发信队列，避免重复通知。如需保留原链接，请使用[私有云备份](docs/operations.md#自动备份)。默认每 15 天备份一次，仅记录图片地址，可选包含图片原件。导出含私人留言，请妥善保管，不要把数据库、备份、个人配置或密钥提交到仓库。

## 正式运行

[应用管理、图片公开范围、自动备份和恢复步骤](docs/operations.md)

不设置 `MENU_DEMO`。在服务进程的环境或密钥管理器中提供变量，项目不会自动加载 .env。每个数据目录只启动一个 Uvicorn worker。默认让页面和接口同源。若用 CDN 托管首页，请按[独立静态部署说明](docs/operations.md#可选的独立静态首页与公开菜单)配置接口域名和跨域访问。生产环境使用独立账号和 HTTPS 反向代理，禁用默认访问日志或隐藏邀请链接和查询参数。

| 变量 | 用途 |
|---|---|
| `MENU_PASSWORD` | 独立的初始随机密码，至少 12 个字符。配置本机管理通道后可以不填，首次设密前无法登录 |
| `MENU_ORIGIN` | 必填，外部完整来源，例如 `https://menu.example.com` |
| `MENU_DATA` | 推荐设为发布目录之外的绝对路径，应用账号独占 |
| `SMTP_HOST`、`SMTP_USER`、`SMTP_PASSWORD`、`MAIL_TO` | 全部配置后发邮件通知，收件人固定。可选 `MAIL_FROM`、`SMTP_PORT`，使用隐式 TLS，默认 465 |
| `TOS_BUCKET`、`TOS_REGION`、`TOS_ENDPOINT` | 启用 TOS，外网 Endpoint 只写主机名 |
| `TOS_ACCESS_KEY`、`TOS_SECRET_KEY` | 仅后端使用。采用临时凭证时同时设置 `TOS_SESSION_TOKEN`，在过期前轮换并重启服务 |
| `TOS_PUBLIC_BASE_URL` | 可选，公开菜图的 HTTPS 域名，指向桶根目录 |
| `TOS_BACKUP_BUCKET`、`TOS_BACKUP_ACCESS_KEY`、`TOS_BACKUP_SECRET_KEY` | 可选，启用云备份。可与图片同桶，需单独的备份密钥，并禁止匿名读取 `backups/menu/`。详见[备份配置](docs/operations.md#自动备份) |

```sh
.venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port 8787 --no-access-log
```

- 正式环境从空饭局列表开始，仍有示例菜品，可在后台编辑或删除。请勿共用演示与正式数据目录。上线后任何人都能从首页创建新桌，已有饭局仍需对应邀请链接。
- 生产登录会话有效 24 小时。若只允许 VPN 管理，在反向代理同时限制 `/admin`、`/api/admin/`、`/api/session`、`/api/login`，保持后端仅监听回环地址。维护模式可以按明确配置的 VPN 网段限制整个网站。按实际部署设置可信代理、请求频率和大小限制，图片接口需允许 5 MiB。
- 邀请链接是持有即可使用的凭证，避免记录请求路径。菜单和菜品图片视为可公开内容，私人笔记只放在厨师备注中。服务器先保存订单。配置邮件后，每桌在全员点好或点单连续 15 分钟无变化时异步发送汇总，失败最多尝试 5 次。未配置邮件时仍可在后台看订单。
- 上传照片时浏览器压缩到最长边 1200 像素，要求能编码 WebP。配置 TOS 后，网页按短期签名 POST 到 `apps/menu/incoming/`，服务端核对元数据并按源 ETag 复制到 `apps/menu/dishes/`。授权专用身份仅能读写这两个前缀。在桶 CORS 中允许菜单页面的精确 Origin 和 POST。为临时前缀设置生命周期清理。删除菜品不会自动删图。
- 本项目没有对接支付或访客账号系统。清除本机浏览数据后无法从服务端找回个人订单历史。

## 提交 PR

每个 PR 和直接推送到 main 的改动都要递增版本号。运行 `npm version patch --no-git-tag-version` 同步更新两个包文件，新增功能可将 `patch` 换成 `minor`。在 [docs/releases](docs/releases) 新建同版本的 `X.Y.Z.md`，用 `- ` 列出中文改动。运行 `npm run check` 检查版本、构建和测试。若合并前目标分支先升了版本，请同步调整版本和文件名。

请在 [PR 描述](.github/pull_request_template.md)中写清以下内容。

- **改了什么**　指出改动的页面或功能，说明改动前后有什么不同。
- **为什么改**　说明原来遇到了什么问题、影响谁，以及这次改动怎样解决它。
- **版本与更新说明**　写明新版本号，附上本次中文更新说明的链接。
- **最新功能截图（feat）**　用 PR 最新版本运行后截图，展示改动生效的状态。优先附手机端截图，涉及电脑布局时也附电脑端。后续提交改变了界面时，同步替换截图。

截图请使用演示数据，避开真实订单、邀请链接和凭据。没有可见界面的改动，请说明原因并附测试结果或脱敏后的输出。

## 开发和检查

前端在 `src/`，Python 后端在 `server/`，两端测试统一放在 `tests/`，截图和运维说明在 `docs/`。请从仓库根目录运行命令。`server:app` 由 [server/__init__.py](server/__init__.py) 导出，构建产物和默认数据仍在根目录的 `dist/` 和 `data/`。

| 要改的部分 | 入口 |
|---|---|
| 首屏数据、版本校验和菜单刷新 | [guest_payload.py](server/guest_payload.py)、[useGuestMenu.ts](src/useGuestMenu.ts) |
| 菜品缩略图、原图回退和插画 | [Photo.tsx](src/Photo.tsx)、[Art.tsx](src/Art.tsx)、[DishIllustration.tsx](src/DishIllustration.tsx) |
| 饭局协同、个人选择和实时推送 | [tables.py](server/tables.py)、[useCollaboration.ts](src/useCollaboration.ts)、[useTableFeed.ts](src/useTableFeed.ts) |
| 访客选菜、购物袋、下单重试和回执 | [main.tsx](src/main.tsx)、[guestOrders.ts](src/guestOrders.ts) |
| 菜品浏览和口味选项，访客与大厨共用 | [DishBrowser.tsx](src/DishBrowser.tsx) |
| 厨房、菜品编辑和食材库 | [Admin.tsx](src/Admin.tsx)、[DishEditor.tsx](src/DishEditor.tsx)、[Ingredients.tsx](src/Ingredients.tsx)、[pantry.py](server/pantry.py) |
| 拆分做法、忌口来源和采购 | [ChefMenu.tsx](src/ChefMenu.tsx)、[mealPreferences.ts](src/mealPreferences.ts)、[ShoppingList.tsx](src/ShoppingList.tsx) |
| 请求校验、订单事务、数据库初始化和发信 | [server/main.py](server/main.py) |
| 图片、手动导出、云备份和管理通道 | [storage.py](server/storage.py)、[bundle.py](server/bundle.py)、[backups.py](server/backups.py)、[operations.py](server/operations.py) |

前端热更新可在上述后端运行时另开终端执行 `npm run dev`。Vite 将 `/api` 和 `/pictures` 转发到本机 8787 端口。服务端和前端的选项结构分别在 `server/main.py` 和 `src/shared.tsx`。

```sh
source .venv/bin/activate
npm run check
```

`npm run check` 依次执行类型检查和构建、前端逻辑测试、Python 测试。单独运行可用 `npm run build`、`npm run test:ui` 或 `python -m unittest discover -s tests -v`。测试使用临时数据库和模拟服务，无需真实密钥。推送和拉取请求会自动检查，发布需要[手动触发](docs/operations.md#发布与验收)。
