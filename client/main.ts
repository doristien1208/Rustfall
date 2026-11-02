import { Net } from './net';
import { loadSettings } from './settings';
import { GameView } from './game/session';
import { Entry } from './ui/entry';

const app = document.querySelector<HTMLDivElement>('#app')!;
const settings = loadSettings();
const net = new Net();
let game: GameView | null = null;
let gameId: number | null = null;
/** Watching (觀戰) rather than playing. */
let watching = false;

const entry = new Entry(app, {
  join: (name) => {
    net.connect(name);
    net.send({ t: 'join' });
  },
  watch: (name) => {
    net.connect(name);
    net.send({ t: 'watch' });
  },
  records: (name) => net.send({ t: 'records', name }),
  top: () => net.send({ t: 'top' }),
});

function leaveGame(): void {
  game?.dispose();
  game = null;
  gameId = null;
  watching = false;
  entry.show(true);
}

net.onStatus = (s) => entry.setOnline(s === 'online');
net.onMessage = (m) => {
  switch (m.t) {
    case 'welcome':
      // a spectator's connection came back: the server let go of it, so ask to watch again
      if (watching) net.send({ t: 'watch' });
      break;
    case 'lobby':
      entry.setLobby(m.playing, m.watching, m.maint);
      break;
    case 'refused':
      if (watching) leaveGame(); // the game ended while the connection was down
      entry.refused(m.reason);
      break;
    case 'joined':
      if (game && gameId === m.id) break; // a reconnect resumed the same player
      game?.dispose();
      entry.show(false);
      gameId = m.id;
      watching = false;
      game = new GameView(app, net, m.id, settings, leaveGame);
      break;
    case 'watching':
      if (game && watching) {
        game.rewatch(); // reconnected: follow the same player again
        break;
      }
      game?.dispose();
      entry.show(false);
      gameId = null;
      watching = true;
      game = new GameView(app, net, -1, settings, leaveGame, true);
      break;
    case 'left': {
      const was = watching;
      leaveGame();
      if (m.maint) entry.notice(was ? '伺服器維護更新中，請稍後再來' : '伺服器維護更新中：你這次的戰績已寫入，請稍後再來');
      else if (m.ended) entry.notice('遊戲已結束：最後一名玩家離開了');
      break;
    }
    case 'records':
      entry.showRecords(`「${m.name}」的戰績`, m.rows, false);
      break;
    case 'top':
      entry.showRecords('單次最高分前 20 名', m.rows, true);
      break;
    default:
      game?.onMessage(m);
  }
};

let saved = '';
try {
  saved = localStorage.getItem('rustfall.name') ?? '';
} catch {
  /* ignore */
}
net.connect(saved);
