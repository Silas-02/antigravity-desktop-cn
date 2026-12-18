'use strict';

(function initAntigravityPluginTranslator() {
    if (typeof process === 'undefined' || process.type !== 'browser') return;
    if (global.__agPluginTranslatorInstalled) return;
    global.__agPluginTranslatorInstalled = true;

    const fs = require('fs');
    const path = require('path');
    const os = require('os');
    const crypto = require('crypto');
    const { app, ipcMain, net, safeStorage, BrowserWindow, webContents } = require('electron');

    let hubUtils = null;
    try {
        hubUtils = require('./utils');
    } catch {}

    const LOCAL_ORIGIN_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?(?:\/|$)/i;
    const STORAGE_DIR = path.join(os.homedir(), '.gemini', 'antigravity');
    const CONFIG_PATH = path.join(STORAGE_DIR, 'ag-plugin-translator-config.json');
    const CACHE_PATH = path.join(STORAGE_DIR, 'ag-plugin-translator-cache.json');

    const CACHE_MAX_ENTRIES = 3000;
    const MAX_IPC_TEXTS = 50;
    const FREE_TIMEOUT_MS = 12000;
    const LLM_TIMEOUT_MS = 30000;
    const GOOGLE_BATCH_SEP = '\n⟪AGTRSEP⟫\n';

    const DEFAULT_CONFIG = {
        provider: 'auto',
        displayMode: 'chinese',
        openaiBaseUrl: 'https://api.deepseek.com/v1',
        openaiApiKey: '',
        openaiModel: '',
        openaiModels: [],
        geminiApiKey: '',
        geminiModel: 'gemini-flash-latest',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        ollamaModel: 'qwen3:8b',
        myMemoryEmail: '',
    };

    const VALID_PROVIDERS = new Set(['auto', 'openai', 'gemini', 'ollama']);
    const VALID_DISPLAY_MODES = new Set(['bilingual', 'chinese']);

    // -------------------------------------------------------------------------
    // 1. 配置、密钥保护与持久化缓存管理
    // -------------------------------------------------------------------------

    function isSafeStorageReady() {
        try {
            if (app && typeof app.isReady === 'function' && !app.isReady()) return false;
            return Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable());
        } catch {
            return false;
        }
    }

    function getKeyProtectionMode() {
        try {
            if (!isSafeStorageReady()) return 'file-0600';
            if (typeof safeStorage.getSelectedStorageBackend === 'function') {
                const backend = safeStorage.getSelectedStorageBackend();
                if (backend === 'basic_text') return 'file-0600';
            }
            return 'os-keychain';
        } catch {}
        return 'file-0600';
    }

    function encryptSecret(plain) {
        if (!plain || !isSafeStorageReady()) return '';
        try {
            return safeStorage.encryptString(plain).toString('base64');
        } catch {
            return '';
        }
    }

    function decryptSecret(b64) {
        if (!b64 || typeof b64 !== 'string' || !isSafeStorageReady()) return '';
        try {
            if (safeStorage && typeof safeStorage.decryptString === 'function') {
                return safeStorage.decryptString(Buffer.from(b64, 'base64'));
            }
        } catch {}
        return '';
    }

    function maskApiKey(key) {
        if (!key || typeof key !== 'string') return '';
        if (key.length <= 8) return '****';
        return `${key.slice(0, 3)}****${key.slice(-4)}`;
    }

    function ensureStorageDir() {
        try {
            if (!fs.existsSync(STORAGE_DIR)) {
                fs.mkdirSync(STORAGE_DIR, { recursive: true, mode: 0o700 });
            }
            if (process.platform !== 'win32') {
                fs.chmodSync(STORAGE_DIR, 0o700);
            }
        } catch {}
    }

    function sanitizeConfig(raw) {
        const src = raw && typeof raw === 'object' ? raw : {};
        const out = Object.assign({}, DEFAULT_CONFIG, { openaiModels: [] });
        if (typeof src.provider === 'string' && VALID_PROVIDERS.has(src.provider)) {
            out.provider = src.provider;
        }
        if (typeof src.displayMode === 'string' && VALID_DISPLAY_MODES.has(src.displayMode)) {
            out.displayMode = src.displayMode;
        }
        const strFields = [
            'openaiBaseUrl',
            'openaiApiKey',
            'openaiModel',
            'geminiApiKey',
            'geminiModel',
            'ollamaBaseUrl',
            'ollamaModel',
            'myMemoryEmail',
        ];
        for (const key of strFields) {
            if (typeof src[key] === 'string') {
                out[key] = src[key].trim().slice(0, 512);
            }
        }
        if (Array.isArray(src.openaiModels)) {
            const seen = new Set();
            for (const item of src.openaiModels) {
                if (typeof item === 'string') {
                    const id = item.trim();
                    if (id && id.length <= 128 && !seen.has(id)) {
                        seen.add(id);
                        out.openaiModels.push(id);
                        if (out.openaiModels.length >= 200) break;
                    }
                }
            }
        }
        if (!out.openaiBaseUrl) out.openaiBaseUrl = DEFAULT_CONFIG.openaiBaseUrl;
        if (!out.geminiModel) out.geminiModel = DEFAULT_CONFIG.geminiModel;
        if (!out.ollamaBaseUrl) out.ollamaBaseUrl = DEFAULT_CONFIG.ollamaBaseUrl;
        if (!out.ollamaModel) out.ollamaModel = DEFAULT_CONFIG.ollamaModel;
        return out;
    }

    function toPublicConfig(cfg) {
        return {
            provider: cfg.provider,
            displayMode: cfg.displayMode,
            openaiBaseUrl: cfg.openaiBaseUrl,
            openaiApiKey: '',
            hasOpenaiApiKey: Boolean(cfg.openaiApiKey),
            openaiApiKeyMasked: maskApiKey(cfg.openaiApiKey),
            openaiModel: cfg.openaiModel,
            openaiModels: Array.isArray(cfg.openaiModels) ? cfg.openaiModels.slice() : [],
            geminiApiKey: '',
            hasGeminiApiKey: Boolean(cfg.geminiApiKey),
            geminiApiKeyMasked: maskApiKey(cfg.geminiApiKey),
            geminiModel: cfg.geminiModel,
            ollamaBaseUrl: cfg.ollamaBaseUrl,
            ollamaModel: cfg.ollamaModel,
            myMemoryEmail: cfg.myMemoryEmail,
            keyStorage: getKeyProtectionMode(),
            configPath: CONFIG_PATH,
        };
    }

    function mergeIncomingConfig(baseCfg, incoming) {
        const raw = incoming && typeof incoming === 'object' ? incoming : {};
        const merged = Object.assign({}, baseCfg, raw);
        if (raw.clearOpenaiApiKey) {
            merged.openaiApiKey = '';
            pendingEncryptedKeys.openaiApiKeyEnc = '';
        } else if (typeof raw.openaiApiKey !== 'string' || !raw.openaiApiKey.trim()) {
            merged.openaiApiKey = baseCfg.openaiApiKey || '';
        } else {
            pendingEncryptedKeys.openaiApiKeyEnc = '';
        }
        if (raw.clearGeminiApiKey) {
            merged.geminiApiKey = '';
            pendingEncryptedKeys.geminiApiKeyEnc = '';
        } else if (typeof raw.geminiApiKey !== 'string' || !raw.geminiApiKey.trim()) {
            merged.geminiApiKey = baseCfg.geminiApiKey || '';
        } else {
            pendingEncryptedKeys.geminiApiKeyEnc = '';
        }
        return sanitizeConfig(merged);
    }

    let currentConfig = sanitizeConfig(DEFAULT_CONFIG);
    let configLoaded = false;
    let pendingEncryptedKeys = { openaiApiKeyEnc: '', geminiApiKeyEnc: '' };

    function loadConfig() {
        pendingEncryptedKeys = { openaiApiKeyEnc: '', geminiApiKeyEnc: '' };
        try {
            if (fs.existsSync(CONFIG_PATH)) {
                const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
                const hydrated = Object.assign({}, raw);
                let hadLegacyPlaintext = false;
                if (typeof raw.openaiApiKeyEnc === 'string' && raw.openaiApiKeyEnc) {
                    const dec = decryptSecret(raw.openaiApiKeyEnc);
                    if (dec) {
                        hydrated.openaiApiKey = dec;
                    } else {
                        pendingEncryptedKeys.openaiApiKeyEnc = raw.openaiApiKeyEnc;
                    }
                } else if (typeof raw.openaiApiKey === 'string' && raw.openaiApiKey.trim()) {
                    hadLegacyPlaintext = true;
                }
                if (typeof raw.geminiApiKeyEnc === 'string' && raw.geminiApiKeyEnc) {
                    const dec = decryptSecret(raw.geminiApiKeyEnc);
                    if (dec) {
                        hydrated.geminiApiKey = dec;
                    } else {
                        pendingEncryptedKeys.geminiApiKeyEnc = raw.geminiApiKeyEnc;
                    }
                } else if (typeof raw.geminiApiKey === 'string' && raw.geminiApiKey.trim()) {
                    hadLegacyPlaintext = true;
                }
                const clean = sanitizeConfig(hydrated);
                if (hadLegacyPlaintext && isSafeStorageReady() && getKeyProtectionMode() === 'os-keychain') {
                    saveConfig(clean);
                }
                return clean;
            }
        } catch {}
        return sanitizeConfig(DEFAULT_CONFIG);
    }

    function saveConfig(cfg, clearFlags) {
        ensureStorageDir();
        const clean = sanitizeConfig(cfg);
        const mode = getKeyProtectionMode();
        const diskPayload = {
            provider: clean.provider,
            displayMode: clean.displayMode,
            openaiBaseUrl: clean.openaiBaseUrl,
            openaiModel: clean.openaiModel,
            openaiModels: clean.openaiModels,
            geminiModel: clean.geminiModel,
            ollamaBaseUrl: clean.ollamaBaseUrl,
            ollamaModel: clean.ollamaModel,
            myMemoryEmail: clean.myMemoryEmail,
            keyStorage: mode,
        };
        if (clean.openaiApiKey) {
            pendingEncryptedKeys.openaiApiKeyEnc = '';
            if (mode === 'os-keychain') {
                const enc = encryptSecret(clean.openaiApiKey);
                if (enc) diskPayload.openaiApiKeyEnc = enc;
                else diskPayload.openaiApiKey = clean.openaiApiKey;
            } else {
                diskPayload.openaiApiKey = clean.openaiApiKey;
            }
        } else if (!(clearFlags && clearFlags.clearOpenaiApiKey) && pendingEncryptedKeys.openaiApiKeyEnc) {
            diskPayload.openaiApiKeyEnc = pendingEncryptedKeys.openaiApiKeyEnc;
        } else {
            pendingEncryptedKeys.openaiApiKeyEnc = '';
        }

        if (clean.geminiApiKey) {
            pendingEncryptedKeys.geminiApiKeyEnc = '';
            if (mode === 'os-keychain') {
                const enc = encryptSecret(clean.geminiApiKey);
                if (enc) diskPayload.geminiApiKeyEnc = enc;
                else diskPayload.geminiApiKey = clean.geminiApiKey;
            } else {
                diskPayload.geminiApiKey = clean.geminiApiKey;
            }
        } else if (!(clearFlags && clearFlags.clearGeminiApiKey) && pendingEncryptedKeys.geminiApiKeyEnc) {
            diskPayload.geminiApiKeyEnc = pendingEncryptedKeys.geminiApiKeyEnc;
        } else {
            pendingEncryptedKeys.geminiApiKeyEnc = '';
        }

        try {
            fs.writeFileSync(CONFIG_PATH, JSON.stringify(diskPayload, null, 2), { encoding: 'utf8', mode: 0o600 });
            if (process.platform !== 'win32') {
                fs.chmodSync(CONFIG_PATH, 0o600);
            }
        } catch {}
        return clean;
    }

    function ensureConfigLoaded() {
        if (!configLoaded) {
            currentConfig = loadConfig();
            configLoaded = true;
            return currentConfig;
        }
        if ((pendingEncryptedKeys.openaiApiKeyEnc || pendingEncryptedKeys.geminiApiKeyEnc) && isSafeStorageReady()) {
            if (pendingEncryptedKeys.openaiApiKeyEnc && !currentConfig.openaiApiKey) {
                const dec = decryptSecret(pendingEncryptedKeys.openaiApiKeyEnc);
                if (dec) {
                    currentConfig.openaiApiKey = dec;
                    pendingEncryptedKeys.openaiApiKeyEnc = '';
                }
            }
            if (pendingEncryptedKeys.geminiApiKeyEnc && !currentConfig.geminiApiKey) {
                const dec = decryptSecret(pendingEncryptedKeys.geminiApiKeyEnc);
                if (dec) {
                    currentConfig.geminiApiKey = dec;
                    pendingEncryptedKeys.geminiApiKeyEnc = '';
                }
            }
        }
        return currentConfig;
    }

    if (app && typeof app.isReady === 'function' && app.isReady()) {
        ensureConfigLoaded();
    } else if (app && typeof app.whenReady === 'function') {
        app.whenReady().then(() => {
            ensureConfigLoaded();
        }).catch(() => {});
    }

    const cacheMap = new Map();
    let cacheFlushTimer = null;
    let cacheDirty = false;

    function loadCache() {
        try {
            if (!fs.existsSync(CACHE_PATH)) return;
            const parsed = JSON.parse(fs.readFileSync(CACHE_PATH, 'utf8'));
            const entries = parsed && typeof parsed === 'object' && parsed.entries && typeof parsed.entries === 'object'
                ? parsed.entries
                : null;
            if (!entries) return;
            const list = Object.entries(entries)
                .filter(([, v]) => v && typeof v.text === 'string')
                .sort((a, b) => (Number(a[1].ts) || 0) - (Number(b[1].ts) || 0));
            const start = Math.max(0, list.length - CACHE_MAX_ENTRIES);
            for (let i = start; i < list.length; i++) {
                const [k, v] = list[i];
                cacheMap.set(k, { text: v.text, ts: Number(v.ts) || Date.now() });
            }
        } catch {
            cacheMap.clear();
        }
    }

    function serializeCache() {
        const entries = {};
        for (const [k, v] of cacheMap.entries()) {
            entries[k] = v;
        }
        return JSON.stringify({ version: 1, entries });
    }

    function flushCacheSync() {
        if (!cacheDirty) return;
        if (cacheFlushTimer) {
            clearTimeout(cacheFlushTimer);
            cacheFlushTimer = null;
        }
        ensureStorageDir();
        try {
            fs.writeFileSync(CACHE_PATH, serializeCache(), 'utf8');
            cacheDirty = false;
        } catch {}
    }

    function scheduleCacheFlush() {
        cacheDirty = true;
        if (cacheFlushTimer) return;
        cacheFlushTimer = setTimeout(() => {
            cacheFlushTimer = null;
            if (!cacheDirty) return;
            ensureStorageDir();
            fs.promises.writeFile(CACHE_PATH, serializeCache(), 'utf8')
                .then(() => { cacheDirty = false; })
                .catch(() => {});
        }, 800);
    }

    function pruneCacheIfNeeded() {
        if (cacheMap.size <= CACHE_MAX_ENTRIES) return;
        const entries = Array.from(cacheMap.entries()).sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
        const removeCount = cacheMap.size - CACHE_MAX_ENTRIES;
        for (let i = 0; i < removeCount; i++) {
            cacheMap.delete(entries[i][0]);
        }
    }

    function getProviderScope(cfg) {
        if (cfg.provider === 'openai') return `openai:${cfg.openaiModel}`;
        if (cfg.provider === 'gemini') return `gemini:${cfg.geminiModel}`;
        if (cfg.provider === 'ollama') return `ollama:${cfg.ollamaModel}`;
        return 'free';
    }

    function makeCacheKey(scope, text) {
        return crypto.createHash('sha256').update(`${scope}\0${text}`).digest('hex').slice(0, 24);
    }

    loadCache();

    if (app && typeof app.on === 'function') {
        app.on('before-quit', () => {
            flushCacheSync();
        });
    }

    // -------------------------------------------------------------------------
    // 2. 网络请求封装与多后端翻译器
    // -------------------------------------------------------------------------

    async function fetchWithTimeout(url, init, timeoutMs) {
        const fetchFn = (net && typeof net.fetch === 'function') ? net.fetch.bind(net) : globalThis.fetch;
        if (typeof fetchFn !== 'function') {
            throw new Error('当前 Electron 环境不支持 fetch');
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            return await fetchFn(url, Object.assign({}, init || {}, { signal: controller.signal }));
        } catch (err) {
            if (err && err.name === 'AbortError') {
                throw new Error('请求超时');
            }
            throw err;
        } finally {
            clearTimeout(timer);
        }
    }

    function createProviderError(code, message) {
        const err = new Error(message);
        err.code = code;
        return err;
    }

    function restorePlaceholdersSpacing(text) {
        if (typeof text !== 'string') return '';
        return text.replace(/\{\{\s*(\d+)\s*\}\}/g, '{{$1}}').trim();
    }

    // 2.1 Google Translate 免费端点
    async function googleTranslateSingle(text) {
        const params = new URLSearchParams({
            client: 'gtx',
            sl: 'en',
            tl: 'zh-CN',
            dt: 't',
            q: text,
        });
        const url = `https://translate.googleapis.com/translate_a/single?${params.toString()}`;
        const res = await fetchWithTimeout(url, {
            method: 'GET',
            headers: {
                'Accept': 'application/json,text/plain,*/*',
                'User-Agent': 'Mozilla/5.0',
            },
        }, FREE_TIMEOUT_MS);

        if (res.status === 429 || res.status === 403) {
            throw createProviderError('RATE_LIMITED', `Google 翻译接口返回 ${res.status}`);
        }
        const ct = String(res.headers && res.headers.get ? res.headers.get('content-type') || '' : '');
        const bodyText = await res.text();
        if (!res.ok || !ct.toLowerCase().includes('json')) {
            throw createProviderError('RATE_LIMITED', 'Google 翻译免费端点触发风控或返回非 JSON');
        }
        let parsed;
        try {
            parsed = JSON.parse(bodyText);
        } catch {
            throw createProviderError('RATE_LIMITED', 'Google 翻译响应解析失败');
        }
        if (!Array.isArray(parsed) || !Array.isArray(parsed[0])) {
            throw createProviderError('RATE_LIMITED', 'Google 翻译响应格式异常');
        }
        return restorePlaceholdersSpacing(parsed[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join(''));
    }

    async function translateBatchGoogleFree(texts) {
        const results = new Array(texts.length);
        const batches = [];
        let cur = [];
        let curLen = 0;

        for (let i = 0; i < texts.length; i++) {
            const t = texts[i];
            if (cur.length > 0 && (curLen + t.length + GOOGLE_BATCH_SEP.length > 1300 || cur.length >= 10)) {
                batches.push(cur);
                cur = [];
                curLen = 0;
            }
            cur.push({ idx: i, text: t });
            curLen += t.length + GOOGLE_BATCH_SEP.length;
        }
        if (cur.length > 0) batches.push(cur);

        for (const batch of batches) {
            if (batch.length === 1) {
                results[batch[0].idx] = await googleTranslateSingle(batch[0].text);
                continue;
            }
            const joined = batch.map((item) => item.text).join(GOOGLE_BATCH_SEP);
            const translated = await googleTranslateSingle(joined);
            const parts = translated.split(/\s*⟪\s*AGTRSEP\s*⟫\s*/i);
            if (parts.length === batch.length) {
                for (let j = 0; j < batch.length; j++) {
                    results[batch[j].idx] = restorePlaceholdersSpacing(parts[j]);
                }
            } else {
                for (const item of batch) {
                    results[item.idx] = await googleTranslateSingle(item.text);
                }
            }
        }
        return results;
    }

    // 2.2 MyMemory 公共翻译 API（作为免费降级主力兜底）
    function splitLongTextForMyMemory(text, maxLen) {
        if (text.length <= maxLen) return [text];
        const sentences = text.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) || [text];
        const chunks = [];
        let cur = '';
        for (const s of sentences) {
            if (s.length > maxLen) {
                if (cur) {
                    chunks.push(cur.trim());
                    cur = '';
                }
                let rest = s;
                while (rest.length > maxLen) {
                    let cut = rest.lastIndexOf(' ', maxLen);
                    if (cut < Math.floor(maxLen * 0.4)) cut = maxLen;
                    chunks.push(rest.slice(0, cut).trim());
                    rest = rest.slice(cut).trim();
                }
                if (rest) cur = rest + ' ';
            } else if ((cur + s).length > maxLen) {
                if (cur) chunks.push(cur.trim());
                cur = s;
            } else {
                cur += s;
            }
        }
        if (cur.trim()) chunks.push(cur.trim());
        return chunks.length > 0 ? chunks : [text];
    }

    async function myMemoryTranslateChunk(text, email) {
        const params = new URLSearchParams({
            q: text,
            langpair: 'en|zh-CN',
        });
        if (email) params.set('de', email);
        const url = `https://api.mymemory.translated.net/get?${params.toString()}`;
        const res = await fetchWithTimeout(url, {
            method: 'GET',
            headers: { 'Accept': 'application/json' },
        }, FREE_TIMEOUT_MS);
        if (!res.ok) {
            throw createProviderError('RATE_LIMITED', `MyMemory 返回状态码 ${res.status}`);
        }
        const data = await res.json();
        if (!data || Number(data.responseStatus) !== 200 || data.quotaFinished) {
            throw createProviderError('RATE_LIMITED', (data && data.responseDetails) || 'MyMemory 配额已耗尽或受限');
        }
        const out = data.responseData && typeof data.responseData.translatedText === 'string'
            ? data.responseData.translatedText
            : '';
        if (!out || /^MYMEMORY WARNING/i.test(out)) {
            throw createProviderError('RATE_LIMITED', out || 'MyMemory 返回空译文');
        }
        return restorePlaceholdersSpacing(out);
    }

    async function myMemoryTranslateOne(text, email) {
        const chunks = splitLongTextForMyMemory(text, 420);
        if (chunks.length === 1) {
            return myMemoryTranslateChunk(chunks[0], email);
        }
        const translatedChunks = [];
        for (const chunk of chunks) {
            translatedChunks.push(await myMemoryTranslateChunk(chunk, email));
        }
        return translatedChunks.join(' ').trim();
    }

    async function runWithConcurrency(items, concurrency, fn) {
        const results = new Array(items.length);
        let cursor = 0;
        const workerCount = Math.min(concurrency, items.length);
        const workers = [];
        for (let w = 0; w < workerCount; w++) {
            workers.push((async () => {
                while (cursor < items.length) {
                    const idx = cursor++;
                    results[idx] = await fn(items[idx], idx);
                }
            })());
        }
        await Promise.all(workers);
        return results;
    }

    async function translateBatchMyMemory(texts, email) {
        return runWithConcurrency(texts, 3, (t) => myMemoryTranslateOne(t, email));
    }

    // 2.3 LLM JSON 数组解析与 OpenAI 兼容 / Gemini 后端
    function buildLlmPrompt(texts) {
        return [
            'Translate each string in the JSON array to concise, natural Simplified Chinese.',
            'Rules: return ONLY a valid JSON array with exact same length/order; keep {{0}}, {{1}} placeholders untouched; keep product/brand names, CLI commands, API symbols, and acronyms (MCP, OAuth, API, SDK, GitHub) in English.',
            JSON.stringify(texts),
        ].join('\n');
    }

    function parseLlmJsonArray(rawText, expectedLen) {
        let s = String(rawText || '').trim();
        const fenceMatch = s.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
        if (fenceMatch) s = fenceMatch[1].trim();

        let parsed = null;
        try {
            parsed = JSON.parse(s);
        } catch {
            const firstBracket = s.indexOf('[');
            const lastBracket = s.lastIndexOf(']');
            if (firstBracket !== -1 && lastBracket > firstBracket) {
                try {
                    parsed = JSON.parse(s.slice(firstBracket, lastBracket + 1));
                } catch {}
            }
        }
        if (Array.isArray(parsed) && parsed.length === expectedLen) {
            return parsed.map((v) => restorePlaceholdersSpacing(typeof v === 'string' ? v : String(v ?? '')));
        }
        if (expectedLen === 1 && s && !s.startsWith('[') && !s.startsWith('{')) {
            return [restorePlaceholdersSpacing(s)];
        }
        return null;
    }

    function resolveOpenAiEndpoint(baseUrl, isOllama) {
        const clean = String(baseUrl || '').replace(/\/+$/, '');
        if (/\/chat\/completions$/i.test(clean)) return clean;
        if (isOllama && !/\/v1$/i.test(clean)) return `${clean}/v1/chat/completions`;
        return `${clean}/chat/completions`;
    }

    function resolveOpenAiModelsEndpoint(baseUrl) {
        const clean = String(baseUrl || '').replace(/\/+$/, '');
        if (/\/chat\/completions$/i.test(clean)) {
            return clean.replace(/\/chat\/completions$/i, '/models');
        }
        return `${clean}/models`;
    }

    async function fetchOpenAiModels(cfg) {
        if (!cfg.openaiApiKey) {
            throw createProviderError('MISSING_KEY', '未配置 OpenAI 兼容接口的 API Key，请填写后再试。');
        }
        const endpoint = resolveOpenAiModelsEndpoint(cfg.openaiBaseUrl);
        if (!/^https?:\/\//i.test(endpoint)) {
            throw createProviderError('INVALID_CONFIG', 'Base URL 格式无效，必须以 http:// 或 https:// 开头。');
        }
        const res = await fetchWithTimeout(endpoint, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${cfg.openaiApiKey}`,
                'Accept': 'application/json',
            },
        }, FREE_TIMEOUT_MS);
        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            throw createProviderError('API_ERROR', `读取模型列表失败 (${res.status}): ${errBody.slice(0, 180) || res.statusText}`);
        }
        const data = await res.json();
        const rawList = Array.isArray(data && data.data)
            ? data.data
            : Array.isArray(data && data.models)
                ? data.models
                : [];
        const seen = new Set();
        const models = [];
        for (const item of rawList) {
            const id = typeof item === 'string'
                ? item.trim()
                : item && typeof item.id === 'string'
                    ? item.id.trim()
                    : item && typeof item.name === 'string'
                        ? item.name.trim()
                        : '';
            if (id && id.length <= 128 && !seen.has(id)) {
                seen.add(id);
                models.push(id);
                if (models.length >= 200) break;
            }
        }
        models.sort((a, b) => a.localeCompare(b));
        if (models.length === 0) {
            throw createProviderError('EMPTY_MODELS', '接口未返回任何可用模型，请检查 Base URL 或 API Key 权限。');
        }
        return models;
    }

    function pickPreferredFastModel(models) {
        if (!Array.isArray(models) || models.length === 0) return '';
        const EXCLUDE_RE = /embedding|rerank|whisper|tts|dall-e|imagen|moderation|audio|realtime|vision-preview|reasoner|deepseek-r1|\br1\b|thinking|thought|\bo1(?:[-_]|$)|\bo3(?:[-_]|$)|\bo4(?:[-_]|$)|(?:^|[-_])(?:pro|max|ultra|opus|astra|sol)(?:[-_]|$)/i;
        const fastCandidates = models.filter((m) => !EXCLUDE_RE.test(m));
        const pool = fastCandidates.length > 0 ? fastCandidates : models;

        function scoreModel(id) {
            const raw = String(id || '');
            const noDate = raw.replace(/-(?:20\d{2}(?:-?\d{2}){2}|\d{4}|\d{8})(?=$|-)/g, '');
            const hasDate = noDate !== raw;

            let ver = 0;
            const headMatch = noDate.match(/^(?:gpt|gemini|deepseek-v?|qwen|glm|claude(?:-haiku|-sonnet)?|llama|mistral|doubao)[-_]?v?(\d+(?:\.\d+)?)/i);
            if (headMatch) {
                const n = parseFloat(headMatch[1]);
                if (Number.isFinite(n) && n < 20) ver = n;
            } else {
                const numMatches = noDate.matchAll(/(?:^|[-_v])(\d+(?:\.\d+)?)(?=$|[-_])/gi);
                for (const m of numMatches) {
                    const n = parseFloat(m[1]);
                    if (Number.isFinite(n) && n < 20 && n > ver) ver = n;
                }
            }

            let tierBonus = 0;
            if (/(?:^|[-_])(?:flash-latest|flash-lite|flash|nano|luna|hydrogen)(?:$|[-_])/i.test(noDate)) {
                tierBonus = 40;
            } else if (/(?:^|[-_])(?:mini|terra|lite|haiku|turbo|air|fast|swift)(?:$|[-_])/i.test(noDate)) {
                tierBonus = 30;
            } else if (/(?:^|[-_])(?:chat|plus)(?:$|[-_])/i.test(noDate)) {
                tierBonus = 15;
            }

            const latestBonus = /-latest$/i.test(noDate) ? 50 : 0;
            const datePenalty = hasDate ? -5 : 0;
            return ver * 10 + tierBonus + latestBonus + datePenalty;
        }

        let best = pool[0];
        let bestScore = scoreModel(best);
        for (let i = 1; i < pool.length; i++) {
            const cur = pool[i];
            const s = scoreModel(cur);
            if (s > bestScore || (s === bestScore && cur.length < best.length)) {
                best = cur;
                bestScore = s;
            }
        }
        return best;
    }

    function chunkTextsByLimit(texts, maxItems, maxChars) {
        const chunks = [];
        let idx = 0;
        while (idx < texts.length) {
            const chunk = [];
            let charSum = 0;
            while (idx < texts.length && chunk.length < maxItems) {
                const t = texts[idx];
                if (chunk.length > 0 && charSum + t.length > maxChars) break;
                chunk.push(t);
                charSum += t.length;
                idx++;
            }
            chunks.push(chunk);
        }
        return chunks;
    }

    async function callOpenAiCompatSingleBatch(texts, cfg, isOllama) {
        const endpoint = resolveOpenAiEndpoint(isOllama ? cfg.ollamaBaseUrl : cfg.openaiBaseUrl, isOllama);
        const model = isOllama ? cfg.ollamaModel : cfg.openaiModel;
        const apiKey = isOllama ? '' : cfg.openaiApiKey;

        if (!isOllama && !apiKey) {
            throw createProviderError('MISSING_KEY', '未配置 OpenAI 兼容接口的 API Key，请在设置中填写。');
        }
        if (!isOllama && !model) {
            throw createProviderError('MISSING_MODEL', '请先在「应用设置 → 插件翻译」点击「测试连接并获取模型」选择可用模型。');
        }
        if (!/^https?:\/\//i.test(endpoint)) {
            throw createProviderError('INVALID_CONFIG', 'Base URL 格式无效，必须以 http:// 或 https:// 开头。');
        }

        const headers = { 'Content-Type': 'application/json' };
        if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

        const res = await fetchWithTimeout(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
                model,
                temperature: 0.1,
                messages: [
                    { role: 'system', content: 'Translate English software UI/docs into natural Simplified Chinese. Output ONLY a raw JSON array of strings matching input length. No markdown fences, no reasoning, no extra text.' },
                    { role: 'user', content: buildLlmPrompt(texts) },
                ],
            }),
        }, LLM_TIMEOUT_MS);

        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            throw createProviderError('API_ERROR', `接口返回 ${res.status}: ${errBody.slice(0, 180) || res.statusText}`);
        }
        const data = await res.json();
        const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        const arr = parseLlmJsonArray(content, texts.length);
        if (!arr) {
            if (texts.length > 1) {
                const mid = Math.ceil(texts.length / 2);
                const leftSlice = texts.slice(0, mid);
                const rightSlice = texts.slice(mid);
                if (isOllama) {
                    const left = await callOpenAiCompatSingleBatch(leftSlice, cfg, isOllama);
                    const right = await callOpenAiCompatSingleBatch(rightSlice, cfg, isOllama);
                    return left.concat(right);
                }
                const [left, right] = await Promise.all([
                    callOpenAiCompatSingleBatch(leftSlice, cfg, isOllama),
                    callOpenAiCompatSingleBatch(rightSlice, cfg, isOllama),
                ]);
                return left.concat(right);
            }
            throw createProviderError('PARSE_ERROR', '模型返回内容无法解析为预期 JSON 数组');
        }
        return arr;
    }

    async function translateBatchOpenAiCompat(texts, cfg, isOllama) {
        if (texts.length === 0) return [];
        const chunks = chunkTextsByLimit(texts, 5, 1200);
        const batchResults = await runWithConcurrency(chunks, isOllama ? 1 : 3, (chunk) =>
            callOpenAiCompatSingleBatch(chunk, cfg, isOllama)
        );
        const results = [];
        for (const items of batchResults) {
            for (const item of items) results.push(item);
        }
        return results;
    }

    async function callGeminiSingleBatch(texts, cfg) {
        if (!cfg.geminiApiKey) {
            throw createProviderError('MISSING_KEY', '未配置 Google Gemini API Key，请在设置中填写。');
        }
        const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.geminiModel)}:generateContent?key=${encodeURIComponent(cfg.geminiApiKey)}`;
        const res = await fetchWithTimeout(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ role: 'user', parts: [{ text: buildLlmPrompt(texts) }] }],
                generationConfig: {
                    temperature: 0.1,
                    responseMimeType: 'application/json',
                },
            }),
        }, LLM_TIMEOUT_MS);

        if (!res.ok) {
            const errBody = await res.text().catch(() => '');
            throw createProviderError('API_ERROR', `Gemini 返回 ${res.status}: ${errBody.slice(0, 180) || res.statusText}`);
        }
        const data = await res.json();
        const parts = data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts;
        const content = Array.isArray(parts) ? parts.map((p) => p.text || '').join('') : '';
        const arr = parseLlmJsonArray(content, texts.length);
        if (!arr) {
            if (texts.length > 1) {
                const mid = Math.ceil(texts.length / 2);
                const [left, right] = await Promise.all([
                    callGeminiSingleBatch(texts.slice(0, mid), cfg),
                    callGeminiSingleBatch(texts.slice(mid), cfg),
                ]);
                return left.concat(right);
            }
            throw createProviderError('PARSE_ERROR', 'Gemini 返回内容无法解析为预期 JSON 数组');
        }
        return arr;
    }

    async function translateBatchGemini(texts, cfg) {
        if (texts.length === 0) return [];
        const chunks = chunkTextsByLimit(texts, 5, 1200);
        const batchResults = await runWithConcurrency(chunks, 3, (chunk) =>
            callGeminiSingleBatch(chunk, cfg)
        );
        const results = [];
        for (const items of batchResults) {
            for (const item of items) results.push(item);
        }
        return results;
    }

    async function dispatchTranslate(texts, cfg) {
        if (cfg.provider === 'openai') {
            return { items: await translateBatchOpenAiCompat(texts, cfg, false), providerUsed: `openai (${cfg.openaiModel})` };
        }
        if (cfg.provider === 'ollama') {
            return { items: await translateBatchOpenAiCompat(texts, cfg, true), providerUsed: `ollama (${cfg.ollamaModel})` };
        }
        if (cfg.provider === 'gemini') {
            return { items: await translateBatchGemini(texts, cfg), providerUsed: `gemini (${cfg.geminiModel})` };
        }

        // auto: 免费多源降级链（Google 免费端点 -> MyMemory 公共 API）
        try {
            const items = await translateBatchGoogleFree(texts);
            return { items, providerUsed: 'google-free' };
        } catch {
            try {
                const items = await translateBatchMyMemory(texts, cfg.myMemoryEmail);
                return { items, providerUsed: 'mymemory' };
            } catch {
                throw createProviderError(
                    'FREE_LIMITED',
                    '免费公共接口受当前网络/配额限制，请点击 ⚙ 配置 Gemini / DeepSeek / OpenAI / Ollama 接口。'
                );
            }
        }
    }

    // -------------------------------------------------------------------------
    // 3. IPC 路由注册
    // -------------------------------------------------------------------------

    function isAuthorizedEvent(event) {
        const senderUrl = event && event.senderFrame ? event.senderFrame.url : '';
        return LOCAL_ORIGIN_RE.test(senderUrl);
    }

    ipcMain.handle('ag-tr:config-get', async (event) => {
        if (!isAuthorizedEvent(event)) return { ok: false, error: 'Unauthorized origin' };
        const cfg = ensureConfigLoaded();
        return { ok: true, config: toPublicConfig(cfg), cacheSize: cacheMap.size };
    });

    ipcMain.handle('ag-tr:config-set', async (event, nextConfig) => {
        if (!isAuthorizedEvent(event)) return { ok: false, error: 'Unauthorized origin' };
        const baseCfg = ensureConfigLoaded();
        const merged = mergeIncomingConfig(baseCfg, nextConfig);
        currentConfig = saveConfig(merged, {
            clearOpenaiApiKey: Boolean(nextConfig && nextConfig.clearOpenaiApiKey),
            clearGeminiApiKey: Boolean(nextConfig && nextConfig.clearGeminiApiKey),
        });
        return { ok: true, config: toPublicConfig(currentConfig), cacheSize: cacheMap.size };
    });

    ipcMain.handle('ag-tr:cache-clear', async (event) => {
        if (!isAuthorizedEvent(event)) return { ok: false, error: 'Unauthorized origin' };
        cacheMap.clear();
        cacheDirty = true;
        flushCacheSync();
        return { ok: true, cacheSize: 0 };
    });

    ipcMain.handle('ag-tr:test', async (event, draftConfig) => {
        if (!isAuthorizedEvent(event)) return { ok: false, error: 'Unauthorized origin' };
        const cfg = mergeIncomingConfig(ensureConfigLoaded(), draftConfig);
        const start = Date.now();
        let fetchedModels = null;
        let selectedModel = cfg.openaiModel;
        try {
            if (cfg.provider === 'openai') {
                fetchedModels = await fetchOpenAiModels(cfg);
                if (!selectedModel || !fetchedModels.includes(selectedModel)) {
                    selectedModel = pickPreferredFastModel(fetchedModels);
                }
                cfg.openaiModel = selectedModel;
                cfg.openaiModels = fetchedModels;
            }
            const res = await dispatchTranslate(['Manage your workflow with AI plugins.'], cfg);
            return {
                ok: true,
                sample: res.items[0] || '',
                providerUsed: res.providerUsed,
                models: fetchedModels || undefined,
                selectedModel: fetchedModels ? selectedModel : undefined,
                latencyMs: Date.now() - start,
            };
        } catch (err) {
            return {
                ok: false,
                errorCode: err && err.code ? err.code : 'TEST_FAILED',
                error: err && err.message ? err.message : '连接测试失败',
                models: fetchedModels || undefined,
                selectedModel: fetchedModels ? selectedModel : undefined,
                latencyMs: Date.now() - start,
            };
        }
    });

    async function translateTextsWithCache(rawTexts, force, cacheOnly = false) {
        if (!Array.isArray(rawTexts) || rawTexts.length === 0) {
            return { ok: true, translations: [], providerUsed: 'cache', cacheHits: 0, cacheMisses: 0, cacheSize: cacheMap.size };
        }
        const activeCfg = ensureConfigLoaded();
        const texts = rawTexts.slice(0, MAX_IPC_TEXTS).map((t) => (typeof t === 'string' ? t : String(t ?? '')));
        const scope = getProviderScope(activeCfg);
        const out = new Array(texts.length);
        const missIndices = [];
        const missTexts = [];
        let cacheHits = 0;

        for (let i = 0; i < texts.length; i++) {
            const src = texts[i];
            if (!src.trim()) {
                out[i] = src;
                continue;
            }
            const k = makeCacheKey(scope, src);
            const hit = !force ? cacheMap.get(k) : null;
            if (hit && typeof hit.text === 'string' && hit.text) {
                out[i] = hit.text;
                hit.ts = Date.now();
                cacheHits++;
            } else {
                missIndices.push(i);
                missTexts.push(src);
            }
        }

        if (missTexts.length === 0) {
            return { ok: true, translations: out, providerUsed: 'cache', cacheHits, cacheMisses: 0, cacheSize: cacheMap.size };
        }

        if (cacheOnly) {
            for (let j = 0; j < missIndices.length; j++) {
                out[missIndices[j]] = '';
            }
            return {
                ok: true,
                translations: out,
                providerUsed: 'cache',
                cacheHits,
                cacheMisses: missTexts.length,
                cacheSize: cacheMap.size,
            };
        }

        try {
            const res = await dispatchTranslate(missTexts, activeCfg);
            const now = Date.now();
            for (let j = 0; j < missIndices.length; j++) {
                const targetIdx = missIndices[j];
                const translated = res.items[j] || '';
                out[targetIdx] = translated;
                if (translated) {
                    const k = makeCacheKey(scope, missTexts[j]);
                    cacheMap.set(k, { text: translated, ts: now });
                }
            }
            pruneCacheIfNeeded();
            scheduleCacheFlush();
            return {
                ok: true,
                translations: out,
                providerUsed: res.providerUsed,
                cacheHits,
                cacheMisses: 0,
                cacheSize: cacheMap.size,
            };
        } catch (err) {
            return {
                ok: false,
                errorCode: err && err.code ? err.code : 'TRANSLATE_ERROR',
                error: err && err.message ? err.message : '翻译请求失败',
                cacheHits,
                cacheSize: cacheMap.size,
            };
        }
    }

    const SCF_ORIGIN_RE = /^https:\/\/(?:[a-z0-9-]+\.)*scf\.usercontent\.goog(?:\/|$)/i;
    const SCF_BLOB_RE = /^blob:https:\/\/(?:[a-z0-9-]+\.)*scf\.usercontent\.goog(?:\/|$)/i;

    function sanitizeOriginForDiag(rawUrl) {
        if (typeof rawUrl !== 'string' || !rawUrl) return 'empty';
        if (rawUrl.startsWith('about:')) return rawUrl.slice(0, 24);
        if (rawUrl.startsWith('blob:')) {
            try {
                const inner = new URL(rawUrl.slice(5));
                return `blob:${inner.protocol}//${inner.host}`;
            } catch {
                return 'blob:opaque';
            }
        }
        try {
            const u = new URL(rawUrl);
            return `${u.protocol}//${u.host}`;
        } catch {
            return 'unknown';
        }
    }

    function collectSubframes(rootFrame) {
        const out = [];
        const seen = new Set();
        function visit(frame, parentUrl) {
            if (!frame || seen.has(frame)) return;
            seen.add(frame);
            const fu = typeof frame.url === 'string' ? frame.url : '';
            if (frame !== rootFrame && !frame.isDestroyed?.() && !frame.detached) {
                out.push({ frame, url: fu, parentUrl });
            }
            const children = Array.isArray(frame.framesInSubtree)
                ? frame.framesInSubtree
                : (Array.isArray(frame.frames) ? frame.frames : []);
            for (const child of children) {
                if (child && child !== frame) {
                    visit(child, fu || parentUrl);
                }
            }
        }
        visit(rootFrame, '');
        return out;
    }

    function isAllowedAppFrameUrl(url, isWebviewChild, expectedSrc, parentUrl) {
        if (typeof url !== 'string' || !url) return false;
        if (url.startsWith('agy-mcp-app://a-')) return true;
        if (url.startsWith('plugin://')) return true;
        if (SCF_ORIGIN_RE.test(url) || SCF_BLOB_RE.test(url)) return true;
        if (typeof expectedSrc === 'string' && expectedSrc.startsWith('blob:') && url.startsWith('blob:')) return true;
        if (!isWebviewChild && (url === 'about:srcdoc' || url === 'about:blank')) {
            if (!expectedSrc || expectedSrc === 'about:srcdoc' || expectedSrc === 'about:blank') return true;
            if (SCF_ORIGIN_RE.test(expectedSrc)) return true;
            if (typeof parentUrl === 'string' && SCF_ORIGIN_RE.test(parentUrl)) return true;
        }
        return false;
    }

    function findTargetAppFrame(senderWebContents, frameSrc) {
        if (!senderWebContents || senderWebContents.isDestroyed()) return { frame: null, diag: 'sender-destroyed' };
        const expectedSrc = typeof frameSrc === 'string' ? frameSrc.trim() : '';
        if (expectedSrc && /^https?:\/\//i.test(expectedSrc) && !SCF_ORIGIN_RE.test(expectedSrc)) {
            return { frame: null, diag: `blocked:${sanitizeOriginForDiag(expectedSrc)}` };
        }

        let expectedOrigin = '';
        if (SCF_ORIGIN_RE.test(expectedSrc)) {
            try { expectedOrigin = new URL(expectedSrc).origin; } catch {}
        }

        const viewSegMatch = expectedSrc.match(/\/v\/([^/]+)\//);
        const viewSeg = viewSegMatch ? `/v/${viewSegMatch[1]}/` : '';
        const seenDiag = [];

        // 1. 优先检索挂载在当前 Hub 下的 <webview> guest（如 agy-mcp-app://h-<id>/ -> 嵌套子帧 a-<id>/）
        try {
            const allWc = webContents.getAllWebContents();
            const guests = allWc.filter((wc) => wc && wc !== senderWebContents && !wc.isDestroyed() && wc.hostWebContents === senderWebContents);
            guests.sort((a, b) => {
                const au = typeof a.getURL === 'function' ? a.getURL() : '';
                const bu = typeof b.getURL === 'function' ? b.getURL() : '';
                const aScore = expectedSrc && (au === expectedSrc || au.startsWith(expectedSrc)) ? 1 : 0;
                const bScore = expectedSrc && (bu === expectedSrc || bu.startsWith(expectedSrc)) ? 1 : 0;
                return bScore - aScore;
            });
            for (const guest of guests) {
                const mainF = guest.mainFrame;
                if (!mainF) continue;
                const subs = collectSubframes(mainF);
                let fallback = null;
                for (const item of subs) {
                    const fu = item.url;
                    if (seenDiag.length < 6) seenDiag.push(`g:${sanitizeOriginForDiag(fu)}`);
                    if (!isAllowedAppFrameUrl(fu, true, expectedSrc, item.parentUrl)) continue;
                    if (viewSeg && fu.includes(viewSeg)) return { frame: item.frame, diag: '' };
                    if (!fallback) fallback = item.frame;
                }
                if (fallback) return { frame: fallback, diag: '' };
            }
        } catch {}

        // 2. 回退检索当前 Hub 主框架下的沙箱子帧（如 SafeContentFrame / scf.usercontent.goog / plugin://）
        try {
            const mainF = senderWebContents.mainFrame;
            if (mainF) {
                const subs = collectSubframes(mainF);
                let fallback = null;
                for (const item of subs) {
                    const fu = item.url;
                    if (seenDiag.length < 6) seenDiag.push(`h:${sanitizeOriginForDiag(fu)}`);
                    if (!isAllowedAppFrameUrl(fu, false, expectedSrc, item.parentUrl)) continue;
                    if (expectedSrc.startsWith('plugin://') && (fu === expectedSrc || fu.startsWith(expectedSrc))) {
                        return { frame: item.frame, diag: '' };
                    }
                    if (expectedOrigin && (fu === expectedSrc || fu.startsWith(expectedOrigin) || fu.startsWith(`blob:${expectedOrigin}`))) {
                        return { frame: item.frame, diag: '' };
                    }
                    if (!fallback) fallback = item.frame;
                }
                if (fallback) return { frame: fallback, diag: '' };
            }
        } catch {}

        // 3. 若预期来源为 scf.usercontent.goog 或 agy-mcp-app://，检索所有活跃 WebContents
        if (expectedOrigin || expectedSrc.startsWith('agy-mcp-app://')) {
            try {
                const allWc = webContents.getAllWebContents();
                for (const wc of allWc) {
                    if (!wc || wc === senderWebContents || wc.isDestroyed()) continue;
                    const mainF = wc.mainFrame;
                    if (!mainF) continue;
                    const subs = collectSubframes(mainF);
                    for (const item of subs) {
                        const fu = item.url;
                        if (seenDiag.length < 6) seenDiag.push(`w:${sanitizeOriginForDiag(fu)}`);
                        if (expectedOrigin && (fu === expectedSrc || fu.startsWith(expectedOrigin) || fu.startsWith(`blob:${expectedOrigin}`))) {
                            return { frame: item.frame, diag: '' };
                        }
                        if (viewSeg && fu.startsWith('agy-mcp-app://a-') && fu.includes(viewSeg)) {
                            return { frame: item.frame, diag: '' };
                        }
                    }
                }
            } catch {}
        }

        const diag = `exp=${sanitizeOriginForDiag(expectedSrc)};seen=${seenDiag.join(',') || 'none'}`;
        return { frame: null, diag };
    }

    function buildAppFrameExtractScript(force) {
        const fn = function (forceFlag) {
            try {
                if (!document || !document.body) return { items: [], existingCount: 0 };
                const STYLE_ID = 'ag-tr-app-frame-style';
                if (!document.getElementById(STYLE_ID)) {
                    const style = document.createElement('style');
                    style.id = STYLE_ID;
                    style.textContent =
                        '.ag-tr-bilingual{display:block;margin-top:3px;font-size:0.93em;line-height:1.5;opacity:0.92;white-space:normal;}' +
                        '.ag-tr-inline-el>.ag-tr-bilingual{display:inline;margin-top:0;margin-left:6px;}' +
                        '.ag-tr-orig-only>.ag-tr-bilingual{display:none !important;}' +
                        '.ag-tr-hide-orig{font-size:0 !important;line-height:0 !important;}' +
                        '.ag-tr-hide-orig>*:not(.ag-tr-bilingual):not(svg){display:none !important;}' +
                        '.ag-tr-hide-orig>.ag-tr-bilingual{display:block !important;margin-top:0 !important;font-size:var(--ag-tr-fs,13px) !important;line-height:1.5 !important;opacity:1 !important;}' +
                        '.ag-tr-hide-orig.ag-tr-inline-el>.ag-tr-bilingual{display:inline !important;margin-left:0 !important;}';
                    (document.head || document.documentElement).appendChild(style);
                }

                if (!window.__agTrAppObserverInstalled && typeof MutationObserver === 'function') {
                    window.__agTrAppObserverInstalled = true;
                    window.__agTrAppDirty = false;
                    const appObs = new MutationObserver((muts) => {
                        for (const m of muts) {
                            const t = m.target;
                            if (t && t.nodeType === 1) {
                                if (t.id === STYLE_ID || (t.closest && t.closest('.ag-tr-bilingual,[data-ag-localization-skip]'))) {
                                    continue;
                                }
                            }
                            window.__agTrAppDirty = true;
                            return;
                        }
                    });
                    appObs.observe(document.body, { childList: true, subtree: true, characterData: true });
                }
                window.__agTrAppDirty = false;

                window.__agTrAppNextId = window.__agTrAppNextId || 0;
                const LEAF_CHILD_SEL = 'h1,h2,h3,h4,h5,h6,p,li,div,ul,ol,table,section,article,header,footer,nav,form,button,a';
                const SKIP_ANCESTOR_SEL = 'pre,code,kbd,samp,script,style,svg,input,textarea,select,option,optgroup,datalist,[role="combobox"],[role="listbox"],[role="option"],[role="menu"],[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[aria-haspopup="listbox"],[aria-haspopup="menu"],[aria-haspopup="true"],[data-slot="select-trigger"],[data-radix-select-trigger],.ag-tr-bilingual,[data-ag-localization-skip]';
                const candidates = document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,label,button,a,td,th,dt,dd,figcaption,summary,span,div');
                const items = [];
                let existingCount = 0;

                for (const el of candidates) {
                    if (items.length >= 120) break;
                    if (!el || !el.isConnected) continue;
                    if (el.closest(SKIP_ANCESTOR_SEL)) continue;
                    if (el.querySelector(LEAF_CHILD_SEL)) continue;
                    const rect = el.getBoundingClientRect();
                    if (rect.width <= 0 || rect.height <= 0) continue;

                    let raw = '';
                    for (const node of el.childNodes) {
                        if (node.nodeType === 3) {
                            raw += node.nodeValue || '';
                        } else if (node.nodeType === 1 && !node.classList.contains('ag-tr-bilingual') && !node.hasAttribute('data-ag-localization-skip') && node.tagName !== 'SVG') {
                            raw += node.textContent || '';
                        }
                    }
                    const trimmed = raw.replace(/\s+/g, ' ').trim();
                    if (trimmed.length < 3) continue;
                    const ascii = (trimmed.match(/[A-Za-z]/g) || []).length;
                    if (ascii < 2) continue;
                    const cjk = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
                    if (cjk > 0 && cjk / Math.max(1, trimmed.length) > 0.35) continue;
                    if (/^https?:\/\/\S+$/i.test(trimmed)) continue;
                    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(trimmed)) continue;
                    if (/^[a-z0-9]+(?:[-_][a-z0-9]+)+$/i.test(trimmed) && /\d/.test(trimmed)) continue;
                    if (/^[./~\\]?[\w.-]+(?:\/[\w.-]+)+$/i.test(trimmed)) continue;
                    if (/^v?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?$/i.test(trimmed)) continue;

                    const hasSpan = Boolean(el.querySelector(':scope > .ag-tr-bilingual'));
                    if (!forceFlag && el.dataset.agTrId && el.dataset.agTrSrc === trimmed && hasSpan) {
                        existingCount++;
                        continue;
                    }
                    if (!el.dataset.agTrId) {
                        el.dataset.agTrId = String(++window.__agTrAppNextId);
                    }
                    el.dataset.agTrSrc = trimmed;
                    items.push({ id: el.dataset.agTrId, text: trimmed });
                }
                return { items, existingCount };
            } catch {
                return { items: [], existingCount: 0 };
            }
        };
        return `(${fn.toString()})(${JSON.stringify(Boolean(force))})`;
    }

    function buildAppFrameApplyScript(entries, mode) {
        const fn = function (list, viewMode) {
            try {
                let applied = 0;
                const INLINE_TAGS = { BUTTON: 1, A: 1, SPAN: 1, LABEL: 1 };
                for (const item of list) {
                    if (!item || !item.id || typeof item.zh !== 'string' || !item.zh.trim()) continue;
                    const el = document.querySelector(`[data-ag-tr-id="${item.id}"]`);
                    if (!el) continue;
                    let span = el.querySelector(':scope > .ag-tr-bilingual');
                    if (!span) {
                        span = document.createElement('span');
                        span.className = 'ag-tr-bilingual';
                        span.setAttribute('data-ag-localization-skip', 'true');
                        el.appendChild(span);
                    }
                    span.textContent = item.zh;
                    if (INLINE_TAGS[el.tagName]) {
                        el.classList.add('ag-tr-inline-el');
                    }
                    applied++;
                }

                const allEls = document.querySelectorAll('[data-ag-tr-id]');
                let total = 0;
                for (const el of allEls) {
                    if (!el.querySelector(':scope > .ag-tr-bilingual')) continue;
                    total++;
                    if (viewMode === 'chinese') {
                        if (!el.style.getPropertyValue('--ag-tr-fs')) {
                            try {
                                const fs = getComputedStyle(el).fontSize;
                                if (fs && fs !== '0px') el.style.setProperty('--ag-tr-fs', fs);
                            } catch {}
                        }
                        el.classList.remove('ag-tr-orig-only');
                        el.classList.add('ag-tr-hide-orig');
                    } else if (viewMode === 'original') {
                        el.classList.remove('ag-tr-hide-orig');
                        el.classList.add('ag-tr-orig-only');
                    } else {
                        el.classList.remove('ag-tr-hide-orig');
                        el.classList.remove('ag-tr-orig-only');
                    }
                }
                return { applied, total };
            } catch {
                return { applied: 0, total: 0 };
            }
        };
        return `(${fn.toString()})(${JSON.stringify(Array.isArray(entries) ? entries : [])}, ${JSON.stringify(mode || 'chinese')})`;
    }

    ipcMain.handle('ag-tr:translate', async (event, payload) => {
        if (!isAuthorizedEvent(event)) return { ok: false, error: 'Unauthorized origin' };
        const req = payload && typeof payload === 'object' ? payload : {};
        const rawTexts = Array.isArray(req.texts) ? req.texts : [];
        return translateTextsWithCache(rawTexts, Boolean(req.force), Boolean(req.cacheOnly));
    });

    ipcMain.handle('ag-tr:translate-app-frame', async (event, payload) => {
        if (!isAuthorizedEvent(event)) return { ok: false, error: 'Unauthorized origin' };
        const req = payload && typeof payload === 'object' ? payload : {};
        const autoSync = Boolean(req.autoSync);
        const cacheOnly = Boolean(req.cacheOnly);
        const { frame, diag } = findTargetAppFrame(event.sender, req.src);
        if (!frame) {
            if (autoSync || cacheOnly) {
                return { ok: true, skipped: true, hasRendered: false, cacheSize: cacheMap.size };
            }
            return { ok: false, error: `未检测到可翻译的隔离应用框架（仅支持本地/沙箱 MCP 应用）。[${diag}]` };
        }
        try {
            if (autoSync) {
                const probe = await frame.executeJavaScript('(() => ({ installed: Boolean(window.__agTrAppObserverInstalled), dirty: Boolean(window.__agTrAppDirty) }))()', false);
                if (probe && probe.installed && !probe.dirty) {
                    return { ok: true, skipped: true, cacheSize: cacheMap.size };
                }
            }
            const extracted = await frame.executeJavaScript(buildAppFrameExtractScript(Boolean(req.force)), false);
            const items = extracted && Array.isArray(extracted.items) ? extracted.items : [];
            const existingCount = extracted && typeof extracted.existingCount === 'number' ? extracted.existingCount : 0;
            if (items.length === 0 && existingCount === 0) {
                return {
                    ok: true,
                    translatedCount: 0,
                    existingCount: 0,
                    hasRendered: false,
                    cacheSize: cacheMap.size,
                };
            }
            const entries = [];
            let lastCacheSize = cacheMap.size;

            for (let i = 0; i < items.length; i += 20) {
                const slice = items.slice(i, i + 20);
                const res = await translateTextsWithCache(slice.map((it) => it.text), Boolean(req.force), cacheOnly);
                if (!res || !res.ok) {
                    return {
                        ok: false,
                        errorCode: res && res.errorCode ? res.errorCode : 'TRANSLATE_ERROR',
                        error: (res && res.error) || '翻译请求失败',
                        cacheSize: res && typeof res.cacheSize === 'number' ? res.cacheSize : cacheMap.size,
                    };
                }
                const translations = Array.isArray(res.translations) ? res.translations : [];
                for (let j = 0; j < slice.length; j++) {
                    if (typeof translations[j] === 'string' && translations[j].trim()) {
                        entries.push({ id: slice[j].id, zh: translations[j] });
                    }
                }
                if (typeof res.cacheSize === 'number') lastCacheSize = res.cacheSize;
            }

            if (cacheOnly && entries.length === 0 && existingCount === 0) {
                return {
                    ok: true,
                    translatedCount: 0,
                    existingCount: 0,
                    hasRendered: false,
                    cacheSize: lastCacheSize,
                };
            }

            const mode = req.mode === 'bilingual' || req.mode === 'original' ? req.mode : 'chinese';
            const applyRes = await frame.executeJavaScript(buildAppFrameApplyScript(entries, mode), false);
            const total = applyRes && typeof applyRes.total === 'number' ? applyRes.total : entries.length + existingCount;
            return {
                ok: true,
                translatedCount: entries.length,
                existingCount,
                hasRendered: total > 0,
                cacheSize: lastCacheSize,
            };
        } catch (err) {
            return {
                ok: false,
                error: err && err.message ? err.message : '应用框架翻译失败',
            };
        }
    });

    ipcMain.handle('ag-tr:set-app-frame-mode', async (event, payload) => {
        if (!isAuthorizedEvent(event)) return { ok: false, error: 'Unauthorized origin' };
        const req = payload && typeof payload === 'object' ? payload : {};
        const { frame } = findTargetAppFrame(event.sender, req.src);
        if (!frame) return { ok: false, error: 'No matching app frame' };
        try {
            const mode = req.mode === 'bilingual' || req.mode === 'original' ? req.mode : 'chinese';
            await frame.executeJavaScript(buildAppFrameApplyScript([], mode), false);
            return { ok: true };
        } catch (err) {
            return { ok: false, error: err && err.message ? err.message : '切换视图模式失败' };
        }
    });

    // -------------------------------------------------------------------------
    // 4. 渲染层注入脚本（右侧可拖动吸附胶囊 + 原生设置页融合 + 块级双语渲染）
    // -------------------------------------------------------------------------

    function rendererBootstrap() {
        if (!window.__agTrBridge || window.__agPluginTranslatorUiLoaded) return;
        window.__agPluginTranslatorUiLoaded = true;

        const STYLE_ID = 'ag-plugin-tr-style';
        const TOOLBAR_HOST_ID = 'ag-plugin-tr-toolbar';
        const NAV_WRAP_ID = 'ag-tr-settings-nav-wrap';
        const NAV_BTN_ID = 'ag-tr-settings-nav-btn';
        const SETTINGS_PANEL_ID = 'ag-tr-settings-panel';
        const DROPDOWN_PORTAL_ID = 'ag-tr-dropdown-portal';
        const NAV_ACTIVE_CLASS = 'ag-tr-settings-nav-active';
        const PANE_ACTIVE_CLASS = 'ag-tr-settings-pane-active';
        const POS_STORAGE_KEY = 'ag_plugin_tr_pos';

        const BILINGUAL_CLASS = 'ag-tr-bilingual';
        const HIDE_ORIG_CLASS = 'ag-tr-hide-orig';
        const ORIG_ONLY_CLASS = 'ag-tr-orig-only';
        const ROW_DESC_CLASS = 'ag-tr-row-desc';
        const BLOCK_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'LI', 'BLOCKQUOTE', 'TD', 'TH']);
        const SKIP_TAGS = new Set(['PRE', 'CODE', 'KBD', 'SAMP', 'SVG', 'PATH', 'SCRIPT', 'STYLE', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'IMG']);
        const INLINE_PROTECT_TAGS = new Set(['CODE', 'KBD', 'A']);

        const SAFE_TOP = 64;
        const SAFE_BOTTOM = 48;
        const SAFE_SIDE = 12;
        const SNAP_THRESHOLD = 32;

        const PRESETS = {
            deepseek: {
                provider: 'openai',
                openaiBaseUrl: 'https://api.deepseek.com/v1',
            },
            qwen: {
                provider: 'openai',
                openaiBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
            },
            openai_custom: {
                provider: 'openai',
            },
            gemini: {
                provider: 'gemini',
                geminiModel: 'gemini-flash-latest',
            },
            ollama: {
                provider: 'ollama',
                ollamaBaseUrl: 'http://127.0.0.1:11434',
                ollamaModel: 'qwen3:8b',
            },
        };
        const BUILTIN_OPENAI_URLS = new Set([PRESETS.deepseek.openaiBaseUrl, PRESETS.qwen.openaiBaseUrl]);

        let cachedConfig = {
            provider: 'auto',
            displayMode: 'chinese',
            openaiBaseUrl: 'https://api.deepseek.com/v1',
            openaiApiKey: '',
            hasOpenaiApiKey: false,
            openaiApiKeyMasked: '',
            openaiModel: '',
            openaiModels: [],
            geminiApiKey: '',
            hasGeminiApiKey: false,
            geminiApiKeyMasked: '',
            geminiModel: 'gemini-flash-latest',
            ollamaBaseUrl: 'http://127.0.0.1:11434',
            ollamaModel: 'qwen3:8b',
            myMemoryEmail: '',
            keyStorage: 'file-0600',
            configPath: '',
        };
        let cachedSize = 0;

        // 每个详情容器的运行态（随组件卸载自动 GC）
        const panelStateMap = new WeakMap();
        const blockRecordMap = new WeakMap(); // blockEl -> { srcText, tokens, spanEl }

        let activePanel = null;
        let currentTabLabelledBy = '';
        let globalGeneration = 0;
        let activeErrorText = '';
        let activeErrorNeedsConfig = false;
        let lastToolbarSig = '';
        let syncTimer = null;
        let rafAlignId = null;

        let toolbarHost = null;
        let toolbarRoot = null;
        let toolbarPos = loadSavedToolbarPos();
        let isDraggingToolbar = false;
        let suppressNextClick = false;

        // 原生设置页状态
        let settingsPanelActive = false;
        let pendingOpenSettingsUntil = 0;
        let pendingOpenPollTimer = null;
        let settingsDraft = null;
        let settingsStatusText = '';
        let settingsStatusType = '';
        let showApiKeyPlain = false;
        let openaiConnectionVerified = false;
        let activeDropdown = null;
        let cachedDarkTheme = true;
        let lastThemeCheckAt = 0;
        const wiredContainers = new WeakSet();
        const wiredAppFrames = new WeakSet();
        let appSyncTimer = null;
        let appSyncInFlight = false;
        let panelMutated = false;

        function loadSavedToolbarPos() {
            try {
                const raw = localStorage.getItem(POS_STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') {
                        return {
                            dockedRight: parsed.dockedRight !== false,
                            topPx: Number.isFinite(Number(parsed.topPx)) ? Number(parsed.topPx) : null,
                            leftPx: Number.isFinite(Number(parsed.leftPx)) ? Number(parsed.leftPx) : null,
                        };
                    }
                }
            } catch {}
            return { dockedRight: true, topPx: null, leftPx: null };
        }

        function saveToolbarPos(pos) {
            try {
                localStorage.setItem(POS_STORAGE_KEY, JSON.stringify(pos));
            } catch {}
        }

        function ensurePageStyle() {
            if (document.getElementById(STYLE_ID)) return;
            const style = document.createElement('style');
            style.id = STYLE_ID;
            style.textContent = `
                .${BILINGUAL_CLASS} {
                    display: block;
                    margin-top: 4px;
                    padding-left: 8px;
                    border-left: 2px solid rgba(128, 128, 128, 0.35);
                    font-size: 0.94em;
                    line-height: 1.55;
                    opacity: 0.92;
                    word-break: break-word;
                }
                .${ORIG_ONLY_CLASS} > .${BILINGUAL_CLASS} {
                    display: none !important;
                }
                .${HIDE_ORIG_CLASS} {
                    font-size: 0 !important;
                    line-height: 0 !important;
                }
                .${HIDE_ORIG_CLASS} > *:not(.${BILINGUAL_CLASS}) {
                    display: none !important;
                }
                .${HIDE_ORIG_CLASS} > .${BILINGUAL_CLASS} {
                    font-size: var(--ag-tr-fs, 13px) !important;
                    line-height: 1.55 !important;
                    margin-top: 0 !important;
                    padding-left: 0 !important;
                    border-left: none !important;
                    opacity: 1 !important;
                }
                .${HIDE_ORIG_CLASS}.${ROW_DESC_CLASS} > .${BILINGUAL_CLASS} {
                    display: inline !important;
                }
                .${ROW_DESC_CLASS}:not(.${HIDE_ORIG_CLASS}):not(.${ORIG_ONLY_CLASS}) {
                    white-space: normal !important;
                    overflow: visible !important;
                    text-overflow: clip !important;
                }
                .${BILINGUAL_CLASS} code,
                .${BILINGUAL_CLASS} kbd {
                    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
                    font-size: 0.9em;
                    padding: 1px 4px;
                    border-radius: 4px;
                    background: rgba(128, 128, 128, 0.16);
                }
                .${BILINGUAL_CLASS} a {
                    color: inherit;
                    text-decoration: underline;
                    text-underline-offset: 2px;
                    cursor: pointer;
                }
                @keyframes agTrFadeIn {
                    from { opacity: 0; transform: translateY(3px); }
                    to { opacity: 1; transform: translateY(0); }
                }
                #${SETTINGS_PANEL_ID} {
                    animation: agTrFadeIn 120ms cubic-bezier(0.2, 0.8, 0.2, 1);
                }
                .${NAV_ACTIVE_CLASS} [data-testid^="settings-nav-item-"]:not(#${NAV_BTN_ID}).bg-sidebar-secondary {
                    background-color: transparent !important;
                }
                .${NAV_ACTIVE_CLASS} [data-testid^="settings-nav-item-"]:not(#${NAV_BTN_ID}).bg-sidebar-secondary > span,
                .${NAV_ACTIVE_CLASS} [data-testid^="settings-nav-item-"]:not(#${NAV_BTN_ID}).bg-sidebar-secondary > svg {
                    color: var(--secondary-foreground, var(--muted-foreground)) !important;
                }
                .${PANE_ACTIVE_CLASS} > *:not(#${SETTINGS_PANEL_ID}) {
                    display: none !important;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-badge {
                    display: inline-flex;
                    align-items: center;
                    gap: 4px;
                    padding: 2px 8px;
                    border-radius: 9999px;
                    font-size: 11px;
                    font-weight: 500;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.25));
                    background: var(--secondary, rgba(128, 128, 128, 0.1));
                    color: var(--muted-foreground, inherit);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-card-row {
                    transition: background-color 0.12s ease;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-card-row:hover {
                    background-color: rgba(128, 128, 128, 0.04);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-trigger {
                    min-width: 184px;
                    max-width: 260px;
                    height: 32px;
                    padding: 0 0.625rem;
                    border-radius: 0.5rem;
                    font-size: 0.8125rem;
                    font-weight: 500;
                    line-height: 1.25rem;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.24));
                    background-color: var(--secondary, rgba(128, 128, 128, 0.14));
                    color: var(--secondary-foreground, var(--foreground, inherit));
                    display: inline-flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 0.5rem;
                    cursor: pointer;
                    outline: none;
                    transition: background-color 0.15s, border-color 0.15s, color 0.15s, box-shadow 0.15s;
                    box-sizing: border-box;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-trigger:hover:not(:disabled) {
                    color: var(--foreground, inherit);
                    background-color: rgba(128, 128, 128, 0.2);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-trigger:focus-visible,
                #${SETTINGS_PANEL_ID} .ag-tr-dd-trigger[aria-expanded="true"] {
                    border-color: var(--primary, #6366f1);
                    box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.16);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-trigger:disabled {
                    opacity: 0.5;
                    cursor: not-allowed;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-label {
                    min-width: 0;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    text-align: left;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-label.is-placeholder {
                    color: var(--muted-foreground, #9ca3af);
                    font-weight: 400;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-chevron {
                    width: 14px;
                    height: 14px;
                    flex-shrink: 0;
                    opacity: 0.72;
                    transition: transform 0.15s ease;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-dd-trigger[aria-expanded="true"] .ag-tr-dd-chevron {
                    transform: rotate(180deg);
                }
                #${DROPDOWN_PORTAL_ID} {
                    position: fixed;
                    z-index: 6500;
                    min-width: 210px;
                    max-width: 340px;
                    border-radius: 0.5rem;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.26));
                    background: var(--card, #1e2028);
                    color: var(--foreground, #e5e7eb);
                    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.32);
                    display: flex;
                    flex-direction: column;
                    overflow: hidden;
                    animation: agTrFadeIn 110ms cubic-bezier(0.2, 0.8, 0.2, 1);
                    font-family: inherit;
                }
                #${DROPDOWN_PORTAL_ID}[data-theme="light"] {
                    background: var(--card, #ffffff);
                    color: var(--foreground, #111827);
                    box-shadow: 0 10px 26px rgba(15, 23, 42, 0.14);
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-search-wrap {
                    padding: 6px;
                    border-bottom: 1px solid var(--border, rgba(128, 128, 128, 0.2));
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-search {
                    width: 100%;
                    height: 28px;
                    padding: 0 8px;
                    border-radius: 0.375rem;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.28));
                    background: rgba(128, 128, 128, 0.08);
                    color: inherit;
                    font-size: 0.75rem;
                    outline: none;
                    box-sizing: border-box;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-search:focus {
                    border-color: var(--primary, #6366f1);
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-list {
                    max-height: 240px;
                    overflow-y: auto;
                    padding: 4px;
                    display: flex;
                    flex-direction: column;
                    gap: 2px;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-item {
                    width: 100%;
                    border: 0;
                    background: transparent;
                    color: inherit;
                    text-align: left;
                    padding: 6px 8px;
                    border-radius: 0.375rem;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    font: inherit;
                    transition: background-color 0.12s ease;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-item:hover {
                    background: var(--secondary, rgba(128, 128, 128, 0.14));
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-item.is-selected {
                    background: var(--secondary, rgba(99, 102, 241, 0.14));
                    font-weight: 500;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-item-main {
                    min-width: 0;
                    flex: 1;
                    display: flex;
                    flex-direction: column;
                    gap: 1px;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-item-title {
                    font-size: 0.8125rem;
                    line-height: 1.25rem;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-item-sub {
                    font-size: 0.7rem;
                    line-height: 1.1;
                    color: var(--muted-foreground, #9ca3af);
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-check {
                    width: 14px;
                    height: 14px;
                    flex-shrink: 0;
                    color: var(--primary, #6366f1);
                    opacity: 0;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-item.is-selected .ag-tr-dd-check {
                    opacity: 1;
                }
                #${DROPDOWN_PORTAL_ID} .ag-tr-dd-empty {
                    padding: 10px 8px;
                    text-align: center;
                    font-size: 0.75rem;
                    color: var(--muted-foreground, #9ca3af);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-input {
                    background-color: rgba(128, 128, 128, 0.08);
                    color: var(--foreground, inherit);
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.28));
                    border-radius: 0.5rem;
                    padding: 0 0.625rem;
                    height: 32px;
                    font-size: 0.8125rem;
                    line-height: 1.25rem;
                    outline: none;
                    transition: border-color 0.15s, box-shadow 0.15s, background-color 0.15s;
                    box-sizing: border-box;
                    width: 240px;
                    max-width: 100%;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-input:focus {
                    border-color: var(--primary, #6366f1);
                    box-shadow: 0 0 0 2px rgba(99, 102, 241, 0.18);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-seg {
                    display: inline-flex;
                    align-items: center;
                    padding: 2px;
                    border-radius: 0.5rem;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.28));
                    background: rgba(128, 128, 128, 0.08);
                    gap: 2px;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-seg-btn {
                    border: 0;
                    background: transparent;
                    color: var(--muted-foreground, inherit);
                    font-size: 0.8125rem;
                    font-weight: 500;
                    padding: 0.25rem 0.75rem;
                    border-radius: 0.375rem;
                    cursor: pointer;
                    transition: background-color 0.15s, color 0.15s, box-shadow 0.15s;
                    white-space: nowrap;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-seg-btn:hover {
                    color: var(--foreground, inherit);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-seg-btn.is-active {
                    background: var(--background, rgba(255, 255, 255, 0.14));
                    color: var(--foreground, inherit);
                    box-shadow: 0 1px 2px rgba(0, 0, 0, 0.15);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-btn {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    gap: 0.375rem;
                    padding: 0.375rem 0.75rem;
                    border-radius: 0.5rem;
                    font-size: 0.8125rem;
                    font-weight: 500;
                    cursor: pointer;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.28));
                    background: var(--secondary, rgba(128, 128, 128, 0.12));
                    color: var(--secondary-foreground, var(--foreground, inherit));
                    transition: opacity 0.15s, background-color 0.15s;
                    white-space: nowrap;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-btn:hover { opacity: 0.88; }
                #${SETTINGS_PANEL_ID} .ag-tr-btn:disabled { opacity: 0.5; cursor: not-allowed; }
                #${SETTINGS_PANEL_ID} .ag-tr-btn-primary {
                    background: var(--primary, #6366f1);
                    color: var(--primary-foreground, #ffffff);
                    border-color: transparent;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-chip {
                    padding: 0.25rem 0.625rem;
                    border-radius: 9999px;
                    font-size: 0.75rem;
                    font-weight: 500;
                    cursor: pointer;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.28));
                    background: transparent;
                    color: var(--foreground, inherit);
                    transition: border-color 0.15s, background-color 0.15s, color 0.15s;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-chip:hover {
                    border-color: var(--primary, #6366f1);
                    background: rgba(99, 102, 241, 0.08);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-chip.is-active {
                    border-color: var(--primary, #6366f1);
                    background: rgba(99, 102, 241, 0.16);
                    color: var(--foreground, inherit);
                }
                #${SETTINGS_PANEL_ID} .ag-tr-key-wrap {
                    display: inline-flex;
                    align-items: center;
                    gap: 0.375rem;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-status-banner {
                    margin: 0.5rem 1rem 0.75rem;
                    padding: 0.5rem 0.75rem;
                    border-radius: 0.5rem;
                    font-size: 0.75rem;
                    line-height: 1.45;
                    border: 1px solid var(--border, rgba(128, 128, 128, 0.25));
                    background: rgba(128, 128, 128, 0.08);
                    color: var(--muted-foreground, inherit);
                    word-break: break-word;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-status-banner.is-ok {
                    border-color: rgba(16, 185, 129, 0.35);
                    background: rgba(16, 185, 129, 0.1);
                    color: #10b981;
                }
                #${SETTINGS_PANEL_ID} .ag-tr-status-banner.is-err {
                    border-color: rgba(239, 68, 68, 0.35);
                    background: rgba(239, 68, 68, 0.1);
                    color: #ef4444;
                }
            `;
            (document.head || document.documentElement).appendChild(style);
        }

        function detectDarkTheme(force) {
            const now = Date.now();
            if (!force && now - lastThemeCheckAt < 1500) {
                return cachedDarkTheme;
            }
            lastThemeCheckAt = now;
            try {
                const html = document.documentElement;
                if (html.classList.contains('dark')) {
                    cachedDarkTheme = true;
                    return true;
                }
                if (html.getAttribute('data-theme') === 'dark') {
                    cachedDarkTheme = true;
                    return true;
                }
                const bg = getComputedStyle(document.body || html).backgroundColor;
                const m = bg && bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
                if (m) {
                    const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
                    cachedDarkTheme = lum < 0.5;
                    return cachedDarkTheme;
                }
            } catch {}
            return cachedDarkTheme;
        }

        function getPanelState(panel) {
            let st = panelStateMap.get(panel);
            if (!st) {
                st = {
                    active: false,
                    translating: false,
                    progressDone: 0,
                    progressTotal: 0,
                    viewMode: cachedConfig.displayMode || 'chinese',
                    generationId: 0,
                    hasAppRendered: false,
                    userRevertedToOriginal: false,
                    cacheChecked: false,
                    cacheOnlyRestored: false,
                };
                panelStateMap.set(panel, st);
            }
            return st;
        }

        function isContainerVisible(el) {
            if (!el || !el.isConnected) return false;
            if (el.offsetParent === null) {
                try {
                    if (getComputedStyle(el).position !== 'fixed') return false;
                } catch {
                    return false;
                }
            }
            let cur = el;
            while (cur && cur.nodeType === 1) {
                if (cur.hasAttribute('hidden')) return false;
                if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden')) return false;
                cur = cur.parentElement;
            }
            const rect = el.getBoundingClientRect();
            return rect.width >= 40 && rect.height >= 10;
        }

        function findStandaloneSkillDetail() {
            const headings = document.querySelectorAll('h1.tracking-tight');
            for (const heading of headings) {
                if (!heading.isConnected) continue;
                if (heading.closest('[data-testid="user-input-step"], #plugin-detail-tabpanel, [data-testid="doc-row-modal"]')) {
                    continue;
                }
                const parent = heading.parentElement;
                if (!parent || parent.querySelector('#plugin-detail-tabpanel')) continue;
                const sec = parent.querySelector(':scope > div.pt-6.border-t.border-border');
                if (!sec) continue;
                if (isContainerVisible(parent)) return parent;
            }
            return null;
        }

        const SCF_ORIGIN_RE = /^https:\/\/(?:[a-z0-9-]+\.)*scf\.usercontent\.goog(?:\/|$)/i;

        function isMcpAppView(el) {
            if (!el || el.nodeType !== 1 || !el.getAttribute) return false;
            if (el.getAttribute('data-testid') === 'mcp-app-view') return true;
            if (el.tagName === 'IFRAME') {
                const src = (el.getAttribute('src') || '').trim();
                if (SCF_ORIGIN_RE.test(src)) return true;
            }
            return false;
        }

        function findVisibleMcpAppView() {
            if (document.getElementsByTagName('iframe').length === 0 && document.getElementsByTagName('webview').length === 0) {
                return null;
            }
            const views = document.querySelectorAll('[data-testid="mcp-app-view"], iframe[src*="scf.usercontent.goog"]');
            for (const el of views) {
                if (!el || !el.isConnected) continue;
                if (el.closest('[data-testid="user-input-step"], [data-testid="agent-message"], [data-testid="agent-response"], [data-bubble-side="agent"]')) {
                    continue;
                }
                const src = (el.getAttribute && el.getAttribute('src')) || '';
                if (/^https?:\/\//i.test(src.trim()) && !SCF_ORIGIN_RE.test(src.trim())) continue;
                if (!isContainerVisible(el)) continue;
                const rect = el.getBoundingClientRect();
                if (rect.width >= 240 && rect.height >= 160) return el;
            }
            return null;
        }

        function findVisibleTabpanel() {
            const settingsScroller = document.querySelector('[data-testid="settings-main-scroller"]');
            if (settingsScroller && settingsScroller.offsetParent !== null) {
                return null;
            }
            const docModal = document.querySelector('[data-testid="doc-row-modal"]');
            if (docModal && isContainerVisible(docModal)) {
                return docModal;
            }
            const panel = document.getElementById('plugin-detail-tabpanel');
            if (panel && isContainerVisible(panel)) {
                return panel;
            }
            const standalone = findStandaloneSkillDetail();
            if (standalone) return standalone;
            return findVisibleMcpAppView();
        }

        function isElementVisible(el, rootContainer) {
            let cur = el;
            while (cur && cur.nodeType === 1) {
                if (cur.hasAttribute('hidden')) return false;
                const st = getComputedStyle(cur);
                if (st.display === 'none' || st.visibility === 'hidden') return false;
                if (cur === rootContainer || cur.id === 'plugin-detail-tabpanel' || (cur.getAttribute && cur.getAttribute('data-testid') === 'doc-row-modal')) break;
                cur = cur.parentElement;
            }
            return true;
        }

        function shouldTranslateText(text) {
            const trimmed = text.replace(/\{\{\d+\}\}/g, '').replace(/\s+/g, ' ').trim();
            if (trimmed.length < 4) return false;
            const asciiLetters = (trimmed.match(/[A-Za-z]/g) || []).length;
            if (asciiLetters < 3) return false;
            const cjkChars = (trimmed.match(/[\u4e00-\u9fff]/g) || []).length;
            if (cjkChars > 0 && cjkChars / Math.max(1, trimmed.length) > 0.35) return false;
            if (/^https?:\/\/\S+$/i.test(trimmed)) return false;
            if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(trimmed)) return false;
            if (/^[./~\\]?[\w.-]+(?:\/[\w.-]+)+$/i.test(trimmed)) return false;
            if (/^v?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?$/i.test(trimmed)) return false;
            return true;
        }

        function extractBlockWithPlaceholders(el) {
            const tokens = [];
            let out = '';

            function walk(node) {
                if (!node) return;
                if (node.nodeType === 3) {
                    out += node.nodeValue || '';
                    return;
                }
                if (node.nodeType !== 1) return;
                if (node.classList && node.classList.contains(BILINGUAL_CLASS)) return;
                if (node.hasAttribute && node.hasAttribute('data-ag-localization-skip')) return;
                const tag = node.tagName;
                if (tag === 'PRE' || tag === 'SVG' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'BUTTON' || tag === 'INPUT') {
                    return;
                }
                if (INLINE_PROTECT_TAGS.has(tag)) {
                    const idx = tokens.length;
                    tokens.push(node);
                    out += `{{${idx}}}`;
                    return;
                }
                const children = node.childNodes;
                for (let i = 0; i < children.length; i++) {
                    walk(children[i]);
                }
            }

            walk(el);
            const normalized = out.replace(/\s+/g, ' ').trim();
            return { text: normalized, tokens };
        }

        function hasNestedBlockElement(el) {
            return Boolean(el.querySelector('h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,table,ul,ol'));
        }

        function collectTranslatableBlocks(panel) {
            const targets = [];
            const visited = new Set();

            const walker = document.createTreeWalker(panel, NodeFilter.SHOW_ELEMENT, {
                acceptNode(node) {
                    const tag = node.tagName;
                    if (tag === 'BUTTON') {
                        const tid = node.getAttribute('data-testid') || '';
                        if (node.querySelector('[data-testid="doc-row-title"]') || tid.startsWith('sidecar-row-')) {
                            return NodeFilter.FILTER_SKIP;
                        }
                        return NodeFilter.FILTER_REJECT;
                    }
                    if (SKIP_TAGS.has(tag)) return NodeFilter.FILTER_REJECT;
                    if (node.hasAttribute('hidden')) return NodeFilter.FILTER_REJECT;
                    if (node.hasAttribute('data-ag-localization-skip')) return NodeFilter.FILTER_REJECT;
                    if (node.classList.contains(BILINGUAL_CLASS)) return NodeFilter.FILTER_REJECT;
                    return NodeFilter.FILTER_ACCEPT;
                },
            });

            let cur;
            while ((cur = walker.nextNode())) {
                if (!isElementVisible(cur, panel)) continue;
                const tag = cur.tagName;
                const isSemanticBlock = BLOCK_TAGS.has(tag);
                let accept = false;
                let isRowDesc = false;

                if (isSemanticBlock) {
                    if (tag === 'LI' && cur.querySelector('p,h1,h2,h3,h4,h5,h6')) {
                        accept = false;
                    } else if (tag === 'H1' && cur.classList.contains('tracking-tight') && cur.id) {
                        accept = false;
                    } else {
                        accept = true;
                    }
                } else if (tag === 'DIV' && !hasNestedBlockElement(cur)) {
                    if (!cur.closest('button') && !cur.querySelector('button,input,select,textarea,svg,[data-testid="doc-row-title"]') && cur.children.length <= 4) {
                        accept = true;
                    }
                } else if (tag === 'SPAN' && cur.classList.contains('text-muted-foreground') && !cur.hasAttribute('data-testid') && cur.children.length === 0) {
                    const p = cur.parentElement;
                    if (p) {
                        const ptid = p.getAttribute('data-testid') || '';
                        if (p.querySelector(':scope > [data-testid="doc-row-title"]') || ptid.startsWith('sidecar-row-')) {
                            accept = true;
                            isRowDesc = true;
                        }
                    }
                }

                if (!accept) continue;
                if (visited.has(cur)) continue;

                const extracted = extractBlockWithPlaceholders(cur);
                if (!shouldTranslateText(extracted.text)) continue;

                visited.add(cur);
                targets.push({ el: cur, text: extracted.text, tokens: extracted.tokens, isRowDesc });
            }
            return targets;
        }

        function renderBilingualContent(spanEl, translatedText, tokens) {
            while (spanEl.firstChild) {
                spanEl.removeChild(spanEl.firstChild);
            }
            const parts = String(translatedText || '').split(/(\{\{\d+\}\})/g);
            for (const part of parts) {
                const m = part.match(/^\{\{(\d+)\}\}$/);
                if (m) {
                    const origNode = tokens[Number(m[1])];
                    if (origNode) {
                        const tag = origNode.tagName;
                        if (tag === 'A') {
                            const a = document.createElement('a');
                            a.textContent = origNode.textContent || '';
                            const href = origNode.getAttribute('href');
                            if (href) a.setAttribute('href', href);
                            const target = origNode.getAttribute('target');
                            if (target) a.setAttribute('target', target);
                            const rel = origNode.getAttribute('rel');
                            if (rel) a.setAttribute('rel', rel);
                            a.addEventListener('click', (ev) => {
                                if (!href || href === '#') {
                                    ev.preventDefault();
                                    origNode.click();
                                }
                            });
                            spanEl.appendChild(a);
                        } else if (tag === 'CODE' || tag === 'KBD') {
                            const clone = document.createElement(tag.toLowerCase());
                            clone.textContent = origNode.textContent || '';
                            spanEl.appendChild(clone);
                        } else {
                            spanEl.appendChild(document.createTextNode(origNode.textContent || ''));
                        }
                        continue;
                    }
                }
                if (part) {
                    spanEl.appendChild(document.createTextNode(part));
                }
            }
        }

        function applyViewModeToPanel(panel, viewMode) {
            if (!panel) return;
            if (isMcpAppView(panel)) {
                if (window.__agTrBridge && typeof window.__agTrBridge.setAppFrameMode === 'function') {
                    void window.__agTrBridge.setAppFrameMode({
                        src: panel.getAttribute('src') || '',
                        mode: viewMode,
                    }).catch(() => {});
                }
                return;
            }
            const spans = panel.querySelectorAll(`.${BILINGUAL_CLASS}`);
            for (const span of spans) {
                const blockEl = span.parentElement;
                if (!blockEl) continue;
                if (viewMode === 'chinese') {
                    if (!blockEl.style.getPropertyValue('--ag-tr-fs')) {
                        try {
                            const fs = getComputedStyle(blockEl).fontSize;
                            if (fs && fs !== '0px') blockEl.style.setProperty('--ag-tr-fs', fs);
                        } catch {}
                    }
                    blockEl.classList.remove(ORIG_ONLY_CLASS);
                    blockEl.classList.add(HIDE_ORIG_CLASS);
                } else if (viewMode === 'original') {
                    blockEl.classList.remove(HIDE_ORIG_CLASS);
                    blockEl.classList.add(ORIG_ONLY_CLASS);
                } else {
                    blockEl.classList.remove(HIDE_ORIG_CLASS);
                    blockEl.classList.remove(ORIG_ONLY_CLASS);
                }
            }
        }

        function attachTranslationToBlock(el, srcText, translatedText, tokens, viewMode, isRowDesc) {
            ensurePageStyle();
            let rec = blockRecordMap.get(el);
            let spanEl = rec && rec.spanEl && rec.spanEl.parentElement === el ? rec.spanEl : null;
            if (!spanEl) {
                spanEl = document.createElement('span');
                spanEl.className = BILINGUAL_CLASS;
                spanEl.setAttribute('data-ag-localization-skip', 'true');
                el.appendChild(spanEl);
            }
            renderBilingualContent(spanEl, translatedText, tokens);
            blockRecordMap.set(el, { srcText, tokens, spanEl });

            if (isRowDesc) {
                el.classList.add(ROW_DESC_CLASS);
            }

            if (viewMode === 'chinese') {
                if (!el.style.getPropertyValue('--ag-tr-fs')) {
                    try {
                        const fs = getComputedStyle(el).fontSize;
                        if (fs && fs !== '0px') el.style.setProperty('--ag-tr-fs', fs);
                    } catch {}
                }
                el.classList.remove(ORIG_ONLY_CLASS);
                el.classList.add(HIDE_ORIG_CLASS);
            } else if (viewMode === 'original') {
                el.classList.remove(HIDE_ORIG_CLASS);
                el.classList.add(ORIG_ONLY_CLASS);
            } else {
                el.classList.remove(HIDE_ORIG_CLASS);
                el.classList.remove(ORIG_ONLY_CLASS);
            }
        }

        function stopAppAutoSync() {
            if (appSyncTimer) {
                clearInterval(appSyncTimer);
                appSyncTimer = null;
            }
        }

        async function runAppAutoSync(panel, bypassDirtyCheck) {
            if (!panel || !panel.isConnected || !isMcpAppView(panel) || appSyncInFlight) return;
            const st = getPanelState(panel);
            if (!st.active || st.translating || st.viewMode === 'original' || st.userRevertedToOriginal) return;
            if (!window.__agTrBridge || typeof window.__agTrBridge.translateAppFrame !== 'function') return;

            appSyncInFlight = true;
            try {
                const res = await window.__agTrBridge.translateAppFrame({
                    src: panel.getAttribute('src') || '',
                    mode: st.viewMode,
                    autoSync: !bypassDirtyCheck,
                    force: false,
                });
                if (!res || res.skipped || !panel.isConnected) return;
                if (res.ok && res.hasRendered) {
                    st.hasAppRendered = true;
                    if (typeof res.cacheSize === 'number') cachedSize = res.cacheSize;
                    renderToolbar();
                }
            } catch {} finally {
                appSyncInFlight = false;
            }
        }

        function wireAppFrameLoad(panel) {
            if (!panel || !isMcpAppView(panel) || wiredAppFrames.has(panel)) return;
            wiredAppFrames.add(panel);
            const onLoad = () => {
                if (!panel.isConnected) return;
                const st = getPanelState(panel);
                if (st.active && st.viewMode !== 'original' && !st.userRevertedToOriginal) {
                    setTimeout(() => { void runAppAutoSync(panel, true); }, 180);
                } else if (!st.active && !st.userRevertedToOriginal) {
                    st.cacheChecked = false;
                    setTimeout(() => { void tryRestoreFromCache(panel); }, 180);
                }
            };
            panel.addEventListener('load', onLoad);
            panel.addEventListener('did-finish-load', onLoad);
        }

        function ensureAppAutoSync(panel) {
            if (!panel || !panel.isConnected || !isMcpAppView(panel)) {
                stopAppAutoSync();
                return;
            }
            wireAppFrameLoad(panel);
            const st = getPanelState(panel);
            if (!st.active || st.translating || st.viewMode === 'original' || st.userRevertedToOriginal) {
                stopAppAutoSync();
                return;
            }
            if (!appSyncTimer) {
                appSyncTimer = setInterval(() => {
                    if (!activePanel || !activePanel.isConnected || !isMcpAppView(activePanel)) {
                        stopAppAutoSync();
                        return;
                    }
                    const curSt = getPanelState(activePanel);
                    if (!curSt.active || curSt.translating || curSt.viewMode === 'original' || curSt.userRevertedToOriginal) {
                        stopAppAutoSync();
                        return;
                    }
                    void runAppAutoSync(activePanel, false);
                }, 900);
            }
        }

        async function tryRestoreFromCache(panel) {
            if (!panel || !panel.isConnected) return;
            const st = getPanelState(panel);
            if (st.active || st.translating || st.userRevertedToOriginal || st.cacheChecked) return;
            const defaultMode = cachedConfig.displayMode || 'chinese';
            if (defaultMode === 'original') {
                st.cacheChecked = true;
                return;
            }

            if (isMcpAppView(panel)) {
                if (!window.__agTrBridge || typeof window.__agTrBridge.translateAppFrame !== 'function') return;
                st.cacheChecked = true;
                wireAppFrameLoad(panel);
                try {
                    const res = await window.__agTrBridge.translateAppFrame({
                        src: panel.getAttribute('src') || '',
                        mode: defaultMode,
                        cacheOnly: true,
                    });
                    if (!panel.isConnected || st.active || st.userRevertedToOriginal) return;
                    if (res && res.ok && res.hasRendered) {
                        st.hasAppRendered = true;
                        st.active = true;
                        st.viewMode = defaultMode;
                        if (typeof res.cacheSize === 'number') cachedSize = res.cacheSize;
                        ensureAppAutoSync(panel);
                        renderToolbar();
                    } else if (res && res.ok && res.translatedCount === 0 && res.existingCount === 0) {
                        // Frame may still be loading its initial content; allow one retry on load event
                        st.cacheChecked = false;
                    }
                } catch {}
                return;
            }

            const targets = collectTranslatableBlocks(panel);
            if (targets.length === 0) return;
            st.cacheChecked = true;

            try {
                const allTranslations = [];
                for (let offset = 0; offset < targets.length; offset += 50) {
                    const slice = targets.slice(offset, offset + 50);
                    const res = await window.__agTrBridge.translate(
                        slice.map((s) => s.text),
                        false,
                        true
                    );
                    if (!panel.isConnected || st.active || st.userRevertedToOriginal) return;
                    if (!res || !res.ok || !Array.isArray(res.translations)) return;
                    for (let i = 0; i < slice.length; i++) {
                        allTranslations.push(res.translations[i] || '');
                    }
                }

                let hitCount = 0;
                for (const zh of allTranslations) {
                    if (typeof zh === 'string' && zh.trim()) hitCount++;
                }
                if (hitCount > 0 && (hitCount === targets.length || hitCount >= 2 || hitCount / targets.length >= 0.5)) {
                    for (let i = 0; i < targets.length; i++) {
                        const zh = allTranslations[i];
                        if (typeof zh === 'string' && zh.trim()) {
                            attachTranslationToBlock(targets[i].el, targets[i].text, zh, targets[i].tokens, defaultMode, targets[i].isRowDesc);
                        }
                    }
                    st.active = true;
                    st.viewMode = defaultMode;
                    st.cacheOnlyRestored = hitCount < targets.length;
                    renderToolbar();
                }
            } catch {}
        }

        async function translatePanel(panel, forceRetranslate) {
            if (!panel) return;
            const st = getPanelState(panel);
            const myGen = ++globalGeneration;
            st.generationId = myGen;
            st.active = true;
            st.userRevertedToOriginal = false;
            st.cacheOnlyRestored = false;
            if (st.viewMode === 'original') {
                st.viewMode = cachedConfig.displayMode || 'chinese';
            }
            activeErrorText = '';
            activeErrorNeedsConfig = false;

            if (isMcpAppView(panel)) {
                if (!window.__agTrBridge || typeof window.__agTrBridge.translateAppFrame !== 'function') {
                    st.translating = false;
                    renderToolbar();
                    return;
                }
                st.translating = true;
                st.progressDone = 0;
                st.progressTotal = 1;
                renderToolbar();

                try {
                    const res = await window.__agTrBridge.translateAppFrame({
                        src: panel.getAttribute('src') || '',
                        mode: st.viewMode,
                        force: Boolean(forceRetranslate),
                    });
                    if (globalGeneration !== myGen || st.generationId !== myGen || !panel.isConnected) {
                        return;
                    }
                    if (!res || !res.ok) {
                        if (!st.hasAppRendered) st.active = false;
                        activeErrorText = (res && res.error) || '翻译失败，请稍后重试。';
                        activeErrorNeedsConfig = Boolean(res && (res.errorCode === 'FREE_LIMITED' || res.errorCode === 'MISSING_KEY' || res.errorCode === 'MISSING_MODEL' || res.errorCode === 'INVALID_CONFIG'));
                        st.translating = false;
                        renderToolbar();
                        return;
                    }
                    st.hasAppRendered = Boolean(res.hasRendered);
                    if (typeof res.cacheSize === 'number') cachedSize = res.cacheSize;
                    st.progressDone = 1;
                    st.translating = false;
                    ensureAppAutoSync(panel);
                    renderToolbar();
                } catch (err) {
                    if (globalGeneration !== myGen || st.generationId !== myGen || !panel.isConnected) {
                        return;
                    }
                    if (!st.hasAppRendered) st.active = false;
                    activeErrorText = (err && err.message) || '翻译请求异常，请稍后重试。';
                    st.translating = false;
                    renderToolbar();
                }
                return;
            }

            const targets = collectTranslatableBlocks(panel);
            const pending = [];
            for (const item of targets) {
                const rec = blockRecordMap.get(item.el);
                if (!forceRetranslate && rec && rec.srcText === item.text && rec.spanEl && rec.spanEl.parentElement === item.el) {
                    continue;
                }
                pending.push(item);
            }

            if (pending.length === 0) {
                st.translating = false;
                applyViewModeToPanel(panel, st.viewMode);
                renderToolbar();
                return;
            }

            st.translating = true;
            st.progressDone = 0;
            st.progressTotal = pending.length;
            renderToolbar();

            const provider = cachedConfig.provider || 'auto';
            const batchSize = (provider === 'openai' || provider === 'gemini' || provider === 'ollama') ? 5 : 15;
            const concurrency = (provider === 'openai' || provider === 'gemini') ? 3 : 1;
            const batches = [];
            for (let offset = 0; offset < pending.length; offset += batchSize) {
                batches.push(pending.slice(offset, offset + batchSize));
            }

            let nextBatchIdx = 0;
            let aborted = false;

            async function runWorker() {
                while (!aborted) {
                    if (globalGeneration !== myGen || st.generationId !== myGen || !panel.isConnected) {
                        return;
                    }
                    const batchIdx = nextBatchIdx++;
                    if (batchIdx >= batches.length) return;
                    const slice = batches[batchIdx];
                    const res = await window.__agTrBridge.translate(
                        slice.map((s) => s.text),
                        Boolean(forceRetranslate)
                    );
                    if (aborted || globalGeneration !== myGen || st.generationId !== myGen || !panel.isConnected) {
                        return;
                    }
                    if (!res || !res.ok) {
                        aborted = true;
                        activeErrorText = (res && res.error) || '翻译失败，请稍后重试。';
                        activeErrorNeedsConfig = Boolean(res && (res.errorCode === 'FREE_LIMITED' || res.errorCode === 'MISSING_KEY' || res.errorCode === 'MISSING_MODEL' || res.errorCode === 'INVALID_CONFIG'));
                        st.translating = false;
                        renderToolbar();
                        return;
                    }
                    const items = Array.isArray(res.translations) ? res.translations : [];
                    for (let i = 0; i < slice.length; i++) {
                        const zh = items[i];
                        if (typeof zh === 'string' && zh.trim()) {
                            attachTranslationToBlock(slice[i].el, slice[i].text, zh, slice[i].tokens, st.viewMode, slice[i].isRowDesc);
                        }
                    }
                    if (typeof res.cacheSize === 'number') cachedSize = res.cacheSize;
                    st.progressDone = Math.min(pending.length, st.progressDone + slice.length);
                    renderToolbar();
                }
            }

            try {
                const workerCount = Math.min(concurrency, batches.length);
                const workers = [];
                for (let w = 0; w < workerCount; w++) {
                    workers.push(runWorker());
                }
                await Promise.all(workers);
                if (globalGeneration === myGen && st.generationId === myGen && !aborted) {
                    st.translating = false;
                    if (panel.isConnected) {
                        applyViewModeToPanel(panel, st.viewMode);
                    }
                    renderToolbar();
                } else if (globalGeneration !== myGen || st.generationId !== myGen || !panel.isConnected) {
                    st.translating = false;
                    renderToolbar();
                }
            } catch (err) {
                st.translating = false;
                activeErrorText = (err && err.message) || '翻译过程出现异常。';
                activeErrorNeedsConfig = false;
                renderToolbar();
            }
        }

        function cancelTranslation(panel) {
            globalGeneration++;
            if (panel) {
                const st = getPanelState(panel);
                st.translating = false;
            }
            renderToolbar();
        }

        // ---------------------------------------------------------------------
        // 5. Shadow DOM 右侧可拖动/自动贴边吸附胶囊条
        // ---------------------------------------------------------------------

        function clamp(v, min, max) {
            return Math.min(Math.max(v, min), Math.max(min, max));
        }

        function getToolbarSize() {
            const pill = toolbarRoot ? toolbarRoot.querySelector('.pill') : null;
            const rect = pill ? pill.getBoundingClientRect() : null;
            return {
                width: rect && rect.width > 20 ? rect.width : 46,
                height: rect && rect.height > 20 ? rect.height : 110,
            };
        }

        function ensureToolbarHost() {
            if (toolbarHost && toolbarRoot) return;
            toolbarHost = document.createElement('div');
            toolbarHost.id = TOOLBAR_HOST_ID;
            toolbarHost.setAttribute('data-ag-localization-skip', 'true');
            toolbarHost.style.cssText = 'position:fixed;z-index:2147483000;pointer-events:none;display:none;-webkit-app-region:no-drag;app-region:no-drag;touch-action:none;';
            toolbarRoot = toolbarHost.attachShadow({ mode: 'open' });
            const style = document.createElement('style');
            style.textContent = `
                :host {
                    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
                    -webkit-app-region: no-drag;
                    app-region: no-drag;
                    --tr-bg: rgba(30, 33, 42, 0.94);
                    --tr-border: rgba(255, 255, 255, 0.14);
                    --tr-fg: #e5e7eb;
                    --tr-muted: rgba(229, 231, 235, 0.68);
                    --tr-hover: rgba(255, 255, 255, 0.1);
                    --tr-accent: #6366f1;
                    --tr-accent-fg: #ffffff;
                    --tr-err-bg: rgba(127, 29, 29, 0.95);
                    --tr-err-border: rgba(248, 113, 113, 0.45);
                }
                :host([data-theme="light"]) {
                    --tr-bg: rgba(255, 255, 255, 0.96);
                    --tr-border: rgba(15, 23, 42, 0.14);
                    --tr-fg: #1e293b;
                    --tr-muted: rgba(30, 41, 59, 0.65);
                    --tr-hover: rgba(15, 23, 42, 0.06);
                    --tr-err-bg: rgba(254, 242, 242, 0.98);
                    --tr-err-border: rgba(220, 38, 38, 0.35);
                }
                .wrap {
                    pointer-events: auto;
                    -webkit-app-region: no-drag;
                    app-region: no-drag;
                    display: flex;
                    flex-direction: row-reverse;
                    align-items: flex-start;
                    gap: 8px;
                    user-select: none;
                }
                .wrap.align-left {
                    flex-direction: row;
                }
                .pill {
                    box-sizing: border-box;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    gap: 3px;
                    width: 46px;
                    padding: 6px 4px;
                    border-radius: 14px;
                    background: var(--tr-bg);
                    border: 1px solid var(--tr-border);
                    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.26);
                    color: var(--tr-fg);
                    font-size: 12px;
                    backdrop-filter: blur(10px);
                    -webkit-app-region: no-drag;
                    app-region: no-drag;
                    transition: border-radius 0.15s ease, box-shadow 0.15s ease;
                }
                .pill.docked-right {
                    border-radius: 14px 0 0 14px;
                    border-right: none;
                    padding-right: 5px;
                }
                .pill.snap-preview {
                    box-shadow: 0 0 0 2px var(--tr-accent), 0 6px 20px rgba(0, 0, 0, 0.3);
                }
                .pill.dragging {
                    opacity: 0.92;
                    cursor: grabbing;
                }
                .drag-handle {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    width: 28px;
                    height: 14px;
                    font-size: 11px;
                    line-height: 1;
                    letter-spacing: 1px;
                    color: var(--tr-muted);
                    cursor: grab;
                    border-radius: 6px;
                    -webkit-app-region: no-drag;
                    app-region: no-drag;
                }
                .drag-handle:hover {
                    color: var(--tr-fg);
                    background: var(--tr-hover);
                }
                .pill.dragging .drag-handle {
                    cursor: grabbing;
                }
                .sep {
                    width: 26px;
                    height: 1px;
                    background: var(--tr-border);
                    margin: 1px 0;
                    flex-shrink: 0;
                }
                button {
                    border: 0;
                    background: transparent;
                    color: inherit;
                    font: inherit;
                    cursor: pointer;
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    white-space: nowrap;
                    transition: background 0.15s, color 0.15s;
                    -webkit-app-region: no-drag;
                    app-region: no-drag;
                }
                button:hover { background: var(--tr-hover); }
                button.primary {
                    width: 36px;
                    height: 42px;
                    flex-direction: column;
                    gap: 1px;
                    padding: 0;
                    border-radius: 10px;
                    background: var(--tr-accent);
                    color: var(--tr-accent-fg);
                }
                button.primary:hover { filter: brightness(1.08); }
                .tr-glyph {
                    font-size: 13px;
                    font-weight: 600;
                    line-height: 1.1;
                }
                .tr-sub {
                    font-size: 9.5px;
                    line-height: 1.1;
                    opacity: 0.92;
                }
                button.mode-btn {
                    width: 36px;
                    height: 24px;
                    padding: 0;
                    border-radius: 8px;
                    font-size: 11px;
                }
                button.active {
                    background: var(--tr-accent);
                    font-weight: 600;
                    color: var(--tr-accent-fg);
                }
                button.muted { color: var(--tr-muted); }
                button.icon {
                    width: 34px;
                    height: 26px;
                    padding: 0;
                    border-radius: 8px;
                    font-size: 13px;
                    color: var(--tr-muted);
                }
                button.icon:hover { color: var(--tr-fg); }
                .err-bar {
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    max-width: 320px;
                    padding: 7px 10px;
                    border-radius: 10px;
                    background: var(--tr-err-bg);
                    border: 1px solid var(--tr-err-border);
                    color: var(--tr-fg);
                    font-size: 11.5px;
                    line-height: 1.4;
                    box-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
                    -webkit-app-region: no-drag;
                    app-region: no-drag;
                    margin-top: 2px;
                }
                :host([data-theme="light"]) .err-bar { color: #991b1b; }
                .err-action {
                    padding: 2px 7px;
                    height: 22px;
                    border-radius: 6px;
                    background: var(--tr-accent);
                    color: #fff;
                    font-size: 11px;
                    flex-shrink: 0;
                }
                .err-close {
                    padding: 0 5px;
                    height: 20px;
                    border-radius: 6px;
                    opacity: 0.75;
                    flex-shrink: 0;
                }
            `;
            const wrap = document.createElement('div');
            wrap.className = 'wrap';
            toolbarRoot.appendChild(style);
            toolbarRoot.appendChild(wrap);
            (document.body || document.documentElement).appendChild(toolbarHost);
            setupToolbarDragHandlers();
        }

        function setupToolbarDragHandlers() {
            if (!toolbarRoot || toolbarRoot.__dragWired) return;
            toolbarRoot.__dragWired = true;

            let dragState = null;

            toolbarRoot.addEventListener('click', (ev) => {
                if (suppressNextClick) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    suppressNextClick = false;
                }
            }, true);

            toolbarRoot.addEventListener('pointerdown', (ev) => {
                if (ev.button !== 0) return;
                const pill = toolbarRoot.querySelector('.pill');
                if (!pill || !pill.contains(ev.target)) return;
                const path = ev.composedPath();
                const onHandle = path.some((el) => el && el.classList && el.classList.contains('drag-handle'));
                const onBtn = path.some((el) => el && el.tagName === 'BUTTON');
                if (onBtn && !onHandle) return;

                const pillRect = pill.getBoundingClientRect();
                dragState = {
                    pointerId: ev.pointerId,
                    startX: ev.clientX,
                    startY: ev.clientY,
                    origLeft: pillRect.left,
                    origTop: pillRect.top,
                    width: pillRect.width,
                    height: pillRect.height,
                    moved: false,
                    curLeft: pillRect.left,
                    curTop: pillRect.top,
                };
                try {
                    pill.setPointerCapture(ev.pointerId);
                } catch {}
            });

            toolbarRoot.addEventListener('pointermove', (ev) => {
                if (!dragState || ev.pointerId !== dragState.pointerId) return;
                const dx = ev.clientX - dragState.startX;
                const dy = ev.clientY - dragState.startY;
                if (!dragState.moved) {
                    if (Math.hypot(dx, dy) < 5) return;
                    dragState.moved = true;
                    isDraggingToolbar = true;
                }

                const pill = toolbarRoot.querySelector('.pill');
                const wrap = toolbarRoot.querySelector('.wrap');
                const nextLeft = clamp(dragState.origLeft + dx, SAFE_SIDE, window.innerWidth - dragState.width - SAFE_SIDE);
                const nextTop = clamp(dragState.origTop + dy, SAFE_TOP, window.innerHeight - dragState.height - SAFE_BOTTOM);
                dragState.curLeft = nextLeft;
                dragState.curTop = nextTop;

                toolbarHost.style.right = 'auto';
                toolbarHost.style.left = `${Math.round(nextLeft)}px`;
                toolbarHost.style.top = `${Math.round(nextTop)}px`;

                if (wrap) {
                    wrap.classList.toggle('align-left', nextLeft < window.innerWidth / 2);
                }
                if (pill) {
                    pill.classList.remove('docked-right');
                    pill.classList.add('dragging');
                    const nearRight = window.innerWidth - (nextLeft + dragState.width) <= SNAP_THRESHOLD;
                    pill.classList.toggle('snap-preview', nearRight);
                }
            });

            function finishDrag(ev) {
                if (!dragState || ev.pointerId !== dragState.pointerId) return;
                const st = dragState;
                dragState = null;
                const pill = toolbarRoot.querySelector('.pill');
                if (pill) {
                    pill.classList.remove('dragging', 'snap-preview');
                    try {
                        if (pill.hasPointerCapture(ev.pointerId)) {
                            pill.releasePointerCapture(ev.pointerId);
                        }
                    } catch {}
                }
                if (st.moved) {
                    isDraggingToolbar = false;
                    suppressNextClick = true;
                    setTimeout(() => { suppressNextClick = false; }, 0);

                    const nearRight = window.innerWidth - (st.curLeft + st.width) <= SNAP_THRESHOLD;
                    toolbarPos = {
                        dockedRight: nearRight,
                        topPx: Math.round(st.curTop),
                        leftPx: nearRight ? null : Math.round(st.curLeft),
                    };
                    saveToolbarPos(toolbarPos);
                    alignToolbar();
                }
            }

            toolbarRoot.addEventListener('pointerup', finishDrag);
            toolbarRoot.addEventListener('pointercancel', finishDrag);
        }

        function alignToolbar() {
            if (!toolbarHost || isDraggingToolbar) return;
            const panel = (activePanel && activePanel.isConnected) ? activePanel : findVisibleTabpanel();
            if (!panel) {
                toolbarHost.style.display = 'none';
                return;
            }
            const pill = toolbarRoot ? toolbarRoot.querySelector('.pill') : null;
            const wrap = toolbarRoot ? toolbarRoot.querySelector('.wrap') : null;
            const size = getToolbarSize();
            const maxTop = Math.max(SAFE_TOP, window.innerHeight - size.height - SAFE_BOTTOM);

            let topPx = toolbarPos.topPx;
            if (topPx === null) {
                const panelRect = panel.getBoundingClientRect();
                topPx = clamp(panelRect.top + 56, SAFE_TOP, Math.min(maxTop, Math.max(SAFE_TOP, window.innerHeight - 120)));
            } else {
                topPx = clamp(topPx, SAFE_TOP, maxTop);
            }

            toolbarHost.setAttribute('data-theme', detectDarkTheme() ? 'dark' : 'light');
            toolbarHost.style.top = `${Math.round(topPx)}px`;

            if (toolbarPos.dockedRight) {
                toolbarHost.style.left = 'auto';
                toolbarHost.style.right = '0px';
                if (pill) pill.classList.add('docked-right');
                if (wrap) wrap.classList.remove('align-left');
            } else {
                const maxLeft = Math.max(SAFE_SIDE, window.innerWidth - size.width - SAFE_SIDE);
                const leftPx = clamp(
                    toolbarPos.leftPx !== null ? toolbarPos.leftPx : maxLeft,
                    SAFE_SIDE,
                    maxLeft
                );
                if (window.innerWidth - (leftPx + size.width) <= SNAP_THRESHOLD) {
                    toolbarPos.dockedRight = true;
                    toolbarPos.leftPx = null;
                    toolbarHost.style.left = 'auto';
                    toolbarHost.style.right = '0px';
                    if (pill) pill.classList.add('docked-right');
                    if (wrap) wrap.classList.remove('align-left');
                } else {
                    toolbarHost.style.right = 'auto';
                    toolbarHost.style.left = `${Math.round(leftPx)}px`;
                    if (pill) pill.classList.remove('docked-right');
                    if (wrap) wrap.classList.toggle('align-left', leftPx < window.innerWidth / 2);
                }
            }
            toolbarHost.style.display = 'block';
        }

        function renderToolbar() {
            const panel = findVisibleTabpanel();
            if (!panel) {
                if (toolbarHost) toolbarHost.style.display = 'none';
                lastToolbarSig = '';
                return;
            }
            ensureToolbarHost();

            const st = getPanelState(panel);
            const hasRendered = isMcpAppView(panel) ? Boolean(st.hasAppRendered) : (panel.querySelector(`.${BILINGUAL_CLASS}`) !== null);
            const sig = [
                st.translating ? '1' : '0',
                st.progressDone,
                st.progressTotal,
                st.active ? '1' : '0',
                hasRendered ? '1' : '0',
                st.viewMode,
                activeErrorText,
                activeErrorNeedsConfig ? '1' : '0',
            ].join('|');

            if (sig === lastToolbarSig) {
                alignToolbar();
                return;
            }
            lastToolbarSig = sig;

            const wrap = toolbarRoot.querySelector('.wrap');
            while (wrap.firstChild) wrap.removeChild(wrap.firstChild);

            const pill = document.createElement('div');
            pill.className = toolbarPos.dockedRight ? 'pill docked-right' : 'pill';

            const handle = document.createElement('span');
            handle.className = 'drag-handle';
            handle.title = '拖动位置（靠近最右侧自动贴边吸附）';
            handle.textContent = '···';
            pill.appendChild(handle);

            function addSep() {
                const sep = document.createElement('div');
                sep.className = 'sep';
                pill.appendChild(sep);
            }

            if (st.translating) {
                const cancelBtn = document.createElement('button');
                cancelBtn.className = 'primary';
                cancelBtn.title = '点击取消翻译';
                const g = document.createElement('span');
                g.className = 'tr-glyph';
                g.textContent = '◌';
                const s = document.createElement('span');
                s.className = 'tr-sub';
                s.textContent = `${st.progressDone}/${st.progressTotal}`;
                cancelBtn.appendChild(g);
                cancelBtn.appendChild(s);
                cancelBtn.addEventListener('click', () => cancelTranslation(panel));
                pill.appendChild(cancelBtn);
            } else if (!st.active && !hasRendered) {
                const trBtn = document.createElement('button');
                trBtn.className = 'primary';
                trBtn.title = isMcpAppView(panel) ? '翻译当前应用页面' : '翻译当前插件详情';
                const g = document.createElement('span');
                g.className = 'tr-glyph';
                g.textContent = '译';
                const s = document.createElement('span');
                s.className = 'tr-sub';
                s.textContent = '翻译';
                trBtn.appendChild(g);
                trBtn.appendChild(s);
                trBtn.addEventListener('click', () => {
                    void translatePanel(panel, false);
                });
                pill.appendChild(trBtn);
            } else {
                const modes = [
                    { id: 'chinese', label: '中文' },
                    { id: 'bilingual', label: '双语' },
                    { id: 'original', label: '原文' },
                ];
                for (const m of modes) {
                    const btn = document.createElement('button');
                    btn.className = st.viewMode === m.id ? 'mode-btn active' : 'mode-btn muted';
                    btn.textContent = m.label;
                    btn.addEventListener('click', () => {
                        st.viewMode = m.id;
                        if (m.id !== 'original') {
                            st.active = true;
                            st.userRevertedToOriginal = false;
                            st.cacheOnlyRestored = false;
                            applyViewModeToPanel(panel, m.id);
                            void translatePanel(panel, false);
                        } else {
                            st.active = false;
                            st.userRevertedToOriginal = true;
                            stopAppAutoSync();
                            applyViewModeToPanel(panel, 'original');
                            renderToolbar();
                        }
                    });
                    pill.appendChild(btn);
                }
                addSep();
                const refreshBtn = document.createElement('button');
                refreshBtn.className = 'icon';
                refreshBtn.title = '重新翻译当前页';
                refreshBtn.textContent = '↻';
                refreshBtn.addEventListener('click', () => {
                    void translatePanel(panel, true);
                });
                pill.appendChild(refreshBtn);
            }

            addSep();
            const cfgBtn = document.createElement('button');
            cfgBtn.className = 'icon';
            cfgBtn.title = '前往应用设置 → 插件翻译';
            cfgBtn.textContent = '⚙';
            cfgBtn.addEventListener('click', () => {
                navigateToPluginTranslatorSettings();
            });
            pill.appendChild(cfgBtn);
            wrap.appendChild(pill);

            if (activeErrorText) {
                const errBar = document.createElement('div');
                errBar.className = 'err-bar';
                const msg = document.createElement('span');
                msg.textContent = activeErrorText;
                errBar.appendChild(msg);
                if (activeErrorNeedsConfig) {
                    const goBtn = document.createElement('button');
                    goBtn.className = 'err-action';
                    goBtn.textContent = '去设置';
                    goBtn.addEventListener('click', () => {
                        navigateToPluginTranslatorSettings();
                    });
                    errBar.appendChild(goBtn);
                }
                const closeBtn = document.createElement('button');
                closeBtn.className = 'err-close';
                closeBtn.textContent = '×';
                closeBtn.addEventListener('click', () => {
                    activeErrorText = '';
                    activeErrorNeedsConfig = false;
                    renderToolbar();
                });
                errBar.appendChild(closeBtn);
                wrap.appendChild(errBar);
            }

            alignToolbar();
        }

        // ---------------------------------------------------------------------
        // 6. 原生设置页融合（「模型」栏下方插入「插件翻译」）
        // ---------------------------------------------------------------------

        function getSettingsContext() {
            const modelsBtn = document.querySelector('[data-testid="settings-nav-item-Models"]');
            const scroller = document.querySelector('[data-testid="settings-main-scroller"]');
            if (!modelsBtn || !scroller) return null;
            const isDesktopWrapped = Boolean(modelsBtn.parentElement && modelsBtn.parentElement.classList.contains('mx-2'));
            const modelsAnchor = isDesktopWrapped ? modelsBtn.parentElement : modelsBtn;
            const navContainer = modelsAnchor.parentElement;
            const sidebarRoot = (navContainer && navContainer.closest('[data-testid="settings-sidebar"], .bg-sidebar')) || navContainer;
            const growContainer = scroller.querySelector(':scope > .grow') || scroller.firstElementChild;
            if (!navContainer || !growContainer) return null;
            return { modelsBtn, modelsAnchor, isDesktopWrapped, navContainer, sidebarRoot, scroller, growContainer };
        }

        function createSettingsRow(labelText, descText, rightEl) {
            const row = document.createElement('div');
            row.className = 'ag-tr-card-row py-3 px-4 w-full bg-transparent flex justify-between gap-4 items-center';

            const left = document.createElement('div');
            left.className = 'min-w-0 flex-1 flex flex-col gap-0.5';

            const labelWrap = document.createElement('div');
            labelWrap.className = 'flex min-w-0 items-center gap-1.5';
            const labelSpan = document.createElement('span');
            labelSpan.className = 'min-w-0 text-sm font-medium text-foreground';
            labelSpan.textContent = labelText;
            labelWrap.appendChild(labelSpan);
            left.appendChild(labelWrap);

            let descSpan = null;
            if (descText !== null && descText !== undefined) {
                descSpan = document.createElement('span');
                descSpan.className = 'text-xs text-muted-foreground leading-relaxed whitespace-pre-wrap';
                descSpan.textContent = descText;
                left.appendChild(descSpan);
            }

            row.appendChild(left);
            if (rightEl) {
                const right = document.createElement('div');
                right.className = 'shrink-0';
                right.appendChild(rightEl);
                row.appendChild(right);
            }
            row.__descEl = descSpan;
            return row;
        }

        function createSettingsSection(titleText, rows) {
            const sec = document.createElement('div');
            sec.className = 'space-y-2';

            if (titleText) {
                const head = document.createElement('div');
                head.className = 'flex flex-col gap-1';
                const h3 = document.createElement('h3');
                h3.className = 'm-0 text-sm font-medium text-foreground';
                h3.textContent = titleText;
                head.appendChild(h3);
                sec.appendChild(head);
            }

            const card = document.createElement('div');
            card.className = 'agy-card bg-transparent rounded-xl border border-border overflow-hidden divide-y divide-border';
            for (const r of rows) {
                if (r) card.appendChild(r);
            }
            sec.appendChild(card);
            sec.__cardEl = card;
            return sec;
        }

        function closeActiveDropdown() {
            if (activeDropdown && typeof activeDropdown.close === 'function') {
                activeDropdown.close();
            }
            activeDropdown = null;
        }

        function createSvgIcon(pathD, className) {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('viewBox', '0 0 24 24');
            svg.setAttribute('fill', 'none');
            svg.setAttribute('stroke', 'currentColor');
            svg.setAttribute('stroke-width', '2.1');
            svg.setAttribute('stroke-linecap', 'round');
            svg.setAttribute('stroke-linejoin', 'round');
            if (className) svg.setAttribute('class', className);
            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', pathD);
            svg.appendChild(path);
            return svg;
        }

        function createDropdownControl(opts) {
            const {
                value = '',
                options = [],
                placeholder = '请选择',
                disabled = false,
                searchable = false,
                minWidth = 184,
                maxWidth = 260,
                onChange = () => {},
            } = opts || {};

            let currentVal = value || '';
            let currentOptions = Array.isArray(options) ? options.slice() : [];
            let currentDisabled = Boolean(disabled);
            let portalEl = null;

            const trigger = document.createElement('button');
            trigger.type = 'button';
            trigger.className = 'agy-select-trigger ag-tr-dd-trigger';
            trigger.style.minWidth = `${minWidth}px`;
            trigger.style.maxWidth = `${maxWidth}px`;
            trigger.setAttribute('aria-haspopup', 'listbox');
            trigger.setAttribute('aria-expanded', 'false');
            trigger.disabled = currentDisabled;

            const labelEl = document.createElement('span');
            labelEl.className = 'ag-tr-dd-label';
            const chevronEl = createSvgIcon('M6 9l6 6 6-6', 'ag-tr-dd-chevron');
            trigger.appendChild(labelEl);
            trigger.appendChild(chevronEl);

            function updateTriggerDisplay() {
                const matched = currentOptions.find((o) => o.value === currentVal);
                if (matched) {
                    labelEl.textContent = matched.label;
                    labelEl.classList.remove('is-placeholder');
                    trigger.title = matched.label;
                } else {
                    labelEl.textContent = placeholder;
                    labelEl.classList.add('is-placeholder');
                    trigger.title = placeholder;
                }
                trigger.disabled = currentDisabled || currentOptions.length === 0;
            }

            let onDocPointerDown = null;
            let onDocKeyDown = null;
            let onWinResize = null;
            let onScrollerScroll = null;

            function closeMenu() {
                if (!portalEl) return;
                if (portalEl.parentElement) portalEl.parentElement.removeChild(portalEl);
                portalEl = null;
                trigger.setAttribute('aria-expanded', 'false');
                if (onDocPointerDown) document.removeEventListener('pointerdown', onDocPointerDown, true);
                if (onDocKeyDown) document.removeEventListener('keydown', onDocKeyDown, true);
                if (onWinResize) window.removeEventListener('resize', onWinResize);
                if (onScrollerScroll) document.removeEventListener('scroll', onScrollerScroll, true);
                onDocPointerDown = null;
                onDocKeyDown = null;
                onWinResize = null;
                onScrollerScroll = null;
                if (activeDropdown && activeDropdown.trigger === trigger) {
                    activeDropdown = null;
                }
            }

            function renderOptionsList(listEl, keyword) {
                while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
                const q = String(keyword || '').trim().toLowerCase();
                const filtered = q
                    ? currentOptions.filter((o) =>
                        String(o.label || '').toLowerCase().includes(q) ||
                        String(o.value || '').toLowerCase().includes(q) ||
                        String(o.subtitle || '').toLowerCase().includes(q)
                    )
                    : currentOptions;

                if (filtered.length === 0) {
                    const empty = document.createElement('div');
                    empty.className = 'ag-tr-dd-empty';
                    empty.textContent = '无匹配项';
                    listEl.appendChild(empty);
                    return;
                }

                for (const item of filtered) {
                    const rowBtn = document.createElement('button');
                    rowBtn.type = 'button';
                    rowBtn.setAttribute('role', 'option');
                    const selected = item.value === currentVal;
                    rowBtn.setAttribute('aria-selected', selected ? 'true' : 'false');
                    rowBtn.className = selected ? 'ag-tr-dd-item is-selected' : 'ag-tr-dd-item';

                    const main = document.createElement('span');
                    main.className = 'ag-tr-dd-item-main';
                    const title = document.createElement('span');
                    title.className = 'ag-tr-dd-item-title';
                    title.textContent = item.label;
                    main.appendChild(title);
                    if (item.subtitle) {
                        const sub = document.createElement('span');
                        sub.className = 'ag-tr-dd-item-sub';
                        sub.textContent = item.subtitle;
                        main.appendChild(sub);
                    }
                    rowBtn.appendChild(main);
                    rowBtn.appendChild(createSvgIcon('M20 6L9 17l-5-5', 'ag-tr-dd-check'));

                    rowBtn.addEventListener('click', () => {
                        const changed = currentVal !== item.value;
                        currentVal = item.value;
                        updateTriggerDisplay();
                        closeMenu();
                        if (changed) onChange(currentVal, item);
                    });
                    listEl.appendChild(rowBtn);
                }
            }

            function openMenu() {
                if (trigger.disabled) return;
                if (portalEl) {
                    closeMenu();
                    return;
                }
                closeActiveDropdown();

                const stale = document.getElementById(DROPDOWN_PORTAL_ID);
                if (stale && stale.parentElement) stale.parentElement.removeChild(stale);

                portalEl = document.createElement('div');
                portalEl.id = DROPDOWN_PORTAL_ID;
                portalEl.className = 'agy-overlay surface-glass border border-border rounded-lg bg-card text-foreground shadow-md flex flex-col overflow-hidden';
                portalEl.setAttribute('role', 'listbox');
                portalEl.setAttribute('data-ag-localization-skip', 'true');
                portalEl.setAttribute('data-theme', detectDarkTheme() ? 'dark' : 'light');

                let searchInput = null;
                const listEl = document.createElement('div');
                listEl.className = 'ag-tr-dd-list';

                if (searchable && currentOptions.length > 8) {
                    const searchWrap = document.createElement('div');
                    searchWrap.className = 'ag-tr-dd-search-wrap';
                    searchInput = document.createElement('input');
                    searchInput.type = 'text';
                    searchInput.className = 'ag-tr-dd-search';
                    searchInput.placeholder = '搜索模型...';
                    searchInput.addEventListener('input', () => {
                        renderOptionsList(listEl, searchInput.value);
                    });
                    searchWrap.appendChild(searchInput);
                    portalEl.appendChild(searchWrap);
                }

                renderOptionsList(listEl, '');
                portalEl.appendChild(listEl);
                (document.body || document.documentElement).appendChild(portalEl);

                const rect = trigger.getBoundingClientRect();
                const popWidth = Math.min(340, Math.max(rect.width, 220));
                portalEl.style.width = `${Math.round(popWidth)}px`;
                const popHeight = portalEl.offsetHeight || 220;
                const spaceBelow = window.innerHeight - rect.bottom - 8;
                const openAbove = spaceBelow < Math.min(popHeight, 220) && rect.top > 220;
                const topPx = openAbove
                    ? Math.max(8, rect.top - popHeight - 4)
                    : Math.min(window.innerHeight - popHeight - 8, rect.bottom + 4);
                const leftPx = clamp(rect.right - popWidth, 8, Math.max(8, window.innerWidth - popWidth - 8));

                portalEl.style.top = `${Math.round(topPx)}px`;
                portalEl.style.left = `${Math.round(leftPx)}px`;
                trigger.setAttribute('aria-expanded', 'true');

                const selectedEl = listEl.querySelector('.ag-tr-dd-item.is-selected');
                if (selectedEl && typeof selectedEl.scrollIntoView === 'function') {
                    selectedEl.scrollIntoView({ block: 'nearest' });
                }
                if (searchInput) {
                    try {
                        searchInput.focus({ preventScroll: true });
                    } catch {}
                }

                activeDropdown = { trigger, close: closeMenu };

                onDocPointerDown = (ev) => {
                    if (trigger.contains(ev.target)) return;
                    if (portalEl && portalEl.contains(ev.target)) return;
                    closeMenu();
                };
                onDocKeyDown = (ev) => {
                    if (ev.key === 'Escape') {
                        ev.stopPropagation();
                        closeMenu();
                        try { trigger.focus({ preventScroll: true }); } catch {}
                    }
                };
                onWinResize = () => closeMenu();
                onScrollerScroll = (ev) => {
                    if (portalEl && (ev.target === portalEl || portalEl.contains(ev.target))) return;
                    closeMenu();
                };

                document.addEventListener('pointerdown', onDocPointerDown, true);
                document.addEventListener('keydown', onDocKeyDown, true);
                window.addEventListener('resize', onWinResize);
                document.addEventListener('scroll', onScrollerScroll, true);
            }

            trigger.addEventListener('click', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                openMenu();
            });

            updateTriggerDisplay();

            trigger.setValue = (v) => {
                currentVal = v || '';
                updateTriggerDisplay();
            };
            trigger.getValue = () => currentVal;
            trigger.setOptions = (nextOpts, nextVal) => {
                currentOptions = Array.isArray(nextOpts) ? nextOpts.slice() : [];
                if (nextVal !== undefined) currentVal = nextVal || '';
                updateTriggerDisplay();
                if (portalEl) closeMenu();
            };
            trigger.setDisabled = (flag) => {
                currentDisabled = Boolean(flag);
                updateTriggerDisplay();
                if (trigger.disabled && portalEl) closeMenu();
            };
            return trigger;
        }

        function createInputControl(value, type, placeholder, onInput) {
            const inp = document.createElement('input');
            inp.className = 'ag-tr-input';
            inp.type = type || 'text';
            inp.value = value || '';
            if (placeholder) inp.placeholder = placeholder;
            inp.addEventListener('input', () => onInput(inp.value));
            return inp;
        }

        function isSavedOpenaiReady(cfg) {
            return Boolean(cfg && cfg.provider === 'openai' && cfg.hasOpenaiApiKey && cfg.openaiModel);
        }

        function hasOpenaiKeyInput(draft) {
            return Boolean(draft && ((draft.openaiApiKey && draft.openaiApiKey.trim()) || (draft.hasOpenaiApiKey && !draft.clearOpenaiApiKey)));
        }

        function ensureSettingsSkeleton(panelEl) {
            if (panelEl.__ui) return panelEl.__ui;

            const outer = document.createElement('div');
            outer.className = 'p-6 flex flex-col gap-5 w-full max-w-2xl mx-auto';

            const header = document.createElement('div');
            header.className = 'flex flex-col gap-1.5 w-full mb-1 bg-transparent';

            const titleRow = document.createElement('div');
            titleRow.className = 'flex items-center gap-2.5';
            const title = document.createElement('h2');
            title.className = 'text-2xl m-0 font-medium truncate text-foreground';
            title.textContent = '插件翻译';
            const badgeEl = document.createElement('span');
            badgeEl.className = 'ag-tr-badge';
            titleRow.appendChild(title);
            titleRow.appendChild(badgeEl);

            const descEl = document.createElement('div');
            descEl.className = 'text-xs text-muted-foreground leading-relaxed bg-transparent';
            descEl.textContent = '按需翻译插件详情页的英文文档与技能说明，配置保存在本地用户目录。';
            header.appendChild(titleRow);
            header.appendChild(descEl);
            outer.appendChild(header);

            const body = document.createElement('div');
            body.className = 'flex flex-col gap-6 w-full';

            // 分区 1：常规
            const providerDd = createDropdownControl({
                value: 'auto',
                options: [
                    { value: 'auto', label: '免费公共接口', subtitle: 'Google / MyMemory 自动降级' },
                    { value: 'openai', label: 'OpenAI 兼容接口', subtitle: 'DeepSeek、通义千问、中转站等' },
                    { value: 'gemini', label: 'Google Gemini', subtitle: 'Gemini 原生接口' },
                    { value: 'ollama', label: '本地 Ollama', subtitle: '本机或局域网开源模型' },
                ],
                minWidth: 184,
                maxWidth: 250,
                onChange: (v) => {
                    if (!settingsDraft) return;
                    settingsDraft.provider = v;
                    if (v === 'openai') {
                        openaiConnectionVerified = isSavedOpenaiReady(cachedConfig) &&
                            settingsDraft.openaiBaseUrl === cachedConfig.openaiBaseUrl &&
                            hasOpenaiKeyInput(settingsDraft) &&
                            !settingsDraft.openaiApiKey.trim();
                    }
                    ui.updatePresetHighlights();
                    ui.renderApiSectionRows();
                    ui.updateStatusUI();
                },
            });

            const segWrap = document.createElement('div');
            segWrap.className = 'ag-tr-seg';
            const segBtns = {};
            for (const [val, label] of [['chinese', '仅中文'], ['bilingual', '双语对照']]) {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'ag-tr-seg-btn';
                b.textContent = label;
                b.addEventListener('click', () => {
                    if (!settingsDraft) return;
                    settingsDraft.displayMode = val;
                    ui.updateSegmentedMode();
                });
                segBtns[val] = b;
                segWrap.appendChild(b);
            }

            const presetBox = document.createElement('div');
            presetBox.className = 'flex flex-wrap gap-1.5';
            const presetBtns = {};
            for (const [k, label] of [
                ['deepseek', 'DeepSeek'],
                ['qwen', '通义千问'],
                ['gemini', 'Gemini Flash'],
                ['openai_custom', 'OpenAI 兼容'],
                ['ollama', 'Ollama'],
            ]) {
                const chip = document.createElement('button');
                chip.type = 'button';
                chip.className = 'ag-tr-chip';
                chip.textContent = label;
                chip.addEventListener('click', () => {
                    if (!settingsDraft) return;
                    const p = PRESETS[k];
                    if (k === 'openai_custom') {
                        settingsDraft.provider = 'openai';
                        if (!settingsDraft.openaiBaseUrl || BUILTIN_OPENAI_URLS.has(settingsDraft.openaiBaseUrl.trim())) {
                            settingsDraft.openaiBaseUrl = '';
                            settingsDraft.openaiModel = '';
                            settingsDraft.openaiModels = [];
                        }
                        openaiConnectionVerified = false;
                        providerDd.setValue(settingsDraft.provider);
                        settingsStatusText = '已切换为 OpenAI 兼容接口，请填写 API Base URL 与 API Key 后点击「测试连接并获取模型」。';
                        settingsStatusType = '';
                        ui.updatePresetHighlights();
                        ui.renderApiSectionRows();
                        ui.updateStatusUI();
                        if (baseUrlInputRef && !settingsDraft.openaiBaseUrl) {
                            try { baseUrlInputRef.focus({ preventScroll: true }); } catch {}
                        }
                        return;
                    }
                    const baseChanged = p.provider === 'openai' && settingsDraft.openaiBaseUrl !== p.openaiBaseUrl;
                    if (baseChanged) {
                        settingsDraft.openaiModel = '';
                        settingsDraft.openaiModels = [];
                    }
                    Object.assign(settingsDraft, p);
                    if (p.provider === 'openai') {
                        openaiConnectionVerified = false;
                    }
                    providerDd.setValue(settingsDraft.provider);
                    settingsStatusText = p.provider === 'openai'
                        ? `已填充 ${label} 接口地址，请填写 API Key 并点击「测试连接并获取模型」。`
                        : `已填充 ${label} 接口模板，可测试连接后保存。`;
                    settingsStatusType = '';
                    ui.updatePresetHighlights();
                    ui.renderApiSectionRows();
                    ui.updateStatusUI();
                });
                presetBtns[k] = chip;
                presetBox.appendChild(chip);
            }

            body.appendChild(createSettingsSection('常规', [
                createSettingsRow(
                    '翻译引擎',
                    '选择用于翻译插件详情的服务后端。',
                    providerDd
                ),
                createSettingsRow(
                    '默认视图',
                    '翻译完成后默认显示的阅读方式，可在右侧胶囊随时切换。',
                    segWrap
                ),
                createSettingsRow(
                    '快捷模板',
                    '快速切换常见服务商，或使用通用 OpenAI 兼容接口。',
                    presetBox
                ),
            ]));

            // 分区 2：接口配置（仅动态局部刷新内部行）
            const apiSec = createSettingsSection('接口配置', []);
            body.appendChild(apiSec);

            // 分区 3：保存与缓存
            const actionGroup = document.createElement('div');
            actionGroup.className = 'flex items-center gap-2';

            const testBtn = document.createElement('button');
            testBtn.type = 'button';
            testBtn.className = 'ag-tr-btn';
            const saveBtn = document.createElement('button');
            saveBtn.type = 'button';
            saveBtn.className = 'ag-tr-btn ag-tr-btn-primary';
            saveBtn.textContent = '保存配置';
            actionGroup.appendChild(testBtn);
            actionGroup.appendChild(saveBtn);

            const saveRow = createSettingsRow('保存配置', '修改配置后可测试连接并保存生效。', actionGroup);
            const statusBannerEl = document.createElement('div');
            statusBannerEl.className = 'ag-tr-status-banner';
            statusBannerEl.style.display = 'none';

            const clearBtn = document.createElement('button');
            clearBtn.type = 'button';
            clearBtn.className = 'ag-tr-btn';
            clearBtn.textContent = '清空缓存';
            const cacheRow = createSettingsRow('本地缓存', '', clearBtn);

            const connSec = createSettingsSection('保存与缓存', [saveRow, cacheRow]);
            connSec.__cardEl.insertBefore(statusBannerEl, saveRow);
            body.appendChild(connSec);

            outer.appendChild(body);
            panelEl.appendChild(outer);

            let isTesting = false;
            let isSaving = false;
            let isClearing = false;
            let baseUrlInputRef = null;
            let openaiTestBtnRef = null;
            let openaiModelDdRef = null;

            async function runConnectionTest() {
                if (!settingsDraft || isTesting) return;
                const draft = settingsDraft;
                const prevModels = Array.isArray(draft.openaiModels) ? draft.openaiModels.join('\0') : '';
                const prevModel = draft.openaiModel || '';
                isTesting = true;
                settingsStatusType = '';
                settingsStatusText = draft.provider === 'openai' ? '正在测试连接并拉取模型列表...' : '正在测试连接...';
                ui.updateStatusUI();
                try {
                    const res = await window.__agTrBridge.testConfig(draft);
                    if (Array.isArray(res && res.models) && res.models.length > 0) {
                        draft.openaiModels = res.models;
                        draft.openaiModel = (prevModel && res.models.includes(prevModel))
                            ? prevModel
                            : (res.selectedModel || res.models[0] || '');
                    }
                    if (draft.provider === 'openai') {
                        openaiConnectionVerified = Boolean(res && res.ok && draft.openaiModel);
                    }
                    if (res && res.ok) {
                        settingsStatusType = 'ok';
                        settingsStatusText = res.models
                            ? `已读取 ${res.models.length} 个模型并验证成功 (${res.providerUsed}, ${res.latencyMs}ms)`
                            : `连接成功 (${res.providerUsed}, ${res.latencyMs}ms): ${res.sample}`;
                    } else {
                        settingsStatusType = 'err';
                        settingsStatusText = res && res.models
                            ? `已读取 ${res.models.length} 个模型，但试译失败: ${res.error || '未知错误'}`
                            : `测试失败: ${(res && res.error) || '未知错误'}`;
                    }
                } catch (err) {
                    if (draft.provider === 'openai') {
                        openaiConnectionVerified = false;
                    }
                    settingsStatusType = 'err';
                    settingsStatusText = `测试异常: ${(err && err.message) || '未知错误'}`;
                } finally {
                    isTesting = false;
                }
                const nextModels = Array.isArray(draft.openaiModels) ? draft.openaiModels.join('\0') : '';
                if (nextModels !== prevModels || (draft.openaiModel || '') !== prevModel) {
                    ui.renderApiSectionRows();
                }
                ui.updateStatusUI();
            }

            const ui = {
                badgeEl,
                providerDd,
                segBtns,
                presetBtns,
                apiCardEl: apiSec.__cardEl,
                statusBannerEl,
                testBtn,
                saveBtn,
                clearBtn,
                saveDescEl: saveRow.__descEl,
                cacheDescEl: cacheRow.__descEl,

                updateHeaderBadgeAndCache() {
                    const draft = settingsDraft || cachedConfig;
                    const isKeychain = draft.keyStorage === 'os-keychain';
                    badgeEl.textContent = isKeychain ? '密钥链加密' : '本机 0600 保护';
                    badgeEl.title = isKeychain
                        ? 'API Key 经系统密钥链 / DPAPI 加密保存，不回传明文'
                        : 'API Key 仅以 0600 权限保存于本机，不回传明文';
                    if (ui.cacheDescEl) {
                        ui.cacheDescEl.textContent = `当前已缓存 ${cachedSize} 条译文，清空后将重新请求翻译。`;
                    }
                },

                updateSegmentedMode() {
                    const mode = (settingsDraft && settingsDraft.displayMode) || 'chinese';
                    for (const [k, btn] of Object.entries(segBtns)) {
                        btn.classList.toggle('is-active', k === mode);
                    }
                },

                updatePresetHighlights() {
                    const draft = settingsDraft || cachedConfig;
                    const curBase = (draft.openaiBaseUrl || '').trim();
                    for (const [k, btn] of Object.entries(presetBtns)) {
                        let match = false;
                        if (k === 'openai_custom') {
                            match = draft.provider === 'openai' && !BUILTIN_OPENAI_URLS.has(curBase);
                        } else {
                            const p = PRESETS[k];
                            match = draft.provider === p.provider &&
                                (p.provider !== 'openai' || curBase === p.openaiBaseUrl);
                        }
                        btn.classList.toggle('is-active', Boolean(match));
                    }
                },

                updateStatusUI() {
                    const draft = settingsDraft || cachedConfig;
                    const isOpenai = draft.provider === 'openai';
                    const hasBaseUrl = Boolean(draft.openaiBaseUrl && draft.openaiBaseUrl.trim());
                    const hasKey = hasOpenaiKeyInput(draft);

                    if (isOpenai) {
                        testBtn.style.display = 'none';
                        if (openaiTestBtnRef) {
                            openaiTestBtnRef.disabled = isTesting || isSaving || !hasBaseUrl || !hasKey;
                            openaiTestBtnRef.textContent = isTesting ? '测试中...' : '测试连接并获取模型';
                        }
                        const canSave = !isSaving && !isTesting && hasBaseUrl && hasKey && openaiConnectionVerified && Boolean(draft.openaiModel);
                        saveBtn.disabled = !canSave;
                        if (ui.saveDescEl) {
                            if (!hasBaseUrl || !hasKey) {
                                ui.saveDescEl.textContent = '步骤 1: 请先填写 API Base URL 与 API Key。';
                            } else if (!openaiConnectionVerified) {
                                ui.saveDescEl.textContent = '步骤 2: 请先点击上方「测试连接并获取模型」完成验证。';
                            } else if (!draft.openaiModel) {
                                ui.saveDescEl.textContent = '步骤 3: 请从上方「可用模型」列表中选择一个模型。';
                            } else {
                                ui.saveDescEl.textContent = '验证已通过，点击保存配置落盘生效。';
                            }
                        }
                    } else {
                        testBtn.style.display = 'inline-flex';
                        testBtn.disabled = isTesting || isSaving;
                        testBtn.textContent = isTesting ? '测试中...' : '测试连接';
                        saveBtn.disabled = isSaving || isTesting;
                        if (ui.saveDescEl) {
                            ui.saveDescEl.textContent = '修改配置后可测试连接并保存生效。';
                        }
                    }

                    clearBtn.disabled = isClearing;
                    saveBtn.textContent = isSaving ? '保存中...' : '保存配置';
                    clearBtn.textContent = isClearing ? '清空中...' : '清空缓存';

                    if (settingsStatusText) {
                        statusBannerEl.textContent = settingsStatusText;
                        statusBannerEl.className = 'ag-tr-status-banner' +
                            (settingsStatusType === 'ok' ? ' is-ok' : settingsStatusType === 'err' ? ' is-err' : '');
                        statusBannerEl.style.display = 'block';
                    } else {
                        statusBannerEl.style.display = 'none';
                    }
                },

                renderApiSectionRows() {
                    const draft = settingsDraft || cachedConfig;
                    const card = ui.apiCardEl;
                    closeActiveDropdown();
                    while (card.firstChild) card.removeChild(card.firstChild);
                    baseUrlInputRef = null;
                    openaiTestBtnRef = null;
                    openaiModelDdRef = null;

                    function createApiKeyRow(label, keyField, hasField, maskedField, clearField, defaultPlaceholder) {
                        const keyWrap = document.createElement('div');
                        keyWrap.className = 'ag-tr-key-wrap';
                        const hasSaved = Boolean(draft[hasField]);
                        const placeholder = hasSaved
                            ? `已保存 (${draft[maskedField] || '****'})，留空不变`
                            : defaultPlaceholder;
                        keyWrap.appendChild(createInputControl(draft[keyField], showApiKeyPlain ? 'text' : 'password', placeholder, (v) => {
                            draft[keyField] = v;
                            if (v.trim()) draft[clearField] = false;
                            if (draft.provider === 'openai') {
                                openaiConnectionVerified = false;
                                ui.updateStatusUI();
                            }
                        }));
                        const toggleBtn = document.createElement('button');
                        toggleBtn.type = 'button';
                        toggleBtn.className = 'ag-tr-btn';
                        toggleBtn.textContent = showApiKeyPlain ? '隐藏' : '显示';
                        toggleBtn.addEventListener('click', () => {
                            showApiKeyPlain = !showApiKeyPlain;
                            ui.renderApiSectionRows();
                            ui.updateStatusUI();
                        });
                        keyWrap.appendChild(toggleBtn);
                        if (hasSaved || draft[keyField]) {
                            const clearKeyBtn = document.createElement('button');
                            clearKeyBtn.type = 'button';
                            clearKeyBtn.className = 'ag-tr-btn';
                            clearKeyBtn.textContent = '清除';
                            clearKeyBtn.addEventListener('click', () => {
                                draft[keyField] = '';
                                draft[clearField] = true;
                                draft[hasField] = false;
                                draft[maskedField] = '';
                                if (draft.provider === 'openai') {
                                    openaiConnectionVerified = false;
                                    draft.openaiModel = '';
                                    draft.openaiModels = [];
                                }
                                settingsStatusType = '';
                                settingsStatusText = '已清除密钥草稿。';
                                ui.renderApiSectionRows();
                                ui.updateStatusUI();
                            });
                            keyWrap.appendChild(clearKeyBtn);
                        }
                        const keySecDesc = draft.keyStorage === 'os-keychain'
                            ? '经系统密钥链/DPAPI 加密保存，不回传明文。'
                            : '仅以 0600 权限保存在本机，不回传明文。';
                        return createSettingsRow(label, keySecDesc, keyWrap);
                    }

                    if (draft.provider === 'auto') {
                        card.appendChild(createSettingsRow(
                            'MyMemory 邮箱 (可选)',
                            '免费降级接口使用，填写后可提升每日字符配额。',
                            createInputControl(draft.myMemoryEmail, 'text', 'example@domain.com', (v) => {
                                draft.myMemoryEmail = v;
                            })
                        ));
                    } else if (draft.provider === 'openai') {
                        const baseUrlInput = createInputControl(draft.openaiBaseUrl, 'text', 'https://api.example.com/v1', (v) => {
                            if (v === draft.openaiBaseUrl) return;
                            draft.openaiBaseUrl = v;
                            openaiConnectionVerified = false;
                            draft.openaiModel = '';
                            draft.openaiModels = [];
                            if (openaiModelDdRef) openaiModelDdRef.setOptions([], '');
                            ui.updatePresetHighlights();
                            ui.updateStatusUI();
                        });
                        baseUrlInputRef = baseUrlInput;
                        card.appendChild(createSettingsRow(
                            'API Base URL',
                            'OpenAI 兼容接口地址，通常以 /v1 结尾。',
                            baseUrlInput
                        ));
                        card.appendChild(createApiKeyRow(
                            'API Key',
                            'openaiApiKey',
                            'hasOpenaiApiKey',
                            'openaiApiKeyMasked',
                            'clearOpenaiApiKey',
                            'sk-...'
                        ));

                        const inlineTestBtn = document.createElement('button');
                        inlineTestBtn.type = 'button';
                        inlineTestBtn.className = 'ag-tr-btn';
                        inlineTestBtn.textContent = isTesting ? '测试中...' : '测试连接并获取模型';
                        inlineTestBtn.disabled = isTesting || isSaving || !Boolean(draft.openaiBaseUrl && draft.openaiBaseUrl.trim()) || !hasOpenaiKeyInput(draft);
                        inlineTestBtn.addEventListener('click', () => {
                            void runConnectionTest();
                        });
                        openaiTestBtnRef = inlineTestBtn;
                        card.appendChild(createSettingsRow(
                            '连接测试',
                            '验证接口与 API Key，并拉取可用模型列表。',
                            inlineTestBtn
                        ));

                        const modelList = Array.isArray(draft.openaiModels) ? draft.openaiModels.slice() : [];
                        if (draft.openaiModel && !modelList.includes(draft.openaiModel)) {
                            modelList.unshift(draft.openaiModel);
                        }
                        const modelDd = createDropdownControl({
                            value: draft.openaiModel,
                            options: modelList.map((id) => ({ value: id, label: id })),
                            placeholder: '请先测试连接获取模型',
                            disabled: modelList.length === 0,
                            searchable: true,
                            minWidth: 210,
                            maxWidth: 260,
                            onChange: (val) => {
                                draft.openaiModel = val;
                                ui.updateStatusUI();
                            },
                        });
                        openaiModelDdRef = modelDd;
                        card.appendChild(createSettingsRow(
                            '可用模型',
                            '从拉取的列表中选择模型，优先推荐最新一代低延迟非推理模型（如 Flash / Nano / Mini 系列）。',
                            modelDd
                        ));
                    } else if (draft.provider === 'gemini') {
                        card.appendChild(createApiKeyRow(
                            'API Key',
                            'geminiApiKey',
                            'hasGeminiApiKey',
                            'geminiApiKeyMasked',
                            'clearGeminiApiKey',
                            'AIza...'
                        ));
                        card.appendChild(createSettingsRow(
                            '模型名称',
                            '推荐使用响应更快的 Flash 系列模型。',
                            createInputControl(draft.geminiModel, 'text', 'gemini-flash-latest', (v) => {
                                draft.geminiModel = v;
                            })
                        ));
                    } else if (draft.provider === 'ollama') {
                        card.appendChild(createSettingsRow(
                            '服务地址',
                            '本地或局域网 Ollama 服务地址。',
                            createInputControl(draft.ollamaBaseUrl, 'text', 'http://127.0.0.1:11434', (v) => {
                                draft.ollamaBaseUrl = v;
                            })
                        ));
                        card.appendChild(createSettingsRow(
                            '模型名称',
                            '已在 Ollama 中拉取的本地模型名。',
                            createInputControl(draft.ollamaModel, 'text', 'qwen3:8b', (v) => {
                                draft.ollamaModel = v;
                            })
                        ));
                    }
                },

                syncAll() {
                    const draft = settingsDraft || cachedConfig;
                    providerDd.setValue(draft.provider);
                    ui.updateHeaderBadgeAndCache();
                    ui.updateSegmentedMode();
                    ui.updatePresetHighlights();
                    ui.renderApiSectionRows();
                    ui.updateStatusUI();
                },
            };

            testBtn.addEventListener('click', () => {
                void runConnectionTest();
            });

            saveBtn.addEventListener('click', async () => {
                if (!settingsDraft || isSaving) return;
                const draft = settingsDraft;
                isSaving = true;
                ui.updateStatusUI();
                try {
                    const res = await window.__agTrBridge.setConfig(draft);
                    if (res && res.ok && res.config) {
                        cachedConfig = res.config;
                        cachedSize = res.cacheSize || 0;
                        settingsDraft = Object.assign({}, cachedConfig);
                        openaiConnectionVerified = isSavedOpenaiReady(cachedConfig);
                        activeErrorText = '';
                        activeErrorNeedsConfig = false;
                        settingsStatusType = 'ok';
                        settingsStatusText = '配置已保存。';
                        ui.renderApiSectionRows();
                        ui.updateHeaderBadgeAndCache();
                    } else {
                        settingsStatusType = 'err';
                        settingsStatusText = '保存失败，请重试。';
                    }
                } catch {
                    settingsStatusType = 'err';
                    settingsStatusText = '保存异常，请重试。';
                } finally {
                    isSaving = false;
                }
                ui.updateStatusUI();
                renderToolbar();
            });

            clearBtn.addEventListener('click', async () => {
                if (isClearing) return;
                isClearing = true;
                ui.updateStatusUI();
                try {
                    const res = await window.__agTrBridge.clearCache();
                    cachedSize = res && typeof res.cacheSize === 'number' ? res.cacheSize : 0;
                    settingsStatusType = 'ok';
                    settingsStatusText = '本地翻译缓存已清空。';
                    ui.updateHeaderBadgeAndCache();
                } catch {} finally {
                    isClearing = false;
                }
                ui.updateStatusUI();
            });

            panelEl.__ui = ui;
            return ui;
        }

        function renderSettingsPanelContent(panelEl) {
            if (!panelEl) return;
            if (!settingsDraft) settingsDraft = Object.assign({}, cachedConfig);
            const ui = ensureSettingsSkeleton(panelEl);
            ui.syncAll();
        }

        function setNavVisualState(navBtn, isActive) {
            if (!navBtn) return;
            const span = navBtn.querySelector('[data-ag-tr-nav-label]') || navBtn.querySelector('span:not(.google-symbols)');
            const icon = navBtn.querySelector('[data-ag-tr-nav-icon]');
            if (isActive) {
                navBtn.classList.add('bg-sidebar-secondary');
                navBtn.classList.remove('hover:bg-sidebar-muted');
                for (const el of [span, icon]) {
                    if (!el) continue;
                    el.classList.add('text-foreground');
                    el.classList.remove('text-secondary-foreground');
                }
            } else {
                navBtn.classList.remove('bg-sidebar-secondary');
                navBtn.classList.add('hover:bg-sidebar-muted');
                for (const el of [span, icon]) {
                    if (!el) continue;
                    el.classList.remove('text-foreground');
                    el.classList.add('text-secondary-foreground');
                }
            }
        }

        function deactivatePluginTranslatorSettings() {
            closeActiveDropdown();
            settingsPanelActive = false;
            const navBtn = document.getElementById(NAV_BTN_ID);
            setNavVisualState(navBtn, false);
            for (const el of document.querySelectorAll(`.${NAV_ACTIVE_CLASS}`)) {
                el.classList.remove(NAV_ACTIVE_CLASS);
            }
            for (const el of document.querySelectorAll(`.${PANE_ACTIVE_CLASS}`)) {
                el.classList.remove(PANE_ACTIVE_CLASS);
            }
            const panelEl = document.getElementById(SETTINGS_PANEL_ID);
            if (panelEl) panelEl.style.display = 'none';
        }

        function activatePluginTranslatorSettings() {
            ensurePageStyle();
            const ctx = getSettingsContext();
            if (!ctx) return false;

            settingsPanelActive = true;
            settingsStatusText = '';
            settingsStatusType = '';
            settingsDraft = Object.assign({}, cachedConfig);
            openaiConnectionVerified = isSavedOpenaiReady(cachedConfig);

            const navBtn = document.getElementById(NAV_BTN_ID);
            setNavVisualState(navBtn, true);
            ctx.sidebarRoot.classList.add(NAV_ACTIVE_CLASS);
            ctx.growContainer.classList.add(PANE_ACTIVE_CLASS);

            let panelEl = document.getElementById(SETTINGS_PANEL_ID);
            if (!panelEl) {
                panelEl = document.createElement('div');
                panelEl.id = SETTINGS_PANEL_ID;
                panelEl.setAttribute('data-ag-localization-skip', 'true');
            }
            if (panelEl.parentElement !== ctx.growContainer) {
                ctx.growContainer.appendChild(panelEl);
            }
            panelEl.style.display = 'block';
            renderSettingsPanelContent(panelEl);
            ctx.scroller.scrollTop = 0;

            void window.__agTrBridge.getConfig()
                .then((res) => {
                    if (!res || !res.ok || !res.config) return;
                    const prevStorage = cachedConfig.keyStorage;
                    const prevHasOpenai = cachedConfig.hasOpenaiApiKey;
                    const prevHasGemini = cachedConfig.hasGeminiApiKey;
                    cachedConfig = res.config;
                    cachedSize = res.cacheSize || 0;
                    if (!settingsPanelActive) return;
                    if (settingsDraft) {
                        settingsDraft.keyStorage = cachedConfig.keyStorage;
                        settingsDraft.hasOpenaiApiKey = cachedConfig.hasOpenaiApiKey;
                        settingsDraft.openaiApiKeyMasked = cachedConfig.openaiApiKeyMasked;
                        settingsDraft.hasGeminiApiKey = cachedConfig.hasGeminiApiKey;
                        settingsDraft.geminiApiKeyMasked = cachedConfig.geminiApiKeyMasked;
                        if (
                            !openaiConnectionVerified &&
                            isSavedOpenaiReady(cachedConfig) &&
                            !settingsDraft.openaiApiKey.trim() &&
                            !settingsDraft.clearOpenaiApiKey &&
                            settingsDraft.openaiBaseUrl === cachedConfig.openaiBaseUrl &&
                            settingsDraft.openaiModel === cachedConfig.openaiModel
                        ) {
                            openaiConnectionVerified = true;
                        }
                    }
                    const ui = panelEl.__ui;
                    if (ui) {
                        ui.updateHeaderBadgeAndCache();
                        if (prevStorage !== cachedConfig.keyStorage || prevHasOpenai !== cachedConfig.hasOpenaiApiKey || prevHasGemini !== cachedConfig.hasGeminiApiKey) {
                            ui.renderApiSectionRows();
                        }
                        ui.updateStatusUI();
                    }
                })
                .catch(() => {});

            return true;
        }

        function wireSidebarDeactivation(ctx) {
            if (!wiredContainers.has(ctx.navContainer)) {
                wiredContainers.add(ctx.navContainer);
                ctx.navContainer.addEventListener('click', (ev) => {
                    const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
                    if (!btn || btn.id === NAV_BTN_ID) return;
                    if (settingsPanelActive) {
                        deactivatePluginTranslatorSettings();
                    }
                }, true);
            }
            const sidebarRoot = ctx.sidebarRoot;
            if (sidebarRoot && !wiredContainers.has(sidebarRoot)) {
                wiredContainers.add(sidebarRoot);
                sidebarRoot.addEventListener('click', (ev) => {
                    const btn = ev.target && ev.target.closest ? ev.target.closest('[data-testid^="settings-nav-item-"], button') : null;
                    if (!btn || btn.id === NAV_BTN_ID) return;
                    if (btn.closest && btn.closest('input, [data-settings-search="true"]')) return;
                    if (settingsPanelActive) {
                        deactivatePluginTranslatorSettings();
                    }
                }, true);
                sidebarRoot.addEventListener('input', (ev) => {
                    if (ev.target && ev.target.matches && ev.target.matches('input[data-settings-search="true"]') && settingsPanelActive) {
                        deactivatePluginTranslatorSettings();
                    }
                }, true);
            }
        }

        function syncSettingsIntegration() {
            const ctx = getSettingsContext();
            if (!ctx) {
                const orphanNav = document.getElementById(NAV_WRAP_ID) || document.getElementById(NAV_BTN_ID);
                if (orphanNav && orphanNav.parentElement) orphanNav.parentElement.removeChild(orphanNav);
                if (settingsPanelActive) settingsPanelActive = false;
                return false;
            }

            ensurePageStyle();
            wireSidebarDeactivation(ctx);

            let navBtn = document.getElementById(NAV_BTN_ID);
            if (!navBtn) {
                navBtn = document.createElement('button');
                navBtn.id = NAV_BTN_ID;
                navBtn.type = 'button';
                navBtn.setAttribute('data-ag-localization-skip', 'true');
                const modelsCls = typeof ctx.modelsBtn.className === 'string' ? ctx.modelsBtn.className : '';
                const gapMatch = modelsCls.match(/\bgap-\S+/);
                const gapCls = gapMatch ? gapMatch[0] : 'gap-1.5';
                navBtn.className = ctx.isDesktopWrapped
                    ? `flex items-center ${gapCls} w-full px-2 py-1 rounded-lg cursor-pointer border-none text-left transition-all outline-none hover:bg-sidebar-muted`
                    : `flex items-center ${gapCls} group mx-1 px-3 py-2.5 rounded-lg cursor-pointer border-none bg-transparent text-left outline-none transition-colors hover:bg-sidebar-muted`;

                const refIcon = ctx.modelsBtn.querySelector('.google-symbols, svg');
                let navIcon;
                if (refIcon && refIcon.classList && refIcon.classList.contains('google-symbols')) {
                    navIcon = document.createElement('span');
                    const filteredCls = Array.from(refIcon.classList)
                        .filter((c) => c !== 'text-foreground' && c !== 'text-secondary-foreground')
                        .join(' ');
                    navIcon.className = `${filteredCls || 'google-symbols text-[16px] leading-none shrink-0 transition-colors'} text-secondary-foreground group-hover/nav-item:text-foreground`;
                    navIcon.textContent = 'translate';
                } else {
                    navIcon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                    navIcon.setAttribute('viewBox', '0 0 24 24');
                    navIcon.setAttribute('fill', 'none');
                    navIcon.setAttribute('stroke', 'currentColor');
                    navIcon.setAttribute('stroke-width', (refIcon && refIcon.getAttribute('stroke-width')) || '1.8');
                    navIcon.setAttribute('stroke-linecap', 'round');
                    navIcon.setAttribute('stroke-linejoin', 'round');
                    navIcon.setAttribute('class', 'w-4 h-4 shrink-0 transition-colors text-secondary-foreground group-hover/nav-item:text-foreground');
                    for (const d of ['M5 8l6 6', 'M4 14l6-6 2-3', 'M2 5h12', 'M7 2h1', 'M22 22l-5-10-5 10', 'M14 18h6']) {
                        const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                        p.setAttribute('d', d);
                        navIcon.appendChild(p);
                    }
                }
                navIcon.setAttribute('aria-hidden', 'true');
                navIcon.setAttribute('data-ag-tr-nav-icon', 'true');
                navBtn.appendChild(navIcon);

                const labelSpan = document.createElement('span');
                labelSpan.setAttribute('data-ag-tr-nav-label', 'true');
                labelSpan.className = ctx.isDesktopWrapped
                    ? 'transition-colors select-none truncate flex-1 text-secondary-foreground group-hover/nav-item:text-foreground'
                    : 'flex-1 truncate text-foreground select-none';
                labelSpan.textContent = '插件翻译';
                navBtn.appendChild(labelSpan);

                navBtn.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    activatePluginTranslatorSettings();
                });
            }

            const expectedNode = ctx.isDesktopWrapped ? document.getElementById(NAV_WRAP_ID) : navBtn;
            if (!expectedNode || ctx.modelsAnchor.nextElementSibling !== expectedNode) {
                if (ctx.isDesktopWrapped) {
                    let navWrap = expectedNode;
                    if (!navWrap) {
                        navWrap = document.createElement('div');
                        navWrap.id = NAV_WRAP_ID;
                        navWrap.className = 'relative group/nav-item mx-2';
                        navWrap.setAttribute('data-ag-localization-skip', 'true');
                    }
                    if (navBtn.parentElement !== navWrap) {
                        navWrap.appendChild(navBtn);
                    }
                    ctx.modelsAnchor.insertAdjacentElement('afterend', navWrap);
                } else {
                    ctx.modelsAnchor.insertAdjacentElement('afterend', navBtn);
                }
            }

            setNavVisualState(navBtn, settingsPanelActive);
            if (settingsPanelActive) {
                ctx.sidebarRoot.classList.add(NAV_ACTIVE_CLASS);
                ctx.growContainer.classList.add(PANE_ACTIVE_CLASS);
                const panelEl = document.getElementById(SETTINGS_PANEL_ID);
                if (panelEl && panelEl.parentElement !== ctx.growContainer) {
                    ctx.growContainer.appendChild(panelEl);
                }
            }

            if (pendingOpenSettingsUntil > Date.now()) {
                pendingOpenSettingsUntil = 0;
                if (pendingOpenPollTimer) {
                    clearInterval(pendingOpenPollTimer);
                    pendingOpenPollTimer = null;
                }
                activatePluginTranslatorSettings();
            }
            return true;
        }

        function navigateToPluginTranslatorSettings() {
            if (syncSettingsIntegration()) {
                activatePluginTranslatorSettings();
                return;
            }

            pendingOpenSettingsUntil = Date.now() + 4000;
            const settingsBtn = document.querySelector('[data-testid="settings-button"]');
            if (settingsBtn && typeof settingsBtn.click === 'function') {
                settingsBtn.click();
            } else {
                const isMac = /mac/i.test(navigator.platform || '');
                window.dispatchEvent(new KeyboardEvent('keydown', {
                    key: ',',
                    code: 'Comma',
                    ctrlKey: !isMac,
                    metaKey: isMac,
                    bubbles: true,
                    cancelable: true,
                }));
            }

            if (pendingOpenPollTimer) clearInterval(pendingOpenPollTimer);
            pendingOpenPollTimer = setInterval(() => {
                if (syncSettingsIntegration()) {
                    return;
                }
                if (Date.now() > pendingOpenSettingsUntil) {
                    clearInterval(pendingOpenPollTimer);
                    pendingOpenPollTimer = null;
                    pendingOpenSettingsUntil = 0;
                    activeErrorText = '未能自动跳转，请手动打开应用设置 → 插件翻译。';
                    activeErrorNeedsConfig = false;
                    renderToolbar();
                }
            }, 80);
        }

        // ---------------------------------------------------------------------
        // 7. DOM 监听与 Tab 自动续译
        // ---------------------------------------------------------------------

        function sync() {
            const panel = findVisibleTabpanel();
            if (panel !== activePanel) {
                activePanel = panel;
                panelMutated = false;
                currentTabLabelledBy = panel ? (panel.getAttribute('aria-labelledby') || '') : '';
                activeErrorText = '';
                activeErrorNeedsConfig = false;
                if (panel && isMcpAppView(panel)) {
                    wireAppFrameLoad(panel);
                    const appSt = getPanelState(panel);
                    if (appSt.active && appSt.viewMode !== 'original' && !appSt.userRevertedToOriginal) {
                        ensureAppAutoSync(panel);
                    } else {
                        stopAppAutoSync();
                    }
                } else {
                    stopAppAutoSync();
                }
                if (panel && panel.getAttribute && panel.getAttribute('data-testid') === 'doc-row-modal') {
                    const bgTab = document.getElementById('plugin-detail-tabpanel');
                    const bgSt = bgTab ? panelStateMap.get(bgTab) : null;
                    if (bgSt && bgSt.active) {
                        const st = getPanelState(panel);
                        st.active = true;
                        st.viewMode = bgSt.viewMode;
                        void translatePanel(panel, false);
                    }
                }
                if (panel) {
                    const st = getPanelState(panel);
                    if (!st.active && !st.cacheChecked && !st.userRevertedToOriginal) {
                        void tryRestoreFromCache(panel);
                    }
                }
            } else if (panel) {
                const st = getPanelState(panel);
                if (!st.active && !st.cacheChecked && !st.userRevertedToOriginal) {
                    void tryRestoreFromCache(panel);
                } else if (isMcpAppView(panel)) {
                    if (st.active && !st.translating && st.viewMode !== 'original' && !st.userRevertedToOriginal) {
                        ensureAppAutoSync(panel);
                    } else {
                        stopAppAutoSync();
                    }
                } else {
                    const nextAttr = panel.getAttribute('aria-labelledby') || '';
                    if (nextAttr !== currentTabLabelledBy) {
                        currentTabLabelledBy = nextAttr;
                        if (st.active) {
                            st.cacheOnlyRestored = false;
                            void translatePanel(panel, false);
                        }
                    } else if (st.active && !st.translating && !st.cacheOnlyRestored && panelMutated) {
                        const targets = collectTranslatableBlocks(panel);
                        const hasUntranslated = targets.some((item) => {
                            const rec = blockRecordMap.get(item.el);
                            return !rec || rec.srcText !== item.text || !rec.spanEl || rec.spanEl.parentElement !== item.el;
                        });
                        if (hasUntranslated) {
                            void translatePanel(panel, false);
                        }
                    }
                }
                panelMutated = false;
            } else {
                stopAppAutoSync();
            }
            syncSettingsIntegration();
            renderToolbar();
        }

        function scheduleSync() {
            if (syncTimer) return;
            syncTimer = setTimeout(() => {
                syncTimer = null;
                sync();
            }, 250);
        }

        function scheduleAlign(fromScroll) {
            if (!activePanel || !toolbarHost || toolbarHost.style.display === 'none') return;
            if (fromScroll && toolbarPos.dockedRight && toolbarPos.topPx !== null) return;
            if (rafAlignId !== null) return;
            rafAlignId = requestAnimationFrame(() => {
                rafAlignId = null;
                alignToolbar();
            });
        }

        const observer = new MutationObserver((mutations) => {
            const hasModelsNav = document.querySelector('[data-testid="settings-nav-item-Models"]');
            const hasTrNav = document.getElementById(NAV_BTN_ID);
            if ((hasModelsNav && !hasTrNav) || (!hasModelsNav && hasTrNav)) {
                syncSettingsIntegration();
            }

            let relevant = false;
            for (const m of mutations) {
                const t = m.target;
                if (!t || t.nodeType !== 1) {
                    relevant = true;
                    if (activePanel && t.parentElement && activePanel.contains(t.parentElement)) {
                        panelMutated = true;
                    }
                    continue;
                }
                if (t.id === TOOLBAR_HOST_ID || t.id === SETTINGS_PANEL_ID || t.id === DROPDOWN_PORTAL_ID || t.id === NAV_WRAP_ID || t.id === NAV_BTN_ID || t.id === STYLE_ID) continue;
                if (t.closest && (t.closest(`#${TOOLBAR_HOST_ID}`) || t.closest(`#${SETTINGS_PANEL_ID}`) || t.closest(`#${DROPDOWN_PORTAL_ID}`) || t.closest(`#${NAV_WRAP_ID}`) || t.closest(`.${BILINGUAL_CLASS}`))) {
                    continue;
                }
                if (m.type === 'attributes' && m.attributeName === 'class' && t.classList && (t.classList.contains(HIDE_ORIG_CLASS) || t.classList.contains(ORIG_ONLY_CLASS) || t.classList.contains(ROW_DESC_CLASS) || t.classList.contains(NAV_ACTIVE_CLASS) || t.classList.contains(PANE_ACTIVE_CLASS))) {
                    continue;
                }
                relevant = true;
                if (activePanel && (activePanel === t || activePanel.contains(t))) {
                    panelMutated = true;
                }
            }
            if (activePanel && !activePanel.isConnected) {
                panelMutated = true;
            }
            if (relevant) scheduleSync();
        });
        if (document.body || document.documentElement) {
            observer.observe(document.body || document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['aria-labelledby', 'aria-selected', 'hidden'],
            });
        }

        window.addEventListener('resize', () => scheduleAlign(false), { passive: true });
        window.addEventListener('scroll', () => scheduleAlign(true), { passive: true, capture: true });

        window.__agTrBridge.getConfig()
            .then((res) => {
                if (res && res.ok && res.config) {
                    cachedConfig = res.config;
                    cachedSize = res.cacheSize || 0;
                }
            })
            .catch(() => {})
            .finally(() => {
                sync();
            });
    }

    const RENDERER_INJECT_SOURCE = `'use strict';(${rendererBootstrap.toString()})();`;

    function isTargetHubWebContents(wc) {
        if (!wc || wc.isDestroyed()) return false;
        const wcType = typeof wc.getType === 'function' ? wc.getType() : '';
        if (wcType === 'webview' || wcType === 'devtools' || wcType === 'remote' || wcType === 'offscreen' || wcType === 'backgroundPage') {
            return false;
        }
        if (hubUtils && typeof hubUtils.getLocalHubWindows === 'function' && typeof hubUtils.getHubWebContents === 'function') {
            try {
                const hubWins = hubUtils.getLocalHubWindows();
                if (Array.isArray(hubWins) && hubWins.length > 0) {
                    return hubWins.some((w) => hubUtils.getHubWebContents(w) === wc);
                }
            } catch {}
        }
        return true;
    }

    function injectIntoWebContents(wc) {
        if (!isTargetHubWebContents(wc)) return;
        const url = typeof wc.getURL === 'function' ? wc.getURL() : '';
        if (!LOCAL_ORIGIN_RE.test(url)) return;
        Promise.resolve(wc.executeJavaScript(RENDERER_INJECT_SOURCE, false)).catch((err) => {
            if (err && err.message) {
                console.warn('[ag-plugin-translator] renderer inject failed:', err.message);
            }
        });
    }

    app.on('web-contents-created', (_event, wc) => {
        wc.on('dom-ready', () => injectIntoWebContents(wc));
        wc.on('did-finish-load', () => injectIntoWebContents(wc));
    });

    try {
        const list = typeof webContents?.getAllWebContents === 'function'
            ? webContents.getAllWebContents()
            : BrowserWindow.getAllWindows().map((w) => !w.isDestroyed() && w.webContents).filter(Boolean);
        for (const wc of list) {
            injectIntoWebContents(wc);
        }
    } catch {}
})();
