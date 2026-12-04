# 续航 · ChatGPT 充值中心

商家为 Session 充值或上号充值生成指定渠道的 ChatGPT Plus 或 Pro 卡密，客户使用对应渠道提交订单。每张卡密在生成时固定渠道与套餐，并且只能生成一笔订单。订单进入待处理队列，供应商完成交付后在后台确认结果。当前版本未连接支付或自动订阅供货渠道。

## GitHub 与 Cloudflare 发布

代码仓库为 https://github.com/lhaiming65-lang/xuhang-chatgpt-recharge ，生产分支为 `main`。

GitHub Actions 在每次推送 main、向 main 提交 PR 或手动运行时执行测试、构建和 Worker 打包检查。当前线上发布已暂停。恢复发布时，将仓库 Actions variable `CLOUDFLARE_DEPLOY_ENABLED` 设置为 `true`。main 的检查通过后，启用发布且完成 Cloudflare 配置的仓库会依次执行 D1 数据库迁移和 Worker 发布。生产部署串行执行。

首次接入时，需要在 Cloudflare 创建 D1 数据库 `xuhang-recharge` 和私有 R2 存储桶 `xuhang-recharge-evidence`，在仓库 Actions variables 中设置 `CLOUDFLARE_ACCOUNT_ID` 和 `CLOUDFLARE_D1_DATABASE_ID`，在 Actions secrets 中设置 `CLOUDFLARE_API_TOKEN`。Token 应限定到部署账号，并具备 Workers Scripts、D1 和 Workers R2 Storage 的编辑权限。发布开关未启用时，发布任务会跳过，测试和构建照常运行。

Worker 名称为 `xuhang-chatgpt-recharge`。仓库 Actions secrets 还需配置 `ADMIN_USERNAME`、`ADMIN_PASSWORD` 和 `SESSION_ENCRYPTION_KEY`。部署时这些值随 Worker 版本写入 Cloudflare secrets。加密密钥必须是随机生成的 64 位十六进制字符串，并持续保留，以便读取已有订单。管理员在首次登录时初始化。

部署工具使用 pnpm 11.25.0 和锁定版本的 Wrangler。安装命令为 `pnpm install --frozen-lockfile`。`node scripts/cloudflare-config.mjs` 使用上述两个环境变量生成被 Git 忽略的 `.wrangler/deploy.json`。生产迁移命令为 `pnpm exec wrangler d1 migrations apply DB --remote --config .wrangler/deploy.json`，发布命令为 `pnpm exec wrangler deploy --config .wrangler/deploy.json`。执行前运行 `pnpm run build`。

Cloudflare 新建资源使用独立数据库和存储桶，历史 Sites 或本机数据需要单独迁移。

## 本机启动

需要 Node.js 22.13 或更高版本，无需安装 npm 包。在本目录运行以下命令。

```powershell
node scripts/local.mjs
```

打开 http://127.0.0.1:8787/ 进入用户端，http://127.0.0.1:8787/admin 为超级管理员独立入口，http://127.0.0.1:8787/supplier 为供应商独立入口。服务默认只监听本机。可以通过 PORT 环境变量更换端口。

## 发放第一张卡密

1. 在超级管理员后台输入用户名和密码。本机首次启动自动创建用户名 `admin` 和随机密码，保存在 `%LOCALAPPDATA%\XuhangRecharge\admin-account.txt`，启动时会显示文件路径。文件中 `username` 是用户名，`password` 是密码。账号只供管理员使用，旧 `admin-key.txt` 不再用于登录。
2. 明确选择充值渠道、Plus 或 Pro 套餐及发卡数量，再点击「生成卡密」。生成结果显示这批卡密的固定渠道和套餐，请复制并保存。数据库仅保存卡密摘要，完整卡密只在发放时显示。
3. Session 充值沿用卡密和登录信息表单。客户先登录目标账号，再点击「获取登录信息」复制会话页内容。支持包含 accessToken 与 user.email 的完整 JSON，也支持带邮箱声明的 JWT Token。
4. 上号充值先验证卡密，再填写 ChatGPT 账号邮箱、密码和用于生成验证码的 2FA 密钥。2FA 输入支持 Base32 密钥，系统规范化大小写、空格和连字符。密码按客户原样保存，保留首尾空格。
5. 客户阅读资料用途说明并勾选授权，核对邮箱与套餐后提交订单。查询页面显示订单类型和脱敏邮箱。
6. 超级管理员创建供应商用户名和密码。供应商在独立入口登录，从待处理队列领取订单。领取后只有该供应商与超级管理员可读取订单资料。超级管理员可以重新指派或回收订单。
7. 供应商领取 Session 订单后自动打开充值资料，显示 Session 值（Access Token）并提供复制按钮。已领取订单也可点击「查看 Session」重新打开。充值前核对单独运行，查询失败或等待响应时不会阻止读取凭据。供应商充值后提交完成，系统仍需根据充值前记录核对套餐及到期时间，验证通过才标记完成；缺少充值前记录、查询异常、套餐不符或状态未变化时不会直接完成订单。
8. 上号订单可逐项查看、复制账号、密码和原始 2FA 密钥，并显示每 30 秒刷新的六位验证码。供应商完成充值后必须上传截图，再提交完成。Session 订单截图可选。两类订单状态和新订单队列均每 5 秒同步，页面隐藏时暂停轮询。

