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
    assetType: 'GOLD',
    assetLabel: 'VÀNG',
    assetIcon: '🥇',
    digits: 2,
    bid: 0,
    ask: 0,
    spreadPoints: 0,
    radarAstro: { trend: 'NEUTRAL', note: 'Đang chờ kết nối MT5 XM...', h4Trend: 'NEUTRAL', h1Trend: 'NEUTRAL', m15Trend: 'NEUTRAL', adx: 0, rsi: 0 },
    aiSniper: { signal: 'WAIT', reason: 'Chưa có dữ liệu nến từ MT5', m5Status: 'NEUTRAL', entry: 0, sl: 0, tp1: 0, tp2: 0, atr: 0 },
    score: 0
};

function getAssetConfig(symbol) {
    const s = String(symbol || '').toUpperCase();
    if (s.indexOf('GOLD') !== -1 || s.indexOf('XAU') !== -1) {
        return { type: 'GOLD', label: 'VÀNG', icon: '🥇', goodSpread: 35, maxSpreadPts: 50, adxOffset: 0 };
    }
    if (s.indexOf('OIL') !== -1 || s.indexOf('WTI') !== -1 || s.indexOf('BRENT') !== -1 || s.indexOf('USOIL') !== -1 || s.indexOf('UKOIL') !== -1) {
        return { type: 'OIL', label: 'DẦU', icon: '🛢️', goodSpread: 40, maxSpreadPts: 50, adxOffset: -2 };
    }
    return { type: 'FOREX', label: 'FOREX', icon: '💱', goodSpread: 22, maxSpreadPts: 30, adxOffset: -2 };
}

function calculateEMA(closes, period) {
    if (!closes || closes.length < period) return new Array();
    const k = 2 / (period + 1);
    const idx0 = 0;
    let ema = new Array(closes.length);
    ema[idx0] = closes[idx0];
    for (let i = 1; i < closes.length; i++) {
        ema[i] = closes[i] * k + ema[i - 1] * (1 - k);
    }
    return ema;
}

