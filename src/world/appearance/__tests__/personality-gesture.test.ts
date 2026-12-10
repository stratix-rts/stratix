/**
 * 单测：人设个性动作的叠加姿态（task_210_03_01）——
 *   固化 world/appearance/unit-animation.ts 的手势瞬态口径：
 *   窗口边界（t=0 有值 / 到点即无）、三条曲线（敬礼半正弦 / 转圈一整圈 / 挠头衰减摆头）、
 *   动效降级（静态峰值帧）、离线全停，以及**手势不改变任何既有姿态字段**。
 * 输入：appearance/unit-animation.ts（零 Phaser，node 环境直接跑）。
 * 输出：断言结果。
 * 禁止事项：
 *   1. import phaser —— 被测模块刻意零渲染依赖，这条断言本身就是纪律的一部分；
 *   2. 改既有测试文件 —— 本单只新增本文件，既有单测必须原样通过。
 */

import { PERSONALITY_GESTURE_METRICS } from '../../../core/theme/visual-spec';
import {
  UnitAnimationController,
  type UnitAnimationContext,
} from '../unit-animation';

const G = PERSONALITY_GESTURE_METRICS;

/** 造一个业务态上下文（默认：在线、带着任务、没被选中也没被 hover）。 */
function ctx(patch: Partial<UnitAnimationContext> = {}): UnitAnimationContext {
  return {
    status: 'idle',
    online: true,
    hasMission: true,
    selected: false,
    hovered: false,
    ...patch,
  };
}

/** 造一个控制器。 */
function controller(unitId = 'unit_a'): UnitAnimationController {
  return new UnitAnimationController(unitId);
}

/** 三个手势的度量时长（各自动作不同）。 */
const KINDS = ['salute', 'twirl', 'scratch'] as const;

describe('手势瞬态 · 窗口边界', () => {
  it('未触发时 gesture 恒为 null', () => {
    const anim = controller();
    for (const t of [0, 100, 500, 1000, 5000]) {
      expect(anim.pose(ctx(), t).gesture).toBeNull();
    }
  });

  it('t=0 有值（起拍即生效）', () => {
    for (const kind of KINDS) {
      const anim = controller();
      anim.triggerGesture(kind, 0);
      expect(anim.pose(ctx(), 0).gesture).not.toBeNull();
      expect(anim.pose(ctx(), 0).gesture?.kind).toBe(kind);
    }
  });

  it('t = durationMs 时为 null（到点即无）', () => {
    for (const kind of KINDS) {
      const anim = controller();
      anim.triggerGesture(kind, 0);
      expect(anim.pose(ctx(), G[kind].durationMs).gesture).toBeNull();
    }
  });

  it('t = durationMs - 1 仍有值（窗口是左闭右开）', () => {
    for (const kind of KINDS) {
      const anim = controller();
      anim.triggerGesture(kind, 0);
      expect(anim.pose(ctx(), G[kind].durationMs - 1).gesture).not.toBeNull();
    }
  });

  it('t < 0（时钟早于起拍）时为 null', () => {
    const anim = controller();
    anim.triggerGesture('salute', 1000);
    expect(anim.pose(ctx(), 999).gesture).toBeNull();
  });

  it('离线上下文（online: false）→ null（生命感全停）', () => {
    for (const kind of KINDS) {
      const anim = controller();
      anim.triggerGesture(kind, 0);
      expect(anim.pose(ctx({ online: false }), 10).gesture).toBeNull();
    }
  });
});

describe('手势瞬态 · 敬礼（salute）', () => {
  it('u=0.5 时 tiltDeg 等于度量里的 leanDeg（峰值）', () => {
    const anim = controller();
    anim.triggerGesture('salute', 0);
    const pose = anim.pose(ctx(), G.salute.durationMs / 2);
    expect(pose.gesture?.tiltDeg).toBeCloseTo(G.salute.leanDeg, 6);
  });

  it('u=0 时 tiltDeg 回到 0（起手是直的）', () => {
    const anim = controller();
    anim.triggerGesture('salute', 0);
    expect(anim.pose(ctx(), 0).gesture?.tiltDeg).toBeCloseTo(0, 6);
  });

  it('窗口末尾回到 0（到点后不再有姿态）', () => {
    const anim = controller();
    anim.triggerGesture('salute', 0);
    expect(anim.pose(ctx(), G.salute.durationMs).gesture).toBeNull();
    // 末尾前一帧已非常接近 0（正弦收尾）
    expect(Math.abs(anim.pose(ctx(), G.salute.durationMs - 1).gesture?.tiltDeg ?? 0)).toBeLessThan(0.2);
  });

  it('flipX 恒为 1（敬礼不翻面）', () => {
    const anim = controller();
    anim.triggerGesture('salute', 0);
    for (let t = 0; t < G.salute.durationMs; t += 50) {
      expect(anim.pose(ctx(), t).gesture?.flipX).toBe(1);
    }
  });
});

