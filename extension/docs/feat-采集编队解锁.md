# feat · 采集编队解锁（`gatherPreset`）

> 代码：`extension/src/feats/player/gather-preset/index.js` · ACL：`extension/src/core/acl/gather-preset.js` · 面板：战斗设置 → 采集编队解锁 · 形态：原型 getter 补丁 + 保存旁路（无网络收发）

把「战争大厅 → 编队 → 采集页签」从军级 10 门控中在**客户端侧**解锁，并让保存动作落到**本机扩展存储**——
服务器对军10 以下账号的采集编队保存直接返回「等级不足」，客户端无法绕过，故本 feat 采用**本地托管**：
游戏原生 UI 照常编辑，数据不进服务器、存本机，登录/启停时回放。

---

## 1. 取证结论（真机探针 chain 2026-12-13，tools/warhall-preset-probe1~5 / exp7）

| 层 | 判据（源码逐字） | 结论 |
| --- | --- | --- |
| 页签显隐 | `PresetMarchNode.UpdateView`：`c.default.instance.gatherPresetMarchOpen ? tabNode.active=true : false` | 唯一判据是该 getter |
| 门控值 | `PresetMarchController` 原型 getter `gatherPresetMarchOpen`、`gatherPresetMarchBattleOpen`（无 setter）；实测军4 → false，军10 → true；配套 `gatherPresetOpenVipLv`=10、`_gatherConfig`=`["10","8","1"]` | 数值口径 = `VipLevel >= 配置[0]` |
| 槽位锁定 | `PresetMarchItem.UpdateItem`：`UserData.Level < getPresetMarchOpenLevel(e) && type===DEFEAULT \|\| e >= list.length` | **采集槽只看 `list.length`**；列表为空（低军级服务器从不下发）→ 全锁；「指挥官等级XX级解锁」文案借自战斗口径，是假象 |
| 设置按钮 | `UpdateBtnState(true,n)` → `BtnSetting.active=!BattleModel` | 槽位走非锁定分支即出按钮 |
| 保存协议 | `requestSavePresetMarchData`：`type===GATHER → RequestId.SaveGatherPreMarch`；客户端代码**无任何军级判断** | 服务端裁决 |
| 服务端实测 | 军4 账号 v7 实验：UI 全通（页签/8 槽/设置/出征面板/保存按钮），点保存 → 提示**「等级不足」** | **服务端硬拒，客户端不可绕** |
| 数据形状 | `_gatherPresetMarchData` = `{_MarchList:[], _formationList:[0,0,0,0], _formationV2List:[0,0,0,0]}`；条目 getter `Armys/HeroIds/extraArmy` + 下划线私有名 | 注入最小空槽即可让 UI 出编辑入口 |
| 槽位数 | `getPresetMarchCount(GATHER)` 实测恒 **8**（与军级无关） | 采集 8 槽与战斗 8 槽同构 |

## 2. 方案与实现

启用后（`reactor` 门控：base/world 两地图，不声明 kinds 即各图通用，`offInCombat:false` 战斗模式不受影响，秘境 pab 由框架隔离规则自动拦下）：

1. **页签解锁**（`gatherPreset.open()`）：把原型 getter `gatherPresetMarchOpen` / `gatherPresetMarchBattleOpen`
   补丁为恒 `true`（保存原描述符，`pause` 对称还原；已打补丁幂等跳过，游戏模块重载后 getter 复原由巡检自愈重打）。
2. **槽位补齐**（`gatherPreset.inject()`）：`_MarchList` 补空槽位至 8，`_formationList/_formationV2List` 同步补齐。
   空槽形状 = `{icon:0, _Armys:[], _HeroIds:[], _extraArmy:[]}` + 三个只读 getter（`Armys/HeroIds/extraArmy`）。
3. **保存旁路**（`gatherPreset.interceptSave()`）：包实例方法 `requestSavePresetMarchData`，
   `type===1` 时不发服务器、把请求体 `{index,armyInfo,heroIds,formation,formationV2,…}` 交 feat；
   其余 type 原样透传。feat 侧：
   - 请求体按 `index` 并入本地 `slots` 数组 → `storage.data.set('gatherPreset.local', {slots, savedAt})`（UID 命名空间内）；
   - 请求体投影回 `_MarchList[index]`（`storedToSlotItem`：`armyInfo→Armys`、剔 `armyId=0`、展平 mecha 字段）；
   - 复刻游戏成功表现：`ui.toast(l10n.text('march_queue_presets_012'))` + 调用游戏原第 4 参回调（关面板）。
