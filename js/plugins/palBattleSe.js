/*:
 * @plugindesc [v1.0] 仙剑98柔情版战斗音效（按 sdlpal fight.c 时机接入 sfxNNN）
 * @author 马化腾 / 哈里叔叔
 * @help
 * 把原版战斗音效按 PAL98 的时机接进战斗流程。
 *
 * 音效来源：98 柔情版 Sounds.mkf → audio/se/sfx000..sfx504.ogg
 * 音效号来源：
 *   角色  : Data.mkf chunk 3 (PLAYERROLES)，写在 Actors.json 的 note 标签
 *   仙术  : Magics.csv 的 wSound，写在 Skills.json 的 pal JSON 里（"snd"）
 *   敌人  : Enemies.csv 的 w*Sound，写在 Enemies.json 的 pal JSON 里（"se"）
 *   硬编码: 28=用道具 29=合体技起手 45=逃跑
 *
 * 原版调用点对照（sdlpal_source/fight.c，98 版 = gConfig.fIsWIN95 分支）：
 *   2065 我方普攻喊声     rgwAttackSound
 *   2069 我方暴击喊声     rgwCriticalSound
 *   2124 我方挥砍武器音   rgwWeaponSound
 *   2300 用道具           28
 *   2392 我方吟唱(98版)   rgwMagicSound
 *   2501 我方仙术特效音   magic.wSound（98 版在特效第 0 帧）
 *   4695 敌人施法         e.wMagicSound
 *   2929 敌人仙术特效音   magic.wSound（98 版在特效第 0 帧）
 *   4934 敌人普攻         e.wAttackSound
 *   5084 敌人命中/掩护    e.wCallSound / rgwCoverSound
 *    756 敌人倒下         e.wDeathSound
 *   4816 我方死亡         rgwDeathSound
 *    850 我方濒死         rgwDyingSound
 *  battle.c 1397/1459 逃跑  45
 *
 * 敌方音效号在 Enemies.csv 里是 SHORT。AUDIO_PlaySound 按绝对值播放
 * （audio.c），所以负的 wMagicSound 仍会播 abs(音效号) 的敌人施法声；
 * 但 fight.c 2928 的 98 版分支里，wMagicSound < 0 还会跳过 magic.wSound
 * 的特效音。只有 0 才表示无音效。
 *
 * @param volume
 * @text 音量
 * @type number
 * @default 90
 *
 * @param muteDefaultSe
 * @text 静音 MZ 默认战斗音
 * @desc 关掉 MZ 自带的受击/Miss/闪避/逃跑音（原版没有这些音）。
 * @type boolean
 * @default true
 */