describe('手势瞬态 · 转圈（twirl）', () => {
  it('u=0.25 时 flipX 约为 0（转到侧面）', () => {
    const anim = controller();
    anim.triggerGesture('twirl', 0);
    const pose = anim.pose(ctx(), G.twirl.durationMs * 0.25);
    expect(pose.gesture?.flipX).toBeCloseTo(0, 6);
  });

  it('u=0.5 时 flipX 为 -1（转到背面）', () => {
    const anim = controller();
    anim.triggerGesture('twirl', 0);
    const pose = anim.pose(ctx(), G.twirl.durationMs * 0.5);
    expect(pose.gesture?.flipX).toBeCloseTo(-1, 6);
  });

  it('窗口末尾回到约 1（转满一整圈回到正面）', () => {
    const anim = controller();
    anim.triggerGesture('twirl', 0);
    expect(anim.pose(ctx(), G.twirl.durationMs).gesture).toBeNull();
    expect(anim.pose(ctx(), G.twirl.durationMs - 1).gesture?.flipX).toBeCloseTo(1, 2);
  });

  it('tiltDeg 恒为 0（转圈不歪头）', () => {
    const anim = controller();
    anim.triggerGesture('twirl', 0);
    for (let t = 0; t < G.twirl.durationMs; t += 50) {
      expect(anim.pose(ctx(), t).gesture?.tiltDeg).toBe(0);
    }
  });
});

describe('手势瞬态 · 挠头（scratch）', () => {
  it('tiltDeg 绝对值不超过度量里的 tiltDeg', () => {
    const anim = controller();
    anim.triggerGesture('scratch', 0);
    for (let t = 0; t < G.scratch.durationMs; t += 10) {
      const tilt = anim.pose(ctx(), t).gesture?.tiltDeg ?? 0;
      expect(Math.abs(tilt)).toBeLessThanOrEqual(G.scratch.tiltDeg + 1e-9);
    }
  });

  it('摆头在动（不是常数）且整体随 u 衰减', () => {
    const anim = controller();
    anim.triggerGesture('scratch', 0);
    // 早期窗口的摆幅明显大于晚期窗口（衰减包络 (1-u) 收窄）
    let earlyMax = 0;
    let lateMax = 0;
    for (let t = 0; t < G.scratch.durationMs; t += 10) {
      const tilt = Math.abs(anim.pose(ctx(), t).gesture?.tiltDeg ?? 0);
      if (t < G.scratch.durationMs * 0.3) earlyMax = Math.max(earlyMax, tilt);
      if (t > G.scratch.durationMs * 0.7) lateMax = Math.max(lateMax, tilt);
    }
    expect(earlyMax).toBeGreaterThan(0);
    expect(lateMax).toBeLessThan(earlyMax);
  });

  it('flipX 恒为 1（挠头不翻面）', () => {
    const anim = controller();
    anim.triggerGesture('scratch', 0);
    for (let t = 0; t < G.scratch.durationMs; t += 50) {
      expect(anim.pose(ctx(), t).gesture?.flipX).toBe(1);
    }
  });
});

describe('手势瞬态 · 通用不变量', () => {
  it('三个手势的 offsetY 恒为 0（当前无抬手动作）', () => {
    for (const kind of KINDS) {
      const anim = controller();
      anim.triggerGesture(kind, 0);
      for (let t = 0; t < G[kind].durationMs; t += 25) {
        expect(anim.pose(ctx(), t).gesture?.offsetY).toBe(0);
      }
    }
  });

  it('ctx 不带 reducedMotion 时按正常动画计算（缺省 = 不降级）', () => {
    const anim = controller();
    anim.triggerGesture('salute', 0);
    const pose = anim.pose(ctx(), G.salute.durationMs / 2);
    expect(pose.gesture?.tiltDeg).toBeCloseTo(G.salute.leanDeg, 6);
  });
});