function calculateRSI(closes, period) {
    period = period || 14;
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

function calculateATR(candles, period) {
    period = period || 14;
    if (!candles || candles.length <= period) return 0;
    let trs = new Array();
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

function calculateADX(candles, period) {
    period = period || 14;
    if (!candles || candles.length <= period * 2) return 20;
    let plusDM = new Array(), minusDM = new Array(), tr = new Array();
    for (let i = 1; i < candles.length; i++) {
        const upMove = candles[i].high - candles[i - 1].high;
        const downMove = candles[i - 1].low - candles[i].low;
        plusDM.push(upMove > downMove && upMove > 0 ? upMove : 0);
        minusDM.push(downMove > upMove && downMove > 0 ? downMove : 0);
        tr.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
    }
    const smooth = (arr) => {
        const idx0 = 0;
        let res = new Array(arr.length - period + 1);
        res[idx0] = arr.slice(0, period).reduce((a, b) => a + b, 0);
        for (let i = period; i < arr.length; i++) {
            res[i - period + 1] = res[i - period] - (res[i - period] / period) + arr[i];
        }
        return res;
    };
    const sTR = smooth(tr), sPlusDM = smooth(plusDM), sMinusDM = smooth(minusDM);
    let dx = new Array();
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

function calculateSupertrend(candles, period, multiplier) {
    period = period || 10;
    multiplier = multiplier || 3.0;
    if (!candles || candles.length <= period + 2) return { trend: 'ĐI NGANG', line: 0 };
    let trs = new Array();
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

function analyzeMarket(data) {
        const symbol = data.symbol;
    const bid = Number(data.bid) || 0;
    const ask = Number(data.ask) || 0;
    const digits = Number(data.digits) || 2;
    const h4 = Array.isArray(data.h4) ? data.h4 : new Array();
    const h1 = Array.isArray(data.h1) ? data.h1 : new Array();
    const m15 = Array.isArray(data.m15) ? data.m15 : new Array();
    const m5 = Array.isArray(data.m5) ? data.m5 : new Array();

    if (h4.length < 30 || h1.length < 30 || m15.length < 30) {
        return Object.assign({}, defaultState, {
            status: 'ACTIVE',
            symbol: symbol,
            bid: bid,
            ask: ask,
            digits: digits,
            aiSniper: { signal: 'WAIT', reason: 'MT5 đang tải thêm nến lịch sử...', m5Status: 'NEUTRAL', entry: 0, sl: 0, tp1: 0, tp2: 0, atr: 0 }
        });
    }


    const asset = getAssetConfig(symbol);
    const point = Math.pow(10, -digits);
    const spreadPoints = Math.round((ask - bid) / point);
    const goodSpreadAllowed = (asset.type === 'GOLD' && digits === 3) ? 350 : asset.goodSpread;
    const maxSpreadAllowed = (asset.type === 'GOLD' && digits === 3) ? 500 : asset.maxSpreadPts;

    const now = new Date();
    const vnTimeStr = now.toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
    const vnHour = Number(now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit' }));
    const isRollover = (vnHour >= 4 && vnHour < 7);

    let sessionName = 'PHIÊN Á';
    let minAdxAligned = Math.max(12, 16 + asset.adxOffset);
    let minAdxStandard = Math.max(15, 20 + asset.adxOffset);
    let emaZoneMult = 0.25;
    let maxOverExt = 0.70;

    if (vnHour >= 14 && vnHour < 19) {
        sessionName = 'PHIÊN ÂU';
        minAdxAligned = Math.max(14, 18 + asset.adxOffset);
        minAdxStandard = Math.max(17, 22 + asset.adxOffset);
        emaZoneMult = 0.30;
        maxOverExt = 0.85;
    } else if (vnHour >= 19 || vnHour < 4) {
        sessionName = 'PHIÊN MỸ';
        minAdxAligned = Math.max(16, 20 + asset.adxOffset);
        minAdxStandard = Math.max(19, 24 + asset.adxOffset);
        emaZoneMult = 0.35;
        maxOverExt = 1.00;
    } else if (isRollover) {
        sessionName = 'GIAO PHIÊN';
    }

    const h4Closes = h4.map(c => c.close);
    const h4Ema20 = calculateEMA(h4Closes, 20).pop();
    const h4Ema50 = calculateEMA(h4Closes, 50).pop();
    let h4Trend = h4Ema20 > h4Ema50 ? 'TĂNG' : (h4Ema20 < h4Ema50 ? 'GIẢM' : 'ĐI NGANG');
    const recentH4 = h4.slice(-30);
    const h4SwingHigh = Math.max.apply(null, recentH4.map(c => c.high));
    const h4SwingLow = Math.min.apply(null, recentH4.map(c => c.low));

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

    let m5Status = 'TRUNG TÍNH';
    if (c5Closed.close > m5Ema20 && m5Ema20 > m5Ema50) m5Status = 'TĂNG';
    else if (c5Closed.close < m5Ema20 && m5Ema20 < m5Ema50) m5Status = 'GIẢM';

    const all3Bullish = (h1Trend === 'TĂNG' && m15Trend === 'TĂNG' && m5Status === 'TĂNG');
    const all3Bearish = (h1Trend === 'GIẢM' && m15Trend === 'GIẢM' && m5Status === 'GIẢM');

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
    if (!isRollover && spreadPoints <= goodSpreadAllowed) score += 10;

    let sniperSignal = 'WAIT';
    let sniperReason = 'Đang rình điểm hồi về EMA20 M5...';
    let entry = 0, sl = 0, tp1 = 0, tp2 = 0;

    const emaGapMult = (all3Bullish || all3Bearish) ? 0.15 : 0.35;
    const isM5Trending = Math.abs(m5Ema20 - m5Ema50) >= (m5Atr * emaGapMult);

    if (isRollover || spreadPoints > maxSpreadAllowed) {
        sniperSignal = 'BLOCKED';
        sniperReason = 'Spread XM đang giãn (' + spreadPoints + '/' + maxSpreadAllowed + ' pts) hoặc giờ giao phiên. Tạm ngưng.';
    } else if (radarTrend === 'BUY_ONLY') {
        if (m5Status === 'TĂNG') score += 5;
        if (m15Rsi > 72) {
            sniperSignal = 'WAIT';
            sniperReason = '[' + sessionName + '] RSI M15 cao (' + m15Rsi.toFixed(1) + '). Không mua đuổi, chờ hồi.';
        } else {
            const pullbackBuy = isM5Trending && c5Closed.low <= m5Ema20 + (m5Atr * emaZoneMult) && c5Closed.close > m5Ema20 && c5Closed.close > m5Ema50 && c5Closed.close > c5Closed.open && (ask - m5Ema20) <= (m5Atr * maxOverExt);
            if (pullbackBuy) {
                sniperSignal = 'BUY';
                entry = Number(ask.toFixed(digits));
                const slDist = Math.max(m5Atr * 2.0, (ask - c5Closed.low) + m5Atr * 0.4);
                sl = Number((entry - slDist).toFixed(digits));
                tp1 = Number((entry + slDist * 1.5).toFixed(digits));
                const h4Dist = h4SwingHigh - entry;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingHigh.toFixed(digits)) : Number((entry + slDist * 2.5).toFixed(digits));
                sniperReason = '[' + sessionName + '] Chuẩn Pullback BUY tại EMA20 M5!';
                score = Math.min(98, score + 5);
            } else {
                entry = Number(Math.min(ask, m5Ema20).toFixed(digits));
                const slDist = m5Atr * 2.0;
                sl = Number((entry - slDist).toFixed(digits));
                tp1 = Number((entry + slDist * 1.5).toFixed(digits));
                const h4Dist = h4SwingHigh - entry;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingHigh.toFixed(digits)) : Number((entry + slDist * 2.5).toFixed(digits));
                if (all3Bullish) {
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
        if (m15Rsi < 28) {
            sniperSignal = 'WAIT';
            sniperReason = '[' + sessionName + '] RSI M15 thấp (' + m15Rsi.toFixed(1) + '). Không bán đuổi, chờ hồi.';
        } else {
            const pullbackSell = isM5Trending && c5Closed.high >= m5Ema20 - (m5Atr * emaZoneMult) && c5Closed.close < m5Ema20 && c5Closed.close < m5Ema50 && c5Closed.close < c5Closed.open && (m5Ema20 - bid) <= (m5Atr * maxOverExt);
            if (pullbackSell) {
                sniperSignal = 'SELL';
                entry = Number(bid.toFixed(digits));
                const slDist = Math.max(m5Atr * 2.0, (c5Closed.high - bid) + m5Atr * 0.4);
                sl = Number((entry + slDist).toFixed(digits));
                tp1 = Number((entry - slDist * 1.5).toFixed(digits));
                const h4Dist = entry - h4SwingLow;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingLow.toFixed(digits)) : Number((entry - slDist * 2.5).toFixed(digits));
                sniperReason = '[' + sessionName + '] Chuẩn Pullback SELL tại EMA20 M5!';
                score = Math.min(98, score + 5);
            } else {
                entry = Number(Math.max(bid, m5Ema20).toFixed(digits));
                const slDist = m5Atr * 2.0;
                sl = Number((entry + slDist).toFixed(digits));
                tp1 = Number((entry - slDist * 1.5).toFixed(digits));
                const h4Dist = entry - h4SwingLow;
                tp2 = (h4Dist >= slDist * 2.0 && h4Dist <= slDist * 4.5) ? Number(h4SwingLow.toFixed(digits)) : Number((entry - slDist * 2.5).toFixed(digits));
                if (all3Bearish) {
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

    return {
        status: 'ACTIVE',
        lastUpdate: vnTimeStr,
        symbol: symbol,
        assetType: asset.type,
        assetLabel: asset.label,
        assetIcon: asset.icon,
        digits: digits,
        bid: Number(bid.toFixed(digits)),
        ask: Number(ask.toFixed(digits)),
        spreadPoints: spreadPoints,
        isRollover: isRollover,
        radarAstro: {
            trend: radarTrend,
            note: radarNote,
            h4Trend: h4Trend + ' (Đỉnh:' + h4SwingHigh.toFixed(digits) + ' / Đáy:' + h4SwingLow.toFixed(digits) + ')',
            h1Trend: h1Trend,
            m15Trend: m15Trend,
            adx: Number(h1Adx.toFixed(1)),
            rsi: Number(h1Rsi.toFixed(1))
        },
        aiSniper: {
            signal: sniperSignal,
            reason: sniperReason,
            m5Status: m5Status,
            entry: entry,
            sl: sl,
            tp1: tp1,
            tp2: tp2,
            atr: Number(m5Atr.toFixed(digits)),
            m15Rsi: Number(m15Rsi.toFixed(1))
        },
        score: score
    };
}

app.post('/api/mt5-data', async (req, res) => {
    try {
        const clientKey = req.headers['x-api-key'];
        if (clientKey !== API_SECRET_KEY) return res.status(401).json({ error: 'Sai API Key bảo mật!' });
        if (!req.body || !req.body.m15 || !req.body.h1 || !req.body.h4) return res.status(400).json({ error: 'Thiếu dữ liệu nến từ MT5' });

        const rawSymbol = String(req.body.symbol || 'GOLD.i#').trim();
        const stateKey = 'forex_state_' + rawSymbol;
        const analyzed = analyzeMarket(Object.assign({}, req.body, { symbol: rawSymbol }));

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
            const currentEntry = Number(analyzed.aiSniper ? analyzed.aiSniper.entry : 0) || 0;
            const currentAtr = Number(analyzed.aiSniper ? analyzed.aiSniper.atr : 1) || 1;

            const isActionableSignal = (sig === 'BUY' || sig === 'SELL' || sig === 'BUY_LIMIT' || sig === 'SELL_LIMIT');
            const isOppositeSignal = (sig.indexOf('BUY') !== -1 && prevSignal.indexOf('SELL') !== -1) || (sig.indexOf('SELL') !== -1 && prevSignal.indexOf('BUY') !== -1);
            const isOppositeSignal = (sig.indexOf('BUY') !== -1 && prevSignal.indexOf('SELL') !== -1) || (sig.indexOf('SELL') !== -1 && prevSignal.indexOf('BUY') !== -1);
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
                discordStatus = !isActionableSignal ? ('WAITING_' + sig) : 'ANTI_DUPLICATE_ZONE';
            }

            await fetch(redisUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                body: JSON.stringify(['SET', stateKey, JSON.stringify(analyzed)])
            });
            await fetch(redisUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                body: JSON.stringify(['SADD', 'forex_active_symbols', rawSymbol])
            });

            if (shouldSendDiscord) {
                if (!webhookUrl || webhookUrl.indexOf('/api/webhooks/') === -1) {
                    discordStatus = 'ERROR_INVALID_WEBHOOK_URL';
                } else {
                    const isBuy = sig.indexOf('BUY') !== -1;
                    const isLimit = sig.indexOf('LIMIT') !== -1;
                    const titlePrefix = isLimit ? (isBuy ? '⏳ GỢI Ý ĐẶT BUY LIMIT (' : '⏳ GỢI Ý ĐẶT SELL LIMIT (') : (isBuy ? '🚀 BÓP CÒ BUY NGAY (' : '🔻 BÓP CÒ SELL NGAY (');
                    const embedColor = isLimit ? 16753920 : (isBuy ? 1096065 : 15679556);

                    const discordPayload = {
                        username: 'RadarAstro x AI Sniper V4.0',
                        embeds: [{
                            title: analyzed.assetIcon + ' ' + titlePrefix + rawSymbol + ')',
                            description: String(analyzed.aiSniper ? analyzed.aiSniper.reason : 'Tín hiệu xác nhận'),
                            color: embedColor,
                            fields: [
                                { name: '📍 ENTRY', value: '**' + (analyzed.aiSniper ? analyzed.aiSniper.entry : 'N/A') + '**', inline: true },
                                { name: '🛑 STOP LOSS', value: '**' + (analyzed.aiSniper ? analyzed.aiSniper.sl : 'N/A') + '**', inline: true },
                                { name: '📊 SCORE', value: '**' + (analyzed.score || 0) + '%**', inline: true },
                                { name: '🎯 TP 1 (1.5R)', value: '**' + (analyzed.aiSniper ? analyzed.aiSniper.tp1 : 'N/A') + '**', inline: true },
                                { name: '🎯 TP 2 (2.5R)', value: '**' + (analyzed.aiSniper ? analyzed.aiSniper.tp2 : 'N/A') + '**', inline: true },
                                { name: '⚡ SPREAD / ATR', value: (analyzed.spreadPoints || 0) + ' pts / ' + (analyzed.aiSniper ? analyzed.aiSniper.atr : 0), inline: true }
                            ],
                            footer: { text: 'XM Live • ' + (analyzed.lastUpdate || 'Live') + ' (Giờ VN)' }
                        }]
                    };

                    const discordRes = await fetch(webhookUrl, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(discordPayload)
                    });
                    discordStatus = discordRes.ok ? 'SENT_OK' : ('DISCORD_ERR_' + discordRes.status);
                }
            }
        }
        res.json({ success: true, symbol: rawSymbol, signal: analyzed.aiSniper ? analyzed.aiSniper.signal : 'WAIT', discordStatus: discordStatus });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/test-discord', async (req, res) => {
    try {
        if (!DISCORD_WEBHOOK_URL || DISCORD_WEBHOOK_URL.indexOf('/api/webhooks/') === -1) {
            return res.status(400).json({ error: 'Chưa nhận được biến DISCORD_WEBHOOK_URL' });
        }
        const r = await fetch(DISCORD_WEBHOOK_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                username: 'RadarAstro x AI Sniper V4.0',
                embeds: [{ title: '✅ KẾT NỐI DISCORD THÀNH CÔNG!', description: 'Hệ thống RadarAstro x AI Sniper V4.0 (Gold • Oil • Forex XM) đã sẵn sàng bắn tín hiệu về điện thoại của bạn.', color: 1096065 }]
            })
        });
        res.json({ success: r.ok, status: r.status });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/status', async (req, res) => {
    try {
        const requestedSymbol = req.query.symbol;
        const redisUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
        const redisToken = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
        if (redisUrl && redisToken) {
            const listRes = await fetch(redisUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                body: JSON.stringify(['SMEMBERS', 'forex_active_symbols'])
            });
            const listJson = await listRes.json();
            const symbols = (listJson && Array.isArray(listJson.result)) ? listJson.result : new Array();

            const getRank = (sym) => {
                const s = sym.toUpperCase();
                if (s.indexOf('GOLD') !== -1 || s.indexOf('XAU') !== -1) return 0;
                if (s.indexOf('OIL') !== -1 || s.indexOf('WTI') !== -1 || s.indexOf('BRENT') !== -1) return 1;
                return 2;
            };
            symbols.sort((a, b) => (getRank(a) - getRank(b)) || a.localeCompare(b));

            if (symbols.length > 0) {
                const allStates = {};
                for (let i = 0; i < symbols.length; i++) {
                    const sym = symbols[i];
                    const r = await fetch(redisUrl, {
                        method: 'POST',
                        headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
                        body: JSON.stringify(['GET', 'forex_state_' + sym])
                    });
                    const json = await r.json();
                    if (json && json.result) {
                        try { allStates[sym] = JSON.parse(json.result); } catch (e) {}
                    }
                }
                const idx0 = 0;
                const activeSymbol = (requestedSymbol && allStates[requestedSymbol]) ? requestedSymbol : symbols[idx0];
                const activeData = allStates[activeSymbol] || defaultState;
                return res.json(Object.assign({}, activeData, { symbols: symbols, activeSymbol: activeSymbol, allStates: allStates }));
            }
        }
    } catch (e) {}
    res.json(Object.assign({}, defaultState, { symbols: new Array(), activeSymbol: defaultState.symbol, allStates: {} }));
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (require.main === module) app.listen(PORT, () => console.log('Running on port ' + PORT));

module.exports = app;