(() => {
    "use strict";

    const params = PluginManager.parameters("palBattleSe");
    const VOLUME = Number(params.volume || 90);
    const MUTE_DEFAULT_SE = String(params.muteDefaultSe) === "true";

    // 原版战斗帧 40ms（battle.h BATTLE_FPS = 25），随 window.PAL98_SPEED 缩放
    if (window.PAL98_SPEED == null) window.PAL98_SPEED = 1;
    const battleMs = () => 40 / (window.PAL98_SPEED || 1);

    const Se = {};
    window.PalBattleSe = Se;

    //=========================================================================
    // 基础接口
    //=========================================================================

    // 音效号 → 文件名。AUDIO_PlaySound 使用绝对值；0 表示不播。
    // wMagicSound 的负号另在敌方仙术特效音处作为「跳过 magic.wSound」的标记。
    Se.file = function (n) {
        const id = Math.abs(n | 0);
        if (!id) return null;
        return "sfx" + String(id).padStart(3, "0");
    };

    Se._log = [];
    Se._logEnabled = false;

    Se.play = function (n, vol) {
        const id = Math.abs(n | 0);
        const name = Se.file(id);
        if (!name) return false; // 0 = 原版无音效
        if (Se._logEnabled) {
            Se._log.push({ n: id, name: name, t: performance.now() });
            if (Se._log.length > 200) Se._log.shift();
        }
        // 复用 palBattleCore 已有的播放实现（掩护音已在用），保持一致
        if (window.PalBattleCore && PalBattleCore.playPalSe && vol == null) {
            PalBattleCore.playPalSe(id);
            return true;
        }
        if (!window.AudioManager) return false;
        AudioManager.playSe({
            name: name,
            volume: vol == null ? VOLUME : vol,
            pitch: 100,
            pan: 0
        });
        return true;
    };

    // 定时播放（按原版「第 N 帧」换算成毫秒）
    Se.playAt = function (n, ms) {
        if (!Se.file(n)) return false;
        if (ms > 0) setTimeout(() => Se.play(n), ms);
        else Se.play(n);
        return true;
    };

    // 角色音效（Actors.json 的 <attackSound:37> 之类）
    Se.actor = function (actor, key) {
        if (!actor) return 0;
        if (window.PalBattleCore && PalBattleCore.noteTag) {
            return PalBattleCore.noteTag(actor, key) || 0;
        }
        const a = actor.actor ? actor.actor() : null;
        const m = new RegExp("<" + key + ":\\s*(\\d+)\\s*>", "i")
            .exec((a && a.note) || "");
        return m ? Number(m[1]) : 0;
    };

    // 敌人音效（Enemies.json 的 pal JSON "se":{atk,act,mag,die,call}）
    Se.enemy = function (enemy, key) {
        if (!enemy || !window.PalBattleCore || !PalBattleCore.enemyMeta) return 0;
        const meta = PalBattleCore.enemyMeta(enemy);
        const se = meta && meta.se;
        return (se && se[key]) || 0;
    };

    // 仙术音效（Skills.json 的 pal JSON "snd"）
    Se.skill = function (item) {
        if (!item || !window.PalBattleCore || !PalBattleCore.parseMeta) return 0;
        const meta = PalBattleCore.parseMeta(item);
        return (meta && meta.snd) || 0;
    };

    // 命中延迟：到「特效/武器真正打到目标」那一刻还需多少毫秒（从现在起算）。
    // 绝对时刻由 hitAt()（行动开始时刻 + 帧数估算）锚定，与调用点无关。
    Se.hitDelay = function () {
        if (window.PalBattleAnim && PalBattleAnim.hitAt) {
            return Math.max(0, PalBattleAnim.hitAt() - performance.now());
        }
        if (window.PalBattleAnim && PalBattleAnim.popupDelay) {
            return PalBattleAnim.popupDelay() || 0;
        }
        return 0;
    };

    //=========================================================================
    // 静音 MZ 自带的战斗音（原版没有这些）
    //=========================================================================
    if (MUTE_DEFAULT_SE) {
        for (const fn of ["playActorDamage", "playEnemyDamage",
            "playMiss", "playEvasion", "playMagicEvasion",
            "playEscape", "playActorCollapse", "playEnemyCollapse"]) {
            if (SoundManager[fn]) SoundManager[fn] = function () { };
        }
    }

    //=========================================================================
    // 标记「同一回合的第几次行动」
    //
    // fight.c 4932：98 版在敌人【第二次行动】且 wMagic == 0 时，
    // 普攻起手音改用 wMagicSound 而不是 wAttackSound。
    // RMMZ 的双动是引擎特性（traits code 61），makeActionTimes() 返回几次
    // 就生成几个 Game_Action —— 这里在生成时按序打上编号。
    //=========================================================================
    const _makeActions = Game_Battler.prototype.makeActions;
    Game_Battler.prototype.makeActions = function () {
        _makeActions.call(this);
        const list = this._actions || [];
        for (let i = 0; i < list.length; i++) list[i]._palActionIndex = i;
    };

    //=========================================================================
    // 我方行动
    //=========================================================================
    const _actorPerformAction = Game_Actor.prototype.performAction;
    Game_Actor.prototype.performAction = function (action) {
        _actorPerformAction.call(this, action);
        if (!action) return;

        // 常规普攻由精灵序列在帧 8 喊声、帧 9 武器音，混乱误伤只有武器音。
        if (action.isAttack?.()) return;

        // 用道具：fight.c 2300（PAL_BattleShowPlayerUseItemAnim），前移 4 帧后播 28
        // 投掷道具：fight.c 4351（kBattleActionThrowItem），前移 4 帧 + delay 2 帧，
        //           摆吟唱帧 5 时播的是 rgwMagicSound —— 与「使用」不是同一个音
        if (action.isItem && action.isItem()) {
            if (action._palThrow) Se.playAt(Se.actor(this, "magicSound"), 6 * battleMs());
            else if (!action._palItemMotion) Se.playAt(28, 4 * battleMs());
            return;
        }

        // 仙术：fight.c 2392（98 版在吟唱帧 5）+ 2501（特效第 0 帧 = 释放点）
        // 注意：MZ 里「普通攻击」也算 skill（isSkill() 恒 true），
        // 所以只能用「是否带 pal meta」来判定是不是仙剑仙术。
        // 我方吟唱由 buildActorMagic 的第 6 帧触发，特效音由实际创建特效时触发。
    };

    // 我方普攻：挥砍帧播武器音（fight.c 2124）
    Se.shout = function (actor, action, round) {
        if (!actor || actor.hp <= 0 || action?._palAttackMate) return;
        const critical = action?._palCriticalRounds?.[round];
        Se.play(Se.actor(actor, critical ? "criticalSound" : "attackSound"));
    };

    Se.weapon = function (actor) {
        Se.play(Se.actor(actor, "weaponSound"));
    };

    //=========================================================================
    // 敌人行动
    //=========================================================================
    // 敌人起手、动作、命中、死亡音由 palBattleAnim 的实际帧触发。
    // 取 OnReady 换招后的 wMagic，双动第二击且没有法术时改用 wMagicSound。
    Se.attackStart = function (enemy, action) {
        const magic = enemy._palVMMagic?.skill ?? PalBattleCore.enemyMeta(enemy)?.mg ?? 0;
        return Se.enemy(enemy, action._palActionIndex > 0 && !magic ? "mag" : "atk");
    };

    const _displayDamage = Window_BattleLog.prototype.displayDamage;
    Window_BattleLog.prototype.displayDamage = function (target) {
        _displayDamage.call(this, target);

        const result = target.result();
        const subject = BattleManager._subject;
        const action = BattleManager._action;

        // 我方普攻喊声：普通 attackSound / 暴击 criticalSound（fight.c 2061-2071）
        // ⚠ 混乱打队友时【不喊】（fight.c 3760-3855 整段只有一处 rgwWeaponSound）
        // 正常流程的喊声已由 performAction 按动画锚点排程（见上，含双击两圈）；
        // 这里只兜底未走 performAction 的零散路径（如反击），按圈计数：
        // 全体攻击（AOE）单轮打多个目标只算一圈，仍只喊一次（与原版一致）。
        if (subject && subject.isActor && subject.isActor() && action &&
            action.isAttack && action.isAttack() && !action._palAttackMate &&
            subject.hp > 0 && !action._palShoutScheduled) {
            const rounds = Math.max(1, Math.min(2,
                action.numRepeats ? action.numRepeats() : 1));
            subject._palAtkSeCount = (subject._palAtkSeCount || 0) + 1;
            const round = subject._palAtkSeCount;
            if (round <= rounds) {
                const shout = result.critical
                    ? Se.actor(subject, "criticalSound")
                    : Se.actor(subject, "attackSound");
                const gap = round > 1 && window.PalBattleAnim && PalBattleAnim.swingMs
                    ? (PalBattleAnim.swingMs() || 0) : 0;
                if (gap > 0) Se.playAt(shout, gap);
                else Se.play(shout);
            }
        }

        // 敌人倒下音由撤场触发。我方混乱误伤在原版没有死亡音。
        if (result.hpDamage > 0 && target.isActor() && target.hp <= 0 &&
            !action?._palEnemyMotion && !action?._palAttackMate) {
            Se.playAt(Se.actor(target, "deathSound"), Se.hitDelay());
        }
    };

    // 每次行动开始清掉「本次攻击已喊过圈数」的计数
    const _actionStart = Game_Battler.prototype.performActionStart;
    Game_Battler.prototype.performActionStart = function (action) {
        this._palAtkSeCount = 0;
        if (_actionStart) _actionStart.call(this, action);
    };

    //=========================================================================
    // 逃跑（battle.c 1397 敌人逃 / 1459 我方逃，两边都是 45）
    // 45 只在成功逃跑的演出里播；失败尝试不播。
    // 菜单/Q 的排队逃跑走 onEscapeSuccess，不经过旧 processEscape 包装，
    // 因此把播放挂在成功钩子上，而不是 processEscape 入口。
    //=========================================================================
    const _onEscapeSuccess = BattleManager.onEscapeSuccess;
    BattleManager.onEscapeSuccess = function () {
        Se.play(45);
        return _onEscapeSuccess.call(this);
    };

})();
