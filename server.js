const express = require('express');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const API_SECRET_KEY = process.env.API_SECRET_KEY || 'XM_GOLD_SNIPER_2026';
const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL || '';

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const defaultState = {
    status: 'WAITING_DATA',
    message: 'Đang chờ dữ liệu từ MT5 XM...',
    lastUpdate: null,
    symbol: 'GOLD.i#',
    digits: 2,
    bid: 0,
    ask: 0,
    spreadPoints: 0,
    radarAstro: { trend: 'NEUTRAL', note: 'Đang chờ kết nối MT5 XM...', h4Trend: 'NEUTRAL', h1Trend: 'NEUTRAL', adx: 0, rsi: 0 },
    aiSniper: { signal: 'WAIT', reason: 'Chưa có dữ liệu nến từ MT5', m5Status: 'NEUTRAL', entry: 0, sl: 0, tp1: 0, tp2: 0, atr: 0 },
    quant: { confidence: 0, matchedAlgo: 0, totalAlgo: 5, dowTrend: 'SIDEWAY', poc4H: 0, monteCarlo: { bullProb: 50, bearProb: 50 }, whale: { buy_ratio: 0, sell_ratio: 0, pressure: 0 }, reasons: [] },
    score: 0
};

function calculateEMA(closes, period) {
    if (!closes || closes.length < period) return [];
    const k = 2 / (period + 1);
    let ema = [closes[0]];
    for (let i = 1; i < closes.length; i++) {
        ema.push(closes[i] * k + ema[i - 1] * (1 - k));
    }
    return ema;
}

function calculateRSI(closes, period = 14) {
    if (!closes || closes.length <= period) return 50;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const diff = closes[i] - closes[i - 1];
        if (diff >= 0) gains += diff;
        else losses -= diff;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    for (let i = period + 1; i < closes.length; i++) {
        const diff = closes[i] - closes[i - 1];
        const gain = diff >= 0 ? diff : 0;
        const loss = diff < 0 ? -diff : 0;
        avgGain = (avgGain * (period - 1) + gain) / period;
        avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - (100 / (1 + rs));
}

function calculateATR(candles, period = 14) {
    if (!candles || candles.length <= period) return 0;
    let trs = [];
    for (let i = 1; i < candles.length; i++) {
        const h = candles[i].high, l = candles[i].low, pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) {
        atr = (atr * (period - 1) + trs[i]) / period;
    }
    return atr;
}

function calculateADX(candles, period = 14) {
    if (!candles || candles.length <= period * 2) return 20;
    let plusDM = [], minusDM = [], tr = [];
    for (let i = 1; i < candles.length; i++) {
        const upMove = candles[i].high - candles[i - 1].high;
        const downMove = candles[i - 1].low - candles[i].low;
        plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
        minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
        tr.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
    }
    const smooth = (arr) => {
        let res = [arr.slice(0, period).reduce((a, b) => a + b, 0)];
        for (let i = period; i < arr.length; i++) res.push(res[res.length - 1] - (res[res.length - 1] / period) + arr[i]);
        return res;
    };
    const sTR = smooth(tr), sPlusDM = smooth(plusDM), sMinusDM = smooth(minusDM);
    let dx = [];
    for (let i = 0; i < sTR.length; i++) {
        const pDI = (sPlusDM[i] / sTR[i]) * 100, mDI = (sMinusDM[i] / sTR[i]) * 100;
        const sum = pDI + mDI;
        dx.push(sum === 0 ? 0 : (Math.abs(pDI - mDI) / sum) * 100);
    }
    if (dx.length < period) return 20;
    let adx = dx.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < dx.length; i++) adx = (adx * (period - 1) + dx[i]) / period;
    return adx;
}

