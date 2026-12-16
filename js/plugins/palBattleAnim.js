/*:
 * @target MZ
 * @plugindesc [v1.0] 仙剑98柔情版战斗动画（敌我待机/攻击/施法/受击/死亡 帧序列复刻）
 * @author AI Assistant
 *
 * @param mateHitImages
 * @text 敌人混乱误伤特效
 * @type file[]
 * @dir img/animations/
 * @desc 依播放顺序指定三张图。留空时只保留三帧停顿。
 * @default []
 *
 * @help
 * 本插件复刻仙剑98柔情版（WIN95）战斗中的精灵动画规则，需排在 palBattleCore 之后加载。
 *
 * ===== 数据来源（sdlpal fight.c / battle.c） =====
 * 敌人每帧区划分（敌人备注 <pal:{...,frames:[待机,施法,攻击],idleSpeed,actWait,pngs}>）：
 *   [0, 待机帧数)                      待机循环帧
 *   [待机帧数, +施法帧数)              施法帧
 *   [待机帧数+施法帧数-1, +攻击帧数]   攻击帧（与施法帧区有一帧重叠，见 fight.c 5040-5048）
 * 敌人待机：每 idleSpeed 个战斗帧(40ms)推进一帧，循环；睡眠/定身时固定第 0 帧。
 * 敌人普攻（fight.c 4987-5130）：施法帧区前摇(每帧2战斗帧) → 前移(3-施法帧数)步 →
 *   跳到目标旁(-132,-48) → 攻击帧区(每帧 actWait 战斗帧) → 命中(目标受击) → 撤回原位。
 * 敌人施法（fight.c 4660-4717）：前移(+36,+18)→(+48,+24) → 施法帧区 → 攻击帧区。
 * 敌人死亡（用户对照原版确认）：不变黑；受击/攻击等动作序列播完后
 * 按原版 FadeScene 的 12×6×16ms 渐隐（MZ 的 updateVisibility 每帧会用
 * isSpriteVisible() 重置 visible，必须驱动 opacity）。
 *
 * 我方角色固定帧号（F.MKF 战斗精灵）：
 *   0 常态  1 睡眠/濒死  2 死亡  3 防御  4 受击  5 施法/用物品姿势
 *   6 法术释放  7 攻击蓄力  8 攻击姿势1  9 攻击姿势2  10 飞龙探云手（李逍遥、姬三娘）
 * 立绘分组随武器类型切换（原版装备脚本改写 rgwSpriteNumInBattle）：
 *   林月如 剑→组3(默认) / 鞭→组7；阿奴 杖→组5(默认) / 刀→组8，
 *   换装备立即生效，待机/攻击/施法等全部帧序列共用同一分组。
 * 我方普攻（fight.c 3667/2076-2127）：帧7蓄力(4战斗帧) → 冲刺至目标右下方
 *   → 帧8逼近 → 帧9边挥砍边贴到敌身 → 撤回。
 *   二次攻击武器（玄冥宝刀，特征码34 攻击次数+1/fight.c 3628 的 kStatusDualAttack）：
 *   打两轮完整序列；全体攻击武器（<AOE> 备注：长鞭/九截鞭/金蛇鞭/玄冥宝刀，
 *   原版装备脚本写 rgwAttackAll=1）只探身原地挥砍、打击敌方全体且免选目标。
 * Miss/自动格挡（fight.c 4938 / 5023-5027 / 5097-5112）：无“Miss”字样，被打者摆
 *   防御姿势帧3，并和真被打中一样后退一步 —— 原版是 (+8,+4) 再 (+2,+1)，合计
 *   (+10,+5) PAL 单位（本工程 960×600 = PAL 320×200 ×3 → +30,+15）。
 *   注：后退量受击与格挡【完全相同】，iCoverIndex != -1（被队友掩护）时才走另一套。
 * 我方施法（fight.c 2363-2444）：前移4小步(共-30,-12) → 帧5吟唱(约10战斗帧) → 帧6释放。
 * 我用物品（fight.c 2289-2335）：前移(-45,-21) → 帧5 → 目标颜色闪烁。
 * 我方受击（fight.c 4861-5125）：帧4，物理分两步、仙术分三步击退，同色提亮；
 *   死亡后固定帧2；濒死(HP < min(100, maxHP/5)，fight.c 47-48)固定帧1。
 *
 * 受击/格挡表现链：palBattle.js 为了去掉 "Miss"/伤害文字，把 displayMiss /
 *   displayEvasion / displayHpDamage 整个清空，连带把 MZ 日志队列里的 performMiss /
 *   performEvasion / performDamage / performRecovery 一起干掉了 —— 于是我方没有受伤帧、
 *   敌人挨打没有提亮、Miss 也没有格挡姿势。本插件改为 override displayDamage 同步
 *   触发动作（不走日志队列，避免被 wait 拆成逐个），文字一律不产生。
 *
 * 运行时调参：window.PAL98_ANIM（后退位移/保持时长/格挡姿势时长），
 *   控制台 PAL98.setStepBack(x, y, holdMs) / PAL98.setBlockPose(ms)。
 *
 * 其它：伤害数字延迟到命中帧弹出；防御(Guard)使用运行时伪技能999，挂状态2
 * （状态2自带“防御”特殊特征，防御力×2，与原版一致），行动开始时解除。
 */

