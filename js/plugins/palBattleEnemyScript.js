/*:
 * @target MZ
 * @plugindesc [v1.0] 仙剑98柔情版敌方战斗脚本系统（OnTurnStart/OnReady/OnBattleEnd 三钩子 VM：条件换招/召唤/变身/分裂/逃跑/掉落）+ 战后自动恢复 + 开场死者 1 血
 * @author AI Assistant
 *
 * @help
 * 复刻 sdlpal script.c 的触发脚本解释器（PAL_RunTriggerScript）在战斗中的三个
 * 敌方钩子（battle.c:1613-1615 / fight.c:1184-1189, 1226-1227, 1689-1690）：
 *
 *   OnTurnStart  战斗开场一次 + 每轮末对存活敌人各一次（经典分支 fight.c:1689）
 *   OnReady      敌人每次出手前（原版 kFighterCom 状态），脚本用 0x0067 动态换招、
 *                0x009E 召唤、0x009F 变身、0x009C 分裂、0xFFFF 换 0xFFFF 则跳过行动
 *   OnBattleEnd  胜利结算时（battle.c:1336），0x001F 往背包塞掉落物
 *
 * 脚本是【有状态】的：返回值 = 下次进入点（0x0001 停在下一行 / 0x0002 跳到指定行），
 * 拜月教主等大段循环脚本依赖这个语义，不能当无状态函数跑。
 *
 * 数据：data/PalEnemyScripts.json（tools/pal_export_enemy_scripts.py 生成，
 * 来源 D:\仙剑逆向拆解 逆向数据 + 原版 MSG_chs.txt / Data.mkf）。
 *
 * 另有三个独立于脚本系统的原版机制也在这里（都挂在战斗流程上）：
 *   · 战后自动恢复 battle.c:1342-1371：全体（含死亡）HP/MP 补缺口一半 → 死者半血复活
 *   · 开场死者 1 血 battle.c:1567-1577：进场时 HP=0 的队员置 1 血并清傀儡
 *   · 敌人混乱 fight.c:4591-4655：只打同伴，只剩自己则跳过行动
 *
 * 演出类指令（过场淡入/音乐/对话框美化）按报告结论降级：文本进战斗日志，其余 no-op。
 * 必须排在 palBattleCore.js / palBattleSkillFx.js 之后加载。
 */