function calculateSupertrend(candles, period = 10, multiplier = 3.0) {
    if (!candles || candles.length <= period + 2) return { trend: 'ĐI NGANG', line: 0 };
    let trs = [];
    for (let i = 1; i < candles.length; i++) {
        const h = candles[i].high, l = candles[i].low, pc = candles[i - 1].close;
        trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let upperBand = 0, lowerBand = 0, trend = 'TĂNG';
    for (let i = period; i < candles.length; i++) {
        if (i > period) atr = (atr * (period - 1) + trs[i - 1]) / period;
        const hl2 = (candles[i].high + candles[i].low) / 2;
        const basicUpper = hl2 + multiplier * atr;
        const basicLower = hl2 - multiplier * atr;
        const prevClose = candles[i - 1].close;
        upperBand = (basicUpper < upperBand || prevClose > upperBand) ? basicUpper : upperBand;
        lowerBand = (basicLower > lowerBand || prevClose < lowerBand) ? basicLower : lowerBand;
        if (candles[i].close > upperBand) trend = 'TĂNG';
        else if (candles[i].close < lowerBand) trend = 'GIẢM';
    }
    return { trend, line: trend === 'TĂNG' ? lowerBand : upperBand };
}

// ============================================================================
// QUANT ENGINE V4.1: LÝ THUYẾT DOW H1 + MONTE CARLO 4H + POC 4H + WHALE FLOW + VWAP + SWEEP
// ============================================================================
function analyzeDowStructure(candlesH1, lookback = 2) {
    if (!Array.isArray(candlesH1) || candlesH1.length < 20) {
        return { trend: 'SIDEWAY', swings: 0, buyZone: null, sellZone: null };
    }
    const swingHighs = [];
    const swingLows = [];

    for (let i = lookback; i < candlesH1.length - lookback; i++) {
        let isHigh = true;
        let isLow = true;
        for (let j = 1; j <= lookback; j++) {
            if (candlesH1[i].high <= candlesH1[i - j].high || candlesH1[i].high <= candlesH1[i + j].high) isHigh = false;
            if (candlesH1[i].low >= candlesH1[i - j].low || candlesH1[i].low >= candlesH1[i + j].low) isLow = false;
        }
        if (isHigh) swingHighs.push({ index: i, price: candlesH1[i].high });
        if (isLow) swingLows.push({ index: i, price: candlesH1[i].low });
    }

    if (swingHighs.length < 2 || swingLows.length < 2) {
        return { trend: 'SIDEWAY', swings: 0, buyZone: null, sellZone: null };
    }

    const h1 = swingHighs[swingHighs.length - 2].price;
    const h2 = swingHighs[swingHighs.length - 1].price;
    const l1 = swingLows[swingLows.length - 2].price;
    const l2 = swingLows[swingLows.length - 1].price;

    if (h2 > h1 && l2 > l1) {
        const fib50 = h2 - (h2 - l2) * 0.5;
        const fib618 = h2 - (h2 - l2) * 0.618;
        return { trend: 'UP', swings: 2, buyZone: [Math.min(l2, fib618), Math.max(l2, fib50)], sellZone: null };
    }
    if (h2 < h1 && l2 < l1) {
        const fib50 = l2 + (h2 - l2) * 0.5;
        const fib618 = l2 + (h2 - l2) * 0.618;
        return { trend: 'DOWN', swings: 2, buyZone: null, sellZone: [Math.min(h2, fib50), Math.max(h2, fib618)] };
    }
    return { trend: 'SIDEWAY', swings: 1, buyZone: null, sellZone: null };
}

function runMonteCarloSimulation(candlesM15, simulations = 500, steps = 16) {
    if (!Array.isArray(candlesM15) || candlesM15.length < 30) {
        return { bullProb: 50, bearProb: 50 };
    }
    const returns = [];
    for (let i = 1; i < candlesM15.length; i++) {
        const prev = candlesM15[i - 1].close;
        const curr = candlesM15[i].close;
        if (prev > 0 && curr > 0) returns.push(Math.log(curr / prev));
    }
    if (returns.length < 10) return { bullProb: 50, bearProb: 50 };

    const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
    const variance = returns.reduce((sum, r) => sum + Math.pow(r - mean, 2), 0) / returns.length;
    const stdDev = Math.sqrt(variance);
    const startPrice = candlesM15[candlesM15.length - 1].close;

    const randNormal = () => {
        let u = 0, v = 0;
        while (u === 0) u = Math.random();
        while (v === 0) v = Math.random();
        return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
    };

    let bullCount = 0;
    const drift = mean - 0.5 * variance;
    for (let s = 0; s < simulations; s++) {
        let price = startPrice;
        for (let t = 0; t < steps; t++) {
            price = price * Math.exp(drift + stdDev * randNormal());
        }
        if (price > startPrice) bullCount++;
    }
    const bullProb = Math.round((bullCount / simulations) * 100);
    return { bullProb, bearProb: 100 - bullProb };
}

function calculateSessionVWAP(candlesM5) {
    if (!Array.isArray(candlesM5) || candlesM5.length === 0) return null;
    const latestTime = Number(candlesM5[candlesM5.length - 1].time || 0);
    if (!latestTime) return null;

    const latestDay = Math.floor(latestTime / 86400);
    let cumulativePV = 0;
    let cumulativeVol = 0;

    for (let i = candlesM5.length - 1; i >= 0; i--) {
        const c = candlesM5[i];
        const cTime = Number(c.time || 0);
        if (cTime > 0 && Math.floor(cTime / 86400) !== latestDay) break;

        const typicalPrice = (Number(c.high) + Number(c.low) + Number(c.close)) / 3;
        const vol = Number(c.volume || c.tick_volume || 1);

        cumulativePV += typicalPrice * vol;
        cumulativeVol += vol;
    }
    return cumulativeVol > 0 ? cumulativePV / cumulativeVol : null;
}

function checkLiquiditySweep(candlesM5, lookback = 20) {
    if (!Array.isArray(candlesM5) || candlesM5.length < lookback + 3) {
        return { bullishSweep: false, bearishSweep: false };
    }
    const historySlice = candlesM5.slice(-(lookback + 3), -3);
    const swingHigh = Math.max(...historySlice.map(c => Number(c.high)));
    const swingLow = Math.min(...historySlice.map(c => Number(c.low)));
    const recentCandles = candlesM5.slice(-3);

    const bullishSweep = recentCandles.some(c => Number(c.low) < swingLow && Number(c.close) > swingLow);
    const bearishSweep = recentCandles.some(c => Number(c.high) > swingHigh && Number(c.close) < swingHigh);

    return { bullishSweep, bearishSweep };
}

function evaluateQuantConfluence(data, sniperSignal) {
    const { bid, digits = 2, poc_4h = 0, whale = {}, h1 = [], m15 = [], m5 = [] } = data;
    const isBuyDir = sniperSignal.includes('BUY');
    const isSellDir = sniperSignal.includes('SELL');
    const dir = isBuyDir ? 'BUY' : (isSellDir ? 'SELL' : 'WAIT');

    const dow = analyzeDowStructure(h1, 2);
    const mc = runMonteCarloSimulation(m15, 500, 16);
    const vwapVal = calculateSessionVWAP(m5);
    const sweep = checkLiquiditySweep(m5, 20);

    let matchedAlgo = 0;
    const totalAlgo = 7;
    const reasons = [];

    if (dir === 'BUY' || dir === 'SELL') {
        matchedAlgo++;
    }

    if (dir === 'BUY' && dow.trend === 'UP') {
        matchedAlgo++;
        reasons.push(`Lý thuyết Dow H1: TĂNG (${dow.swings} nhịp), vùng hồi ${dow.buyZone[0].toFixed(digits)}-${dow.buyZone[1].toFixed(digits)}`);
    } else if (dir === 'SELL' && dow.trend === 'DOWN') {
        matchedAlgo++;
        reasons.push(`Lý thuyết Dow H1: GIẢM (${dow.swings} nhịp), vùng hồi ${dow.sellZone[0].toFixed(digits)}-${dow.sellZone[1].toFixed(digits)}`);
    } else {
        const dowLabel = dow.trend === 'UP' ? 'TĂNG' : (dow.trend === 'DOWN' ? 'GIẢM' : 'ĐI NGANG');
        reasons.push(`Lý thuyết Dow H1: ${dowLabel}`);
    }

    const pocVal = Number(poc_4h) || 0;
    if (pocVal > 0) {
        if (dir === 'BUY' && bid >= pocVal) {
            matchedAlgo++;
            reasons.push(`Giá trên vùng giá trị 4H (POC ${pocVal.toFixed(digits)})`);
        } else if (dir === 'SELL' && bid <= pocVal) {
            matchedAlgo++;
            reasons.push(`Giá dưới vùng giá trị 4H (POC ${pocVal.toFixed(digits)})`);
        } else {
            reasons.push(`Mốc giá trị 4H (POC ${pocVal.toFixed(digits)})`);
        }
    }

    const buyRatio = Number(whale?.buy_ratio || 0).toFixed(2);
    const sellRatio = Number(whale?.sell_ratio || 0).toFixed(2);
    const pressure = Number(whale?.pressure || 0);
    if (whale && (Number(buyRatio) > 0 || Number(sellRatio) > 0 || pressure !== 0)) {
        if ((dir === 'BUY' && pressure > 20) || (dir === 'SELL' && pressure < -20)) {
            matchedAlgo++;
        }
        const sign = pressure > 0 ? '+' : '';
        reasons.push(`Cá mập 15p: mua ${buyRatio}x, bán ${sellRatio}x (áp lực ${sign}${pressure}%)`);
    }

    if (dir === 'BUY') {
        if (mc.bullProb >= 35) matchedAlgo++;
        reasons.push(`Monte Carlo: ${mc.bullProb}% kịch bản tăng sau 4 giờ`);
    } else if (dir === 'SELL') {
        if (mc.bearProb >= 35) matchedAlgo++;
        reasons.push(`Monte Carlo: ${mc.bearProb}% kịch bản giảm sau 4 giờ`);
    } else {
        reasons.push(`Monte Carlo 4H: Tăng ${mc.bullProb}% / Giảm ${mc.bearProb}%`);
    }

    // 6. Session VWAP
    if (vwapVal && vwapVal > 0) {
        if (dir === 'BUY' && bid > vwapVal) {
            matchedAlgo++;
            reasons.push(`Session VWAP: ${vwapVal.toFixed(digits)} (Giá nằm trên -> Ủng hộ BUY)`);
        } else if (dir === 'SELL' && bid < vwapVal) {
            matchedAlgo++;
            reasons.push(`Session VWAP: ${vwapVal.toFixed(digits)} (Giá nằm dưới -> Ủng hộ SELL)`);
        } else {
            const posLabel = bid >= vwapVal ? 'Trên VWAP' : 'Dưới VWAP';
            reasons.push(`Session VWAP: ${vwapVal.toFixed(digits)} (${posLabel})`);
        }
    } else {
        reasons.push(`Session VWAP: Đang gom dữ liệu phiên`);
    }

    // 7. Liquidity Sweep M5
    if (sweep.bullishSweep) {
        if (dir === 'BUY') matchedAlgo++;
        reasons.push(`Thanh khoản M5: Quét đáy rút chân (Bullish Sweep)`);
    } else if (sweep.bearishSweep) {
        if (dir === 'SELL') matchedAlgo++;
        reasons.push(`Thanh khoản M5: Quét đỉnh rút râu (Bearish Sweep)`);
    } else {
        reasons.push(`Thanh khoản M5: Chưa có nhịp quét đỉnh/đáy`);
    }

    const confidence = dir === 'WAIT'
        ? 0
        : Math.min(95, Math.round(50 + (matchedAlgo / totalAlgo) * 35 + Math.abs(pressure) * 0.1));

    reasons.push(`Đồng thuận ${matchedAlgo}/${totalAlgo} thuật toán radar`);

    return {
        confidence,
        matchedAlgo,
        totalAlgo,
        dowTrend: dow.trend,
        poc4H: pocVal,
        sessionVwap: vwapVal ? Number(vwapVal.toFixed(digits)) : 0,
        liquiditySweep: sweep,
        monteCarlo: mc,
        whale: { buy_ratio: Number(buyRatio), sell_ratio: Number(sellRatio), pressure },
        reasons
    };
}
// === BẮT ĐẦU CODE THÊM MỚI (VỊ TRÍ 1) ===
function calculateSessionVWAP(candles) {
  if (!candles || candles.length === 0) return null;
  const latestDay = Math.floor(candles[candles.length - 1].time / 86400);
  let cumulativePV = 0;
  let cumulativeVol = 0;

  for (let i = candles.length - 1; i >= 0; i--) {
    const c = candles[i];
    if (Math.floor(c.time / 86400) !== latestDay) break;
    const typicalPrice = (c.high + c.low + c.close) / 3;
    const vol = c.volume || 1;
    cumulativePV += typicalPrice * vol;
    cumulativeVol += vol;
  }
  return cumulativeVol > 0 ? cumulativePV / cumulativeVol : null;
}

function checkLiquiditySweep(candles, lookback = 20) {
  if (!candles || candles.length < lookback + 3) {
    return { bullishSweep: false, bearishSweep: false };
  }
  const historySlice = candles.slice(-(lookback + 3), -3);
  const swingHigh = Math.max(...historySlice.map(c => c.high));
  const swingLow = Math.min(...historySlice.map(c => c.low));
  const recentCandles = candles.slice(-3);

  const bullishSweep = recentCandles.some(c => c.low < swingLow && c.close > swingLow);
  const bearishSweep = recentCandles.some(c => c.high > swingHigh && c.close < swingHigh);

  return { bullishSweep, bearishSweep };
}
// === KẾT THÚC CODE THÊM MỚI (VỊ TRÍ 1) ===

function analyzeMarket(data) {
    const { symbol, bid, ask, digits, h4, h1, m15, m5 } = data;
    const point = Math.pow(10, -digits);
    const spreadPoints = Math.round((ask - bid) / point);

    const symUpper = String(symbol || '').toUpperCase();
    const isGold = symUpper.includes('GOLD') || symUpper.includes('XAU');
    const isOil = symUpper.includes('OIL') || symUpper.includes('WTI') || symUpper.includes('BRENT');
    const assetType = isGold ? 'GOLD' : (isOil ? 'OIL' : 'FOREX');
    const assetLabel = isGold ? 'VÀNG' : (isOil ? 'DẦU' : 'FOREX');
    const assetIcon = isGold ? '🥇' : (isOil ? '🛢️' : '💱');
    const maxSpreadAllowed = isGold ? (digits === 3 ? 500 : 50) : (isOil ? 50 : 30);

    const now = new Date();
    const vnTimeStr = now.toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    const vnHour = Number(now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit' }));
    const vnDay = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Ho_Chi_Minh' })).getDay(); // 0 = CN, 6 = T7
    const isWeekend = (vnDay === 0) || (vnDay === 6 && vnHour >= 4) || (vnDay === 1 && vnHour < 4);
    const isRollover = isWeekend || (vnHour >= 4 && vnHour < 7);

    let sessionName = 'PHIÊN Á';
    let minAdxAligned = 16;
    let minAdxStandard = 20;
    let emaZoneMult = 0.25;
    let maxOverExt = 0.70;

    if (vnHour >= 14 && vnHour < 19) {
        sessionName = 'PHIÊN ÂU';
        minAdxAligned = 18;
        minAdxStandard = 22;
        emaZoneMult = 0.30;
        maxOverExt = 0.85;
    } else if (vnHour >= 19 || vnHour < 4) {
        sessionName = 'PHIÊN MỸ';
        minAdxAligned = 20;
        minAdxStandard = 24;
        emaZoneMult = 0.35;
        maxOverExt = 1.00;
    } else if (isWeekend) {
        sessionName = 'CUỐI TUẦN';
    } else if (isRollover) {
        sessionName = 'GIAO PHIÊN';
    }

    const h4Closes = h4.map(c => c.close);
    const h4Ema20 = calculateEMA(h4Closes, 20).pop();
    const h4Ema50 = calculateEMA(h4Closes, 50).pop();
    let h4Trend = h4Ema20 > h4Ema50 ? 'TĂNG' : (h4Ema20 < h4Ema50 ? 'GIẢM' : 'ĐI NGANG');
    const recentH4 = h4.slice(-30);
    const h4SwingHigh = Math.max(...recentH4.map(c => c.high));
    const h4SwingLow = Math.min(...recentH4.map(c => c.low));

    const h1Closes = h1.map(c => c.close);
    const h1Adx = calculateADX(h1, 14);
    const h1Rsi = calculateRSI(h1Closes, 14);
    const h1Trend = calculateSupertrend(h1, 10, 3.0).trend;

    const m15Closes = m15.map(c => c.close);
    const m15Adx = calculateADX(m15, 14);
    const m15Rsi = calculateRSI(m15Closes, 14);
    const m15Atr = calculateATR(m15, 14);
    const m15Trend = calculateSupertrend(m15, 10, 3.0).trend;

    const hasM5 = Array.isArray(m5) && m5.length > 50;
    const m5Closes = hasM5 ? m5.map(c => c.close) : m15Closes;
    const m5Ema20 = calculateEMA(m5Closes, 20).pop();
    const m5Ema50 = calculateEMA(m5Closes, 50).pop();
    const m5Atr = hasM5 ? calculateATR(m5, 14) : m15Atr * 0.6;
    const c5Closed = hasM5 ? m5[m5.length - 2] : m15[m15.length - 2];

    // === TÍNH SESSION VWAP CHO BỘ LỌC BÓP CÒ ===
    const sessionVwap = hasM5 ? calculateSessionVWAP(m5) : null;
    const passVwapBuy = !sessionVwap || bid >= sessionVwap;
    const passVwapSell = !sessionVwap || bid <= sessionVwap;

    let m5Status = 'TRUNG TÍNH';
    if (c5Closed.close > m5Ema20 && m5Ema20 > m5Ema50) m5Status = 'TĂNG';
    else if (c5Closed.close < m5Ema20 && m5Ema20 < m5Ema50) m5Status = 'GIẢM';

    const all3Bullish = (h1Trend === 'TĂNG' && m15Trend === 'TĂNG' && m5Status === 'TĂNG');
    const all3Bearish = (h1Trend === 'GIẢM' && m15Trend === 'GIẢM' && m5Status === 'GIẢM');

    let radarTrend = 'NO_TRADE';
    let radarNote = '[' + sessionName + '] ADX chưa đạt ngưỡng sóng (' + h1Adx.toFixed(1) + '/' + minAdxAligned + ').';

    if (all3Bullish && h1Adx >= minAdxAligned && m15Adx >= minAdxAligned) {
        radarTrend = 'BUY_ONLY';
        radarNote = '[' + sessionName + '] Thuận 3 khung H1+M15+M5 TĂNG (ADX H1: ' + h1Adx.toFixed(1) + ') • Đỉnh H4: ' + h4SwingHigh.toFixed(digits);
    } else if (all3Bearish && h1Adx >= minAdxAligned && m15Adx >= minAdxAligned) {
        radarTrend = 'SELL_ONLY';
        radarNote = '[' + sessionName + '] Thuận 3 khung H1+M15+M5 GIẢM (ADX H1: ' + h1Adx.toFixed(1) + ') • Đáy H4: ' + h4SwingLow.toFixed(digits);
    } else if (h1Trend === 'TĂNG' && m15Trend === 'TĂNG' && h1Adx >= minAdxStandard) {
        radarTrend = 'BUY_ONLY';
        radarNote = '[' + sessionName + '] Sóng chính H1+M15 TĂNG (ADX ' + h1Adx.toFixed(1) + ') • Đỉnh H4: ' + h4SwingHigh.toFixed(digits);
    } else if (h1Trend === 'GIẢM' && m15Trend === 'GIẢM' && h1Adx >= minAdxStandard) {
        radarTrend = 'SELL_ONLY';
        radarNote = '[' + sessionName + '] Sóng chính H1+M15 GIẢM (ADX ' + h1Adx.toFixed(1) + ') • Đáy H4: ' + h4SwingLow.toFixed(digits);
    }

    let score = 20;
    if (radarTrend !== 'NO_TRADE') score += 30;
    if (all3Bullish || all3Bearish) score += 25;
    if (h1Adx >= minAdxStandard) score += 10;
    if (!isRollover && spreadPoints <= 40) score += 10;

    let sniperSignal = 'WAIT';
    let sniperReason = 'Đang rình điểm hồi về EMA20 M5...';
    let entry = 0, sl = 0, tp1 = 0, tp2 = 0;

    const emaGapMult = (all3Bullish || all3Bearish) ? 0.15 : 0.35;
    const isM5Trending = Math.abs(m5Ema20 - m5Ema50) >= (m5Atr * emaGapMult);

    if (isRollover || spreadPoints > maxSpreadAllowed) {
        sniperSignal = 'BLOCKED';
        sniperReason = 'Spread XM đang giãn (' + spreadPoints + ' pts) hoặc giờ giao phiên. Tạm ngưng.';
    } else if (radarTrend === 'BUY_ONLY') {
        if (m5Status === 'TĂNG') score += 5;
        if (!passVwapBuy) {
            sniperSignal = 'WAIT';
            sniperReason = '[' + sessionName + '] Giá (' + bid.toFixed(digits) + ') đang dưới Session VWAP (' + sessionVwap.toFixed(digits) + '). Chờ vượt VWAP để tránh mua đuổi.';
        } else if (m15Rsi > 72) {
            sniperSignal = 'WAIT';
            sniperReason = '[' + sessionName + '] RSI M15 cao (' + m15Rsi.toFixed(1) + '). Không mua đuổi, chờ hồi.';
        } else {
            const pullbackBuy = isM5Trending && c5Closed.low <= m5Ema20 + (m5Atr * emaZoneMult) && c5Closed.close > m5Ema20 && c5Closed.close > m5Ema50 && c5Closed.close > c5Closed.open && (ask - m5Ema20) <= (m5Atr * maxOverExt);
            if (pullbackBuy) {
                sniperSignal = 'BUY';
                entry = ask;
                const slDist = Math.max(m5Atr * 2.0, (ask - c5Closed.low) + m5Atr * 0.4);
                sl = Number((entry - slDist).toFixed(digits));
                tp1 = Number((entry + slDist * 1.5).toFixed(digits));
                const h4Dist = h4SwingHigh - entry;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingHigh.toFixed(digits)) : Number((entry + slDist * 2.5).toFixed(digits));
                sniperReason = '[' + sessionName + '] Chuẩn Pullback BUY tại EMA20 M5 (Trên VWAP)!';
                score = Math.min(98, score + 5);
            } else {
                entry = Number(Math.min(ask, m5Ema20).toFixed(digits));
                const slDist = m5Atr * 2.0;
                sl = Number((entry - slDist).toFixed(digits));
                tp1 = Number((entry + slDist * 1.5).toFixed(digits));
                const h4Dist = h4SwingHigh - entry;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingHigh.toFixed(digits)) : Number((entry + slDist * 2.5).toFixed(digits));
                if (all3Bullish && (!sessionVwap || entry >= sessionVwap)) {
                    sniperSignal = 'BUY_LIMIT';
                    sniperReason = '[' + sessionName + '] 🎯 THUẬN 3 KHUNG TĂNG • Đặt sẵn BUY LIMIT quanh EMA20 M5 (' + entry + ')';
                } else {
                    sniperSignal = 'WAIT';
                    sniperReason = !isM5Trending ? '[' + sessionName + '] M5 đi ngang • Chờ tách sóng quanh ' + entry : '[' + sessionName + '] Chờ M5 đồng thuận TĂNG & hồi về EMA20 (' + entry + ')';
                }
            }
        }
    } else if (radarTrend === 'SELL_ONLY') {
        if (m5Status === 'GIẢM') score += 5;
        if (!passVwapSell) {
            sniperSignal = 'WAIT';
            sniperReason = '[' + sessionName + '] Giá (' + bid.toFixed(digits) + ') đang trên Session VWAP (' + sessionVwap.toFixed(digits) + '). Chờ phá xuống dưới VWAP.';
        } else if (m15Rsi < 28) {
            sniperSignal = 'WAIT';
            sniperReason = '[' + sessionName + '] RSI M15 thấp (' + m15Rsi.toFixed(1) + '). Không bán đuổi, chờ hồi.';
        } else {
            const pullbackSell = isM5Trending && c5Closed.high >= m5Ema20 - (m5Atr * emaZoneMult) && c5Closed.close < m5Ema20 && c5Closed.close < m5Ema50 && c5Closed.close < c5Closed.open && (m5Ema20 - bid) <= (m5Atr * maxOverExt);
            if (pullbackSell) {
                sniperSignal = 'SELL';
                entry = bid;
                const slDist = Math.max(m5Atr * 2.0, (c5Closed.high - bid) + m5Atr * 0.4);
                sl = Number((entry + slDist).toFixed(digits));
                tp1 = Number((entry - slDist * 1.5).toFixed(digits));
                const h4Dist = entry - h4SwingLow;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingLow.toFixed(digits)) : Number((entry - slDist * 2.5).toFixed(digits));
                sniperReason = '[' + sessionName + '] Chuẩn Pullback SELL tại EMA20 M5 (Dưới VWAP)!';
                score = Math.min(98, score + 5);
            } else {
                entry = Number(Math.max(bid, m5Ema20).toFixed(digits));
                const slDist = m5Atr * 2.0;
                sl = Number((entry + slDist).toFixed(digits));
                tp1 = Number((entry - slDist * 1.5).toFixed(digits));
                const h4Dist = entry - h4SwingLow;
                const h4Dist = entry - h4SwingLow;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingLow.toFixed(digits)) : Number((entry - slDist * 2.5).toFixed(digits));
                if (all3Bearish && (!sessionVwap || entry <= sessionVwap)) {
                    sniperSignal = 'SELL_LIMIT';
                    sniperReason = '[' + sessionName + '] 🎯 THUẬN 3 KHUNG GIẢM • Đặt sẵn SELL LIMIT quanh EMA20 M5 (' + entry + ')';
                } else {
                    sniperSignal = 'WAIT';
                    sniperReason = !isM5Trending ? '[' + sessionName + '] M5 đi ngang • Chờ tách sóng quanh ' + entry : '[' + sessionName + '] Chờ M5 đồng thuận GIẢM & hồi về EMA20 (' + entry + ')';
                }
            }
        }
    } else {
        sniperSignal = 'LOCKED';
        sniperReason = '[' + sessionName + '] H1 & M15 chưa đồng thuận xu hướng rõ ràng • Đứng ngoài.';
    }

    const quantData = evaluateQuantConfluence(data, sniperSignal);

    return {
        status: 'ACTIVE',
        lastUpdate: vnTimeStr,
        symbol,
        assetType,
        assetLabel,
        assetIcon,
        digits,
        bid,
        ask,
        spreadPoints,
        isRollover,
        radarAstro: {
            trend: radarTrend,
            note: radarNote,
            h4Trend: h4Trend + ' (Đỉnh:' + h4SwingHigh.toFixed(digits) + ' / Đáy:' + h4SwingLow.toFixed(digits) + ')',
            h1Trend,
            m15Trend,
            adx: Number(h1Adx.toFixed(1)),
            rsi: Number(h1Rsi.toFixed(1))
        },
        aiSniper: {
            signal: sniperSignal,
            reason: sniperReason,
            m5Status,
            entry,
            sl,
            tp1,
            tp2,
            atr: Number(m5Atr.toFixed(digits)),
            m15Rsi: Number(m15Rsi.toFixed(1))
        },
        quant: quantData,
        score
    };
}