(() => {
    const PalBattleAnim = (window.PalBattleAnim = {});
    const PalBattleCore = window.PalBattleCore;
    const options = window.PluginManager?.parameters("palBattleAnim");
    PalBattleAnim.mateHitImages = JSON.parse(options?.mateHitImages || "[]");

    // 战斗全局速度倍率：window.PAL98_SPEED（默认 1 = 原版速度；控制台输入 PAL98_SPEED = 0.5 放慢一倍，随时可调）
    if (window.PAL98_SPEED == null) window.PAL98_SPEED = 1;
    const battleMs = () => 40 / (window.PAL98_SPEED || 1); // 原版战斗帧 1000/25 (battle.h BATTLE_FPS=25)
    // battle.c PAL_BattleFadeScene 的十二轮六步，每步 16ms。
    PalBattleAnim.fadeMs = () => 12 * 6 * 16 / (window.PAL98_SPEED || 1);
    const GUARD_STATE_ID = 2;
    const SLEEP_STATES = [10, 19]; // 昏睡3/昏睡5
    const PARA_STATES = [4, 5, 7]; // 定身5/定身4/定身
    const PAL_GUARD_SKILL_ID = 999;

    // 我方固定帧号
    const AF = {
        IDLE: 0, SLEEP: 1, DEAD: 2, GUARD: 3, HURT: 4,
        CHANT: 5, CAST: 6, PREP: 7, ATK1: 8, ATK2: 9, STEAL: 10
    };

    //=============================================================================
    // 受击 / 格挡 的位移与时长（集中暴露，可运行时调）
    //=============================================================================
    // stepBack：fight.c 5097-5112 —— 命中或被格挡后 (PAL +8,+4) 再 (PAL +2,+1)，
    //   合计 (+10,+5) PAL 单位；本工程 960×600 = PAL 320×200 ×3 → (+30,+15)。
    //   受击与格挡完全相同；"被队友掩护"时受击者不动，改由掩护者走位（见 PAL98_COVER）。
    const PAL98_ANIM = window.PAL98_ANIM = {
        stepBack: [30, 15],       // 后退位移（px，相对 home）
        stepBackFrames: 3,        // 后退位移帧数
        stepBackHoldMs: 200,      // 后退后保持多久开始回位（原版约 5 战斗帧 = 200ms）
        returnFrames: 10,         // 回位动画帧数
        blockPoseMs: 240,         // 格挡姿势（帧3）持续时间 = 6 战斗帧
        magicGuardMs: 240         // 挨仙术时的「自动防御」姿势（帧3）持续 = 6 战斗帧
    };
    const PAL98 = window.PAL98 = window.PAL98 || {};
    PAL98.setStepBack = function (x, y, holdMs) {
        PAL98_ANIM.stepBack = [Number(x) || 0, Number(y) || 0];
        if (holdMs !== undefined) PAL98_ANIM.stepBackHoldMs = Number(holdMs) || 0;
        return PAL98_ANIM.stepBack.slice();
    };
    PAL98.setBlockPose = function (ms) {
        PAL98_ANIM.blockPoseMs = Number(ms) || 0;
        return PAL98_ANIM.blockPoseMs;
    };

    //=============================================================================
    // 队友掩护的走位与时长（fight.c 5012-5027 / 5090-5098）
    //   offset  掩护者站到「受击者脚底 -24,-12」PAL 单位（fight.c 5018-5021）
    //   nudge   命中瞬间掩护者再 (+4,+2) PAL（fight.c 5095-5097）—— 已并入 hold 前
    //   enemyRecoil 敌人被挡下的反震 (-10,-8) PAL，持续至撤回（fight.c 5092-5094）
    //=============================================================================
    const PAL98_COVER = window.PAL98_COVER = {
        offset: [24, 12],      // PAL 单位
        inMs: 160,             // 走到位所需时间
        holdMs: 260,           // 到位后保持多久开始归位
        guardMs: 320,          // 防御姿势（帧3）持续
        enemyRecoil: [-10, -8] // PAL 单位
    };
    PAL98.setCover = function (offset, inMs, holdMs) {
        if (Array.isArray(offset)) PAL98_COVER.offset = offset.map(Number);
        if (inMs !== undefined) PAL98_COVER.inMs = Number(inMs) || 0;
        if (holdMs !== undefined) PAL98_COVER.holdMs = Number(holdMs) || 0;
        return PAL98_COVER;
    };

    // 每个角色战斗精灵的实际帧文件数（img/sv_actors/<id>-*.png 盘点结果）
    const ACTOR_FRAMES = {
        1: 11, 2: 10, 3: 10, 4: 10, 5: 10, 6: 10, 7: 10, 8: 10, 9: 10,
        10: 11, 11: 4, 12: 13, 13: 2, 14: 6, 15: 2, 16: 5, 17: 3, 18: 5, 19: 7,
        22: 11, 23: 10, 24: 10 // 姬三娘、柳媚娘、天鬼皇
    };

    // 武器类型决定战斗立绘分组（原版装备脚本改写 rgwSpriteNumInBattle）：
    //   林月如装备鞭(wtype 6) → 组7（挥鞭立绘）；阿奴装备刀(wtype 3/4) → 组8（持刀立绘）
    // 键=角色ID，值={武器类型ID: 立绘组号}；无规则时用角色默认 battlerName 组。
    const WEAPON_SPRITE_GROUPS = {
        3: { 6: 7 },       // 林月如：剑(默认3) / 鞭(7)
        4: { 3: 8, 4: 8 }  // 阿奴：杖(默认5) / 刀(8)
    };

    const now = () => performance.now();
    const ticks = ms => Math.max(1, Math.round((ms * 60) / 1000));

    //=============================================================================
    // 工具
    //=============================================================================

    PalBattleAnim.spriteOf = function (battler) {
        const scene = SceneManager._scene;
        const spriteset = scene && scene._spriteset;
        if (!spriteset) return null;
        const all = (spriteset._actorSprites || []).concat(spriteset._enemySprites || []);
        for (const s of all) {
            if (s._battler === battler) return s;
        }
        return null;
    };

    const frameBase = name => {
        const m = /^(.*)-\d+$/.exec(name || "");
        return m ? m[1] : null;
    };

    // 敌人帧参数（frames:[待机,施法,攻击] / idleSpeed / actWait / pngs）
    function enemyAnimMeta(enemy) {
        const meta = PalBattleCore.enemyMeta(enemy);
        if (!meta || !meta.frames) return null;
        return {
            idle: Math.max(1, meta.frames[0] || 1),
            magic: Math.max(0, meta.frames[1] || 0),
            attack: Math.max(0, meta.frames[2] || 0),
            idleSpeed: Math.max(1, meta.idleSpeed || 1),
            actWait: Math.max(1, meta.actWait || 1),
            pngs: Math.max(1, meta.pngs || meta.frames[0] || 1)
        };
    }

    //=============================================================================
    // 帧切换
    //=============================================================================

    // 敌人：bitmap 在精灵自身
    function setEnemyFrame(sprite, idx) {
        const base = sprite._palBase ||
            (sprite._palBase = frameBase(sprite._enemy.battlerName()));
        if (!base) return;
        idx = Math.max(0, Math.min(idx, (sprite._palMaxFrame ?? 99)));
        const file = base + "-" + (idx + 1);
        if (sprite._palFrameFile !== file) {
            sprite._palFrameFile = file;
            sprite.bitmap = ImageManager.loadSvEnemy(file);
        }
    }

    // 我方：bitmap 在 _mainSprite
    function setActorFrame(sprite, idx) {
        const base = PalBattleAnim.actorFrameBase(sprite._actor);
        if (!base) return;
        const maxIdx = (ACTOR_FRAMES[Number(base)] || 1) - 1;
        idx = Math.max(0, Math.min(idx, maxIdx));
        const file = base + "-" + (idx + 1);
        if (sprite._palFrameFile !== file) {
            sprite._palFrameFile = file;
            const main = sprite._mainSprite;
            main.bitmap = ImageManager.loadSvActor(file);
            main.bitmap.addLoadListener(() => {
                main.setFrame(0, 0, main.bitmap.width, main.bitmap.height);
            });
        }
    }

    // 角色战斗立绘分组：装备特定武器类型时切换（原版 rgwSpriteNumInBattle 装备效果），
    // 否则用角色默认 battlerName 的组。每次调用实时计算，装备变化立即生效。
    PalBattleAnim.actorFrameBase = function (actor) {
        if (!actor || !actor.battlerName) return null;
        const def = frameBase(actor.battlerName());
        const rules = WEAPON_SPRITE_GROUPS[actor.actorId && actor.actorId()];
        if (rules && actor.weapons) {
            for (const w of actor.weapons()) {
                if (w && rules[w.wtypeId]) return String(rules[w.wtypeId]);
            }
        }
        return def;
    };

    PalBattleAnim.setEnemyFrame = setEnemyFrame;
    PalBattleAnim.setActorFrame = setActorFrame;

    //=============================================================================
    // 序列执行器（步骤数组驱动帧与位移）
    //   {frame:n} 设置帧  {wait:ms} 等待  {moveAbs:[dx,dy],ms} 相对 home 的绝对位移
    //=============================================================================

    function clearMateHit(sprite) {
        const fx = sprite._palMateHit;
        if (!fx) return;
        sprite._palMateHit = null;
        fx.parent?.removeChild(fx);
        fx.destroy();
    }

    PalBattleAnim.runSeq = function (sprite, steps) {
        clearMateHit(sprite);
        sprite._palDiscreteMotion = steps.some(step => step.snap);
        sprite._palSeq = steps;
        sprite._palSeqStart = now();
    };

    function updateSeq(sprite, dtMs) {
        const seq = sprite._palSeq;
        if (!seq || seq.length === 0) return;
        if (sprite._palSeqStart != null) {
            dtMs = Math.min(dtMs, now() - sprite._palSeqStart);
            sprite._palSeqStart = null;
        }
        let guard = 64;
        while (seq.length > 0 && guard-- > 0) {
            const step = seq[0];
            if (step.until && !step.until()) return;
            if (step.impact) {
                // 等战斗管理器在命中点一次结算所有目标。特效播放期间也保持施术末帧。
                step.impact.ready = true;
                if (step.impact.hitAt == null) return;
                dtMs = 0;
            }
            if (step.spell) {
                // 法术特效步骤：在施法序列的释放点触发目标身上的法术动画
                //（palBattleMagic.js 播放；未加载该插件时跳过）
                if (window.PalBattleMagic) window.PalBattleMagic.playEffect(sprite);
                seq.shift();
                continue;
            }
            if (step.wait) {
                step._t = (step._t || 0) + dtMs;
                if (step._t >= step.wait) {
                    // 连续短停顿只消耗一次本渲染帧的时间。保留超出的毫秒给下一步。
                    if (sprite._palDiscreteMotion) dtMs = step._t - step.wait;
                    seq.shift();
                    continue;
                }
                return; // 等待中
            }
            if (step.frame !== undefined) {
                if (sprite._mainSprite) setActorFrame(sprite, step.frame);
                else setEnemyFrame(sprite, step.frame);
            }
            if (step.snap) {
                sprite.startMove(step.snap[0], step.snap[1], 0);
                sprite.updatePosition();
            }
            if (step.run) step.run();
            if (step.flashTarget) {
                step.flashTarget._palFlashFrom = now();
                step.flashTarget._palFlashUntil = step.flashTarget._palFlashFrom + battleMs();
            }
            if (step.moveAbs) {
                sprite.startMove(step.moveAbs[0], step.moveAbs[1], ticks(step.ms || 0));
            }
            seq.shift();
        }
    }

    PalBattleAnim.isBusy = sprite => !!(sprite._palSeq && sprite._palSeq.length > 0);

    // 全场是否还有动作序列在跑（死亡渐隐等"全局演出"的闸门）。
    // 原版敌人死亡不是在命中帧移除，而是等行动者整套动作打完、
    // PAL_BattlePostActionCheck（fight.c:718）才把尸体撤掉并淡出场景 ——
    // 只查受害者自己的序列会让渐隐从伤害结算那一刻就开始，
    // 数字还没飘敌人就没了（用户反馈"敌人消失之后伤害才出现"）。
    PalBattleAnim.anySequenceBusy = function () {
        const scene = SceneManager._scene;
        const spriteset = scene && scene._spriteset;
        if (!spriteset || !spriteset.battlerSprites) return false;
        const sprites = spriteset.battlerSprites();
        for (let i = 0; i < sprites.length; i++) {
            const sp = sprites[i];
            if (sp._palSeq && sp._palSeq.length > 0) return true;
        }
        return false;
    };

    // 受击提亮色调（近似原版 iColorShift=6 的"同色相 +6 阶亮度"）；控制台可改
    PalBattleAnim.HIT_TONE = [110, 110, 110, 0];

    //=============================================================================
    // 战斗节奏闸：把本工程的演出纳入 BattleManager 的忙判定
    // --------------------------------------------------------------------------
    // RMMZ 原生 isBusy 只认 MZ 自带的动画播放与"位移中"（_movement），认不到
    // 本工程的几类演出，于是上一手伤害的提亮/受击帧还没播完，战斗流程就推进到
    // 下一个行动者开始攻击了。原版 fight.c 由战斗帧逐帧驱动、整场动作严格串行：
    // 前一个动作的挥砍/受击/收招全部播完才轮到下一个。这里照此把下列状态并入忙：
    //   ① 动作序列未跑完（含蓄力/吟唱/收招的纯等待步）
    //   ② 受击提亮未结束（_palFlashUntil，仙术被 palBattleMagic 推迟到特效后）
    //   ③ 受击帧/击退窗口未结束（_palHurtAt 起 6 个战斗帧）
    //   ④ 敌人死亡渐隐未结束（_palDeathAt + opacity）
    // 不含伤害飘字：原版下一名行动者的动作开始时，上一手的数字还在屏上
    // （ShowNum 存活期内允许与后续动作并存），与原版节奏一致。
    //=============================================================================

    Spriteset_Battle.prototype.isPalSequenceBusy = function () {
        const t = now();
        for (const sp of this.battlerSprites()) {
            if (sp._palSeq && sp._palSeq.length > 0) return true; // ①
            const b = sp._battler;
            if (!b) continue;
            if (b._palFlashUntil && t < b._palFlashUntil) return true;
            if (b._palHurtAt && t - b._palHurtAt < 6 * battleMs()) return true;
            if (t < b._palPostMagicUntil) return true;
            // 敌人精灵若先于攻击者更新，收招和启动渐隐之间会隔一个渲染帧。
            if (sp._enemy && b.isDead() && (!sp._palDeathAt || sp.opacity > 0)) return true;
        }
        return false;
    };

    const _battleManagerIsBusy = BattleManager.isBusy;
    BattleManager.isBusy = function () {
        if (_battleManagerIsBusy.call(this)) return true;
        if (this._palSpellRestUntil > now()) return true;
        const ss = this._spriteset;
        if (!ss || !ss.isPalSequenceBusy) return false;
        // 行动阶段且尚有目标未结算：放行结算。伤害必须在挥砍【命中帧】附近结算，
        // 若等攻击者整套序列（含蓄力/收招回程 ≈19 战斗帧）播完才结算，所有以
        // "行动开始起算帧数"校准的命中估算（popupDelay ≈12 帧）会整体顺延到
        // 收招之后 —— 飘字/提亮/死亡渐隐全部后置，表现为"敌人先消失、数字才飘"。
        // 命中表现的绝对时刻由 hitAt()（行动开始时刻 + 帧数估算）锚定，与结算
        // 发生在哪一帧解耦。序列/受击/渐隐忙闲只用于"回合阶段"卡下一个行动者
        // 出手（fight.c 整场严格串行：前一手收招完毕才轮到下一个）。
        // 飞龙探云手没有 FIRE 特效。等探手归位才结算，免得偷取提示先于动作。
        if (this._phase === "action" && this._targets && this._targets.length > 0 &&
            !this._action?._palWaitForSteal) return false;
        return ss.isPalSequenceBusy();
    };

    //=============================================================================
    // 出手前重验目标（fight.c 3249-3507 PAL_BattlePlayerValidateAction）
    // --------------------------------------------------------------------------
    // 原版在【每个我方动作执行前】重新校验记录的目标槽。凡是对敌动作
    // （普攻 / 对敌仙术 / 合体技 / 投掷道具）都走同一条兜底：
    //
    //   if (fToEnemy && sTarget >= 0 && rgEnemy[sTarget].wObjectID == 0)  // 阵亡即清槽
    //       sTarget = PAL_BattleSelectAutoTargetFrom(sTarget);            // 改选活口
    //
    // 全体动作（magic.wFlags & ApplyToAll / 武器 rgwAttackAll）目标位固定 -1，
    // 交给 makeTargets 铺开，不在这里改。敌方不适用：原版敌方是在
    // PAL_BattleEnemyPerformAction 里当场调 PAL_BattleEnemySelectTargetIndex()
    // 随机挑活口（fight.c 4520-4545），本工程对应 _targetIndex = -1 → randomTarget()。
    //
    // ⚠ 这里此前只覆盖普攻，且读的是 this._action —— MZ 的 _action 是在
    //   startAction() 函数体内部才赋值的，包装器里拿到的是【上一个动作】，
    //   条件恒假等于没生效。现在统一取 subject.currentAction()，并把投掷/仙术纳入。
    //=============================================================================

    // 单体对敌动作：普攻（非全体攻击武器）/ 对敌仙术（含合体技）/ 单体投掷
    const isSingleEnemyAction = function (subject, action) {
        if (!action || !action.item || !action.item()) return false;
        if (!action.isForOpponent || !action.isForOpponent()) return false;
        if (action.needsSelection && !action.needsSelection()) return false;   // 全体
        if (action.isAttack && action.isAttack() && PalBattleAnim.isAttackAll(subject)) return false;
        return true;
    };

    // 目标槽已阵亡/为空 → 按原版顺序改选活口。返回是否改过。
    PalBattleAnim.validateTarget = function (subject, action) {
        if (!subject || !subject.isActor || !subject.isActor()) return false;
        if (!isSingleEnemyAction(subject, action)) return false;
        const troop = $gameTroop.members();
        const cur = troop[action._targetIndex];
        if (cur && cur.isAlive()) return false;                // 目标还活着，不动
        const idx = PalBattleCore.selectAutoTargetFrom(action._targetIndex);
        if (idx < 0) return false;                             // 全场无活口：胜负判定在等收尾
        action.setTarget(idx);
        return true;
    };

    const _startActionValidate = BattleManager.startAction;
    BattleManager.startAction = function () {
        const subject = this._subject;
        const action = subject && subject.currentAction ? subject.currentAction() : null;
        PalBattleAnim.validateTarget(subject, action);
        _startActionValidate.call(this);
    };

    //=============================================================================
    // 动作序列构建（对照 fight.c）
    //=============================================================================

    // 敌人普攻（fight.c 4987-5130）
    // 攻击者驱动受击方，避免两个精灵分别计时，或因为更新顺序不同差一帧。
    function snap(sp, x, y) {
        if (!sp) return;
        sp.startMove(x, y, 0);
        sp.updatePosition();
    }

    function pose(sp, frame) {
        if (!sp) return;
        sp._palResponseFrame = frame;
        if (frame != null) setActorFrame(sp, frame);
        else sp.updateFrame();
    }

    function highlight(sp, on) {
        if (!sp) return;
        if (sp._battler) sp._battler._palFlashUntil = 0;
        sp._palFlashing = on;
        sp.setColorTone(on ? PalBattleAnim.HIT_TONE : [0, 0, 0, 0]);
    }

    // fight.c 4932–5147。第二次行动是独立队列槽，不能在一次行动中再复制一轮。
    PalBattleAnim.buildEnemyAttack = function (sprite, meta, ts) {
        const action = sprite._palCastAction;
        const enemy = sprite._enemy;
        const target = ts?._actor;
        const m = action._palEnemyMotion;
        const se = window.PalBattleSe;
        const { coverer, blocked } = m.defense;
        const cs = coverer && PalBattleAnim.spriteOf(coverer);
        const ex = ts ? ts.x - 44 * 3 - sprite._homeX : 0;
        const ey = ts ? ts.y - 16 * 3 - sprite._homeY : 0;
        const startX = ts?._offsetX || 0, startY = ts?._offsetY || 0;
        const cx = cs ? ts.x - PAL98_COVER.offset[0] * 3 - cs._homeX : 0;
        const cy = cs ? ts.y - PAL98_COVER.offset[1] * 3 - cs._homeY : 0;
        const ms = battleMs();
        const steps = [{ run: () => se?.play(se.attackStart(enemy, action)) }];
        for (let i = 0; i < meta.magic; i++) {
            steps.push({ frame: meta.idle + i }, { wait: 2 * ms });
        }
        for (let i = 1; i <= 3 - meta.magic; i++) {
            steps.push({ snap: [-6 * i, -3 * i] }, { wait: ms });
        }
        steps.push({ run: () => se?.play(se.enemy(enemy, "act")) }, { wait: ms },
            { snap: [ex, ey], run() {
                if (cs) {
                    pose(cs, AF.GUARD);
                    snap(cs, cx, cy);
                } else if (blocked) pose(ts, AF.GUARD);
            } });
        if (meta.attack === 0) {
            steps.push({ frame: meta.idle - 1 }, { wait: 2 * ms });
        } else {
            for (let i = 0; i <= meta.attack; i++) {
                steps.push({ frame: meta.idle + meta.magic + i - 1 }, { wait: meta.actWait * ms });
            }
        }
        steps.push({ impact: m }, { run() {
            if (!coverer && !blocked) {
                pose(ts, AF.HURT);
                highlight(ts, true);
            }
            se?.play(coverer || blocked ? se.actor(coverer || target, "coverSound") : se.enemy(enemy, "call"));
        } }, { wait: ms }, { run() {
            highlight(ts, false);
            if (cs) {
                snap(sprite, ex + PAL98_COVER.enemyRecoil[0] * 3, ey + PAL98_COVER.enemyRecoil[1] * 3);
                snap(cs, cx + 12, cy + 6);
            } else snap(ts, startX + 24, startY + 12);
        } }, { wait: ms }, { run() {
            if (target?.hp === 0) se?.play(se.actor(target, "deathSound"));
            if (!cs) snap(ts, startX + 30, startY + 15);
        } }, { wait: 3 * ms }, { snap: [0, 0], frame: 0 }, { wait: ms },
        { run() {
            pose(ts, null);
            m.freeze = false;
            sprite._palIdleT = 0;
        } }, { wait: 5 * ms }, { run() {
            snap(ts, startX, startY);
            if (cs) {
                snap(cs, 0, 0);
                pose(cs, null);
            }
            if (target && !coverer && !blocked) PalBattleCore.applyEquivItem(action, target);
        } });
        return steps;
    };

    // 敌人混乱时只取三次中点，接三帧打击特效、PostMagicAnim、停五帧再归位。
    function enemyMateAttack(sprite, ts, motion) {
        const steps = [];
        const ms = battleMs();
        // 原版 pos 不含绘制时的混乱抖动。每步先在 320 坐标系做整数除法。
        const tx = ts._homeX + ts._offsetX, ty = ts._homeY + ts._offsetY;
        let x = sprite._homeX, y = sprite._homeY;
        for (let i = 0; i < 3; i++) {
            x = Math.floor((x + tx) / 6) * 3;
            y = Math.floor((y + ty) / 6) * 3;
            steps.push({ snap: [x - sprite._homeX, y - sprite._homeY] }, { wait: ms });
        }
        const names = PalBattleAnim.mateHitImages;
        if (Array.isArray(names) && names.length === 3 && names.every(Boolean)) {
            // fight.c 4612–4633。高度取受击者第 0 帧，三张图中心落点保持不变。
            const first = ImageManager.loadSvEnemy(ts._enemy.battlerName());
            const frames = names.map(name => ImageManager.loadAnimation(name));
            const center = Math.floor((x + tx) / 6) * 3;
            steps.push({ until: () => first.isReady() && frames.every(b => b.isReady()) });
            for (const bitmap of frames) {
                steps.push({ run() {
                    if (!sprite.parent) return;
                    let fx = sprite._palMateHit;
                    if (!fx) {
                        fx = sprite._palMateHit = new Sprite();
                        fx.scale.set(3);
                        fx.zIndex = window.PalBattleMagic?.fxZ ?? 9000;
                        sprite.parent.addChild(fx);
                    }
                    fx.bitmap = bitmap;
                    // 原版奇数宽度向下取整，直接使用 0.5 锚点会产生半像素。
                    fx.x = center - Math.floor(bitmap.width / 2) * 3;
                    fx.y = ty + (10 - Math.floor(first.height / 3) - bitmap.height) * 3;
                } }, { wait: ms });
            }
            steps.push({ run: () => clearMateHit(sprite) });
        } else {
            steps.push({ wait: 3 * ms });
        }
        steps.push({ impact: motion }, { wait: 9 * ms }, { snap: [0, 0] }, { wait: 2 * ms });
        return steps;
    }

    // 本次施法的特效时序（取自 palBattleMagic 的同一张仙术表）
    //   fireDelay : 特效播到第几帧，施法者才切释放动作（fight.c 2932-2938）
    //   frameMs   : 特效每帧时长 (wSpeed+5)*10（fight.c 2729）
    //   duration  : 特效总时长 l*frameMs（fight.c 2661-2664）
    PalBattleAnim.spellTiming = function (sprite) {
        const M = window.PalBattleMagic;
        const act = sprite && sprite._palCastAction;
        const item = act && act.item ? act.item() : null;
        const meta = item && window.PalBattleCore ? PalBattleCore.parseMeta(item) : null;
        if (!M || !meta) return { fireDelay: 0, frameMs: 40, duration: 0 };
        return {
            mid: meta.mid,
            fireDelay: M.fireDelay(meta),
            frameMs: M.frameMs(meta),
            duration: M.effectDuration(meta)
        };
    };

    // 敌人施法（fight.c 4690-4717 前摇 + 2847-3069 特效）
    // ⚠ 释放动作（攻击帧区）与特效的相对关系由该仙术的 wFireDelay 决定，两条分支不同：
    //   fireDelay == 0 → 攻击帧区整段在特效【之前】播完（fight.c 4709-4717），
    //                    特效期间敌人停在攻击动作末帧；
    //   fireDelay >  0 → 特效先起，播到第 fireDelay 帧敌人才开始播攻击帧区，
    //                    两者并行；帧号 = idle+magic+(i-fireDelay)（fight.c 2932-2938）。
    //                    这就是"先吟唱、等法术打到身上才变形挥招"的观感来源。
    //   旧实现一律按 fireDelay==0 且把攻击帧区放在特效之后，
    //   → fireDelay>0 的仙术（mid 10/21/23/30/45/55/58/70…）释放动作早了 fireDelay 帧。
    PalBattleAnim.buildEnemyMagic = function (sprite, meta) {
        const action = sprite._palCastAction;
        const m = action._palEnemyMotion;
        const enemy = sprite._enemy;
        const se = window.PalBattleSe;
        const tm = PalBattleAnim.spellTiming(sprite);
        const ms = battleMs();
        const steps = [
            { snap: [36, 18] }, { wait: ms }, { snap: [48, 24] }, { wait: ms },
            { run: () => se?.play(se.enemy(enemy, "mag")) }
        ];
        for (let i = 0; i < meta.magic; i++) {
            steps.push({ frame: meta.idle + i }, { wait: meta.actWait * ms });
        }
        if (!meta.magic) steps.push({ wait: ms });
        if (!tm.fireDelay) {
            for (let i = 0; i <= meta.attack; i++) {
                steps.push({ frame: meta.idle + meta.magic + i - 1 }, { wait: meta.actWait * ms });
            }
        }
        const victims = [...new Set(enemy._palTargets.filter(t => t?.isActor()))];
        const single = (window.PalBattleMagic?.magicEntry({ mid: tm.mid })?.[1] ?? 0) === 0;
        steps.push({ run() {
            m.guards = new Map();
            m.hp = new Map();
            for (const a of victims) {
                m.hp.set(a, a.hp);
                const guard = PalBattleCore.rollMagicAutoDefend(a);
                m.guards.set(a, guard);
                if (guard) pose(PalBattleAnim.spriteOf(a), AF.GUARD);
            }
        } }, { spell: true }, { impact: m });
        // fight.c 4850–4909。单体即使状态未命中也摆受击帧，群体只动 HP 改变者。
        const hit = [];
        steps.push({ run() {
            for (const a of victims) {
                const sp = PalBattleAnim.spriteOf(a);
                if (a.hp === 0 && m.hp.get(a) > 0 && PalBattleCore.signedBase(PalBattleCore.parseMeta(action.item())) > 0) {
                    se?.play(se.actor(a, "deathSound"));
                }
                if (sp && (single || m.hp.get(a) !== a.hp)) {
                    hit.push(sp);
                    pose(sp, AF.HURT);
                    highlight(sp, true);
                }
            }
        } }, { wait: ms });
        for (let i = 1; i < 5; i++) {
            steps.push({ run() {
                for (const sp of hit) {
                    snap(sp, sp._offsetX + (8 >> i) * 3, sp._offsetY + (4 >> i) * 3);
                    if (i === 3) highlight(sp, false);
                }
            } }, { wait: ms });
        }
        steps.push({ frame: 0, snap: [0, 0] }, { wait: ms }, { run() {
            sprite._palIdleT = 0;
            m.freeze = false;
            for (const a of victims) {
                const sp = PalBattleAnim.spriteOf(a);
                snap(sp, 0, 0);
                pose(sp, null);
            }
        } });
        return steps;
    };

    // fight.c 2076–2220 直接写坐标，只有第一次出手有 4 帧准备动作。
    PalBattleAnim.buildActorAttack = function (sprite, targetSprite, multiTarget, round = 0, repeats = 1) {
        const steps = round ? [] : [{ frame: AF.PREP }, { wait: 4 * battleMs() }];
        const actor = sprite?._actor;
        const enemy = targetSprite?._enemy;
        const slot = enemy?._palSlot ?? enemy?.index() ?? 0;
        const dist = !multiTarget && slot >= 3 ? (slot - (actor?.index() ?? 0)) * 8 : 0;
        const dualAll = multiTarget && repeats > 1;
        let x = 0, y = 0;
        if (dualAll) {
            x = round ? -60 : -24;
            y = round ? -36 : -12;
        } else if (multiTarget || targetSprite) {
            x = (multiTarget ? 450 : targetSprite.x) + (64 - dist) * 3 - sprite._homeX;
            y = (multiTarget ? 300 : targetSprite.y) + (20 + dist) * 3 - sprite._homeY;
        }
        // 上一刀击退后的目标位置要到整套攻击结束才复原。
        if (!multiTarget && round) { x -= 18 * round; y -= 9 * round; }
        const victims = multiTarget
            ? [...new Set(actor?._palTargets || [])].map(PalBattleAnim.spriteOf).filter(Boolean)
            : targetSprite ? [targetSprite] : [];
        const ms = battleMs();
        const action = sprite._palCastAction;
        steps.push({frame: AF.ATK1, snap: [x,y], run() {
            window.PalBattleSe?.shout(actor, action, round);
        }}, {wait: 2 * ms});
        if (!dualAll) { x -= 30; y -= 6; }
        steps.push({snap: [x,y]}, {wait: ms}, {frame: AF.ATK2, run: () => window.PalBattleSe?.weapon(actor)},
            {wait: ms}, {run: () => victims.forEach(sp => highlight(sp, true))},
            {wait: ms}, {snap: [x+6,y+3]}, {wait: ms});
        // fight.c 2222–2261。单攻 X/Y 累加，全攻只改 X。
        for (const dx of [-8, 4, -2]) {
            steps.push({run() {
                for (const sp of victims) {
                    if (dx === -8) highlight(sp, false);
                    snap(sp, sp._offsetX + dx * 3, sp._offsetY + (multiTarget ? 0 : dx * 1.5));
                }
            }}, {wait: ms});
        }
        if (multiTarget) steps.push({wait: 4 * ms});
        if (round + 1 === repeats) {
            steps.push({frame: AF.IDLE, snap: [0,0], run: () => victims.forEach(sp => snap(sp, 0, 0))},
                {wait: 3 * ms});
        }
        return steps;
    };

    // 当前行动的攻击次数（玄冥宝刀等：特征码34 攻击次数+ / kStatusDualAttack → 打 2 轮）
    PalBattleAnim.attackRepeats = function (actor) {
        const action = BattleManager._action;
        if (action && actor && action.subject && action.subject() === actor &&
            action.isAttack && action.isAttack() && action.numRepeats) {
            return Math.max(1, Math.min(2, Math.floor(action.numRepeats())));
        }
        return 1;
    };

    PalBattleAnim.runActorAttack = function (actor, sprite) {
        // 普攻的命中/闪烁要跟【挥砍序列】对齐，而不是跟行动开场对齐。
        // 行动开场到 Window_BattleLog 真正调用 performAction 之间会经过
        // performActionStart / waitForMovement 等日志步；帧率越低这段延迟越大。
        // 旧逻辑用开场时刻 + 固定 7 帧估算，慢帧时估算命中早已过去，敌人的
        // 受击提亮窗口在 performDamage 之前就结束了 —— 表现为闪白时有时无/卡顿。
        actor._palAttackStartAt = performance.now();
        if (sprite) sprite._palAttackStartAt = actor._palAttackStartAt;
        const targets = [...new Set((actor._palTargets || []).filter(Boolean))];
        const multi = PalBattleAnim.isAttackAll(actor) || targets.length > 1;
        const tSprite = multi ? null : PalBattleAnim.spriteOf(targets[0]);
        const repeats = PalBattleAnim.attackRepeats(actor);
        const steps = [];
        for (let t = 0; t < repeats; t++) {
            steps.push(...PalBattleAnim.buildActorAttack(sprite, tSprite, multi, t, repeats));
        }
        PalBattleAnim.runSeq(sprite, steps);
    };

    // 飞龙探云手（fight.c 5218-5250）：切专用帧，五步探取，停三帧再归位。
    function buildStealSteps(sprite, target) {
        const enemy = target._enemy;
        const offset = ((enemy._palSlot ?? enemy.index()) - sprite._actor.index()) * 8;
        let x = target.x + (64 - offset) * 3 - sprite._homeX;
        let y = target.y + (22 + offset) * 3 - sprite._homeY;
        const steps = [{ frame: AF.STEAL, snap: [x, y] }, { wait: battleMs() }];
        for (let i = 0; i < 5; i++) {
            x -= (8 + i) * 3;
            y -= 12;
            steps.push({ snap: [x, y], flashTarget: i === 4 ? enemy : null }, { wait: battleMs() });
        }
        steps.push({ snap: [x - 3, y] }, { wait: 3 * battleMs() },
                   { frame: AF.IDLE, snap: [0, 0] }, { wait: battleMs() });
        return steps;
    }

    // 我方施法（fight.c 2338-2445 吟唱 + 2609-2844 释放）：{ spell:true } 为释放点
    // ⚠ 释放姿势（帧6）的保持时长 = 【特效时长】，不是固定值：
    //   98 版在 OffMagicAnim 开头就切帧6（fight.c 2654-2657），之后整个特效循环
    //   （i=0..l-1）里施法者都不再变帧，特效播多久就保持多久；特效结束后才轮到
    //   伤害数字与收招。旧实现固定 20 战斗帧（800ms），长特效（雪妖 6.7s、火神 4.3s）
    //   会出现"人已经收招归位了，特效还在打" —— 正是"下一人都动了、动画没播完"的观感。
    PalBattleAnim.buildActorMagic = function (sprite) {
        const tm = sprite ? PalBattleAnim.spellTiming(sprite) : null;
        const hold = tm && tm.duration > 0 ? tm.duration : 4 * battleMs();
        const steps = [];
        // 每步都在前一步的基础上扣坐标，Y 按 C 的整数除法逐步取整。
        const actor = sprite?._actor;
        const summon = tm && window.PalBattleMagic?.magicEntry({mid: tm.mid})?.[1] === 9;
        const ms = battleMs();
        let x = 0, y = 0;
        for (let i = 4; i > 0; i--) {
            x -= i * 3;
            y -= Math.floor(i / 2) * 3;
            steps.push({snap: [x, y]}, {wait: ms});
        }
        steps.push({wait: 2 * ms}, {frame: AF.CHANT, run() {
            const se = window.PalBattleSe;
            if (!summon) se?.play(se.actor(actor, "magicSound"));
        }}, {wait: (summon ? 1 : 11) * ms});
        // PreMagicAnim 末尾停一帧。常规攻防仙术在切换释放姿势后再停一帧。
        if (!summon && tm?.duration) steps.push({frame: AF.CAST}, {wait: ms});
        steps.push({ spell: true });
        if (tm?.mid === 98 && ["1", "22"].includes(PalBattleAnim.actorFrameBase(sprite._actor))) {
            const target = PalBattleAnim.spriteOf(sprite._actor._palTargets?.[0]);
            if (target?._enemy) {
                sprite._palCastAction._palWaitForSteal = true;
                return steps.concat(buildStealSteps(sprite, target));
            }
        }
        steps.push(
            { frame: AF.CAST }, { wait: hold },             // 释放（帧6，保持到特效播完）
            { snap: [0, 0] }
        );
        return steps;
    };

    // 我用物品（fight.c 2289-2335）
    PalBattleAnim.buildActorItem = function (sprite) {
        const action = sprite?._palCastAction;
        if (action && !action._palThrow && sprite._actor._palTargets?.length) {
            const motion = action._palItemMotion = {};
            const targets = action.isForAll() ? $gameParty.battleMembers() : sprite._actor._palTargets;
            return [
                { wait: 4 * battleMs() },
                { frame: AF.CHANT, snap: [-45, -21], run() {
                    window.PalBattleSe?.play(28);
                    window.PalBattleMagic?.startRamp(targets, "item");
                } },
                { wait: 13 * battleMs() },
                { impact: motion },
                { until: () => $gameTroop._palHideOpacity == null },
                { frame: AF.IDLE, snap: [0, 0] }, { wait: 8 * battleMs() }
            ];
        }
        return [
            { wait: 4 * battleMs() },
            { frame: AF.CHANT, moveAbs: [-45, -21], ms: battleMs() },
            { wait: 12 * battleMs() },
            { moveAbs: [0, 0], ms: 4 * battleMs() }
        ];
    };

    //=============================================================================
    // Sprite_Enemy：待机循环 / 异常冻结 / 死亡即消失 / 受击提亮
    //=============================================================================

    const _Sprite_Enemy_update = Sprite_Enemy.prototype.update;
    Sprite_Enemy.prototype.update = function () {
        const t = now();
        const dt = this._palLastT ? t - this._palLastT : 16.7;
        this._palLastT = t;
        this._palLastDt = dt;
        _Sprite_Enemy_update.call(this);
        updateSeq(this, dt);
        const b = this._enemy;
        const dead = !!(b && b.isDead && b.isDead());
        // 死亡表现（原地渐隐）启动条件对齐原版 PostActionCheck：等全场动作序列
        // 与法术特效全部播完再开始（原版在行动收尾才撤走尸体，数字已飘了大半）。
        // 此前只查受害者自己的序列（受害者没在演动作 → 恒不忙），渐隐从伤害
        // 结算帧就开始，数字还没出敌人就没了。
        const deathFading = dead && !(t < b._palPostMagicUntil) && !PalBattleAnim.anySequenceBusy() &&
            !(window.PalBattleMagic && PalBattleMagic.isEffectPlaying());
        // 受击提亮（原版 iColorShift=6，fight.c 2201-2227/5080-5088）。注意原版
        // 不是闪红：调色板低 4 位 +6 = 同一色相内提亮 6 阶（palcommon.c RLEBlitWith
        // ColorShift：b = (pixel & 0x0F) + shift，越界钳制）。这里用加性色调近似，
        // 可调：控制台 PalBattleAnim.HIT_TONE = [r, g, b, gray]。
        // _palFlashFrom 支持把闪显推迟到未来时刻（仙术伤害在法术动画播完后才提亮，
        // palBattleMagic 会改写这两个时间戳）
        if (b && b._palFlashUntil && !deathFading) {
            if (t >= (b._palFlashFrom || 0) && t < b._palFlashUntil) {
                if (!this._palFlashing) {
                    this._palFlashing = true;
                    this.setColorTone(PalBattleAnim.HIT_TONE);
                }
            } else if (this._palFlashing) {
                this._palFlashing = false;
                this.setColorTone([0, 0, 0, 0]);
            }
        }
        // 敌人死亡（用户对照原版确认）：不变黑。受击/攻击等动作序列播完后
        // 收招后才播死亡音并按 FadeScene 的时长原地消失。
        // 直接驱动 opacity/colorTone（在 updatePosition 之后执行，当帧立即生效；
        // 不依赖 collapse 效果链，中毒死亡等未请求 effect 的路径也能播）。
        if (dead) {
            if (deathFading) {
                this._palFlashing = false;
                if (!this._palDeathAt) {
                    this._palDeathAt = t;
                    const se = window.PalBattleSe;
                    se?.play(se.enemy(b, "die"));
                }
                const e = t - this._palDeathAt;
                const k = Math.min(1, e / PalBattleAnim.fadeMs());
                this.opacity = k < 1 ? Math.max(1, Math.round(255 * (1 - k))) : 0;
                if (!this._palDeathToneReset) {
                    this._palDeathToneReset = true;
                    this.setColorTone([0, 0, 0, 0]); // 清掉残留的受击提亮色调
                }
            }
        } else if (this._palDeathAt) {
            this._palDeathAt = 0;
            this._palDeathToneReset = false;
            this.opacity = 255;
            this.setColorTone([0, 0, 0, 0]);
            this.y = this._homeY + this._offsetY;
        }
    };

    Sprite_Enemy.prototype.updateBitmap = function () {
        // 帧完全由 updateFrame 管理
    };

    Sprite_Enemy.prototype.updateFrame = function () {
        Sprite_Battler.prototype.updateFrame.call(this);
        const b = this._enemy;
        if (!b || !b.battlerName) return;
        if (!this._palBase) {
            this._palBase = frameBase(b.battlerName());
            const meta = b.enemy && b.enemy() ? enemyAnimMeta(b) : null;
            this._palMaxFrame = meta ? meta.pngs - 1 : 0;
            // 末帧可能只停 40ms。首次入场和变身时预取这一组，避免挥击时才发起加载。
            if (this._palBase) {
                for (let n = 1; n <= this._palMaxFrame + 1; n++) {
                    ImageManager.loadSvEnemy(this._palBase + "-" + n);
                }
            }
        }
        if (!this._palBase) return; // 非 PAL 命名敌人：保持默认图
        const meta = enemyAnimMeta(b);
        if (!meta) return;
        if (PalBattleAnim.isBusy(this)) return; // 动作序列控制中
        if (b.isDead()) return;
        if (BattleManager._phase === "action" && BattleManager._action?._palEnemyMotion?.freeze) return;
        // 睡眠/定身：固定第 0 帧
        for (const id of SLEEP_STATES) if (b.isStateAffected(id)) return setEnemyFrame(this, 0);
        for (const id of PARA_STATES) if (b.isStateAffected(id)) return setEnemyFrame(this, 0);
        // 待机循环：每 idleSpeed 个战斗帧推进一帧
        this._palIdleT = (this._palIdleT || 0) + (this._palLastDt || 16.7);
        const frame = Math.floor(this._palIdleT / (meta.idleSpeed * battleMs())) % meta.idle;
        setEnemyFrame(this, frame);
    };

    // 帧图加载失败告警（排查隐形敌人）
    const _palSetEnemyFrame = setEnemyFrame;
    setEnemyFrame = function (sprite, idx) {
        _palSetEnemyFrame(sprite, idx);
        if (sprite.bitmap && sprite.bitmap.isError && sprite.bitmap.isError() && !sprite._palErrReported) {
            sprite._palErrReported = true;
            console.warn("[palBattleAnim] 敌人帧图加载失败: img/sv_enemies/" + sprite._palFrameFile + ".png");
        }
    };
    PalBattleAnim.setEnemyFrame = setEnemyFrame;

    // 敌人死亡的视觉表现由上方 Sprite_Enemy.update 直驱（半透明升天渐隐）。
    // 这里把 MZ 原版 collapse 效果（blendMode=1 乘法渐隐）整体禁用，避免与我方
    // 的 y/opacity 驱动互相覆盖；效果链本身保留（_effectDuration 倒数归零后自动清除）。
    Sprite_Enemy.prototype.startCollapse = function () {};
    Sprite_Enemy.prototype.updateCollapse = function () {};

    //=============================================================================
    // Sprite_Actor：状态帧 / 受击击退 / 胜利姿势
    //=============================================================================

    // PAL98 没有 MZ 的头顶大状态动画（States.png 里的 Zzz / 爱心等）。
    // 原版的状态只通过动作帧（眠/濒死帧1、倒地帧2、防御帧3）、头像染色、
    // 状态字三者表现。这里保留一个空的 _stateSprite 以满足 MZ 的 setup 调用。
    Sprite_Actor.prototype.createStateSprite = function () {
        this._stateSprite = new Sprite();
        this._stateSprite.setup = function () {};
        this.addChild(this._stateSprite);
    };

    const _Sprite_Actor_update = Sprite_Actor.prototype.update;
    Sprite_Actor.prototype.update = function () {
        const t = now();
        this._palDt = this._palPrevT ? t - this._palPrevT : 16.7;
        this._palPrevT = t;
        _Sprite_Actor_update.call(this);
        updateSeq(this, this._palDt);
        const a = this._actor;
        // 受击提亮（原版 iColorShift=6，仅 1 战斗帧：fight.c 5080-5088；
        // 仙术伤害由 palBattleMagic 把 _palFlashFrom/Until 推迟到特效播完）
        if (a && a._palFlashUntil) {
            const flashing = t >= (a._palFlashFrom || 0) && t < a._palFlashUntil;
            if (flashing && !this._palFlashing) {
                this._palFlashing = true;
                this.setColorTone(PalBattleAnim.HIT_TONE);
            } else if (!flashing && this._palFlashing) {
                this._palFlashing = false;
                this.setColorTone([0, 0, 0, 0]);
            }
        }
        // 受击 / 自动格挡 后退一步（fight.c 5097-5112：(+8,+4) 再 (+2,+1) PAL 单位）
        // 原版两种情形位移完全相同：都是 (+10,+5) PAL = (+30,+15) px，随后归位。
        if (a && a._palHurtAt && t >= a._palHurtAt && this._palHurtStamp !== a._palHurtAt && a.hp > 0 && !a.isDead()) {
            this._palHurtStamp = a._palHurtAt;
            if (a._palMateHitAt !== a._palHurtAt) {
                this.startMove(PAL98_ANIM.stepBack[0], PAL98_ANIM.stepBack[1], PAL98_ANIM.stepBackFrames);
                this._palHurtReturnAt = t + PAL98_ANIM.stepBackHoldMs;
            }
        }
        if (this._palHurtReturnAt && t > this._palHurtReturnAt && !PalBattleAnim.isBusy(this)) {
            this.startMove(0, 0, PAL98_ANIM.returnFrames);
            this._palHurtReturnAt = 0;
        }
        // 自动格挡（Miss/闪避）：摆防御姿势帧3 + 同样后退一步（fight.c 5023-5027 / 5097-5112）
        if (a && a._palDodgeAt && this._palDodgeStamp !== a._palDodgeAt && a.hp > 0 && !a.isDead()) {
            this._palDodgeStamp = a._palDodgeAt;
            this.startMove(PAL98_ANIM.stepBack[0], PAL98_ANIM.stepBack[1], PAL98_ANIM.stepBackFrames);
            this._palDodgeReturnAt = t + PAL98_ANIM.stepBackHoldMs;
        }
        if (this._palDodgeReturnAt && t > this._palDodgeReturnAt && !PalBattleAnim.isBusy(this)) {
            this.startMove(0, 0, PAL98_ANIM.returnFrames);
            this._palDodgeReturnAt = 0;
        }
    };

    // 项目里 img/sv_actors/ 下的文件【全部】是 PAL 帧组格式（<组>-<帧>.png，如 3-1.png），
    // 不存在 MZ 默认的 SV 立绘。所以"非 PAL 角色回退 MZ 原逻辑"这条分支只会去
    // loadSvActor("Actor1_2") → 404；而 MZ 的 ResourceHandler 一旦失败就调
    // Graphics.printError 弹出 "Failed to load" 错误层，把整个游戏画面挡住。
    // 默认关掉这条回退：立绘留空 + 控制台一条 warn。
    // 哪天真要做 MZ SV 立绘，把开关打开（同时把 battlerName 改成真实存在的文件名）。
    const FALLBACK_SV_ACTOR = false;

    Sprite_Actor.prototype.updateBitmap = function () {
        // 帧完全由 updateFrame 管理（PAL 角色）；非 PAL 角色按上面的开关决定是否回退
        if (this._actor && !frameBase(this._actor.battlerName())) {
            if (!FALLBACK_SV_ACTOR) {
                const name = this._actor.battlerName();
                if (name && this._warnedSvName !== name) {
                    this._warnedSvName = name;
                    console.warn("[palBattleAnim] 角色 " + this._actor.actorId() +
                        "（" + this._actor.name() + "）battlerName=" + name +
                        " 不是 PAL 帧组格式（应形如 3-1），项目也没有 MZ SV 立绘 → " +
                        "战斗中该角色立绘为空。请到 Actors.json 把 battlerName 配成 PAL 帧组。");
                }
                return;
            }
            Sprite_Battler.prototype.updateBitmap.call(this);
            const name = this._actor.battlerName();
            if (this._battlerName !== name) {
                this._battlerName = name;
                this._mainSprite.bitmap = ImageManager.loadSvActor(name);
                this._mainSprite.bitmap.addLoadListener(() => {
                    this._mainSprite.setFrame(0, 0, this._mainSprite.bitmap.width, this._mainSprite.bitmap.height);
                });
            }
        }
    };

    Sprite_Actor.prototype.updateFrame = function () {
        Sprite_Battler.prototype.updateFrame.call(this);
        const a = this._actor;
        if (!a || !a.battlerName) return;
        if (!frameBase(a.battlerName())) {
            // 非 PAL 角色：整图显示
            if (this._mainSprite.bitmap && this._mainSprite.bitmap.isReady()) {
                this._mainSprite.setFrame(0, 0, this._mainSprite.bitmap.width, this._mainSprite.bitmap.height);
            }
            return;
        }
        if (PalBattleAnim.isBusy(this)) return; // 动作序列控制中
        if (this._palResponseFrame != null) return setActorFrame(this, this._palResponseFrame);
        if (a._palMateHitAt && now() < a._palMateHitAt + 6 * battleMs()) return;
        const t = now();
        let f = AF.IDLE;
        if (a.isPalPuppet?.()) {
            f = AF.IDLE;
        } else if (a.isDead()) {
            // 倒地时机：击杀伤害在命中时刻（与伤害数字同时）才倒地 ——
            // performDamage 里记下 _palDeathAt = hitAt()（命中帧绝对时刻）。
            // 之前用"全局特效播放中就摆 IDLE"的做法，会让尸体在【任何人】放仙术
            // 特效期间反复站起来、特效结束再倒下（用户反馈"死掉的角色还会站起来"）。
            const deathAt = a._palDeathAt || 0;
            if (t >= deathAt) {
                f = AF.DEAD;
            } else {
                // 命中时刻前保持受击姿势（先挨打、再倒地，与伤害数字同帧）
                f = (a._palHurtAt && t >= a._palHurtAt && t - a._palHurtAt < 6 * battleMs())
                    ? AF.HURT : AF.IDLE;
            }
        // 瞬间姿势优先于虚弱/昏睡常态帧（fight.c：命中当帧无条件
        // wCurrentFrame = 3（格挡，5023-5027）或 4（受击，5054），虚弱帧1也被覆盖；
        // 命中序列结束后才按 死亡→帧2 / 濒死→帧1 / 原帧 恢复，5108-5116）。
        // 眠/乱/定不会走到这里：canAutoDefend 已排除（fight.c 4975-4985）。
        } else if (a._palDodgeAt && t >= a._palDodgeAt && t - a._palDodgeAt < PAL98_ANIM.blockPoseMs) {
            f = AF.GUARD; // 自动格挡姿势（fight.c 5023-5027：wCurrentFrame = 3）
        } else if (a._palMagGuardAt && t >= a._palMagGuardAt &&
            t - a._palMagGuardAt < PAL98_ANIM.magicGuardMs) {
            // 挨敌方仙术时的「自动防御」（fight.c 4719-4757：满足条件者 wCurrentFrame = 3）。
            // 只摆姿势、不位移 —— 原版这一支没有 pos 变化（位移只在受击 5097-5112）。
            f = AF.GUARD;
        } else if (a._palHurtAt && t >= a._palHurtAt && t - a._palHurtAt < 6 * battleMs()) {
            f = AF.HURT; // 受击帧4（fight.c 5054）
        } else if (SLEEP_STATES.some(id => a.isStateAffected(id)) ||
            a.hp < Math.min(100, Math.floor(a.mhp / 5))) {
            f = AF.SLEEP; // 昏睡 / 濒死（HP < min(100, maxHP/5)，fight.c 47-48）
        } else if (a.isStateAffected(GUARD_STATE_ID)) {
            f = AF.GUARD;
        }
        setActorFrame(this, f);
    };

    //=============================================================================
    // Game_Actor / Game_Enemy：动作分发
    //=============================================================================

    Game_Actor.prototype.performAction = function (action) {
        Game_Battler.prototype.performAction.call(this, action);
        // 每次动作重新记录挥砍序列起点；非普攻动作清空，避免 hitAt() 用到旧值。
        this._palAttackStartAt = 0;
        if (!frameBase(this.battlerName())) return; // 客串角色保持默认
        const sprite = PalBattleAnim.spriteOf(this);
        if (!sprite) return;
        // 把本次动作绑到【施法者自己的精灵】上。
        // BattleManager._action 是全局的，CTB 下多名角色可能同时处于行动中，
        // 后者的 _action 会覆盖前者 —— 于是后一位施法者放的是前一位的法术特效
        // （症状：赵灵儿对敌放回梦、林月如对自己放凝神归元，林月如却放回梦）。
        sprite._palCastAction = action;
        if (action.isAttack()) {
            action._palShoutScheduled = true;
            PalBattleAnim.runActorAttack(this, sprite);
        } else if (action.isGuard()) {
            // 防御姿势由状态（Guard）驱动
        } else if (action.isMagicSkill() || action.isSkill()) {
            if (action._palCoop && window.PalBattleCoop && PalBattleCoop.buildCoopCasterSteps) {
                // 合体技发动者：替换标准 buildActorMagic（合体时发动者不走常规前移）。
                // 召唤型（装备灵珠）走 fight.c 3865-3869 的另一条分支：
                // 只有发动者 PreMagicAnim(fSummon=TRUE)，不做合体站位。
                const coopSeq = PalBattleCoop.isSummonSkill(action.item())
                    ? PalBattleCoop.buildCoopSummonSteps(sprite)
                    : PalBattleCoop.buildCoopCasterSteps(sprite);
                PalBattleAnim.runSeq(sprite, coopSeq);
            } else {
                PalBattleAnim.runSeq(sprite, PalBattleAnim.buildActorMagic(sprite));
            }
        } else if (action.isItem()) {
            PalBattleAnim.runSeq(sprite, PalBattleAnim.buildActorItem(sprite));
        }
    };

    // 行动开始时快照目标（BattleManager._targets 在 invoke 过程中会被 shift 清空）
    Game_Actor.prototype.performActionStart = function (action) {
        Game_Battler.prototype.performActionStart.call(this, action);
        this._palTargets = (BattleManager._targets || []).slice();
    };

    Game_Actor.prototype.performAttack = function () {
        // 普通攻击与反击（反击也走仙剑挥砍序列，避免默认武器动画清掉行动）
        this._palAttackStartAt = 0;
        if (!frameBase(this.battlerName())) return;
        const sprite = PalBattleAnim.spriteOf(this);
        if (!sprite) return;
        if (!this._palTargets || this._palTargets.length === 0) {
            this._palTargets = BattleManager._subject ? [BattleManager._subject] : [];
        }
        sprite._palCastAction = null;
        PalBattleAnim.runActorAttack(this, sprite);
    };

    Game_Actor.prototype.performDamage = function () {
        Game_Battler.prototype.performDamage.call(this);
        SoundManager.playActorDamage();
        // 受击帧/击退/提亮对齐【命中帧】（原版 fight.c:5054-5080 全在命中当帧发生）。
        // 命中时刻取 hitAt()（行动开始时刻 + 帧数估算的绝对锚点），与结算发生在
        // 第几帧解耦；非行动阶段（中毒等）hitAt 退回当前时刻，不推迟。
        // 仙术由 palBattleMagic 在命中锚点上另行覆盖这两个时间戳。
        const t = PalBattleAnim.hitAt();
        this._palHurtAt = t; // 受击帧 + 击退
        // 受击提亮：原版 iColorShift=6 仅 1 个战斗帧（fight.c 5080-5088）
        this._palFlashFrom = t;
        this._palFlashUntil = t + battleMs();
        // 致死一击：记下倒地时刻 = 命中时刻（与伤害数字同帧倒地，见 updateFrame）
        if (this.isDead()) {
            this._palDeathAt = t;
        }
    };

    //=============================================================================
    // 受击 / 格挡 / 恢复 的表现链（fight.c 5023-5027 / 5056-5078 / 5097-5112）
    //
    // palBattle.js 把 displayMiss / displayEvasion / displayHpDamage 整个清空以去掉
    // "Miss"、伤害数字等文字，结果 MZ 日志队列里的 performMiss / performEvasion /
    // performDamage / performRecovery 也一起被干掉了 —— 我方没有受伤帧与击退、
    // 敌人挨打没有提亮与颤抖、Miss 也没有格挡姿势。
    // 这里改为 override displayDamage 直接同步触发动作：不打任何文字，也不进日志队列
    //（日志队列每条之间会插入 wait，会把群体攻击的受击表现拆成逐个播放）。
    //=============================================================================

    Window_BattleLog.prototype.displayDamage = function (target) {
        const result = target.result();
        // 敌方序列已统一驱动格挡、掩护、受击、音效和倒地，不再触发 MZ 的回退。
        if (BattleManager._phase === "action" && BattleManager._action?._palEnemyMotion && target.isActor()) return;
        // 挨敌方仙术的「自动防御」姿势（fight.c 4719-4757：wCurrentFrame = 3）。
        // 判定与伤害减半都在 PalBattleCore（rollMagicAutoDefend → magicDefendDivisor），
        // 结果随伤害结算缓存到受击者的 _palMagAutoDefend，这里只负责摆帧。
        if (target.isActor && target.isActor() && target._palMagAutoDefend) {
            target._palMagGuardAt = PalBattleAnim.hitAt();
        }
        if (result.missed) {
            // 原版没有 "Miss" 文字：被打者摆自动防御姿势帧3（Game_Actor.performMiss）
            if (result.physical) target.performMiss();
        } else if (result.evaded) {
            if (result.physical) target.performEvasion();
            else target.performMagicEvasion();
        } else if (result.hpAffected) {
            if (result.hpDamage > 0 && !result.drain) target.performDamage();
            if (result.hpDamage < 0) target.performRecovery();
        }
    };

    //=============================================================================
    // Miss / 闪避（fight.c 4938 / 5023-5027）
    //=============================================================================

    Game_Actor.prototype.performMiss = function () {
        SoundManager.playMiss();
        // 格挡姿势/后退对齐命中帧（fight.c:5023-5027 在攻击方命中当帧判定）
        this._palDodgeAt = PalBattleAnim.hitAt();
    };

    Game_Actor.prototype.performEvasion = function () {
        SoundManager.playEvasion();
        this._palDodgeAt = PalBattleAnim.hitAt();
    };

    Game_Actor.prototype.performMagicEvasion = function () {
        SoundManager.playMagicEvasion();
        this._palDodgeAt = PalBattleAnim.hitAt();
    };

    // 闪避不弹“Miss”文字（原版完全没有提示；敌我一致）
    Game_Battler.prototype.shouldPopupDamage = function () {
        const result = this._result;
        return result.hpAffected || result.mpDamage !== 0;
    };

    Game_Actor.prototype.performVictory = function () {
        this.setActionState("done");
        // 仙剑98原版战斗胜利后角色保持待机姿势（fight.c 回合姿态更新 → 帧0），无胜利姿势
    };

    Game_Enemy.prototype.performAction = function (action) {
        Game_Battler.prototype.performAction.call(this, action);
        const sprite = PalBattleAnim.spriteOf(this);
        if (!sprite) return;
        sprite._palCastAction = action; // 同上：特效取自己的动作，不用全局 _action
        const meta = enemyAnimMeta(this);
        if (!meta) return;
        const magic = action.isSkill() && PalBattleCore.parseMeta(action.item());
        const target = this._palTargets?.[0];
        const ts = PalBattleAnim.spriteOf(target);
        if (!target || !ts) return;
        const motion = action._palEnemyMotion = { freeze: !action._palMateTarget, magic: !!magic };
        if (magic) {
            PalBattleAnim.runSeq(sprite, PalBattleAnim.buildEnemyMagic(sprite, meta));
        } else if (action._palMateTarget) {
            PalBattleAnim.runSeq(sprite, enemyMateAttack(sprite, ts, motion));
        } else {
            motion.defense = PalBattleCore.rollPhysicalDefense(target);
            PalBattleAnim.runSeq(sprite, PalBattleAnim.buildEnemyAttack(sprite, meta, ts));
        }
    };

    Game_Enemy.prototype.performActionStart = function (action) {
        Game_Battler.prototype.performActionStart.call(this, action);
        this._palTargets = (BattleManager._targets || []).slice();
        // 原版行动开始无白闪，取消默认 whiten
    };

    Game_Enemy.prototype.performDamage = function () {
        Game_Battler.prototype.performDamage.call(this);
        SoundManager.playEnemyDamage();
        const action = BattleManager._action;
        if (action?.isAttack() && BattleManager._subject?.isActor() &&
            PalBattleAnim.isBusy(PalBattleAnim.spriteOf(BattleManager._subject) || {})) return;
        // 提亮对齐【命中帧】（fight.c:2201-2207：挥砍特效第 1 帧 iColorShift=6）。
        // 仙术由 palBattleMagic 覆盖到特效播完。
        let t = PalBattleAnim.hitAt();
        const now = performance.now();
        // 极端慢帧时估算的闪白窗可能已经整体过期；至少不要丢掉本次受击反应。
        if (t + 5 * battleMs() < now) t = now;
        this._palFlashFrom = t;
        this._palFlashUntil = t + 5 * battleMs(); // 受击提亮
    };

    //=============================================================================
    // 全体攻击武器（鞭类与玄冥宝刀）：原版装备脚本写入 rgwAttackAll=1
    //（长鞭/九截鞭/金蛇鞭/玄冥宝刀，Scripts.json 39668-39704 装备效果块），
    // 普攻直接打击敌方全体且不再逐个选择目标。
    // 玄冥宝刀另带 kStatusDualAttack（002D status8）= 攻击次数+1（特征码34），
    // 即全体打两轮（fight.c 2080-2093：fSecondAttack 时站位再前移 -12,-8）。
    // 武器备注：<AOE>
    //=============================================================================

    PalBattleAnim.isAttackAll = function (battler) {
        if (!battler || !battler.isActor || !battler.isActor()) return false;
        return battler.weapons().some(w => w && w.meta && w.meta.AOE !== undefined);
    };

    const _targetsForOpponents = Game_Action.prototype.targetsForOpponents;
    Game_Action.prototype.targetsForOpponents = function () {
        if (this.isAttack() && PalBattleAnim.isAttackAll(this.subject())) {
            return $gameTroop.aliveMembers();
        }
        return _targetsForOpponents.call(this);
    };

    // 全体攻击武器跳过目标选择（原版选择“攻击”后直接打击全体）
    const _onSelectAction = Scene_Battle.prototype.onSelectAction;
    Scene_Battle.prototype.onSelectAction = function () {
        const action = BattleManager.inputtingAction();
        if (action && action.isAttack && action.isAttack() &&
            action.subject && PalBattleAnim.isAttackAll(action.subject())) {
            action.setTarget(0);
            this.hideSubInputWindows();
            this.selectNextCommand();
            return;
        }
        _onSelectAction.call(this);
    };

    //=============================================================================
    // 伤害数字：延迟到命中帧弹出
    // --------------------------------------------------------------------------
    // 多段攻击（双龙剑/玄冥宝刀 特征码34、醉仙望月步）在【同一帧】内把几击全部
    // 结算，后一击的 apply 会 clearResult() 覆盖前一击 —— 若飘字到点才读 result()，
    // 前几击的数字会整个丢失（症状：双击武器只飘一个数字）。
    // 改为：startDamagePopup 时立即把本次结算【快照】进队列，各带绝对命中时刻
    // （同一 battler 的第 N 击顺延 N 个真实挥砍间隔 roundGapMs()，对齐第二圈动画的
    // 落刀帧 —— 序列时钟由 wait 步驱动，不能用 swingMs 全序列和）；
    // Sprite 侧每帧把到点的条目弹出，条目耗尽再清 MZ 标记。
    //=============================================================================

    const _startDamagePopup = Game_Battler.prototype.startDamagePopup;
    Game_Battler.prototype.startDamagePopup = function () {
        const r = this._result;
        if (r) {
            this._palPopupQueue = this._palPopupQueue || [];
            this._palPopupQueue.push({
                hpDamage: r.hpDamage, hpAffected: r.hpAffected,
                mpDamage: r.mpDamage, missed: r.missed, evaded: r.evaded,
                physical: r.physical, drain: r.drain,
                at: PalBattleAnim.hitAt() + (BattleManager._action?._palAttackMate ? 2 * battleMs() : 0) +
                    this._palPopupQueue.length * (PalBattleAnim.roundGapMs() || 0) +
                    PalBattleAnim.popupLag()
            });
        }
        _startDamagePopup.call(this); // MZ 的 _damagePopup 标记，驱动 updateDamagePopup 轮询
    };

    // 飘字额外延迟：默认 0 —— 原版伤害数字与受击提亮在【同一战斗帧】出现
    //（我方普攻 fight.c:2209：挥砍特效循环 i==0 那一帧调 PAL_BattleDisplayStatChange；
    //  敌方攻击 fight.c:5078：扣血、ShowNum、iColorShift=6 同帧），数字随后在
    // 受击动画期间上飘（寿命 10 战斗帧，uibattle.c:1753-1760），而不是等受击
    // 动画播完再出。设了正值会复现"击杀后敌人消失了数字才飘"。
    // 控制台 PAL98_POPUP_LAG = 100 可改绝对毫秒
    PalBattleAnim.popupLag = function () {
        return window.PAL98_POPUP_LAG != null ? window.PAL98_POPUP_LAG : 0;
    };

    // 双击第二刀不重复准备动作。2+1 帧靠近、3 帧挥击、3 帧受击。
    PalBattleAnim.roundGapMs = function () {
        if (BattleManager._subject?.isActor()) {
            return (PalBattleAnim.isAttackAll(BattleManager._subject) ? 13 : 9) * battleMs();
        }
        return PalBattleAnim.swingMs() || 0;
    };

    // 一轮挥砍的完整时长：多段攻击的第 2 击在下一圈动画的落刀帧命中
    PalBattleAnim.swingMs = function () {
        const subject = BattleManager._subject;
        const action = BattleManager._action;
        if (!subject || !action || !(action.isAttack && action.isAttack())) return 0;
        if (subject.isEnemy && subject.isEnemy()) {
            const meta = enemyAnimMeta(subject);
            if (!meta) return 0;
            return PalBattleAnim.popupDelay() + 11 * battleMs();
        }
        return PalBattleAnim.roundGapMs();
    };

    // 本次行动「命中帧」的绝对时刻（performance.now() 域）。
    // popupDelay 的估算值以【行动开始】为基准（蓄力/冲刺/挥砍的帧数，见下），
    // 这里锚到 _palActionStartAt 上，与结算（apply）实际发生在第几帧解耦 ——
    // 结算帧受日志队列/位移忙闲影响在行动头几帧内浮动，若直接用"结算时刻+delay"，
    // 飘字/提亮会跟着结算帧漂移。palBattleMagic.spellDamageDelay 改为返回
    // "行动开始起算的总时长"后，本函数对仙术/普攻/道具统一成立。
    PalBattleAnim.hitAt = function () {
        const motion = BattleManager._action?._palEnemyMotion || BattleManager._action?._palItemMotion;
        if (BattleManager._phase === "action" && motion?.hitAt != null) return motion.hitAt;
        const startAt = (BattleManager._phase === "action" && BattleManager._palActionStartAt) ||
            performance.now();
        const subject = BattleManager._subject;
        const action = BattleManager._action;
        // 我方普攻：以实际开始挥砍序列的时刻为锚点，命中帧与受击闪白才能重合。
        const base = (action && action.isAttack && action.isAttack() &&
            subject && subject.isActor && subject.isActor() && subject._palAttackStartAt)
            ? subject._palAttackStartAt : startAt;
        return base + (PalBattleAnim.popupDelay() || 0);
    };

    // 敌人普攻先播完整个攻击帧区。可见战斗以 impact 实际结算为准，
    // 此处保留预估值供未到命中点的查询与不使用精灵的调用。
    PalBattleAnim.popupDelay = function () {
        if (BattleManager._phase !== "action") return 0;
        const subject = BattleManager._subject;
        const action = BattleManager._action;
        if (!subject || !action) return 0;
        // 使用道具先停 4 帧，接着 13 帧提亮。
        if (action.isItem && action.isItem()) return 17 * battleMs();
        if (!action.isAttack || !action.isAttack()) return 0;
        if (subject.isEnemy()) {
            const meta = enemyAnimMeta(subject);
            if (!meta) return 0;
            if (action._palMateTarget) return 6 * battleMs();
            const attack = meta.attack ? (meta.attack + 1) * meta.actWait : 2;
            return (meta.magic * 2 + Math.max(0, 3 - meta.magic) + 1 + attack) * battleMs();
        }
        return 7 * battleMs(); // 4 帧准备、2 帧抬手、1 帧靠近
    };

    // 到点弹出：把已到命中时刻的快照全部弹出（同一帧到达的多击一起迸出，
    // 对齐原版群体伤害同帧显示）；队列清空后才解除 MZ 的弹窗请求标记
    Sprite_Battler.prototype.setupDamagePopup = function () {
        const b = this._battler;
        if (!b || !b.isDamagePopupRequested || !b.isDamagePopupRequested()) return;
        const q = b._palPopupQueue;
        if (!q || q.length === 0) {
            b.clearDamagePopup();
            return;
        }
        while (q.length > 0 && q[0].at <= now()) {
            this.createDamageSprite(q.shift());
        }
        if (q.length === 0) b.clearDamagePopup();
    };

    //=============================================================================
    // 防御（Guard）：运行时伪技能 999，仅挂状态2（防御特征：防御力×2，与原版一致）
    //=============================================================================

    function ensurePalGuardSkill() {
        if (typeof $dataSkills === "undefined" || !$dataSkills) return null;
        if (!$dataSkills[PAL_GUARD_SKILL_ID]) {
            $dataSkills[PAL_GUARD_SKILL_ID] = {
                id: PAL_GUARD_SKILL_ID,
                name: "防御",
                iconIndex: 0,
                description: "",
                messageType: 1,
                message1: "",
                message2: "",
                occasion: 1,
                repeats: 1, // ⚠ MZ 字段名是 repeats（复数）：写成 repeat 会让 numRepeats()
                //   得 NaN → repeatTargets 循环 0 次 → makeTargets 返回空数组 →
                //   防御行动不执行任何目标，apply 不被调用，防御姿态/减伤全部失效
                requiredWtypeId1: 0,
                requiredWtypeId2: 0,
                scope: 11, // 使用者
                speed: 0,
                successRate: 100,
                hitType: 0,
                animationId: 0,
                damage: { critical: false, elementId: 0, formula: "0", type: 0, variance: 0 },
                effects: [],
                note: "",
                mpCost: 0,
                tpCost: 0,
                tpGain: 0
            };
        }
        return $dataSkills[PAL_GUARD_SKILL_ID];
    }

    Game_BattlerBase.prototype.guardSkillId = function () {
        ensurePalGuardSkill();
        return PAL_GUARD_SKILL_ID;
    };

    const _apply = Game_Action.prototype.apply;
    Game_Action.prototype.apply = function (target) {
        if (this.isGuard() && target.isActor && target.isActor()) {
            // 仙剑98：防御只进入防御姿态，状态2提供防御力×2（状态自带特征）
            const result = target.result();
            result.clear();
            result.used = true;
            target.addState(GUARD_STATE_ID);
            return;
        }
        _apply.call(this, target);
    };

    // 行动开始时解除防御姿态（原版 fDefending 持续到下次行动）
    const _startAction = BattleManager.startAction;
    BattleManager.startAction = function () {
        const subject = this._subject;
        if (subject && subject.isActor && subject.isActor() && subject.isStateAffected(GUARD_STATE_ID)) {
            subject.removeState(GUARD_STATE_ID);
        }
        _startAction.call(this);
    };
})();
