#!/usr/bin/env node
/**
 * 网上柳州（LIUZHOU ONLINE）· 全员联机所见一致永久核验门禁（verify:parity）
 *
 * 严格落实 `.agents/rules/multiplayer-parity-contract.md`（零「自嗨」铁律）：
 * - Part A (MP1–MP15): 静态源码合约检查（杜绝方盒子假游艇、离线名片皮肤失步、召唤特效自嗨、同屋互见断链、5大房产主宅与装修全同步回归、萌宠阶梯碰撞、隧道顶拍修复、打赏大码+望远镜、电玩城双筐投篮联机、旧版街头约棋下线等）
 * - Part B (SP1–SP9): 双端实连服务端 WS 协议实测（覆盖柳州生活中心全部 5 大页签：高定潮牌 / 柳州安居做客 / 萌宠伙伴 / 私家船坞跨 AOI 登船与烟花 / 全城排面广播 / 后台红白治理 / 旧约棋和猜码请求均拒绝且不扣费）
 * - Part C (BP1–BP12): 双无头 Chromium 浏览器 3D 实景实测（验证旁观者看到真实 24.5m 双层游艇而非方盒子、真实 3D 高定与萌宠、跨 AOI 登船、同屋做客互见、地王 72F 主宅唤醒与全套 3D 装修同步、地王 72F 望远镜变焦、全城 3D 投篮、文昌下穿隧道镜头防穿顶、风情港阶梯萌宠防穿模）
 *
 * 用法：
 *   npm run verify:parity
 *   node scripts/verify-parity.mjs --static-only   # 仅跑 Part A + Part B（跳过浏览器）
 */

import { arcadeWalk } from './lib/playArcade.mjs';
import { ARCADE, HOOPS, TABLES, RINGS } from '../src/game/arcade/ArcadePlan.js';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_DIR = path.resolve(__dirname, '..');
const require = createRequire(path.join(PROJECT_DIR, 'package.json'));
const WebSocket = require('ws');
const { chromium } = require('playwright-core');
// Windows 下绝对路径不是合法 ESM 说明符，必须转成 file:// URL。
const { createMultiplayerServer } = await import(pathToFileURL(path.join(PROJECT_DIR, 'server/MultiplayerServer.mjs')).href);

const STATIC_ONLY = process.argv.includes('--static-only');
const SCREENSHOT_DIR = process.env.PARITY_SCREENSHOT_DIR || '';

const results = [];
function record(stage, name, ok, detail = '') {
  results.push({ stage, name, ok: Boolean(ok), detail });
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] (${stage}) ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
}

async function readSrc(relPath) {
  return fs.readFile(path.join(PROJECT_DIR, relPath), 'utf8');
}