app.post('/api/mt5-data', async (req, res) => {
    try {
        const clientKey = req.headers['x-api-key'];
        if (clientKey !== API_SECRET_KEY) return res.status(401).json({ error: 'Sai API Key bảo mật!' });
        if (!req.body || !req.body.m15 || !req.body.h1 || !req.body.h4) return res.status(400).json({ error: 'Thiếu dữ liệu nến từ MT5' });

        const analyzed = analyzeMarket(req.body);
        const stateKey = 'forex_state_' + (analyzed.symbol || 'GOLD.i#');
        const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
        const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
        const webhookUrl = process.env.DISCORD_WEBHOOK_URL || (typeof DISCORD_WEBHOOK_URL !== 'undefined' ? DISCORD_WEBHOOK_URL : '');

        let discordStatus = 'NO_REDIS';
        if (redisUrl && redisToken) {
            let prevSignal = 'LOCKED', prevEntry = 0, lastDiscordTime = 0, lastCandleSlot = 0;
            try {
                const prevRes = await fetch(redisUrl, {
                    method: 'POST',
                    headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                    body: JSON.stringify(['GET', stateKey])
                });
                const prevJson = await prevRes.json();
                if (prevJson && prevJson.result) {
                    const oldData = JSON.parse(prevJson.result);
                    prevSignal = oldData.aiSniper ? oldData.aiSniper.signal : 'LOCKED';
                    prevEntry = oldData.aiSniper ? (Number(oldData.aiSniper.entry) || 0) : 0;
                    lastDiscordTime = oldData.lastDiscordTime || 0;
                    lastCandleSlot = oldData.lastCandleSlot || 0;
                }
            } catch (e) {}

            const nowMs = Date.now();
            const COOLDOWN_MS = 15 * 60 * 1000;
            const currentCandleSlot = Math.floor(nowMs / COOLDOWN_MS);
            const sig = analyzed.aiSniper ? analyzed.aiSniper.signal : 'WAIT';
            const currentEntry = Number(analyzed.aiSniper?.entry) || 0;
            const currentAtr = Number(analyzed.aiSniper?.atr) || 1;

            const isActionableSignal = (sig === 'BUY' || sig === 'SELL' || sig === 'BUY_LIMIT' || sig === 'SELL_LIMIT');
            const isOppositeSignal = (sig.includes('BUY') && prevSignal.includes('SELL')) || (sig.includes('SELL') && prevSignal.includes('BUY'));
            const isTriggeredFromLimit = (sig === 'BUY' && prevSignal === 'BUY_LIMIT') || (sig === 'SELL' && prevSignal === 'SELL_LIMIT');
            const priceMovedEnough = Math.abs(currentEntry - prevEntry) >= (currentAtr * 0.8);
            const passed3Candles = (currentCandleSlot - lastCandleSlot) >= 3;

            const shouldSendDiscord = isActionableSignal && (lastDiscordTime === 0 || isOppositeSignal || isTriggeredFromLimit || (currentCandleSlot > lastCandleSlot && priceMovedEnough) || passed3Candles);

            if (shouldSendDiscord) {
                analyzed.lastDiscordTime = nowMs;
                analyzed.lastCandleSlot = currentCandleSlot;
            } else {
                analyzed.lastDiscordTime = lastDiscordTime;
                analyzed.lastCandleSlot = lastCandleSlot;
                discordStatus = !isActionableSignal ? `WAITING_${sig}` : `ANTI_DUPLICATE_ZONE`;
            }

            await fetch(redisUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                body: JSON.stringify(['SET', stateKey, JSON.stringify(analyzed)])
            });
            await fetch(redisUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                body: JSON.stringify(['SADD', 'forex_active_symbols', analyzed.symbol || 'GOLD.i#'])
            });

            if (shouldSendDiscord) {
                if (!webhookUrl || !webhookUrl.includes('/api/webhooks/')) {
                    discordStatus = 'ERROR_INVALID_WEBHOOK_URL';
                } else {
                    const isBuy = sig.includes('BUY');
                    const isLimit = sig.includes('LIMIT');
                    const titlePrefix = isLimit ? (isBuy ? '⏳ GỢI Ý ĐẶT BUY LIMIT (' : '⏳ GỢI Ý ĐẶT SELL LIMIT (') : (isBuy ? '🚀 BÓP CÒ BUY NGAY (' : '🔻 BÓP CÒ SELL NGAY (');
                    const embedColor = isLimit ? 16753920 : (isBuy ? 1096065 : 15679556);

                    const quantReasonsText = (analyzed.quant && Array.isArray(analyzed.quant.reasons))
                        ? analyzed.quant.reasons.map(r => `> • ${r}`).join('\n')
                        : '> • Đang đồng bộ dữ liệu Quant...';

                    const discordPayload = {
                        username: 'Forex-xm',
                        embeds: [{
                            title: (analyzed.assetIcon || '') + ' ' + titlePrefix + (analyzed.symbol || 'GOLD.i#') + ')',
                            description: String(analyzed.aiSniper?.reason || 'Tín hiệu xác nhận') + '\n\n**🧠 PHÂN TÍCH QUANT RADAR (Độ tin cậy: ' + (analyzed.quant?.confidence ?? 0) + '%)**\n' + quantReasonsText,
                            color: embedColor,
                            fields: [
                                { name: '📍 ENTRY', value: '**' + (analyzed.aiSniper?.entry ?? 'N/A') + '**', inline: true },
                                { name: '🛑 STOP LOSS', value: '**' + (analyzed.aiSniper?.sl ?? 'N/A') + '**', inline: true },
                                { name: '📊 SCORE / QUANT', value: '**' + (analyzed.score ?? 0) + '%** (' + (analyzed.quant?.matchedAlgo ?? 0) + '/5)', inline: true },
                                { name: '🎯 TP 1 (1.5R)', value: '**' + (analyzed.aiSniper?.tp1 ?? 'N/A') + '**', inline: true },
                                { name: '🎯 TP 2 (2.5R)', value: '**' + (analyzed.aiSniper?.tp2 ?? 'N/A') + '**', inline: true },
                                { name: '⚡ SPREAD / ATR', value: (analyzed.spreadPoints ?? 0) + ' pts / ' + (analyzed.aiSniper?.atr ?? 0), inline: true }
                            ],
                            footer: { text: 'XM Live • ' + (analyzed.lastUpdate || 'Live') + ' (Giờ VN)' }
                        }]
                    };

                    const discordRes = await fetch(webhookUrl, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(discordPayload)
                    });
                    discordStatus = discordRes.ok ? 'SENT_OK' : `DISCORD_ERR_${discordRes.status}`;
                }
            }
        }
        res.json({ success: true, symbol: analyzed.symbol, signal: analyzed.aiSniper?.signal, quantMatched: analyzed.quant?.matchedAlgo, discordStatus });
    } catch (err) {
        res.status(200).json({ error: err.message, line: err.stack });
    }
});

