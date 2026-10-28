import { Net } from './net';
import { loadSettings } from './settings';
import { GameView } from './game/session';
import { Entry } from './ui/entry';

const app = document.querySelector<HTMLDivElement>('#app')!;
const settings = loadSettings();
const net = new Net();
let game: GameView | null = null;
let gameId: number | null = null;

const entry = new Entry(app, {
  join: (name) => {
    net.connect(name);
    net.send({ t: 'join' });
  },
  records: (name) => net.send({ t: 'records', name }),
  top: () => net.send({ t: 'top' }),
});

function leaveGame(): void {
  game?.dispose();
  game = null;
  gameId = null;
  entry.show(true);
}

net.onStatus = (s) => entry.setOnline(s === 'online');
net.onMessage = (m) => {
  switch (m.t) {
    case 'lobby':
      entry.setLobby(m.playing);
      break;
    case 'refused':
      entry.refused(m.reason);
      break;
    case 'joined':
      if (game && gameId === m.id) break; // a reconnect resumed the same player
      game?.dispose();
      entry.show(false);
      gameId = m.id;
      game = new GameView(app, net, m.id, settings, leaveGame);
      break;
    case 'left':
      leaveGame();
      break;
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