describe('手势瞬态 · 动效降级（reduced-motion）', () => {
  it('三个手势在窗口内任意时刻都是同一个静态峰值帧', () => {
    for (const kind of KINDS) {
      const anim = controller();
      anim.triggerGesture(kind, 0);
      const reduced = ctx({ reducedMotion: true });
      const first = anim.pose(reduced, 0).gesture;
      expect(first).not.toBeNull();
      for (let t = 10; t < G[kind].durationMs; t += 37) {
        const current = anim.pose(reduced, t).gesture;
        expect(current).toEqual(first);
      }
    }
  });

  it('降级峰值：敬礼 = 前倾峰值 / 转圈 = 翻面 / 挠头 = 歪头峰值', () => {
    const reduced = ctx({ reducedMotion: true });

    const salute = controller();
    salute.triggerGesture('salute', 0);
    const salutePose = salute.pose(reduced, 100).gesture;
    expect(salutePose?.tiltDeg).toBe(G.salute.leanDeg);
    expect(salutePose?.flipX).toBe(1);

    const twirl = controller();
    twirl.triggerGesture('twirl', 0);
    const twirlPose = twirl.pose(reduced, 100).gesture;
    expect(twirlPose?.flipX).toBe(-1);
    expect(twirlPose?.tiltDeg).toBe(0);

    const scratch = controller();
    scratch.triggerGesture('scratch', 0);
    const scratchPose = scratch.pose(reduced, 100).gesture;
    expect(scratchPose?.tiltDeg).toBe(G.scratch.tiltDeg);
    expect(scratchPose?.flipX).toBe(1);
  });

  it('降级窗口边界不变（仍到点即无）', () => {
    const anim = controller();
    anim.triggerGesture('salute', 0);
    const reduced = ctx({ reducedMotion: true });
    expect(anim.pose(reduced, G.salute.durationMs).gesture).toBeNull();
  });
});

describe('手势瞬态 · 与既有姿态正交', () => {
  it('同一上下文同一时刻，触发前后的既有字段完全相等', () => {
    const context = ctx({ status: 'busy' });
    const before = controller();
    const beforePose = before.pose(context, 1234);
    const after = controller();
    after.triggerGesture('salute', 1234);
    const afterPose = after.pose(context, 1234);

    expect(afterPose.base).toBe(beforePose.base);
    expect(afterPose.scaleY).toBe(beforePose.scaleY);
    expect(afterPose.jumpOffsetY).toBe(beforePose.jumpOffsetY);
    expect(afterPose.dustProgress).toBe(beforePose.dustProgress);
    expect(afterPose.leanDeg).toBe(beforePose.leanDeg);
    // 唯一新增的是 gesture 字段
    expect(beforePose.gesture).toBeNull();
    expect(afterPose.gesture).not.toBeNull();
  });

  it('triggerGesture 不影响完成演出（先完成再手势，完成演出字段不变）', () => {
    const onlyDone = controller();
    onlyDone.triggerCompleted(0);
    const donePose = onlyDone.pose(ctx(), 300);

    const both = controller();
    both.triggerCompleted(0);
    both.triggerGesture('twirl', 0);
    const bothPose = both.pose(ctx(), 300);

    expect(bothPose.jumpOffsetY).toBe(donePose.jumpOffsetY);
    expect(bothPose.scaleY).toBe(donePose.scaleY);
    expect(bothPose.dustProgress).toBe(donePose.dustProgress);
    expect(bothPose.gesture?.kind).toBe('twirl');
  });

  it('triggerGesture 不影响点击涟漪（瞬态槽互相独立）', () => {
    const onlyClick = controller();
    onlyClick.triggerClick(0);
    const clickPose = onlyClick.pose(ctx(), 50);

    const both = controller();
    both.triggerClick(0);
    both.triggerGesture('scratch', 0);
    const bothPose = both.pose(ctx(), 50);

    expect(bothPose.clickRipple).toBe(clickPose.clickRipple);
    expect(bothPose.gesture?.kind).toBe('scratch');
  });

  it('后一次 triggerGesture 覆盖前一次（一次性演出，不排队）', () => {
    const anim = controller();
    anim.triggerGesture('salute', 0);
    anim.triggerGesture('twirl', 100);
    expect(anim.pose(ctx(), 100).gesture?.kind).toBe('twirl');
    // 被覆盖掉的敬礼不再复活：敬礼窗口末尾也不出姿态
    expect(anim.pose(ctx(), G.salute.durationMs).gesture?.kind).toBe('twirl');
    // 转圈自己的窗口走完才彻底没有
    expect(anim.pose(ctx(), 100 + G.twirl.durationMs).gesture).toBeNull();
  });
});