(() => {
    const PalES = (window.PalEnemyScript = {});

    const randInt = (a, b) => Math.floor(a + Math.random() * (b - a + 1));
    const s16 = v => (v > 32767 ? v - 65536 : v); // WORD -> SHORT

    const BASIC_ATTACK_SKILL_ID = 236;
    const SEAL_STATE_ID = 6;            // 咒封
    const CONFUSE_STATES = [9, 11];     // 疯魔 / 疯魔5
    const SLEEP_STATES = [10, 19];      // 昏睡3 / 昏睡5
    const PARA_STATES = [4, 5, 7];      // 定身系
    const MAX_ENEMIES_IN_TEAM = 5;      // 原版 MAX_ENEMIES_IN_TEAM

    //=========================================================================
    // 数据加载：data/PalEnemyScripts.json → window.$palEnemyScripts
    //=========================================================================

    const _DataManager_loadDatabase = DataManager.loadDatabase;
    DataManager.loadDatabase = function () {
        _DataManager_loadDatabase.call(this);
        this._palEsLoaded = false;
        const xhr = new XMLHttpRequest();
        xhr.open("GET", "data/PalEnemyScripts.json");
        xhr.overrideMimeType("application/json");
        xhr.onload = () => {
            try {
                window.$palEnemyScripts = JSON.parse(xhr.responseText);
            } catch (e) {
                console.warn("[palBattleEnemyScript] PalEnemyScripts.json 解析失败", e);
                window.$palEnemyScripts = null;
            }
            this._palEsLoaded = true;
        };
        xhr.onerror = () => {
            console.warn("[palBattleEnemyScript] PalEnemyScripts.json 加载失败（未运行导出工具？）");
            window.$palEnemyScripts = null;
            this._palEsLoaded = true;
        };
        xhr.send();
    };

    const _DataManager_isDatabaseLoaded = DataManager.isDatabaseLoaded;
    DataManager.isDatabaseLoaded = function () {
        return _DataManager_isDatabaseLoaded.call(this) && this._palEsLoaded;
    };

    const DATA = () => window.$palEnemyScripts || null;

    //=========================================================================
    // 敌人脚本槽初始化（Game_Enemy.setup 时挂 _palScr / _palVMMagic）
    //=========================================================================

    // projectEnemyId -> 原版敌人对象 id（0x0091「同类第一个」判定用）
    let _objByEnemyId = null;
    PalES.objIdOf = function (enemyId) {
        const d = DATA();
        if (!d) return 0;
        if (!_objByEnemyId) {
            _objByEnemyId = {};
            for (const eid in d.enemies) _objByEnemyId[eid] = d.enemies[eid].obj;
            for (const obj in d.enemyObj) _objByEnemyId[d.enemyObj[obj]] = Number(obj);
        }
        return _objByEnemyId[String(enemyId)] || 0;
    };

    PalES.setup = function (enemy) {
        enemy._palScr = null;
        enemy._palVMMagic = null;
        enemy._palObjId = 0;
        enemy._palObjName = null;
        const d = DATA();
        if (!d || !enemy.enemy) return;
        const eid = enemy.enemyId();
        enemy._palObjId = PalES.objIdOf(eid);
        const ent = d.enemies[String(eid)];
        if (ent) {
            enemy._palScr = { turn: ent.turn || 0, ready: ent.ready || 0, end: ent.end || 0 };
        }
        PalES.applyScriptOverrides(enemy);
        PalES.resetMagic(enemy);
    };

    PalES.resetMagic = function (enemy) {
        const meta = PalBattleCore.enemyMeta(enemy);
        const obj = meta?.mg;
        // 同一个动画号可以对应多个法术对象。只有自建敌人缺少 mg 时才读行动表。
        const fallback = enemy.enemy().actions?.find(a => a.skillId !== BASIC_ATTACK_SKILL_ID);
        enemy._palVMMagic = {
            skill: obj == null ? (fallback?.skillId || 0)
                : obj === 0xFFFF ? obj : (DATA().magicObj[obj] || 0),
            rate: meta ? (meta.magicRate || 0) : 0
        };
    };

    // 0x0090 对对象脚本表的改写是跨战斗持久的（原版改的是
    // gpGlobals->g.rgObject[obj].rgwData[]，下次进入战斗才重新复制）。
    // 存在 Game_System 上，随存档保留；新游戏自然清空。
    // WORD2=OnTurnStart, WORD3=OnBattleEnd, WORD4=OnReady。
    PalES.applyScriptOverrides = function (enemy) {
        const ov = $gameSystem && $gameSystem._palObjectScriptOverrides;
        if (!ov) return;
        const hit = ov[String(enemy._palObjId)];
        if (!hit) return;
        if (!enemy._palScr) enemy._palScr = { turn: 0, ready: 0, end: 0 };
        if (hit[2] !== undefined) enemy._palScr.turn = hit[2];
        if (hit[3] !== undefined) enemy._palScr.end = hit[3];
        if (hit[4] !== undefined) enemy._palScr.ready = hit[4];
    };

    // 同一敌人数据 ID 可能对应两个原版对象（女飞贼对象 478/479）。
    // 项目 Troops 成员上的 palObjId 用来保留对象身份；对象自身的脚本/名字优先。
    PalES.applyObjectIdentity = function (enemy, objId) {
        const d = DATA();
        const oid = Number(objId);
        if (!d || !oid) return false;
        enemy._palObjId = oid;
        if (d.objScripts?.[oid]) {
            const ent = d.objScripts[String(oid)];
            enemy._palScr = ent
                ? { turn: ent.turn || 0, ready: ent.ready || 0, end: ent.end || 0 }
                : null;
        }
        if (d.objNames && d.objNames[String(oid)] !== undefined) {
            enemy._palObjName = d.objNames[String(oid)];
        }
        PalES.applyScriptOverrides(enemy);
        return true;
    };

    const _Game_Enemy_setup = Game_Enemy.prototype.setup;
    Game_Enemy.prototype.setup = function (enemyId, x, y) {
        _Game_Enemy_setup.call(this, enemyId, x, y);
        PalES.setup(this);
    };

    const _Game_Enemy_originalName = Game_Enemy.prototype.originalName;
    Game_Enemy.prototype.originalName = function () {
        return this._palObjName || _Game_Enemy_originalName.call(this);
    };

    // Game_Enemy 构造时只能拿到 enemyId；同一 enemyId 的对象身份保存在
    // Troop 成员的 palObjId 上。构造后再按对象重挂脚本/名字并重算唯一名。
    const _Game_Troop_setup = Game_Troop.prototype.setup;
    Game_Troop.prototype.setup = function (troopId) {
        _Game_Troop_setup.call(this, troopId);
        const troop = this.troop();
        if (!troop || !troop.members) return;
        const d = DATA();
        const layout = d?.formations?.[troopId];
        const slots = layout?.map((obj, slot) => ({ obj, slot })).filter(s => s.obj);
        const matches = slots && slots.length === this._enemies.length &&
            slots.every((s, i) => d.enemyObj[s.obj] === this._enemies[i].enemyId());
        this._palCapacity = matches ? layout.length : MAX_ENEMIES_IN_TEAM;
        this._palDialogue = {};
        // 保留编辑器改过的正文、头像、窗口位置。只接管带自动生成标记、
        // 且逐行结构仍匹配的页；编辑器改头像/位置不需要改脚本。
        this._palDialogueMeta = {};
        const ids = [...new Set(troop.members.map(m => m.enemyId))].flatMap(id => d?.dialogueIds?.[id] || []);
        for (const [index, page] of troop.pages.entries()) {
            const marker = page.list[0];
            if (marker?.code !== 108 || !marker.parameters[0]?.startsWith("【PAL98对白·自动生成】")) continue;
            if (!ids.length) continue;
            let meta = null;
            let i = 0;
            let valid = true;
            for (const c of page.list) {
                if (c.code === 101) {
                    // MZ Show Text：头像名、头像格、背景、窗口位置、说话人
                    meta = {
                        faceName: c.parameters[0] || "",
                        faceIndex: c.parameters[1] || 0,
                        positionType: c.parameters[3] ?? 2,
                        speakerName: c.parameters[4] || ""
                    };
                } else if (c.code === 401) {
                    if (!meta || i >= ids.length) { valid = false; break; }
                    const id = ids[i++];
                    this._palDialogue[id] = c.parameters[0];
                    this._palDialogueMeta[id] = meta;
                }
            }
            if (!valid || i !== ids.length) continue;
            this._eventFlags[index] = true; // 避免第 0 回合重复播放、重掷概率或错误逃走
        }
        let j = 0;
        let changed = false;
        for (const member of troop.members) {
            if (!$dataEnemies[member.enemyId]) continue;
            const enemy = this._enemies[j++];
            if (!enemy) continue;
            const entry = matches ? slots[j - 1] : null;
            enemy._palSlot = entry?.slot ?? j - 1;
            const obj = member.palObjId ?? entry?.obj;
            if (obj && PalES.applyObjectIdentity(enemy, obj)) changed = true;
        }
        if (changed) {
            this._namesCount = {};
            for (const e of this._enemies) {
                e._letter = "";
                e._plural = false;
            }
            this.makeUniqueNames();
        }
    };

    //=========================================================================
    // 隐身（隐蛊）：敌人停摆、敌方脚本停摆（fight.c 1213/1680）
    //   回合数存在 $gameTroop 上，palSpecialArts 的隐蛊写入，每场战斗开始清零
    //=========================================================================

    PalES.hiding = function () {
        return ($gameTroop && ($gameTroop._palHiding | 0)) > 0;
    };

    //=========================================================================
    // 脚本 VM（PAL_RunTriggerScript 战斗子集）
    //
    // 语义对照 script.c：
    //   0x0000 停，恢复点不变          0x0001 停，恢复点=pc+1
    //   0x0002 停，恢复点=o1           0x0003 pc=o1 继续
    //   0x0006 rand(1,100)>=o1 → pc=o2（o2=0 即退出且恢复点不变），否则 pc++
    //   0x00A2 pc += rand(0, o1-1) + 1
    //=========================================================================

    const _warnedOps = new Set();
    const warnOp = (op, pc) => {
        if (_warnedOps.has(op)) return;
        _warnedOps.add(op);
        console.warn("[palBattleEnemyScript] 未实现指令 0x%s @%d（按 no-op 跳过）",
            op.toString(16).toUpperCase().padStart(4, "0"), pc);
    };

    // 战斗场景内，原版脚本在消息、召唤和光效处同步等待。仅挂起解释器，
    // 让 MZ 正常刷新窗口和精灵。没有场景的逻辑测试直接执行数值分支。
    let pending = null;
    PalES.isRunning = () => !!pending;
    const visible = () => SceneManager._scene instanceof Scene_Battle && !!SceneManager._scene._spriteset;
    const tick = () => 40 / (window.PAL98_SPEED || 1);
    function resume(sequence) {
        pending = sequence.next().done ? null : sequence;
    }
    const update = BattleManager.update;
    BattleManager.update = function (active) {
        if (pending) {
            if (!$gameMessage.isBusy()) resume(pending);
            return;
        }
        update.call(this, active);
    };

    function* timed(ms, draw) {
        const start = performance.now();
        for (;;) {
            const ratio = Math.min(1, (performance.now() - start) / ms);
            if (draw) draw(ratio);
            if (ratio >= 1) return;
            yield;
        }
    }

    // 0x005C。回合内的敌方动作和下一轮脚本都必须等过场完成。
    function* fadeParty(hide) {
        if (!visible()) return;
        const troop = $gameTroop;
        yield* timed(PalBattleAnim.fadeMs(), ratio => {
            troop._palHideOpacity = Math.round(255 * (hide ? 1 - ratio : ratio));
        });
        troop._palHideOpacity = null;
    }

    PalES.enterHiding = function (rounds) {
        const hidden = PalES.hiding();
        $gameTroop._palHiding = rounds;
        if (!hidden) resume(fadeParty(true));
    };

    function* revealParty() {
        yield* fadeParty(false);
        yield* turnScripts();
    }

    function* awaken(index) {
        const sprites = $gameParty.battleMembers().map(a => PalES.spriteOf(a));
        const caster = sprites[index - 1];
        if (caster) {
            const steps = PalBattleAnim.buildActorMagic(caster);
            const pre = steps.slice(0, steps.findIndex(s => s.spell));
            PalBattleAnim.runSeq(caster, pre);
            while (PalBattleAnim.isBusy(caster)) yield;
            PalBattleAnim.runSeq(caster, [{frame:6}, {wait:5*tick()}]);
        }
        const tint = n => {
            for (const sp of sprites) sp?.setColorTone(PalBattleMagic.rampTone(n));
        };
        yield* timed(5 * tick(), p => tint(2 * Math.min(4, Math.floor(5*p))));
        if (caster) caster.startMove(0, 0, 0);
        yield* timed(PalBattleMagic.SUMMON_FADE_MS, p => tint(Math.round(8*(1-p))));
    }

    function* changeForm(enemy, object, show) {
        const sp = show && PalES.spriteOf(enemy);
        let ghost = null;
        if (sp?.bitmap && sp.parent) {
            yield* timed(6 * tick(), p => sp.setColorTone(PalBattleMagic.rampTone(2*Math.min(5,Math.floor(6*p)))));
            ghost = new Sprite(sp.bitmap);
            ghost.anchor.copyFrom(sp.anchor);
            ghost.scale.copyFrom(sp.scale);
            ghost.position.copyFrom(sp.position);
            ghost.setColorTone(PalBattleMagic.rampTone(10));
            sp.parent.addChildAt(ghost, sp.parent.getChildIndex(sp)+1);
            sp.setColorTone([0,0,0,0]);
        }
        PalES.transform(enemy, object);
        if (ghost) {
            try {
                yield* timed(PalBattleMagic.SUMMON_FADE_MS, p => { ghost.opacity = Math.round(255*(1-p)); });
            } finally {
                ghost.parent?.removeChild(ghost);
                ghost.destroy();
            }
        }
    }

    function* turnScripts() {
        // 原版按槽号遍历。分裂可能改变最大槽，刚生成在较早空位的敌人不重复跑。
        for (let i = 0; i < ($gameTroop._palCapacity ?? MAX_ENEMIES_IN_TEAM); i++) {
            const e = occupants()[i];
            if (e?.isAlive() && e._palScr?.turn) yield* trigger(e, "turn");
            if (BattleManager.isAborting()) break;
        }
    }

    PalES.run = function (enemy, slot) {
        if (!pending) resume(trigger(enemy, slot));
    };

    function* trigger(enemy, slot) {
        const show = slot !== "end" && visible();
        let position = 2;
        let faceId = 0;
        const d = DATA();
        const scr = enemy._palScr;
        if (!d || !scr || !scr[slot]) return;
        if (slot !== "end" && PalES.hiding()) return; // 隐身中敌方脚本停摆
        let pc = scr[slot];
        let ret = pc;                    // wNextScriptEntry：只有 0x0001/0x0002 会改
        let guard = 0;
        while (pc > 0 && guard++ < 2000) {
            const e = d.scripts[pc];
            if (!e) break;
            const op = e[0], o1 = e[1], o2 = e[2], o3 = e[3];
            switch (op) {
                case 0x0000: pc = 0; break;
                case 0x0001: ret = pc + 1; pc = 0; break;
                case 0x0002: ret = o1; pc = 0; break;
                case 0x0003: pc = o1; break;
                case 0x0006: pc = (randInt(1, 100) >= o1) ? o2 : pc + 1; break;
                case 0x00A2: pc = pc + 1 + randInt(0, Math.max(0, o1 - 1)); break;

                // ---- 决策 ----
                case 0x0067: { // 换招：o1=仙术对象 id；0=只普攻；0xFFFF=不行动；o2=概率（0→10）
                    if (o1 === 0) {
                        enemy._palVMMagic = { skill: 0, rate: o2 || 10 };
                    } else if (o1 === 0xFFFF) {
                        enemy._palVMMagic = { skill: 0xFFFF, rate: o2 || 10 };
                    } else {
                        const sid = d.magicObj[String(o1)];
                        if (sid) {
                            enemy._palVMMagic = { skill: sid, rate: o2 || 10 };
                        } else {
                            console.warn("[palBattleEnemyScript] 0x0067 未映射仙术对象", o1);
                        }
                    }
                    pc++;
                    break;
                }
                case 0x0091: { // 不是同类第一个存活 → 跳 o1
                    const earlier = $gameTroop.aliveMembers().some(m =>
                        m._palObjId === enemy._palObjId && slotOf(m) < slotOf(enemy));
                    pc = earlier ? o1 : pc + 1;
                    break;
                }
                case 0x0079: { // 某角色在队 → pc=o2（o1=名字词 id，36+i=角色索引，项目 actorId=索引+1）
                    const actor = $gameActors.actor(o1 - 35);
                    const inParty = actor && $gameParty.battleMembers().indexOf(actor) >= 0;
                    pc = inParty ? o2 : pc + 1;
                    break;
                }

                // ---- 战场行为 ----
                case 0x009E: { // 召唤：o1=敌人对象（0/FFFF=自己），o2=数量（0→1），失败跳 o3
                    const ok = PalES.summon(enemy, o1, Math.max(1, s16(o2)));
                    if (show && ok) yield; // palBattleMagic 等待两段淡入淡出
                    pc = (!ok && o3 !== 0) ? o3 : pc + 1;
                    break;
                }
                case 0x009F: // 变身：o1=敌人对象，保留 HP；眠/定/乱/隐身时跳过
                    if (!PalES.hiding() && !PalES.hasAnyState(enemy, [...SLEEP_STATES, ...PARA_STATES, ...CONFUSE_STATES])) {
                        yield* changeForm(enemy, o1, show);
                    }
                    pc++;
                    break;
                case 0x009C: { // 分裂：o1=份数（0→1），仅余 1 敌且 HP>1；失败跳 o2
                    const ok = PalES.divide(enemy, o1 <= 0 ? 1 : o1);
                    if (show && ok) {
                        // script.c 2842–2867：各分身从本体处出发，十次取剩余距离的一半。
                        const parts = $gameTroop.aliveMembers().map(e => ({
                            sp: PalES.spriteOf(e), dx: enemy.screenX()-e.screenX(), dy: enemy.screenY()-e.screenY()
                        }));
                        yield* timed(10 * tick(), p => {
                            const scale = 2 ** (Math.floor(10*p)+1);
                            for (const {sp,dx,dy} of parts) sp?.startMove(3*Math.floor(dx/3/scale),3*Math.floor(dy/3/scale),0);
                        });
                        for (const {sp} of parts) sp?.startMove(0,0,0);
                        yield* timed(tick());
                    }
                    pc = (!ok && o2 !== 0) ? o2 : pc + 1;
                    break;
                }
                case 0x0069: // 敌方全体逃跑（剧情战：蝶精彩依/蛇女灵儿/绿叶小妖）→ 战斗终止
                    if (show) {
                        PalBattleCore.playPalSe(45);
                        const sprites = $gameTroop.aliveMembers().map(PalES.spriteOf).filter(Boolean);
                        const distance = Math.max(15, ...sprites.map(s => s.x + s.width));
                        yield* timed(Math.ceil(distance / 15) * 10, p => {
                            for (const sp of sprites) sp.startMove(-15 * Math.ceil(p*distance/15), 0, 0);
                        });
                        yield* timed(500);
                    }
                    PalES.enemyEscapeAll(show);
                    pc++;
                    break;
                case 0x0089: // 设战斗结果（观测值全为 0=Terminated；3=胜 1=负 FFFF=逃 仅兜底）
                    PalES.setBattleResult(o1);
                    pc++;
                    break;
                case 0x001F: // 掉落：o1=道具对象 ×(o2||1) → 塞进胜利面板奖励列表
                    PalES.gainDrop(o1, o2 || 1);
                    pc++;
                    break;

                // ---- 剧情战对玩家的直接操作（明王觉醒等）----
                case 0x0019: PalES.changePlayerAttr(o1, s16(o2), o3); pc++; break;
                case 0x001D: // 全体 HP/MP += o2/o3（仅观测到全体分支）
                    if (o1) {
                        for (const a of $gameParty.battleMembers()) {
                            if (a.hp === 0) continue;
                            a.gainHp(s16(o2));
                            a.gainMp(s16(o2)); // script.c 935 两项均取 operand[1]
                        }
                    }
                    pc++;
                    break;
                case 0x0022: // 复活：全体死者 HP=最大×o2/10 + 解毒 + 清状态
                    if (o1) {
                        for (const a of $gameParty.battleMembers()) {
                            if (a.isDead()) {
                                a.removeState(a.deathStateId());
                                a.setHp(Math.floor(a.mhp * o2 / 10));
                                if (window.PalSkillFx) PalSkillFx.cureAllPoison(a);
                                for (let i = 0; i < 9; i++) PalSkillFx.removePalStatus(a, i);
                            }
                        }
                    }
                    pc++;
                    break;
                case 0x0092:
                    if (show) yield* awaken(o1);
                    pc++;
                    break;
                case 0x0090: { // 改写对象脚本表（script.c:2605-2611）：rgwData[2+o3] = o2
                    if (o1 > 0) {
                        const ov = ($gameSystem._palObjectScriptOverrides ||
                            ($gameSystem._palObjectScriptOverrides = {}));
                        const key = String(o1);
                        if (!ov[key]) ov[key] = {};
                        ov[key][2 + o3] = o2;
                    }
                    pc++;
                    break;
                }

                // ---- 演出类（script.c:3269/3391-3470）----
                // 胜利掉落文本由结算面板统一显示；战斗中按真实 PC 分页。
                case 0xFFFF: {
                    const lines = [];
                    const firstId = d.scripts[pc][1];
                    do {
                        const id = d.scripts[pc++][1];
                        const raw = $gameTroop._palDialogue?.[id] ?? d.msg[id] ?? "";
                        const text = raw.replace(/\$\d{2}/g, "").replace(/~\d+\s*$/, "").trim();
                        if (text) lines.push(text);
                    } while (d.scripts[pc]?.[0] === 0xFFFF);
                    if (show && lines.length) {
                        while ($gameMessage.isBusy()) yield;
                        // 自动对白页是编辑器可见的配置源：文本、头像、窗口位置都以
                        // Troops.json 的 Show Text 为准。只有页被删/结构被改到无法
                        // 对应时，才回退到脚本里的 RGM 脸谱号。
                        const dbMeta = $gameTroop._palDialogueMeta &&
                            $gameTroop._palDialogueMeta[firstId];
                        if (dbMeta) {
                            const dbPosition = Number(dbMeta.positionType);
                            $gameMessage.setPositionType(Number.isFinite(dbPosition)
                                ? dbPosition : position);
                            $gameMessage.setFaceImage(dbMeta.faceName || "",
                                dbMeta.faceIndex || 0);
                            $gameMessage.setSpeakerName(dbMeta.speakerName || "");
                        } else {
                            $gameMessage.setPositionType(position);
                            const faceInfo = window.Pal98Face ? window.Pal98Face.info(faceId) : null;
                            $gameMessage.setFaceImage(faceInfo ? faceInfo.faceName : "",
                                faceInfo ? faceInfo.faceIndex : 0);
                            $gameMessage.setSpeakerName("");
                        }
                        for (const line of lines) $gameMessage.add(line);
                        yield;
                    }
                    break;
                }
                // fight.c / script.c 0x003B：居中、无脸；0x003C：上方、o1=脸谱；
                // 0x003D：下方、o1=脸谱；0x003E：居中提示、无脸。
                case 0x003B: case 0x003E: position = 1; faceId = 0; pc++; break;
                case 0x003C: position = 0; faceId = o1; pc++; break;
                case 0x003D: position = 2; faceId = o1; pc++; break;
                case 0x0085:
                    if (show && o1) yield* timed(o1 * 80);
                    pc++;
                    break;
                case 0x0005:
                case 0x008E:
                case 0x0043:
                case 0x0077:
                case 0x0068:   // 「敌方回合才跳」：脚本钩子不在敌方行动中触发 → 恒不跳
                    pc++;
                    break;
                case 0x0047: PalBattleCore.playPalSe(o1); pc++; break; // 音效

                default:
                    warnOp(op, pc);
                    pc++;
                    break;
            }
        }
        scr[slot] = ret;
        if (guard >= 2000) console.warn("[palBattleEnemyScript] 脚本死循环保护 @", enemy.name());
    }

    PalES.hasAnyState = function (battler, ids) {
        return ids.some(id => battler.isStateAffected(id));
    };

    PalES.battleText = function (text) {
        const lw = BattleManager._logWindow;
        if (lw && text) {
            lw.push("addText", text);
            // 过场对白需要停顿才看得见
            lw.push("wait");
        }
    };

    //=========================================================================
    // 召唤（0x009E，script.c:2872）
    //   原队形空位不足/ 隐身中 / 自身眠定乱 → 失败跳 o3
    //   召唤怪满状态进场、脚本从入口重新跑、音效 212
    //=========================================================================

    // MZ 的 enemy.index() 还被待执行动作和奖励使用。保留原数组，通过原版槽号
    // 查找最新占用者，复用空槽时覆盖旧脚本，已击倒敌人的经验及金钱仍保留。
    const slotOf = e => e._palSlot ?? e.index();
    const slotOrder = (a, b) => slotOf(a) - slotOf(b);
    function occupants() {
        const slots = [];
        for (const e of $gameTroop.members()) slots[slotOf(e)] = e;
        return slots;
    }

    function freeSlots(capacity) {
        const taken = new Set($gameTroop.aliveMembers().map(e => e._palSlot ?? e.index()));
        return Array.from({ length: capacity }, (_, i) => i).filter(i => !taken.has(i));
    }

    PalES.summon = function (caster, objId, count) {
        const d = DATA();
        if (!d) return false;
        if (PalES.hiding()) return false;
        if (PalES.hasAnyState(caster, [...SLEEP_STATES, ...PARA_STATES, ...CONFUSE_STATES])) return false;
        let enemyId;
        if (objId === 0 || objId === 0xFFFF) {
            enemyId = caster.enemyId();
        } else {
            enemyId = d.enemyObj[String(objId)];
        }
        if (!enemyId || !$dataEnemies[enemyId]) {
            console.warn("[palBattleEnemyScript] 召唤目标未映射 obj", objId);
            return false;
        }
        const spaces = freeSlots($gameTroop._palCapacity ?? MAX_ENEMIES_IN_TEAM);
        if (spaces.length < count) return false;
        const summoned = [];
        for (let i = 0; i < count; i++) {
            const e = new Game_Enemy(enemyId, caster.screenX(), caster.screenY());
            e._palSlot = spaces[i];
            PalES.applyObjectIdentity(e, objId && objId !== 0xFFFF ? objId : caster._palObjId);
            $gameTroop._enemies.push(e);
            // PAL_CLASSIC 在回合开始一次性排队，召唤和分裂不追加行动。
            summoned.push(e);
        }
        PalES.reposition();
        for (const e of summoned) PalES.createSprite(e);
        $gameTroop.makeUniqueNames();
        if (window.PalBattleMagic && typeof PalBattleMagic.startEnemySummonAppear === "function") {
            PalBattleMagic.startEnemySummonAppear(summoned);
        }
        PalBattleCore.playPalSe(212);
        PalES.battleText(caster.name() + "召唤了帮手！");
        return true;
    };

    // battle.c 936，Data.mkf[13] 为 pos[槽号][最大槽号]，纵向偏移为有符号值。
    PalES.reposition = function () {
        const d = DATA();
        const last = $gameTroop._palCapacity - 1;
        for (const e of $gameTroop.aliveMembers()) {
            const pos = d?.enemyPos?.[slotOf(e) * 5 + last];
            if (!pos || !pos[0]) continue;
            e._screenX = pos[0] * 3;
            e._screenY = (pos[1] + s16(d.enemyYOffset[e.enemyId()] || 0)) * 3;
            PalES.spriteOf(e)?.setHome(e._screenX, e._screenY);
        }
    };

    PalES.spriteOf = function (enemy) {
        if (window.PalBattleAnim && PalBattleAnim.spriteOf) return PalBattleAnim.spriteOf(enemy);
        const scene = SceneManager._scene;
        const ss = scene && scene._spriteset;
        if (!ss || !ss._enemySprites) return null;
        return ss._enemySprites.find(sp => sp._enemy === enemy) || null;
    };

    PalES.createSprite = function (enemy) {
        const scene = SceneManager._scene;
        const ss = scene && scene._spriteset;
        if (!ss || !ss._battleField) return;
        const sp = new Sprite_Enemy(enemy);
        ss._enemySprites.push(sp);
        ss._enemySprites.sort(ss.compareEnemySprite.bind(ss));
        // 插入相邻敌人的图层，避免遮住玩家、指示器和施法效果。
        const index = ss._enemySprites.indexOf(sp);
        const next = ss._enemySprites[index + 1];
        const prev = ss._enemySprites[index - 1];
        const at = next ? ss._battleField.getChildIndex(next)
            : prev ? ss._battleField.getChildIndex(prev) + 1 : ss._battleField.children.length;
        ss._battleField.addChildAt(sp, at);
    };

    //=========================================================================
    // 变身（0x009F，script.c:2956）：换对象、保留当前 HP、【脚本指针不变】
    //=========================================================================

    // 变身复制 ENEMY 后单独写回旧体力。小土鬼可带着 650 HP 变为初始
    // 440 HP 的肥肥。后续 refresh 也不能把剩余体力直接截到 440。
    const _enemyRefresh = Game_Enemy.prototype.refresh;
    Game_Enemy.prototype.refresh = function () {
        const hp = this._hp;
        _enemyRefresh.call(this);
        if (this._palShapeCeiling) {
            if (hp > this.mhp) this._hp = Math.min(hp, this._palShapeCeiling);
            else this._palShapeCeiling = 0;
        }
    };

    PalES.transform = function (enemy, objId) {
        const d = DATA();
        const enemyId = d && d.enemyObj[String(objId)];
        if (!enemyId || !$dataEnemies[enemyId]) {
            console.warn("[palBattleEnemyScript] 变身目标未映射 obj", objId);
            return;
        }
        const hp = enemy.hp;
        enemy._enemyId = enemyId;
        enemy._palObjId = Number(objId);
        enemy._palObjName = d.objNames?.[objId] || null;
        enemy._palStealLeft = undefined;
        PalES.resetMagic(enemy); // 0x009F 只替换敌人数据，保留三个脚本指针。
        enemy._letter = "";
        enemy._plural = false;
        enemy._palShapeCeiling = hp > enemy.mhp ? hp : 0;
        enemy.setHp(hp);
        PalES.reposition();
        // 状态保留（原版不清）；精灵重新加载
        const sp = PalES.spriteOf(enemy);
        if (sp) {
            // palBattleAnim 接管了 updateBitmap，需清掉其帧前缀及帧数缓存。
            sp._palBase = null;
            sp._palFrameFile = "";
            sp._palIdleT = 0;
            sp._palMaxFrame = (PalBattleCore.enemyMeta(enemy)?.pngs || 1) - 1;
            sp.updateFrame();
        }
        $gameTroop.makeUniqueNames();
        PalBattleCore.playPalSe(47);
        PalES.battleText(enemy.name() + "现出了原形！");
    };

    //=========================================================================
    // 分裂（0x009C，script.c:2778）：全场只剩 1 敌且 HP>1 才能分；
    //   分成 w+1 份，每份 (HP+w)/(w+1)；新个体继承当前脚本指针、法术及可偷数量
    //=========================================================================

    PalES.divide = function (enemy, w) {
        if ($gameTroop.aliveMembers().length !== 1 || enemy.hp <= 1) return false;
        const share = Math.floor((enemy.hp + w) / (w + 1));
        const copies = [];
        for (const slot of freeSlots(MAX_ENEMIES_IN_TEAM).slice(0, w)) {
            const e = new Game_Enemy(enemy.enemyId(), enemy._screenX, enemy._screenY);
            e._palSlot = slot;
            e._palObjId = enemy._palObjId;
            e._palObjName = enemy._palObjName;
            e._palScr = enemy._palScr && { ...enemy._palScr };
            e._palVMMagic = { ...enemy._palVMMagic };
            e._palStealLeft = enemy._palStealLeft;
            e._palShapeCeiling = enemy._palShapeCeiling;
            $gameTroop._enemies.push(e);
            copies.push(e);
        }
        enemy.setHp(share);
        $gameTroop._palCapacity = 1 + Math.max(...$gameTroop.aliveMembers().map(slotOf));
        PalES.reposition();
        for (const e of copies) {
            e.setHp(share);
            PalES.createSprite(e);
        }
        $gameTroop.makeUniqueNames();
        return true;
    };

    //=========================================================================
    // 敌方全体逃跑（0x0069 → PAL_BattleEnemyEscape，battle.c:1379）
    //   结果 = kBattleResultTerminated：无经验无结算，直接退出战斗
    //=========================================================================

    PalES.enemyEscapeAll = function (alreadyPlayed = false) {
        if (!alreadyPlayed) PalBattleCore.playPalSe(45);
        for (const e of $gameTroop.aliveMembers()) e.escape();
        BattleManager.abort();
    };

    // 0x0089 设战斗结果。观测到的脚本全部用 0（Terminated → abort）。
    PalES.setBattleResult = function (r) {
        if (r === 0 || r === 0xFFFF) {
            BattleManager.abort();
        } else if (r === 3) {
            for (const e of $gameTroop.aliveMembers()) e.die();
        } else if (r === 1) {
            BattleManager.processDefeat();
        } else {
            console.warn("[palBattleEnemyScript] 0x0089 未知战斗结果", r);
        }
    };

    //=========================================================================
    // 掉落（0x001F）：塞进 _rewards.items，由胜利面板统一发放（palBattleVictory）
    //=========================================================================

    PalES.gainDrop = function (objId, count) {
        const d = DATA();
        const ent = d && d.itemObj[String(objId)];
        if (!ent) {
            console.warn("[palBattleEnemyScript] 掉落道具未映射 obj", objId);
            return;
        }
        const item = ent[0] === "weapon" ? $dataWeapons[ent[1]]
            : ent[0] === "armor" ? $dataArmors[ent[1]]
                : $dataItems[ent[1]];
        if (!item || !BattleManager._rewards) return;
        for (let i = 0; i < count; i++) BattleManager._rewards.items.push(item);
    };

    //=========================================================================
    // 0x0019 改玩家属性（PLAYERROLES 平坦数组下标，global.h:299）
    //   观测来源：明王剧情战（灵儿觉醒：等级/上限/五围全面上调）
    //=========================================================================

    const ROLE_ATTR = {
        6: "level", 7: "mhp", 8: "mmp", 9: "hp", 10: "mp",
        17: "atk", 18: "mat", 19: "def", 20: "agi", 21: "luk"
    };
    PalES.changePlayerAttr = function (idx, delta, roleOp) {
        const key = ROLE_ATTR[idx];
        if (!key || roleOp === 0) { warnOp(0x19, idx); return; }
        const actor = $gameActors.actor([0, 1, 2, 3, 5, 4, 6][roleOp]);
        if (!actor) return;
        switch (key) {
            case "level": PalExperience.shiftScriptLevel(actor, delta); break;
            case "hp": actor.gainHp(delta); break;
            case "mp": actor.gainMp(delta); break;
            case "mhp": actor.addParam(0, delta); break;
            case "mmp": actor.addParam(1, delta); break;
            case "atk": actor.addParam(2, delta); break;
            case "mat": actor.addParam(4, delta); break;
            case "def": actor.addParam(3, delta); break;
            case "agi": actor.addParam(6, delta); break;
            case "luk": actor.addParam(7, delta); break;
        }
    };

    //=========================================================================
    // 敌人混乱（fight.c 4591-4655）：只打同伴；只剩自己 → 跳过行动
    //   str=攻+(等级+6)×6，def=目标防+(目标等级+6)×4，base×2/物理抗性，至少 1
    //=========================================================================

    PalES.isConfused = function (b) {
        return PalES.hasAnyState(b, CONFUSE_STATES);
    };

    PalES.makeConfuseActions = function (enemy) {
        const mates = $gameTroop.members().filter(m => m !== enemy && m.isAlive());
        if (mates.length === 0) {
            enemy.clearActions(); // 只剩自己 → 什么都不做
            return;
        }
        for (let i = 0; i < enemy.numActions(); i++) {
            const a = enemy.action(i);
            if (!a) continue;
            a.setAttack();
            a._palMateTarget = mates[randInt(0, mates.length - 1)];
        }
    };

    PalES.confuseDamage = function (subject, target) {
        const smeta = PalBattleCore.enemyMeta(subject);
        const tmeta = PalBattleCore.enemyMeta(target);
        const str = subject.atk + ((smeta ? smeta.lv : 0) + 6) * 6;
        const def = target.def + ((tmeta ? tmeta.lv : 0) + 6) * 4;
        const res = tmeta ? (tmeta.physRes || 0) : 0;
        let dmg = PalBattleCore.baseDamage(str, def) * 2;
        if (res) dmg = Math.floor(dmg / res);
        return Math.max(1, dmg);
    };

    const _Game_Action_makeTargets = Game_Action.prototype.makeTargets;
    Game_Action.prototype.makeTargets = function () {
        if (this._palMateTarget) {
            // 敌人混乱打同伴；出手前目标已死则重选（fight.c 的兜底）
            let t = this._palMateTarget;
            const s = this.subject();
            if (!t.isAlive()) {
                const mates = $gameTroop.members().filter(m => m !== s && m.isAlive());
                if (mates.length === 0) return [];
                t = mates[randInt(0, mates.length - 1)];
                this._palMateTarget = t;
            }
            return this.repeatTargets([t]);
        }
        return _Game_Action_makeTargets.call(this);
    };

    const _Game_Action_makeDamageValue = Game_Action.prototype.makeDamageValue;
    Game_Action.prototype.makeDamageValue = function (target, critical) {
        const s = this.subject();
        if (this.isAttack() && s && s.isEnemy && s.isEnemy() && target && target.isEnemy && target.isEnemy()) {
            return PalES.confuseDamage(s, target);
        }
        return _Game_Action_makeDamageValue.call(this, target, critical);
    };

    //=========================================================================
    // 敌方行动决策（selectAllActions 最外层：本插件在 palBattleCore 之后加载）
    //
    // 原版在每次出手前才跑 OnReady、再在 PAL_BattleEnemyPerformAction 里按
    // wMagic/wMagicRate 判定本击施法还是普攻（fight.c:1716-1720,4655-4667）。
    // MZ 的 makeActions 发生在输入阶段，不能在这里完成真正的判定；这里只
    // 放一个与当前 wMagic 同步的占位，让行动列表/速度先建立。真正的
    // OnReady 与概率判定见下方 decideActionAtExecution（每次出手前调用）。
    //=========================================================================

    Game_Enemy.prototype.selectAllActions = function (actionList) {
        if (PalES.hiding()) {
            this.clearActions(); // 隐身中敌人全体停摆
            return;
        }
        if (PalES.isConfused(this)) {
            PalES.makeConfuseActions(this);
            return;
        }
        const ch = this._palVMMagic;
        const sealed = this.isStateAffected(SEAL_STATE_ID);
        const displaySkill = ch && ch.skill > 0 && ch.skill !== 0xFFFF && !sealed
            ? ch.skill : 0;
        for (let i = 0; i < this.numActions(); i++) {
            const a = this.action(i);
            if (!a) continue;
            a._palPass = false;
            // 占位不算真正的概率判定；执行前会重新按当前 _palVMMagic 判定。
            if (displaySkill) a.setSkill(displaySkill);
            else a.setAttack();
        }
    };

    // 0xFFFF 表示原版“本槽不行动”，不是普通攻击；只跳过这一槽，
    // 双动的另一槽仍保留。
    const _Game_Action_isValid = Game_Action.prototype.isValid;
    Game_Action.prototype.isValid = function () {
        if (this._palPass) return false;
        return _Game_Action_isValid.call(this);
    };

    // 每次敌方出手前调用（原版 PAL_BattleEnemyPerformAction 调用点）：
    //   1. 先跑 OnReady（眠/定/乱也会先跑 OnReady）；
    //   2. 然后才是睡眠/沉默/伤害或施法判定；
    //   3. wMagic!=0 且 RandomLong(0,9)<wMagicRate 且未封咒 → 施法；
    //      wMagic=0xFFFF → 本槽跳过；否则 → 普攻。
    PalES.decideActionAtExecution = function (enemy) {
        if (!enemy || !enemy.isEnemy || !enemy.isEnemy()) return;
        const action = enemy.currentAction();
        if (!action) return;
        if (PalES.hiding()) return;
        if (enemy._palScr?.ready && !action._palReadyWaiting) {
            PalES.run(enemy, 'ready');
            if (pending) {
                action._palReadyWaiting = true;
                return;
            }
        }
        action._palReadyWaiting = false;
        if (!enemy.canMove()) {
            action._palPass = true;
            return;
        }
        if (PalES.isConfused(enemy)) {
            const mates = $gameTroop.aliveMembers().filter(e => e !== enemy);
            action._palPass = !mates.length;
            action.setAttack();
            action._palMateTarget = mates.length ? mates[randInt(0, mates.length - 1)] : null;
            return;
        }
        action._palMateTarget = null;
        const ch = enemy._palVMMagic;
        const sealed = enemy.isStateAffected(SEAL_STATE_ID);
        const rolled = ch && ch.skill !== 0 &&
            randInt(0, 9) < (ch.rate || 0) && !sealed;
        action._palPass = false;
        if (rolled && ch.skill === 0xFFFF) {
            action._palPass = true;
        } else if (rolled) {
            action.setSkill(ch.skill);
        } else {
            action.setAttack();
        }
    };

    //=========================================================================
    // 三钩子的战斗流程挂载
    //=========================================================================

    // 隐身中：已排好的敌方行动也要拦下（原版 iHidingTime>0 时敌人时间表清零不行动）；
    // 正常时在真正出手前才跑 OnReady、选择施法/普攻。
    const _BattleManager_processTurn = BattleManager.processTurn;
    BattleManager.processTurn = function () {
        const s = this._subject;
        if (s && s.isEnemy && s.isEnemy()) {
            if (PalES.hiding()) {
                s.clearActions(); // processTurn 的 else 分支会干净地跳过
            } else {
                PalES.decideActionAtExecution(s);
                if (pending || this.isAborting()) return;
            }
        }
        _BattleManager_processTurn.call(this);
        // 逐动作队列：无效/跳过动作被移除后，MZ 会保留 _subject 并立刻
        // 处理剩余动作；这里释放 subject，让下一击等它自己的队列槽。
        if (s && this._subject === s && this._phase === "turn" &&
            s.currentAction()) {
            this._subject = null;
        }
    };

    //=========================================================================
    // 按动作拆分的行动队列（经典战斗 fight.c 1471-1493）
    //
    // MZ 每个战斗者只排一格，速度取多动作最小值，之后连续执行其全部动作；
    // 这里为每个动作各建一格，按动作自己的速度混排，双动敌人即可与玩家交错。
    //=========================================================================

    BattleManager.makeActionOrders = function () {
        const battlers = [];
        if (!this._preemptive) battlers.push(...$gameTroop.aliveMembers().sort(slotOrder));
        if (!this._surprise) battlers.push(...$gameParty.battleMembers());
        const slots = [];
        for (const b of battlers) {
            // 睡眠和定身不取消敌方 OnReady。玩家若在本轮内复活、解控或
            // 变成傀儡，在速度零的槽位普攻（fight.c 1505-1517）。
            if (b.isEnemy() && !b.numActions() && !PalES.hiding()) {
                const count = PalBattleCore.enemyMeta(b)?.dual ? 2 : 1;
                for (let i = 0; i < count; i++) {
                    const action = new Game_Action(b);
                    action.setAttack();
                    b._actions.push(action);
                }
            }
            const actions = b._actions || [];
            if (b.isActor() && !b.canMove()) {
                b.clearActions();
                b._palRecoveryAttack = true;
            } else if (b.isActor()) {
                b._palRecoveryAttack = false;
            }
            if (b._palRecoveryAttack || actions.length === 0) {
                b._speed = 0;
                slots.push({ battler: b, speed: 0 });
                continue;
            }
            let min = Infinity;
            for (const a of actions) {
                const sp = a.speed();
                if (sp < min) min = sp;
                slots.push({ battler: b, speed: sp });
            }
            b._speed = min === Infinity ? 0 : min;
        }
        // 同速时遵循原版逐对交换顺序（fight.c 1571），包括后方高速槽的换位。
        for (let i = 0; i < slots.length; i++) {
            for (let j = i + 1; j < slots.length; j++) {
                if (slots[i].speed < slots[j].speed) [slots[i], slots[j]] = [slots[j], slots[i]];
            }
        }
        this._actionBattlers = slots.map(s => s.battler);
    };

    // 队列里可能留下同一战斗者的多余槽位（隐身清空动作、动作被外部清掉等）。
    // 若动作已全部结束（state=done）则跳过，避免重复 onAllActionsEnd
    // 再扣一次状态/增益回合。
    BattleManager.getNextSubject = function () {
        for (;;) {
            let battler = this._actionBattlers.shift();
            if (!battler) return null;
            // 原版队列记录槽号。若未执行的旧槽已被补位，则由当前占用者行动。
            if (battler.isEnemy() && !battler.isAlive() && battler._palSlot != null) {
                battler = occupants()[battler._palSlot] || battler;
            }
            if (!battler.isBattleMember()) continue;
            // fight.c 3620、4112-4380：合体技真正发动后，之前选过指令的队友也停手。
            if (this._palThisTurnCoop && battler.isActor()) {
                battler.clearActions();
                continue;
            }
            const puppet = battler.isPalPuppet?.();
            if (!battler.isAlive() && !puppet) continue;
            // MZ 在中途受控时会清空动作。已排好的敌方槽仍需执行 OnReady。
            if (battler.isEnemy() && !battler.numActions() && !PalES.hiding()) {
                const placeholder = new Game_Action(battler);
                placeholder.setAttack();
                battler._actions.push(placeholder);
            }
            if (puppet || (battler.isActor() && battler.isConfused()) ||
                (battler._palRecoveryAttack && battler.canMove())) {
                const action = new Game_Action(battler);
                action.setAttack();
                action.setTarget(PalBattleCore.selectAutoTargetFrom(-1));
                battler._actions = [action];
                battler._palRecoveryAttack = false;
            }
            if (battler.numActions() === 0 && battler._actionState === "done") continue;
            return battler;
        }
    };

    // OnTurnStart：战斗开场跑一遍（原版 fTurnStart 初值 TRUE，battle.c:744 在首帧执行）
    // + 开场死人 1 血（battle.c:1567-1577）
    const _BattleManager_startBattle = BattleManager.startBattle;
    BattleManager.startBattle = function () {
        pending = null;
        _BattleManager_startBattle.call(this);
        $gameTroop._palHiding = 0; // 隐蛊效果不跨战斗
        $gameTroop._palHideOpacity = null;
        for (const a of $gameParty.battleMembers()) {
            if (a.hp <= 0 || a.isDead()) {
                a.removeState(a.deathStateId());
                a.setHp(1);
            }
        }
        resume(turnScripts());
    };

    // 多动战斗者的下一动作交给它自己的队列槽；不要在同一 _subject 上连续执行。
    // （OnTurnStart 已移到回合末，不再在每次敌方动作后推进。）
    const _BattleManager_endAction = BattleManager.endAction;
    BattleManager.endAction = function () {
        const subject = this._subject;
        _BattleManager_endAction.call(this);
        if (subject && this._subject === subject && subject.currentAction()) {
            this._subject = null;
        }
    };

    // 回合末 OnTurnStart（经典分支 fight.c 1668-1694）：
    //   先让毒/状态结算完（palBattleCore 的 endAllBattlersTurn 已在内层）；
    //   隐蛊计时 -1；若此时已不再隐身，则遍历存活敌人各跑一次 OnTurnStart。
    const _BattleManager_endAllBattlersTurn = BattleManager.endAllBattlersTurn;
    BattleManager.endAllBattlersTurn = function () {
        _BattleManager_endAllBattlersTurn.call(this);
        if (($gameTroop._palHiding | 0) > 0) {
            $gameTroop._palHiding--;
            if (!PalES.hiding()) resume(revealParty());
            return;
        }
        resume(turnScripts());
    };

    // OnBattleEnd：胜利结算时（battle.c:1336），掉落进 _rewards.items
    const _BattleManager_makeRewards = BattleManager.makeRewards;
    BattleManager.makeRewards = function () {
        _BattleManager_makeRewards.call(this);
        const slots = occupants();
        for (let i = 0; i < ($gameTroop._palCapacity ?? slots.length); i++) {
            const e = slots[i];
            if (e?._palScr?.end) PalES.run(e, "end");
        }
    };

    // 战后自动恢复（battle.c:1342-1371，PAL98 走 #if 1 经典分支）：
    //   全体（含死亡）HP/MP 各补缺口的一半 → 死者以半血复活
    const _BattleManager_endBattle = BattleManager.endBattle;
    BattleManager.endBattle = function (result) {
        if (result === 0) {
            for (const a of $gameParty.battleMembers()) {
                // 死者从零计算缺口，避免先移除死亡状态使奇数上限多回一点。
                a.gainHp(Math.floor((a.mhp - a.hp) / 2));
                a.gainMp(Math.floor((a.mmp - a.mp) / 2));
            }
        }
        pending?.return();
        pending = null;
        _BattleManager_endBattle.call(this, result);
    };

})();
