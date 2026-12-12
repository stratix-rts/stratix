import Phaser from 'phaser';

import { createRemoteStore } from '../../src/app/services/remote-store';
import { emitState, emitWorldEvent, onWorldEvent } from '../../src/core/bus';
import type { HudCommand, WorldEvent, WorldState } from '../../src/core/types';
import { mountBattlefieldTaskDialog } from '../../src/hud/components/battlefield-task-dialog/battlefield-task-dialog';
import { installLayerTokens } from '../../src/hud/theme/layer-tokens';
import { installMotionTokens } from '../../src/hud/theme/motion-tokens';
import '../../src/hud/theme/tokens-default.css';
import { installVisualTokens } from '../../src/hud/theme/visual-tokens';
import { FX_ASSET_BASE_URL_KEY, fxBaseUrl } from '../../src/world/appearance/fx-asset-path';
import { WORLD_STATE_READ_KEY } from '../../src/world/bridge/bus-adapter';
import { BattlefieldScene } from '../../src/world/scenes/BattlefieldScene';
import { FxAssetScene } from '../../src/world/scenes/fx-asset-scene';

installLayerTokens();
installMotionTokens();
installVisualTokens();

const remote = createRemoteStore('ws://127.0.0.1:7524/ws/world-sync');
const stopRemoteState = remote.subscribe((state) => emitState(state));
const stopEventForward = onWorldEvent((event) => { remote.emitWorldEvent(event); });
const { element: dialog } = mountBattlefieldTaskDialog(
  {
    dispatch: (command: HudCommand) => { remote.emitCommand(command); },
    subscribe: (handler: (state: WorldState) => void) => remote.subscribe(handler),
  },
  document.getElementById('hud-side')!,
);
const stopDialogEvents = onWorldEvent((event) => {
  if (event.type === 'task.retry.requested') dialog.openRetry(event.task);
  else if (event.type === 'task.retry.succeeded') dialog.completeRetry(event.result);
  else if (event.type === 'task.retry.failed') dialog.failRetry(event.taskId, event.message);
});

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'battlefield',
  backgroundColor: '#0f131b',
  pixelArt: true,
  roundPixels: true,
  scale: { mode: Phaser.Scale.RESIZE },
  scene: [BattlefieldScene, FxAssetScene],
  callbacks: {
    preBoot: (booting) => {
      booting.registry.set(FX_ASSET_BASE_URL_KEY, fxBaseUrl(document.baseURI, 3));
      booting.registry.set(WORLD_STATE_READ_KEY, () => remote.getState());
    },
  },
});

(window as unknown as {
  __play: {
    emitCommand: (command: HudCommand) => void;
    emitWorldEvent: (event: WorldEvent) => void;
    snapshot: () => WorldState;
    connected: () => boolean;
  };
}).__play = {
  emitCommand: (command) => { remote.emitCommand(command); },
  emitWorldEvent,
  snapshot: () => remote.getState(),
  connected: () => remote.isConnected(),
};

window.addEventListener('beforeunload', () => {
  stopDialogEvents();
  stopEventForward();
  stopRemoteState();
  remote.dispose();
});
