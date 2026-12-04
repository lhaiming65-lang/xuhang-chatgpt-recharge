# 续航 · ChatGPT 充值中心

商家生成 ChatGPT Plus 或 Pro 卡密，用户用卡密绑定目标邮箱并提交订单。订单进入待处理队列，商家在线下完成交付后，在后台确认结果。当前版本只管理卡密和订单，未连接支付或订阅供货渠道。

## 本机启动

需要 Node.js 22.13 或更高版本，无需安装 npm 包。在本目录运行以下命令。

```powershell
node scripts/local.mjs
```

打开 http://127.0.0.1:8787/ 进入用户端，打开 http://127.0.0.1:8787/admin 进入运营后台。服务默认只监听本机。可以通过 PORT 环境变量更换端口。

## 发放第一张卡密

1. 在后台输入运营密钥。Windows 本机默认密钥文件为 `%LOCALAPPDATA%\XuhangRecharge\admin-key.txt`。启动时会显示实际路径。密钥只供商家使用。
2. 选择 Plus 或 Pro 和发卡数量，点击「生成卡密」，复制并保存结果。数据库仅保存卡密摘要，完整卡密只在发放时显示。
3. 用户通过同一站点的充值中心验证卡密，核对套餐、填写 ChatGPT 邮箱并提交。一张卡密只能绑定一笔订单。用户可随时用原卡密查询状态。
4. 在后台筛选「待处理」，核对账号并开始处理。实际完成交付后，确认「标记完成」。失败的订单可重新排队，已完成的订单不可回退。

## 运行数据与部署

本机订单数据库为 `%LOCALAPPDATA%\XuhangRecharge\orders.sqlite`。运维备份时先关闭本机服务，再复制该目录。可设置 `RECHARGE_DATA_DIR` 切换本机数据目录。可设置 `ADMIN_TOKEN` 使用自己的高强度密钥（至少 24 个字符）。

托管版本使用 D1 绑定 `DB`、服务端密钥 `ADMIN_TOKEN` 和随构建产出的 SQL 迁移。本地 SQLite 与托管数据库相互独立，请在消费者实际使用的站点发卡。

```powershell
node --test tests/redemption.test.mjs
node scripts/build.mjs
```

构建生成的 Worker 位于 `dist/server/index.js`。页面、订单接口和管理接口由同一服务提供。服务不需要 OpenAI API Key、ChatGPT 密码或登录会话。
