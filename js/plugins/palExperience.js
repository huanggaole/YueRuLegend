/*:
 * @target MZ
 * @plugindesc 重写仙剑98柔情版角色升级经验算法 + 六名原版角色的逐级随机成长
 * @author Your Name
 *
 * @help
 * 仙剑98柔情版的升级经验定义:
 * Exp(N): 等于从 N 到 N + 1 级升级所需经验
 * Exp(N) = 15 + N * (N - 1) * 25 / 2
 * 当 N >= 51 时, Exp(N) = 32000（DATA.MKF chunk14 经验表逐值核对，表值自 51 级起截断）
 *
 * 升级属性（global.c:2378-2401，仅原版六名角色）：
 *   每级 体力+10~17、真气+8~13、武术+4~5、灵力+4~5、防御+2~3、
 *   身法+2~3、吉运+2；升级后七项封顶 999。RMMZ 的魔防没有原版对应，
 *   保持工程固定曲线。
 *
 * 七项隐藏经验（battle.c:1228-1294，仅原版六名角色）：
 *   普攻/防御/施法/逃跑失败分别累计 武力·体力 / 防御 / 真气·灵力 / 吉运，
 *   战后按计数比例分配「本战经验 ×2」，达到隐藏等级阈值时对应属性 +1~2。
 *   计数每场战斗清零，隐藏等级/经验跨战斗保留；初始隐藏等级取原版六人的
 *   初始/加入等级（1/5/3/28/48/40，项目 actor4/5 分别为阿奴/巫后）。
 */

