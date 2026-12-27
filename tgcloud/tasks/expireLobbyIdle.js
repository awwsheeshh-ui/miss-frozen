import { runLedgerJob } from '../lib/scheduling/run.js';
import { workLobbyIdle } from '../lib/games/lobby.js';

// Idle lobby expiry: cancels a lobby that saw no activity for LOBBY_IDLE_SEC,
// unbinds its players and refunds reserved stakes.
export default async function (input) {
  return runLedgerJob(input, workLobbyIdle);
}
