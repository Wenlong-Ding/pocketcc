---
status: accepted
---

# 远程体验签改非对称（ECDSA P-256）与 1.0.0 旧壳兼容迁移

[ADR-0002](0002-remote-bundle-delivery.md) 定下的完整性方案是 SHA-256 + HMAC-SHA256。但 HMAC 是对称的：客户端要能验证就得内置同一把密钥，而这把密钥随壳分发后，任何拿到壳的人（逆向 bundle 即得）都能伪造远程体——「客户端不可伪造」在对称模型下做不到，上限只是「没拿到客户端的人不能伪造」。定稿：**验签密钥拆成一对，客户端只放公钥，私钥永远不进分发物**。

## 定稿

- 算法：**ECDSA P-256 + SHA-256**。签名对象是 UTF-8 字节 `"<ver>\n<sha256>"`（把版本号与正文摘要绑在一起）；签名格式 **IEEE P1363（r||s，64 字节）base64**。Node 侧 `crypto.sign` 默认 DER，与 WebCrypto 的 `verify` 不兼容，必须显式 `dsaEncoding:'ieee-p1363'`。
- 客户端：`core/update-keys.js` 的 `UPDATE_PUBKEY_SPKI`（SPKI DER base64，公开常量、入库、随壳分发）+ `UPDATE_SIG_ALG = 'ecdsa-p256-sha256'`。`configured()` 判据改为「基址非空且公钥非空」，不再看任何对称密钥。
- 发布端：私钥 `.update-sign-key.pem`（PKCS#8，仓库根、gitignore；可 `--sign-key=` / `PCC_SIGN_KEY_FILE` 覆写），由 `scripts/gen-update-sign-key.mjs` 生成并把公钥写回 `update-keys.js`。`publish-oss.mjs` 发布前自检「私钥导出公钥 == 内置公钥」，不一致直接中止；壳产物还必须包含内置公钥。
- 验签流程：`verifyIntegrity(text, ver, tags)` = SHA-256 比对 → `sig` 必验。reason 集 `no-tag / sha-mismatch / no-sig / no-key / sig-mismatch / no-crypto`；**不再回落 HMAC**——回落等于给对称旧口径永久留后门。

## 1.0.0 存量壳（已分发，只认 HMAC）怎么办

分发出去的壳无法收回，所以清单**双写**：`sig`（新壳）与 `hmac`（旧壳兼容字段，发布端仍用 HMAC 兼容钥 `.update-hmac-key`（或环境变量 `PCC_UPDATE_KEY`）算）。两个字段各归各的消费者，互不降级：

| 壳              | 认什么                  | 行为                                                   |
| --------------- | ----------------------- | ------------------------------------------------------ |
| 1.0.0（已分发） | `hmac`（忽略 `sig`）    | 照常收到更新；安全性上限由「对称钥内联」定死，无法补救 |
| 新壳            | `sig`（不内置 HMAC 钥） | 只认签名；`hmac` 泄露/更换对它零影响                   |

**迁移顺序是硬纪律：先发带 `sig` 的清单，再发内置公钥的新壳。** 反序（新壳先落地、清单还没 `sig`）会让新壳以 `no-sig` 拒绝所有清单并连续三次熔断，只能等下一次带 `sig` 的清单发布后手动「检查更新」复活。旧壳清零前，`hmac` 与 HMAC 兼容钥都不得停发/更换；清零后 `hmac` 字段可留可弃（新壳忽略）。

## Considered Options

- **Ed25519**：签名短、现代，但 Chrome/WebView 110 的 WebCrypto 不支持 `Ed25519`（`importKey` 直接抛），而构建 target 就是 chrome110；排除。
- **RSA-2048/3072**：支持最广，但公钥/签名大一个量级、发布脚本与测试都更重；P-256 已足够且 WebCrypto 全绿，选它。
- **继续 HMAC + 混淆密钥**：治标不治本，密钥终究以可执行常量躺在客户端里。
- **立刻全切 `sig`、旧壳放弃**：会让已分发的 1.0.0 壳立刻断更（它们不认 `sig`），与「零动作升级」承诺冲突。
- **签整份 latest.json**：清单本身要被客户端容错解析（未知字段、历史版本），签「正文 + 版本号」这个窄对象更稳。

## Consequences

- 公钥更换 = 换密钥对 + 重发所有人的新壳；私钥丢失同理（且发布自检会先把你拦下）。私钥备份与 1.0.0 清零时点成为运维纪律。
- 「谁拿到客户端谁就能签」不再成立；剩下的攻击面是 OSS 写权限（换正文但验签失败即拒）与私钥保管。
- `latest.json` 增加 `sig` / `sigAlg`，`versions[]` 条目同样带 `sig`（回滚索引要能验）；旧壳忽略未知字段，向前兼容。
- 测试注入位：`update-keys.js` 读 `globalThis.__UPDATE_PUBKEY__` 覆盖，单测在 import 前注入临时 EC 密钥对（ESM 模块求值早于赋值，故必须用覆盖位而非事后改常量）。