(() => {
    const PalExperience = (window.PalExperience = window.PalExperience || {});
    Game_Actor.prototype.expForLevel = function(level) {
        if (level === 1) return 0;
        let totalExp = 0;
        for (let i = 1; i < level; i++) {
            let expNeeded = 15 + i * (i - 1) * 25 / 2;
            if (i >= 51) {
                expNeeded = 32000;
            }
            totalExp += expNeeded;
        }
        return totalExp;
    };

    //=========================================================================
    // 原版升级随机成长（global.c 2378-2401）
    //   属性初值来自职业曲线，每次升级以「升级前的实际基础值 + 本次随机」
    //   计算新值，再把与职业曲线的差额存成 offset；paramBase 叠加 offset。
    //   这样随机成长不会破坏职业曲线的其它等级（存档、预览仍可复用）。
    //=========================================================================

    const PAL_GROWTH_ACTOR_IDS = new Set([1, 2, 3, 4, 5, 6]);
    const PAL_STAT_CAP = 999;
    const PAL_GROWTH = [
        { paramId: 0, base: 10, span: 8 },   // 体力 +10~17
        { paramId: 1, base: 8, span: 6 },    // 真气 +8~13
        { paramId: 2, base: 4, span: 2 },    // 武术 +4~5
        { paramId: 4, base: 4, span: 2 },    // 灵力 +4~5
        { paramId: 3, base: 2, span: 2 },    // 防御 +2~3
        { paramId: 6, base: 2, span: 2 },    // 身法 +2~3
        { paramId: 7, base: 2, span: 1 }     // 吉运 +2（原版不掷随机）
    ];

    function palEnsureGrowthOffset(actor) {
        if (!actor._palGrowthOffset || actor._palGrowthOffset.length < 8) {
            actor._palGrowthOffset = [0, 0, 0, 0, 0, 0, 0, 0];
        }
        return actor._palGrowthOffset;
    }

    const _palParamBase = Game_Actor.prototype.paramBase;
    Game_Actor.prototype.paramBase = function (paramId) {
        let value = _palParamBase.call(this, paramId);
        const offset = this._palGrowthOffset && this._palGrowthOffset[paramId];
        if (offset) value += offset;
        return value;
    };

    // 0x0019 直接写 rgwLevel。保留本级经验、裸值和技能，后续仍按正常升级处理。
    PalExperience.shiftScriptLevel = function (actor, delta) {
        const level = Math.max(1, Math.min(actor.maxLevel(), actor.level + delta));
        const progress = actor.currentExp() - actor.currentLevelExp();
        const offsets = palEnsureGrowthOffset(actor);
        const params = actor.currentClass().params;
        for (let id = 0; id < offsets.length; id++) {
            offsets[id] += params[id][actor.level] - params[id][level];
        }
        actor._level = level;
        actor._exp[actor._classId] = actor.currentLevelExp() + progress;
        actor.refresh();
    };

    const _palLevelUp = Game_Actor.prototype.levelUp;
    Game_Actor.prototype.levelUp = function () {
        const fromLevel = this._level;
        const isPalRole = PAL_GROWTH_ACTOR_IDS.has(this.actorId());
        let before = null;
        let beforeOffsets = null;
        if (isPalRole) {
            before = {};
            for (const g of PAL_GROWTH) {
                const base = window.PalBattleCore ? PalBattleCore.actorBaseParam(this, g.paramId)
                    : this.paramBase(g.paramId) + this._paramPlus[g.paramId];
                before[g.paramId] = { base, permanent: base - this.paramBase(g.paramId) };
            }
            beforeOffsets = palEnsureGrowthOffset(this).slice();
        }
        _palLevelUp.call(this);
        if (!isPalRole || this._level !== fromLevel + 1 || this._level > this.maxLevel()) {
            return;
        }
        const offsets = palEnsureGrowthOffset(this);
        if (!this._palGrowthHistory) this._palGrowthHistory = {};
        this._palGrowthHistory[this._level] = beforeOffsets;
        const cls = this.currentClass();
        for (const g of PAL_GROWTH) {
            const inc = g.base + (g.span > 1 ? Math.randomInt(g.span) : 0);
            // 原版永久增益已计入基础值。装备和梦蛇等临时效果不占升级上限。
            const { base, permanent } = before[g.paramId];
            const total = Math.min(PAL_STAT_CAP, base + inc) - permanent;
            const curve = (cls.params[g.paramId] || [])[this._level] || 0;
            offsets[g.paramId] = total - curve;
        }
    };

    const _palLevelDown = Game_Actor.prototype.levelDown;
    Game_Actor.prototype.levelDown = function () {
        const fromLevel = this._level;
        const history = this._palGrowthHistory;
        const saved = history && history[fromLevel];
        _palLevelDown.call(this);
        if (saved && PAL_GROWTH_ACTOR_IDS.has(this.actorId())) {
            this._palGrowthOffset = saved.slice();
            delete history[fromLevel];
        }
    };

    //=========================================================================
    // 原版七项隐藏经验（battle.c 1228-1294 / global.c 458-464）
    //
    // 每场战斗按玩家实际执行的动作累计：
    //   普攻        攻击隐藏经验 +1、体力隐藏经验 +2~3
    //   防御        防御隐藏经验 +2
    //   仙术        真气隐藏经验 +2~3、灵力隐藏经验 +1
    //   逃跑失败    吉运隐藏经验 +2
    // 战斗结算时如果七项计数合计 > 0，则每项按
    //   floor(本战经验 * 该项计数 / 总计数) * 2 + 该项已存经验
    // 结算（原版先整除再乘 2），达到当前隐藏等级的经验需求就增加 1~2 点
    // 对应属性（不封顶）。计数在每场战斗开始时清零，隐藏等级/经验跨战斗保存。
    //=========================================================================

    // 原版 global.c:458 用各角色 Data chunk3 的初始等级初始化隐藏等级。
    // 工程 actor4/5 分别是阿奴/巫后，所以这里按项目 actorId 取值。
    const PAL_HIDDEN_INIT_LEVELS = {
        1: 1,   // 李逍遥
        2: 5,   // 赵灵儿
        3: 3,   // 林月如
        4: 28,  // 阿奴
        5: 48,  // 巫后
        6: 40   // 盖罗娇
    };
    // 隐藏经验数组顺序 = battle.c CHECK_HIDDEN_EXP 的调用顺序
    //   体力、真气、武术、灵力、防御、身法、吉运
    const PAL_HIDDEN_PARAMS = [0, 1, 2, 4, 3, 6, 7];
    const PAL_HIDDEN_MAX_LEVEL = 99;

    PalExperience.hiddenState = function (actor) {
        if (!actor || !PAL_GROWTH_ACTOR_IDS.has(actor.actorId())) return null;
        let state = actor._palHidden;
        if (!state) state = actor._palHidden = {};
        if (!Array.isArray(state.levels) || state.levels.length !== 7) {
            const init = PAL_HIDDEN_INIT_LEVELS[actor.actorId()] || 1;
            state.levels = new Array(7).fill(init);
        }
        if (!Array.isArray(state.exps) || state.exps.length !== 7) {
            state.exps = new Array(7).fill(0);
        }
        if (!Array.isArray(state.counts) || state.counts.length !== 7) {
            state.counts = new Array(7).fill(0);
        }
        return state;
    };

    PalExperience.resetHiddenCounts = function (actor) {
        const state = PalExperience.hiddenState(actor);
        if (state) state.counts = new Array(7).fill(0);
    };

    PalExperience.addHiddenCount = function (actor, index, amount) {
        const state = PalExperience.hiddenState(actor);
        if (state) state.counts[index] = (state.counts[index] | 0) + (amount | 0);
    };

    PalExperience.countHiddenAction = function (actor, action) {
        const state = PalExperience.hiddenState(actor);
        if (!state || !action) return;
        // 原版 AttackMate / CoopMagic 分支不计入这七项。
        if (action._palAttackMate || action._palCoop) return;
        // 混乱状态下实际执行的是 AttackMate/Pass，也不计常规七项。
        if (actor.isConfused && actor.isConfused()) return;
        if (action.isGuard()) {
            state.counts[4] += 2;                        // 防御
        } else if (action.isAttack()) {
            state.counts[2] += 1;                        // 武术
            state.counts[0] += 2 + Math.randomInt(2);    // 体力 +2~3
        } else if (action.isSkill()) {
            state.counts[1] += 2 + Math.randomInt(2);    // 真气 +2~3
            state.counts[3] += 1;                        // 灵力
        }
    };

    // 返回是否真的发生了属性成长（用于战后体力/真气的最终回满判断）。
    PalExperience.settleHiddenExp = function (actor, exp) {
        const state = PalExperience.hiddenState(actor);
        if (!state) return false;
        let total = 0;
        for (const c of state.counts) total += c | 0;
        if (total <= 0) return false;
        const offsets = palEnsureGrowthOffset(actor);
        const battleExp = Number(exp) || 0;
        let changed = false;
        for (let i = 0; i < 7; i++) {
            let dwExp = Math.floor(battleExp * (state.counts[i] | 0) / total) * 2 +
                (state.exps[i] | 0);
            let level = Math.max(1, Math.min(PAL_HIDDEN_MAX_LEVEL, state.levels[i] | 0));
            for (;;) {
                // 原版 rgLevelUpExp[level] 是“本级所需”；工程的 expForLevel
                // 返回累计值，所以相邻累计值之差才是隐藏经验的阈值。
                const threshold = actor.expForLevel(level + 1) -
                    actor.expForLevel(level);
                if (!(threshold > 0) || dwExp < threshold) break;
                dwExp -= threshold;
                offsets[PAL_HIDDEN_PARAMS[i]] += 1 + Math.randomInt(2);
                if (level < PAL_HIDDEN_MAX_LEVEL) level++;
                changed = true;
            }
            state.levels[i] = level;
            state.exps[i] = dwExp;
        }
        return changed;
    };

    // battle.c 1260-1294 即使未升主等级也逐项显示隐藏成长。
    // 主升级面板保留当时快照，避免同一增量在面板和单行提示中重复计算。
    function recordHiddenGrowth(actor, before) {
        const pv = window.PalBattleVictory;
        if (!before || !pv) return;
        const cur = pv.snapshotParams(actor);
        let q = pv.levelUpQueue.find(row => row.actor === actor);
        if (!q) {
            q = { actor, name: actor.name(), pre: before, cur, newSkills: [] };
            pv.levelUpQueue.push(q);
        }
        q.hiddenGrowth = { pre: before, cur };
    }

    // 新游戏/新建 actor 时即按原版初始等级建立隐藏等级（即使尚未入队，
    // 原版 global.c 也是开局对六名角色一起初始化）。
    const _palActorSetup = Game_Actor.prototype.setup;
    Game_Actor.prototype.setup = function (actorId) {
        _palActorSetup.call(this, actorId);
        PalExperience.hiddenState(this);
    };

    // 战斗开始清空本战七项行为计数（battle.c 1579-1585）。
    const _palStartBattle = BattleManager.startBattle;
    BattleManager.startBattle = function () {
        _palStartBattle.call(this);
        this._palPendingHiddenAction = null;
        for (const actor of $gameParty.battleMembers()) {
            PalExperience.resetHiddenCounts(actor);
        }
    };

    // 动作真正开始时记录，动作结束时累计。选择在 endAction 之后累计，
    // 以对齐原版动作末的随机数调用顺序（攻击/仙术的 2~3 点计数）。
    const _palStartAction = BattleManager.startAction;
    BattleManager.startAction = function () {
        _palStartAction.call(this);
        const actor = this._subject;
        const action = this._action;
        this._palPendingHiddenAction = (actor && actor.isActor &&
            actor.isActor() && action) ? { actor, action } : null;
    };

    const _palEndAction = BattleManager.endAction;
    BattleManager.endAction = function () {
        const pending = this._palPendingHiddenAction;
        this._palPendingHiddenAction = null;
        _palEndAction.call(this);
        if (pending) PalExperience.countHiddenAction(pending.actor, pending.action);
    };

    // 逃跑失败：原版在 kBattleActionFlee 执行末尾给逃跑者吉运隐藏经验 +2。
    // 当前工程逃跑尚未走行动队列（见 N4 待办），先在失败回调里按同一角色登记。
    const _palOnEscapeFailure = BattleManager.onEscapeFailure;
    BattleManager.onEscapeFailure = function () {
        const actor = this.actor() || ($gameParty.leader && $gameParty.leader());
        _palOnEscapeFailure.call(this);
        if (actor) PalExperience.addHiddenCount(actor, 6, 2);
    };

    // 胜利结算：主经验发放完（含升级）后，按本战行为计数结算隐藏经验。
    // 原版主循环会跳过 HP=0 的角色（battle.c 1093），此处同样只处理存活参战者。
    const _palGainExp = BattleManager.gainExp;
    BattleManager.gainExp = function () {
        const exp = this._rewards ? this._rewards.exp : 0;
        const members = $gameParty.battleMembers();
        const beforeLevels = new Map();
        for (const actor of members) beforeLevels.set(actor, actor._level);
        _palGainExp.call(this);
        for (const actor of members) {
            if (!actor.isAlive()) continue;
            const leveled = actor._level > (beforeLevels.get(actor) || actor._level);
            const before = this._palVictoryPending && window.PalBattleVictory?.snapshotParams(actor);
            const changed = PalExperience.settleHiddenExp(actor, exp);
            if (changed && leveled) {
                // 原版在隐藏经验结算后，对本次升级的角色再回满一次 HP/MP。
                actor.setHp(actor.mhp);
                actor.setMp(actor.mmp);
                actor.refresh();
            }
            if (changed) recordHiddenGrowth(actor, before);
        }
    };
})();