登录信息属于账号访问凭据。解析邮箱和有效期仅用于核对提交资料，实际账号状态和充值结果需要交付渠道确认。接口不会自行调用 ChatGPT 完成订阅。

## 卡密固定规则

卡密通过随机生成与数据库唯一约束保证唯一登记，发卡时必须明确指定充值渠道。签发后的卡密、套餐、渠道和签发时间由数据库约束锁定。订单绑定后不可清空或改成另一笔订单，卡密记录永久保留。

用户在错误渠道校验、预览或提交会收到渠道不匹配提示；通用订单查询仍可凭原卡密查询。订单失败和重新排队使用原订单，卡密不会恢复为可再次兑换状态。

升级前未兑换的旧卡密统一固定为 Session 充值，已兑换卡密按原订单渠道锁定。

## 登录凭据保管

Session 订单保存本次处理所需的 accessToken，上号订单保存账号、密码和 2FA 密钥。两类凭据均使用 AES-256-GCM 加密，并与订单编号绑定。账号邮箱同时作为订单核对字段保存，公共查询和未领取队列显示脱敏邮箱。供应商必须登录并领取订单后才能读取资料；Session 订单领取成功会自动打开资料窗口，上号订单需主动打开。关闭窗口、退出后台或显示 60 秒后会清空页面中的凭据。

凭据最多可读取 24 小时，若已知 Token 更早到期则采用其到期时间。过期后读取接口立即拒绝访问，下次 API 请求清除过期密文。订单完成时立即清除密文。闲置服务中的过期密文随下次访问清理。

超级管理员和供应商均使用用户名、密码登录，数据库只保存随机盐 PBKDF2 密码摘要。登录令牌仅保存在当前页面内存，服务端只保存摘要，有效期 8 小时，退出后立即失效。供应商被禁用或重置密码时，既有会话也会撤销。两种角色的权限均由服务器校验。

## 订阅核验与交付截图

Session 查询使用用户指定的 https://cat.freespaces.app/ 页面所调用的服务。完整 Session 构造接口为 `https://gptserve.freespaces.app/api/subscription/build_json_by_access_token`，订阅查询接口为同域 `/api/subscription/info`。客户页面在提交前明确告知第三方查询用途。服务器仅向这两个固定 HTTPS 地址发送凭据，不跟随重定向，不在日志或公开响应中返回凭据。

该接口根据目标网站公开页面代码对接，未发现正式接口文档；目前使用模拟响应验证协议和失败处理，尚未使用真实账号进行端到端验证。第三方接口发生变化或不可用时，订单保留待核验，不能手动绕过为完成。正常结果要求账号邮箱匹配、套餐匹配、未过期，并相对充值前记录发生新开通、有效期延长或 Plus 升级 Pro。单独查询到已有 Plus 不能认定本次充值完成。订阅状态变化可以核实权益变化，不能作为支付流水证明。

2FA 按标准 TOTP（SHA-1、30 秒、6 位）在供应商浏览器内生成，原始密钥不发送给其他 2FA 网站。供应商设备时间应准确。截图支持 PNG/JPEG/WebP，最大 5 MiB；在充值凭证窗口可选择文件或按 Ctrl+V 直接粘贴图片，预览后点击「保存充值截图」，再确认完成。读取截图需订单所属供应商或超级管理员鉴权，截图不使用公开链接。

## 运行数据与部署

本机订单数据库为 `%LOCALAPPDATA%\XuhangRecharge\orders.sqlite`，截图存放在同目录下 `evidence` 文件夹。运维备份时先关闭本机服务，再复制整个数据目录。可设置 `RECHARGE_DATA_DIR` 切换本机数据目录。

初始化新数据库时可同时设置 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD`，指定管理员账号。用户名支持 3 至 64 位字母、数字、下划线、点或连字符，密码需要 10 至 128 个字符。未配置时本机会生成 `admin-account.txt`。这些值仅用于首次初始化，重启程序、修改环境变量或初始账号文件不会覆盖数据库中的现有账号。账号文件含初始明文密码，应放在管理员可访问的目录；它不会进入源码或构建包。`ADMIN_TOKEN` 已停用。

本机加密密钥为同一目录下的 `session-encryption-key.txt`，运维备份需同时保存它。可设置 `SESSION_ENCRYPTION_KEY` 使用自己的 32 字节密钥，以 64 位十六进制字符串提供。替换密钥会使既有密文无法解密。

托管版本使用 D1 绑定 `DB`、私有 R2 绑定 `BUCKET`、服务端秘密 `SESSION_ENCRYPTION_KEY`，并使用随构建产出的追加式 SQL 迁移。首次升级为账号密码登录时，需在托管运行环境同时配置 `ADMIN_USERNAME` 与秘密 `ADMIN_PASSWORD`，登录接口据此初始化管理员，再校验用户提交的账号密码；未配置时不会开放注册或回退到密钥登录。本地 SQLite 与托管数据库相互独立，请在消费者实际使用的站点发卡。

```powershell
node --test
node scripts/build.mjs
```

构建生成的 Worker 位于 `dist/server/index.js`。页面、订单接口和管理接口由同一服务提供，托管页面使用 HTTPS，本机开发服务仅监听回环地址。
