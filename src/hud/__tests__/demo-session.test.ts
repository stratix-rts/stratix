/**
 * 演示会话退场清理的守卫（@since task_1797429806506_3 · M0 第一刀）。
 *
 * 守的是**零残留退出**这一半：
 *   ① 演示把人带去了别的项目实例 ⇒ 退出时把人送回去（这是唯一会留在用户身上的残留）；
 *   ② 用户自己在演示期间换了实例 ⇒ 不动他（那不是演示留下的残留）；
 *   ③ 没装配过 / 退场两次 ⇒ 不重复恢复、不假装恢复成功。
 *
 * @jest-environment jsdom
 */

import type { ProjectInstanceId } from '../../core/types';
import { createDemoSession } from '../components/demo-mode/demo-session';

describe('演示会话 · 零残留退出', () => {
  test('演示换了实例 ⇒ 退场时送回进入演示前的实例', () => {
    let current: ProjectInstanceId | null = 'wsp_a';
    const entered: ProjectInstanceId[] = [];
    const session = createDemoSession({
      getInstanceId: () => current,
      enterInstance: (instanceId) => { entered.push(instanceId); current = instanceId; },
    });

    session.begin('task_1');
    // 演示把用户带进了结果信封所属的实例
    current = 'wsp_b';
    session.noteDemoInstance('wsp_b');
    expect(session.state.previousInstanceId).toBe('wsp_a');

    session.end();
    expect(entered).toEqual(['wsp_a']);
    expect(current).toBe('wsp_a');
    expect(session.state.restoredInstanceId).toBe('wsp_a');
    expect(session.state.active).toBe(false);
    expect(session.state.taskId).toBeNull();
  });

  test('用户自己在演示期间去了别处 ⇒ 不动他（不是演示留下的残留）', () => {
    let current: ProjectInstanceId | null = 'wsp_a';
    const entered: ProjectInstanceId[] = [];
    const session = createDemoSession({
      getInstanceId: () => current,
      enterInstance: (instanceId) => { entered.push(instanceId); current = instanceId; },
    });

    session.begin('task_1');
    current = 'wsp_b';
    session.noteDemoInstance('wsp_b');
    // 用户手动去了 wsp_c
    current = 'wsp_c';

    session.end();
    expect(entered).toEqual([]);
    expect(current).toBe('wsp_c');
    expect(session.state.restoredInstanceId).toBeNull();
  });

  test('没换实例 ⇒ 不发任何导航（退出只是回到原地）', () => {
    let current: ProjectInstanceId | null = 'wsp_a';
    const entered: ProjectInstanceId[] = [];
    const session = createDemoSession({
      getInstanceId: () => current,
      enterInstance: (instanceId) => { entered.push(instanceId); },
    });

    session.begin('task_1');
    session.noteDemoInstance('wsp_a');
    session.end();
    expect(entered).toEqual([]);
    expect(session.state.restoredInstanceId).toBeNull();
  });

  test('退场幂等：第二次 end 不重复恢复；没装配过也不恢复', () => {
    let current: ProjectInstanceId | null = 'wsp_a';
    const entered: ProjectInstanceId[] = [];
    const session = createDemoSession({
      getInstanceId: () => current,
      enterInstance: (instanceId) => { entered.push(instanceId); current = instanceId; },
    });

    session.begin('task_1');
    current = 'wsp_b';
    session.noteDemoInstance('wsp_b');
    session.end();
    session.end();
    expect(entered).toEqual(['wsp_a']);

    const fresh = createDemoSession({
      getInstanceId: () => current,
      enterInstance: (instanceId) => { entered.push(instanceId); },
    });
    fresh.end();
    expect(entered).toEqual(['wsp_a']);
  });

  test('演示期间换任务不覆盖「进入演示前在哪个实例」', () => {
    let current: ProjectInstanceId | null = 'wsp_a';
    const session = createDemoSession({
      getInstanceId: () => current,
      enterInstance: () => undefined,
    });
    session.begin('task_1');
    current = 'wsp_b';
    session.begin('task_2');
    expect(session.state.previousInstanceId).toBe('wsp_a');
    expect(session.state.taskId).toBe('task_2');
  });
});
