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
    let ema = new Array(closes.length);
    ema[0] = closes[0];
    for (let i = 1; i < closes.length; i++) ema[i] = closes[i] * k + ema[i - 1] * (1 - k);
    return ema;
}

function calculateRSI(closes, period) {
    period = period || 14;
    if (!closes || closes.length <= period) return 50;
    let gains = 0, losses = 0;
    for (let i = 1; i <= period; i++) {
        const diff = closes[i] - closes[i - 1];
        if (diff >= 0) gains += diff; else losses -= diff;
    }
    let avgGain = gains / period, avgLoss = losses / period;
    for (let i = period + 1; i < closes.length; i++) {
        const diff = closes[i] - closes[i - 1];
        avgGain = (avgGain * (period - 1) + (diff >= 0 ? diff : 0)) / period;
        avgLoss = (avgLoss * (period - 1) + (diff < 0 ? -diff : 0)) / period;
    }
    return avgLoss === 0 ? 100 : 100 - (100 / (1 + avgGain / avgLoss));
}

function calculateATR(candles, period) {
    period = period || 14;
    if (!candles || candles.length <= period) return 0;
    let trs = new Array();
    for (let i = 1; i < candles.length; i++) {
        trs.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
    }
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) atr = (atr * (period - 1) + trs[i]) / period;
    return atr;
}

function calculateADX(candles, period) {
    period = period || 14;
    if (!candles || candles.length <= period * 2) return 20;
    let plusDM = new Array(), minusDM = new Array(), tr = new Array();
    for (let i = 1; i < candles.length; i++) {
        const up = candles[i].high - candles[i - 1].high;
        const dn = candles[i - 1].low - candles[i].low;
        plusDM.push(up > dn && up > 0 ? up : 0);
        minusDM.push(dn > up && dn > 0 ? dn : 0);
        tr.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
    }
    const smooth = (arr) => {
        let res = new Array();
        res.push(arr.slice(0, period).reduce((a, b) => a + b, 0));
        for (let i = period; i < arr.length; i++) res.push(res[res.length - 1] - (res[res.length - 1] / period) + arr[i]);
        return res;
    };
    const sTR = smooth(tr), sP = smooth(plusDM), sM = smooth(minusDM);
    let dx = new Array();
    for (let i = 0; i < sTR.length; i++) {
        const pDI = sTR[i] ? (sP[i] / sTR[i]) * 100 : 0;
        const mDI = sTR[i] ? (sM[i] / sTR[i]) * 100 : 0;
        dx.push((pDI + mDI) === 0 ? 0 : (Math.abs(pDI - mDI) / (pDI + mDI)) * 100);
    }
    if (dx.length < period) return 20;
    let adx = dx.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < dx.length; i++) adx = (adx * (period - 1) + dx[i]) / period;
    return adx;
}

function calculateSupertrend(candles, period, mult) {
    period = period || 10; mult = mult || 3.0;
    if (!candles || candles.length <= period + 2) return { trend: 'ĐI NGANG', line: 0 };
    let trs = new Array();
    for (let i = 1; i < candles.length; i++) {
        trs.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
    }
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    let upper = 0, lower = 0, trend = 'TĂNG';
    for (let i = period; i < candles.length; i++) {
        if (i > period) atr = (atr * (period - 1) + trs[i - 1]) / period;
        const hl2 = (candles[i].high + candles[i].low) / 2;
        const bU = hl2 + mult * atr, bL = hl2 - mult * atr, pc = candles[i - 1].close;
        upper = (bU < upper || pc > upper) ? bU : upper;
        lower = (bL > lower || pc < lower) ? bL : lower;
        if (candles[i].close > upper) trend = 'TĂNG';
        else if (candles[i].close < lower) trend = 'GIẢM';
    }
    return { trend: trend, line: trend === 'TĂNG' ? lower : upper };
}