3b. **「采集队列出征时开启」开关旁路**（`gatherPreset.interceptUseGather()`）：原实现发
   `USE_EXTEND_PRE_MARCH` pbv2，低军级服务器回「数据错误」（实测）；旁路后只本地写 `useGatherMarch`
   并触发游戏回调，值持久化、登录回放。
3c. **编队类型图标旁路**（`gatherPreset.interceptIcon()`）：签名实证（tools/warhall-icon-probe.devtools.js
   v8 探针）`requestSavePreMarchIcon(type,index,icon)` 三个**字符串**实参；`type==="1"`（采集）时服务器回
   `param error`，旁路为本地写 `slot.icon` + 持久化 + 刷新面板；其他 type 原样透传（战斗编队图标保存不受影响）。
4. **回放**：`run` 启动时与每次保存后 `applyLocalToGame()`——本地 slots → `applyLocal` 整表替换 + `inject` 补齐；
   `null` 槽位以空槽对象填充（`PresetMarchItem` 渲染直读 `slot.Armys`，列表内不得留 `null`）。
5. **面板刷新**：巡检（5s）扫描 Home 场景树找 `PresetMarchNode`（`cc.js.getClassName` 口径），
   面板指纹（`槽位数|tabNode.active|_presetType`）变化才调 `UpdateView()`——游戏 `UpdateView` 内含 BI 打点
   （`postBI('common_open_panel')`），不可每轮盲调。

## 3. API 契约（ACL `gatherPreset`）

```js
gatherPreset.controller()      // PresetMarchController 单例 | null
gatherPreset.isOpen()          // boolean：页签门控当前态
gatherPreset.open()            // {ok, patched[], restore()} | {ok:false, reason}
gatherPreset.data()            // _gatherPresetMarchData | null
gatherPreset.inject()          // {ok, injected, len}：补齐 8 空槽（幂等）
gatherPreset.snapshot()        // [{idx, armys, heroes, empty}]
gatherPreset.interceptSave(cb) // cb(type, body, panelItem, closeCb)；{ok, restore()}
gatherPreset.interceptUseGather(cb) // cb(use)；开关本地生效；{ok, restore()}
gatherPreset.isUseGather()         // boolean
gatherPreset.setUseGather(v)        // 本地直写开关（登录回放）
gatherPreset.interceptIcon(cb)      // cb(index, icon)；图标保存旁路（type="1"）；{ok, restore()}
gatherPreset.setSlotIcon(index, icon) // 本地直写槽位图标
gatherPreset.applyLocal(list)  // 整表替换 _MarchList（null→空槽对象）
gatherPreset.PRESET_TYPE_GATHER // 1
gatherPreset.GATHER_SLOT_COUNT  // 8
```

## 4. 数据边界与告知（不隐瞒）

- 本地托管的编队**只存在于当前浏览器配置里这份扩展的 UID 存储**：换设备、清扩展数据、换号（UID 变化）即丢失；
- **不是服务器真实编队**：游戏内其它设备/其它端看不到；「采集队列出征时开启」开关（`USE_EXTEND_PRE_MARCH`）
  同样可能有服务端校验，本 feat 不碰该开关；
- 采集出征（902）不依赖服务器预设系统——auto-farm 等 feat 读预设号 9~16 时读到的就是本地托管数据，
  派兵能力完整；派兵本身仍受军方名额（`myMarchNumMAX`）约束，不因本 feat 改变。

## 5. 已知限制

- 保存成功后的「关面板」依赖游戏原回调（拦截前方法的第 4 参）；若游戏改版把 CloseUI 移出回调，面板将停留原地（数据仍已保存）；
- 游戏侧「更换/替换编队」弹确认框（`onReplaceClick`）走 `ShowView` 后回调 `onSaveClick`，链路同保存，无需单独适配；
- 面板指纹不含槽位内容变化：从别的设备/其它路径（无）篡改本地数据不会自动刷面板，重开面板即刷新；
- 若游戏某版本改掉 `PresetMarchNode` 类名或 `requestSavePresetMarchData` 方法名，补丁会静默降级
  （`gatherPreset.controller()===null` → install 失败；`save-method-missing` → 仅 warn），需用 `tools/warhall-preset-probe*.devtools.js` 重新取证。

## 6. 调试面

- 面板状态行（战斗设置卡片内联）：`已解锁/未解锁 · 本地编队 N 份 · 当前 X/8 槽`；
- 控制台：`pocketcc.gameApi.gatherPreset.snapshot()` 看槽位实况；`isOpen()` 复核门控；
- 日志 tag `[POCKETCC://GATHER-PRESET]`（保存/回放/补丁生命周期）与 `[POCKETCC://GAMEAPI]`（ACL 层注入/补丁）。