// ============================================================================
// Part A: Static Multiplayer Parity Contract Audit (MP1–MP15)
// ============================================================================
async function runStaticParityChecks() {
  console.log('\n=== Part A: Static Multiplayer Parity Contract Audit (MP1–MP15) ===');

  const [
    remoteMgrSrc,
    watercraftSrc,
    mpClientSrc,
    mpServerSrc,
    sqliteSrc,
    friendsClientSrc,
    realEstateSrc,
    mainSrc,
    lifestyleHubSrc,
    serverEntrySrc,
    adminSvcSrc,
    adminWorldSrc,
    parityRuleSrc,
    deployRuleSrc,
    petSrc,
    playerCtrlSrc,
    wenchangSrc,
    opsMgrSrc,
    bballSrc,
    arcadeHallSrc,
    arcadeRoomsSrc,
    hoopArcSrc,
    streetGamesSrc,
    streetGamesUiSrc,
    mpHudSrc,
  ] = await Promise.all([
    readSrc('src/net/RemotePlayerManager.js'),
    readSrc('src/game/WatercraftSystem.js'),
    readSrc('src/net/MultiplayerClient.js'),
    readSrc('server/MultiplayerServer.mjs'),
    readSrc('server/SqliteStore.mjs'),
    readSrc('src/game/FriendsClient.js'),
    readSrc('src/game/RealEstateSystem.js'),
    readSrc('src/main.js'),
    readSrc('src/ui/LifestyleHubModal.js'),
    readSrc('server.mjs'),
    readSrc('server/AdminService.mjs'),
    readSrc('src/admin/views/world.js'),
    readSrc('.agents/rules/multiplayer-parity-contract.md').catch(() => ''),
    readSrc('.agents/rules/deploy-online.md').catch(() => ''),
    readSrc('src/player/CompanionPetSystem.js'),
    readSrc('src/player/PlayerController.js'),
    readSrc('src/map/layers/WenchangUnderpass.js'),
    readSrc('src/game/ClientOpsManager.js'),
    readSrc('src/game/Basketball3DGame.js'),
    readSrc('src/game/arcade/ArcadeHall.js'),
    readSrc('server/ArcadeRooms.mjs'),
    readSrc('src/game/arcade/HoopArc.js'),
    readSrc('src/game/StreetBoardGames.js'),
    readSrc('src/ui/StreetGamesUI.js'),
    readSrc('src/ui/MultiplayerHUD.js'),
  ]);

  // MP1: RemotePlayerManager uses real createWatercraftModel (zero boxy knock-off prototype!)
  const importsRealWatercraft = /import\s*\{[^}]*createWatercraftModel[^}]*\}\s*from\s*['"]\.\.\/game\/WatercraftSystem\.js['"]/.test(remoteMgrSrc);
  const callsRealWatercraft = /createWatercraftModel\s*\(/.test(remoteMgrSrc);
  const noFakeWatercraftBox = !/getRemoteWatercraftPrototype|RemoteWatercraftBody_|buildRemoteWatercraftInstance\s*\(/.test(remoteMgrSrc);
  record(
    'static',
    '(MP1) Remote watercraft reuses canonical createWatercraftModel (zero boxy knock-off placeholder)',
    importsRealWatercraft && callsRealWatercraft && noFakeWatercraftBox,
    `importsReal=${importsRealWatercraft} callsReal=${callsRealWatercraft} noFakeBox=${noFakeWatercraftBox}`
  );

  // MP2: RemotePlayerManager renders real companion pets on all tiers (mobile > 0), summonVfx, gracePool cosmetics & setPeerHomeKey
  const importsRealPet = /createCompanionPetInstance/.test(remoteMgrSrc);
  const mobilePetMatch = /MAX_VISIBLE_REMOTE_PETS_BY_TIER[\s\S]*?mobile\s*:\s*(\d+)/.exec(remoteMgrSrc);
  const mobilePetsPositive = Boolean(mobilePetMatch && Number(mobilePetMatch[1]) > 0);
  const hasRemoteSummonVfx = /getSummonVfxDef/.test(remoteMgrSrc) && /triggerRemoteSummonVfx/.test(remoteMgrSrc);
  const hasSetPeerHomeKey = /function\s+setPeerHomeKey\b/.test(remoteMgrSrc);
  record(
    'static',
    '(MP2) RemotePlayerManager renders real pets (all tiers > 0), remote summonVfx, and peer homeKey sync',
    importsRealPet && mobilePetsPositive && hasRemoteSummonVfx && hasSetPeerHomeKey,
    `realPet=${importsRealPet} mobilePets=${mobilePetMatch?.[1] ?? 'none'} summonVfx=${hasRemoteSummonVfx} peerHomeKey=${hasSetPeerHomeKey}`
  );

  // MP3: Watercraft deck fireworks & horn broadcast via multiplayer (zero client-only自嗨)
  const yachtFwBroadcast = /function\s+launchYachtFirework[\s\S]{0,1800}sendPropFx/.test(watercraftSrc);
  const yachtHornBroadcast = /KeyH[\s\S]{0,500}sendHorn/.test(watercraftSrc);
  const yachtWcSyncImmediate = /sendWcSync/.test(watercraftSrc);
  record(
    'static',
    '(MP3) WatercraftSystem broadcasts deck fireworks (prop_fx), horn, and immediate wc_sync',
    yachtFwBroadcast && yachtHornBroadcast && yachtWcSyncImmediate,
    `fwBroadcast=${yachtFwBroadcast} hornBroadcast=${yachtHornBroadcast} wcSync=${yachtWcSyncImmediate}`
  );

  // MP4: MultiplayerClient handles all parity events (peer_home, home_state_update, yacht_board_*, cosmetics, spectacles)
  const requiredClientCases = [
    'peer_wc',
    'peer_home',
    'home_state_update',
    'yacht_board_ok',
    'yacht_board_denied',
    'yacht_ended',
    'yacht_guest_joined',
    'player_cosmetics',
    'player_vehicle_mods',
    'player_firework_show',
    'red_packet_spawn',
    'otherworld_summon',
    'ops_ads',
  ];
  const missingClientCases = requiredClientCases.filter((c) => !new RegExp(`case\\s+['"]${c}['"]`).test(mpClientSrc));
  const helloSendsCosmetics = /payload\.cosmetics\s*=\s*prof\.cosmetics/.test(mpClientSrc);
  record(
    'static',
    '(MP4) MultiplayerClient wires all LifestyleHub, home-room & yacht parity WS events + hello cosmetics',
    missingClientCases.length === 0 && helloSendsCosmetics,
    `missing=[${missingClientCases.join(',')}] helloCosmetics=${helloSendsCosmetics}`
  );

  // MP5: Global friend presence exposes friendCard, titleFrame, activeYacht, watercraftId, openHomePropertyId (not AOI-only!)
  const serverPresenceOk =
    /friendCard/.test(mpServerSrc) &&
    /activeYacht/.test(mpServerSrc) &&
    /openHomePropertyId/.test(mpServerSrc);
  const sqlitePresenceOk =
    /p_friend_card/.test(sqliteSrc) &&
    /p_title_frame/.test(sqliteSrc) &&
    /openHomePropertyId/.test(sqliteSrc) &&
    /trophyStats/.test(sqliteSrc);
  const friendsClientOk =
    /friendCard/.test(friendsClientSrc) &&
    /openHomePropertyId/.test(friendsClientSrc) &&
    /activeYacht/.test(friendsClientSrc);
  record(
    'static',
    '(MP5) Global Friends presence & DB expose friendCard, titleFrame, activeYacht, openHomePropertyId & trophies',
    serverPresenceOk && sqlitePresenceOk && friendsClientOk,
    `server=${serverPresenceOk} sqlite=${sqlitePresenceOk} client=${friendsClientOk}`
  );

  // MP6: Server supports cross-AOI yacht_board + live home_state_sync + yacht co-member event routing
  const serverYachtBoard = /type === 'yacht_board'/.test(mpServerSrc) && /pushHostWatercraftToGuests/.test(mpServerSrc);
  const serverHomeState = /type === 'home_state_sync'/.test(mpServerSrc) && /pushHomeRoomSyncOnEnter/.test(mpServerSrc);
  const serverYachtCollect = /sender\.yachtHostId/.test(mpServerSrc) && /sender\.yachtGuests/.test(mpServerSrc);
  record(
    'static',
    '(MP6) MultiplayerServer implements cross-AOI yacht_board, instant homeRooms/home_state_sync & yacht event routing',
    serverYachtBoard && serverHomeState && serverYachtCollect,
    `yachtBoard=${serverYachtBoard} homeState=${serverHomeState} yachtCollect=${serverYachtCollect}`
  );

  // MP7: Home visiting protects host snapshot from local overwrite & syncs live updates + host ID card
  const realEstateLiveSync =
    /sendHomeStateSync/.test(realEstateSrc) &&
    /applyRemoteHomeStateUpdate/.test(realEstateSrc) &&
    /apt\.setTrophyStats/.test(realEstateSrc);
  const mainHomeWiring =
    /multiplayer\.on\(\s*['"]peer_home['"]/.test(mainSrc) &&
    /multiplayer\.on\(\s*['"]home_state_update['"]/.test(mainSrc) &&
    /getVisitingSession/.test(mainSrc);
  record(
    'static',
    '(MP7) Home visiting applies live home_state_update, host trophies/ID card & guards against visitor self-overwrite',
    realEstateLiveSync && mainHomeWiring,
    `realEstate=${realEstateLiveSync} main=${mainHomeWiring}`
  );

  // MP8: Permanent rule & deploy gate require npm run verify:parity
  const parityRuleOk = parityRuleSrc.length > 200 && /npm run verify:parity/.test(parityRuleSrc);
  const deployGateOk = /npm run verify:parity/.test(deployRuleSrc);
  record(
    'static',
    '(MP8) Permanent .agents/rules/multiplayer-parity-contract.md & deploy-online.md mandate npm run verify:parity',
    parityRuleOk && deployGateOk,
    `parityRule=${parityRuleOk} deployGate=${deployGateOk}`
  );

  // MP9: City Spectacle is Admin-only (removed from player LifestyleHubModal, player POST locked 403, Admin 3D red packet rain wired)
  const hubNoSpectacleTab = !/id\s*:\s*['"]spectacle['"]/.test(lifestyleHubSrc);
  const serverBlocksPlayerSpectacle = /code\s*:\s*['"]admin_only['"]/.test(serverEntrySrc) && /\/api\/spectacle\/firework/.test(serverEntrySrc);
  const adminHasRedPacketApi = /\/api\/admin\/world\/red-packets/.test(adminSvcSrc) && /\/api\/admin\/world\/red-packets/.test(adminWorldSrc);
  record(
    'static',
    '(MP9) City Spectacles locked to Admin Dashboard (no player spectacle tab, player POST=403, Admin red-packet rain API+UI)',
    hubNoSpectacleTab && serverBlocksPlayerSpectacle && adminHasRedPacketApi,
    `hubNoSpec=${hubNoSpectacleTab} playerLocked403=${serverBlocksPlayerSpectacle} adminRedPacket=${adminHasRedPacketApi}`
  );

  // MP10: All 5 residences primary-home lifecycle & 1:1 3D furniture/decor/aquarium/trophy/plaque parity
  const goHomeBodyMatch = /function\s+goHome\s*\([\s\S]{0,2200}?\n  \}/.exec(mainSrc);
  const goHomeBody = goHomeBodyMatch ? goHomeBodyMatch[0] : '';
  const goHomeHonorsPrimaryOnWakeUp =
    /getPrimaryPropertyId|primaryId/.test(goHomeBody) &&
    /realEstate\.teleportToHome\s*\(\s*targetPid\s*,\s*\{[^}]*wakeUp/.test(goHomeBody) &&
    !/if\s*\(\s*!wakeUp\s*&&/.test(goHomeBody);

  const savedRestoreAll5 =
    /function\s+findSavedIndoorProperty\b[\s\S]{0,450}findPropertyByPosition/.test(mainSrc) &&
    /function\s+applySavedWorldState\b[\s\S]{0,1200}findSavedIndoorProperty/.test(mainSrc) &&
    /function\s+findPropertyByPosition\b/.test(realEstateSrc);

  const localSyncBodyMatch = /function\s+applyLocalBundleToBuiltInterior\b[\s\S]{0,4500}?\n  \}/.exec(realEstateSrc);
  const localSyncBody = localSyncBodyMatch ? localSyncBodyMatch[0] : '';
  const syncFromStoreCallsBundle = /function\s+syncFromStore\b[\s\S]{0,3500}applyLocalBundleToBuiltInterior/.test(realEstateSrc);
  const non1802LocalSyncOk =
    syncFromStoreCallsBundle &&
    /built\.setTheme/.test(localSyncBody) &&
    /built\.setAquariumTier/.test(localSyncBody) &&
    /built\.setOwnedFurniture/.test(localSyncBody) &&
    /built\.setOwnedDecor/.test(localSyncBody) &&
    /built\.setTrophyStats/.test(localSyncBody) &&
    /built\.setResidentPlaque/.test(localSyncBody);

  const hostSnapBodyMatch = /function\s+applyHostSnapshotToResidence\b[\s\S]{0,7500}?\n  \}/.exec(realEstateSrc);
  const hostSnapBody = hostSnapBodyMatch ? hostSnapBodyMatch[0] : '';
  const non1802HostSnapOk =
    /built\.setTheme/.test(hostSnapBody) &&
    /built\.setAquariumTier/.test(hostSnapBody) &&
    /built\.setOwnedFurniture/.test(hostSnapBody) &&
    /built\.setOwnedDecor/.test(hostSnapBody) &&
    /built\.setTrophyStats/.test(hostSnapBody) &&
    /built\.setResidentPlaque/.test(hostSnapBody);

  record(
    'static',
    '(MP10) All 5 residences honor primaryId on wakeUp, restore saved indoor bounds, and sync 3D decor/aquarium/trophies/plaque in local + host visit',
    goHomeHonorsPrimaryOnWakeUp && savedRestoreAll5 && non1802LocalSyncOk && non1802HostSnapOk,
    `goHomeWakeUp=${goHomeHonorsPrimaryOnWakeUp} savedRestoreAll5=${savedRestoreAll5} localSync=${non1802LocalSyncOk} hostSnap=${non1802HostSnapOk}`
  );

  // MP11: Local & remote pets use sampleWalkableY + local pet uses resolveMove & obstacleGrid
  const localPetWalkable = /collision\.sampleWalkableY\s*\(/.test(petSrc);
  const localPetResolve = /collision\.resolveMove\s*\(/.test(petSrc) && /obstacleGrid\.blockedAt\s*\(/.test(petSrc);
  const remotePetWalkable = /collision\.sampleWalkableY\s*\(/.test(remoteMgrSrc);
  const mainPetWiring =
    /createCompanionPetSystem\s*\(\{[\s\S]{0,600}obstacleGrid/.test(mainSrc) &&
    /createRemotePlayerManager\s*\(\{[\s\S]{0,600}collision/.test(mainSrc);
  record(
    'static',
    '(MP11) Pets use sampleWalkableY + resolveMove + obstacleGrid (local) & sampleWalkableY + collision (remote)',
    localPetWalkable && localPetResolve && remotePetWalkable && mainPetWiring,
    `localWalkable=${localPetWalkable} localResolve=${localPetResolve} remoteWalkable=${remotePetWalkable} mainWiring=${mainPetWiring}`
  );

  // MP12: WenchangUnderpass sets forceOverride: true + surfaceHeightForCamera respects tunnel/underpass floor & ceiling
  const underpassForceOverride = /forceOverride\s*:\s*true/.test(wenchangSrc) && /isTunnel\s*:\s*true/.test(wenchangSrc);
  const surfCamMatch = /(?:function\s+surfaceHeightForCamera|const\s+surfaceHeightForCamera\s*=)[\s\S]{0,1800}?\n  \};?/.exec(playerCtrlSrc);
  const surfCamBody = surfCamMatch ? surfCamMatch[0] : '';
  const camRespectsTunnel =
    /surf\.forceOverride/.test(surfCamBody) &&
    /surf\.isTunnel/.test(surfCamBody) &&
    /(?:ceilingCamCap|activeCeilingY)/.test(playerCtrlSrc);
  record(
    'static',
    '(MP12) WenchangUnderpass sets forceOverride/isTunnel & PlayerController surfaceHeightForCamera/updateCamera respect tunnel floor & ceiling',
    underpassForceOverride && camRespectsTunnel,
    `underpassOverride=${underpassForceOverride} camTunnelSafe=${camRespectsTunnel}`
  );

  // MP13: Sponsor QR >= 220px + fullscreen lightbox; diwang_72f telescope mode exists & Esc wired
  const qrSizeMatch = /\.ops-sponsor-qr-box\s*\{[\s\S]{0,400}?width\s*:\s*(?:min\(\s*)?(\d+)px/.exec(opsMgrSrc);
  const qrPx = qrSizeMatch ? Number(qrSizeMatch[1]) : 0;
  const qrLightboxOk =
    qrPx >= 220 &&
    /lz-ops-qr-lightbox/.test(opsMgrSrc) &&
    /openQrLightbox/.test(opsMgrSrc);
  const telescopeOk =
    /function\s+enterTelescopeMode\b/.test(realEstateSrc) &&
    /function\s+exitTelescopeMode\b/.test(realEstateSrc) &&
    /diwang_72f/.test(realEstateSrc) &&
    /isTelescopeActive/.test(realEstateSrc) &&
    /realEstate\?\.isTelescopeActive\?\.?\(\)/.test(mainSrc) &&
    /realEstate\.exitTelescopeMode/.test(mainSrc);
  record(
    'static',
    '(MP13) Sponsor QR box >= 220px with fullscreen scan lightbox & Diwang 72F optical telescope mode + Esc hook',
    qrLightboxOk && telescopeOk,
    `qrPx=${qrPx} lightbox=${qrLightboxOk} telescope=${telescopeOk}`
  );

  // MP14: six physical double-rim machines, gated to the indoor room on both ends.
  const venue = HOOPS.length === 6 && RINGS.length === 6 &&
    HOOPS.every(h => h.y === ARCADE.y) && /!player\?\.isIndoorLocked/.test(bballSrc) &&
    /atStation\(/.test(bballSrc) && /hoopTargets/.test(hoopArcSrc) && /advanceBall\(/.test(bballSrc);
  const broadcast = /kind\s*:\s*['"]bball_shot['"]/.test(bballSrc) &&
    /sendPropFx/.test(bballSrc) && /fxPayload\.hoopId/.test(mpClientSrc) &&
    /inShootingLane\(client, msg\.hoopId\)/.test(mpServerSrc) &&
    /!arcadeHall\.focused\) basketball3D\?\.handleRemoteShot/.test(mainSrc);
  record('static', '(MP14) Indoor double-rim cabinets, real ball physics and protected sightlines',
    venue && broadcast, `venue=${venue} broadcast=${broadcast}`);

  // MP15: the only human chess matches are at the free board tables.
  const removed = [streetGamesSrc, streetGamesUiSrc, mpHudSrc, mainSrc, mpClientSrc, mpServerSrc]
    .every(code => !/chess_req|chess_resp|chess_move|chess_start|chess_end|chess_table_|[Ss]treetChess|STREET_CHESS|STREET_GAME_VENUES|[Gg]omoku|darkchess|约棋|sendChess|ChessRequest|caima|猜码|streetCaima|SG_ALLOWED_GAMES/.test(code));
  const seated = TABLES.length === 8 && /atStation\(/.test(arcadeHallSrc) &&
    /atStation\(/.test(arcadeRoomsSrc) && /visibleBoard\(/.test(arcadeRoomsSrc) &&
    /boards\.receive\(/.test(mpServerSrc) && /code:\s*'retired'/.test(mpServerSrc);
  record('static', '(MP15) No street cabinets, wagers, Caima or portable chess. Free play requires a seat',
    removed && seated, `removed=${removed} seated=${seated}`);

}

// ============================================================================
// Part B: Live Two-Client Server Parity Suite (All 5 LifestyleHub Tabs + Home + Yacht)
// ============================================================================
function connectWsClient(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const queue = [];
    const waiters = [];
    ws.on('message', (buf) => {
      let msg;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      for (let i = 0; i < waiters.length; i++) {
        if (waiters[i].pred(msg)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(msg);
          return;
        }
      }
      queue.push(msg);
    });
    const waitFor = (pred, timeoutMs = 4000, label = 'msg') =>
      new Promise((res, rej) => {
        for (let i = 0; i < queue.length; i++) {
          if (pred(queue[i])) {
            return res(queue.splice(i, 1)[0]);
          }
        }
        const entry = {
          pred,
          resolve: res,
          timer: setTimeout(() => {
            const idx = waiters.indexOf(entry);
            if (idx >= 0) waiters.splice(idx, 1);
            rej(new Error(`Timeout waiting for ${label}`));
          }, timeoutMs),
        };
        waiters.push(entry);
      });
    ws.on('open', () => resolve({ ws, queue, waitFor, send: (obj) => ws.send(JSON.stringify(obj)) }));
    ws.on('error', reject);
  });
}

async function runServerTwoClientParitySuite() {
  console.log('\n=== Part B: Live Two-Client Server Parity Suite (All 5 LifestyleHub Tabs) ===');
  const httpServer = http.createServer((_req, res) => res.end('ok'));
  const mockUsers = new Map([
    ['tok_a', { id: 'u_parity_a', username: 'player_a', nickname: '龙城房主A', residentNo: 'LZ-8801', role: 'resident', avatar: {}, gender: 'male' }],
    ['tok_b', { id: 'u_parity_b', username: 'player_b', nickname: '同城好友B', residentNo: 'LZ-8802', role: 'resident', avatar: {}, gender: 'female' }],
  ]);
  const mockStore = {
    getAcceptedFriendIds: (uid) => (uid === 'u_parity_a' ? ['u_parity_b'] : uid === 'u_parity_b' ? ['u_parity_a'] : []),
  };
  const mockAuthService = {
    verifySessionToken: (tok) => mockUsers.get(tok) || null,
    getStore: () => mockStore,
  };

  const mpServer = createMultiplayerServer({
    server: httpServer,
    authService: mockAuthService,
    wsPath: '/ws',
  });
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  const port = httpServer.address().port;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;

  let cliA = null;
  let cliB = null;
  try {
    cliA = await connectWsClient(wsUrl);
    cliA.send({
      t: 'hello',
      token: 'tok_a',
      x: -440,
      y: -2.2,
      z: 490,
      yaw: 0,
      ind: 0,
      cosmetics: {
        outfit: 'outfit_cyber_trench',
        backpack: 'back_pixel_wings',
        handheld: 'hand_neon_mic',
        summonVfx: 'vfx_golden_spark',
        titleFrame: 'frame_gold_crest',
        chatBubble: 'bubble_gold_vip',
        friendCard: 'card_diwang_gold',
        petId: 'pet_corgi',
        petAcc: 'acc_lime_scarf',
      },
    });
    const welA = await cliA.waitFor((m) => m.t === 'welcome', 4000, 'welA');

    cliB = await connectWsClient(wsUrl);
    cliB.send({ t: 'hello', token: 'tok_b', x: -435, y: -2.2, z: 492, yaw: 0, ind: 0 });
    const welB = await cliB.waitFor((m) => m.t === 'welcome', 4000, 'welB');

    // SP1: Tab 1 (Fashion) + Tab 3 (Pets) cosmetics hydrated on initial join + global onlineUsersMap friendCard
    const joinAonB = await cliB.waitFor((m) => m.t === 'join' && m.peers?.some((p) => p.id === welA.id), 4000, 'joinAonB');
    const peerA = joinAonB.peers.find((p) => p.id === welA.id);
    const liveMap1 = mpServer.getOnlineUsersMap();
    const liveA1 = liveMap1.get('u_parity_a');
    record(
      'server',
      '(SP1) Tab 1 Fashion & Tab 3 Pets synced on frame-0 join + global friendCard/titleFrame presence',
      Boolean(
        peerA?.cosmetics?.outfit === 'outfit_cyber_trench' &&
        peerA?.cosmetics?.backpack === 'back_pixel_wings' &&
        peerA?.cosmetics?.handheld === 'hand_neon_mic' &&
        peerA?.cosmetics?.summonVfx === 'vfx_golden_spark' &&
        peerA?.cosmetics?.titleFrame === 'frame_gold_crest' &&
        peerA?.cosmetics?.chatBubble === 'bubble_gold_vip' &&
        peerA?.cosmetics?.petId === 'pet_corgi' &&
        peerA?.cosmetics?.petAcc === 'acc_lime_scarf' &&
        liveA1?.friendCard === 'card_diwang_gold' &&
        liveA1?.titleFrame === 'frame_gold_crest'
      ),
      `outfit=${peerA?.cosmetics?.outfit} pet=${peerA?.cosmetics?.petId}:${peerA?.cosmetics?.petAcc} card=${liveA1?.friendCard}`
    );

    // SP2: Pro Emote broadcast outdoors
    cliA.send({ t: 'e', emote: 'emote_partner_dance' });
    const emoteMsg = await cliB.waitFor((m) => m.t === 'e' && m.id === welA.id, 3000, 'pro emote');
    record(
      'server',
      '(SP2) Tab 1 Pro Emote (emote_partner_dance) broadcasts identically to online peers',
      emoteMsg.emote === 'emote_partner_dance',
      `emote=${emoteMsg.emote}`
    );

    // SP3: Tab 2 Estate — Host enters home, sends live home_state_sync, invites friend, friend joins same homeKey
    const homeKey = 'u_parity_a:apt_1802';
    cliA.send({ t: 'home_sync', homeKey, ind: true });
    cliA.send({
      t: 'home_state_sync',
      homeKey,
      snapshot: {
        theme: 'cyber_neon',
        aquariumTier: 'tank_32',
        ownedFurniture: ['furn_espresso_bar', 'furn_hi_fi_deck'],
        ownedDecor: ['decor_countach_gold_statue', 'decor_longcheng_dragon'],
        trophyStats: { netWorthTier: 6, fishCount: 18, rushWins: 5, driftBest: 3, generosityTotal: 2000 },
      },
    });
    await new Promise((r) => setTimeout(r, 80));

    const liveAInHome = mpServer.getOnlineUsersMap().get('u_parity_a');
    cliB.queue.length = 0;
    cliA.queue.length = 0;
    cliB.send({ t: 'home_sync', homeKey, ind: true });

    const [hostJoinOnGuest, guestJoinOnHost, initHomeState] = await Promise.all([
      cliB.waitFor((m) => m.t === 'join' && m.peers?.some((p) => p.id === welA.id && p.homeKey === homeKey), 4000, 'hostJoinOnGuest'),
      cliA.waitFor((m) => m.t === 'join' && m.peers?.some((p) => p.id === welB.id && p.homeKey === homeKey), 4000, 'guestJoinOnHost'),
      cliB.waitFor((m) => m.t === 'home_state_update' && m.homeKey === homeKey, 4000, 'initHomeState'),
    ]);
    record(
      'server',
      '(SP3) Tab 2 Home Visiting: mutual instant join + live host interior snapshot + online openHomePropertyId',
      Boolean(
        hostJoinOnGuest &&
        guestJoinOnHost &&
        liveAInHome?.openHomePropertyId === 'apt_1802' &&
        initHomeState.snapshot?.theme === 'cyber_neon' &&
        initHomeState.snapshot?.aquariumTier === 'tank_32' &&
        initHomeState.snapshot?.ownedDecor?.includes('decor_countach_gold_statue') &&
        initHomeState.snapshot?.trophyStats?.netWorthTier === 6
      ),
      `openHome=${liveAInHome?.openHomePropertyId} theme=${initHomeState.snapshot?.theme} aq=${initHomeState.snapshot?.aquariumTier}`
    );

    // SP4: Host redecorates LIVE while friend is inside + plays emote inside shared home
    cliA.send({
      t: 'home_state_sync',
      homeKey,
      snapshot: { theme: 'shanghai_jade', aquariumTier: 'tank_32', ownedDecor: ['decor_bauhinia_crystal'] },
    });
    const liveRedecor = await cliB.waitFor((m) => m.t === 'home_state_update' && m.snapshot?.theme === 'shanghai_jade', 3000, 'liveRedecor');
    cliA.send({ t: 'e', emote: 'emote_dual_heart' });
    const homeEmote = await cliB.waitFor((m) => m.t === 'e' && m.id === welA.id && m.emote === 'emote_dual_heart', 3000, 'homeEmote');
    record(
      'server',
      '(SP4) Tab 2 Home Visiting: live redecoration & in-home emotes broadcast to visitors in real time',
      Boolean(liveRedecor.snapshot?.theme === 'shanghai_jade' && homeEmote.emote === 'emote_dual_heart'),
      `theme=${liveRedecor.snapshot?.theme} emote=${homeEmote.emote}`
    );

    // SP5: Tab 4 Boats — Host exits home & sails party_yacht while Guest stays indoors far away; Guest boards cross-AOI
    cliA.send({ t: 'home_sync', homeKey: null, ind: false });
    cliA.send({
      t: 'm',
      x: -522,
      y: -3.8,
      z: 634,
      yaw: 0.2,
      vy: 0,
      spd: 6.8,
      act: 'walk',
      veh: null,
      seat: 0,
      f: 0,
      ind: 0,
      wc: { id: 'party_yacht', x: -522, y: -5.0, z: 634, yaw: 0.2, spd: 6.8, ap: 1 },
    });
    await new Promise((r) => setTimeout(r, 80));

    cliB.queue.length = 0;
    cliA.queue.length = 0;
    cliB.send({ t: 'yacht_board', hostUserId: 'u_parity_a', watercraftId: 'party_yacht' });
    const [boardOk, hostJoined] = await Promise.all([
      cliB.waitFor((m) => m.t === 'yacht_board_ok', 4000, 'yacht_board_ok'),
      cliA.waitFor((m) => m.t === 'yacht_guest_joined', 4000, 'yacht_guest_joined'),
    ]);
    record(
      'server',
      '(SP5) Tab 4 Boats: indoor/cross-AOI friend boards host live moving party_yacht',
      Boolean(boardOk.hostId === welA.id && boardOk.wc?.id === 'party_yacht' && hostJoined.guestCount === 1),
      `wc=${boardOk.wc?.id} guestCount=${hostJoined.guestCount}`
    );

    // SP6: Yacht deck firework (prop_fx) & horn reach boarded guest
    cliA.send({ t: 'prop_fx', kind: 'firework', x: -522, y: -2.4, z: 634, yaw: 0.2, paletteIdx: 3 });
    cliA.send({ t: 'horn', x: -522, y: -5.0, z: 634, isCar: true, hornId: 'stock' });
    const [fwOnGuest, hornOnGuest] = await Promise.all([
      cliB.waitFor((m) => m.t === 'prop_fx' && m.id === welA.id && m.kind === 'firework', 3000, 'yacht fw'),
      cliB.waitFor((m) => m.t === 'horn' && m.id === welA.id, 3000, 'yacht horn'),
    ]);
    record(
      'server',
      '(SP6) Tab 4 Boats: deck fireworks (prop_fx) & horn reach onboard friends in real time',
      Boolean(fwOnGuest.kind === 'firework' && hornOnGuest.id === welA.id),
      `fw=${fwOnGuest.kind} horn=${hornOnGuest.hornId}`
    );

    // SP7: Tab 5 Spectacle — All 4 city spectacles broadcast to ALL online players identically
    mpServer.broadcastPlayerFireworkShow({ id: 'fw_t1', userNick: '龙城房主A', textContent: '柳州必胜', packageId: 'fw_sky_text' }, { id: 'fw_sky_text' });
    // Only the city resident's booking remains public while the O2O catalog is off.
    const commercial = { id: 'ad_t1', headline: '商户排期', slotId: 'mixc_west_led', isPlayerBooking: false };
    const booking = { id: 'player_t1', headline: '全城霸屏测试', slotId: 'all', isPlayerBooking: true };
    const campaigns = [commercial, { id: 'legacy_ad', headline: '旧排期' }, booking];
    mpServer.broadcastAdCampaigns(campaigns);
    mpServer.broadcastRedPacketSpawn({ id: 'rp_t1', sponsorNick: '龙城房主A', x: -446, y: -2.18, z: 488, remainingCount: 8 });
    mpServer.broadcastOtherworldSummon({ sponsorName: '龙城房主A', activeUntilMs: Date.now() + 300000, durationSec: 300 });

    const [spFw, spAds, spRp, spOw] = await Promise.all([
      cliB.waitFor((m) => m.t === 'player_firework_show', 3000, 'spFw'),
      cliB.waitFor((m) => m.t === 'ops_ads', 3000, 'spAds'),
      cliB.waitFor((m) => m.t === 'red_packet_spawn', 3000, 'spRp'),
      cliB.waitFor((m) => m.t === 'otherworld_summon', 3000, 'spOw'),
    ]);
    const hostAds = await cliA.waitFor((m) => m.t === 'ops_ads', 3000, 'hostAds');
    const playerOnly = (list) => Array.isArray(list) && list.length === 1 &&
      list[0].isPlayerBooking === true && list[0].id === booking.id && list[0].headline === '全城霸屏测试';
    const spOwSponsor = spOw.sponsorName || spOw.summon?.sponsorName || '';
    record(
      'server',
      '(SP7) Tab 5 Spectacle: custom fireworks, 16 LED screens, red packets & otherworld broadcast to all players',
      Boolean(
        spFw.order?.textContent === '柳州必胜' &&
        playerOnly(spAds.campaigns) && playerOnly(hostAds.campaigns) &&
        spRp.drop?.id === 'rp_t1' &&
        spOwSponsor === '龙城房主A'
      ),
      `fw=${spFw.order?.textContent} ad=${spAds.campaigns?.[0]?.headline} rp=${spRp.drop?.id} ow=${spOwSponsor}`
    );

    // Check the live re-broadcast against a deliberately unfiltered store on both clients.
    mockStore.getActiveAdCampaigns = () => campaigns;
    mockStore.getActiveO2OMerchants = () => [{ id: 'shop_t1' }];
    for (const enabled of [true, false]) {
      mpServer.setFeatureFlags({ o2o_coupons: enabled });
      const states = await Promise.all([cliA, cliB].map(async (client) => {
        const flags = await client.waitFor((m) => m.t === 'ops_flags', 3000, 'visibility flags');
        const ads = await client.waitFor((m) => m.t === 'ops_ads', 3000, 'visibility ads');
        const shops = await client.waitFor((m) => m.t === 'ops_merchants', 3000, 'visibility shops');
        return flags.flags?.o2o_coupons === enabled && (enabled
          ? ads.campaigns.some((c) => c.id === commercial.id && c.headline === commercial.headline) &&
            ads.campaigns.some((c) => c.id === booking.id) && shops.merchants[0]?.id === 'shop_t1'
          : playerOnly(ads.campaigns) && shops.merchants.length === 0);
      }));
      record(
        'server',
        enabled
          ? '(SP7a) Enabling O2O restores commercial screens and shops on both clients'
          : '(SP7b) Disabling O2O keeps resident screens and removes all shops on both clients',
        states.every(Boolean),
        states.join(',')
      );
    }
  } finally {
    try { cliA?.ws?.close(); } catch {}
    try { cliB?.ws?.close(); } catch {}
    await new Promise((r) => setTimeout(r, 50));
    mpServer.close();
    httpServer.close();
  }
}

// ============================================================================
// Part C: Live Two-Browser Playwright 3D Visual Parity Verification (BP1–BP12)
// ============================================================================
function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function startServer(port, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['server.mjs'], {
      cwd: PROJECT_DIR,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let started = false;
    const timeout = setTimeout(() => {
      if (!started) {
        proc.kill('SIGTERM');
        reject(new Error(`Server start timeout on port ${port}`));
      }
    }, 15000);
    proc.stdout.on('data', (d) => {
      if (d.toString().includes(`http://127.0.0.1:${port}`)) {
        started = true;
        clearTimeout(timeout);
        resolve(proc);
      }
    });
    proc.stderr.on('data', (d) => {
      if (!started) process.stderr.write(d);
    });
  });
}

async function httpJson(url, { method = 'GET', headers = {}, body = null } = {}) {
  const res = await fetch(url, {
    method,
    headers: {
      ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== null ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}

async function runAdminSpectacleGateCheck() {
  const port = await findFreePort();
  const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-parity-admin-'));
  const initAdminPw = 'ParityAdmin2026!';
  const server = await startServer(port, {
    DATA_DIR: tmpDataDir,
    ADMIN_INIT_PASSWORD: initAdminPw,
  });
  const baseHttp = `http://127.0.0.1:${port}`;
  let cli1 = null;
  let cli2 = null;
  try {
    // 1) All 4 player-callable POST /api/spectacle/* routes MUST return 403 admin_only
    const blockedChecks = await Promise.all([
      httpJson(`${baseHttp}/api/spectacle/firework`, { method: 'POST', body: { packageId: 'fw_sky_text', text: '测试烟花' } }),
      httpJson(`${baseHttp}/api/spectacle/screen`, { method: 'POST', body: { packageId: 'screen_wuxing', headline: '测试霸屏' } }),
      httpJson(`${baseHttp}/api/spectacle/red-packet`, { method: 'POST', body: { tierId: 'rp_luosifen' } }),
      httpJson(`${baseHttp}/api/spectacle/otherworld`, { method: 'POST', body: {} }),
    ]);
    const all403 = blockedChecks.every((r) => r.status === 403 && r.data?.code === 'admin_only');

    // 2) Admin login + 2 live WS players verify admin-launched 3D red packet rain broadcasts to ALL & player claim broadcasts decrement
    const loginRes = await httpJson(`${baseHttp}/api/admin/auth/login`, {
      method: 'POST',
      body: { username: 'xiexiong', password: initAdminPw },
    });
    const adminToken = loginRes.data?.token || '';
    await httpJson(`${baseHttp}/api/admin/ops/registration`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { mode: 'open', closed: false },
    });
    const regRes = await httpJson(`${baseHttp}/api/auth/register`, {
      method: 'POST',
      body: { username: `parity_rp_${Date.now().toString(36)}`, password: 'ParityUser123!', nick: '抢红包市民' },
    });
    const playerToken = regRes.data?.token || '';

    cli1 = await connectWsClient(`ws://127.0.0.1:${port}/ws`);
    cli2 = await connectWsClient(`ws://127.0.0.1:${port}/ws`);
    cli1.send({ t: 'hello', nick: '在线市民1', x: -446, y: -2, z: 488 });
    cli2.send({ t: 'hello', nick: '在线市民2', x: 520, y: 0, z: -120 });
    await Promise.all([
      cli1.waitFor((m) => m.t === 'welcome', 4000, 'cli1 welcome'),
      cli2.waitFor((m) => m.t === 'welcome', 4000, 'cli2 welcome'),
    ]);

    const spawnRes = await httpJson(`${baseHttp}/api/admin/world/red-packets`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        sponsorNick: '官方运营组',
        district: '风情港亲水广场',
        message: '后台空降全城红包雨测试！',
        x: -446,
        y: 0,
        z: 488,
        count: 5,
        totalAmount: 500,
        marquee: true,
      },
    });
    const dropId = spawnRes.data?.drop?.id || '';
    const [rp1, rp2] = await Promise.all([
      cli1.waitFor((m) => m.t === 'red_packet_spawn' && m.drop?.id === dropId, 4000, 'rp1'),
      cli2.waitFor((m) => m.t === 'red_packet_spawn' && m.drop?.id === dropId, 4000, 'rp2'),
    ]);

    const claimRes = await httpJson(`${baseHttp}/api/spectacle/red-packet/${encodeURIComponent(dropId)}/claim`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${playerToken}` },
      body: {},
    });
    const [cl1, cl2] = await Promise.all([
      cli1.waitFor((m) => m.t === 'red_packet_claimed' && m.dropId === dropId && m.remaining === 4, 4000, 'cl1'),
      cli2.waitFor((m) => m.t === 'red_packet_claimed' && m.dropId === dropId && m.remaining === 4, 4000, 'cl2'),
    ]);

    const delRes = await httpJson(`${baseHttp}/api/admin/world/red-packets/${encodeURIComponent(dropId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const recall1 = await cli1.waitFor((m) => m.t === 'red_packet_claimed' && m.dropId === dropId && m.remaining === 0, 4000, 'recall1');

    record(
      'server',
      '(SP8) Admin-only City Spectacle gate (player POST=403) + Admin 3D red-packet rain & player claim sync to all players',
      Boolean(
        all403 &&
        loginRes.status === 200 &&
        spawnRes.status === 200 &&
        rp1.drop?.sponsorNick === '官方运营组' &&
        rp2.drop?.id === dropId &&
        claimRes.status === 200 &&
        claimRes.data?.amount > 0 &&
        cl1.remaining === 4 &&
        cl2.remaining === 4 &&
        delRes.status === 200 &&
        recall1.remaining === 0
      ),
      `all403=${all403} spawn=${spawnRes.status} dropId=${dropId} claim=${claimRes.status}(+${claimRes.data?.amount}) del=${delRes.status}`
    );
  } finally {
    try { cli1?.ws?.close(); } catch {}
    try { cli2?.ws?.close(); } catch {}
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 150));
    await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function runRetiredChessAndCaimaCheck() {
  const port = await findFreePort();
  const tmpDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'lz-parity-chess-'));
  const initAdminPw = 'ParityAdmin2026!';
  const server = await startServer(port, {
    DATA_DIR: tmpDataDir,
    ADMIN_INIT_PASSWORD: initAdminPw,
  });
  const baseHttp = `http://127.0.0.1:${port}`;
  const wsUrl = `ws://127.0.0.1:${port}/ws`;
  let cliA = null;
  let cliB = null;
  let cliSpec = null;

  try {
    const loginRes = await httpJson(`${baseHttp}/api/admin/auth/login`, {
      method: 'POST',
      body: { username: 'xiexiong', password: initAdminPw },
    });
    const adminToken = loginRes.data?.token || '';
    await httpJson(`${baseHttp}/api/admin/ops/registration`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: { mode: 'open', closed: false },
    });

    const suffix = Date.now().toString(36);
    const [regA, regB] = await Promise.all([
      httpJson(`${baseHttp}/api/auth/register`, {
        method: 'POST',
        body: { username: `chess_a_${suffix}`, password: 'ParityUser123!', nick: '街边棋王A' },
      }),
      httpJson(`${baseHttp}/api/auth/register`, {
        method: 'POST',
        body: { username: `chess_b_${suffix}`, password: 'ParityUser123!', nick: '街边棋友B' },
      }),
    ]);
    const tokA = regA.data?.token || '';
    const tokB = regB.data?.token || '';
    const uidA = regA.data?.user?.id || '';
    const uidB = regB.data?.user?.id || '';

    // Give both accounts enough to accept even the legacy request.
    const [creditA, creditB] = await Promise.all([
      httpJson(`${baseHttp}/api/admin/players/${encodeURIComponent(uidA)}/save`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { patch: { coins: 1200 }, confirmPhrase: 'CONFIRM', reason: 'parity_sp9_seed' },
      }),
      httpJson(`${baseHttp}/api/admin/players/${encodeURIComponent(uidB)}/save`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: { patch: { coins: 1200 }, confirmPhrase: 'CONFIRM', reason: 'parity_sp9_seed' },
      }),
    ]);

    [cliA, cliB, cliSpec] = await Promise.all([
      connectWsClient(wsUrl),
      connectWsClient(wsUrl),
      connectWsClient(wsUrl),
    ]);
    cliA.send({ t: 'hello', token: tokA, x: -446, y: -2.0, z: 488, yaw: 0, ind: 0 });
    cliB.send({ t: 'hello', token: tokB, x: -443, y: -2.0, z: 488, yaw: Math.PI, ind: 0 });
    cliSpec.send({ t: 'hello', nick: '路过围观群众', x: -438, y: -2.0, z: 488, yaw: 0, ind: 0 });

    const [welA, welB] = await Promise.all([
      cliA.waitFor((m) => m.t === 'welcome', 4000, 'chess welA'),
      cliB.waitFor((m) => m.t === 'welcome', 4000, 'chess welB'),
      cliSpec.waitFor((m) => m.t === 'welcome', 4000, 'chess welSpec'),
    ]);

    cliA.send({ t: 'chess_req', targetId: welB.id, game: 'gomoku' });
    cliB.send({ t: 'chess_req', targetId: welA.id, game: 'darkchess' });
    cliB.send({ t: 'chess_resp', reqId: 'legacy', accept: true });
    const pair = [cliA, cliB];
    let retired = 0;
    for (const [i, cli] of pair.entries()) {
      for (const game of [['gomoku','darkchess'][i], 'caima']) {
        cli.send({ t:'sg',op:'join',tableId:'retired_stall',game,stake:100 });
        await cli.waitFor(m => m.t === 'sg' && m.op === 'error' && m.code === 'retired',3000,'legacy game denied');
        retired++;
      }
      cli.send({ t:'arcade',op:'join',table:TABLES[0].id });
      await cli.waitFor(m => m.t === 'arcade' && m.op === 'error',3000,'outdoor board denied');
    }
    cliSpec.send({t:'sg',op:'list'});
    const lobby = await cliSpec.waitFor(m => m.t === 'sg' && m.op === 'buskers',3000,'buskers only');
    const balances = await Promise.all([tokA, tokB].map(async (token) => {
      const r = await httpJson(`${baseHttp}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
      return r.data?.profile?.coins;
    }));
    const quiet = !lobby.tables && [...pair, cliSpec].every(c => !c.queue.some(m =>
      String(m.t).startsWith('chess_') || (m.t === 'sg' && (m.table || m.data?.reveal)) ||
      (m.t === 'arcade' && m.op === 'table')));
    record('server', '(SP9) Retired chess and Caima requests have no spectators, live tables or wallet charges',
      creditA.status === 200 && creditB.status === 200 && balances.every(n => n === 1200) && quiet && retired === 4,
      `balances=${balances} quiet=${quiet} retired=${retired}`);
  } finally {
    try { cliA?.ws?.close(); } catch {}
    try { cliB?.ws?.close(); } catch {}
    try { cliSpec?.ws?.close(); } catch {}
    server.kill('SIGTERM');
    await new Promise((r) => setTimeout(r, 150));
    await fs.rm(tmpDataDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function resolveChromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const p of candidates) {
    try {
      await fs.access(p);
      return p;
    } catch {}
  }
  return undefined;
}

async function runBrowserVisualParityChecks() {
  console.log('\n=== Part C: Live Two-Browser Playwright 3D Visual Parity Verification (BP1–BP12) ===');
  const port = await findFreePort();
  const server = await startServer(port);
  const baseUrl = `http://127.0.0.1:${port}/?autostart=1&unlockall=1&quality=mobile`;
  const executablePath = await resolveChromePath();
  let browser = null;

  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--ignore-gpu-blocklist', '--no-sandbox'],
    });

    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const ctxB = await browser.newContext({
      viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3,
    });
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();

    const errors = [];
    pageA.on('pageerror', (e) => errors.push(`A: ${e}`));
    pageB.on('pageerror', (e) => errors.push(`B: ${e}`));

    await Promise.all([
      pageA.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }),
      pageB.goto(baseUrl, { waitUntil: 'domcontentloaded', timeout: 60000 }),
    ]);

    await Promise.all([
      pageA.waitForFunction(() => Boolean(window.__LZ_DEBUG__?.ready && window.__LZ_DEBUG__?.watercraft && window.__LZ_DEBUG__?.multiplayer?.isConnected?.()), null, { timeout: 90000 }),
      pageB.waitForFunction(() => Boolean(window.__LZ_DEBUG__?.ready && window.__LZ_DEBUG__?.watercraft && window.__LZ_DEBUG__?.multiplayer?.isConnected?.()), null, { timeout: 90000 }),
    ]);

    const screens = await Promise.all([pageA, pageB].map((page) => page.evaluate(() => {
      const M = window.__LZ_DEBUG__;
      const { renderer } = M.engine;
      const canvas = renderer.domElement;
      return {
        tier: M.perfManager.getTier(), rendererTier: M.engine.getQualityTier(), touch: M.touchControls.isActive(),
        w: canvas.width, h: canvas.height, viewport: [innerWidth, innerHeight], dpr: renderer.getPixelRatio(),
      };
    })));
    record('browser', '(BP0) Both clients use the mobile profile, one with touch enabled and DPR 3 emulation',
      screens.every((s, i) => s.tier === 'mobile' && s.rendererTier === 'mobile' && s.touch === Boolean(i) &&
        s.dpr > 0 && s.dpr <= 2 && Math.abs(s.w - s.viewport[0] * s.dpr) < 2 &&
        Math.abs(s.h - s.viewport[1] * s.dpr) < 2), JSON.stringify(screens));

    // BP1: Spectator B sees Host A's REAL 24.5m party_yacht (NOT a boxy 11.8m knock-off!)
    const hostId = await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      dbg.watercraft.summonAndBoard('party_yacht', 'dock_fengqing');
      return dbg.multiplayer.getSelfId();
    });
    // Position Spectator B on the nearby pier overlooking the yacht
    await pageB.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      dbg.player.teleport(-504, 588, -2.0, { yaw: 0, exact: true, silent: true });
      dbg.multiplayer.sendMoveState(
        { x: -504, y: -2.0, z: 588, yaw: 0, vy: 0, spd: 0, act: 'idle', veh: null, seat: 0, f: 0, ind: 0, wc: null },
        true
      );
    });

    await pageB.waitForFunction(
      (hid) => {
        const dbg = window.__LZ_DEBUG__;
        const pose = dbg?.remotePlayers?.getRemoteWatercraftPose?.(hid);
        return Boolean(pose && pose.group && pose.group.visible);
      },
      hostId,
      { timeout: 15000 }
    );
    await pageB.waitForTimeout(300);

    const spectatorBoatInspect = await pageB.evaluate((hid) => {
      const dbg = window.__LZ_DEBUG__;
      const pose = dbg.remotePlayers.getRemoteWatercraftPose(hid);
      const grp = pose?.group;
      if (!grp) return null;
      grp.updateMatrixWorld(true);
      const names = [];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      grp.traverse((o) => {
        if (!o || !o.isMesh || !o.visible || /Wake/i.test(o.name)) return;
        names.push(o.name);
        o.geometry.computeBoundingBox?.();
        const bb = o.geometry.boundingBox;
        if (!bb) return;
        minX = Math.min(minX, bb.min.x);
        maxX = Math.max(maxX, bb.max.x);
        minY = Math.min(minY, bb.min.y);
        maxY = Math.max(maxY, bb.max.y);
        minZ = Math.min(minZ, bb.min.z);
        maxZ = Math.max(maxZ, bb.max.z);
      });
      return {
        groupName: grp.name,
        meshCount: names.length,
        names,
        localW: Number((maxX - minX).toFixed(2)),
        localH: Number((maxY - minY).toFixed(2)),
        localL: Number((maxZ - minZ).toFixed(2)),
      };
    }, hostId);

    record(
      'browser',
      '(BP1) Spectator B sees REAL 24.5m party_yacht (WatercraftBody + Deck + Glass, zero boxy 11.8m knock-off)',
      Boolean(
        spectatorBoatInspect &&
        spectatorBoatInspect.names.includes('WatercraftBody_party_yacht') &&
        spectatorBoatInspect.names.includes('WatercraftDeck_party_yacht') &&
        spectatorBoatInspect.names.includes('WatercraftGlass_party_yacht') &&
        spectatorBoatInspect.localL >= 20.0 &&
        spectatorBoatInspect.localW >= 6.0
      ),
      JSON.stringify(spectatorBoatInspect)
    );

    if (SCREENSHOT_DIR) {
      await pageB.evaluate((hid) => {
        const dbg = window.__LZ_DEBUG__;
        const pose = dbg.remotePlayers.getRemoteWatercraftPose(hid);
        if (pose) {
          dbg.setCamera([pose.x + 22, pose.y + 9, pose.z + 18], [pose.x, pose.y + 2.2, pose.z]);
        }
      }, hostId);
      await pageB.waitForTimeout(250);
      await pageB.screenshot({ path: path.join(SCREENSHOT_DIR, 'spectator-real-yacht.png') });
    }

    // BP2: Spectator B sees Host A's real cosmetics (outfit + backpack + handheld) & real 3D pet (even at quality=mobile!)
    await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      dbg.watercraft.recallWatercraft();
      dbg.player.teleport(-448, 492, -2.0, { yaw: 0, exact: true, silent: true });
      dbg.multiplayer.sendCosmeticsSync({
        outfit: 'outfit_cyber_trench',
        backpack: 'back_pixel_wings',
        handheld: 'hand_neon_mic',
        summonVfx: 'vfx_golden_spark',
        titleFrame: 'frame_gold_crest',
        chatBubble: 'bubble_gold_vip',
        friendCard: 'card_diwang_gold',
        petId: 'pet_corgi',
        petAcc: 'acc_lime_scarf',
      });
      dbg.multiplayer.sendMoveState(
        { x: -448, y: -2.0, z: 492, yaw: 0, vy: 0, spd: 0, act: 'idle', veh: null, seat: 0, f: 0, ind: 0, wc: null },
        true
      );
    });
    await pageB.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      dbg.player.teleport(-444, 492, -2.0, { yaw: -Math.PI / 2, exact: true, silent: true });
      dbg.multiplayer.sendMoveState(
        { x: -444, y: -2.0, z: 492, yaw: -Math.PI / 2, vy: 0, spd: 0, act: 'idle', veh: null, seat: 0, f: 0, ind: 0, wc: null },
        true
      );
    });
    await pageB.waitForFunction(
      (hid) => {
        const p = window.__LZ_DEBUG__?.remotePlayers?.getPeers?.()?.find((x) => x.id === hid);
        return Boolean(p?.cosmetics?.outfit === 'outfit_cyber_trench' && p?.cosmetics?.petId === 'pet_corgi');
      },
      hostId,
      { timeout: 10000 }
    );
    await pageB.waitForTimeout(450);

    const cosAndPetInspect = await pageB.evaluate((hid) => {
      const dbg = window.__LZ_DEBUG__;
      const peerSnap = dbg.remotePlayers.getPeers().find((x) => x.id === hid);
      const rpRoot = dbg.remotePlayers.group.getObjectByName(`RemotePlayer_${hid}`);
      let hasPetGroup = false;
      let hasAvatar = false;
      if (rpRoot) {
        rpRoot.traverse((o) => {
          if (o?.name?.includes('CompanionPet')) hasPetGroup = true;
          if (o?.userData?.setCosmetics) hasAvatar = true;
        });
      }
      return {
        outfit: peerSnap?.cosmetics?.outfit || '',
        petId: peerSnap?.cosmetics?.petId || '',
        petAcc: peerSnap?.cosmetics?.petAcc || '',
        hasAvatar,
        hasPetGroup,
      };
    }, hostId);
    record(
      'browser',
      '(BP2) Spectator B sees Host A real high-fashion cosmetics & 3D companion pet (even at quality=mobile)',
      Boolean(
        cosAndPetInspect.outfit === 'outfit_cyber_trench' &&
        cosAndPetInspect.petId === 'pet_corgi' &&
        cosAndPetInspect.hasAvatar &&
        cosAndPetInspect.hasPetGroup
      ),
      JSON.stringify(cosAndPetInspect)
    );

    // BP3: Home Visiting — Host A enters apt_1802 with custom theme & pushes live snapshot; Guest B visits same homeKey and sees Host A + live theme!
    const sharedHomeKey = await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      dbg.realEstate.teleportToHome('apt_1802');
      const hk = dbg.realEstate.getActiveHomeKey();
      dbg.multiplayer.sendHomeStateSync(hk, {
        theme: 'cyber_neon',
        aquariumTier: 'tank_32',
        ownedFurniture: ['furn_espresso_bar'],
        ownedDecor: ['decor_countach_gold_statue'],
        ownerNick: '实测房主A',
        ownerResidentNo: 'LZ-9901',
      });
      return hk;
    });
    await pageA.waitForTimeout(250);

    const [hostUidForHome] = sharedHomeKey.split(':');
    await pageB.evaluate(({ hUid }) => {
      const dbg = window.__LZ_DEBUG__;
      dbg.realEstate.visitFriendHome({
        hostUserId: hUid,
        hostNick: '实测房主A',
        propertyId: 'apt_1802',
        themeId: 'native_oak',
      });
    }, { hUid: hostUidForHome });

    await pageB.waitForFunction(
      (hid) => {
        const dbg = window.__LZ_DEBUG__;
        const p = dbg?.remotePlayers?.getPeers?.()?.find((x) => x.id === hid);
        const root = dbg?.remotePlayers?.group?.getObjectByName?.(`RemotePlayer_${hid}`);
        return Boolean(p && root && root.visible);
      },
      hostId,
      { timeout: 10000 }
    );
    await pageB.waitForTimeout(300);

    const homeParity = await pageB.evaluate((hid) => {
      const dbg = window.__LZ_DEBUG__;
      const peer = dbg.remotePlayers.getPeers().find((x) => x.id === hid);
      const root = dbg.remotePlayers.group.getObjectByName(`RemotePlayer_${hid}`);
      const visit = dbg.realEstate.getVisitingSession();
      return {
        guestHomeKey: dbg.realEstate.getActiveHomeKey(),
        peerHomeKey: peer?.homeKey || '',
        peerVisibleInRoom: Boolean(root?.visible),
        visitHostNick: visit?.hostNick || '',
        visitHostResNo: visit?.hostResidentNo || '',
      };
    }, hostId);
    record(
      'browser',
      '(BP3) Home Visiting: Guest B sees Host A visible in same apt_1802 room & receives live host snapshot',
      Boolean(
        homeParity.peerVisibleInRoom &&
        homeParity.guestHomeKey === sharedHomeKey &&
        homeParity.peerHomeKey === sharedHomeKey &&
        homeParity.visitHostNick === '实测房主A' &&
        homeParity.visitHostResNo === 'LZ-9901'
      ),
      JSON.stringify(homeParity)
    );

    // BP4: Cross-AOI Yacht Boarding from inside Guest B's visited home directly onto Host A's live yacht
    await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      dbg.watercraft.summonAndBoard('party_yacht', 'dock_fengqing');
    });
    await pageA.waitForTimeout(300);
    await pageB.evaluate((hid) => {
      window.__LZ_DEBUG__.multiplayer.sendYachtBoard({ hostId: hid, watercraftId: 'party_yacht' });
    }, hostId);
    await pageB.waitForFunction(() => Boolean(window.__LZ_DEBUG__?.watercraft?.isGuestBoarded?.()), null, { timeout: 10000 });
    await pageB.waitForTimeout(350);

    const boardedInspect = await Promise.all([
      pageA.evaluate(() => window.__LZ_DEBUG__.watercraft.getState().position),
      pageB.evaluate(() => {
        const dbg = window.__LZ_DEBUG__;
        return {
          guestBoarded: dbg.watercraft.isGuestBoarded(),
          indoors: Boolean(dbg.indoorManager?.isIndoors?.()),
          pos: { x: dbg.player.position.x, z: dbg.player.position.z },
        };
      }),
    ]);
    const distBoarded = Math.hypot(boardedInspect[1].pos.x - boardedInspect[0].x, boardedInspect[1].pos.z - boardedInspect[0].z);
    record(
      'browser',
      '(BP4) Cross-AOI indoor Guest B boards Host A live party_yacht onto exact moving deck',
      Boolean(boardedInspect[1].guestBoarded && !boardedInspect[1].indoors && distBoarded < 16),
      `guestBoarded=${boardedInspect[1].guestBoarded} indoors=${boardedInspect[1].indoors} dist=${distBoarded.toFixed(1)}m`
    );

    // BP5: LifestyleHubModal exposes ONLY 4 personal tabs (no player spectacle tab)
    const hubTabs = await pageA.evaluate(async () => {
      const dbg = window.__LZ_DEBUG__;
      dbg.openLifestyleHubModal?.('fashion');
      await new Promise((r) => setTimeout(r, 350));
      const btns = Array.from(document.querySelectorAll('#lz-lifestyle-hub-modal [data-lsh-tab]')).map((b) => b.dataset.lshTab);
      dbg.lifestyleHubModal?.close?.();
      return btns;
    });
    record(
      'browser',
      '(BP5) LifestyleHubModal shows ONLY 4 personal tabs (fashion/estate/pets/boats) — zero player spectacle tab',
      hubTabs.length === 4 && !hubTabs.includes('spectacle') && ['fashion', 'estate', 'pets', 'boats'].every((t) => hubTabs.includes(t)),
      `tabs=[${hubTabs.join(',')}]`
    );

    // BP6: Primary Home (diwang_72f) — ID card sync, goHome({ wakeUp: true }) enters prop-diwang_72f with 3D decor/furniture/aquarium & 0 obstacle overlaps
    const diwangPrimaryInspect = await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      dbg.progressStore?.upgradeAquariumTier?.('tank_24');
      for (const fid of ['furn_beanbag', 'furn_photo_wall', 'furn_coffee_bar', 'furn_esports_desk', 'furn_trophy_cabinet', 'furn_car_model_wall']) {
        dbg.progressStore?.buyHomeFurniture?.(fid);
      }
      for (const did of ['decor_countach_gold_statue', 'decor_longcheng_dragon', 'decor_champion_fridge', 'decor_vinyl_player']) {
        dbg.progressStore?.buyItem?.(did, 0, 1);
      }
      dbg.progressStore?.buyOrEquipHomeTheme?.('cyber_esports', 'diwang_72f');
      const setRes = dbg.realEstate.setPrimaryProperty('diwang_72f');
      const idCardRoom = dbg.progressStore?.getProfile?.()?.idCard?.apartmentRoom || '';
      const goRes = dbg.goHome({ wakeUp: true });
      const activeZoneId = dbg.indoorManager?.getCurrentZone?.()?.id || '';
      const activePropId = dbg.realEstate?.getActivePropertyId?.() || '';
      const built = dbg.realEstate?.ensurePropertyBuilt?.('diwang_72f');
      const grp = built?.group || dbg.realEstate?.root?.getObjectByName?.('Residence_diwang_72f');

      let visibleFurnCount = 0;
      let visibleDecorCount = 0;
      let aquariumVisible = false;
      let plaqueVisible = false;
      if (grp) {
        grp.traverse((o) => {
          if (!o || !o.name) return;
          if (/^Residence_diwang_72f_Furn_/.test(o.name) && o.visible) visibleFurnCount++;
          if (/^Residence_diwang_72f_Decor_/.test(o.name) && o.visible) visibleDecorCount++;
          if (o.name === 'Residence_diwang_72f_LivingAquarium' && o.visible) aquariumVisible = true;
          if (o.name === 'Residence_diwang_72f_ResidentPlaqueFace' && o.visible) plaqueVisible = true;
        });
      }

      const obstacles = built?.roomBounds?.obstacles || [];
      const playerR = 0.25;
      const checkPts = [
        ['entrySpawnPos', built?.entrySpawnPos],
        ['exitInteractPos', built?.exitInteractPos],
        ['playerPos', [dbg.player.position.x, dbg.player.position.y, dbg.player.position.z]],
      ].filter(([, p]) => Array.isArray(p) && p.length >= 3);
      const overlaps = [];
      for (const [label, pt] of checkPts) {
        for (const o of obstacles) {
          const yOk = (o.yMin == null || pt[1] + 1.6 > o.yMin) && (o.yMax == null || pt[1] < o.yMax);
          if (!yOk) continue;
          if (pt[0] >= o.minX - playerR && pt[0] <= o.maxX + playerR && pt[2] >= o.minZ - playerR && pt[2] <= o.maxZ + playerR) {
            overlaps.push(`${label}->${o.tag}`);
          }
        }
      }

      return {
        setOk: Boolean(setRes?.ok),
        goOk: Boolean(goRes?.ok || goRes === true),
        idCardRoom,
        activeZoneId,
        activePropId,
        aquariumVisible,
        plaqueVisible,
        visibleFurnCount,
        visibleDecorCount,
        obstacleCount: obstacles.length,
        overlaps,
      };
    });
    record(
      'browser',
      '(BP6) Primary Home diwang_72f: ID card sync, goHome({ wakeUp: true }) enters prop-diwang_72f with 3D aquarium/furniture/decor & 0 spawn/exit overlaps',
      Boolean(
        diwangPrimaryInspect.setOk &&
        diwangPrimaryInspect.goOk &&
        diwangPrimaryInspect.idCardRoom.includes('地王') &&
        diwangPrimaryInspect.activeZoneId === 'prop-diwang_72f' &&
        diwangPrimaryInspect.activePropId === 'diwang_72f' &&
        diwangPrimaryInspect.aquariumVisible &&
        diwangPrimaryInspect.plaqueVisible &&
        diwangPrimaryInspect.visibleFurnCount >= 4 &&
        diwangPrimaryInspect.visibleDecorCount >= 3 &&
        diwangPrimaryInspect.overlaps.length === 0
      ),
      JSON.stringify(diwangPrimaryInspect)
    );

    // BP7: Non-1802 Visiting Parity — Guest B visits Host A inside diwang_72f & receives Host A's live theme, aquariumTier, furniture, decor, trophyStats & host plaque
    const sharedDiwangHomeKey = await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      const hk = dbg.realEstate.getActiveHomeKey();
      dbg.multiplayer.sendHomeStateSync(hk, {
        theme: 'cyber_esports',
        aquariumTier: 'tank_24',
        ownedFurniture: ['furn_coffee_bar', 'furn_esports_desk', 'furn_trophy_cabinet', 'furn_car_model_wall'],
        ownedDecor: ['decor_countach_gold_statue', 'decor_longcheng_dragon', 'decor_champion_fridge', 'decor_vinyl_player'],
        ownedVehicles: ['ninebot', 'wuling_mini', 'countach'],
        trophyStats: { netWorthTier: 6, fishCount: 22, rushWins: 5, driftBest: 3, generosityTotal: 2500 },
        ownerNick: '云端房主A',
        ownerResidentNo: 'LZ-7201',
      });
      return hk;
    });
    await pageA.waitForTimeout(250);

    const [hostUidDiwang] = sharedDiwangHomeKey.split(':');
    await pageB.evaluate(({ hUid }) => {
      const dbg = window.__LZ_DEBUG__;
      if (dbg.watercraft?.isGuestBoarded?.() || dbg.watercraft?.isRiding?.()) {
        dbg.watercraft.disembark?.({ skipTeleport: true, recall: false });
      }
      dbg.realEstate.visitFriendHome({
        hostUserId: hUid,
        hostNick: '云端房主A',
        propertyId: 'diwang_72f',
        themeId: 'native_oak',
      });
    }, { hUid: hostUidDiwang });

    await pageB.waitForFunction(
      (hid) => {
        const dbg = window.__LZ_DEBUG__;
        const p = dbg?.remotePlayers?.getPeers?.()?.find((x) => x.id === hid);
        const root = dbg?.remotePlayers?.group?.getObjectByName?.(`RemotePlayer_${hid}`);
        const visit = dbg?.realEstate?.getVisitingSession?.();
        const built = dbg?.realEstate?.ensurePropertyBuilt?.('diwang_72f');
        return Boolean(
          p &&
          root &&
          root.visible &&
          visit?.hostResidentNo === 'LZ-7201' &&
          built?.group?.userData?.appliedTheme === 'cyber_esports'
        );
      },
      hostId,
      { timeout: 10000 }
    );
    await pageB.waitForTimeout(300);

    const diwangGuestParity = await pageB.evaluate((hid) => {
      const dbg = window.__LZ_DEBUG__;
      const peer = dbg.remotePlayers.getPeers().find((x) => x.id === hid);
      const root = dbg.remotePlayers.group.getObjectByName(`RemotePlayer_${hid}`);
      const visit = dbg.realEstate.getVisitingSession();
      const built = dbg.realEstate.ensurePropertyBuilt('diwang_72f');
      const grp = built?.group || null;
      const aqCab = grp?.getObjectByName?.('Residence_diwang_72f_AquariumCabinet') || null;
      const trophyCups = grp?.getObjectByName?.('Residence_diwang_72f_TrophyCups') || null;
      const plaqueFace = grp?.getObjectByName?.('Residence_diwang_72f_ResidentPlaqueFace') || null;
      const visibleFurn = [];
      const visibleDecor = [];
      if (grp) {
        grp.traverse((o) => {
          if (!o || !o.name) return;
          if (/^Residence_diwang_72f_Furn_/.test(o.name) && o.visible) visibleFurn.push(o.name);
          if (/^Residence_diwang_72f_Decor_/.test(o.name) && o.visible) visibleDecor.push(o.name);
        });
      }
      return {
        guestHomeKey: dbg.realEstate.getActiveHomeKey(),
        peerHomeKey: peer?.homeKey || '',
        peerVisibleInRoom: Boolean(root?.visible),
        visitHostNick: visit?.hostNick || '',
        visitHostResNo: visit?.hostResidentNo || '',
        appliedTheme: grp?.userData?.appliedTheme || '',
        appliedAquariumTier: grp?.userData?.appliedAquariumTier || '',
        aqScaleX: aqCab ? Number(aqCab.scale.x.toFixed(2)) : 0,
        visibleFurnCount: visibleFurn.length,
        visibleDecorCount: visibleDecor.length,
        hasTrophyCups: Boolean(trophyCups),
        appliedTrophyTier: grp?.userData?.appliedTrophyStats?.netWorthTier ?? 0,
        plaqueState: plaqueFace?.userData?.plaqueState || null,
      };
    }, hostId);
    record(
      'browser',
      '(BP7) Non-1802 Visiting Parity (diwang_72f): Guest B sees Host A + live theme, tank_24, furniture, decor, trophies & host plaque',
      Boolean(
        diwangGuestParity.peerVisibleInRoom &&
        diwangGuestParity.guestHomeKey === sharedDiwangHomeKey &&
        diwangGuestParity.peerHomeKey === sharedDiwangHomeKey &&
        diwangGuestParity.appliedTheme === 'cyber_esports' &&
        diwangGuestParity.appliedAquariumTier === 'tank_24' &&
        diwangGuestParity.aqScaleX >= 1.15 &&
        diwangGuestParity.visibleFurnCount >= 4 &&
        diwangGuestParity.visibleDecorCount >= 4 &&
        diwangGuestParity.hasTrophyCups &&
        diwangGuestParity.appliedTrophyTier === 6 &&
        diwangGuestParity.plaqueState?.name === '云端房主A' &&
        diwangGuestParity.plaqueState?.residentNo === 'LZ-7201' &&
        diwangGuestParity.plaqueState?.isVisiting === true
      ),
      JSON.stringify(diwangGuestParity)
    );

    // BP8: Diwang 72F Optical Telescope — enterTelescopeMode overrides camera, zoom changes camera.fov, exit restores cleanly
    const telescopeInspect = await pageA.evaluate(async () => {
      const dbg = window.__LZ_DEBUG__;
      const fovBefore = Number(dbg.engine.camera.fov);
      const entered = Boolean(dbg.realEstate.enterTelescopeMode('diwang_72f'));
      await new Promise((r) => setTimeout(r, 200));
      const activeDuring = Boolean(dbg.realEstate.isTelescopeActive());
      const camOverrideDuring = Boolean(dbg.player.isCameraOverride);
      const hudVisibleDuring = Boolean(document.querySelector('#lz-telescope-hud')?.classList?.contains('is-open') || (document.querySelector('#lz-telescope-hud') && !document.querySelector('#lz-telescope-hud').hidden));
      const fov1x = Number(dbg.engine.camera.fov);
      const camYDuring = Number(dbg.engine.camera.position.y.toFixed(2));
      dbg.realEstate.setTelescopeZoom(4, { immediate: true, silent: true });
      await new Promise((r) => setTimeout(r, 120));
      const fov4x = Number(dbg.engine.camera.fov);
      dbg.realEstate.exitTelescopeMode({ silent: true });
      await new Promise((r) => setTimeout(r, 150));
      const activeAfter = Boolean(dbg.realEstate.isTelescopeActive());
      const camOverrideAfter = Boolean(dbg.player.isCameraOverride);
      const fovAfter = Number(dbg.engine.camera.fov);
      return {
        entered,
        activeDuring,
        camOverrideDuring,
        hudVisibleDuring,
        camYDuring,
        fovBefore: Number(fovBefore.toFixed(2)),
        fov1x: Number(fov1x.toFixed(2)),
        fov4x: Number(fov4x.toFixed(2)),
        activeAfter,
        camOverrideAfter,
        fovAfter: Number(fovAfter.toFixed(2)),
      };
    });
    record(
      'browser',
      '(BP8) Diwang 72F Optical Telescope: enter overrides camera cleanly, 4x zoom narrows camera.fov, exit restores cleanly',
      Boolean(
        telescopeInspect.entered &&
        telescopeInspect.activeDuring &&
        telescopeInspect.camOverrideDuring &&
        telescopeInspect.hudVisibleDuring &&
        telescopeInspect.camYDuring > 240 &&
        telescopeInspect.fov4x < telescopeInspect.fov1x - 20 &&
        !telescopeInspect.activeAfter &&
        !telescopeInspect.camOverrideAfter &&
        Math.abs(telescopeInspect.fovAfter - telescopeInspect.fovBefore) < 5
      ),
      JSON.stringify(telescopeInspect)
    );

    // Exit diwang_72f back outdoors before testing the arcade, Wenchang Underpass, and Fengqinggang pet stairs
    await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      if (dbg.indoorManager?.isIndoors?.()) {
        dbg.indoorManager.exitZone({ silent: true });
      }
    });
    await pageA.waitForTimeout(200);

    // BP9: enter from the map, walk to the real cabinet, play and return through the door.
    const room = arcadeWalk(pageA);
    await room.enter();
    await room.approach('A01');
    await room.open('A01','play');
    await pageA.waitForFunction(() => window.__LZ_DEBUG__.basketball3D?.isActive());
    await pageA.waitForTimeout(350);
    const bballInspect = await pageA.evaluate(() => {
      const dbg = window.__LZ_DEBUG__;
      const hoops = dbg.basketball3D.getHoops();
      let visibleBall = false;
      let visibleArcDots = 0;
      let visibleRimFx = false;
      if (dbg.basketball3D?.group) {
        dbg.basketball3D.group.traverse((o) => {
          if (!o || !o.visible) return;
          if (o.name === 'Basketball3DHeldBall' || /^Basketball3DBall_/.test(o.name)) visibleBall = true;
          if (/^Basketball3DArcDot_/.test(o.name)) visibleArcDots++;
          if (o.name === 'Basketball3DAnimatedNet' || o.name === 'Basketball3DRimAccentRing') visibleRimFx = true;
        });
      }
      return { count:hoops.length, rims:hoops.reduce((n,h)=>n+h.targets.length,0),
        id:dbg.basketball3D.getState().activeHoopId, visibleBall, visibleArcDots, visibleRimFx };
    });
    await pageA.keyboard.press('Escape');
    await pageA.waitForFunction(() => !window.__LZ_DEBUG__.basketball3D.isActive());
    // 离场后的首个按键可早于下一帧。锁与机器状态必须在同一事件内解除。
    bballInspect.unlocked = await pageA.evaluate(()=>!window.__MAP_STUDIO__.player.isMovementLocked);
    await room.exit();
    record('browser','(BP9) Walk into MixC arcade and play A01, real 3D ball and trajectory, clean exit',
      bballInspect.unlocked && bballInspect.count === 6 && bballInspect.rims === 12 && bballInspect.id === 'mixc_A01' &&
      bballInspect.visibleBall && bballInspect.visibleArcDots >= 5 && bballInspect.visibleRimFx,
      JSON.stringify(bballInspect));

    // BP10: Wenchang Underpass Camera Clearance (walking & driving stay inside tunnel, NEVER snapped onto roof looking down)
    const underpassInspect = await pageA.evaluate(async () => {
      const dbg = window.__LZ_DEBUG__;
      const tx = 2403;
      const tz = -1080.7;
      const terrainY = dbg.mapCtx.sampleHeight(tx, tz);
      const underpassSurf = dbg.collision.sampleWalkableY(tx, tz, terrainY - 5.8, { stepUp: 1.2 });
      const floorY = Number.isFinite(underpassSurf?.y) ? underpassSurf.y : terrainY - 6.52;
      const ceilingY = Number.isFinite(underpassSurf?.ceilingY) ? underpassSurf.ceilingY : terrainY - 0.55;

      // 1) Walking inside covered tunnel
      dbg.player.teleport(tx, tz, floorY, { yaw: Math.PI / 2, exact: true, silent: true });
      await new Promise((r) => setTimeout(r, 450));
      const walkCamY = Number(dbg.engine.camera.position.y.toFixed(2));
      const walkPlayerY = Number(dbg.player.position.y.toFixed(2));
      const walkDir = dbg.engine.camera.getWorldDirection(dbg.player.position.clone());
      const walkDirY = Number(walkDir.y.toFixed(3));

      // 2) Driving inside covered tunnel
      dbg.player.enterVehicle('ae86');
      await new Promise((r) => setTimeout(r, 150));
      if (dbg.player.carState) {
        dbg.player.carState.x = tx;
        dbg.player.carState.y = floorY;
        dbg.player.carState.z = tz;
        dbg.player.carState.heading = Math.PI / 2;
        dbg.player.carState.speed = 6.0;
      }
      await new Promise((r) => setTimeout(r, 450));
      const driveCamY = Number(dbg.engine.camera.position.y.toFixed(2));
      const drivePlayerY = Number(dbg.player.position.y.toFixed(2));
      const driveDir = dbg.engine.camera.getWorldDirection(dbg.player.position.clone());
      const driveDirY = Number(driveDir.y.toFixed(3));
      dbg.player.dismount({ silent: true });
      dbg.player.recallAllVehicles?.({ silent: true });

      return {
        terrainY: Number(terrainY.toFixed(2)),
        floorY: Number(floorY.toFixed(2)),
        ceilingY: Number(ceilingY.toFixed(2)),
        isTunnelSurf: Boolean(underpassSurf?.isTunnel || underpassSurf?.forceOverride),
        walkPlayerY,
        walkCamY,
        walkDirY,
        drivePlayerY,
        driveCamY,
        driveDirY,
      };
    });
    record(
      'browser',
      '(BP10) Wenchang Underpass camera stays inside tunnel below ceiling (both walking & driving, zero roof top-down snap)',
      Boolean(
        underpassInspect.isTunnelSurf &&
        underpassInspect.walkCamY > underpassInspect.walkPlayerY + 0.2 &&
        underpassInspect.walkCamY < underpassInspect.ceilingY + 0.15 &&
        underpassInspect.walkDirY > -0.65 &&
        underpassInspect.driveCamY > underpassInspect.drivePlayerY + 0.2 &&
        underpassInspect.driveCamY < underpassInspect.ceilingY + 0.15 &&
        underpassInspect.driveDirY > -0.65
      ),
      JSON.stringify(underpassInspect)
    );

    // BP11: Pet at Fengqinggang stairs/elevated terrace stays on elevated walkable surface (does NOT drop to raw terrain!)
    const petStairsInspect = await pageA.evaluate(async () => {
      const dbg = window.__LZ_DEBUG__;
      dbg.progressStore?.buyPet?.('pet_corgi');
      dbg.progressStore?.setActivePet?.('pet_corgi');
      dbg.companionPets?.setPetConfig?.({ petId: 'pet_corgi', accessoryId: 'acc_lime_scarf', stowed: false });
      // Probe Fengqinggang stairs & elevated upper terrace points where walkableY sits clearly above raw terrain
      const candidates = [
        [-528.0, 437.0, 6.0],
        [-528.0, 441.0, 4.5],
        [-567.0, 435.5, 6.0],
        [-485.0, 422.0, 8.0],
      ];
      let chosen = null;
      for (const [cx, cz, refY] of candidates) {
        const rawY = dbg.mapCtx.sampleHeight(cx, cz);
        const surf = dbg.collision.sampleWalkableY(cx, cz, refY, { stepUp: 1.2 });
        if (surf && Number.isFinite(surf.y) && !surf.inWaterBlocked && surf.y > rawY + 1.8) {
          chosen = { cx, cz, rawY, walkY: surf.y };
          break;
        }
      }
      if (!chosen) return { foundSpot: false };

      dbg.player.teleport(chosen.cx, chosen.cz, chosen.walkY, { yaw: 0, exact: true, silent: true });
      await new Promise((r) => setTimeout(r, 700));
      // Nudge player slightly along the stairs/deck so pet actively runs & samples walkable ground
      dbg.player.teleport(chosen.cx, chosen.cz + 1.6, chosen.walkY, { yaw: 0, exact: true, silent: true });
      await new Promise((r) => setTimeout(r, 750));
      const petState = dbg.companionPets?.getState?.() || null;
      const py = Number(dbg.player.position.y.toFixed(2));
      const petY = Number((petState?.position?.y ?? NaN).toFixed(2));
      const rawAtPet = petState?.position
        ? Number(dbg.mapCtx.sampleHeight(petState.position.x, petState.position.z).toFixed(2))
        : Number(chosen.rawY.toFixed(2));
      return {
        foundSpot: true,
        spot: [chosen.cx, chosen.cz],
        rawTerrainY: rawAtPet,
        walkY: Number(chosen.walkY.toFixed(2)),
        playerY: py,
        petY,
        petVisible: Boolean(petState?.visible),
        deltaY: Number(Math.abs(petY - py).toFixed(2)),
      };
    });
    record(
      'browser',
      '(BP11) Companion Pet at Fengqinggang stairs/elevated deck tracks player elevated walkable Y (never drops to raw terrain)',
      Boolean(
        petStairsInspect.foundSpot &&
        petStairsInspect.petVisible &&
        Number.isFinite(petStairsInspect.petY) &&
        petStairsInspect.deltaY < 1.25 &&
        petStairsInspect.petY > petStairsInspect.rawTerrainY + 1.4
      ),
      JSON.stringify(petStairsInspect)
    );

    // BP12: Zero uncaught page errors across both browsers
    record('browser', '(BP12) Zero uncaught JS pageerrors across both browser clients', errors.length === 0, errors.join(' | '));
  } finally {
    if (browser) await browser.close();
    server.kill('SIGTERM');
  }
}

await runStaticParityChecks();
await runServerTwoClientParitySuite();
await runAdminSpectacleGateCheck();
await runRetiredChessAndCaimaCheck();
if (!STATIC_ONLY) {
  await runBrowserVisualParityChecks();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n=== Multiplayer Parity Summary: ${results.length - failed}/${results.length} passed, ${failed} failed ===`);
if (failed > 0) process.exit(1);