app.get('/api/test-discord', async (req, res) => {
    try {
        if (!DISCORD_WEBHOOK_URL || !DISCORD_WEBHOOK_URL.includes('/api/webhooks/')) return res.status(400).json({ error: 'Chưa nhận được biến DISCORD_WEBHOOK_URL' });
        const r = await fetch(DISCORD_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: 'RadarAstro x AI Sniper V4.1',
                embeds: [{ title: '✅ KẾT NỐI DISCORD THÀNH CÔNG!', description: 'Hệ thống RadarAstro x AI Sniper V4.1 (Quant Engine) đã sẵn sàng bắn tín hiệu về điện thoại của bạn.', color: 1096065 }]
            })
        });
        res.json({ success: r.ok, status: r.status });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/status', async (req, res) => {
    try {
        const reqSym = req.query.symbol;
        const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
        const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
        if (redisUrl && redisToken) {
            const lRes = await fetch(redisUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                body: JSON.stringify(['SMEMBERS', 'forex_active_symbols'])
            });
            const lJson = await lRes.json();
            const symbols = Array.isArray(lJson?.result) ? lJson.result : [];
            const rank = (s) => s.toUpperCase().includes('GOLD') ? 0 : (s.toUpperCase().includes('OIL') ? 1 : 2);
            symbols.sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b));

            if (symbols.length > 0) {
                const allStates = {};
                for (const sym of symbols) {
                    const r = await fetch(redisUrl, {
                        method: 'POST',
                        headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                        headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                        body: JSON.stringify(['GET', 'forex_state_' + sym])
                    });
                    const json = await r.json();
                    if (json && json.result) try { allStates[sym] = JSON.parse(json.result); } catch (e) {}
                }
                const activeSymbol = (reqSym && allStates[reqSym]) ? reqSym : symbols[0];
                return res.json({ ...(allStates[activeSymbol] || defaultState), symbols, activeSymbol, allStates });
            }
        }
    } catch (e) {}
    res.json({ ...defaultState, symbols: [], activeSymbol: defaultState.symbol, allStates: {} });
});

if (require.main === module) app.listen(PORT, () => console.log('Running on port ' + PORT));

module.exports = app;

