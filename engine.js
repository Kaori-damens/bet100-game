(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Bet100Engine = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TARGET_SCORE = 9;
  const START_COINS = 100;

  const PERSONALITIES = {
    aggressive: { id: "aggressive", label: "Áp đảo", desc: "Ép nhịp sớm tiết kiệm, săn round rẻ", defaultName: "Light Yagami" },
    sniper: { id: "sniper", label: "Tích trữ", desc: "Giữ vốn đầu ván, khóa chốt hạ cuối trận", defaultName: "Sherlock" },
    trickster: { id: "trickster", label: "Lươn lẹo", desc: "Né trùng -1 theo lịch sử, đánh số lẻ", defaultName: "Joker" },
    balanced: { id: "balanced", label: "Cân bằng", desc: "Đọc nhịp bàn nóng/lạnh để thích nghi", defaultName: "Conan" },
    random: { id: "random", label: "Ngẫu hứng", desc: "Đặt cược hoàn toàn ngẫu nhiên (baseline)", defaultName: "Deadpool" }
  };

  const PERSONALITY_ORDER = ["aggressive", "sniper", "trickster", "balanced", "random"];

  function createPlayers(configs) {
    return configs.map((cfg, idx) => ({
      id: idx,
      name: (cfg.name || "").trim() || `Người chơi ${idx + 1}`,
      isBot: Boolean(cfg.isBot),
      personality: cfg.personality || "balanced",
      coins: START_COINS,
      score: 0,
      history: [] // { bet, delta, outcome }
    }));
  }

  function resolveRound(players, bets) {
    if (!Array.isArray(bets) || bets.length !== players.length) {
      throw new Error("Số lượng mức cược không khớp số người chơi.");
    }

    const cleanBets = bets.map((raw, i) => {
      const b = Number(raw);
      if (!Number.isInteger(b) || b < 0 || b > players[i].coins) {
        throw new Error(`Mức cược không hợp lệ cho ${players[i].name}: ${raw}`);
      }
      return b;
    });

    // Deduct coins
    for (let i = 0; i < players.length; i++) {
      players[i].coins -= cleanBets[i];
    }

    const maxBet = Math.max(...cleanBets);
    const deltas = new Array(players.length).fill(0);
    const outcomes = new Array(players.length).fill("lose_safe");

    if (maxBet === 0) {
      for (let i = 0; i < players.length; i++) {
        outcomes[i] = "all_zero";
        players[i].history.push({ bet: 0, delta: 0, outcome: "all_zero" });
      }
      return {
        maxBet: 0,
        winners: [],
        clashedLosers: [],
        clashedBetValues: [],
        deltas,
        outcomes,
        bets: cleanBets,
        allZero: true
      };
    }

    const winnerIndices = [];
    const loserIndices = [];
    for (let i = 0; i < cleanBets.length; i++) {
      if (cleanBets[i] === maxBet) winnerIndices.push(i);
      else loserIndices.push(i);
    }

    const winDelta = winnerIndices.length === 1 ? 3 : 1;
    const winOutcome = winnerIndices.length === 1 ? "win_solo" : "win_tie";
    for (const idx of winnerIndices) {
      deltas[idx] = winDelta;
      outcomes[idx] = winOutcome;
    }

    const loserCounts = new Map();
    for (const idx of loserIndices) {
      const b = cleanBets[idx];
      loserCounts.set(b, (loserCounts.get(b) || 0) + 1);
    }

    const clashedLosers = [];
    const clashedSet = new Set();
    for (const idx of loserIndices) {
      const b = cleanBets[idx];
      if ((loserCounts.get(b) || 0) >= 2) {
        deltas[idx] = -1;
        outcomes[idx] = "lose_clash";
        clashedLosers.push(idx);
        clashedSet.add(b);
      } else {
        deltas[idx] = 0;
        outcomes[idx] = "lose_safe";
      }
    }

    for (let i = 0; i < players.length; i++) {
      players[i].score += deltas[i];
      players[i].history.push({
        bet: cleanBets[i],
        delta: deltas[i],
        outcome: outcomes[i]
      });
    }

    return {
      maxBet,
      winners: winnerIndices,
      clashedLosers,
      clashedBetValues: Array.from(clashedSet).sort((a, b) => a - b),
      deltas,
      outcomes,
      bets: cleanBets,
      allZero: false
    };
  }

  function checkGameEnd(players) {
    const maxScore = Math.max(...players.map(p => p.score));
    const allOutOfCoins = players.every(p => p.coins === 0);

    if (maxScore >= TARGET_SCORE) {
      const winners = players
        .map((p, idx) => ({ p, idx }))
        .filter(x => x.p.score === maxScore)
        .map(x => x.idx);
      return {
        ended: true,
        reason: "target_reached",
        winners,
        isDraw: winners.length > 1,
        maxScore
      };
    }

    if (allOutOfCoins) {
      const winners = players
        .map((p, idx) => ({ p, idx }))
        .filter(x => x.p.score === maxScore)
        .map(x => x.idx);
      return {
        ended: true,
        reason: "stalemate",
        winners,
        isDraw: winners.length > 1,
        maxScore
      };
    }

    return { ended: false, reason: null, winners: [], isDraw: false, maxScore };
  }

  function randInt(min, max, rng = Math.random) {
    const lo = Math.ceil(min);
    const hi = Math.floor(max);
    if (hi <= lo) return lo;
    return lo + Math.floor(rng() * (hi - lo + 1));
  }

  function computeBotBet(botIndex, players, roundNumber = 1, rng = Math.random) {
    const bot = players[botIndex];
    const coins = bot.coins;
    if (coins <= 0) return 0;

    // Baseline random bot remains pure uniform random
    if (bot.personality === "random") {
      return randInt(0, coins, rng);
    }

    const opps = players.filter((_, i) => i !== botIndex);
    const maxOppCoins = Math.max(...opps.map(o => o.coins));
    const maxOppScore = Math.max(...opps.map(o => o.score));
    const activeOpps = opps.filter(o => o.coins > 0);
    const zeroOppsCount = opps.filter(o => o.coins === 0).length;

    // 1. Exact Endgame Clinch Math
    if (bot.score >= TARGET_SCORE - 3 && coins > maxOppCoins) {
      return Math.min(coins, maxOppCoins + 1);
    }
    if (
      bot.score === TARGET_SCORE - 1 &&
      coins >= maxOppCoins &&
      !opps.some(o => o.coins === maxOppCoins && o.score >= TARGET_SCORE - 1)
    ) {
      return Math.min(coins, maxOppCoins);
    }
    if (bot.score >= TARGET_SCORE - 6 && maxOppCoins > 0 && coins >= 2 * maxOppCoins + 2) {
      return Math.min(coins, maxOppCoins + 1);
    }
    if (maxOppCoins === 0) {
      return 1;
    }
    if (coins === 1) {
      return zeroOppsCount >= 1 || rng() < 0.72 ? 1 : 0;
    }

    // 2. Table Reading from Previous Round History
    const prevIdx = roundNumber - 2;
    let lastWinBet = null;
    const recentSmallPunts = new Set();
    if (prevIdx >= 0) {
      const oppPrevBets = opps.map(o => (o.history[prevIdx] ? o.history[prevIdx].bet : 0));
      const allPrevBets = players.map(p => (p.history[prevIdx] ? p.history[prevIdx].bet : 0));
      lastWinBet = Math.max(...allPrevBets);
      for (const b of oppPrevBets) {
        if (b <= 5) recentSmallPunts.add(b);
      }
    }
    const tableWasCheap = lastWinBet !== null && lastWinBet <= 16;
    const tableWasHot = lastWinBet !== null && lastWinBet >= 32;

    const avgActiveCoins = activeOpps.length > 0
      ? activeOpps.reduce((s, o) => s + o.coins, 0) / activeOpps.length
      : 0;
    const leaderAtMatchPoint = maxOppScore >= TARGET_SCORE - 3;
    const pType = bot.personality || "balanced";

    const reserveBuffer = coins >= 8 && !leaderAtMatchPoint ? 3 : 0;
    const spendable = Math.max(1, coins - reserveBuffer);
    const hardCap = Math.min(spendable, maxOppCoins + 1);

    // 3. History-Aware Anti-Collision Safe Punt
    const pickSafePunt = () => {
      const smallChoices = [1, 2, 3, 4, 5].filter(v => v <= coins);
      const freshChoices = smallChoices.filter(v => !recentSmallPunts.has(v));
      const pool = freshChoices.length > 0 ? freshChoices : smallChoices;
      const avoidZero = zeroOppsCount > 0 || recentSmallPunts.has(0) || rng() < 0.85;

      if (!avoidZero && pool.length === 0) return 0;
      if (!avoidZero && rng() < 0.12) return 0;

      if (pool.length > 0) {
        const sorted = pool.slice().sort((a, b) => a - b);
        const pickIdx = rng() < 0.65 ? 0 : Math.min(sorted.length - 1, randInt(0, Math.min(2, sorted.length - 1), rng));
        return sorted[pickIdx];
      }
      return Math.min(coins, 1);
    };

    // 4. Contest vs Save Decision
    let contestProb = 0.52;
    if (pType === "aggressive") {
      contestProb = roundNumber === 1 ? 0.58 : roundNumber === 2 ? (tableWasHot ? 0.35 : 0.65) : 0.66;
    } else if (pType === "sniper") {
      contestProb = roundNumber === 1 ? 0.18 : roundNumber === 2 ? (tableWasCheap ? 0.45 : 0.25) : 0.72;
    } else if (pType === "trickster") {
      contestProb = roundNumber === 1 ? 0.30 : (tableWasHot ? 0.32 : tableWasCheap ? 0.68 : 0.55);
    } else {
      contestProb = roundNumber === 1 ? 0.38 : (tableWasCheap ? 0.68 : tableWasHot ? 0.36 : 0.58);
    }

    if (leaderAtMatchPoint && coins >= Math.min(8, maxOppCoins)) {
      contestProb = Math.min(0.94, contestProb + 0.28);
    }
    if (coins > maxOppCoins * 1.15 && roundNumber >= 3) {
      contestProb = Math.min(0.9, contestProb + 0.14);
    }
    if (coins < avgActiveCoins * 0.45 && roundNumber <= 4 && !leaderAtMatchPoint) {
      contestProb = Math.max(0.15, contestProb - 0.18);
    }

    if (rng() > contestProb) {
      return pickSafePunt();
    }

    // 5. Evolved Contest Sizing
    const refCap = Math.min(hardCap, Math.max(4, Math.round(avgActiveCoins * 0.42)));
    let bid;

    if (pType === "aggressive") {
      const earlyCeiling = roundNumber === 1 ? 26 : roundNumber === 2 ? 28 : hardCap;
      const cap = Math.min(hardCap, earlyCeiling);
      const lo = Math.min(cap, Math.max(7, Math.round(refCap * 0.52)));
      const hi = Math.min(cap, Math.max(lo, Math.round(cap * 0.78)));
      bid = randInt(lo, hi, rng);
    } else if (pType === "sniper") {
      const cap = roundNumber <= 2 ? Math.min(hardCap, 22) : hardCap;
      const lo = Math.min(cap, Math.max(6, Math.round(refCap * 0.5)));
      const hi = Math.min(cap, Math.max(lo, Math.round(Math.min(cap, refCap * 1.05))));
      bid = randInt(lo, hi, rng);
    } else if (pType === "trickster") {
      const cap = roundNumber === 1 ? Math.min(hardCap, 22) : hardCap;
      const baseTarget = tableWasCheap && lastWinBet !== null ? Math.min(cap, lastWinBet + randInt(2, 6, rng)) : refCap;
      const lo = Math.min(cap, Math.max(5, Math.round(baseTarget * 0.6)));
      const hi = Math.min(cap, Math.max(lo, Math.round(Math.min(cap, baseTarget * 1.05))));
      bid = randInt(lo, hi, rng);
      if (bid >= 8 && bid % 5 === 0) {
        if (bid + 1 <= cap) bid += 1;
        else if (bid - 1 >= 1) bid -= 1;
      }
    } else {
      const cap = roundNumber === 1 ? Math.min(hardCap, 24) : hardCap;
      const anchor = tableWasCheap && lastWinBet !== null
        ? Math.min(cap, lastWinBet + 7)
        : tableWasHot
          ? Math.min(cap, Math.round(refCap * 0.85))
          : refCap;
      const lo = Math.min(cap, Math.max(5, Math.round(anchor * 0.55)));
      const hi = Math.min(cap, Math.max(lo, Math.round(Math.min(cap, anchor * 1.02))));
      bid = randInt(lo, hi, rng);
    }

    // 6. Precision Match-Point Leader Block
    if (leaderAtMatchPoint) {
      const leaders = opps.filter(o => o.score >= TARGET_SCORE - 3);
      const maxLeaderCoins = Math.max(...leaders.map(l => l.coins));
      if (maxLeaderCoins > 0) {
        const blockTarget = Math.min(coins, maxLeaderCoins + 1);
        if (coins >= blockTarget && blockTarget <= Math.max(Math.round(coins * 0.65), 22) && rng() < 0.75) {
          bid = Math.max(bid, blockTarget);
        } else {
          bid = Math.max(bid, Math.min(coins, Math.round(maxLeaderCoins * randInt(65, 95, rng) / 100)));
        }
      }
    }

    bid = Math.min(bid, maxOppCoins + 1);

    if (roundNumber >= 12 && bid === 0 && coins > 0) {
      bid = randInt(1, coins, rng);
    }

    return Math.max(0, Math.min(coins, Math.round(bid)));
  }

  return {
    TARGET_SCORE,
    START_COINS,
    PERSONALITIES,
    PERSONALITY_ORDER,
    createPlayers,
    resolveRound,
    checkGameEnd,
    randInt,
    computeBotBet
  };
});