function analyzeMarket(data) {
    const symbol = String(data.symbol || 'GOLD.i#').trim();
    const bid = Number(data.bid) || 0;
    const ask = Number(data.ask) || 0;
    const digits = Number(data.digits) || 2;
    const h4 = Array.isArray(data.h4) ? data.h4 : new Array();
    const h1 = Array.isArray(data.h1) ? data.h1 : new Array();
    const m15 = Array.isArray(data.m15) ? data.m15 : new Array();
    const m5 = Array.isArray(data.m5) ? data.m5 : new Array();
    const asset = getAssetConfig(symbol);
    const vnTimeStr = new Date().toLocaleTimeString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

    if (h4.length < 30 || h1.length < 30 || m15.length < 30) {
        return Object.assign({}, defaultState, {
            status: 'ACTIVE', lastUpdate: vnTimeStr, symbol: symbol, assetType: asset.type, assetLabel: asset.label, assetIcon: asset.icon, digits: digits, bid: bid, ask: ask,
            aiSniper: { signal: 'WAIT', reason: 'MT5 đang nạp lịch sử nến...', m5Status: 'NEUTRAL', entry: 0, sl: 0, tp1: 0, tp2: 0, atr: 0 }
        });
    }

    const point = Math.pow(10, -digits);
    const spreadPoints = Math.round((ask - bid) / point);
    const goodSpread = (asset.type === 'GOLD' && digits === 3) ? 350 : asset.goodSpread;
    const maxSpread = (asset.type === 'GOLD' && digits === 3) ? 500 : asset.maxSpreadPts;
    const vnHour = Number(new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Ho_Chi_Minh', hour: '2-digit' }));
    const isRollover = (vnHour >= 4 && vnHour < 7);

    let sessionName = 'PHIÊN Á', minAdxA = Math.max(12, 16 + asset.adxOffset), minAdxS = Math.max(15, 20 + asset.adxOffset), emaZone = 0.25, maxExt = 0.70;
    if (vnHour >= 14 && vnHour < 19) { sessionName = 'PHIÊN ÂU'; minAdxA = Math.max(14, 18 + asset.adxOffset); minAdxS = Math.max(17, 22 + asset.adxOffset); emaZone = 0.30; maxExt = 0.85; }
    else if (vnHour >= 19 || vnHour < 4) { sessionName = 'PHIÊN MỸ'; minAdxA = Math.max(16, 20 + asset.adxOffset); minAdxS = Math.max(19, 24 + asset.adxOffset); emaZone = 0.35; maxExt = 1.00; }
    else if (isRollover) { sessionName = 'GIAO PHIÊN'; }

    const h4Closes = h4.map(c => c.close);
    const h4Trend = calculateEMA(h4Closes, 20).pop() > calculateEMA(h4Closes, 50).pop() ? 'TĂNG' : 'GIẢM';
    const recH4 = h4.slice(-30);
    const h4High = Math.max.apply(null, recH4.map(c => c.high)), h4Low = Math.min.apply(null, recH4.map(c => c.low));

    const h1Adx = calculateADX(h1, 14), h1Rsi = calculateRSI(h1.map(c => c.close), 14), h1Trend = calculateSupertrend(h1, 10, 3.0).trend;
    const m15Closes = m15.map(c => c.close), m15Adx = calculateADX(m15, 14), m15Rsi = calculateRSI(m15Closes, 14), m15Atr = calculateATR(m15, 14), m15Trend = calculateSupertrend(m15, 10, 3.0).trend;

    const hasM5 = m5.length > 50;
    const m5Closes = hasM5 ? m5.map(c => c.close) : m15Closes;
    const m5Ema20 = calculateEMA(m5Closes, 20).pop(), m5Ema50 = calculateEMA(m5Closes, 50).pop();
    const m5Atr = hasM5 ? calculateATR(m5, 14) : m15Atr * 0.6;
    const c5 = hasM5 ? m5[m5.length - 2] : m15[m15.length - 2];

    let m5Status = 'TRUNG TÍNH';
    if (c5.close > m5Ema20 && m5Ema20 > m5Ema50) m5Status = 'TĂNG';
    else if (c5.close < m5Ema20 && m5Ema20 < m5Ema50) m5Status = 'GIẢM';

    const all3Bull = (h1Trend === 'TĂNG' && m15Trend === 'TĂNG' && m5Status === 'TĂNG');
    const all3Bear = (h1Trend === 'GIẢM' && m15Trend === 'GIẢM' && m5Status === 'GIẢM');

    let radarTrend = 'NO_TRADE', radarNote = '[' + sessionName + '] ADX chưa đạt ngưỡng (' + h1Adx.toFixed(1) + '/' + minAdxA + ')';
    if ((all3Bull && h1Adx >= minAdxA && m15Adx >= minAdxA) || (h1Trend === 'TĂNG' && m15Trend === 'TĂNG' && h1Adx >= minAdxS)) {
        radarTrend = 'BUY_ONLY'; radarNote = '[' + sessionName + '] Sóng H1+M15 TĂNG (ADX ' + h1Adx.toFixed(1) + ') • Đỉnh H4: ' + h4High.toFixed(digits);
    } else if ((all3Bear && h1Adx >= minAdxA && m15Adx >= minAdxA) || (h1Trend === 'GIẢM' && m15Trend === 'GIẢM' && h1Adx >= minAdxS)) {
        radarTrend = 'SELL_ONLY'; radarNote = '[' + sessionName + '] Sóng H1+M15 GIẢM (ADX ' + h1Adx.toFixed(1) + ') • Đáy H4: ' + h4Low.toFixed(digits);
    }

    let score = 20 + (radarTrend !== 'NO_TRADE' ? 30 : 0) + ((all3Bull || all3Bear) ? 25 : 0) + (h1Adx >= minAdxS ? 10 : 0) + (!isRollover && spreadPoints <= goodSpread ? 10 : 0);
    let sig = 'WAIT', reason = 'Đang rình điểm hồi về EMA20 M5...', entry = 0, sl = 0, tp1 = 0, tp2 = 0;
    const isM5Trend = Math.abs(m5Ema20 - m5Ema50) >= (m5Atr * ((all3Bull || all3Bear) ? 0.15 : 0.35));

    if (isRollover || spreadPoints > maxSpread) {
        sig = 'BLOCKED'; reason = 'Spread giãn (' + spreadPoints + '/' + maxSpread + ' pts) hoặc giao phiên.';
    } else if (radarTrend === 'BUY_ONLY') {
        if (m5Status === 'TĂNG') score += 5;
        const pbBuy = isM5Trend && c5.low <= m5Ema20 + (m5Atr * emaZone) && c5.close > m5Ema20 && c5.close > m5Ema50 && c5.close > c5.open && (ask - m5Ema20) <= (m5Atr * maxExt);
        if (pbBuy && m15Rsi <= 72) {
            sig = 'BUY'; entry = Number(ask.toFixed(digits));
            const slD = Math.max(m5Atr * 2.0, (ask - c5.low) + m5Atr * 0.4);
            sl = Number((entry - slD).toFixed(digits)); tp1 = Number((entry + slD * 1.5).toFixed(digits));
            tp2 = (h4High - entry >= slD * 2.0 && h4High - entry <= slD * 4.5) ? Number(h4High.toFixed(digits)) : Number((entry + slD * 2.5).toFixed(digits));
            reason = '[' + sessionName + '] Chuẩn Pullback BUY tại EMA20 M5!'; score = Math.min(98, score + 5);
        } else {
            entry = Number(Math.min(ask, m5Ema20).toFixed(digits));
            const slD = m5Atr * 2.0;
            sl = Number((entry - slD).toFixed(digits)); tp1 = Number((entry + slD * 1.5).toFixed(digits));
            tp2 = (h4High - entry >= slD * 2.0 && h4High - entry <= slD * 4.5) ? Number(h4High.toFixed(digits)) : Number((entry + slD * 2.5).toFixed(digits));
            sig = all3Bull ? 'BUY_LIMIT' : 'WAIT';
            reason = all3Bull ? '[' + sessionName + '] 🎯 THUẬN 3 KHUNG TĂNG • Đặt BUY LIMIT quanh ' + entry : '[' + sessionName + '] Chờ M5 hồi về EMA20 (' + entry + ')';
        }
    } else if (radarTrend === 'SELL_ONLY') {
        if (m5Status === 'GIẢM') score += 5;
        const pbSell = isM5Trend && c5.high >= m5Ema20 - (m5Atr * emaZone) && c5.close < m5Ema20 && c5.close < m5Ema50 && c5.close < c5.open && (m5Ema20 - bid) <= (m5Atr * maxExt);
        if (pbSell && m15Rsi >= 28) {
            sig = 'SELL'; entry = Number(bid.toFixed(digits));
            const slD = Math.max(m5Atr * 2.0, (c5.high - bid) + m5Atr * 0.4);
            sl = Number((entry + slD).toFixed(digits)); tp1 = Number((entry - slD * 1.5).toFixed(digits));
            tp2 = (entry - h4Low >= slD * 2.0 && entry - h4Low <= slD * 4.5) ? Number(h4Low.toFixed(digits)) : Number((entry - slD * 2.5).toFixed(digits));
            reason = '[' + sessionName + '] Chuẩn Pullback SELL tại EMA20 M5!'; score = Math.min(98, score + 5);
        } else {
            entry = Number(Math.max(bid, m5Ema20).toFixed(digits));
            const slD = m5Atr * 2.0;
            sl = Number((entry + slD).toFixed(digits)); tp1 = Number((entry - slD * 1.5).toFixed(digits));
            tp2 = (entry - h4Low >= slD * 2.0 && entry - h4Low <= slD * 4.5) ? Number(h4Low.toFixed(digits)) : Number((entry - slD * 2.5).toFixed(digits));
            sig = all3Bear ? 'SELL_LIMIT' : 'WAIT';
            reason = all3Bear ? '[' + sessionName + '] 🎯 THUẬN 3 KHUNG GIẢM • Đặt SELL LIMIT quanh ' + entry : '[' + sessionName + '] Chờ M5 hồi về EMA20 (' + entry + ')';
        }
    } else {
        sig = 'LOCKED'; reason = '[' + sessionName + '] H1 & M15 chưa đồng thuận xu hướng.';
    }

    return {
        status: 'ACTIVE', lastUpdate: vnTimeStr, symbol: symbol, assetType: asset.type, assetLabel: asset.label, assetIcon: asset.icon,
        digits: digits, bid: Number(bid.toFixed(digits)), ask: Number(ask.toFixed(digits)), spreadPoints: spreadPoints, isRollover: isRollover,
        radarAstro: { trend: radarTrend, note: radarNote, h4Trend: h4Trend + ' (' + h4High.toFixed(digits) + '/' + h4Low.toFixed(digits) + ')', h1Trend: h1Trend, m15Trend: m15Trend, adx: Number(h1Adx.toFixed(1)), rsi: Number(h1Rsi.toFixed(1)) },
        aiSniper: { signal: sig, reason: reason, m5Status: m5Status, entry: entry, sl: sl, tp1: tp1, tp2: tp2, atr: Number(m5Atr.toFixed(digits)), m15Rsi: Number(m15Rsi.toFixed(1)) },
        score: score
    };
}

app.post('/api/mt5-data', async (req, res) => {
    try {
        if (req.headers['x-api-key'] !== API_SECRET_KEY) return res.status(401).json({ error: 'Sai API Key' });
        const analyzed = analyzeMarket(req.body || {});
        const stateKey = 'forex_state_' + analyzed.symbol;
        const rUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
        const rTok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
        const wUrl = process.env.DISCORD_WEBHOOK_URL || DISCORD_WEBHOOK_URL;
        let dStatus = 'NO_REDIS';

        if (rUrl && rTok) {
            let prevSig = 'LOCKED', prevEnt = 0, lastD = 0, lastSlot = 0;
            try {
                const pRes = await fetch(rUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + rTok, 'Content-Type': 'application/json' }, body: JSON.stringify(['GET', stateKey]) });
                const pJson = await pRes.json();
                if (pJson && pJson.result) {
                    const old = JSON.parse(pJson.result);
                    prevSig = old.aiSniper ? old.aiSniper.signal : 'LOCKED';
                    prevEnt = old.aiSniper ? Number(old.aiSniper.entry) || 0 : 0;
                    lastD = old.lastDiscordTime || 0; lastSlot = old.lastCandleSlot || 0;
                }
            } catch (e) {}

            const nowMs = Date.now(), slot = Math.floor(nowMs / (15 * 60 * 1000)), sig = analyzed.aiSniper.signal;
            const isAct = (sig === 'BUY' || sig === 'SELL' || sig === 'BUY_LIMIT' || sig === 'SELL_LIMIT');
            const isOpp = (sig.indexOf('BUY') !== -1 && prevSig.indexOf('SELL') !== -1) || (sig.indexOf('SELL') !== -1 && prevSig.indexOf('BUY') !== -1);
            const isTrig = (sig === 'BUY' && prevSig === 'BUY_LIMIT') || (sig === 'SELL' && prevSig === 'SELL_LIMIT');
            const moved = Math.abs(analyzed.aiSniper.entry - prevEnt) >= ((analyzed.aiSniper.atr || 1) * 0.8);
            const sendD = isAct && (lastD === 0 || isOpp || isTrig || (slot > lastSlot && moved) || (slot - lastSlot >= 3));

            analyzed.lastDiscordTime = sendD ? nowMs : lastD;
            analyzed.lastCandleSlot = sendD ? slot : lastSlot;
            dStatus = sendD ? 'READY_SEND' : (isAct ? 'ANTI_DUPLICATE' : 'WAIT_' + sig);

            await fetch(rUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + rTok, 'Content-Type': 'application/json' }, body: JSON.stringify(['SET', stateKey, JSON.stringify(analyzed)]) });
            await fetch(rUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + rTok, 'Content-Type': 'application/json' }, body: JSON.stringify(['SADD', 'forex_active_symbols', analyzed.symbol]) });

            if (sendD && wUrl && wUrl.indexOf('/api/webhooks/') !== -1) {
                const isBuy = sig.indexOf('BUY') !== -1, isLim = sig.indexOf('LIMIT') !== -1;
                const dRes = await fetch(wUrl, {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        username: 'RadarAstro x AI Sniper V4.0',
                        embeds: [{
                            title: analyzed.assetIcon + (isLim ? (isBuy ? ' ⏳ ĐẶT BUY LIMIT (' : ' ⏳ ĐẶT SELL LIMIT (') : (isBuy ? ' 🚀 BÓP CÒ BUY (' : ' 🔻 BÓP CÒ SELL (')) + analyzed.symbol + ')',
                            description: analyzed.aiSniper.reason,
                            color: isLim ? 16753920 : (isBuy ? 1096065 : 15679556),
                            fields: [
                                { name: '📍 ENTRY', value: '**' + analyzed.aiSniper.entry + '**', inline: true },
                                { name: '🛑 SL', value: '**' + analyzed.aiSniper.sl + '**', inline: true },
                                { name: '📊 SCORE', value: '**' + analyzed.score + '%**', inline: true },
                                { name: '🎯 TP1', value: '**' + analyzed.aiSniper.tp1 + '**', inline: true },
                                { name: '🎯 TP2', value: '**' + analyzed.aiSniper.tp2 + '**', inline: true },
                                { name: '⚡ SPREAD', value: analyzed.spreadPoints + ' pts', inline: true }
                            ],
                            footer: { text: 'XM Live • ' + analyzed.lastUpdate }
                        }]
                    })
                });
                dStatus = dRes.ok ? 'SENT_OK' : 'DISCORD_ERR_' + dRes.status;
            }
        }
        return res.json({ success: true, symbol: analyzed.symbol, signal: analyzed.aiSniper.signal, discordStatus: dStatus });
    } catch (err) {
        return res.status(200).json({ success: false, caughtError: err.message });
    }
});

app.get('/api/test-discord', async (req, res) => {
    const wUrl = process.env.DISCORD_WEBHOOK_URL || DISCORD_WEBHOOK_URL;
    if (!wUrl || wUrl.indexOf('/api/webhooks/') === -1) return res.status(400).json({ error: 'Thiếu DISCORD_WEBHOOK_URL' });
    const r = await fetch(wUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'RadarAstro V4.0', embeds: [{ title: '✅ KẾT NỐI DISCORD THÀNH CÔNG!', color: 1096065 }] }) });
    res.json({ success: r.ok, status: r.status });
});

app.get('/api/status', async (req, res) => {
    try {
        const reqSym = req.query.symbol;
        const rUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
        const rTok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
        if (rUrl && rTok) {
app.get('/api/status', async (req, res) => {
    try {
        const reqSym = req.query.symbol;
        const rUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
        const rTok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
        if (rUrl && rTok) {
            const lRes = await fetch(rUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + rTok, 'Content-Type': 'application/json' }, body: JSON.stringify(['SMEMBERS', 'forex_active_symbols']) });
            const lJson = await lRes.json();
            const symbols = (lJson && Array.isArray(lJson.result)) ? lJson.result : new Array();
            const rank = (s) => s.toUpperCase().indexOf('GOLD') !== -1 ? 0 : (s.toUpperCase().indexOf('OIL') !== -1 ? 1 : 2);
            symbols.sort((a, b) => (rank(a) - rank(b)) || a.localeCompare(b));
            if (symbols.length > 0) {
                const allStates = {};
                for (let i = 0; i < symbols.length; i++) {
                    const gRes = await fetch(rUrl, { method: 'POST', headers: { Authorization: 'Bearer ' + rTok, 'Content-Type': 'application/json' }, body: JSON.stringify(['GET', 'forex_state_' + symbols[i]]) });
                    const gJson = await gRes.json();
                    if (gJson && gJson.result) try { allStates[symbols[i]] = JSON.parse(gJson.result); } catch (e) {}
                }
                const idx0 = 0;
                const activeSym = (reqSym && allStates[reqSym]) ? reqSym : symbols[idx0];
                return res.json(Object.assign({}, allStates[activeSym] || defaultState, { symbols: symbols, activeSymbol: activeSym, allStates: allStates }));
            }
        }
    } catch (e) {}
    res.json(Object.assign({}, defaultState, { symbols: new Array(), activeSymbol: defaultState.symbol, allStates: {} }));
});
app.get('/api/check', async (req, res) => {
    const rUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
    const rTok = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
    const wUrl = process.env.DISCORD_WEBHOOK_URL || DISCORD_WEBHOOK_URL;
    let redisTest = 'CHUA_CO_BIEN_REDIS';
    if (rUrl && rTok) {
        try {
            const r = await fetch(rUrl, {
                method: 'POST',
                headers: { Authorization: 'Bearer ' + rTok, 'Content-Type': 'application/json' },
                body: JSON.stringify(['SMEMBERS', 'forex_active_symbols'])
            });
            redisTest = await r.text();
        } catch (e) { redisTest = 'LOI_REDIS: ' + e.message; }
    }
    res.json({
        serverRunning: true,
        hasRedisUrl: !!rUrl,
        hasRedisToken: !!rTok,
        hasDiscord: !!(wUrl && wUrl.indexOf('/api/webhooks/') !== -1),
        redisReply: redisTest
    });
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (require.main === module) app.listen(PORT, () => console.log('Running on ' + PORT));

module.exports = app;
