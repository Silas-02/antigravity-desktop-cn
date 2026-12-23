const fs = require('fs');
const path = require('path');
const child_process = require('child_process');
const vm = require('vm');

// 从 Electron 系终端（DSH / VS Code 等）继承的 ELECTRON_RUN_AS_NODE 会让安装后
// 自动重启的 Antigravity 以纯 Node 模式启动并立即退出，这里在派生子进程前统一清理。
if (process.env.ELECTRON_RUN_AS_NODE) {
    delete process.env.ELECTRON_RUN_AS_NODE;
}

if (process.platform === 'win32') {
    const defaultNodePaths = [
        'C:\\Program Files\\nodejs',
        'C:\\Program Files (x86)\\nodejs',
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'node'),
        path.join(process.env.APPDATA || '', 'npm')
    ];
    for (const nodePath of defaultNodePaths) {
        if (fs.existsSync(nodePath)) {
            if (!process.env.PATH.includes(nodePath)) {
                process.env.PATH = `${nodePath};${process.env.PATH}`;
            }
        }
    }
}

const DICTS_FOLDER = 'dicts';

function parseCliToggleOption(flagName, withFlagName, noFlagName) {
    const args = process.argv.slice(2);
    const enableValues = new Set(['on', 'true', '1', 'yes', 'enable', 'enabled']);
    const disableValues = new Set(['off', 'false', '0', 'no', 'disable', 'disabled']);
    const eqPrefix = `${flagName}=`;
    let enabled = false;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === flagName || arg === withFlagName) {
            const next = args[i + 1];
            if (next && !next.startsWith('-')) {
                const lower = next.toLowerCase();
                if (enableValues.has(lower)) {
                    enabled = true;
                    i++;
                    continue;
                }
                if (disableValues.has(lower)) {
                    enabled = false;
                    i++;
                    continue;
                }
            }
            enabled = true;
        } else if (arg === noFlagName) {
            enabled = false;
        } else if (arg.startsWith(eqPrefix)) {
            const val = arg.slice(eqPrefix.length).toLowerCase();
            if (enableValues.has(val)) enabled = true;
            else if (disableValues.has(val)) enabled = false;
        }
    }
    return enabled;
}

const ENABLE_CONTEXT_MONITOR = parseCliToggleOption('--context-monitor', '--with-context-monitor', '--no-context-monitor');
const ENABLE_PLUGIN_TRANSLATOR = parseCliToggleOption('--plugin-translator', '--with-plugin-translator', '--no-plugin-translator');

const SIGNATURE_START = "'__ANTIGRAVITY_CHINESE_LOCALIZATION_START__';";
const SIGNATURE_END = "'__ANTIGRAVITY_CHINESE_LOCALIZATION_END__';";
const MENU_SIGNATURE_START = "'__ANTIGRAVITY_NATIVE_MENU_TRANSLATION_START__';";
const MENU_SIGNATURE_END = "'__ANTIGRAVITY_NATIVE_MENU_TRANSLATION_END__';";
const TRAY_SIGNATURE_START = "'__ANTIGRAVITY_TRAY_TRANSLATION_START__';";
const TRAY_SIGNATURE_END = "'__ANTIGRAVITY_TRAY_TRANSLATION_END__';";
const IPC_CONTEXT_MENU_SIGNATURE_START = "'__ANTIGRAVITY_IPC_CONTEXT_MENU_TRANSLATION_START__';";
const IPC_CONTEXT_MENU_SIGNATURE_END = "'__ANTIGRAVITY_IPC_CONTEXT_MENU_TRANSLATION_END__';";
const MAIN_SUBFRAME_SIGNATURE_START = "'__ANTIGRAVITY_MAIN_SUBFRAME_LOCALIZATION_START__';";
const MAIN_SUBFRAME_SIGNATURE_END = "'__ANTIGRAVITY_MAIN_SUBFRAME_LOCALIZATION_END__';";
const UTILS_SUBFRAME_SIGNATURE_START = "'__ANTIGRAVITY_UTILS_SUBFRAME_LOCALIZATION_START__';";
const UTILS_SUBFRAME_SIGNATURE_END = "'__ANTIGRAVITY_UTILS_SUBFRAME_LOCALIZATION_END__';";
const LEGACY_SIGNATURE_START = ['/', '* --- ANTIGRAVITY CHINESE LOCALIZATION START --- *', '/'].join('');
const LEGACY_SIGNATURE_END = ['/', '* --- ANTIGRAVITY CHINESE LOCALIZATION END --- *', '/'].join('');
const LEGACY_MENU_SIGNATURE_START = ['/', '/ =========================================='].join('');
const LEGACY_MENU_SIGNATURE_END = 'translateMenu(menu.items);';
const LEGACY_TRAY_SIGNATURE_START = ['/', '* --- TRAY TRANSLATION START --- *', '/'].join('');
const LEGACY_TRAY_SIGNATURE_END = ['/', '* --- TRAY TRANSLATION END --- *', '/'].join('');

function normalizeText(text) {
    if (!text) return "";
    return text.replace(/\s+/g, ' ')
               .trim()
               .replace(/’/g, "'")
               .replace(/‘/g, "'")
               .replace(/“/g, '"')
               .replace(/”/g, '"');
}

function loadDictionary() {
    const totalMap = {};
    const dictsDir = path.join(__dirname, DICTS_FOLDER);
    if (fs.existsSync(dictsDir)) {
        const files = fs.readdirSync(dictsDir).filter(file => file.endsWith('.json')).sort();
        for (const file of files) {
            try {
                const filePath = path.join(dictsDir, file);
                const fileContent = fs.readFileSync(filePath, 'utf-8');
                const data = JSON.parse(fileContent);
                for (const [k, v] of Object.entries(data)) {
                    const normK = normalizeText(k);
                    if (normK) totalMap[normK] = v;
                }
            } catch (e) {
                console.error(`[Localization] Failed to parse dictionary file ${file}:`, e.message);
            }
        }
    }
    delete totalMap[normalizeText('Antigravity')];
    return totalMap;
}

function generateJs() {
    const fullDict = loadDictionary();
    const longEntries = Object.entries(fullDict).filter(([k]) => k.length > 20).sort((a, b) => b[0].length - a[0].length);
    const longEntryWordIndexObj = Object.create(null);
    const longEntryFallbackArr = [];
    {
        const wordFreq = new Map();
        const entryWords = new Array(longEntries.length);
        for (let i = 0; i < longEntries.length; i++) {
            const words = longEntries[i][0].match(/[A-Za-z]{4,}/g);
            if (!words) {
                entryWords[i] = null;
                continue;
            }
            const uniq = new Set();
            for (let j = 0; j < words.length; j++) {
                const w = words[j].toLowerCase();
                if (!uniq.has(w)) {
                    uniq.add(w);
                    wordFreq.set(w, (wordFreq.get(w) || 0) + 1);
                }
            }
            entryWords[i] = uniq;
        }
        for (let i = 0; i < longEntries.length; i++) {
            const uniq = entryWords[i];
            if (!uniq || uniq.size === 0) {
                longEntryFallbackArr.push(i);
                continue;
            }
            let bestWord = null;
            let bestFreq = Infinity;
            for (const w of uniq) {
                const f = wordFreq.get(w);
                if (f < bestFreq) {
                    bestFreq = f;
                    bestWord = w;
                }
            }
            if (!longEntryWordIndexObj[bestWord]) longEntryWordIndexObj[bestWord] = [];
            longEntryWordIndexObj[bestWord].push(i);
        }
    }

    const dictJson = JSON.stringify(fullDict);
    const entriesJson = JSON.stringify(longEntries);
    const wordIndexJson = JSON.stringify(longEntryWordIndexObj);
    const fallbackJson = JSON.stringify(longEntryFallbackArr);

    const jsSource = `${SIGNATURE_START}
(() => {
    const isAllowedLocalizationContext = () => {
        try {
            const loc = globalThis.location;
            if (!loc) return false;
            const protocol = typeof loc.protocol === 'string' ? loc.protocol.toLowerCase() : '';
            if (protocol === 'plugin:') return true;
            if (protocol === 'http:' || protocol === 'https:') {
                const host = typeof loc.hostname === 'string' ? loc.hostname.toLowerCase() : '';
                return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1' || host.endsWith('.localhost');
            }
            return false;
        } catch (e) {
            return false;
        }
    };
    if (!isAllowedLocalizationContext()) return;

    const map = new Map(Object.entries(DICT_PLACEHOLDER));
    const lowerMap = new Map();
    for (const [k, v] of map.entries()) lowerMap.set(k.toLowerCase(), v);

    const longEntries = REPLACEMENT_ENTRIES_PLACEHOLDER;
    const longEntryWordIndex = new Map(Object.entries(WORD_INDEX_PLACEHOLDER));
    const longEntryFallback = FALLBACK_INDEX_PLACEHOLDER;
    const translatedValues = new WeakMap();
    const translatedAttrs = new WeakMap();
    const longScannedValues = new WeakMap();
    const unmatchedLongStrings = new Set();
    let blockedCacheVersion = 2;
    const blockedZoneCache = new WeakMap();
    const skillContextCache = new WeakMap();

    const BLOCKED_CLASSES = ['monaco-editor', 'editor-container', 'terminal', 'output-view', 'debug-console', 'code-view', 'artifact-container', 'suggest-widget'];
    const HARD_PRUNED_CLASS_REGEX = /(?:^|\\s)(?:view-lines|view-line|view-overlays|lines-content|margin|margin-view-overlays|minimap|decorationsOverviewRuler|cursors-layer|monaco-tokenized-source|code-block|code-line|line-content|line-number|xterm|terminal|output-view|debug-console|material-symbols(?:-[a-z]+)?|material-icons(?:-[a-z]+)?|codicon(?:-[a-z]+)?|google-symbols)(?:\\s|$)/;
    const BLOCKED_TAGS = ['SCRIPT', 'STYLE', 'CODE', 'PRE', 'INPUT', 'TEXTAREA', 'SVG', 'CANVAS', 'SYMBOL', 'PATH'];
    const BLOCKED_TAGS_SET = new Set(BLOCKED_TAGS);
    const AUTO_TRANSLATE_PROTECTED_TAGS = new Set(['CODE', 'PRE', 'INPUT', 'TEXTAREA']);
    const BLOCKED_TEST_IDS = new Set(['user-input-step']);
    const SKIP_TRANSLATION_ATTR = 'data-ag-localization-skip';

    const NORM_DIRTY_RE = /^\\s|\\s$|\\s{2}|[\\r\\n\\t\\u2018\\u2019\\u201c\\u201d]/;

    function norm(s) {
        if (!s) return '';
        if (!NORM_DIRTY_RE.test(s)) return s;
        return s.replace(/\\s+/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').trim();
    }

    // Long dictionary entries may be replaced inside surrounding UI text, but
    // they must not match inside a larger English identifier or word.
    function replaceLongDictionaryEntry(value, key, translated) {
        if (!value || !key || !value.includes(key)) return value;

        const asciiWord = /[A-Za-z0-9_]/;
        const needsLeftBoundary = asciiWord.test(key[0]);
        const needsRightBoundary = asciiWord.test(key[key.length - 1]);
        let searchFrom = 0;
        let result = '';
        let changed = false;

        while (searchFrom < value.length) {
            const index = value.indexOf(key, searchFrom);
            if (index === -1) break;

            const end = index + key.length;
            const hasLeftBoundary = !needsLeftBoundary || index === 0 || !asciiWord.test(value[index - 1]);
            const hasRightBoundary = !needsRightBoundary || end === value.length || !asciiWord.test(value[end]);
            if (hasLeftBoundary && hasRightBoundary) {
                result += value.slice(searchFrom, index) + translated;
                searchFrom = end;
                changed = true;
            } else {
                result += value.slice(searchFrom, index + 1);
                searchFrom = index + 1;
            }
        }

        return changed ? result + value.slice(searchFrom) : value;
    }

    function translateWithShortcut(val) {
        if (!val) return null;
        let match = val.match(/^(.+?)\\s*\\((Ctrl|Cmd|Alt|Shift|⌘|⌥|⇧|⌃)\\+?([^)]*)\\)$/i);
        if (match) {
            const prefix = match[1].trim();
            const normPref = norm(prefix);
            const lowerPref = normPref.toLowerCase();
            let transPref = null;
            if (map.has(normPref)) {
                transPref = map.get(normPref);
            } else if (lowerMap.has(lowerPref)) {
                transPref = lowerMap.get(lowerPref);
            }
            if (transPref) {
                return transPref + " (" + match[2] + (match[3] ? "+" + match[3] : "") + ")";
            }
        }
        match = val.match(/^(.+?)\\s+((?:(?:Ctrl|Cmd|Alt|Shift|⌘|⌥|⇧|⌃)\\+)+[A-Za-z0-9;,.\\/-]+)$/i);
        if (match) {
            const prefix = match[1].trim();
            const normPref = norm(prefix);
            const lowerPref = normPref.toLowerCase();
            let transPref = null;
            if (map.has(normPref)) {
                transPref = map.get(normPref);
            } else if (lowerMap.has(lowerPref)) {
                transPref = lowerMap.get(lowerPref);
            }
            if (transPref) {
                return transPref + " " + match[2];
            }
        }
        return null;
    }

    // Git refs are runtime identifiers, so translate only the bounded UI
    // sentence around them and preserve the ref or remote name verbatim.
    function getCommitSummaryParts(value) {
        const normalized = norm(value);
        const match = normalized.match(/^(?:Commit|提交)\\s*(\\d+)\\s*(?:files?|个文件)\\s*(?:changes?|更改)\\s*to\\s*((?:↗\\s*)?\\S+)$/i);
        return match ? { count: match[1], target: match[2] } : null;
    }

    function getVersionControlUiTranslation(value) {
        const normalized = norm(value);
        if (/^All changes since the branch point$/i.test(normalized)) {
            return "自分支点以来的所有更改";
        }

        let match = normalized.match(/^All changes since (\\S+)$/i);
        if (match) return "自 " + match[1] + " 以来的所有更改";

        match = normalized.match(/^Publish (\\S+) to origin$/i);
        if (match) return "将 " + match[1] + " 发布到 origin";

        match = normalized.match(/^Push\\s+(\\d+)\\s+commits?\\s+to\\s+((?:↗\\s*)?\\S+)$/i);
        if (match) return "将 " + match[1] + " 个提交推送到 " + match[2];

        match = normalized.match(/^Pushed\\s+(\\d+)\\s+commits?\\s+to\\s+((?:↗\\s*)?\\S+)[.。]?$/i);
        if (match) return "已将 " + match[1] + " 个提交推送到 " + match[2];

        match = normalized.match(/^Committed\\s+to\\s+((?:↗\\s*)?\\S+)[.。]?$/i);
        if (match) return "已提交到 " + match[1];

        match = normalized.match(/^Amended\\s+commit\\s+on\\s+((?:↗\\s*)?[^\\s.。]+)[.。]?$/i);
        if (match) return "已在 " + match[1] + " 上修补提交";

        const commitSummary = getCommitSummaryParts(normalized);
        if (commitSummary) {
            return "将 " + commitSummary.count + " 个文件的更改提交到 " + commitSummary.target;
        }

        const fileStatusMatch = normalized.match(/^(.+?)\\s*\\((uncommitted|unstaged|staged|untracked|modified|deleted|added|all agent edits|agent edits)\\)$/i);
        if (fileStatusMatch) {
            const rawPrefix = fileStatusMatch[1].trim();
            if (/^(?:git|npm|pnpm|yarn|bun|node|cargo|go|python|bash|sh|zsh)\\s/i.test(rawPrefix)) return null;
            if (/["'<>|?*]/.test(rawPrefix)) return null;
            if (/\\s-[a-zA-Z]/.test(rawPrefix)) return null;
            const isCategory = /^(?:All files|Added|Deleted|Modified|Untracked)$/i.test(rawPrefix);
            const hasExtension = /\\.[a-zA-Z0-9_-]{1,12}$/i.test(rawPrefix);
            const hasPathSep = /[\\/\\\\]/.test(rawPrefix);
            if (isCategory || hasExtension || hasPathSep) {
                const tag = fileStatusMatch[2].toLowerCase();
                const tagMap = {
                    'uncommitted': '(未提交)',
                    'unstaged': '(未暂存)',
                    'staged': '(已暂存)',
                    'untracked': '(未跟踪)',
                    'modified': '(已修改)',
                    'deleted': '(已删除)',
                    'added': '(已添加)',
                    'all agent edits': '(智能体的所有修改)',
                    'agent edits': '(智能体修改)'
                };
                if (tagMap[tag]) {
                    const translatedPrefix = map.get(rawPrefix)
                        || lowerMap.get(rawPrefix.toLowerCase())
                        || rawPrefix;
                    return translatedPrefix + " " + tagMap[tag];
                }
            }
        }
        return null;
    }

    function getRelativeTimeTranslation(value, node = null) {
        const normalized = norm(value);
        if (/^just\\s+now$/i.test(normalized)) {
            if (node && isContentBodyContainer(node) && !isMessageActionTimestamp(node)) return null;
            return "刚刚";
        }

        const triggeredMatch = normalized.match(/^(?:Triggered|已触发)\\s+(.+)$/i);
        if (triggeredMatch) {
            const inner = triggeredMatch[1].trim();
            if (/^(?:刚刚|\\d+\\s*(?:秒|分钟|小时|天|周|个月|年)前)$/.test(inner)) {
                return "已触发 " + inner;
            }
            const rel = getRelativeTimeTranslation(inner, node);
            if (rel) return "已触发 " + rel;
            if (/^\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}(?:\\s+\\d{1,2}:\\d{2}(?::\\d{2})?)?$/.test(inner) || /^\\d{1,2}:\\d{2}(?::\\d{2})?$/.test(inner)) {
                return "已触发 " + inner;
            }
            return null;
        }

        let match = normalized.match(/^(\\d+)\\s*(s|m|h|d|w|mo|yr|y)$/);
        if (match) {
            if (node && isContentBodyContainer(node) && !isMessageActionTimestamp(node)) {
                return null;
            }
            if (node && isUptimeDurationContext(node)) {
                const durationUnits = {
                    s: "秒",
                    m: "分钟",
                    h: "小时",
                    d: "天",
                    w: "周",
                    mo: "个月",
                    yr: "年",
                    y: "年"
                };
                return match[1] + " " + durationUnits[match[2]];
            }
            const compactUnits = {
                s: "秒前",
                m: "分钟前",
                h: "小时前",
                d: "天前",
                w: "周前",
                mo: "个月前",
                yr: "年前",
                y: "年前"
            };
            return match[1] + compactUnits[match[2]];
        }

        match = normalized.match(/^(\\d+)\\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\\s+ago$/i);
        if (!match) return null;
        if (node && isContentBodyContainer(node) && !isMessageActionTimestamp(node)) {
            return null;
        }

        const unit = match[2].toLowerCase();
        let translatedUnit = "";
        if (/^(?:s|sec)/.test(unit)) translatedUnit = "秒前";
        else if (/^(?:m$|min)/.test(unit)) translatedUnit = "分钟前";
        else if (/^(?:h|hr|hour)/.test(unit)) translatedUnit = "小时前";
        else if (/^(?:d|day)/.test(unit)) translatedUnit = "天前";
        else if (/^(?:w|wk|week)/.test(unit)) translatedUnit = "周前";
        else if (/^mo/.test(unit)) translatedUnit = "个月前";
        else if (/^(?:y|yr|year)/.test(unit)) translatedUnit = "年前";
        return translatedUnit ? match[1] + translatedUnit : null;
    }

    function getArtifactTimestampTranslation(value) {
        const normalized = norm(value);
        let match = normalized.match(/^(.*?)\\s*\\((Today|Yesterday)\\s+(\\d{1,2}):(\\d{2})\\s+(AM|PM)\\)$/i);
        if (match) {
            const prefix = match[1].trim();
            const day = match[2].toLowerCase() === 'today' ? "今天" : "昨天";
            const period = match[5].toUpperCase() === 'AM' ? "上午" : "下午";
            const timestamp = "（" + day + " " + period + match[3] + ":" + match[4] + "）";
            return prefix ? prefix + " " + timestamp : timestamp;
        }

        match = normalized.match(/^(.*?)\\s*\\((Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\s+(\\d{1,2})(?:,\\s*(\\d{4}))?\\s+(\\d{1,2}):(\\d{2})\\s+(AM|PM)\\)$/i);
        if (!match) return null;

        const monthMap = {
            jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
            jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
        };
        const prefix = match[1].trim();
        const month = monthMap[match[2].toLowerCase()];
        const year = match[4] ? match[4] + "年" : "";
        const period = match[7].toUpperCase() === 'AM' ? "上午" : "下午";
        const timestamp = "（" + year + month + "月" + match[3] + "日 " + period + match[5] + ":" + match[6] + "）";
        return prefix ? prefix + " " + timestamp : timestamp;
    }

    const AUTOMATION_WEEKDAY_MAP = {
        monday: "星期一", mon: "星期一", mondays: "星期一",
        tuesday: "星期二", tue: "星期二", tues: "星期二", tuesdays: "星期二",
        wednesday: "星期三", wed: "星期三", wednesdays: "星期三",
        thursday: "星期四", thu: "星期四", thur: "星期四", thurs: "星期四", thursdays: "星期四",
        friday: "星期五", fri: "星期五", fridays: "星期五",
        saturday: "星期六", sat: "星期六", saturdays: "星期六",
        sunday: "星期日", sun: "星期日", sundays: "星期日"
    };
    const AUTOMATION_MONTH_MAP = {
        january: 1, jan: 1,
        february: 2, feb: 2,
        march: 3, mar: 3,
        april: 4, apr: 4,
        may: 5,
        june: 6, jun: 6,
        july: 7, jul: 7,
        august: 8, aug: 8,
        september: 9, sep: 9, sept: 9,
        october: 10, oct: 10,
        november: 11, nov: 11,
        december: 12, dec: 12
    };
    const AUTOMATION_MONTH_PATTERN = "January|Jan|February|Feb|March|Mar|April|Apr|May|June|Jun|July|Jul|August|Aug|September|Sep|Sept|October|Oct|November|Nov|December|Dec";
    const AUTOMATION_MONTH_TIME_RE = new RegExp("^(" + AUTOMATION_MONTH_PATTERN + ")\\\\.?\\\\s+(\\\\d{1,2})(?:st|nd|rd|th)?,?\\\\s+(\\\\d{1,2}:\\\\d{2}\\\\s*(?:AM|PM))$", "i");
    const AUTOMATION_MONTH_DAY_RE = new RegExp("^(" + AUTOMATION_MONTH_PATTERN + ")\\\\.?\\\\s+(\\\\d{1,2})(?:st|nd|rd|th)?$", "i");
    const AUTOMATION_NEXT_MONTH_RE = new RegExp("^(?:Next\\\\s+run|下次运行[：:])\\\\s*(?:on\\\\s+)?(" + AUTOMATION_MONTH_PATTERN + ")\\\\.?\\\\s+(\\\\d{1,2})(?:st|nd|rd|th)?(?:,\\\\s*\\\\d{4})?\\\\s+(?:around|at|在)\\\\s+(.+)$", "i");
    const AUTOMATION_LAST_MONTH_RE = new RegExp("^(?:Last\\\\s+run|上次运行[：:])\\\\s*(?:on\\\\s+)?(" + AUTOMATION_MONTH_PATTERN + ")\\\\.?\\\\s+(\\\\d{1,2})(?:st|nd|rd|th)?(?:,\\\\s*\\\\d{4})?\\\\s+(?:around|at|在)\\\\s+(.+)$", "i");
    const AUTOMATION_SCHEDULE_GATE_RE = /^(?:Next|Last|Today|Tomorrow|Yesterday|Every|Daily|Weekly|Monthly|Weekdays|Weekends|Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|下次|上次|每|星期)/i;

    function getAutomationScheduleTranslation(value, node = null) {
        const normalized = norm(value);
        if (!normalized || !AUTOMATION_SCHEDULE_GATE_RE.test(normalized)) return null;
        if (/^Next\\s+run$/i.test(normalized)) return "下次运行";
        if (/^Last\\s+run$/i.test(normalized)) return "上次运行";

        const weekdayMap = AUTOMATION_WEEKDAY_MAP;
        const monthMap = AUTOMATION_MONTH_MAP;

        let match = normalized.match(/^(Today|Tomorrow|Yesterday)\\s+(\\d{1,2}:\\d{2}\\s*(?:AM|PM)(?:\\s+(?:GMT|UTC)[+-]?\\d{0,2}(?::\\d{2})?)?)$/i);
        if (match) {
            const dayWord = { today: "今天", tomorrow: "明天", yesterday: "昨天" }[match[1].toLowerCase()];
            return dayWord + " " + match[2];
        }
        match = normalized.match(/^(Monday|Mon|Tuesday|Tue|Tues|Wednesday|Wed|Thursday|Thu|Thur|Thurs|Friday|Fri|Saturday|Sat|Sunday|Sun)\\.?,?\\s+(\\d{1,2}:\\d{2}\\s*(?:AM|PM)(?:\\s+(?:GMT|UTC)[+-]?\\d{0,2}(?::\\d{2})?)?)$/i);
        if (match) {
            return weekdayMap[match[1].toLowerCase()] + " " + match[2];
        }
        match = normalized.match(AUTOMATION_MONTH_TIME_RE);
        if (match) {
            return monthMap[match[1].toLowerCase()] + "月" + match[2] + "日 " + match[3];
        }
        if (!node || !isContentBodyContainer(node)) {
            match = normalized.match(AUTOMATION_MONTH_DAY_RE);
            if (match) {
                return monthMap[match[1].toLowerCase()] + "月" + match[2] + "日";
            }
        }

        match = normalized.match(/^Next\\s+run\\s+today\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "下次运行：今天约 " + match[1];
        match = normalized.match(/^Next\\s+run\\s+tomorrow\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "下次运行：明天约 " + match[1];
        match = normalized.match(/^(?:Next\\s+run|下次运行[：:])\\s*(?:on\\s+)?(Monday|Mon|Tuesday|Tue|Tues|Wednesday|Wed|Thursday|Thu|Thur|Thurs|Friday|Fri|Saturday|Sat|Sunday|Sun)\\.?\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "下次运行：" + weekdayMap[match[1].toLowerCase()] + "约 " + match[2];
        match = normalized.match(AUTOMATION_NEXT_MONTH_RE);
        if (match) {
            return "下次运行：" + monthMap[match[1].toLowerCase()] + "月" + match[2] + "日约 " + match[3];
        }
        match = normalized.match(/^Next\\s+run\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "下次运行：约 " + match[1];
        match = normalized.match(/^Next\\s+run\\s+(.+)$/i);
        if (match) return "下次运行：" + match[1];

        match = normalized.match(/^Last\\s+run\\s+(?:today\\s+around|today\\s+at)\\s+(.+)$/i);
        if (match) return "上次运行：今天约 " + match[1];
        match = normalized.match(/^(?:Last\\s+run|上次运行[：:])\\s*(?:on\\s+)?(Monday|Mon|Tuesday|Tue|Tues|Wednesday|Wed|Thursday|Thu|Thur|Thurs|Friday|Fri|Saturday|Sat|Sunday|Sun)\\.?\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "上次运行：" + weekdayMap[match[1].toLowerCase()] + "约 " + match[2];
        match = normalized.match(AUTOMATION_LAST_MONTH_RE);
        if (match) {
            return "上次运行：" + monthMap[match[1].toLowerCase()] + "月" + match[2] + "日约 " + match[3];
        }
        match = normalized.match(/^Last\\s+run\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "上次运行：约 " + match[1];
        match = normalized.match(/^Last\\s+run\\s+(.+)$/i);
        if (match) return "上次运行：" + match[1];

        match = normalized.match(/^Every\\s+(\\d+)\\s+(minutes?|mins?|hours?|hrs?|days?|weeks?|months?)(?:\\s+(?:around|at|在)\\s+(.+))?$/i);
        if (match) {
            const unitLower = match[2].toLowerCase();
            let unitZh = "";
            if (unitLower.startsWith("min")) unitZh = "分钟";
            else if (unitLower.startsWith("hour") || unitLower.startsWith("hr")) unitZh = "小时";
            else if (unitLower.startsWith("day")) unitZh = "天";
            else if (unitLower.startsWith("week")) unitZh = "周";
            else if (unitLower.startsWith("month")) unitZh = "个月";
            return "每 " + match[1] + " " + unitZh + (match[3] ? "在 " + match[3] : "");
        }
        match = normalized.match(/^Every\\s+(minute|hour|day|week|month)$/i);
        if (match) {
            const singleUnitMap = { minute: "每分钟", hour: "每小时", day: "每天", week: "每周", month: "每月" };
            return singleUnitMap[match[1].toLowerCase()];
        }

        match = normalized.match(/^(?:Monthly|每月)\\s+on\\s+the\\s+([1-9]|[12]\\d|3[01])(?:st|nd|rd|th)\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) {
            return "每月 " + match[1] + " 日在 " + match[2];
        }
        match = normalized.match(/^(?:Monthly|每月)\\s+on\\s+the\\s+last\\s+day\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) {
            return "每月最后一天在 " + match[1];
        }
        match = normalized.match(/^(?:Monthly|每月)\\s+on\\s+the\\s+([1-9]|[12]\\d|3[01])(?:st|nd|rd|th)$/i);
        if (match) {
            return "每月 " + match[1] + " 日";
        }
        match = normalized.match(/^(?:Monthly|每月)\\s+on\\s+the\\s+last\\s+day$/i);
        if (match) {
            return "每月最后一天";
        }

        match = normalized.match(/^((?:(?:Mondays?|Mon|Tuesdays?|Tue|Tues|Wednesdays?|Wed|Thursdays?|Thu|Thur|Thurs|Fridays?|Fri|Saturdays?|Sat|Sundays?|Sun)\\.?(?:\\s*,\\s*|\\s+and\\s+|\\s*&\\s*))+(?:Mondays?|Mon|Tuesdays?|Tue|Tues|Wednesdays?|Wed|Thursdays?|Thu|Thur|Thurs|Fridays?|Fri|Saturdays?|Sat|Sundays?|Sun)\\.?)\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) {
            const days = match[1].split(/\\s*(?:,|\\band\\b|&)\\s*/i).map(d => weekdayMap[d.replace(/\\.$/, '').toLowerCase()] || d).join("、");
            return "每周" + days + "在 " + match[2];
        }
        match = normalized.match(/^(Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays|Sundays)\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) {
            return "每周" + weekdayMap[match[1].toLowerCase()] + "在 " + match[2];
        }
        match = normalized.match(/^Every\\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) {
            return "每周" + weekdayMap[match[1].toLowerCase()] + "在 " + match[2];
        }
        match = normalized.match(/^(?:Every\\s+day|Everyday)\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "每天在 " + match[1];
        match = normalized.match(/^Weekdays\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "每个工作日在 " + match[1];
        match = normalized.match(/^Weekends\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) return "每周末在 " + match[1];

        match = normalized.match(/^(Daily|Weekly|Monthly|每[天周月])\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) {
            const freqMap = {
                daily: "每天",
                weekly: "每周",
                monthly: "每月",
                "每天": "每天",
                "每周": "每周",
                "每月": "每月"
            };
            const freq = freqMap[match[1].toLowerCase()] || match[1];
            return freq + "在 " + match[2];
        }
        match = normalized.match(/^Weekly\\s+on\\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\s+(?:around|at|在)\\s+(.+)$/i);
        if (match) {
            const dayMap = {
                monday: "星期一", tuesday: "星期二", wednesday: "星期三",
                thursday: "星期四", friday: "星期五", saturday: "星期六", sunday: "星期日"
            };
            return "每周" + (dayMap[match[1].toLowerCase()] || match[1]) + "在 " + match[2];
        }
        match = normalized.match(/^(Daily|Weekly|Monthly)\\s+(?:around|at)$/i);
        if (match) {
            const freqMap = {
                daily: "每天",
                weekly: "每周",
                monthly: "每月"
            };
            return freqMap[match[1].toLowerCase()] + "在";
        }
        match = normalized.match(/^Weekly\\s+on\\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\s+(?:around|at)$/i);
        if (match) {
            const dayMap = {
                monday: "星期一", tuesday: "星期二", wednesday: "星期三",
                thursday: "星期四", friday: "星期五", saturday: "星期六", sunday: "星期日"
            };
            return "每周" + (dayMap[match[1].toLowerCase()] || match[1]) + "在";
        }
        return null;
    }

    function getCompactCountLabelTranslation(value) {
        const normalized = norm(value);
        let match = normalized.match(/^(\\d+)\\s*(?:results?|个结果s?)$/i);
        if (match) return match[1] + " 个结果";

        match = normalized.match(/^(?:Comments?|评论)\\s*[（(]\\s*(\\d+)\\s*[)）]$/i);
        if (match) return "评论（" + match[1] + "）";

        match = normalized.match(/^(\\d+)\\s*(?:Comments?|条评论)$/i);
        if (match) return match[1] + " 条评论";

        match = normalized.match(/^(\\d+)\\s*(?:tools?|个工具)$/i);
        if (match) return match[1] + " 个工具";

        match = normalized.match(/^(\\d+)\\s+on for this conversation$/i);
        if (match) return match[1] + " 个已为此会话开启";

        match = normalized.match(/^(?:Side Questions?|侧边提问)\\s*[（(]\\s*(\\d+)\\s*[)）]$/i);
        if (match) return "侧边提问（" + match[1] + "）";

        match = normalized.match(/^(\\d+)\\s+(?:Side\\s+Questions?|个?侧边提问)(?:\\s*([>v›❯〉→∨˅⌄▼▽⋁↓]))?$/i);
        if (match) return match[1] + " 个侧边提问" + (match[2] ? " " + match[2] : "");

        match = normalized.match(/^View\\s+(\\d+)\\s+side\\s+questions?$/i);
        if (match) return "查看 " + match[1] + " 个侧边提问";

        match = normalized.match(/^[（(]\\s*(\\d+)\\s*(?:subagents?|个?\\s*子智能体s?)\\s*[)）]$/i);
        if (match) return "（" + match[1] + " 个子智能体）";

        match = normalized.match(/^(?:See all|显示全部|查看全部)\\s*[（(]\\s*(\\d+)\\s*[)）]$/i);
        if (match) return "显示全部 (" + match[1] + ")";

        match = normalized.match(/^(?:Send all|全部发送|发送全部)\\s*[（(]\\s*(\\d+)\\s*[)）]$/i);
        if (match) return "全部发送 (" + match[1] + ")";

        match = normalized.match(/^See\\s+(\\d+)\\s+more\\s+plugins$/i);
        if (match) return "查看另外 " + match[1] + " 个插件";

        match = normalized.match(/^See\\s+(\\d+)\\s+more$/i);
        if (match) return "查看另外 " + match[1] + " 项";

        match = normalized.match(/^(\\d+)\\s+accounts$/i);
        if (match) return match[1] + " 个账号";

        match = normalized.match(/^(?:Show\\s+submitted|显示已提交)\\s*[（(]\\s*(\\d+)\\s*[)）]$/i);
        if (match) return "显示已提交 (" + match[1] + ")";

        match = normalized.match(/^(?:Show\\s+more|显示更多)\\s*[（(]\\s*(\\d+)\\s*[)）]$/i);
        if (match) return "显示更多 (" + match[1] + ")";

        match = normalized.match(/^(\\+)?\\s*(\\d[\\d,]*)\\s+more\\s+lines?$/i);
        if (match) return (match[1] ? match[1] : "") + match[2] + " 行代码";

        match = normalized.match(/^(\\d+)\\s+hidden\\s+hosts?$/i);
        if (match) return match[1] + " 个已隐藏主机";
        return null;
    }

    function getLiveStatusTranslation(value) {
        if (!value) return null;
        const normalized = norm(value).replace(/[\\u200B-\\u200D\\uFEFF]/g, '');
        if (/^Working(?:\\s*\\.){1,3}$/i.test(normalized) || /^Working\\s*…$/i.test(normalized) || /^(?:处理中|工作中)(?:(?:\\s*\\.)|(?:\\s*…))+$/i.test(normalized)) {
            return "工作中...";
        }
        if (/^Working$/i.test(normalized)) {
            return "工作中";
        }
        if (/^Compacting(?:\\s*\\.){1,3}$/i.test(normalized) || /^Compacting\\s*…$/i.test(normalized) || /^(?:压缩中|正在压缩)(?:(?:\\s*\\.)|(?:\\s*…))+$/i.test(normalized)) {
            return "正在压缩...";
        }
        if (/^Compacting$/i.test(normalized)) {
            return "正在压缩";
        }
        return null;
    }

    function getWorkingStatusTranslation(value) {
        return getLiveStatusTranslation(value);
    }

    function getExecutionTimingTranslation(value) {
        if (!value) return null;
        const valNorm = norm(value);
        const durationMatch = valNorm.match(/^(Worked for|Stopped after)\\s+([\\d\\w\\s,.]+?)(?:\\s*[>›])?\\s*$/i);
        if (!durationMatch) return null;

        const action = durationMatch[1].toLowerCase();
        let actionStr = "工作了 ";
        if (action === "stopped after") actionStr = "在 ";

        let durationStr = durationMatch[2]
            .replace(/(\\d+)\\s*d(?:ays?)?/gi, (m, n) => n + " 天 ")
            .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
            .replace(/([\\d\\.]+)\\s*ms/gi, (m, n) => n + " 毫秒 ")
            .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
            .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒 ")
            .replace(/,/g, "")
            .replace(/\\s+/g, " ")
            .trim();

        if (action === "stopped after") {
            return "在 " + durationStr + " 后停止";
        } else {
            return actionStr + durationStr;
        }
    }

    function getSearchingStatusTranslation(value) {
        if (!value) return null;
        const normalized = norm(value).replace(/[\\u200B-\\u200D\\uFEFF]/g, '');
        if (/^Searching(?:\\s*\\.){1,3}$/i.test(normalized) || /^Searching\\s*…$/i.test(normalized) || /^Searching\\s*\\.{3,}$/i.test(normalized) || /^Searching$/i.test(normalized)) {
            return "正在搜索...";
        }
        if (/^No\\s+suggestions(?:\\.|\\b)/i.test(normalized)) {
            return "无建议";
        }
        return null;
    }

    function getQuotaDurationTranslation(value) {
        const normalized = norm(value);
        if (/^less than a minute$/i.test(normalized)) return "不到 1 分钟";

        const parts = normalized.split(/\\s*,\\s*/);
        if (parts.length < 1 || parts.length > 2) return null;
        const translated = [];
        for (const part of parts) {
            const match = part.match(/^(\\d+)\\s+(days?|hours?|minutes?)$/i);
            if (!match) return null;
            const unit = /^day/i.test(match[2]) ? "天" : /^hour/i.test(match[2]) ? "小时" : "分钟";
            translated.push(match[1] + " " + unit);
        }
        return translated.join(" ");
    }

    function getQuotaNoticeTranslation(value) {
        const normalized = norm(value);
        let match = normalized.match(/^You have hit your weekly limit, it refreshes in (.+?)\\. If on a supported paid plan, you can use AI credits in the interim or upgrade to a higher tier\\.?$/i);
        if (match) {
            const duration = getQuotaDurationTranslation(match[1]);
            if (duration) {
                return "您已达到每周配额限制，将在 " + duration + "后刷新。如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度，或升级到更高等级的套餐";
            }
        }

        match = normalized.match(/^You have hit your weekly limit, the 5-hour limit does not currently apply\\. Your weekly limit will fully refresh in (.+?)\\.?$/i);
        if (match) {
            const duration = getQuotaDurationTranslation(match[1]);
            if (duration) {
                return "您已达到每周配额限制，因此当前不适用 5 小时配额限制。您的每周配额将在 " + duration + "后完全刷新";
            }
        }

        match = normalized.match(/^You have hit your 5-hour limit, (?:so )?the weekly limit does not currently apply\\. Your 5-hour limit will refresh in (.+?)\\.?$/i);
        if (match) {
            const duration = getQuotaDurationTranslation(match[1]);
            if (duration) {
                return "您已达到 5 小时配额限制，因此当前不适用每周配额限制. 您的 5 小时配额将在 " + duration + "后刷新.";
            }
        }

        match = normalized.match(/^您已达到每周配额限制，将在 (.+?)后刷新。如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度，或升级到更高等级的套餐。?$/);
        if (match) {
            const duration = getQuotaDurationTranslation(match[1]);
            if (duration) {
                return "您已达到每周配额限制，将在 " + duration + "后刷新。如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度，或升级到更高等级的套餐";
            }
        }

        match = normalized.match(/^您已达到每周配额限制，因此当前不适用 5 小时配额限制。您的每周配额将在 (.+?)后完全刷新。?$/);
        if (match) {
            const duration = getQuotaDurationTranslation(match[1]);
            if (duration) {
                return "您已达到每周配额限制，因此当前不适用 5 小时配额限制。您的每周配额将在 " + duration + "后完全刷新";
            }
        }

        match = normalized.match(/^您已达到 5 小时配额限制，因此当前不适用每周配额限制[.。]\\s*您的 5 小时配额将在 (.+?)后刷新[.。]?$/);
        if (match) {
            const duration = getQuotaDurationTranslation(match[1]);
            if (duration) {
                return "您已达到 5 小时配额限制，因此当前不适用每周配额限制. 您的 5 小时配额将在 " + duration + "后刷新.";
            }
        }
        return null;
    }

    function getBoundedTextContent(element, maxNodes = 32, maxLen = 1600) {
        if (!element) return null;
        const rootChildren = element.childNodes;
        if (!rootChildren || rootChildren.length === 0) return '';
        if (rootChildren.length === 1 && rootChildren[0].nodeType === Node.TEXT_NODE) {
            const v = rootChildren[0].nodeValue || '';
            return v.length <= maxLen ? v : null;
        }
        let out = '';
        let count = 0;
        const visit = (n) => {
            if (++count > maxNodes) return false;
            if (n.nodeType === Node.TEXT_NODE) {
                out += n.nodeValue || '';
                return out.length <= maxLen;
            }
            const ch = n.childNodes;
            if (ch) {
                for (let i = 0; i < ch.length; i++) {
                    if (!visit(ch[i])) return false;
                }
            }
            return true;
        };
        return visit(element) ? out : null;
    }

    const SKILL_PATH_REGEX = /(?:^|[\\\\s])(?:\\\\.{2,3})?[^\\\\s]+[\\\\/\\\\]skills[\\\\/\\\\][^\\\\s]+/i;

    function hasElementSkillPath(el) {
        let entry = skillContextCache.get(el);
        const childCount = el.childNodes ? el.childNodes.length : 0;
        const firstVal = el.firstChild && el.firstChild.nodeType === Node.TEXT_NODE ? el.firstChild.nodeValue : '';
        if (entry && entry.childCount === childCount && entry.firstVal === firstVal) {
            return entry.result;
        }
        const text = getBoundedTextContent(el, 16, 400);
        const result = text === null
            ? null
            : ((text.includes('skills') || text.includes('Skills')) && SKILL_PATH_REGEX.test(text));
        skillContextCache.set(el, { childCount, firstVal, result });
        return result;
    }

    function isInSkillItemContext(node, preNorm) {
        if (!node || node.nodeType !== Node.TEXT_NODE) return false;
        const val = preNorm !== undefined ? preNorm : norm(node.nodeValue);
        if (!val || val.length > 40 || !/[a-zA-Z]/.test(val) || /[,.?!:，。？！：]/.test(val)) return false;
        let current = node.parentElement;
        for (let depth = 0; current && depth < 4; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.children && current.children.length > 6) break;
            const res = hasElementSkillPath(current);
            if (res === null) break;
            if (res === true) return true;
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return false;
    }

    function markSkipElement(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
        const wasCachedUnblocked = blockedZoneCache.has(el) && blockedZoneCache.get(el) !== -1;
        if (!el.hasAttribute(SKIP_TRANSLATION_ATTR)) {
            el.setAttribute(SKIP_TRANSLATION_ATTR, 'true');
        }
        blockedZoneCache.set(el, -1);
        return Boolean(wasCachedUnblocked && el.firstElementChild);
    }

    function markHeaderAndCheckSibling(headerEl) {
        if (!headerEl || headerEl.nodeType !== Node.ELEMENT_NODE) return false;
        let needBump = false;
        if (!headerEl.hasAttribute('data-ag-thought-header')) {
            headerEl.setAttribute('data-ag-thought-header', 'true');
            const next = headerEl.nextElementSibling;
            if (next && headerEl.parentElement && headerEl.parentElement.children.length === 2) {
                const wasCachedUnblocked = blockedZoneCache.has(next) && blockedZoneCache.get(next) !== -1;
                blockedZoneCache.set(next, -1);
                if (wasCachedUnblocked && next.firstElementChild) needBump = true;
            }
        }
        return needBump;
    }

    function markThoughtContentSibling(node) {
        if (!node) return;
        try {
            let needVersionBump = false;
            let curr = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            for (let depth = 0; depth < 3 && curr; depth++) {
                if (curr === document.body || curr === document.documentElement) break;
                const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
                if (tag === 'DETAILS') {
                    for (const child of curr.children) {
                        if (child.tagName !== 'SUMMARY') {
                            if (markSkipElement(child)) needVersionBump = true;
                        }
                    }
                    if (needVersionBump) blockedCacheVersion++;
                    return;
                }
                if (depth === 0 || tag === 'SPAN' || tag === 'BUTTON' || tag === 'SUMMARY') {
                    if (markHeaderAndCheckSibling(curr)) needVersionBump = true;
                }
                const next = curr.nextElementSibling;
                const prev = curr.previousElementSibling;
                if ((next && next.tagName && next.tagName.toUpperCase() === 'SVG') ||
                    (prev && prev.tagName && prev.tagName.toUpperCase() === 'SVG')) {
                    if (curr.parentElement && curr.parentElement !== document.body) {
                        if (markHeaderAndCheckSibling(curr.parentElement)) needVersionBump = true;
                    }
                }
                const parent = curr.parentElement;
                if (next && parent && parent.children.length === 2 && curr === parent.firstElementChild) {
                    const nextTag = next.tagName ? next.tagName.toUpperCase() : '';
                    if (nextTag === 'DIV' || nextTag === 'SECTION') {
                        if (!curr.hasAttribute('data-ag-thought-header')) {
                            curr.setAttribute('data-ag-thought-header', 'true');
                        }
                        if (markSkipElement(next)) needVersionBump = true;
                        if (needVersionBump) blockedCacheVersion++;
                        return;
                    }
                }
                curr = parent;
            }
            if (needVersionBump) blockedCacheVersion++;
        } catch (e) {}
    }

    function isAgentBubbleMarkdownRoot(el) {
        if (!el || !el.hasAttribute || !el.hasAttribute('data-markdown-root')) return false;
        let p = el.parentElement;
        for (let d = 0; p && d < 6; d++) {
            if (p.getAttribute && p.getAttribute('data-bubble-side') === 'agent') return true;
            p = p.parentElement;
        }
        return false;
    }

    function isIsolatedUiControlLabel(node, word, originalVal) {
        if (!node) return false;
        if (!/^[a-zA-Z]+$/.test(word)) return true;
        if (typeof originalVal === 'string' && originalVal.trim() !== word) return false;

        let curr = node.parentElement;
        if (word === 'Previous' || word === 'Next') {
            for (let depth = 0; curr && depth < 4; depth++) {
                const testId = curr.getAttribute ? curr.getAttribute('data-testid') : null;
                if (testId === 'user-input-step' || testId === 'agent-message' || testId === 'agent-response') return false;
                if (curr.hasAttribute?.('data-markdown-root') || curr.getAttribute?.('data-bubble-side') === 'agent') return false;
                const cls = curr.className;
                if (typeof cls === 'string' && /(?:prose|markdown)/i.test(cls)) return false;
                const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
                if (tag === 'P' || tag === 'LI' || tag === 'BLOCKQUOTE' || tag === 'PRE' || tag === 'CODE' || tag === 'ARTICLE') return false;
                curr = curr.parentElement;
            }
            return true;
        }

        for (let depth = 0; curr && depth < 4; depth++) {
            const testId = curr.getAttribute ? curr.getAttribute('data-testid') : null;
            if (testId === 'user-input-step' || testId === 'agent-message' || testId === 'agent-response') {
                return false;
            }
            if (curr.hasAttribute?.('data-markdown-root') || curr.getAttribute?.('data-bubble-side') === 'agent') {
                return false;
            }
            const cls = curr.className;
            if (typeof cls === 'string' && cls.length > 0) {
                if (/(?:prose|markdown)/i.test(cls)) {
                    return false;
                }
                if (/(?:badge|pill|tag|chip|status|rounded|border|cursor-pointer)/i.test(cls)) {
                    return true;
                }
            }
            const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
            if (tag === 'P' || tag === 'LI' || tag === 'BLOCKQUOTE' || tag === 'PRE' || tag === 'CODE' || tag === 'ARTICLE') {
                return false;
            }
            if (tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'OPTION' || tag === 'LABEL' || tag === 'TH') {
                return true;
            }
            const role = curr.getAttribute ? curr.getAttribute('role') : null;
            if (role === 'button' || role === 'tab' || role === 'menuitem' || role === 'switch' || role === 'option' || (role === 'menu' && (word === 'Comment' || word === 'Quote'))) {
                return true;
            }
            if (depth === 0 && curr.childNodes && curr.childNodes.length > 3) {
                return false;
            }
            curr = curr.parentElement;
        }
        return true;
    }

    function isContentBodyContainer(node, ignoreUiBlockTag = false) {
        if (!node) return false;
        let curr = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; curr && depth < 6; depth++) {
            if (curr === document.body || curr === document.documentElement) break;
            if (curr.hasAttribute?.('data-markdown-root') || curr.getAttribute?.('data-bubble-side') === 'agent') {
                return true;
            }
            const cls = curr.className;
            if (typeof cls === 'string' && /(?:prose|markdown)/i.test(cls)) {
                return true;
            }
            const testId = curr.getAttribute ? curr.getAttribute('data-testid') : null;
            if (testId === 'user-input-step' || testId === 'agent-message' || testId === 'agent-response') {
                return true;
            }
            const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
            if ((!ignoreUiBlockTag && (tag === 'P' || tag === 'LI')) || tag === 'BLOCKQUOTE' || tag === 'PRE' || tag === 'CODE' || tag === 'ARTICLE') {
                return true;
            }
            curr = curr.parentElement;
        }
        return false;
    }

    function isProseOrAgentMessage(node) {
        if (!node) return false;
        let curr = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; curr && depth < 6; depth++) {
            if (curr === document.body || curr === document.documentElement) break;
            if (curr.hasAttribute?.('data-markdown-root') || curr.getAttribute?.('data-bubble-side') === 'agent') {
                return true;
            }
            const cls = curr.className;
            if (typeof cls === 'string' && /(?:prose|markdown)/i.test(cls)) {
                return true;
            }
            const testId = curr.getAttribute ? curr.getAttribute('data-testid') : null;
            if (testId === 'user-input-step' || testId === 'agent-message' || testId === 'agent-response') {
                return true;
            }
            const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
            if (tag === 'LI' || tag === 'BLOCKQUOTE' || tag === 'PRE' || tag === 'CODE' || tag === 'ARTICLE') {
                return true;
            }
            curr = curr.parentElement;
        }
        return false;
    }

    function isUptimeDurationContext(node) {
        if (!node) return false;
        let curr = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; curr && depth < 3; depth++) {
            if (curr === document.body || curr === document.documentElement) break;
            const prev = curr.previousElementSibling;
            if (prev) {
                const prevText = getBoundedTextContent(prev, 8, 80);
                if (prevText && /(?:运行时长|Uptime|时长|Duration)/i.test(prevText)) return true;
            }
            const parent = curr.parentElement;
            if (parent) {
                const text = getBoundedTextContent(parent, 12, 120);
                if (text && /(?:运行时长|Uptime)/i.test(text) && text.length < 80) return true;
            }
            curr = curr.parentElement;
        }
        return false;
    }

    // 0 = unblocked, 1 = soft-blocked (user-input-step / contenteditable / monaco-editor outer),
    // 2 = hard-blocked (SKIP_TRANSLATION_ATTR / BLOCKED_TAGS / view-lines / terminal: zero subtree work)
    function getElementBlockedState(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return 0;
        const cached = blockedZoneCache.get(el);
        if (cached !== undefined) {
            if (cached === -1) return 2;
            if (cached === blockedCacheVersion) return 0;
            if (cached === -blockedCacheVersion) return 1;
        }

        if (el.hasAttribute(SKIP_TRANSLATION_ATTR)) {
            blockedZoneCache.set(el, -1);
            return 2;
        }
        const role = el.getAttribute('role');
        if (role === 'tree' || role === 'treeitem') {
            blockedZoneCache.set(el, -1);
            return 2;
        }
        const prev = el.previousElementSibling;
        if (prev && prev.hasAttribute('data-ag-thought-header') && el.parentElement && el.parentElement.children.length === 2) {
            el.setAttribute(SKIP_TRANSLATION_ATTR, 'true');
            blockedZoneCache.set(el, -1);
            return 2;
        }

        const tag = el.tagName ? el.tagName.toUpperCase() : '';
        if (tag && BLOCKED_TAGS_SET.has(tag)) {
            blockedZoneCache.set(el, -1);
            return 2;
        }
        if (tag === 'NAV' && el.getAttribute('aria-label') === 'File path breadcrumbs') {
            blockedZoneCache.set(el, -1);
            return 2;
        }

        const testId = el.getAttribute('data-testid');
        const prevTestId = prev ? prev.getAttribute?.('data-testid') : null;
        if (testId === 'file-title-name' || testId === 'code-gutter' || prevTestId === 'file-title-name' || prevTestId === 'file-tree-node-icon' || el.hasAttribute('data-line-tokens') || isAgentBubbleMarkdownRoot(el)) {
            blockedZoneCache.set(el, -1);
            return 2;
        }

        const tabId = el.getAttribute('data-tab-id');
        if (tabId && /^(?:file|directory|artifact|bgtask)__.+/i.test(tabId)) {
            blockedZoneCache.set(el, -1);
            return 2;
        }

        const className = el.className || '';
        if (typeof className === 'string' && className.length > 0) {
            if (HARD_PRUNED_CLASS_REGEX.test(className)) {
                blockedZoneCache.set(el, -1);
                return 2;
            }
            if (className === 'whitespace-nowrap truncate' && prev && prev.className === 'shrink-0 h-4 w-4 flex items-center justify-center') {
                blockedZoneCache.set(el, -1);
                return 2;
            }
        }

        if (isSwarmBoardDocument()) {
            const elId = el.id || '';
            if (elId === 'swarm-title' || testId === 'swarm-title') {
                const stText = norm(getBoundedTextContent(el, 4, 40) || '');
                return (stText === 'Untitled swarm' || stText === '未命名蜂群') ? 0 : 2;
            }
            if (elId === 'raw' || elId === 'ov-frame') {
                blockedZoneCache.set(el, -1);
                return 2;
            }
            if (el.classList) {
                const cl = el.classList;
                if (cl.contains('msg-body') || cl.contains('msg-author') || cl.contains('msg-to') ||
                    cl.contains('ov-who') || cl.contains('ov-iframe') ||
                    cl.contains('o2-runsum') || cl.contains('o2-runt') || cl.contains('o2-runnote') ||
                    cl.contains('o2-tt') || cl.contains('o2-donem') || cl.contains('o2-thg') ||
                    cl.contains('o2-mauth') || cl.contains('o2-mrole') || cl.contains('o2-wchip') ||
                    cl.contains('o2-rcap') || cl.contains('o2-tvcap') || cl.contains('o2-rwhen') ||
                    cl.contains('o2-tvwhen')) {
                    blockedZoneCache.set(el, -1);
                    return 2;
                }
                if (cl.contains('path') && el.parentElement && el.parentElement.id === 'raw-meta') {
                    blockedZoneCache.set(el, -1);
                    return 2;
                }
            }
            const directParent = el.parentElement;
            if (directParent && directParent.classList) {
                const pcl = directParent.classList;
                if ((tag === 'B' || tag === 'P') && (pcl.contains('o2-goal') || pcl.contains('o2-cb'))) {
                    blockedZoneCache.set(el, -1);
                    return 2;
                }
                if (tag === 'P' && pcl.contains('o2-lb')) {
                    blockedZoneCache.set(el, -1);
                    return 2;
                }
                if (tag === 'B' && pcl.contains('o2-tht')) {
                    const o2tHost = directParent.closest ? directParent.closest('[data-o2t]') : null;
                    const o2tId = o2tHost ? (o2tHost.getAttribute('data-o2t') || '') : '';
                    if (o2tId !== 't-asks' && o2tId !== 't-other') {
                        blockedZoneCache.set(el, -1);
                        return 2;
                    }
                }
            }
            if ((tag === 'B' || tag === 'P') && el.closest && el.closest('.o2-ask')) {
                blockedZoneCache.set(el, -1);
                return 2;
            }
        }

        let ownSoftBlocked = false;
        if (BLOCKED_TEST_IDS.has(testId) || el.getAttribute('contenteditable') === 'true') {
            ownSoftBlocked = true;
        } else if (typeof className === 'string' && className.length > 0) {
            for (let i = 0; i < BLOCKED_CLASSES.length; i++) {
                if (className.includes(BLOCKED_CLASSES[i])) {
                    ownSoftBlocked = true;
                    break;
                }
            }
        }

        const parent = el.parentElement || (el.parentNode && el.parentNode.host);
        const parentState = parent ? getElementBlockedState(parent) : 0;
        if (parentState === 2) {
            blockedZoneCache.set(el, -1);
            return 2;
        }
        const finalState = (ownSoftBlocked || parentState === 1) ? 1 : 0;
        blockedZoneCache.set(el, finalState === 1 ? -blockedCacheVersion : blockedCacheVersion);
        return finalState;
    }

    function isInBlockedZone(node) {
        if (!node) return false;
        const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        if (getElementBlockedState(el) !== 0) return true;
        if (node.nodeType === Node.TEXT_NODE && isInSkillItemContext(node)) return true;
        return false;
    }

    // Folder is a product label only in the Add Context menu, alongside these
    // fixed actions. Never add this generic word to the global dictionary.
    function translateAttachmentMenuFolder(node, value) {
        if (norm(value) !== 'Folder') return false;
        const label = node.parentElement;
        if (!label || label.tagName !== 'SPAN' || label.childNodes.length !== 1) return false;
        const row = label.parentElement;
        const group = row?.parentElement;
        if (row?.getAttribute('role') !== 'menuitem' || group?.getAttribute('role') !== 'group') return false;
        const menu = group.closest('[role="menu"]');
        if (!menu || isInBlockedZone(menu)) return false;
        const heading = Array.from(group.children).find(element =>
            element.getAttribute('role') !== 'menuitem' && /^(?:Add Context|添加上下文)$/.test(norm(element.textContent)));
        if (!heading) return false;
        const labels = Array.from(group.children)
            .filter(element => element.getAttribute('role') === 'menuitem')
            .flatMap(element => Array.from(element.children)
                .filter(child => child.tagName === 'SPAN' && child.childNodes.length === 1)
                .map(child => norm(child.textContent)));
        if (![['Media', '媒体'], ['Mentions', '提及'], ['Actions', '操作']]
            .every(variants => variants.some(text => labels.includes(text)))) return false;
        replaceTextNode(node, '文件夹');
        return true;
    }

    // "New" is a generic word (the model picker shows a "New" badge), so it is
    // never added to the dictionary. Translate it only when it is the sole
    // label of a button and a bounded ancestor is the Automations page.
    const AUTOMATION_PAGE_TITLE_REGEX = /(?:Automations|自动化)/;
    const AUTOMATION_PAGE_SIGNAL_REGEX = /(?:No automations yet|暂无自动化任务|Run a prompt on a schedule|按计划运行提示词|Next run|下次运行|Last run|上次运行|Paused\\. Resume it|已暂停\\. 请恢复)/i;
    function translateAutomationNewButton(node, value) {
        if (norm(value) !== 'New') return false;
        const label = node.parentElement;
        if (!label || isInBlockedZone(label) || isContentBodyContainer(label)) return false;

        let button = null;
        let curr = label;
        for (let depth = 0; curr && depth < 3; depth++) {
            const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
            const role = curr.getAttribute ? curr.getAttribute('role') : null;
            if (role === 'option' || role === 'menuitem' || role === 'listbox' || role === 'menu') return false;
            if (tag === 'BUTTON' || role === 'button' || tag === 'A') {
                button = curr;
                break;
            }
            curr = curr.parentElement;
        }
        if (!button || norm(getBoundedTextContent(button, 8, 40) || '') !== 'New') return false;

        curr = button.parentElement;
        for (let depth = 0; curr && depth < 8; depth++) {
            if (curr === document.body || curr === document.documentElement) break;
            const role = curr.getAttribute ? curr.getAttribute('role') : null;
            if (role === 'dialog' || role === 'listbox' || role === 'menu') return false;
            const text = getBoundedTextContent(curr, 400, 4000);
            if (text === null) return false;
            const t = norm(text);
            if (AUTOMATION_PAGE_TITLE_REGEX.test(t) && AUTOMATION_PAGE_SIGNAL_REGEX.test(t)) {
                replaceTextNode(node, '新建');
                return true;
            }
            curr = curr.parentElement;
        }
        return false;
    }

    // The product-owned attachment label is rendered inside the protected
    // user-input container. Match its exact source structure so user text,
    // comment bodies, file names, and other descendants remain untouched.
    // The "3m ago" timestamp beside the copy / undo buttons under a sent
    // message lives inside the protected user-input container. Only accept a
    // text node that is exactly a relative time and whose nearby action row
    // holds buttons but no other text, so the user's own prompt is untouched.
    const MESSAGE_ACTION_TIMESTAMP_REGEX = /^(?:now|just\\s+now|\\d+\\s*(?:s|m|h|d|w|mo|yr|y)\\s+ago|\\d+\\s*(?:secs?|seconds?|mins?|minutes?|hrs?|hours?|days?|wks?|weeks?|mos?|months?|yrs?|years?)\\s+ago)$/i;
    function isMessageActionTimestamp(node) {
        if (!node) return false;
        const rawNodeText = node.nodeType === Node.TEXT_NODE ? node.nodeValue : getBoundedTextContent(node, 4, 48);
        if (!rawNodeText) return false;
        const text = norm(rawNodeText);
        if (!MESSAGE_ACTION_TIMESTAMP_REGEX.test(text)) return false;
        let curr = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; curr && depth < 4; depth++) {
            const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
            if (tag === 'P' || tag === 'LI' || tag === 'PRE' || tag === 'CODE' || tag === 'BLOCKQUOTE') return false;
            const cls = typeof curr.className === 'string' ? curr.className : '';
            if (/(?:prose|markdown)/i.test(cls)) return false;
            if (curr.getAttribute?.('data-testid') === 'user-input-step') return false;
            let visited = 0;
            let rowText = '';
            let hasButton = false;
            let overflow = false;
            const visit = (n) => {
                if (overflow) return;
                if (++visited > 60) { overflow = true; return; }
                if (n.nodeType === Node.TEXT_NODE) {
                    rowText += n.nodeValue || '';
                    if (rowText.length > 80) overflow = true;
                    return;
                }
                if (n.nodeType !== Node.ELEMENT_NODE) return;
                const nTag = n.tagName ? n.tagName.toUpperCase() : '';
                const nCls = typeof n.className === 'string' ? n.className : '';
                if (nTag === 'BUTTON' || n.getAttribute?.('role') === 'button') { hasButton = true; return; }
                if (nTag === 'SVG' || /(?:google-symbols|material-symbols|material-icons|codicon)/i.test(nCls)) return;
                for (const child of n.childNodes) visit(child);
            };
            visit(curr);
            if (overflow || norm(rowText) !== text) return false;
            if (hasButton) return true;
            curr = curr.parentElement;
        }
        return false;
    }

    function translateSideQuestionOriginPrefix(text) {
        if (text === "Started from") return "发起自";
        if (text === "Started during") return "进行中发起自";
        return null;
    }

    function translateSideQuestionOriginFallbackTarget(text) {
        if (text === "the main conversation") return "主会话";
        if (text === "the subagent conversation") return "子智能体会话";
        return null;
    }

    function translateSideQuestionOriginAttr(value, el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE || el.getAttribute?.("data-testid") !== "side-question-origin") {
            return null;
        }
        const normalized = norm(value);
        if (!normalized) return null;

        let match = normalized.match(/^(Started from|Started during)\\s+([\\s\\S]+?)\\.\\s+Show in (main conversation|subagent conversation)$/);
        if (match) {
            const prefix = translateSideQuestionOriginPrefix(match[1]);
            const origin = translateSideQuestionOriginFallbackTarget(match[2]) || match[2];
            const scope = match[3] === "main conversation" ? "主会话" : "子智能体会话";
            return prefix + " " + origin + ". 在" + scope + "中显示";
        }

        match = normalized.match(/^(Started from|Started during)\\s+([\\s\\S]+)$/);
        if (match) {
            const prefix = translateSideQuestionOriginPrefix(match[1]);
            const origin = translateSideQuestionOriginFallbackTarget(match[2]) || match[2];
            return prefix + " " + origin;
        }
        return null;
    }

    function getSideQuestionOriginTextNodeTranslation(node, valNorm) {
        if (!node || !valNorm) return null;
        const parentSpan = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        if (!parentSpan || parentSpan.tagName?.toUpperCase() !== "SPAN") return null;
        const originBtn = parentSpan.parentElement;
        if (!originBtn || originBtn.getAttribute?.("data-testid") !== "side-question-origin") return null;

        const spanClass = typeof parentSpan.className === "string" ? parentSpan.className : "";
        if (spanClass.includes("truncate")) {
            return translateSideQuestionOriginFallbackTarget(valNorm);
        }
        const prefix = translateSideQuestionOriginPrefix(valNorm);
        if (prefix) return prefix;
        if (valNorm === "Show") return "显示";
        return null;
    }

    function getProtectedProductUiTranslation(node, value) {
        const normalized = norm(value);
        const lower = normalized.toLowerCase();

        const sideOriginTrans = getSideQuestionOriginTextNodeTranslation(node, normalized);
        if (sideOriginTrans) return sideOriginTrans;

        if (isMessageActionTimestamp(node)) {
            const relativeTime = getRelativeTimeTranslation(normalized, node);
            if (relativeTime) return relativeTime;
            if (/^now$/i.test(normalized)) return "刚刚";
        }

        if (lower === 'commented on:') {
            const label = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            if (!label || label.tagName?.toUpperCase() !== 'SPAN') return null;

            const labelClass = typeof label.className === 'string' ? label.className : '';
            if (!labelClass.includes('text-sm') || !labelClass.includes('text-secondary-foreground')) return null;

            const row = label.parentElement;
            const rowClass = typeof row?.className === 'string' ? row.className : '';
            if (!rowClass.includes('items-center') || !rowClass.includes('flex-wrap')) return null;

            let current = row;
            let userInput = null;
            while (current) {
                if (current.getAttribute?.('data-testid') === 'user-input-step') {
                    userInput = current;
                    break;
                }
                current = current.parentElement || (current.getRootNode?.().host ?? null);
            }
            if (!userInput) return null;

            if (map.has(normalized)) return map.get(normalized);
            return lowerMap.get(lower) ?? null;
        }

        if (normalized === 'Comment' || normalized === 'Quote') {
            let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            let interactiveControl = null;
            let inMenu = false;
            let inUnsafeContent = false;
            for (let depth = 0; current && depth < 5; depth++) {
                if (current === document.body || current === document.documentElement) break;
                if (current.nodeType === Node.ELEMENT_NODE) {
                    const tag = current.tagName ? current.tagName.toUpperCase() : '';
                    const cls = typeof current.className === 'string' ? current.className : '';
                    if (tag === 'P' || tag === 'LI' || tag === 'BLOCKQUOTE' || tag === 'PRE' || tag === 'CODE' || tag === 'ARTICLE' || /^H[1-6]$/.test(tag) || current.getAttribute?.('contenteditable') === 'true' || /(?:prose|markdown|view-line|view-lines|xterm)/i.test(cls)) {
                        inUnsafeContent = true;
                        break;
                    }
                    const role = current.getAttribute ? current.getAttribute('role') : null;
                    if (role === 'menu') {
                        inMenu = true;
                    }
                    if (!interactiveControl && (tag === 'BUTTON' || role === 'menuitem' || role === 'button' || /(?:cursor-pointer)/i.test(cls))) {
                        const ctrlText = getBoundedTextContent(current, 8, 40);
                        if (ctrlText !== null && norm(ctrlText) === normalized) {
                            interactiveControl = current;
                        }
                    }
                }
                current = current.parentElement || (current.getRootNode?.().host ?? null);
            }
            if (!inUnsafeContent && (interactiveControl || inMenu)) {
                return normalized === 'Comment' ? "评论" : "引用";
            }
        }

        if (normalized.length > 160 || !/^(?:[+\\dVAvaSsLlEe·•Nn\\.]|…|正在搜索)/.test(normalized)) {
            return null;
        }

        const linesMatch = normalized.match(/^(\\+)?\\s*(\\d+)\\s+more\\s+lines?$/i);
        if (linesMatch) {
            let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            let inTerminal = false;
            let inCodeLine = false;
            while (current) {
                if (current.nodeType === Node.ELEMENT_NODE) {
                    const className = typeof current.className === 'string' ? current.className : '';
                    if (className.includes('terminal') || className.includes('xterm') || className.includes('output-view') || className.includes('debug-console')) inTerminal = true;
                    if (className.includes('view-line')) inCodeLine = true;
                }
                current = current.parentElement || (current.parentNode && current.parentNode.host);
            }
            if (!inTerminal && !inCodeLine) {
                return (linesMatch[1] ? linesMatch[1] : "") + linesMatch[2] + " 行代码";
            }
        }

        if (/^Ask\\s+anything(?:,\\s*|\\s+)@\\s*to\\s+mention(?:,\\s*|\\s+)[\\\\/]\\s*for\\s+actions$/i.test(normalized)) {
            return "提问任何问题，使用 @ 提及，/ 执行操作";
        }
        if (/^Ask\\s+anything$/i.test(normalized)) {
            return "提问任何问题";
        }

        let match = normalized.match(/^Voice\\s+speed,\\s*([0-9.]+x)$/i);
        if (match) return "语速，" + match[1];

        match = normalized.match(/^Started\\s+voice\\s+chat\\s*[·•]\\s*(.+)$/i);
        if (match) return "已开始语音会话 · " + match[1];

        match = normalized.match(/^Stopped\\s+voice\\s+chat\\s*[·•]\\s*(.+)$/i);
        if (match) {
            let dur = match[1]
                .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                .replace(/\\s+/g, " ")
                .trim();
            return "已结束语音会话 · " + dur;
        }

        match = normalized.match(/^Voice\\s+chat\\s*[·•]\\s*(.+?)(?:\\s*[·•]\\s*(.+))?$/i);
        if (match) {
            const formatDur = (s) => s
                .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                .replace(/\\s+/g, " ")
                .trim();
            if (match[2]) {
                return "语音会话 · " + match[1] + " · " + formatDur(match[2]);
            }
            if (/\\d+\\s*[hms]/i.test(match[1])) {
                return "语音会话 · " + formatDur(match[1]);
            }
            return "语音会话 · " + match[1];
        }

        match = normalized.match(/^[·•]\\s*(\\d{1,2}:\\d{2})\\s*[·•]\\s*(.+)$/);
        if (match) {
            const dur = match[2]
                .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                .replace(/\\s+/g, " ")
                .trim();
            return " · " + match[1] + " · " + dur;
        }

        match = normalized.match(/^[·•]\\s*(.+)$/);
        if (match && /\\d+\\s*[hms]/i.test(match[1])) {
            const dur = match[1]
                .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                .replace(/\\s+/g, " ")
                .trim();
            return " · " + dur;
        }

        if (/^Voice\\s+chat$/i.test(normalized)) return "语音会话";
        if (/^Voice\\s+transcript$/i.test(normalized)) return "语音逐字稿";
        if (/^Voice\\s+speed$/i.test(normalized)) return "语速";
        if (/^Listening\\.\\s*Ask\\s+anything\\.$/i.test(normalized)) return "正在聆听. 请随时提问.";

        if (/^Ask\\s+anything(?:,\\s*|\\s+)@\\s*to\\s+mention(?:,\\s*|\\s+)[\\\\/]\\s*for\\s+actions$/i.test(normalized)) {
            return "提问任何问题，使用 @ 提及，/ 执行操作";
        }
        if (/^Ask\\s+anything$/i.test(normalized)) {
            return "提问任何问题";
        }

        match = normalized.match(/^E\\.g\\.\\s*(locations[\\\\/]global[\\\\/]workforcePools(?:\\.\\.\\.|…)?)$/i);
        if (match) return "例如 " + match[1];

        if (!/^(?:Searching|No\\b|\\.|…|正在搜索)/i.test(normalized)) return null;

        let searchingContainer = null;
        let p = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; p && depth < 4; depth++) {
            const pRaw = getBoundedTextContent(p, 12, 120);
            if (pRaw === null) break;
            const pText = norm(pRaw);
            if (/^Searching(?:\\s*\\.){1,3}$/i.test(pText) || /^Searching\\s*…$/i.test(pText)) {
                searchingContainer = p;
                break;
            }
            if (!searchingContainer && getSearchingStatusTranslation(pText)) {
                searchingContainer = p;
            }
            p = p.parentElement || (p.parentNode && p.parentNode.host);
        }

        const searchingTrans = (searchingContainer ? getSearchingStatusTranslation(searchingContainer.textContent) : null)
            || getSearchingStatusTranslation(value);
        if (searchingTrans) {
            let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
            let inTerminal = false;
            let inCodeLine = false;
            let inPreOrCode = false;

            while (current) {
                if (current.nodeType === Node.ELEMENT_NODE) {
                    const tag = current.tagName?.toUpperCase();
                    if (tag === 'CODE' || tag === 'PRE') inPreOrCode = true;
                    const className = typeof current.className === 'string' ? current.className : '';
                    if (className.includes('terminal') || className.includes('xterm') || className.includes('output-view') || className.includes('debug-console')) inTerminal = true;
                    if (className.includes('view-line')) inCodeLine = true;
                }
                current = current.parentElement || (current.parentNode && current.parentNode.host);
            }

            if (!inTerminal && !inCodeLine && !inPreOrCode) {
                const targetContainer = searchingContainer || node.parentElement;
                if (targetContainer && norm(targetContainer.textContent) !== norm(value)) {
                    const siblings = collectTextNodes(targetContainer);
                    const searchingIdx = siblings.findIndex(t => /Searching|正在搜索/i.test(norm(t.nodeValue)));
                    if (searchingIdx >= 0) {
                        for (let i = 0; i < siblings.length; i++) {
                            if (siblings[i] !== node) {
                                replaceTextNode(siblings[i], i === searchingIdx ? searchingTrans : '');
                            }
                        }
                    }
                }
                return searchingTrans;
            }
        }

        return null;
    }

    function isInCommentContext(node) {
        let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; current && depth < 10; depth++) {
            if (current === document.body || current === document.documentElement) break;
            const raw = getBoundedTextContent(current, 160, 6000);
            if (raw === null) break;
            const text = norm(raw);
            if (/(?:Comments?|评论)\\s*[（(]\\s*\\d+\\s*[)）]/i.test(text)) return true;
            if (text.length <= 2000 && /(?:Save Comment|保存评论|Submit comment|提交评论|Add Comment|添加评论)/i.test(text)) return true;
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return false;
    }

    function isInConversationTimestampContext(node) {
        if (!node) return false;
        let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; current && depth < 10; depth++) {
            if (current === document.body || current === document.documentElement) break;

            const testId = current.getAttribute ? current.getAttribute('data-testid') : null;
            if (testId === 'user-input-step' || testId === 'agent-message' || testId === 'agent-response' || testId === 'agent-turn') {
                return false;
            }
            if (current.hasAttribute?.('data-markdown-root') || current.getAttribute?.('data-bubble-side') === 'agent') {
                return false;
            }
            const cls = typeof current.className === 'string' ? current.className : '';
            if (/(?:prose|markdown)/i.test(cls)) return false;

            const metadata = [
                current.className,
                current.getAttribute?.('id'),
                current.getAttribute?.('data-testid'),
                current.getAttribute?.('aria-label'),
                current.getAttribute?.('title')
            ].filter(valuePart => typeof valuePart === 'string').join(' ');
            if (/(?:^|[-_\\s])(?:conversation-list|conversations-list|conversation-history|history-list)(?:[-_\\s]|$)/i.test(metadata)) return true;

            const raw = getBoundedTextContent(current, 450, 20000);
            if (raw !== null) {
                const text = norm(raw);
                const hasConversationSections =
                    /(?:Other Conversations|其他会话)/i.test(text) &&
                    /(?:Current|当前|Search all conversations|搜索所有会话)/i.test(text);
                if (hasConversationSections) return true;
            }
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return false;
    }

    function getTimestampNowTranslation(node, value) {
        const normalized = norm(value);
        if (!/^now$/i.test(normalized)) return null;
        if (!node) return null;

        if (isContentBodyContainer(node) && !isMessageActionTimestamp(node)) return null;
        if (isMessageActionTimestamp(node)) return "刚刚";

        let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        let timestampLike = false;
        let explicitTimestamp = false;
        let timestampElement = null;
        let compactRow = null;
        for (let depth = 0; current && depth < 3; depth++) {
            const curBounded = getBoundedTextContent(current, 6, 32);
            if (curBounded === null || norm(curBounded) !== normalized) break;
            const tag = current.tagName?.toUpperCase();
            const metadata = [
                current.className,
                current.getAttribute?.('id'),
                current.getAttribute?.('data-testid'),
                current.getAttribute?.('aria-label'),
                current.getAttribute?.('title')
            ].filter(valuePart => typeof valuePart === 'string').join(' ');
            if (tag === 'TIME' || current.hasAttribute?.('datetime') || /(?:^|[-_\\s])(?:time|timestamp|date|muted|secondary|caption)(?:[-_\\s]|$)|(?:^|\\s)text-xs(?:\\s|$)/i.test(metadata)) {
                timestampLike = true;
                explicitTimestamp = tag === 'TIME' || current.hasAttribute?.('datetime') || /(?:^|[-_\\s])(?:time|timestamp|date)(?:[-_\\s]|$)/i.test(metadata);
                timestampElement = current;
                break;
            }
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        if (timestampLike && (explicitTimestamp || isInCommentContext(node))) return "刚刚";

        current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; current && depth < 5; depth++) {
            const raw = getBoundedTextContent(current, 24, 260);
            if (raw === null) break;
            const text = norm(raw);
            if (text !== normalized) {
                if (text.length <= 240) compactRow = current;
                break;
            }
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }

        // Conversation rows render the title and a muted relative timestamp as
        // siblings or nested cells. Require both that compact row and a nearby
        // conversation-list signal so ordinary standalone "now" stays intact.
        if (!compactRow || !isInConversationTimestampContext(node)) return null;
        if (timestampLike && (explicitTimestamp || timestampElement?.parentElement === compactRow)) return "刚刚";
        return null;
    }

    function getRecentProjectSectionTranslation(node, value) {
        const normalized = norm(value);
        const match = normalized.match(/^Recent in\\s+(.+)$/i);
        if (!match || match[1].length > 160 || !isInConversationTimestampContext(node)) return null;
        return match[1] + " 中的近期会话";
    }

    function isInDeleteTaskDialogContext(node) {
        let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; current && depth < 10; depth++) {
            if (current === document.body || current === document.documentElement) break;
            const raw = getBoundedTextContent(current, 80, 1600);
            if (raw === null) break;
            const text = norm(raw);
            const hasTitle = /(?:Delete Task|删除任务)/i.test(text);
            const hasConfirmation = /Are you sure you want to delete|This action cannot be undone|您确定要删除(?:计划)?任务|此操作无法撤销/i.test(text);
            if (hasTitle && hasConfirmation) return true;
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return false;
    }

    function getDeleteTaskConfirmationTranslation(node, value) {
        const normalized = norm(value);
        if (!/^Are you sure you want to delete/i.test(normalized) && !/^\\?/i.test(normalized)) return null;
        if (!isInDeleteTaskDialogContext(node)) return null;

        let match = normalized.match(/^Are you sure you want to delete(?:\\s+the scheduled task)?\\s+(.+?)\\?\\s*(?:This action cannot be undone\\.?|此操作无法撤销。?)$/i);
        if (match) return "您确定要删除任务 " + match[1] + " 吗？此操作无法撤销";

        match = normalized.match(/^Are you sure you want to delete(?:\\s+the scheduled task)?(?:\\s+(.+))?$/i);
        if (match) return "您确定要删除任务" + (match[1] ? " " + match[1] : " ");

        if (/^\\?\\s*(?:This action cannot be undone\\.?|此操作无法撤销。?)?$/i.test(normalized)) {
            return /(?:This action cannot be undone|此操作无法撤销)/i.test(normalized)
                ? " 吗？此操作无法撤销"
                : " 吗？";
        }
        return null;
    }

    function findLastTextNode(node) {
        if (!node) return null;
        if (node.nodeType === Node.TEXT_NODE) {
            return node.nodeValue && node.nodeValue.trim() ? node : null;
        }
        if (!node.childNodes) return null;
        for (let i = node.childNodes.length - 1; i >= 0; i--) {
            const found = findLastTextNode(node.childNodes[i]);
            if (found) return found;
        }
        return null;
    }

    function findPreviousTextNode(node) {
        let current = node;
        for (let depth = 0; current && depth < 4; depth++) {
            if (current === document.body || current === document.documentElement) break;
            let sibling = current.previousSibling;
            let steps = 0;
            while (sibling && ++steps <= 8) {
                if (sibling.nodeType !== Node.ELEMENT_NODE || !sibling.children || sibling.children.length <= 6) {
                    const found = findLastTextNode(sibling);
                    if (found) return found;
                }
                sibling = sibling.previousSibling;
            }
            const parent = current.parentNode || current.host || null;
            if (parent && parent.children && parent.children.length > 10) break;
            current = parent;
        }
        return null;
    }

    function findFirstTextNode(node) {
        if (!node) return null;
        if (node.nodeType === Node.TEXT_NODE) {
            return node.nodeValue && node.nodeValue.trim() ? node : null;
        }
        if (!node.childNodes) return null;
        for (let i = 0; i < node.childNodes.length; i++) {
            const found = findFirstTextNode(node.childNodes[i]);
            if (found) return found;
        }
        return null;
    }

    function findNextTextNode(node) {
        let current = node;
        for (let depth = 0; current && depth < 4; depth++) {
            if (current === document.body || current === document.documentElement) break;
            let sibling = current.nextSibling;
            let steps = 0;
            while (sibling && ++steps <= 8) {
                if (sibling.nodeType !== Node.ELEMENT_NODE || !sibling.children || sibling.children.length <= 6) {
                    const found = findFirstTextNode(sibling);
                    if (found) return found;
                }
                sibling = sibling.nextSibling;
            }
            const parent = current.parentNode || current.host || null;
            if (parent && parent.children && parent.children.length > 10) break;
            current = parent;
        }
        return null;
    }

    function replaceTextNode(node, value) {
        if (!node) return false;
        translatedValues.set(node, value);
        if (node.nodeValue === value) return false;
        node.nodeValue = value;
        return true;
    }

    const EXPLORED_STATUS_SUFFIX = '[>v›∨˅⌄▼▽⋁\\u2228\\u02c5\\u2304\\u25bc\\u25bd\\u276f\\u2193]';
    const EXPLORED_HEADER_REGEX = new RegExp('^(?:(Explored)\\\\s+)?(.+?)(\\\\s*' + EXPLORED_STATUS_SUFFIX + ')?\\\\s*$', 'i');
    const EXPLORED_SUFFIX_REGEX = new RegExp('^(.+?)(\\\\s*' + EXPLORED_STATUS_SUFFIX + ')?\\\\s*$', 'i');
    const STATUS_ITEM_REGEX = new RegExp('^(files?|folders?|pages?|search(?:es)?|tasks?|commands?|tools?|rules?|repos(?:itories)?|images?|actions?)(\\\\s*,\\\\s*|\\\\s*' + EXPLORED_STATUS_SUFFIX + ')?$', 'i');

    function isCollapsibleActivityHeader(str) {
        if (!str || typeof str !== 'string') return false;
        const trimmed = str.trim();
        if (!trimmed || trimmed.length > 160) return false;
        const c0 = trimmed.charCodeAt(0);
        if (c0 !== 84 && c0 !== 116 && c0 !== 69 && c0 !== 101 && c0 !== 82 && c0 !== 114) return false;
        if (!/^(?:Thought|Thinking|Explored|Exploring|Ran|Running|Edited|Editing)\\b/i.test(trimmed)) return false;

        if (/^(?:Thought for|Thinking for)\\s+[\\d\\w\\s,.<]+?(?:\\s*[>v›❯〉→∨˅⌄▼▽⋁↓])?\\s*$/i.test(trimmed)) {
            return true;
        }
        if (/^Thinking(?:(?:\\s*\\.)|(?:\\s*…))*\\s*$/i.test(trimmed)) {
            return true;
        }

        const match = trimmed.match(EXPLORED_HEADER_REGEX);
        if (match) {
            const rawContent = match[2].trim().replace(/,\\s*$/, '');
            const items = rawContent.split(/\\s*,\\s*/);
            let countedValid = true;
            for (const item of items) {
                const itemMatch = item.trim().match(/^(?:(explored|ran|run|executed|edited)\\s+)?(\\d+)\\s+(files?|folders?|pages?|search(?:es)?|tasks?|commands?|tools?|rules?|repos(?:itories)?|images?|actions?|artifacts?)$/i);
                if (!itemMatch) {
                    countedValid = false;
                    break;
                }
            }
            if (countedValid && items.length > 0) return true;
        }

        const suffixMatch = trimmed.match(EXPLORED_SUFFIX_REGEX);
        if (!suffixMatch) return false;
        const clauseSource = suffixMatch[1].trim().replace(/,\\s*$/, '');
        const clauses = clauseSource.split(/\\s*,\\s*/);
        let hasNoun = false;

        for (const clause of clauses) {
            const c = clause.trim();
            let cm = c.match(/^(Exploring|Explored)(?:\\s+(files?|artifacts?))?$/i);
            if (cm) {
                if (cm[2]) hasNoun = true;
                continue;
            }
            cm = c.match(/^(Running|Ran)\\s+(commands?)$/i);
            if (cm) {
                hasNoun = true;
                continue;
            }
            cm = c.match(/^(Editing|Edited)(?:\\s+(files?|artifacts?))?$/i);
            if (cm) {
                if (cm[2]) hasNoun = true;
                continue;
            }
            return false;
        }

        if (clauses.length === 0 || (clauses.length === 1 && !hasNoun && !suffixMatch[2])) {
            return false;
        }
        return true;
    }

    function collectTextNodes(element) {
        const nodes = [];
        if (!element || !element.childNodes) return nodes;
        const visit = current => {
            if (current.nodeType === Node.TEXT_NODE) {
                nodes.push(current);
                return;
            }
            if (!current.childNodes) return;
            for (const child of current.childNodes) visit(child);
        };
        visit(element);
        return nodes;
    }

    // The commit-dialog summary is split around its file count, arrow icon,
    // and branch name. Reorder only the text nodes in that bounded row; keep
    // the icon and runtime Git ref nodes intact.
    function translateCommitSummaryContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        if ((element.textContent || '').length > 240) return false;

        const isElementBlocked = isInBlockedZone(element);
        const textNodes = collectTextNodes(element);
        if (textNodes.length < 2) return false;

        const isBlocked = isElementBlocked || textNodes.some(textNode => isInBlockedZone(textNode));
        let parts = getCommitSummaryParts(textNodes.map(textNode => textNode.nodeValue || '').join(''));

        const nonEmptyIndexes = textNodes
            .map((textNode, index) => norm(textNode.nodeValue) ? index : -1)
            .filter(index => index >= 0);
        if (nonEmptyIndexes.length < 2) return false;

        const lastNonEmptyVal = norm(textNodes[nonEmptyIndexes[nonEmptyIndexes.length - 1]].nodeValue);
        if (/^(?:to|changes?|更改|files?|个文件)$/i.test(lastNonEmptyVal)) {
            return false;
        }

        // React may update only the count or restore one English fragment
        // after this row was translated. Recover the current count from that
        // bounded intermediate node, then clear only known source fragments.
        if (!parts) {
            const prefixIndex = nonEmptyIndexes[0];
            const targetIndex = nonEmptyIndexes[nonEmptyIndexes.length - 1];
            const prefixMatch = norm(textNodes[prefixIndex].nodeValue)
                .match(/^将\\s*(\\d+)\\s*个文件的更改提交到$/);
            const intermediateNodes = textNodes.slice(prefixIndex + 1, targetIndex);
            const hasOnlyCommitFragments = intermediateNodes.every(textNode => {
                const text = norm(textNode.nodeValue);
                return !text || /^(?:\\d+|to|changes?|更改|files?|个文件|↗|↑)$/i.test(text);
            });
            if (prefixMatch && hasOnlyCommitFragments) {
                const refreshedCount = intermediateNodes
                    .map(textNode => norm(textNode.nodeValue))
                    .find(text => /^\\d+$/.test(text));
                parts = {
                    count: refreshedCount || prefixMatch[1],
                    target: norm(textNodes[targetIndex].nodeValue)
                };
            }
        }
        if (!parts) return false;

        if (isBlocked) {
            return 'skipped';
        }

        // Prefer the smallest matching container so sibling rows cannot be
        // combined when their parent happens to have no additional text.
        if (Array.from(element.children || []).some(child => {
            const childNodes = collectTextNodes(child);
            return childNodes.length > 1 &&
                !childNodes.some(textNode => isInBlockedZone(textNode)) &&
                !!getCommitSummaryParts(childNodes.map(textNode => textNode.nodeValue || '').join(''));
        })) return false;

        const prefixIndex = nonEmptyIndexes[0];
        const targetIndex = nonEmptyIndexes[nonEmptyIndexes.length - 1];
        let changed = replaceTextNode(textNodes[prefixIndex], "将 " + parts.count + " 个文件的更改提交到 ");
        for (let index = prefixIndex + 1; index < targetIndex; index++) {
            // Some builds render the outbound-arrow glyph as text rather than
            // SVG. It is product UI, so preserve it just like the icon form.
            if (/^[↗↑]$/.test(norm(textNodes[index].nodeValue))) continue;
            changed = replaceTextNode(textNodes[index], '') || changed;
        }
        return true;
    }

    const COMMIT_SUMMARY_TOKEN_RE = /^(?:Commit|提交|to|changes?|更改|files?|个文件|\\d+)$/i;

    function translateCommitSummaryTextNode(node, value, preNorm) {
        const normalized = preNorm !== undefined ? preNorm : norm(value);
        if (!COMMIT_SUMMARY_TOKEN_RE.test(normalized)) return false;

        if (/^\\d+$/.test(normalized)) {
            let countContext = node.parentElement;
            let hasCommitContext = false;
            for (let depth = 0; countContext && depth < 5; depth++) {
                if (countContext === document.body || countContext === document.documentElement) break;
                if ((countContext.childNodes?.length || 0) > 24) break;
                const rawCtx = getBoundedTextContent(countContext, 24, 240);
                if (rawCtx === null) break;
                const contextText = norm(rawCtx);
                if (/^(?:Commit|提交|将\\s*\\d+\\s*个文件的更改提交到)/i.test(contextText) &&
                    /(?:files?\\s*changes?|个文件.*更改)/i.test(contextText)) {
                    hasCommitContext = true;
                    break;
                }
                countContext = countContext.parentElement || (countContext.getRootNode?.().host ?? null);
            }
            if (!hasCommitContext) return false;
        }

        let current = node.parentElement;
        for (let depth = 0; current && depth < 5; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if ((current.childNodes?.length || 0) > 24) break;
            const res = translateCommitSummaryContainer(current);
            if (res) return true;
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return false;
    }

    const SKILL_PICKER_DISPLAY_ENTRIES = [
        {
            source: 'compact',
            display: "压缩会话",
            descriptions: [
                "Compact the conversation now (summarize history to free up the context window).",
                "Compact the conversation now (summarize history to free up the context window)",
                "立即压缩会话（总结历史记录以释放上下文窗口）。",
                "立即压缩会话（总结历史记录以释放上下文窗口）"
            ]
        },
        {
            source: 'btw',
            display: "快速提问",
            descriptions: [
                'Ask a quick question without interrupting the main conversation.',
                "在不中断主会话的情况下快速提问"
            ]
        },
        {
            source: 'grill-me',
            display: "方案访谈",
            descriptions: [
                'Interview me to align on a plan',
                'Interview me to align on a plan.',
                "通过访谈与我对齐方案"
            ]
        },
        {
            source: 'teamwork',
            display: "团队协作",
            descriptions: [
                'Invoke a team of agents to autonomously tackle large projects',
                'Invoke a team of agents to autonomously tackle large projects.',
                "调用智能体团队自主应对大型项目",
                "调用智能体团队自主应对大型项目."
            ]
        },
        {
            source: 'learn',
            display: "复盘学习",
            descriptions: [
                'Reflect on recent successes or corrections to capture reusable skills or rules.',
                "反思最近的成功或改进，以捕获可复用的技能或规则"
            ]
        },
        {
            source: 'boost',
            display: "多智能体编排",
            descriptions: [
                'Invoke the Boost multi-agent orchestrator for complex tasks',
                'Invoke the Boost multi-agent orchestrator for complex tasks.',
                "调用 Boost 多智能体编排器处理复杂任务"
            ]
        },
        {
            source: 'agy-customizations',
            display: "Antigravity 个性化定制",
            descriptions: [
                'Comprehensive guide and reference for the Antigravity Customization System.',
                "Antigravity 个性化定制系统的综合指南与参考资料"
            ]
        },
        {
            source: 'antigravity-guide',
            display: "Antigravity 使用指南",
            descriptions: [
                'Guide and live docs workflow for Google Antigravity (AGY, \`agy\` CLI, App, IDE, extensions, Python SDK). Activate for questions on Antigravity features, models, sign-in, plans, Google Workspace, Gemini for business (Team Standard and Team Premium), pay-as-you-go (PAYG), pricing, billing, quotas, AI credits, upgrades, releases, or customizations—including short names ("Neon", "Carbon", "Hydrogen", "Orchestrator") when asking about models or plans, not unrelated products like Neon Postgres.',
                'Guide and live docs workflow for Google Antigravity (AGY, agy CLI, App, IDE, extensions, Python SDK). Activate for questions on Antigravity features, models, sign-in, plans, Google Workspace, Gemini for business (Team Standard and Team Premium), pay-as-you-go (PAYG), pricing, billing, quotas, AI credits, upgrades, releases, or customizations—including short names ("Neon", "Carbon", "Hydrogen", "Orchestrator") when asking about models or plans, not unrelated products like Neon Postgres.',
                'Guide and live docs workflow for Google Antigravity (AGY, \`agy\` CLI, App, IDE, extensions, Python SDK).',
                'Guide and live docs workflow for Google Antigravity (AGY, agy CLI, App, IDE, extensions, Python SDK).',
                'Google Antigravity(AGY、\`agy\` CLI、App、IDE、扩展程序、Python SDK)的指南与实时文档工作流. 当询问有关 Antigravity 功能、模型、登录、方案、Google Workspace、企业版 Gemini(Team Standard 与 Team Premium)、按量付费(PAYG)、定价、计费、配额、AI 额度、升级、版本发布或个性化定制的问题时启用——包括询问模型或方案时提到的简称("Neon"、"Carbon"、"Hydrogen"、"Orchestrator")，而非 Neon Postgres 等无关产品.',
                'Google Antigravity(AGY、agy CLI、App、IDE、扩展程序、Python SDK)的指南与实时文档工作流. 当询问有关 Antigravity 功能、模型、登录、方案、Google Workspace、企业版 Gemini(Team Standard 与 Team Premium)、按量付费(PAYG)、定价、计费、配额、AI 额度、升级、版本发布或个性化定制的问题时启用——包括询问模型或方案时提到的简称("Neon"、"Carbon"、"Hydrogen"、"Orchestrator")，而非 Neon Postgres 等无关产品.',
                'Google Antigravity(AGY、\`agy\` CLI、App、IDE、扩展程序、Python SDK)的指南与实时文档工作流.',
                'Google Antigravity(AGY、agy CLI、App、IDE、扩展程序、Python SDK)的指南与实时文档工作流.'
            ]
        },
        {
            source: 'generative_ui',
            display: "生成式界面",
            descriptions: [
                'How to render rich interactive HTML widgets inline in the chat or as standalone artifacts. Use this skill when you want to show the user diagrams, data visualizations, interactive controls, educational walkthroughs, or any rich visual content beyond plain text and markdown.',
                "介绍如何在会话中以内嵌方式呈现丰富的交互式 HTML 小组件，或将其作为独立交付件呈现。当您需要向用户展示图示、数据可视化、交互控件、教学演示，或任何超出纯文本和 Markdown 范畴的丰富可视化内容时，请使用此技能"
            ]
        },
        {
            source: 'migrate-workflows',
            display: "迁移工作流",
            descriptions: [
                'Automatically migrate legacy workflows to modern skills across global and workspace configurations. Scans for existing workflows, creates target SKILL.md files, and safely archives old workflow files.',
                'Automatically migrate legacy workflows to modern skills across global and workspace configurations.',
                "自动跨全局和工作区配置将旧版工作流迁移至现代技能。扫描现有工作流，创建目标 SKILL.md 文件，并安全归档旧工作流文件",
                "自动跨全局和工作区配置将旧版工作流迁移至现代技能"
            ]
        },
        {
            source: 'migrate-agent-settings',
            display: "迁移智能体设置",
            descriptions: [
                "Migrates the user's MCP servers, skills, slash commands, subagents, and instruction files from other coding agents (Claude Code, Codex, Cursor, Gemini CLI) into one new Antigravity plugin. Use when the user wants to bring over, import, or migrate their setup or config from another agent or tool. Don't use for installing Marketplace plugins or authoring a new plugin from scratch (use the plugin skill).",
                "Migrates the user's MCP servers, skills, slash commands, subagents, and instruction files from other coding agents (Claude Code, Codex, Cursor, Gemini CLI) into one new Antigravity plugin.",
                "Migrates the user's MCP servers, skills, slash commands, subagents, and instruction files from other coding agents (Claude Code, Codex, Cursor, Gemini CLI) into one new Antigravity plugin",
                "将用户的 MCP 服务器、技能、斜杠命令、子智能体及指令文件从其他编程智能体(Claude Code、Codex、Cursor、Gemini CLI)迁移到一个新的 Antigravity 插件中. 当用户希望从其他智能体或工具迁入、导入或迁移其设置或配置时使用. 请勿用于安装插件市场插件或从头编写新插件(请使用 plugin 技能).",
                "将用户的 MCP 服务器、技能、斜杠命令、子智能体及指令文件从其他编程智能体(Claude Code、Codex、Cursor、Gemini CLI)迁移到一个新的 Antigravity 插件中.",
                "将用户的 MCP 服务器、技能、斜杠命令、子智能体及指令文件从其他编程智能体(Claude Code、Codex、Cursor、Gemini CLI)迁移到一个新的 Antigravity 插件中"
            ]
        },
        {
            source: 'run-workflow',
            display: "运行工作流",
            descriptions: [
                "How to write and run a dynamic workflow script with the \`run_workflow\` tool: a Python script that orchestrates many agents with \`agent\`, \`parallel\`, \`pipeline\`, and \`phase\`. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows).",
                "How to write and run a dynamic workflow script with the run_workflow tool: a Python script that orchestrates many agents with agent, parallel, pipeline, and phase. Use when a task splits into many independent or staged pieces of agent work (fan out over files, modules, bugs, or review angles, then aggregate), or when the user asks for a workflow. Don't use for a single delegated task (use a subagent) or for legacy workflow files (see migrate-workflows).",
                "How to write and run a dynamic workflow script with the \`run_workflow\` tool",
                "How to write and run a dynamic workflow script with the run_workflow tool",
                "如何使用 \`run_workflow\` 工具编写并运行动态工作流脚本: 一个通过 \`agent\`、\`parallel\`、\`pipeline\` 与 \`phase\` 编排多个智能体的 Python 脚本. 当任务拆分为多个独立或分阶段的智能体工作项(跨文件、模块、Bug 或审查视角扇出，随后聚合)，或当用户要求使用工作流时使用. 请勿用于单个委派任务(请使用子智能体)或旧版工作流文件(请参阅 migrate-workflows).",
                "如何使用 \`run_workflow\` 工具编写并运行动态工作流脚本: 一个通过 \`agent\`、\`parallel\`、\`pipeline\` 与 \`phase\` 编排多个智能体的 Python 脚本",
                "如何使用 \`run_workflow\` 工具编写并运行动态工作流脚本"
            ]
        },
        {
            source: 'permissioned-github',
            display: "GitHub 权限规范",
            descriptions: [
                'Guidelines for interacting with GitHub and request permissions from the user when commands fail due to restrictions in the agent environment.',
                'Guidelines for interacting with GitHub and request permissions from the user when commands fail due to restrictions in the agent environment',
                "与 GitHub 交互的操作准则，并在命令因智能体环境限制而失败时向用户申请权限"
            ]
        },
        {
            source: 'automation',
            display: "定时自动化",
            descriptions: [
                'Interactive guide to design, create, verify, and troubleshoot scheduled background automations. Use this skill when the user wants to create an automated or recurring scheduled task (e.g. "summarize my emails every morning", "every Monday send me a to-do list") or diagnose why an existing scheduled automation missed or failed to deliver. Also triggered by the /automation slash command.',
                'Interactive guide to design, create, verify, and troubleshoot scheduled background automations.',
                'Interactive guide to design, create, verify, and troubleshoot scheduled background automations',
                '用于设计、创建、验证和排查定时后台自动化的交互式指南. 当用户希望创建自动化或周期性计划任务(例如"每天早上汇总我的邮件"、"每周一向我发送待办清单")，或诊断现有定时自动化任务为何漏执行或发送失败时使用此技能. 亦可通过 /automation 斜杠命令触发.',
                "用于设计、创建、验证和排查定时后台自动化的交互式指南",
                'Interactive guide to design and create a scheduled background automation. Use this skill when the user wants to create an automated or recurring scheduled task (e.g. "summarize my emails every morning", "every Monday send me a to-do list"). Also triggered by the /automation slash command.',
                'Interactive guide to design and create a scheduled background automation.',
                'Interactive guide to design and create a scheduled background automation',
                "交互式设计并创建定时后台自动化的指引。当用户希望创建自动化或周期性计划任务（例如“每天早上汇总我的邮件”、“每周一向我发送待办清单”）时使用此技能。亦可通过 /automation 斜杠命令触发",
                "交互式设计并创建定时后台自动化的指引"
            ]
        },
        {
            source: 'plugin',
            display: "插件管理",
            descriptions: [
                "How to manage and create plugins — namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit. Use this skill when the user wants to enable, disable, install or uninstall a plugin, when they want to create a new plugin, or when a new customization should be packaged into a plugin rather than left loose. Also triggered by the /plugin slash command. Don't use for the underlying customization system itself — discovery roots, loading priority, or authoring a standalone skill, agent, rule, hook or MCP server outside a plugin; see the customizations guide skill for those.",
                "How to manage and create plugins — namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit.",
                "How to manage and create plugins -- namespaced bundles of skills, agents, rules, MCP servers and hooks that install, enable and disable as a single unit.",
                "How to manage and create plugins",
                "如何管理和创建插件 —— 作为单一单元进行安装、启用与禁用的命名空间技能、智能体、规则、MCP 服务器与钩子捆绑包。当用户希望启用、禁用、安装或卸载插件，想要创建新插件，或应当将新的个性化定制打包为插件而非单独留存时使用此技能。亦可通过 /plugin 斜杠命令触发。请勿用于底层个性化定制系统本身 —— 发现根目录、加载优先级，或在插件外部编写独立的技能、智能体、规则、钩子或 MCP 服务器；相关内容请参阅个性化定制指南技能",
                "如何管理和创建插件 —— 作为单一单元进行安装、启用与禁用的命名空间技能、智能体、规则、MCP 服务器与钩子捆绑包",
                "如何管理和创建插件"
            ]
        },
        {
            source: 'ui-extension',
            display: "UI 扩展",
            descriptions: [
                "Build, package, run, and debug UI extensions for Antigravity: interactive web panels that render in the side pane, served by a Node.js sidecar using the built-in Sidecar SDK.",
                "构建、打包、运行并调试 Antigravity 的 UI 扩展：在侧边面板中渲染的交互式 Web 面板，由使用内置 Sidecar SDK 的 Node.js Sidecar 提供服务"
            ]
        },
        {
            source: 'ui-plugin-navigation',
            display: "UI 插件导航",
            descriptions: [
                "Discover UI plugin panels relevant to the current task and surface a one-click pill in chat to open (toggle) them in the side pane. Use when a running UI plugin's panel would help with what the user is doing, or right after the user enables a new UI plugin pane and a shortcut to open it is handy.",
                "发现与当前任务相关的 UI 插件面板，并在聊天中提供一键胶囊按钮以便在侧边面板中打开（切换）它们。当运行中的 UI 插件面板对用户正在进行的操作有所帮助，或在用户启用新的 UI 插件面板且需要便捷快捷方式打开它时使用"
            ]
        },
        {
            source: 'mcp-app-development',
            display: "MCP 应用开发",
            descriptions: [
                "Build, package, and debug MCP Apps for Antigravity: MCP server tools whose results render as interactive UI in the conversation, in the side pane, or full-page from the sidebar. Use when adding a UI to an MCP tool, building or theming the app itself, packaging it as a plugin, or debugging an app that doesn't render or behave as expected.",
                "Build, package, and debug MCP Apps for Antigravity: MCP server tools whose results render as interactive UI in the conversation, in the side pane, or full-page from the sidebar.",
                "为 Antigravity 构建、打包和调试 MCP 应用: 其结果可在对话中、侧边面板或从侧边栏以全页形式呈现为交互式界面的 MCP 服务器工具. 当向 MCP 工具添加界面、构建或设置应用主题、将其打包为插件，或调试无法按预期渲染或运行的应用时使用.",
                "为 Antigravity 构建、打包和调试 MCP 应用：其结果可在对话中、侧边面板或从侧边栏以全页形式呈现为交互式界面的 MCP 服务器工具。当向 MCP 工具添加界面、构建或设置应用主题、将其打包为插件，或调试无法按预期渲染或运行的应用时使用"
            ]
        },
        {
            source: 'sync-marketplace-plugins',
            display: "同步插件市场",
            descriptions: [
                "Sync, audit, and diff official Antigravity Marketplace plugins from the local cache (~/.gemini/antigravity/cache/marketplaces/antigravity-plugins-official/) against dicts/marketplace_plugins.json. Use this skill whenever an Antigravity version upgrade occurs, or when the user requests updating, auditing, or cleaning plugin marketplace translations.",
                "Sync, audit, and diff official Antigravity Marketplace plugins from the local cache",
                "同步、审计并比对官方 Antigravity 插件市场插件与插件市场专用词典。在 Antigravity 版本升级或需要更新、审计及清理插件市场汉化文案时使用此技能。",
                "同步、审计并比对官方 Antigravity 插件市场插件与插件市场专用词典",
                "从本地缓存同步、审计并比对官方 Antigravity 插件市场插件",
                "同步官方 Antigravity 插件市场本地缓存并进行审计与比对",
                "同步、审计并比对官方 Antigravity 插件市场本地缓存"
            ]
        },
        {
            source: 'research',
            display: "调研",
            descriptions: [
                "Research subagent with read-only tools for exploring the codebase, searching the web, and reading files. Delegate to this agent when you need to run a task in a separate conversation context but with the same capabilities as the current agent, when a research task requires many search and file-reading steps that would clutter your context, or when you need a broad survey of the codebase or documentation. Prefer doing research yourself for quick, targeted lookups.",
                "Research subagent with read-only tools for exploring the codebase, searching the web, and reading files.",
                "具备只读工具的调研子智能体，用于探索代码库、搜索网络和阅读文件。当您需要在独立的会话上下文中运行具有与当前智能体相同能力的任务、研究任务需要执行大量会使上下文变得混乱的搜索与文件读取步骤，或需要对代码库或文档进行广泛调研时，请委托给该智能体。对于快速、有针对性的查询，建议由主智能体自行完成",
                "具备只读工具的调研型子智能体，用于探索代码库、搜索网络和阅读文件"
            ]
        },
        {
            source: 'gcalendar',
            display: "Google 日历",
            descriptions: [
                "Read, create, and manage Google Calendar events. Use when the user shares a calendar.google.com URL, asks what is on their schedule, wants an event found, created, updated, deleted, or moved, wants to RSVP, wants free/busy or scheduling conflicts checked before proposing a time, wants focus time or an out-of-office block created, wants an event quick-added from a phrase or imported from an ICS file, or wants to know where someone is working from and which timezone they are in. Don't use for Gmail, Chat, or Tasks.",
                "Check availability, schedule events, and RSVP.",
                "Run your Google Calendar. Find a time that works for everyone, send invites, block focus time, and get briefed on your day with any conflicts flagged.",
                "读取、创建并管理 Google 日历日程. 当用户分享 calendar.google.com 链接、询问日程安排、需要查找、创建、更新、删除或移动日程、回复邀请、在提议时间前检查空闲/忙碌或日程冲突、创建专注时间或不在办公室状态块、通过短语快速添加日程或从 ICS 文件导入，或需要了解某人的工作地点及所在时区时使用. 请勿用于 Gmail、Chat 或 Google 任务.",
                "读取、创建并管理 Google 日历日程。当用户分享 calendar.google.com 链接、询问日程安排、需要查找、创建、更新、删除或移动日程、回复邀请、在提议时间前检查空闲/忙碌或日程冲突、创建专注时间或不在办公室状态块、通过短语快速添加日程或从 ICS 文件导入，或需要了解某人的工作地点及所在时区时使用。请勿用于 Gmail、Chat 或 Google 任务",
                "查看空闲情况、安排活动并回复邀请.",
                "查看空闲状态、安排日程并回复邀请.",
                "运行您的 Google Calendar。找到适合每个人的时间、发送邀请、锁定专注时间，并在标记任何冲突的情况下了解您一天的安排",
                "管理您的 Google Calendar。查找适合所有人的时间、发送邀请、预留专注时间，并获取每日日程简报及冲突提醒"
            ]
        },
        {
            source: 'gdocs',
            display: "Google 文档",
            descriptions: [
                "Read, create, edit, and manage Google Docs. Use when the user shares a docs.google.com URL, asks to summarize or extract content from a doc, wants a doc drafted, edited, formatted, or commented on, wants tables, images, or smart chips inserted, wants markdown imported or synchronized with a doc, or wants a doc exported. Requires a known document ID — to find documents, use the gdrive skill from the Google Drive plugin; if it isn't installed, ask the user for the doc link. Don't use for Google Sheets, Slides, or Drive file management.",
                "Read, draft, and edit docs.",
                "Read and write your Google Docs. Summarize any doc from its link, draft proposals and announcements in a new doc, and reply to and resolve open comments.",
                "读取、创建、编辑并管理 Google 文档. 当用户分享 docs.google.com 链接、要求总结或提取文档内容、起草、编辑、排版或评论文档、插入表格、图片或智能画布卡片、导入或同步 Markdown 到文档，或导出文档时使用. 需要已知的文档 ID —— 如需查找文档，请使用 Google Drive 插件中的 gdrive 技能; 若尚未安装，请向用户索取文档链接. 请勿用于 Google 表格、幻灯片或云端硬盘文件管理.",
                "读取、创建、编辑并管理 Google 文档。当用户分享 docs.google.com 链接、要求总结或提取文档内容、起草、编辑、排版或评论文档、插入表格、图片或智能画布卡片、导入或同步 Markdown 到文档，或导出文档时使用。需要已知的文档 ID —— 如需查找文档，请使用 Google Drive 插件中的 gdrive 技能；若尚未安装，请向用户索取文档链接。请勿用于 Google 表格、幻灯片或云端硬盘文件管理",
                "读取、起草和编辑文档.",
                "阅读、起草和编辑文档.",
                "读写您的 Google Docs. 通过链接总结任意文档，在新文档中起草提案与公告，以及回复并解决未处理的评论.",
                "阅读并编写您的 Google Docs. 通过链接总结任何文档、在新建文档中起草方案和公告，并回复和解决未结评论."
            ]
        },
        {
            source: 'gdrive',
            display: "Google 云端硬盘",
            descriptions: [
                "Browse, search, and manage Google Drive files and folders. Use when the user shares a drive.google.com URL, asks what is in a folder, wants a file found, downloaded, uploaded, updated in place, moved, copied, or renamed, wants a Google file exported to PDF, Markdown, or CSV, wants comments read or added, wants sharing and permissions checked or changed, or wants Drive activity watched. Don't use for editing the contents of a Doc, Sheet, or Slides deck.",
                "Browse, search, and manage Google Drive files and folders. Use when the user shares a drive.google.com URL, asks what is in a folder, wants a file found, downloaded, uploaded, updated in place, moved, copied, or renamed, wants a Google file exported to PDF, Markdown, or CSV, wants comments read or added, or wants sharing and permissions checked or changed. Don't use for editing the contents of a Doc, Sheet, or Slides deck.",
                "Search, upload, download, and share files.",
                "Find and organize your Google Drive. Search across your files, tidy up folders, share them with the right people, and download or export them as PDF, CSV, or Markdown.",
                "浏览、搜索并管理 Google 云端硬盘文件和文件夹. 当用户分享 drive.google.com 链接、询问文件夹中的内容、需要查找、下载、上传、就地更新、移动、复制或重命名文件、将 Google 文件导出为 PDF、Markdown 或 CSV、读取或添加评论、检查或更改共享权限，或监控云端硬盘动态时使用. 请勿用于编辑文档、表格或幻灯片的内容.",
                "浏览、搜索并管理 Google 云端硬盘文件和文件夹. 当用户分享 drive.google.com 链接、询问文件夹中的内容、需要查找、下载、上传、就地更新、移动、复制或重命名文件、将 Google 文件导出为 PDF、Markdown 或 CSV、读取或添加评论，或检查或更改共享权限时使用. 请勿用于编辑文档、表格或幻灯片的内容.",
                "浏览、搜索并管理 Google 云端硬盘文件和文件夹。当用户分享 drive.google.com 链接、询问文件夹中的内容、需要查找、下载、上传、就地更新、移动、复制或重命名文件、将 Google 文件导出为 PDF、Markdown 或 CSV、读取或添加评论、检查或更改共享权限，或监控云端硬盘动态时使用。请勿用于编辑文档、表格或幻灯片的内容",
                "搜索、上传、下载和共享文件.",
                "查找并整理您的 Google Drive。跨文件进行搜索、整理文件夹、与合适的人共享，并将其下载或导出为 PDF、CSV 或 Markdown",
                "查找并整理您的 Google Drive。跨文件搜索、整理文件夹、与合适的人员共享，以及将文件下载或导出为 PDF、CSV 或 Markdown"
            ]
        },
        {
            source: 'gmail',
            display: "Gmail",
            descriptions: [
                "Read, search, send, and manage Gmail messages, drafts, labels, and emoji reactions using a Go CLI. Use when reading emails, searching inbox, sending messages, reacting to messages with emoji, managing drafts, forwarding, checking vacation responder, managing labels, downloading attachments, or decoding \`mail.google.com\` Web UI URLs. Don't use for Google Chat messages or Calendar invites.",
                "Read, search, send, and manage Gmail messages, drafts, labels, and emoji reactions using a Go CLI. Use when reading emails, searching inbox, sending messages, reacting to messages with emoji, managing drafts, forwarding, checking vacation responder, managing labels, downloading attachments, or decoding mail.google.com Web UI URLs. Don't use for Google Chat messages or Calendar invites.",
                "Search, read, draft, and send emails in Gmail.",
                "Run your Gmail inbox. Search and summarize threads, draft replies, organize labels, and send messages with your approval.",
                "使用 Go CLI 读取、搜索、发送和管理 Gmail 邮件、草稿、标签及表情符号回应. 在阅读邮件、搜索收件箱、发送邮件、使用表情符号回应邮件、管理草稿、转发、检查自动休假回复、管理标签、下载附件或解码 \`mail.google.com\` Web 界面 URL 时使用. 请勿用于 Google Chat 消息或日历邀请.",
                "使用 Go CLI 读取、搜索、发送和管理 Gmail 邮件、草稿、标签及表情符号回应. 在阅读邮件、搜索收件箱、发送邮件、使用表情符号回应邮件、管理草稿、转发、检查自动休假回复、管理标签、下载附件或解码 mail.google.com Web 界面 URL 时使用. 请勿用于 Google Chat 消息或日历邀请.",
                "使用 Go CLI 读取、搜索、发送和管理 Gmail 邮件、草稿、标签及表情符号回应。",
                "在 Gmail 中搜索、阅读、起草并发送电子邮件.",
                "管理您的 Gmail 收件箱. 搜索并总结邮件会话、起草回复、整理标签，并在您批准后发送邮件."
            ]
        },
        {
            source: 'gsheets',
            display: "Google 表格",
            descriptions: [
                "Read, write, format, and manage Google Sheets. Use when the user shares a sheets.google.com or docs.google.com/spreadsheets URL, asks to read or summarize spreadsheet data, wants cells written, formatted, sorted, merged, or validated, wants rows/columns inserted or deleted, wants charts, pivot tables, or tables added, wants CSV imported, or wants a spreadsheet created, copied, shared, or exported. Don't use for Google Docs, Slides, or Drive file management.",
                "Read, write, and format spreadsheets.",
                "Read, write, and format your Google Sheets. Fill in formulas, sort and clean columns, import CSVs, build charts and pivot tables, and export the result.",
                "读取、编写、格式化并管理 Google 表格. 当用户分享 sheets.google.com 或 docs.google.com/spreadsheets 链接、要求读取或总结电子表格数据、需要写入、格式化、排序、合并或验证单元格、插入或删除行/列、添加图表、数据透视表或表格、导入 CSV，或创建、复制、共享或导出电子表格时使用. 请勿用于 Google 文档、幻灯片或云端硬盘文件管理.",
                "读取、编写、格式化并管理 Google 表格。当用户分享 sheets.google.com 或 docs.google.com/spreadsheets 链接、要求读取或总结电子表格数据、需要写入、格式化、排序、合并或验证单元格、插入或删除行/列、添加图表、数据透视表或表格、导入 CSV，或创建、复制、共享或导出电子表格时使用。请勿用于 Google 文档、幻灯片或云端硬盘文件管理",
                "读取、编写和格式化电子表格.",
                "阅读、编写和格式化电子表格.",
                "读写并格式化您的 Google Sheets。填充公式、排序和清理列、导入 CSV、构建图表与数据透视表，并导出结果",
                "阅读、编写和格式化您的 Google Sheets。填充公式、对列进行排序和清洗、导入 CSV、构建图表和数据透视表，并导出结果"
            ]
        },
        {
            source: 'gslides',
            display: "Google 幻灯片",
            descriptions: [
                "Read, create, and edit Google Slides presentations. Use when creating presentations, when the user shares a slides.google.com URL, asks to summarize or extract content from a deck, wants slides drafted or updated, or wants a presentation exported. Don't use for Google Docs, Sheets, or Drive file management.",
                "Read, edit, and export presentations.",
                "Build and polish your Google Slides. Turn notes into a deck, add slides, images, and speaker notes, and export the result to PDF or PowerPoint.",
                "读取、创建并编辑 Google 幻灯片演示文稿. 在创建演示文稿、用户分享 slides.google.com 链接、要求总结或提取演示文稿内容、起草或更新幻灯片，或导出演示文稿时使用. 请勿用于 Google 文档、表格或云端硬盘文件管理.",
                "读取、创建并编辑 Google 幻灯片演示文稿。在创建演示文稿、用户分享 slides.google.com 链接、要求总结或提取演示文稿内容、起草或更新幻灯片，或导出演示文稿时使用。请勿用于 Google 文档、表格或云端硬盘文件管理",
                "读取、编辑和导出演示文稿.",
                "阅读、编辑和导出演示文稿.",
                "构建并润色您的 Google Slides。将笔记转化为演示文稿，添加幻灯片、图片和演讲者备注，并将结果导出为 PDF 或 PowerPoint",
                "构建并润色您的 Google Slides。将笔记整理成演示文稿、添加幻灯片、图片和演讲者备注，并将结果导出为 PDF 或 PowerPoint"
            ]
        },
        {
            source: 'swarm',
            display: "蜂群协作",
            descriptions: [
                "(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task, each in its own conversation, collaborating through a shared message board. Use when the work splits into pieces that can be done at the same time, or when a second pair of eyes should check the first pair's work.",
                "(Preview & Quota Heavy) Run a swarm: several agents working in parallel on one task",
                "(预览且配额消耗较高) 运行蜂群协作: 多个智能体各自在独立会话中并行处理同一任务，并通过共享消息板协同配合. 当工作可拆分为可同时推进的多个部分，或需要引入独立第二视角复核把关先前工作成果时使用.",
                "(预览且配额消耗较高) 运行蜂群协作: 多个智能体各自在独立会话中并行处理同一任务"
            ]
        },
        {
            source: 'swarm_monitor',
            display: "蜂群监控",
            descriptions: [
                "ONLY for the native-swarm worker whose brief says it is the monitor. On a timer, it checks whether the whole swarm has stalled and calls on the one member who can unstick it. Coordinators and other workers: do not load this.",
                "ONLY for the native-swarm worker whose brief says it is the monitor.",
                "仅限任务简报中指定为监控员的原生蜂群工作节点使用. 它会按定时器检查整个蜂群是否处于停滞状态，并唤醒唯一能推动进展的成员打破僵局. 协调者及其他工作节点: 请勿加载此技能.",
                "仅限任务简报中指定为监控员的原生蜂群工作节点使用."
            ]
        },
        {
            source: 'swarm_pane',
            display: "蜂群面板",
            descriptions: [
                "ONLY for the coordinator of an active /swarm session. What the coordinator writes so the Swarm UI's Overview can show the swarm's goal, its groups of work and a screenshot timeline; load it before you brief and add the first workers. Outside /swarm, do not load this.",
                "ONLY for the coordinator of an active /swarm session.",
                "仅限活跃 /swarm 会话的协调者使用. 协调者用于编写蜂群界面概览所需的内容，以便展示蜂群目标、工作分组与截图时间线; 请在向蜂群下达任务简报并添加首批工作节点前加载此技能. 在 /swarm 之外，请勿加载此技能.",
                "仅限活跃 /swarm 会话的协调者使用.",
                "What the coordinator writes so the Swarm UI's Overview can show the swarm's goal, its groups of work and a screenshot timeline. Load it before you brief and add the first workers to a swarm.",
                "What the coordinator writes so the Swarm UI's Overview can show the swarm's goal, its groups of work and a screenshot timeline.",
                "协调者用于编写蜂群界面概览所需的内容，以便展示蜂群目标、工作分组与截图时间线. 请在向蜂群下达任务简报并添加首批工作节点前加载此技能.",
                "协调者用于编写蜂群界面概览所需的内容，以便展示蜂群目标、工作分组与截图时间线."
            ]
        },
        {
            source: 'conversations',
            display: "会话管理",
            descriptions: [
                "Manage local Antigravity conversations programmatically over HTTP+JSON: create a new conversation (with an optional initial prompt), list conversations, read conversation metadata and run state, rename, archive, pin, star, tag, or group conversations, and delete conversations. Use when the user asks to list, rename, pin, star, archive, delete, or start conversations, including the current one, or when a script, plugin, or automation needs to manage conversations outside of subagent tool calls.",
                "Manage local Antigravity conversations programmatically over HTTP+JSON",
                "通过 HTTP+JSON 以编程方式管理本地 Antigravity 会话: 创建新会话(可选附带初始提示词)、列出会话、读取会话元数据与运行状态、重命名、归档、置顶、星标、打标签或分组会话，以及删除会话. 当用户要求列出、重命名、置顶、星标、归档、删除或启动会话(包括当前会话)，或当脚本、插件或自动化需要在子智能体工具调用之外管理会话时使用.",
                "通过 HTTP+JSON 以编程方式管理本地 Antigravity 会话"
            ]
        },
        {
            source: 'document_deliverables',
            display: "文档交付物",
            descriptions: [
                "Produces and verifies spreadsheets (.xlsx), documents (.docx), slide decks (.pptx), and PDFs (.pdf). Use when creating, editing, or filling .xlsx, .docx, .pptx, or .pdf files. Don't use for plain Markdown, source code, JSON/CSV/YAML data files, or interactive HTML widgets.",
                "Produces and verifies spreadsheets (.xlsx), documents (.docx), slide decks (.pptx), and PDFs (.pdf).",
                "生成并验证电子表格(.xlsx)、文档(.docx)、演示文稿(.pptx)及 PDF(.pdf). 在创建、编辑或填充 .xlsx、.docx、.pptx 或 .pdf 文件时使用. 请勿用于纯 Markdown、源代码、JSON/CSV/YAML 数据文件或交互式 HTML 小组件.",
                "生成并验证电子表格(.xlsx)、文档(.docx)、演示文稿(.pptx)及 PDF(.pdf)."
            ]
        }
    ];

    function getSkillPickerDisplayEntry(textNodes) {
        const values = textNodes.map(textNode => norm(textNode.nodeValue));
        return SKILL_PICKER_DISPLAY_ENTRIES.find(entry => {
            const hasName = values.includes(entry.source) || values.includes(entry.display);
            const hasDescription = entry.descriptions.some(description => {
                return values.some(value => value === description || value.includes(description));
            });
            return hasName && hasDescription;
        }) || null;
    }

    function translateSkillPickerEntry(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        if (element.hasAttribute(SKIP_TRANSLATION_ATTR)) return false;
        if (BLOCKED_TEST_IDS.has(element.getAttribute('data-testid'))) return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length < 2) return false;
        const entry = getSkillPickerDisplayEntry(textNodes);
        if (!entry) return false;

        if (Array.from(element.children || []).some(child => {
            return !!getSkillPickerDisplayEntry(collectTextNodes(child));
        })) return false;

        let changed = false;
        const nameNode = textNodes.find(textNode => {
            const v = norm(textNode.nodeValue);
            return v === entry.source || v === entry.display;
        });
        if (nameNode && norm(nameNode.nodeValue) === entry.source) {
            if (replaceTextNode(nameNode, entry.display)) changed = true;
        }

        for (const tn of textNodes) {
            if (tn === nameNode) continue;
            const rawVal = norm(tn.nodeValue);
            if (!rawVal || rawVal.length < 4) continue;
            const trans = map.get(rawVal) || lowerMap.get(rawVal.toLowerCase());
            if (trans && replaceTextNode(tn, trans)) {
                changed = true;
            }
        }

        return changed;
    }

    const SKILL_PICKER_SOURCE_MAP = new Map();
    for (let i = 0; i < SKILL_PICKER_DISPLAY_ENTRIES.length; i++) {
        SKILL_PICKER_SOURCE_MAP.set(SKILL_PICKER_DISPLAY_ENTRIES[i].source, SKILL_PICKER_DISPLAY_ENTRIES[i]);
    }

    function translateSkillPickerNameTextNode(node, value, preNorm) {
        const normalized = preNorm !== undefined ? preNorm : norm(value);
        if (!SKILL_PICKER_SOURCE_MAP.has(normalized)) return false;

        // React can replace only the skill-name text node after the row was
        // translated. The exact-name prefilter keeps this ancestor walk narrow.
        let current = node.parentElement;
        for (let depth = 0; current && depth < 4; depth++) {
            if (translateSkillPickerEntry(current)) return true;
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return false;
    }

    function translateUsedSkillNameTextNode(node, value, preNorm) {
        const normalized = preNorm !== undefined ? preNorm : norm(value);
        const entry = SKILL_PICKER_SOURCE_MAP.get(normalized);
        if (!entry) return false;

        let current = node.parentElement;
        for (let depth = 0; current && depth < 6; depth++) {
            if (current === document.body || current === document.documentElement) break;
            const text = getBoundedTextContent(current, 96, 2500);
            if (text === null) break;
            if (/(?:Skills?\\s+Used|已使用的技能)/i.test(text)) {
                return replaceTextNode(node, entry.display);
            }
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return false;
    }

    function translateAgentLoadingStatus(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        if (element.getAttribute('data-testid') !== 'agent-loading') return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0 || textNodes.some(textNode => isInBlockedZone(textNode))) return false;
        const prefixNode = textNodes.find(textNode => /^(?:Working|处理中|工作中)$/i.test(norm(textNode.nodeValue)));
        if (!prefixNode || norm(prefixNode.nodeValue) === "工作中") return false;
        return replaceTextNode(prefixNode, (prefixNode.nodeValue || '').replace(/Working|处理中/i, "工作中"));
    }

    function translateWorkingStatusContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        if (element.getAttribute('data-testid') === 'agent-loading') return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0 || textNodes.some(textNode => isInBlockedZone(textNode))) return false;
        const original = textNodes.map(textNode => textNode.nodeValue || '').join('');
        const translated = getWorkingStatusTranslation(original);
        if (!translated || norm(original) === translated) return false;

        if (Array.from(element.children || []).some(child => {
            return !!getWorkingStatusTranslation(child.textContent || '');
        })) return false;

        const workingIndex = textNodes.findIndex(textNode => /Working|处理中|工作中/i.test(textNode.nodeValue || ''));
        if (workingIndex < 0) return false;
        for (let i = 0; i < textNodes.length; i++) {
            replaceTextNode(textNodes[i], i === workingIndex ? translated : '');
        }
        return true;
    }

    function translateCompactCountLabelContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0) return false;
        const original = norm(textNodes.map(textNode => textNode.nodeValue || '').join(''));
        const translated = getCompactCountLabelTranslation(original);
        if (!translated || translated === original) return false;

        const isFoldButton = /^(\\+)?\\s*\\d+\\s+more\\s+lines?$/i.test(original);
        if (!isFoldButton && (isInBlockedZone(element) || textNodes.some(textNode => isInBlockedZone(textNode)))) return false;

        if (Array.from(element.children || []).some(child => {
            return !!getCompactCountLabelTranslation(child.textContent || '');
        })) return false;

        if (textNodes.length === 1) return replaceTextNode(textNodes[0], translated);

        const countIndex = textNodes.findIndex(textNode => /^\\s*\\d+\\s*$/.test(textNode.nodeValue || ''));
        if (countIndex < 0) {
            const seeAllMatch = original.match(/^(?:See all|显示全部|查看全部)\\s*[（(]\\s*(\\d+)\\s*[)）]$/i);
            if (seeAllMatch) {
                replaceTextNode(textNodes[0], "显示全部 (" + seeAllMatch[1] + ")");
                for (let i = 1; i < textNodes.length; i++) {
                    replaceTextNode(textNodes[i], '');
                }
                return true;
            }
            if (/^(?:Listed|列出了)\\s*\\d+/i.test(original)) {
                const countedTaskIndex = textNodes.findIndex(textNode => {
                    return /^(\\d+)\\s*(?:tasks?|个任务\\s*s?)(?:\\s*[>v›❯〉→∨˅⌄▼▽⋁↓])?$/i.test(norm(textNode.nodeValue));
                });
                if (countedTaskIndex > 0) {
                    const countedTaskMatch = norm(textNodes[countedTaskIndex].nodeValue).match(/^(\\d+)\\s*(?:tasks?|个任务\\s*s?)(?:\\s*([>v›❯〉→∨˅⌄▼▽⋁↓]))?$/i);
                    for (let i = 0; i < countedTaskIndex; i++) {
                        replaceTextNode(textNodes[i], i === countedTaskIndex - 1 ? "列出了 " : '');
                    }
                    replaceTextNode(textNodes[countedTaskIndex], countedTaskMatch[1] + " 个任务" + (countedTaskMatch[2] ? " " + countedTaskMatch[2] : ""));
                    for (let i = countedTaskIndex + 1; i < textNodes.length; i++) {
                        const trailingArrow = norm(textNodes[i].nodeValue).match(/^[>v›❯〉→∨˅⌄▼▽⋁↓]$/);
                        replaceTextNode(textNodes[i], trailingArrow ? textNodes[i].nodeValue : '');
                    }
                    return true;
                }
            }
            return false;
        }

        const count = (textNodes[countIndex].nodeValue || '').trim();
        const translatedCountIndex = translated.indexOf(count);
        if (translatedCountIndex < 0) return false;
        const prefix = translated.slice(0, translatedCountIndex);
        let suffix = translated.slice(translatedCountIndex + count.length);
        let trailingMarker = '';
        if (textNodes.length > countIndex + 2) {
            const markerMatch = suffix.match(/^(.*?)([）>v›❯〉→∨˅⌄▼▽⋁↓])$/);
            if (markerMatch) {
                suffix = markerMatch[1];
                trailingMarker = markerMatch[2];
            }
        }

        for (let i = 0; i < countIndex; i++) {
            replaceTextNode(textNodes[i], i === countIndex - 1 ? prefix : '');
        }
        replaceTextNode(textNodes[countIndex], count);
        for (let i = countIndex + 1; i < textNodes.length; i++) {
            let value = i === countIndex + 1 ? suffix : '';
            if (trailingMarker && i === textNodes.length - 1) value = trailingMarker;
            replaceTextNode(textNodes[i], value);
        }
        return true;
    }

    function translateQuotaNoticeContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0 || textNodes.some(textNode => isInBlockedZone(textNode))) return false;
        const original = norm(textNodes.map(textNode => textNode.nodeValue || '').join(''));
        const translated = getQuotaNoticeTranslation(original);
        if (!translated || translated === original) return false;

        if (Array.from(element.children || []).some(child => {
            return !!getQuotaNoticeTranslation(child.textContent || '');
        })) return false;

        if (textNodes.length === 1) return replaceTextNode(textNodes[0], translated);

        const durationIndex = textNodes.findIndex(textNode => {
            return !!getQuotaDurationTranslation(textNode.nodeValue || '');
        });
        if (durationIndex < 0) return false;

        const translatedDuration = getQuotaDurationTranslation(textNodes[durationIndex].nodeValue || '');
        const translatedDurationIndex = translated.indexOf(translatedDuration);
        if (translatedDurationIndex < 0) return false;
        const prefix = translated.slice(0, translatedDurationIndex);
        const suffix = translated.slice(translatedDurationIndex + translatedDuration.length);

        for (let i = 0; i < durationIndex; i++) {
            replaceTextNode(textNodes[i], i === durationIndex - 1 ? prefix : '');
        }
        replaceTextNode(textNodes[durationIndex], translatedDuration);
        for (let i = durationIndex + 1; i < textNodes.length; i++) {
            replaceTextNode(textNodes[i], i === durationIndex + 1 ? suffix : '');
        }
        return true;
    }

    function getArchivedConversationNoticeTranslation(value) {
        const noticePattern = /^(?:View|视图|查看)\\s*(?:an\\s+archived\\s+conversation|(?:an\\s+)?个?\\s*已归档(?:的)?(?:会话|对话))\\s*(?:in|，?请前往)\\s*(?:History|历史记录)[.。]?$/i;
        return noticePattern.test(norm(value)) ? "可在“历史记录”中查看已归档的会话" : null;
    }

    function translateArchivedConversationNotice(element) {
        if (!element) return false;
        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;

        for (let depth = 0; current && depth < 7; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(current) || !getArchivedConversationNoticeTranslation(current.textContent)) {
                current = current.parentElement || (current.parentNode && current.parentNode.host);
                continue;
            }

            const historyElement = Array.from(current.querySelectorAll('*')).find(candidate => {
                return !isInBlockedZone(candidate) && /^(?:History|历史记录)[.。]?$/i.test(norm(candidate.textContent));
            });
            if (!historyElement) return false;

            const textNodes = collectTextNodes(current);
            const historyTextNodes = collectTextNodes(historyElement);
            if (textNodes.length === 0 || historyTextNodes.length === 0 || textNodes.some(textNode => isInBlockedZone(textNode))) return false;

            const firstHistoryIndex = textNodes.indexOf(historyTextNodes[0]);
            const lastHistoryIndex = textNodes.indexOf(historyTextNodes[historyTextNodes.length - 1]);
            if (firstHistoryIndex <= 0 || lastHistoryIndex < firstHistoryIndex) return false;

            const prefixNodes = textNodes.slice(0, firstHistoryIndex);
            const suffixNodes = textNodes.slice(lastHistoryIndex + 1);
            replaceTextNode(prefixNodes[0], "可在");
            for (let i = 1; i < prefixNodes.length; i++) replaceTextNode(prefixNodes[i], '');
            replaceTextNode(historyTextNodes[0], "历史记录");
            for (let i = 1; i < historyTextNodes.length; i++) replaceTextNode(historyTextNodes[i], '');

            if (suffixNodes.length > 0) {
                replaceTextNode(suffixNodes[0], "中查看已归档的会话");
                for (let i = 1; i < suffixNodes.length; i++) replaceTextNode(suffixNodes[i], '');
            } else {
                historyElement.parentNode.insertBefore(document.createTextNode("中查看已归档的会话"), historyElement.nextSibling);
            }
            return true;
        }
        return false;
    }

    function translateInputDisabledNotice(element) {
        if (!element) return false;
        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;

        for (let depth = 0; current && depth < 7; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(current)) {
                current = current.parentElement || (current.parentNode && current.parentNode.host);
                continue;
            }

            const rawText = norm(current.textContent);
            if (!/(?:Input disabled because|输入已禁用[，,]因为)/i.test(rawText) ||
                !/(?:does not exist|Create the folder in this|不存在.*在此)/i.test(rawText)) {
                current = current.parentElement || (current.parentNode && current.parentNode.host);
                continue;
            }

            if (rawText.includes("输入已禁用，因为") && rawText.includes("中创建该文件夹")) {
                return true;
            }

            const projectElement = Array.from(current.querySelectorAll('*')).find(candidate => {
                return !isInBlockedZone(candidate) && /^(?:project|项目)[.。]?$/i.test(norm(candidate.textContent));
            });
            if (!projectElement) {
                current = current.parentElement || (current.parentNode && current.parentNode.host);
                continue;
            }

            const textNodes = collectTextNodes(current);
            const projectTextNodes = collectTextNodes(projectElement);
            if (textNodes.length === 0 || projectTextNodes.length === 0 || textNodes.some(tn => isInBlockedZone(tn))) {
                return false;
            }

            const firstProjectIndex = textNodes.indexOf(projectTextNodes[0]);
            const lastProjectIndex = textNodes.indexOf(projectTextNodes[projectTextNodes.length - 1]);
            if (firstProjectIndex <= 0 || lastProjectIndex < firstProjectIndex) {
                return false;
            }

            const prefixIndex = textNodes.findIndex((tn, idx) => {
                return idx < firstProjectIndex && /(?:Input disabled because|输入已禁用[，,]因为)/i.test(tn.nodeValue || '');
            });
            if (prefixIndex < 0) {
                current = current.parentElement || (current.parentNode && current.parentNode.host);
                continue;
            }

            const middleNodes = [];
            for (let i = prefixIndex + 1; i < firstProjectIndex; i++) {
                const val = textNodes[i].nodeValue || '';
                if (/(?:does not exist|Create the folder in this|不存在|请在此)/i.test(val)) {
                    middleNodes.push(textNodes[i]);
                }
            }
            if (middleNodes.length === 0) {
                current = current.parentElement || (current.parentNode && current.parentNode.host);
                continue;
            }

            replaceTextNode(textNodes[prefixIndex], "输入已禁用，因为 ");

            replaceTextNode(middleNodes[0], " 不存在. 请在此");
            for (let i = 1; i < middleNodes.length; i++) {
                replaceTextNode(middleNodes[i], '');
            }

            replaceTextNode(projectTextNodes[0], "项目");
            for (let i = 1; i < projectTextNodes.length; i++) {
                replaceTextNode(projectTextNodes[i], '');
            }

            const suffixNodes = textNodes.slice(lastProjectIndex + 1);
            if (suffixNodes.length > 0) {
                replaceTextNode(suffixNodes[0], "中创建该文件夹");
                for (let i = 1; i < suffixNodes.length; i++) {
                    replaceTextNode(suffixNodes[i], '');
                }
            } else {
                const suffixNode = document.createTextNode("中创建该文件夹");
                translatedValues.set(suffixNode, "中创建该文件夹");
                projectElement.parentNode.insertBefore(suffixNode, projectElement.nextSibling);
            }
            return true;
        }
        return false;
    }

    function translateDuplicateProjectInlineWarning(element) {
        if (!element) return false;
        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;

        for (let depth = 0; current && depth < 4; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(current)) {
                current = current.parentElement;
                continue;
            }

            const bounded = getBoundedTextContent(current, 16, 160);
            if (!bounded) break;
            const rawText = norm(bounded);
            if (!/(?:with the same folders? exists|A similar.*exists|已存在包含相同文件夹|已存在类似)/i.test(rawText)) {
                current = current.parentElement;
                continue;
            }

            if (rawText.includes("已存在包含相同文件夹") || rawText.includes("已存在类似")) {
                return true;
            }

            const projectBtn = Array.from(current.querySelectorAll("button")).find(btn => {
                return !isInBlockedZone(btn) && /^(?:project|项目)$/i.test(norm(btn.textContent));
            });
            if (!projectBtn) {
                current = current.parentElement;
                continue;
            }

            const prefixSpan = projectBtn.previousElementSibling;
            const suffixSpan = projectBtn.nextElementSibling;
            if (!prefixSpan || !suffixSpan) {
                current = current.parentElement;
                continue;
            }

            const prefixText = norm(prefixSpan.textContent);
            const suffixText = norm(suffixSpan.textContent);

            const isSimilar = /similar/i.test(prefixText) || (/exists/i.test(suffixText) && !/folder/i.test(suffixText));
            const isMulti = /folders/i.test(suffixText);

            const newPrefix = isSimilar
                ? "已存在类似的 "
                : (isMulti ? "已存在包含相同文件夹组合的 " : "已存在包含相同文件夹的 ");

            const prefixNodes = collectTextNodes(prefixSpan);
            if (prefixNodes.length > 0) {
                replaceTextNode(prefixNodes[0], newPrefix);
                for (let i = 1; i < prefixNodes.length; i++) replaceTextNode(prefixNodes[i], "");
            }

            const btnNodes = collectTextNodes(projectBtn);
            if (btnNodes.length > 0) {
                replaceTextNode(btnNodes[0], "项目");
                for (let i = 1; i < btnNodes.length; i++) replaceTextNode(btnNodes[i], "");
            }

            const suffixNodes = collectTextNodes(suffixSpan);
            for (let i = 0; i < suffixNodes.length; i++) {
                replaceTextNode(suffixNodes[i], "");
            }

            return true;
        }
        return false;
    }

    function translateDuplicateProjectModalNotice(element) {
        if (!element) return false;
        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;

        for (let depth = 0; current && depth < 5; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(current)) {
                current = current.parentElement;
                continue;
            }

            const rawText = norm(current.textContent);
            if (!/(?:already exists for this (?:folder|combination of folders)|已存在于此文件夹中|已存在于这些文件夹组合中)/i.test(rawText) ||
                !/(?:Would you like to continue using it or make a new one\\?|您是否希望继续使用该项目)/i.test(rawText)) {
                current = current.parentElement;
                continue;
            }

            let noticeContainer = current;
            if (current.querySelector("button")) {
                const candidate = Array.from(current.querySelectorAll("div, p")).find(child => {
                    if (child.querySelector("button")) return false;
                    const childText = norm(child.textContent);
                    return /(?:already exists for this (?:folder|combination of folders)|已存在于此文件夹中|已存在于这些文件夹组合中)/i.test(childText) &&
                           /(?:Would you like to continue using it or make a new one\\?|您是否希望继续使用该项目)/i.test(childText);
                });
                if (candidate) {
                    noticeContainer = candidate;
                } else {
                    current = current.parentElement;
                    continue;
                }
            }

            const noticeText = norm(noticeContainer.textContent);
            if (noticeText.includes("已存在于此文件夹中") || noticeText.includes("已存在于这些文件夹组合中")) {
                return true;
            }

            const spans = Array.from(noticeContainer.querySelectorAll("span")).filter(s => !isInBlockedZone(s));
            if (spans.length === 0) {
                current = current.parentElement;
                continue;
            }

            const nameSpan = spans[0];
            const allTextNodes = collectTextNodes(noticeContainer);
            const nameTextNodes = collectTextNodes(nameSpan);
            if (allTextNodes.length === 0 || nameTextNodes.length === 0) {
                current = current.parentElement;
                continue;
            }

            const firstNameIndex = allTextNodes.indexOf(nameTextNodes[0]);
            const lastNameIndex = allTextNodes.indexOf(nameTextNodes[nameTextNodes.length - 1]);
            if (firstNameIndex <= 0 || lastNameIndex < firstNameIndex) {
                current = current.parentElement;
                continue;
            }

            const isMulti = /combination of folders/i.test(noticeText);
            const suffixText = isMulti
                ? " 已存在于这些文件夹组合中. 您是否希望继续使用该项目或创建一个新项目?"
                : " 已存在于此文件夹中. 您是否希望继续使用该项目或创建一个新项目?";

            const beforeNodes = allTextNodes.slice(0, firstNameIndex);
            replaceTextNode(beforeNodes[0], "项目 ");
            for (let i = 1; i < beforeNodes.length; i++) {
                replaceTextNode(beforeNodes[i], "");
            }

            const afterNodes = allTextNodes.slice(lastNameIndex + 1);
            if (afterNodes.length > 0) {
                replaceTextNode(afterNodes[0], suffixText);
                for (let i = 1; i < afterNodes.length; i++) {
                    replaceTextNode(afterNodes[i], "");
                }
            }

            return true;
        }
        return false;
    }

    function translateShowMoreStatus(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const match = norm(element.textContent).match(/^Show\\s+(\\d+)\\s+more(?:\\.\\.\\.|…)?$/i);
        if (!match) return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0) return false;
        replaceTextNode(textNodes[0], "显示另外 " + match[1] + " 个...");
        for (let i = 1; i < textNodes.length; i++) replaceTextNode(textNodes[i], '');
        return true;
    }

    function getBaselineQuotaRefreshTranslation(value) {
        const match = norm(value).match(/^Your plan(?:'s|’s) baseline quota will refresh on\\s+(.+?)[.。]$/i);
        if (!match) return null;

        let refreshTime = match[1].trim();
        if (/^\\d+$/.test(refreshTime)) return null;
        const strayPrefix = refreshTime.match(/^\\d+\\.\\s+(\\d{2}\\/\\d{1,2}\\/\\d{1,2}\\s+\\d{1,2}:\\d{2}:\\d{2})$/);
        if (strayPrefix) refreshTime = strayPrefix[1];

        return "您当前计划的基础配额将于 " + refreshTime + " 刷新";
    }

    function replaceTextRange(textNodes, start, end, value) {
        let offset = 0;
        let replaced = false;
        for (const textNode of textNodes) {
            const original = textNode.nodeValue || '';
            const nodeStart = offset;
            const nodeEnd = nodeStart + original.length;
            offset = nodeEnd;

            if (nodeEnd <= start || nodeStart >= end) continue;

            const before = start > nodeStart ? original.slice(0, start - nodeStart) : '';
            const after = end < nodeEnd ? original.slice(end - nodeStart) : '';
            if (!replaced) {
                replaceTextNode(textNode, before + value);
                replaced = true;
                if (after && textNode.parentNode) {
                    textNode.parentNode.insertBefore(document.createTextNode(after), textNode.nextSibling);
                }
            } else {
                if (after) {
                    translatedValues.delete(textNode);
                    textNode.nodeValue = after;
                } else {
                    replaceTextNode(textNode, '');
                }
            }
        }
        return replaced;
    }

    function translateBaselineQuotaNotice(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        if (Array.from(element.children || []).some(child => /Your plan(?:'s|’s) baseline quota will refresh on/i.test(child.textContent || ''))) {
            return false;
        }
        const textNodes = collectTextNodes(element).filter(textNode => !isInBlockedZone(textNode));
        if (textNodes.length === 0) return false;

        const text = textNodes.map(textNode => textNode.nodeValue || '').join('');
        const match = text.match(/Your plan(?:'s|’s) baseline quota will refresh on\\s+(.+?)\\.(?=\\s*(?:To continue using this model now, enable AI Credit overages\\.|You can upgrade to a Google AI Ultra plan to receive higher rate limits\\.|View plans?\\.?|$))/i);
        if (!match || typeof match.index !== 'number') return false;

        const translated = getBaselineQuotaRefreshTranslation(match[0]);
        if (!translated) return false;
        return replaceTextRange(textNodes, match.index, match.index + match[0].length, translated);
    }

    function getAgentSourceDisplayName(value) {
        const normalized = norm(value);
        if (/^browser$/i.test(normalized)) return "浏览器";
        if (/^(?:Root|Main)\\s+Agent$/i.test(normalized)) return "主智能体";
        return normalized;
    }

    function getDynamicSubagentStatusTranslation(value) {
        const normalized = norm(value);
        let match = normalized.match(/^Found\\s+(\\d+)\\s+subagents?(?:\\s*([>›❯〉→]))?$/i);
        if (match) return "找到 " + match[1] + " 个子智能体" + (match[2] ? " " + match[2] : "");

        match = normalized.match(/^Found\\s+(?:Subagents?|子智能体)$/i);
        if (match) return "已找到子智能体";

        match = normalized.match(/^Found\\s+(?:Browsers?|浏览器)(?:\\s*([>›❯〉→]))?$/i);
        if (match) return "已找到浏览器" + (match[1] ? " " + match[1] : "");

        match = normalized.match(/^(?:Killed|已中止)\\s+(\\d+)\\s+subagents?(?:\\s*([>›❯〉→]))?$/i);
        if (match) return "已中止 " + match[1] + " 个子智能体" + (match[2] ? " " + match[2] : "");

        match = normalized.match(/^Message\\s+from\\s+(?:Root\\s+Agent|主智能体)(?:\\s*([>›❯〉→]))?$/i);
        if (match) return "来自主智能体的消息" + (match[1] ? " " + match[1] : "");

        match = normalized.match(/^Error\\s+from\\s+(.+?)\\s+\\(([^()]+)\\)(?:\\s*([>›❯〉→]))?$/i);
        if (match) return "来自" + getAgentSourceDisplayName(match[1]) + "（" + match[2] + "）的错误" + (match[3] ? " " + match[3] : "");

        match = normalized.match(/^Error\\s+from\\s+\\(([^()]+)\\)(?:\\s*([>›❯〉→]))?$/i);
        if (match) {
            const displayName = getAgentSourceDisplayName(match[1]);
            const source = displayName === match[1] ? " " + match[1] + " " : displayName + "（" + match[1] + "）";
            return "来自" + source + "的错误" + (match[2] ? " " + match[2] : "");
        }

        match = normalized.match(/^Timed\\s+(\\d+)\\s+(seconds?|minutes?|hours?)(?:\\s*([>›❯〉→]))?$/i);
        if (match) {
            const unit = /^second/i.test(match[2]) ? "秒" : /^minute/i.test(match[2]) ? "分钟" : "小时";
            return "耗时 " + match[1] + " " + unit + (match[3] ? " " + match[3] : "");
        }

        match = normalized.match(/^Messaged\\s+Root\\s+Agent(?:\\s*([>›❯〉→]))?$/i);
        if (match) return "已向主智能体发送消息" + (match[1] ? " " + match[1] : "");

        match = normalized.match(/^(\\d+)\\s+tasks?\\s+running,\\s*(\\d+)\\s+active\\s+goals?$/i);
        if (match) return match[1] + " 个任务正在运行，" + match[2] + " 个活跃目标";

        match = normalized.match(/^(\\d+)\\s+subagents?\\s*\\/\\s*tasks?\\s+running$/i);
        if (match) return match[1] + " 个子智能体/任务正在运行";

        match = normalized.match(/^(\\d+)\\s+active\\s+goals?$/i);
        if (match) return match[1] + " 个活跃目标";

        match = normalized.match(/^Goals?\\s+(\\d+)$/i);
        if (match) return "目标 " + match[1];

        match = normalized.match(/^(\\d+)\\s+(?:Side\\s+Questions?|个?侧边提问)(?:\\s*([>›❯〉→]))?$/i);
        if (match) return match[1] + " 个侧边提问" + (match[2] ? " " + match[2] : "");

        match = normalized.match(/^(\\d+)\\s+questions?$/i);
        if (match) return match[1] + " 个问题";

        match = normalized.match(/^View\\s+(\\d+)\\s+side\\s+questions?(?:\\s*([>›❯〉→]))?$/i);
        if (match) return "查看 " + match[1] + " 个侧边提问" + (match[2] ? " " + match[2] : "");

        match = normalized.match(/^Question\\s+(\\d+)\\s+of\\s+(\\d+)$/i);
        if (match) return "第 " + match[1] + " 个问题，共 " + match[2] + " 个";

        match = normalized.match(/^Side\\s+question\\s+failed:\\s*(.+)$/i);
        if (match) return "侧边提问失败：" + match[1];

        match = normalized.match(/^Side\\s+question\\s+answered\\.?$/i);
        if (match) return "侧边提问已回答";

        match = normalized.match(/^Asked\\s+(\\d+)\\s+questions?$/i);
        if (match) return "已询问 " + match[1] + " 个问题";

        match = normalized.match(/^(\\d+)\\s+subagents?\\s+(running|blocked|completed|failed)$/i);
        if (match) {
            const stateMap = {
                running: "正在运行",
                blocked: "已阻塞",
                completed: "已完成",
                failed: "已失败"
            };
            return match[1] + " 个子智能体" + stateMap[match[2].toLowerCase()];
        }
        return null;
    }

    function getBracketedTaskStatusTranslation(value) {
        const normalized = norm(value);
        const match = normalized.match(/^\\[(Completed|Blocked|Running|Failed|Stopped|In Progress|Cancelled|Canceled)\\](?:\\s+(.+))?$/i);
        if (!match) return null;

        const sourceStatus = match[1];
        const translatedStatus = map.get(sourceStatus)
            || lowerMap.get(sourceStatus.toLowerCase());
        if (!translatedStatus) return null;
        return "[" + translatedStatus + "]" + (match[2] ? " " + match[2] : "");
    }

    
    function getBulletedStatusTranslation(value) {
        if (!value) return null;
        const normalized = norm(value);
        const match = normalized.match(/^([●•·◦∙○]|\\u2022|\\u25CF|\\u25CB)\\s*(Running|Completed|Failed|Stopped|In Progress|Cancelled|Canceled|Scheduled|Pending|Paused|Idle|Blocked)\\b/i);
        if (!match) return null;
        const statusKey = match[2];
        const translatedStatus = map.get(statusKey) || lowerMap.get(statusKey.toLowerCase());
        if (!translatedStatus) return null;
        return match[1] + " " + translatedStatus;
    }

function getModelUnavailableRetryTranslation(value) {
        if (!value || typeof value !== 'string') return null;
        const valNorm = norm(value);
        if (!/^Model\\s+unavailable,\\s*retrying\\b/i.test(valNorm)) return null;
        const m = valNorm.match(/^Model\\s+unavailable,\\s*retrying(?:\\s+in\\s+(\\d+)s)?(?:\\s*\\(attempt\\s+(\\d+)\\/(\\d+)\\))?$/i);
        if (!m) return null;
        let res = m[1] ? "模型不可用，将在 " + m[1] + " 秒后重试" : "模型不可用，正在重试";
        if (m[2] && m[3]) {
            res += " (第 " + m[2] + "/" + m[3] + " 次尝试)";
        }
        return res;
    }

    const DYNAMIC_PRODUCT_EXACT_MAP = Object.assign(Object.create(null), {
        "no automations yet": "暂无自动化任务",
        "no runs yet": "暂无运行记录",
        "runs": "运行记录",
        "next run": "下次运行",
        "last run": "上次运行",
        "stop editing": "停止编辑",
        "reset to default": "重置为默认值",
        "reset to defaults": "重置为默认值",
        "reset all to default": "全部重置为默认值",
        "reset all to defaults": "全部重置为默认值",
        "open in": "打开方式",
        "change...": "更改...",
        "change…": "更改...",
        "press keys...": "按下按键...",
        "press keys…": "按下按键...",
        "search projects...": "搜索项目...",
        "search projects…": "搜索项目...",
        "search or enter a url": "搜索或输入网址",
        "search or enter a url...": "搜索或输入网址...",
        "search or enter a url…": "搜索或输入网址...",
        "voice chat": "语音会话",
        "voice transcript": "语音逐字稿",
        "voice speed": "语速",
        "listening. ask anything.": "正在聆听. 请随时提问.",
        "ask anything": "提问任何问题",
        "uses your local clone": "使用您的本地克隆，",
        "uses your local clone,": "使用您的本地克隆，",
        "clones this repo in a cloud environment": "在云环境中克隆此仓库",
        "clones this repo in a cloud environment.": "在云环境中克隆此仓库",
        "loading branches...": "正在加载分支...",
        "loading branches…": "正在加载分支...",
        "your use is subject to the": ". 您对本服务的使用受 ",
        ". your use is subject to the": ". 您对本服务的使用受 ",
        "。 your use is subject to the": ". 您对本服务的使用受 "
    });

    function getDynamicProductUiTranslation(value, node = null) {
        const normalized = norm(value);
        if (!normalized) return null;
        if (node && node.nodeType === Node.ELEMENT_NODE && node.getAttribute?.('data-testid') === 'side-question-origin') {
            const sideOriginAttrTrans = translateSideQuestionOriginAttr(normalized, node);
            if (sideOriginAttrTrans) return sideOriginAttrTrans;
        }
        if (node && node.parentElement && node.parentElement.tagName?.toUpperCase() === 'SPAN' &&
            node.parentElement.parentElement?.getAttribute?.('data-testid') === 'side-question-origin') {
            const sideOriginTextTrans = getSideQuestionOriginTextNodeTranslation(node, normalized);
            if (sideOriginTextTrans) return sideOriginTextTrans;
        }
        if (normalized.length <= 96 && (normalized[0] === 'M' || normalized[0] === 'm') && normalized.includes('retrying')) {
            const retryTrans = getModelUnavailableRetryTranslation(normalized);
            if (retryTrans) return retryTrans;
        }

        const lowerNorm = normalized.toLowerCase();
        const exactMatch = DYNAMIC_PRODUCT_EXACT_MAP[lowerNorm];
        if (exactMatch !== undefined) return exactMatch;

        let match;
        if (lowerNorm.includes('terminal sandbox')) {
            match = normalized.match(/^(.+?)\\s+needs?\\s+the\\s+terminal\\s+sandbox,\\s*which\\s+isn't\\s+available\\s+on\\s+this\\s+host\\.$/i);
            if (match && match[1].length <= 80) {
                const modeMap = {
                    "request review": "请求审查",
                    "default": "默认",
                    "auto": "自动",
                    "turbo": "极速"
                };
                const parts = match[1].split(/\\s+and\\s+/i).map(p => modeMap[p.trim().toLowerCase()] || p.trim());
                return parts.join(" 和 ") + " 需要终端沙箱，但此主机上不可用.";
            }
        }

        if (lowerNorm.includes('leaving on ') && (!node || !isContentBodyContainer(node))) {
            match = normalized.match(/^(?:(.+?)\\s+)?Leaving\\s+on\\s+(January|Jan|February|Feb|March|Mar|April|Apr|May|June|Jun|July|Jul|August|Aug|September|Sep|Sept|October|Oct|November|Nov|December|Dec)\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,\\s*(\\d{4}))?(\\.?)$/i);
            if (match && (!match[1] || match[1].length <= 240)) {
                const leavingMonthMap = {
                    january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3,
                    april: 4, apr: 4, may: 5, june: 6, jun: 6, july: 7, jul: 7,
                    august: 8, aug: 8, september: 9, sep: 9, sept: 9,
                    october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12
                };
                const monthNum = leavingMonthMap[match[2].toLowerCase()];
                const yearPart = match[4] ? match[4] + "年" : "";
                const endDot = match[5] || "";
                const leavingZh = "将于 " + yearPart + monthNum + "月" + match[3] + "日下线" + endDot;
                if (!match[1]) return leavingZh;
                const rawPrefix = norm(match[1]);
                const noDotPrefix = rawPrefix.replace(/\\.$/, "");
                let translatedPrefix = map.get(rawPrefix) || lowerMap.get(rawPrefix.toLowerCase());
                if (!translatedPrefix && noDotPrefix !== rawPrefix) {
                    const baseTrans = map.get(noDotPrefix) || lowerMap.get(noDotPrefix.toLowerCase());
                    if (baseTrans) translatedPrefix = baseTrans + ".";
                }
                return (translatedPrefix || rawPrefix) + " " + leavingZh;
            }
        }

        if (lowerNorm.includes('limit')) {
            match = normalized.match(/^(Weekly|5-hour|Five Hour|5h)\\s+limit,\\s*(resets|refreshes)\\s+in\\s+(.+?)(?:(\\.))?$/i);
            if (match) {
                const isWeekly = /^weekly$/i.test(match[1]);
                const limitLabel = isWeekly ? "每周配额限制" : "5 小时配额限制";
                const actionLabel = /^refreshes$/i.test(match[2]) ? "刷新" : "重置";
                const rest = norm(match[3]);
                const suffixDot = match[4] ? "." : "";
                if (/^<\\s*1\\s*m(?:in(?:ute)?)?$/i.test(rest) || /^less\\s+than\\s+(?:a|1)\\s+minute$/i.test(rest)) {
                    return limitLabel + "，不足 1 分钟后" + actionLabel + suffixDot;
                }
                const durMatch = rest.match(/^(?:(\\d+)\\s*(?:d|days?))?\\s*,?\\s*(?:(\\d+)\\s*(?:h|hours?))?\\s*,?\\s*(?:(\\d+)\\s*(?:m|mins?|minutes?))?\\s*,?\\s*(?:(\\d+)\\s*(?:s|secs?|seconds?))?$/i);
                if (durMatch && (durMatch[1] || durMatch[2] || durMatch[3] || durMatch[4])) {
                    const parts = [];
                    if (durMatch[1]) parts.push(durMatch[1] + " 天");
                    if (durMatch[2]) parts.push(durMatch[2] + " 小时");
                    if (durMatch[3]) parts.push(durMatch[3] + " 分钟");
                    if (durMatch[4]) parts.push(durMatch[4] + " 秒");
                    return limitLabel + "，" + parts.join(" ") + "后" + actionLabel + suffixDot;
                }
                return limitLabel + "，" + rest + " 后" + actionLabel + suffixDot;
            }

            match = normalized.match(/^(.+?)\\s+Weekly Limit(:?)$/i);
            if (match) {
                const prefix = match[1].trim();
                const isYour = /^your$/i.test(prefix);
                const colon = match[2] ? ":" : "";
                return (isYour ? "您的" : prefix + " ") + "每周配额限制" + colon;
            }

            match = normalized.match(/^(.+?)\\s+Weekly Limit Remaining(:?)$/i);
            if (match) {
                const prefix = match[1].trim();
                const isYour = /^your$/i.test(prefix);
                const colon = match[2] ? ":" : "";
                return (isYour ? "您的" : prefix + " ") + "每周配额剩余" + colon;
            }

            match = normalized.match(/^(.+?)\\s+(?:5-Hour|Five Hour|5h)\\s+Limit(:?)$/i);
            if (match) {
                const prefix = match[1].trim();
                const isYour = /^your$/i.test(prefix);
                const colon = match[2] ? ":" : "";
                return (isYour ? "您的" : prefix + " ") + "5 小时配额限制" + colon;
            }

            match = normalized.match(/^(.+?)\\s+(?:5-Hour|Five Hour|5h)\\s+Limit Remaining(:?)$/i);
            if (match) {
                const prefix = match[1].trim();
                const isYour = /^your$/i.test(prefix);
                const colon = match[2] ? ":" : "";
                return (isYour ? "您的" : prefix + " ") + "5 小时配额剩余" + colon;
            }
        }

        if (lowerNorm.endsWith('left')) {
            match = normalized.match(/^(\\d+(?:\\.\\d+)?%)\\s+left$/i);
            if (match) return match[1] + " 剩余";
        }

        if (lowerNorm.endsWith(' used')) {
            match = normalized.match(/^(\\d+(?:\\.\\d+)?)%\\s+used$/i);
            if (match) return match[1] + "% 已使用";
        }

        if (lowerNorm.endsWith(' tokens') && lowerNorm.includes(' of ')) {
            match = normalized.match(/^([0-9.,]+[KMB]?)\\s+of\\s+([0-9.,]+[KMB]?)\\s+tokens$/i);
            if (match) return match[1] + " / " + match[2] + " tokens";
        }

        if (normalized === 'Free') {
            const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
            if (el && el.closest?.('[data-testid="context-usage-panel"]')) {
                return "空闲";
            }
        }

        if (lowerNorm.includes('this computer') && normalized.includes('·')) {
            match = normalized.match(/^(.+?)\\s*·\\s*This computer(?:\\s*·\\s*(Same conversation|New conversation))?$/i);
            if (match) {
                return match[1] + " · 此计算机" + (match[2] ? (" · " + (/^same/i.test(match[2]) ? "同一会话" : "新会话")) : "");
            }
        }

        if (lowerNorm.startsWith('required to ')) {
            match = normalized.match(/^Required\\s+to\\s+(create|save|continue):\\s*(.+)$/i);
            if (match) {
                const actionMap = { create: "创建", save: "保存", "continue": "继续" };
                const itemMap = {
                    title: "标题",
                    "unique title": "唯一标题",
                    name: "名称",
                    "unique name": "唯一名称",
                    instructions: "指令",
                    "available run location": "可用运行位置",
                    project: "项目",
                    "account connection": "账号连接",
                    trigger: "触发器",
                    schedule: "计划",
                    command: "命令"
                };
                const actionZh = actionMap[match[1].toLowerCase()] || match[1];
                const mapped = match[2].split(',').map(part => {
                    const key = part.trim().toLowerCase();
                    return itemMap[key] || part.trim();
                });
                return actionZh + "必填项: " + mapped.join("、");
            }
        }

        if (lowerNorm.startsWith('connect your account to browse ')) {
            match = normalized.match(/^Connect\\s+your\\s+account\\s+to\\s+browse\\s+(.+?)(\\.?)$/i);
            if (match) return "连接您的账号以浏览 " + match[1] + (match[2] || "");
        }

        if (lowerNorm.startsWith('replace environment variable:') || lowerNorm.startsWith('replace secret:') || lowerNorm.startsWith('add environment variable:') || lowerNorm.startsWith('add network secret:')) {
            match = normalized.match(/^Replace environment variable:\\s*(.+)$/i);
            if (match) return "替换环境变量: " + match[1];
            match = normalized.match(/^Replace secret:\\s*(.+)$/i);
            if (match) return "替换密钥: " + match[1];
            match = normalized.match(/^Add environment variable:\\s*(.+)$/i);
            if (match) return "添加环境变量: " + match[1];
            match = normalized.match(/^Add network secret:\\s*(.+)$/i);
            if (match) return "添加网络密钥: " + match[1];
        }

        if (lowerNorm.startsWith('environment variable "') && lowerNorm.includes('is reserved by the system')) {
            match = normalized.match(/^Environment variable "(.+?)" is reserved by the system and cannot be used\\. Choose a different (key|name)\\.$/i);
            if (match) {
                return '环境变量 "' + match[1] + '" 为系统保留名称，无法使用. 请更换其他' + (/^key$/i.test(match[2]) ? '键名' : '名称') + '.';
            }
        }

        if (lowerNorm.endsWith(' day') || lowerNorm.endsWith(' days')) {
            match = normalized.match(/^(\\d+)\\s+days?$/i);
            if (match && (!node || !isContentBodyContainer(node))) {
                return match[1] + " 天";
            }
        }

        if (lowerNorm === 'are you sure you want to delete' || lowerNorm.includes('cannot be recovered')) {
            const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
            if (el && el.closest?.('[data-testid="delete-credential-modal"]')) {
                if (lowerNorm === 'are you sure you want to delete') {
                    return "您确定要删除 ";
                }
                match = normalized.match(/^(\\?\\s*)?Deleted\\s+(environment variables|secrets)\\s+cannot\\s+be\\s+recovered\\.$/i);
                if (match) {
                    const target = /^environment/i.test(match[2]) ? "环境变量" : "密钥";
                    return (match[1] ? " 吗? " : "") + "已删除的" + target + "无法恢复.";
                }
            }
        }

        if (lowerNorm.endsWith('· trial') && !lowerNorm.startsWith('your plan:') && !normalized.startsWith('您的计划:')) {
            match = normalized.match(/^(.+?)\\s*·\\s*Trial$/i);
            if (match) return match[1] + " · 试用版";
        }

        if (lowerNorm.startsWith('your plan:') || normalized.startsWith('您的计划:')) {
            match = normalized.match(/^(?:Your plan|您的计划):\\s*(.+)$/i);
            if (match) {
                const hasTrial = /\\s*·\\s*Trial$/i.test(match[1]);
                const basePlan = norm(match[1].replace(/\\s*·\\s*Trial$/i, ''));
                const translatedPlan = map.has(basePlan) ? map.get(basePlan) : basePlan;
                return "您的计划: " + translatedPlan + (hasTrial ? " · 试用版" : "");
            }
        }

        if (lowerNorm === 'to use gemini models at api pricing for chats on this computer.') {
            const el = node && (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement);
            if (el && el.closest?.('[data-testid="api-keys-section"]')) {
                return "以按 API 价格在此计算机上的聊天中使用 Gemini 模型.";
            }
        }

        if (lowerNorm.includes('always allow') || lowerNorm.includes('save rule') || normalized.includes('始终允许') || normalized.includes('保存规则')) {
            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, and always allow|是，且始终允许)(?: '(.+)')?\\s+in this project$/i);
            if (match) return match[1] ? "是，且在此项目中始终允许运行 '" + match[1] + "'" : "是，且在此项目中始终允许";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, and always allow|是，且始终允许)(?: '(.+)')?\\s+when not in a project$/i);
            if (match) return match[1] ? "是，且在不属于任何项目时始终允许运行 '" + match[1] + "'" : "是，且在不属于任何项目时始终允许";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, and always allow|是，且始终允许)(?: '(.+)')?\\s+in this workspace$/i);
            if (match) return match[1] ? "是，且在此工作区中始终允许运行 '" + match[1] + "'" : "是，且在此工作区中始终允许";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, and always allow|是，且始终允许)(?: '(.+)')?\\s+in this conversation$/i);
            if (match) return match[1] ? "是，且在此会话中始终允许运行 '" + match[1] + "'" : "是，且在此会话中始终允许";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, and always allow|是，且始终允许)\\s*'(.+)'$/i);
            if (match) return "是，且始终允许运行 '" + match[1] + "'";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, save rule|是，保存规则)(?:\\s*(?:for|用于)\\s*'(.+)')?\\s+in this project$/i);
            if (match) return match[1] ? "是，在此项目中为 '" + match[1] + "' 保存规则" : "是，在此项目中保存规则";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, save rule|是，保存规则)(?:\\s*(?:for|用于)\\s*'(.+)')?\\s+when not in a project$/i);
            if (match) return match[1] ? "是，在不属于任何项目时为 '" + match[1] + "' 保存规则" : "是，在不属于任何项目时保存规则";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, save rule|是，保存规则)(?:\\s*(?:for|用于)\\s*'(.+)')?\\s+in this workspace$/i);
            if (match) return match[1] ? "是，在此工作区中为 '" + match[1] + "' 保存规则" : "是，在此工作区中保存规则";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, save rule|是，保存规则)(?:\\s*(?:for|用于)\\s*'(.+)')?\\s+in this conversation$/i);
            if (match) return match[1] ? "是，在此会话中为 '" + match[1] + "' 保存规则" : "是，在此会话中保存规则";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, save rule|是，保存规则)(?:\\s*(?:for|用于)\\s*'(.+)')?\\s+globally$/i);
            if (match) return match[1] ? "是，全局为 '" + match[1] + "' 保存规则" : "是，全局保存规则";

            match = normalized.match(/^(?:(?:\\[\\d+\\]|\\d+[.):]?)\\s+)?(?:Yes, save rule|是，保存规则)\\s*(?:for|用于)\\s*'(.+)'$/i);
            if (match) return "是，为 '" + match[1] + "' 保存规则";
        }

        if (lowerNorm.includes('is offline') && normalized.length <= 80) {
            match = normalized.match(/^([A-Za-z0-9][A-Za-z0-9._-]*(?:\\s+[A-Za-z0-9._-]+){0,2})\\s+is\\s+offline(\\.)?$/i);
            if (match && !/^(?:it|this|that|there|he|she|we|they|you|the|server|app|client|network|internet|device|machine|computer|service|connection)$/i.test(match[1])) {
                return match[1] + (match[2] ? " 已离线." : " 已离线");
            }
        }

        const firstChar = lowerNorm[0];
        switch (firstChar) {
            case 'a': {
                match = normalized.match(/^All (scheduled tasks|automations) run (?:as|with the)\\s+(.+?)(?:\\s+model)?[.。]?$/i);
                if (match) {
                    const entity = match[1].toLowerCase() === "automations" ? "自动化" : "计划任务";
                    const model = match[2].replace(/[.。]+$/, '').trim();
                    if (model) return "所有" + entity + "均以 " + model + " 模型运行";
                }
                match = normalized.match(/^(?:A|An)\\s+(automation|scheduled task)\\s+with ID\\s+(.+?)\\s+already exists\\.?$/i);
                if (match) {
                    const entity = match[1].toLowerCase() === "automation" ? "自动化" : "计划任务";
                    return "ID 为 " + match[2] + " 的" + entity + "已存在";
                }
                match = normalized.match(/^(Automation|Task|Scheduled task)\\s+["“](.+?)["”]\\s+not found\\.?$/i);
                if (match) {
                    const entity = match[1].toLowerCase() === "automation" ? "自动化" : "任务";
                    return "未找到" + entity + "“" + match[2] + "”";
                }
                match = normalized.match(/^Agents created by this (automation|scheduled task) run in a dedicated (project|workspace) with its own permissions\\.\\s*You can change the permissions in the \\2 settings page\\.?$/i);
                if (match) {
                    const entity = match[1].toLowerCase() === "automation" ? "自动化" : "计划任务";
                    const scope = match[2].toLowerCase() === "project" ? "项目" : "工作区";
                    return "由此" + entity + "创建的智能体会在具有独立权限的专用" + scope + "中运行. 您可以在" + scope + "设置页面中更改这些权限.";
                }
                if (/^Ask\\s+anything(?:,\\s*|\\s+)@\\s*to\\s+mention(?:,\\s*|\\s+)[\\\\/]\\s*for\\s+actions$/i.test(normalized)) {
                    return "提问任何问题，使用 @ 提及，/ 执行操作";
                }
                if (/^Avoid\\s+uploading\\s+highly\\s+sensitive\\s+data/i.test(normalized)) {
                    return "请避免上传高度敏感的数据，并核实智能体采取的操作. 请确保您拥有上传的任何内容或文件（包括未成年人内容）的";
                }
                match = normalized.match(/^Allow\\s+(.+?)\\??$/i);
                if (match) {
                    let act = match[1].toLowerCase();
                    let actTrans = null;
                    if (act === 'read access to this path') actTrans = '读取此路径';
                    else if (act === 'write access to this path') actTrans = '写入此路径';
                    else if (act === 'reading this url') actTrans = '读取此 URL';
                    else if (act === 'executing actions on this url') actTrans = '在此 URL 上执行操作';
                    else if (act === 'running this command') actTrans = '运行此命令';
                    else if (act === 'running this command outside the sandbox') actTrans = '在沙箱外运行此命令';
                    else if (act === 'using this mcp tool') actTrans = '使用此 MCP 工具';
                    else if (act === 'a one-time administrator (uac) elevation') actTrans = '单次管理员 (UAC) 提权';
                    else if (act === 'access to this resource') actTrans = '访问此资源';
                    if (actTrans) return "是否允许" + actTrans + "？";
                }
                match = normalized.match(/^Add\\s+\\((\\d+)\\)$/i);
                if (match) return "添加 (" + match[1] + ")";
                break;
            }
            case 'b': {
                match = normalized.match(/^Back\\s+to\\s+(.+)$/i);
                if (match && (!node || !isContentBodyContainer(node))) {
                    const rawTarget = norm(match[1]);
                    if (rawTarget && rawTarget.length <= 120) {
                        const targetTrans = map.get(rawTarget) || lowerMap.get(rawTarget.toLowerCase()) || rawTarget;
                        if (/^(?:Automations|History|Chat|Settings|Home)$/i.test(rawTarget) && /^[\\u4e00-\\u9fff]+$/.test(targetTrans)) {
                            return "返回" + targetTrans;
                        }
                        return "返回 " + targetTrans;
                    }
                }
                match = normalized.match(/^Build with\\s+(.+?)\\s+Plugins$/i);
                if (match) return "使用 " + match[1] + " 插件构建";
                break;
            }
            case 'c': {
                match = normalized.match(/^Created\\s+(automation|scheduled task)\\s+["“](.+?)["”][.。]?$/i);
                if (match) {
                    const entity = match[1].toLowerCase() === "automation" ? "自动化" : "计划任务";
                    return "已创建" + entity + "“" + match[2] + "”";
                }
                break;
            }
            case 'd': {
                match = normalized.match(/^Deleted\\s+["“](.+?)["”][.。]?$/i);
                if (match) return "已删除“" + match[1] + "”";
                match = normalized.match(/^Disabled\\s+["“](.+?)["”][.。]?$/i);
                if (match) return "已禁用“" + match[1] + "”";
                match = normalized.match(/^Domains:\\s+(.+)$/i);
                if (match) return "域名：" + match[1];
                break;
            }
            case 'e': {
                match = normalized.match(/^E\\.g\\.\\s*(locations[\\\\/]global[\\\\/]workforcePools(?:\\.\\.\\.|…)?)$/i);
                if (match) return "例如 " + match[1];
                match = normalized.match(/^Enabled\\s+["“](.+?)["”][.。]?$/i);
                if (match) return "已启用“" + match[1] + "”";
                break;
            }
            case 'f': {
                match = normalized.match(/^File exceeds the (\\d+(?:\\.\\d+)?\\s*(?:[KMGTP]?B|bytes?))\\s+display limit(?:\\s*\\(([^)]+)\\))?(?:,\\s*so it can't be opened or downloaded here)?(\\.?)$/i);
                if (match) {
                    const hasCantOpen = /so it can't be opened or downloaded here/i.test(normalized);
                    return "文件超过 " + match[1] + " 显示限制" + (match[2] ? " (" + match[2] + ")" : "") + (hasCantOpen ? "，因此无法在此打开或下载" + (match[3] || "") : "");
                }
                match = normalized.match(/^Failed to start\\s+["“](.+?)["”][.。]?$/i);
                if (match) return "启动“" + match[1] + "”失败";
                match = normalized.match(/^Failed to (update|save|delete)\\s+["“](.+?)["”][.。]?$/i);
                if (match) {
                    const act = match[1].toLowerCase();
                    const verb = act === "update" ? "更新" : act === "save" ? "保存" : "删除";
                    return verb + "“" + match[2] + "”失败";
                }
                break;
            }
            case 'h': {
                match = normalized.match(/^Hi\\s+(.+?),\\s+what can we get done today\\?$/i);
                if (match) return "嗨 " + match[1] + "，今天我们可以完成些什么？";
                break;
            }
            case 'l': {
                if (/^Loading\\s+branches(?:\\.\\.\\.|…)?$/i.test(normalized)) {
                    return "正在加载分支...";
                }
                break;
            }
            case 'm': {
                match = normalized.match(/^Manage\\s+(project|workspace)\\s+(folders|resources) and settings\\.$/i);
                if (match) {
                    const scope = match[1].toLowerCase() === "project" ? "项目" : "工作区";
                    const target = match[2].toLowerCase() === "resources" ? "资源" : "文件夹";
                    return "管理" + scope + target + "和设置.";
                }
                match = normalized.match(/^Manage\\s+(project|workspace)\\s+folders, agent settings, and permissions\\.$/i);
                if (match) {
                    const scope = match[1].toLowerCase() === "project" ? "项目" : "工作区";
                    return "管理" + scope + "文件夹、智能体设置和权限.";
                }
                if (/^Make\\s+sure\\s+you\\s+trust\\s+the\\s+project\\s+ID\\s+before\\s+proceeding\\.?\\s*Account\\s+activity\\s+and\\s+data\\s+may\\s+be\\s+logged\\s+by\\s+your\\s+organization\\.?$/i.test(normalized)) {
                    return "在继续之前，请确保您信任该项目 ID. 您的组织可能会记录账号活动和数据.";
                }
                match = normalized.match(/^Marked\\s+(\\d+)\\s+conversations?\\s+as\\s+(read|unread)[.。]?$/i);
                if (match) {
                    const state = match[2].toLowerCase() === "read" ? "已读" : "未读";
                    return "已将 " + match[1] + " 个会话标记为" + state;
                }
                match = normalized.match(/^Managed by the\\s+(.+?)\\s+automation$/i);
                if (match) return "由 " + match[1] + " 自动化管理";
                break;
            }
            case 'p': {
                if (/^Plugins are packaged/i.test(normalized)) {
                    match = normalized.match(/^Plugins are packaged collections of skills and MCPs to help the Agent in\\s+(.+?)\\s+work with Google developer products\\. You can always change your choices in Settings\\.$/i);
                    if (match) return "插件是打包的技能与 MCP 集合，用于帮助 " + match[1] + " 中的智能体使用 Google 开发者产品. 您随时可以在设置中更改选择.";
                }
                break;
            }
            case 'r': {
                match = normalized.match(/^Receive product updates, tips, and promotions from Google\\s+(.+?)\\s+via email\\.$/i);
                if (match) return "通过电子邮件接收 Google " + match[1] + " 的产品更新、使用技巧和推广信息.";
                match = normalized.match(/^Restarted\\s+["“](.+?)["”][.。]?$/i);
                if (match) return "已重启“" + match[1] + "”";
                match = normalized.match(/^Repo\\s+default(?:\\s*[（(](.+?)[)）])?$/i);
                if (match) {
                    return match[1] ? "仓库默认 (" + match[1] + ")" : "仓库默认";
                }
                break;
            }
            case 's': {
                match = normalized.match(/^Sign-ins\\s+to\\s+(.+?)\\s+are\\s+kept\\s+in\\s+the\\s+cloud\\s+with\\s+your\\s+account\\.$/i);
                if (match && match[1].length <= 160) {
                    return "登录到 " + match[1] + " 的凭据将随您的账号保存在云端.";
                }
                match = normalized.match(/^Stream\\s+and\\s+control\\s+(.+?)\\s+directly\\s+in\\s+the\\s+side\\s+pane(\\.?)$/i);
                if (match && match[1].length <= 80 && !/[。，？！?!]|\\.\\s/.test(match[1]) && (!node || !isProseOrAgentMessage(node))) {
                    return "直接在侧边面板中实时查看并控制 " + match[1] + (match[2] ? "." : "");
                }
                match = normalized.match(/^Setting up WSL:\\s*(.+)$/i);
                if (match) return "正在设置 WSL: " + match[1];
                match = normalized.match(/^Started\\s+["“](.+?)["”][.。]?$/i);
                if (match) return "已启动“" + match[1] + "”";
                match = normalized.match(/^Started\\s+voice\\s+chat\\s*[·•]\\s*(.+)$/i);
                if (match) return "已开始语音会话 · " + match[1];
                match = normalized.match(/^Stopped\\s+voice\\s+chat\\s*[·•]\\s*(.+)$/i);
                if (match) {
                    let dur = match[1]
                        .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                        .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                        .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                        .replace(/\\s+/g, " ")
                        .trim();
                    return "已结束语音会话 · " + dur;
                }
                match = normalized.match(/^(Automation|Task|Scheduled task)\\s+["“](.+?)["”]\\s+not found\\.?$/i);
                if (match) {
                    const entity = match[1].toLowerCase() === "automation" ? "自动化" : "任务";
                    return "未找到" + entity + "“" + match[2] + "”";
                }
                match = normalized.match(/^Scopes:\\s+(.+)$/i);
                if (match) return "权限范围：" + match[1];
                match = normalized.match(/^Secret for a new\\s+(.+?)\\s+account$/i);
                if (match) return "用于新 " + match[1] + " 账号的密钥";
                match = normalized.match(/^Secret for\\s+(.+)$/i);
                if (match) return "用于 " + match[1] + " 的密钥";
                match = normalized.match(/^(?:Save rule to always allow|保存为始终允许规则)\\s+(.+?)\\??$/i);
                if (match) {
                    let act = match[1].toLowerCase();
                    let actTrans = null;
                    if (act === 'read access to this path') actTrans = '读取此路径';
                    else if (act === 'write access to this path') actTrans = '写入此路径';
                    else if (act === 'reading this url') actTrans = '读取此 URL';
                    else if (act === 'executing actions on this url') actTrans = '在此 URL 上执行操作';
                    else if (act === 'running this command') actTrans = '运行此命令';
                    else if (act === 'running this command outside the sandbox') actTrans = '在沙箱外运行此命令';
                    else if (act === 'using this mcp tool') actTrans = '使用此 MCP 工具';
                    else if (act === 'a one-time administrator (uac) elevation') actTrans = '单次管理员 (UAC) 提权';
                    else if (act === 'access to this resource') actTrans = '访问此资源';
                    if (actTrans) {
                        const separator = /[A-Za-z0-9]$/.test(actTrans) ? " 的规则？" : "的规则？";
                        return "保存为始终允许" + actTrans + separator;
                    }
                }
                break;
            }
            case 't': {
                if (/^to\\s+any\\s+content\\s+or\\s+files\\s+that\\s+you\\s+upload/i.test(normalized)) {
                    return ". 请勿生成侵犯他人权利的内容，包括具有欺骗性、骚扰性或有害的内容. 使用 Antigravity 时，您必须遵守 Google 的 ";
                }
                match = normalized.match(/^(Automation|Task|Scheduled task)\\s+["“](.+?)["”]\\s+not found\\.?$/i);
                if (match) {
                    const entity = match[1].toLowerCase() === "automation" ? "自动化" : "任务";
                    return "未找到" + entity + "“" + match[2] + "”";
                }
                break;
            }
            case 'u': {
                match = normalized.match(/^Use\\s+([A-Z][a-z]+)$/);
                if (match) return "使用 " + match[1];
                match = normalized.match(/^Uses\\s+your\\s+local\\s+clone,\\s*(.+)$/i);
                if (match) return "使用您的本地克隆，" + match[1];
                break;
            }
            case 'v': {
                match = normalized.match(/^Voice\\s+speed,\\s*([0-9.]+x)$/i);
                if (match) return "语速，" + match[1];
                match = normalized.match(/^Voice\\s+chat\\s*[·•]\\s*(.+?)(?:\\s*[·•]\\s*(.+))?$/i);
                if (match) {
                    const formatDur = (s) => s
                        .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                        .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                        .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                        .replace(/\\s+/g, " ")
                        .trim();
                    if (match[2]) {
                        return "语音会话 · " + match[1] + " · " + formatDur(match[2]);
                    }
                    if (/\\d+\\s*[hms]/i.test(match[1])) {
                        return "语音会话 · " + formatDur(match[1]);
                    }
                    return "语音会话 · " + match[1];
                }
                break;
            }
            case 'w': {
                match = normalized.match(/^When toggled on,\\s+(.+?)\\s+collects usage data to help Google enhance performance and features\\.$/i);
                if (match) return "启用后，" + match[1] + " 会收集使用数据，以帮助 Google 改进性能和功能";
                match = normalized.match(/^When toggled on,\\s+(.+?)\\s+will use your AI credits to fulfill model requests once you're out of model quota\\.\\s+\\1\\s+will always use your model quota first before using AI credits\\.$/i);
                if (match) return "启用后，当模型配额用尽时，" + match[1] + " 将使用您的 AI 额度处理模型请求. 系统会优先使用模型配额，之后才使用 AI 额度.";
                break;
            }
            case 'y': {
                match = normalized.match(/^Your\\s+Plan:\\s*(.+)$/i);
                if (match && match[1].length <= 80) return "您的计划: " + match[1];
                match = normalized.match(/^Your\\s+(.+?)\\s+setting$/i);
                if (match && match[1].length <= 60 && !/[.,?!]/.test(match[1]) && (!node || !isContentBodyContainer(node))) {
                    const rawScope = norm(match[1]);
                    const dictScope = map.get(rawScope) || lowerMap.get(rawScope.toLowerCase());
                    if (dictScope || /^[A-Z0-9]/.test(rawScope)) {
                        const scopeTrans = dictScope || rawScope;
                        if (/^[\\u4e00-\\u9fff]/.test(scopeTrans) && /[\\u4e00-\\u9fff]$/.test(scopeTrans)) {
                            return "您的" + scopeTrans + "设置";
                        }
                        return "您的 " + scopeTrans + " 设置";
                    }
                }
                if (/^Your\\s+Antigravity\\s+use\\s+will\\s+be\\s+associated\\s+with\\s+provided\\s+project\\.?\\s*Make\\s+sure\\s+you\\s+trust\\s+the\\s+project\\s+ID\\s+before\\s+proceeding\\.?\\s*Account\\s+activity\\s+and\\s+data\\s+may\\s+be\\s+logged\\s+by\\s+your\\s+organization\\.?$/i.test(normalized)) {
                    return "您对 Antigravity 的使用将与所提供的项目相关联. 在继续之前，请确保您信任该项目 ID. 您的组织可能会记录账号活动和数据.";
                }
                break;
            }
            case '保': {
                match = normalized.match(/^(?:Save rule to always allow|保存为始终允许规则)\\s+(.+?)\\??$/i);
                if (match) {
                    let act = match[1].toLowerCase();
                    let actTrans = null;
                    if (act === 'read access to this path') actTrans = '读取此路径';
                    else if (act === 'write access to this path') actTrans = '写入此路径';
                    else if (act === 'reading this url') actTrans = '读取此 URL';
                    else if (act === 'executing actions on this url') actTrans = '在此 URL 上执行操作';
                    else if (act === 'running this command') actTrans = '运行此命令';
                    else if (act === 'running this command outside the sandbox') actTrans = '在沙箱外运行此命令';
                    else if (act === 'using this mcp tool') actTrans = '使用此 MCP 工具';
                    else if (act === 'a one-time administrator (uac) elevation') actTrans = '单次管理员 (UAC) 提权';
                    else if (act === 'access to this resource') actTrans = '访问此资源';
                    if (actTrans) {
                        const separator = /[A-Za-z0-9]$/.test(actTrans) ? " 的规则？" : "的规则？";
                        return "保存为始终允许" + actTrans + separator;
                    }
                }
                break;
            }
            case '·':
            case '•': {
                match = normalized.match(/^[·•]\\s*(\\d{1,2}:\\d{2})\\s*[·•]\\s*(.+)$/);
                if (match) {
                    const dur = match[2]
                        .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                        .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                        .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                        .replace(/\\s+/g, " ")
                        .trim();
                    return " · " + match[1] + " · " + dur;
                }
                match = normalized.match(/^[·•]\\s*(.+)$/);
                if (match && /\\d+\\s*[hms]/i.test(match[1])) {
                    const dur = match[1]
                        .replace(/(\\d+)\\s*h(?:ours?)?/gi, (m, n) => n + " 小时 ")
                        .replace(/(\\d+)\\s*m(?:in(?:ute)?s?)?(?![a-z])/gi, (m, n) => n + " 分钟 ")
                        .replace(/([\\d\\.]+)\\s*s(?:ec(?:ond)?s?)?/gi, (m, n) => n + " 秒")
                        .replace(/\\s+/g, " ")
                        .trim();
                    return " · " + dur;
                }
                break;
            }
            default: {
                if (firstChar >= '0' && firstChar <= '9') {
                    match = normalized.match(/^(\\d+)\\s+on for this conversation$/i);
                    if (match) return match[1] + " 个已为此会话开启";
                    match = normalized.match(/^(\\d+)\\s+tools?$/i);
                    if (match) return match[1] + " 个工具";
                    match = normalized.match(/^(\\d+)\\s+Comments?$/i);
                    if (match) return match[1] + " 条评论";
                }
                break;
            }
        }

        return null;
    }

    function getProjectConversationCountTranslation(value) {
        const normalized = norm(value);
        let match = normalized.match(/^(\\d+)\\s+(?:active conversations?|个活跃会话)(?:\\s*(?:and|及)\\s*(\\d+)\\s+(?:archived conversations?|个已归档会话))?$/i);
        if (match) {
            let result = match[1] + " 个活跃会话";
            if (match[2]) result += "及 " + match[2] + " 个已归档会话";
            return result;
        }

        match = normalized.match(/^(\\d+)\\s+(?:archived conversations?|个已归档会话)$/i);
        return match ? match[1] + " 个已归档会话" : null;
    }

    function getProjectDeleteSummaryTranslation(value) {
        const normalized = norm(value);
        const match = normalized.match(/^(?:Permanently delete|永久删除)\\s+(.{1,200}?)\\s*(?:including|，?包含)\\s+((?:\\d+\\s+(?:active conversations?|个活跃会话)(?:\\s*(?:and|及)\\s*\\d+\\s+(?:archived conversations?|个已归档会话))?)|(?:\\d+\\s+(?:archived conversations?|个已归档会话)))[.。]?$/i);
        if (!match) return null;

        const countTranslation = getProjectConversationCountTranslation(match[2]);
        return countTranslation ? "永久删除 " + match[1] + "，包含 " + countTranslation : null;
    }

    function translateProjectDeleteSummary(element) {
        if (!element) return false;

        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;
        for (let depth = 0; current && depth < 6; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType === Node.ELEMENT_NODE &&
                current.tagName?.toUpperCase() === 'SPAN' &&
                !isInBlockedZone(current)) {
                const textNodes = collectTextNodes(current).filter(textNode => !isInBlockedZone(textNode));
                const wholeTranslation = getProjectDeleteSummaryTranslation(
                    textNodes.map(textNode => textNode.nodeValue || '').join('')
                );
                if (wholeTranslation) {
                    const prefixIndex = textNodes.findIndex(textNode => /^(?:Permanently delete|永久删除)$/i.test(norm(textNode.nodeValue)));
                    const includingIndex = textNodes.findIndex((textNode, index) => {
                        return index > prefixIndex && /^(?:including|，?包含)$/i.test(norm(textNode.nodeValue));
                    });
                    const countIndex = textNodes.findIndex((textNode, index) => {
                        return index > includingIndex && !!getProjectConversationCountTranslation(textNode.nodeValue);
                    });
                    if (prefixIndex < 0 || includingIndex < 0 || countIndex < 0) return false;

                    const hasProjectName = textNodes.slice(prefixIndex + 1, includingIndex)
                        .some(textNode => norm(textNode.nodeValue));
                    if (!hasProjectName) return false;

                    replaceTextNode(textNodes[prefixIndex], "永久删除");
                    replaceTextNode(textNodes[includingIndex], "，包含 ");
                    replaceTextNode(textNodes[countIndex], getProjectConversationCountTranslation(textNodes[countIndex].nodeValue));

                    const punctuationNode = textNodes.slice(countIndex + 1)
                        .find(textNode => /^[.。]$/.test(norm(textNode.nodeValue)));
                    if (punctuationNode) replaceTextNode(punctuationNode, "");
                    return true;
                }
            }
            current = current.parentElement || (current.parentNode && current.parentNode.host);
        }
        return false;
    }

    function translatePermanentlyDeleteNotice(element) {
        if (!element) return false;

        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;
        for (let depth = 0; current && depth < 6; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType === Node.ELEMENT_NODE && !isInBlockedZone(current)) {
                const textNodes = collectTextNodes(current).filter(textNode => !isInBlockedZone(textNode));
                if (textNodes.length > 0) {
                    const rawText = textNodes.map(tn => tn.nodeValue || '').join('');
                    const normalized = norm(rawText);

                    const activeAndArchivedMatch = normalized.match(/^(?:This will permanently delete|这将永久删除)\\s+(\\d+)\\s+(?:active (?:conversations?|chats?)|个活跃会话)\\s*(?:and|及)\\s*(\\d+)\\s+(?:archived (?:conversations?|chats?)|个已归档会话)\\s*(?:within it[.。]?)?$/i);
                    const activeOnlyMatch = normalized.match(/^(?:This will permanently delete|这将永久删除)\\s+(\\d+)\\s+(?:active (?:conversations?|chats?)|个活跃会话)\\s*(?:within it[.。]?)?$/i);
                    const archivedOnlyMatch = normalized.match(/^(?:This will permanently delete|这将永久删除)\\s+(\\d+)\\s+(?:archived (?:conversations?|chats?)|个已归档会话)\\s*(?:within it[.。]?)?$/i);

                    if (activeAndArchivedMatch) {
                        const activeCount = activeAndArchivedMatch[1];
                        const archivedCount = activeAndArchivedMatch[2];
                        if (textNodes.length === 1) {
                            return replaceTextNode(textNodes[0], "这将永久删除 " + activeCount + " 个活跃会话及 " + archivedCount + " 个已归档会话");
                        }
                        const firstCountIndex = textNodes.findIndex(tn => {
                            const val = norm(tn.nodeValue);
                            return val === activeCount || val.startsWith(activeCount + " ");
                        });
                        const secondCountIndex = firstCountIndex >= 0
                            ? textNodes.findIndex((tn, idx) => {
                                if (idx <= firstCountIndex) return false;
                                const val = norm(tn.nodeValue);
                                return val === archivedCount || val.startsWith(archivedCount + " ");
                            })
                            : -1;
                        if (firstCountIndex >= 0 && secondCountIndex > firstCountIndex) {
                            let changed = replaceTextNode(textNodes[0], "这将永久删除 ");
                            for (let i = 1; i < firstCountIndex; i++) {
                                changed = replaceTextNode(textNodes[i], "") || changed;
                            }
                            const firstIsIsolated = norm(textNodes[firstCountIndex].nodeValue) === activeCount;
                            if (firstIsIsolated) {
                                changed = replaceTextNode(textNodes[firstCountIndex + 1], " 个活跃会话及 ") || changed;
                                for (let i = firstCountIndex + 2; i < secondCountIndex; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            } else {
                                changed = replaceTextNode(textNodes[firstCountIndex], activeCount + " 个活跃会话及 ") || changed;
                                for (let i = firstCountIndex + 1; i < secondCountIndex; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            const secondIsIsolated = norm(textNodes[secondCountIndex].nodeValue) === archivedCount;
                            if (secondIsIsolated) {
                                if (secondCountIndex + 1 < textNodes.length) {
                                    changed = replaceTextNode(textNodes[secondCountIndex + 1], " 个已归档会话") || changed;
                                    for (let i = secondCountIndex + 2; i < textNodes.length; i++) {
                                        changed = replaceTextNode(textNodes[i], "") || changed;
                                    }
                                }
                            } else {
                                changed = replaceTextNode(textNodes[secondCountIndex], archivedCount + " 个已归档会话") || changed;
                                for (let i = secondCountIndex + 1; i < textNodes.length; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            return changed;
                        }
                    } else if (activeOnlyMatch) {
                        const activeCount = activeOnlyMatch[1];
                        if (textNodes.length === 1) {
                            return replaceTextNode(textNodes[0], "这将永久删除 " + activeCount + " 个活跃会话");
                        }
                        const countIndex = textNodes.findIndex(tn => {
                            const val = norm(tn.nodeValue);
                            return val === activeCount || val.startsWith(activeCount + " ");
                        });
                        if (countIndex >= 0) {
                            let changed = replaceTextNode(textNodes[0], "这将永久删除 ");
                            for (let i = 1; i < countIndex; i++) {
                                changed = replaceTextNode(textNodes[i], "") || changed;
                            }
                            const isIsolated = norm(textNodes[countIndex].nodeValue) === activeCount;
                            if (isIsolated) {
                                if (countIndex + 1 < textNodes.length) {
                                    changed = replaceTextNode(textNodes[countIndex + 1], " 个活跃会话") || changed;
                                    for (let i = countIndex + 2; i < textNodes.length; i++) {
                                        changed = replaceTextNode(textNodes[i], "") || changed;
                                    }
                                }
                            } else {
                                changed = replaceTextNode(textNodes[countIndex], activeCount + " 个活跃会话") || changed;
                                for (let i = countIndex + 1; i < textNodes.length; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            return changed;
                        }
                    } else if (archivedOnlyMatch) {
                        const archivedCount = archivedOnlyMatch[1];
                        if (textNodes.length === 1) {
                            return replaceTextNode(textNodes[0], "这将永久删除 " + archivedCount + " 个已归档会话");
                        }
                        const countIndex = textNodes.findIndex(tn => {
                            const val = norm(tn.nodeValue);
                            return val === archivedCount || val.startsWith(archivedCount + " ");
                        });
                        if (countIndex >= 0) {
                            let changed = replaceTextNode(textNodes[0], "这将永久删除 ");
                            for (let i = 1; i < countIndex; i++) {
                                changed = replaceTextNode(textNodes[i], "") || changed;
                            }
                            const isIsolated = norm(textNodes[countIndex].nodeValue) === archivedCount;
                            if (isIsolated) {
                                if (countIndex + 1 < textNodes.length) {
                                    changed = replaceTextNode(textNodes[countIndex + 1], " 个已归档会话") || changed;
                                    for (let i = countIndex + 2; i < textNodes.length; i++) {
                                        changed = replaceTextNode(textNodes[i], "") || changed;
                                    }
                                }
                            } else {
                                changed = replaceTextNode(textNodes[countIndex], archivedCount + " 个已归档会话") || changed;
                                for (let i = countIndex + 1; i < textNodes.length; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            return changed;
                        }
                    }
                }
            }
            current = current.parentElement || (current.parentNode && current.parentNode.host);
        }
        return false;
    }

    function translateArchiveNotice(element) {
        if (!element) return false;

        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;
        for (let depth = 0; current && depth < 6; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType === Node.ELEMENT_NODE && !isInBlockedZone(current)) {
                const textNodes = collectTextNodes(current).filter(textNode => !isInBlockedZone(textNode));
                if (textNodes.length > 0) {
                    const rawText = textNodes.map(tn => tn.nodeValue || '').join('');
                    const normalized = norm(rawText);

                    const activeAndArchivedMatch = normalized.match(/^(?:This will archive|这将归档)\\s+(\\d+)\\s*(?:active (?:conversations?|chats?)|个活跃会话)\\s*(?:and|及)\\s*(\\d+)\\s*(?:archived (?:conversations?|chats?)|个已归档会话)\\s*(?:within it[.。]?)?$/i);
                    const activeOnlyMatch = normalized.match(/^(?:This will archive|这将归档)\\s+(\\d+)\\s*(?:active (?:conversations?|chats?)|个活跃会话)\\s*(?:within it[.。]?)?$/i);
                    const archivedOnlyMatch = normalized.match(/^(?:This will archive|这将归档)\\s+(\\d+)\\s*(?:archived (?:conversations?|chats?)|个已归档会话)\\s*(?:within it[.。]?)?$/i);
                    const countOnlyMatch = normalized.match(/^(?:This will archive|这将归档)\\s+(\\d+)\\s*(?:conversations?|chats?|会话s?|个会话)\\s*(?:within it[.。]?)?$/i);

                    if (activeAndArchivedMatch) {
                        const activeCount = activeAndArchivedMatch[1];
                        const archivedCount = activeAndArchivedMatch[2];
                        if (textNodes.length === 1) {
                            return replaceTextNode(textNodes[0], "这将归档其中的 " + activeCount + " 个活跃会话及 " + archivedCount + " 个已归档会话");
                        }
                        const firstCountIndex = textNodes.findIndex(tn => {
                            const val = norm(tn.nodeValue);
                            return val === activeCount || val.startsWith(activeCount + " ");
                        });
                        const secondCountIndex = firstCountIndex >= 0
                            ? textNodes.findIndex((tn, idx) => {
                                if (idx <= firstCountIndex) return false;
                                const val = norm(tn.nodeValue);
                                return val === archivedCount || val.startsWith(archivedCount + " ");
                            })
                            : -1;
                        if (firstCountIndex >= 0 && secondCountIndex > firstCountIndex) {
                            let changed = replaceTextNode(textNodes[0], "这将归档其中的 ");
                            for (let i = 1; i < firstCountIndex; i++) {
                                changed = replaceTextNode(textNodes[i], "") || changed;
                            }
                            const firstIsIsolated = norm(textNodes[firstCountIndex].nodeValue) === activeCount;
                            if (firstIsIsolated) {
                                changed = replaceTextNode(textNodes[firstCountIndex + 1], " 个活跃会话及 ") || changed;
                                for (let i = firstCountIndex + 2; i < secondCountIndex; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            } else {
                                changed = replaceTextNode(textNodes[firstCountIndex], activeCount + " 个活跃会话及 ") || changed;
                                for (let i = firstCountIndex + 1; i < secondCountIndex; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            const secondIsIsolated = norm(textNodes[secondCountIndex].nodeValue) === archivedCount;
                            if (secondIsIsolated) {
                                if (secondCountIndex + 1 < textNodes.length) {
                                    changed = replaceTextNode(textNodes[secondCountIndex + 1], " 个已归档会话") || changed;
                                    for (let i = secondCountIndex + 2; i < textNodes.length; i++) {
                                        changed = replaceTextNode(textNodes[i], "") || changed;
                                    }
                                }
                            } else {
                                changed = replaceTextNode(textNodes[secondCountIndex], archivedCount + " 个已归档会话") || changed;
                                for (let i = secondCountIndex + 1; i < textNodes.length; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            return changed;
                        }
                    } else if (activeOnlyMatch) {
                        const activeCount = activeOnlyMatch[1];
                        if (textNodes.length === 1) {
                            return replaceTextNode(textNodes[0], "这将归档其中的 " + activeCount + " 个活跃会话");
                        }
                        const countIndex = textNodes.findIndex(tn => {
                            const val = norm(tn.nodeValue);
                            return val === activeCount || val.startsWith(activeCount + " ");
                        });
                        if (countIndex >= 0) {
                            let changed = replaceTextNode(textNodes[0], "这将归档其中的 ");
                            for (let i = 1; i < countIndex; i++) {
                                changed = replaceTextNode(textNodes[i], "") || changed;
                            }
                            const isIsolated = norm(textNodes[countIndex].nodeValue) === activeCount;
                            if (isIsolated) {
                                if (countIndex + 1 < textNodes.length) {
                                    changed = replaceTextNode(textNodes[countIndex + 1], " 个活跃会话") || changed;
                                    for (let i = countIndex + 2; i < textNodes.length; i++) {
                                        changed = replaceTextNode(textNodes[i], "") || changed;
                                    }
                                }
                            } else {
                                changed = replaceTextNode(textNodes[countIndex], activeCount + " 个活跃会话") || changed;
                                for (let i = countIndex + 1; i < textNodes.length; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            return changed;
                        }
                    } else if (archivedOnlyMatch) {
                        const archivedCount = archivedOnlyMatch[1];
                        if (textNodes.length === 1) {
                            return replaceTextNode(textNodes[0], "这将归档其中的 " + archivedCount + " 个已归档会话");
                        }
                        const countIndex = textNodes.findIndex(tn => {
                            const val = norm(tn.nodeValue);
                            return val === archivedCount || val.startsWith(archivedCount + " ");
                        });
                        if (countIndex >= 0) {
                            let changed = replaceTextNode(textNodes[0], "这将归档其中的 ");
                            for (let i = 1; i < countIndex; i++) {
                                changed = replaceTextNode(textNodes[i], "") || changed;
                            }
                            const isIsolated = norm(textNodes[countIndex].nodeValue) === archivedCount;
                            if (isIsolated) {
                                if (countIndex + 1 < textNodes.length) {
                                    changed = replaceTextNode(textNodes[countIndex + 1], " 个已归档会话") || changed;
                                    for (let i = countIndex + 2; i < textNodes.length; i++) {
                                        changed = replaceTextNode(textNodes[i], "") || changed;
                                    }
                                }
                            } else {
                                changed = replaceTextNode(textNodes[countIndex], archivedCount + " 个已归档会话") || changed;
                                for (let i = countIndex + 1; i < textNodes.length; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            return changed;
                        }
                    } else if (countOnlyMatch) {
                        const count = countOnlyMatch[1];
                        if (textNodes.length === 1) {
                            return replaceTextNode(textNodes[0], "这将归档其中的 " + count + " 个会话");
                        }
                        const countIndex = textNodes.findIndex(tn => {
                            const val = norm(tn.nodeValue);
                            return val === count || val.startsWith(count + " ") || val.startsWith(count + "会话");
                        });
                        if (countIndex >= 0) {
                            let changed = replaceTextNode(textNodes[0], "这将归档其中的 ");
                            for (let i = 1; i < countIndex; i++) {
                                changed = replaceTextNode(textNodes[i], "") || changed;
                            }
                            const countNodeVal = norm(textNodes[countIndex].nodeValue);
                            const isIsolated = countNodeVal === count;
                            if (isIsolated) {
                                if (countIndex + 1 < textNodes.length) {
                                    changed = replaceTextNode(textNodes[countIndex + 1], " 个会话") || changed;
                                    for (let i = countIndex + 2; i < textNodes.length; i++) {
                                        changed = replaceTextNode(textNodes[i], "") || changed;
                                    }
                                }
                            } else {
                                changed = replaceTextNode(textNodes[countIndex], count + " 个会话") || changed;
                                for (let i = countIndex + 1; i < textNodes.length; i++) {
                                    changed = replaceTextNode(textNodes[i], "") || changed;
                                }
                            }
                            return changed;
                        }
                    }
                }
            }
            current = current.parentElement || (current.parentNode && current.parentNode.host);
        }
        return false;
    }

    function translateLegalHelpNotice(element) {
        if (!element) return false;

        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;
        for (let depth = 0; current && depth < 6; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType === Node.ELEMENT_NODE && !isInBlockedZone(current)) {
                const cText = getBoundedTextContent(current, 24, 320);
                if (cText === null) break;
                if (cText.length <= 300 &&
                    /(?:Visit|访问)\\s*(?:Legal Help|法律帮助)/i.test(cText) &&
                    /(?:to ask for content changes for legal reasons|出于法律原因)/i.test(cText)) {
                    const textNodes = collectTextNodes(current).filter(tn => !isInBlockedZone(tn));
                    if (textNodes.length === 0) return false;

                    let changed = false;
                    for (let i = 0; i < textNodes.length; i++) {
                        const tn = textNodes[i];
                        const val = tn.nodeValue || '';
                        const valN = norm(val);

                        if (/^Visit$/i.test(valN)) {
                            changed = replaceTextNode(tn, "若出于法律原因需要申请更改内容，请访问 ") || changed;
                        } else if (/^Legal Help$/i.test(valN)) {
                            changed = replaceTextNode(tn, "法律帮助") || changed;
                        } else if (/^to ask for content changes for legal reasons[.。]?$/i.test(valN)) {
                            changed = replaceTextNode(tn, " 页面") || changed;
                        } else if (/^Visit Legal Help to ask for content changes for legal reasons[.。]?$/i.test(valN)) {
                            changed = replaceTextNode(tn, "若出于法律原因需要申请更改内容，请访问法律帮助页面") || changed;
                        }
                    }
                    if (changed) return true;
                }
            }
            current = current.parentElement || (current.parentNode && current.parentNode.host);
        }
        return false;
    }

    function translateWorkforceIdentityNotice(element) {
        if (!element) return false;

        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;
        for (let depth = 0; current && depth < 3; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType === Node.ELEMENT_NODE &&
                current.tagName.toUpperCase() === 'P' &&
                !isInBlockedZone(current)) {
                const cText = getBoundedTextContent(current, 12, 260);
                if (cText === null) break;
                if (/(?:Use this option if your administrator has provided you with a Google Cloud|如果您的管理员向您提供了 Google Cloud)/i.test(cText) &&
                    /(?:Workforce Identity Federation|员工身份联合)/i.test(cText)) {
                    const textNodes = collectTextNodes(current).filter(tn => !isInBlockedZone(tn));
                    if (textNodes.length === 0) return false;

                    let changed = false;
                    for (let i = 0; i < textNodes.length; i++) {
                        const tn = textNodes[i];
                        const valN = norm(tn.nodeValue || '');
                        if (/^Use this option if your administrator has provided you with a Google Cloud$/i.test(valN)) {
                            changed = replaceTextNode(tn, "如果您的管理员向您提供了 Google Cloud ") || changed;
                        } else if (/^Workforce Identity Federation$/i.test(valN)) {
                            changed = replaceTextNode(tn, "员工身份联合") || changed;
                        } else if (/^URL$/i.test(valN)) {
                            changed = replaceTextNode(tn, " URL，请使用此选项") || changed;
                        }
                    }
                    if (changed) return true;
                }
            }
            current = current.parentElement || (current.parentNode && current.parentNode.host);
        }
        return false;
    }

    function translatePlanCommandAlert(element) {
        if (!element) return false;

        let alertContainer = null;
        let current = element.nodeType === Node.TEXT_NODE ? element.parentElement : element;
        for (let depth = 0; current && depth < 6; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType === Node.ELEMENT_NODE && !isInBlockedZone(current)) {
                if (current.getAttribute?.('data-testid') === 'plan-command-fyi-alert') {
                    alertContainer = current;
                    break;
                }
                const cText = getBoundedTextContent(current, 24, 260);
                if (cText === null) break;
                if (cText.length <= 250 &&
                    /(?:Type|类型|键入)\\s*\\/\\s*(?:and\\s+select|并选择)\\s*plan/i.test(cText) &&
                    /(?:to have the agent generate a plan|让智能体生成计划)/i.test(cText)) {
                    alertContainer = current;
                    break;
                }
            }
            current = current.parentElement || (current.parentNode && current.parentNode.host);
        }

        if (!alertContainer) return false;

        const span = alertContainer.querySelector('span') || alertContainer;
        const allTextNodes = collectTextNodes(span);
        if (allTextNodes.length === 0) return false;

        let idxSlash = -1;
        let idxPlan = -1;
        for (let i = 0; i < allTextNodes.length; i++) {
            const tn = allTextNodes[i];
            const parentTag = tn.parentElement?.tagName?.toUpperCase();
            const val = (tn.nodeValue || '').trim();
            if (parentTag === 'CODE' && val === '/' && idxSlash === -1) {
                idxSlash = i;
            } else if (parentTag === 'CODE' && /^plan$/i.test(val) && idxSlash !== -1 && idxPlan === -1) {
                idxPlan = i;
            }
        }

        if (idxSlash === -1 || idxPlan === -1 || idxSlash >= idxPlan) return false;

        let changed = false;

        const beforeNodes = allTextNodes.slice(0, idxSlash);
        if (beforeNodes.length > 0) {
            if (beforeNodes[0].nodeValue !== '键入 ') {
                changed = replaceTextNode(beforeNodes[0], '键入 ') || changed;
            }
            for (let i = 1; i < beforeNodes.length; i++) {
                if (beforeNodes[i].nodeValue !== '') {
                    changed = replaceTextNode(beforeNodes[i], '') || changed;
                }
            }
        }

        const middleNodes = allTextNodes.slice(idxSlash + 1, idxPlan);
        if (middleNodes.length > 0) {
            if (middleNodes[0].nodeValue !== ' 并选择 ') {
                changed = replaceTextNode(middleNodes[0], ' 并选择 ') || changed;
            }
            for (let i = 1; i < middleNodes.length; i++) {
                if (middleNodes[i].nodeValue !== '') {
                    changed = replaceTextNode(middleNodes[i], '') || changed;
                }
            }
        }

        const afterNodes = allTextNodes.slice(idxPlan + 1);
        if (afterNodes.length > 0) {
            if (afterNodes[0].nodeValue !== '，即可让智能体生成计划') {
                changed = replaceTextNode(afterNodes[0], '，即可让智能体生成计划') || changed;
            }
            for (let i = 1; i < afterNodes.length; i++) {
                if (afterNodes[i].nodeValue !== '') {
                    changed = replaceTextNode(afterNodes[i], '') || changed;
                }
            }
        }

        return changed;
    }

    function getCustomizationBudgetTranslation(value) {
        const match = norm(value).match(/^(\\d+(?:\\.\\d+)?)%\\s+of the customization budget is available[.。]?$/i);
        return match ? match[1] + "% 的个性化定制预算可用" : null;
    }

    function getArtifactFileCountTranslation(value) {
        const match = norm(value).match(/^Artifacts\\s*\\((\\d+)\\s+Files?\\s+for\\s+Conversation\\)$/i);
        return match ? "交付件（本会话有 " + match[1] + " 个文件）" : null;
    }

    function getCommandInputStatusTranslation(value) {
        const match = norm(value).match(/^(Rejected sending|Sent|Suggested sending|Error sending|Sending)\\s+(termination request|input)\\s+to command$/i);
        if (!match) return null;

        const item = match[2].toLowerCase() === "termination request" ? "终止请求" : "输入";
        switch (match[1].toLowerCase()) {
            case "rejected sending": return "已拒绝向命令发送" + item;
            case "sent": return "已向命令发送" + item;
            case "suggested sending": return "建议向命令发送" + item;
            case "error sending": return "向命令发送" + item + "时出错";
            case "sending": return "正在向命令发送" + item;
            default: return null;
        }
    }

    function translateDynamicSubagentStatusContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0 || textNodes.some(textNode => isInBlockedZone(textNode))) return false;
        const original = textNodes.map(textNode => textNode.nodeValue || '').join('');
        const translated = getDynamicSubagentStatusTranslation(original);
        if (!translated || norm(original) === translated) return false;

        if (Array.from(element.children || []).some(child => {
            return !!getDynamicSubagentStatusTranslation(child.textContent || '');
        })) return false;

        const killedMatch = norm(original).match(/^(?:Killed|已中止)\\s+(\\d+)\\s+subagents?(?:\\s*([>›❯〉→]))?$/i);
        if (killedMatch && textNodes.length > 1) {
            const countIndex = textNodes.findIndex(textNode => /^\\s*\\d+\\s*$/.test(textNode.nodeValue || ''));
            if (countIndex > 0) {
                const prefixIndex = textNodes.findIndex((textNode, index) => {
                    return index < countIndex && /^(?:Killed|已中止)$/i.test(norm(textNode.nodeValue || ''));
                });
                const suffixIndex = textNodes.findIndex((textNode, index) => {
                    return index > countIndex && /^subagents?(?:\\s*[>›❯〉→])?$/i.test(norm(textNode.nodeValue || ''));
                });
                if (prefixIndex >= 0 && suffixIndex >= 0) {
                    const hasSeparateMarker = textNodes.some((textNode, index) => {
                        return index > suffixIndex && /^[>›❯〉→]$/.test(norm(textNode.nodeValue || ''));
                    });
                    for (let i = 0; i < textNodes.length; i++) {
                        const nodeText = norm(textNodes[i].nodeValue || '');
                        if (i === prefixIndex) replaceTextNode(textNodes[i], "已中止 ");
                        else if (i === countIndex) replaceTextNode(textNodes[i], killedMatch[1]);
                        else if (i === suffixIndex) replaceTextNode(textNodes[i], " 个子智能体" + (killedMatch[2] && !hasSeparateMarker ? " " + killedMatch[2] : ""));
                        else if (/^[>›❯〉→]$/.test(nodeText)) replaceTextNode(textNodes[i], " " + nodeText);
                        else replaceTextNode(textNodes[i], '');
                    }
                    return true;
                }
            }

            const countWithUnitIndex = textNodes.findIndex(textNode => /^\\s*\\d+\\s+subagents?(?:\\s*[>›❯〉→])?\\s*$/i.test(textNode.nodeValue || ''));
            if (countWithUnitIndex > 0) {
                const prefixIndex = textNodes.findIndex((textNode, index) => {
                    return index < countWithUnitIndex && /^(?:Killed|已中止)$/i.test(norm(textNode.nodeValue || ''));
                });
                if (prefixIndex >= 0) {
                    const hasSeparateMarker = textNodes.some((textNode, index) => {
                        return index > countWithUnitIndex && /^[>›❯〉→]$/.test(norm(textNode.nodeValue || ''));
                    });
                    for (let i = 0; i < textNodes.length; i++) {
                        const nodeText = norm(textNodes[i].nodeValue || '');
                        if (i === prefixIndex) replaceTextNode(textNodes[i], "已中止");
                        else if (i === countWithUnitIndex) replaceTextNode(textNodes[i], " " + killedMatch[1] + " 个子智能体" + (killedMatch[2] && !hasSeparateMarker ? " " + killedMatch[2] : ""));
                        else if (/^[>›❯〉→]$/.test(nodeText)) replaceTextNode(textNodes[i], " " + nodeText);
                        else replaceTextNode(textNodes[i], '');
                    }
                    return true;
                }
            }
        }

        const combinedRunMatch = norm(original).match(/^(\\d+)\\s+subagents?\\s*\\/\\s*tasks?\\s+running$/i);
        const countIndex = combinedRunMatch
            ? textNodes.findIndex(textNode => /^\\s*\\d+\\s*$/.test(textNode.nodeValue || ''))
            : -1;
        if (countIndex >= 0 && textNodes.length > 1) {
            const suffixIndex = textNodes.findIndex((textNode, index) => {
                return index > countIndex && norm(textNode.nodeValue || '');
            });
            if (suffixIndex >= 0) {
                for (let i = 0; i < textNodes.length; i++) {
                    if (i === countIndex) replaceTextNode(textNodes[i], combinedRunMatch[1]);
                    else if (i === suffixIndex) replaceTextNode(textNodes[i], " 个子智能体/任务正在运行");
                    else replaceTextNode(textNodes[i], '');
                }
                return true;
            }
        }

        replaceTextNode(textNodes[0], translated);
        for (let i = 1; i < textNodes.length; i++) replaceTextNode(textNodes[i], '');
        return true;
    }

    function translateBusinessSsoOrDivider(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        if (element.tagName.toUpperCase() !== 'SPAN' || norm(element.textContent) !== 'OR') return false;

        const className = typeof element.className === 'string' ? element.className : '';
        const hasClass = (classes, classToken) => new RegExp('(?:^|\\\\s)' + classToken + '(?:\\\\s|$)').test(classes);
        if (!hasClass(className, 'uppercase') || !hasClass(className, 'select-none')) return false;

        const parent = element.parentElement;
        if (!parent) return false;
        const dividerCount = Array.from(parent.children || []).filter(sibling => {
            if (!sibling || sibling === element || sibling.tagName?.toUpperCase() !== 'DIV') return false;
            const siblingClasses = typeof sibling.className === 'string' ? sibling.className : '';
            return hasClass(siblingClasses, 'flex-1') && hasClass(siblingClasses, 'h-px');
        }).length;
        if (dividerCount !== 2) return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length !== 1) return false;
        replaceTextNode(textNodes[0], '或');
        return true;
    }

    function translateSettingOverrides(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const rawText = element.textContent || '';
        if (!/(?:Modified\\s+in|Also\\s+modified\\s+in|修改于|也修改于)/i.test(rawText)) return false;

        let targetContainer = null;
        let current = element;
        for (let depth = 0; current && depth < 4; depth++) {
            if (current === document.body || current === document.documentElement) break;
            if (current.nodeType === Node.ELEMENT_NODE &&
                /(?:^|\\s)inline-block(?:\\s|$)/.test(current.className || '') &&
                /(?:Modified\\s+in|Also\\s+modified\\s+in|修改于|也修改于)/i.test(current.textContent || '')) {
                targetContainer = current;
                break;
            }
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        if (!targetContainer) {
            targetContainer = element;
        }

        const textNodes = collectTextNodes(targetContainer);
        if (textNodes.length === 0) return false;

        const prefixIndex = textNodes.findIndex(node => /^(?:Also\\s+modified|Modified)\\s+in$/i.test(norm(node.nodeValue)));
        const alreadyPrefixIndex = prefixIndex >= 0 ? prefixIndex : textNodes.findIndex(node => /^(?:也修改于|修改于)$/i.test(norm(node.nodeValue)));
        const activePrefixIndex = prefixIndex >= 0 ? prefixIndex : alreadyPrefixIndex;
        if (activePrefixIndex < 0) return false;

        let isAlso = false;
        const prefixVal = norm(textNodes[activePrefixIndex].nodeValue);
        if (/^Also/i.test(prefixVal) || /^也修改于$/i.test(prefixVal)) {
            isAlso = true;
        }

        let translated = false;
        const targetPrefix = (isAlso ? "也修改于" : "修改于") + " ";
        if (textNodes[activePrefixIndex].nodeValue !== targetPrefix) {
            replaceTextNode(textNodes[activePrefixIndex], targetPrefix);
            translated = true;
        }

        for (let i = activePrefixIndex + 1; i < textNodes.length; i++) {
            const tNode = textNodes[i];
            const val = norm(tNode.nodeValue);
            if (!val) continue;

            const countMatch = val.match(/^(\\d+)\\s*(?:projects?|个?项目|workspaces?|个?工作区)\\s*$/i);
            if (countMatch) {
                const countTrans = countMatch[1] + " 个项目";
                if (tNode.nodeValue !== countTrans) {
                    replaceTextNode(tNode, countTrans);
                    translated = true;
                }
                if (i + 1 < textNodes.length) {
                    const nextVal = norm(textNodes[i + 1].nodeValue);
                    if (/^(?:projects?|个?项目|workspaces?|个?工作区)$/i.test(nextVal)) {
                        replaceTextNode(textNodes[i + 1], '');
                        translated = true;
                    }
                }
                break;
            }

            if (/^\\d+$/.test(val) && i + 1 < textNodes.length) {
                const nextVal = norm(textNodes[i + 1].nodeValue);
                if (/^(?:projects?|个?项目|workspaces?|个?工作区)$/i.test(nextVal)) {
                    const countTrans = val + " 个项目";
                    replaceTextNode(tNode, countTrans);
                    replaceTextNode(textNodes[i + 1], '');
                    translated = true;
                    break;
                }
            }

            if (/^untitled\\s+project$/i.test(val)) {
                if (tNode.nodeValue !== '无标题项目') {
                    replaceTextNode(tNode, '无标题项目');
                    translated = true;
                }
                break;
            }

            if (/^outside\\s+of\\s+project$/i.test(val)) {
                if (tNode.nodeValue !== '项目外部') {
                    replaceTextNode(tNode, '项目外部');
                    translated = true;
                }
                break;
            }
        }

        return translated;
    }

    function translateLearnMoreAboutPresetContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const rawText = getBoundedTextContent(element, 16, 160);
        if (!rawText) return false;
        const normText = norm(rawText);
        if (!/^(?:Learn more about|了解更多关于)\\s+(?:Default|Full machine|Turbo mode|Custom|Inherit Global|默认|全机访问|极速模式|自定义|继承全局)/i.test(normText)) {
            return false;
        }

        const textNodes = collectTextNodes(element).filter(tn => !isInBlockedZone(tn));
        if (textNodes.length === 0) return false;

        const presetMap = {
            'default': '默认',
            'full machine': '全机访问',
            'turbo mode': '极速模式',
            'custom': '自定义',
            'inherit global': '继承全局'
        };

        if (textNodes.length === 1) {
            const val = norm(textNodes[0].nodeValue);
            const m = val.match(/^Learn more about\\s+(Default|Full machine|Turbo mode|Custom|Inherit Global)(.*)$/i);
            if (m) {
                const trans = presetMap[m[1].toLowerCase()] || m[1];
                const suffix = m[2] ? (' ' + m[2].trim()) : '';
                return replaceTextNode(textNodes[0], "了解更多关于 " + trans + suffix);
            }
            return false;
        }

        let changed = false;
        let prefixNode = null;
        let presetNode = null;
        let presetTrans = '';

        for (const tn of textNodes) {
            const v = norm(tn.nodeValue);
            if (/^(?:Learn more about|了解更多关于)$/i.test(v)) {
                prefixNode = tn;
            } else if (/^(?:Default|Full machine|Turbo mode|Custom|Inherit Global)$/i.test(v)) {
                presetNode = tn;
                presetTrans = presetMap[v.toLowerCase()] || v;
            } else if (/^(?:默认|全机访问|极速模式|自定义|继承全局)$/i.test(v)) {
                presetNode = tn;
                presetTrans = v;
            }
        }

        if (prefixNode) {
            if (norm(prefixNode.nodeValue) !== "了解更多关于") {
                changed = replaceTextNode(prefixNode, "了解更多关于 ") || changed;
            }
            if (presetNode && presetNode.nodeValue !== presetTrans) {
                changed = replaceTextNode(presetNode, presetTrans) || changed;
            }
            return changed;
        }

        return false;
    }

    function translateProjectPermissionsSubtitle(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        if (element.tagName?.toUpperCase() !== 'SPAN') return false;
        const rawText = element.textContent || '';
        if (rawText.length > 360 || !/(?:Also includes|when working in this|在此(?:项目|工作区)中工作时还包括)/i.test(rawText)) return false;

        const children = Array.from(element.children || []);
        const globalPermSpan = children.find(child => {
            return child.tagName?.toUpperCase() === 'SPAN' &&
                /^(?:Global Permissions|全局权限)$/i.test(norm(child.textContent));
        });
        if (!globalPermSpan) return false;

        const strongEl = children.find(child => child.tagName?.toUpperCase() === 'STRONG');
        const learnMoreLink = children.find(child => child.tagName?.toUpperCase() === 'A');
        const scope = /\\bworkspace\\b|工作区/i.test(rawText) ? "工作区" : "项目";
        const hasAutoPrefix = !!strongEl || /(?:was created for|是为.*自动化创建的)/i.test(rawText);

        let changed = false;
        const globalPermTextNodes = collectTextNodes(globalPermSpan);
        if (globalPermTextNodes.length === 1 && norm(globalPermTextNodes[0].nodeValue) !== "全局权限") {
            changed = replaceTextNode(globalPermTextNodes[0], "全局权限") || changed;
        }
        if (learnMoreLink) {
            const linkTextNodes = collectTextNodes(learnMoreLink);
            if (linkTextNodes.length === 1 && /^Learn more$/i.test(norm(linkTextNodes[0].nodeValue))) {
                changed = replaceTextNode(linkTextNodes[0], "了解更多") || changed;
            }
        }

        const childNodes = Array.from(element.childNodes || []);
        const strongIdx = strongEl ? childNodes.indexOf(strongEl) : -1;
        const globalIdx = childNodes.indexOf(globalPermSpan);
        const linkIdx = learnMoreLink ? childNodes.indexOf(learnMoreLink) : -1;
        if (globalIdx < 0) return false;

        const setRangeText = (startIdx, endIdx, targetText) => {
            let assigned = false;
            for (let i = startIdx; i < endIdx; i++) {
                const node = childNodes[i];
                if (node.nodeType !== Node.TEXT_NODE) continue;
                const val = assigned ? "" : targetText;
                assigned = true;
                changed = replaceTextNode(node, val) || changed;
            }
        };

        if (strongIdx >= 0 && strongIdx < globalIdx) {
            setRangeText(0, strongIdx, "此" + scope + "是为 ");
            setRangeText(strongIdx + 1, globalIdx, " 自动化创建的. 在此" + scope + "中工作时还包括 ");
        } else {
            const prefix = hasAutoPrefix
                ? "此" + scope + "是为自动化创建的. 在此" + scope + "中工作时还包括 "
                : "在此" + scope + "中工作时还包括 ";
            setRangeText(0, globalIdx, prefix);
        }

        if (linkIdx > globalIdx) {
            setRangeText(globalIdx + 1, linkIdx, ". ");
            setRangeText(linkIdx + 1, childNodes.length, "");
        } else {
            setRangeText(globalIdx + 1, childNodes.length, "");
        }

        return changed;
    }

    function translateManagedByAutomationNotice(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        if (element.tagName?.toUpperCase() !== 'SPAN') return false;
        const rawText = element.textContent || '';
        if (rawText.length > 320 || !/(?:is managed by the|can only be deleted by deleting that automation|自动化管理，只能通过删除该自动化来将其删除)/i.test(rawText)) return false;

        const children = Array.from(element.children || []);
        if (children.length !== 1 || children[0].tagName?.toUpperCase() !== 'STRONG') return false;
        const strongEl = children[0];
        const scope = /\\bworkspace\\b|工作区/i.test(rawText) ? "工作区" : "项目";

        const childNodes = Array.from(element.childNodes || []);
        const strongIdx = childNodes.indexOf(strongEl);
        if (strongIdx < 0) return false;

        let changed = false;
        let assignedBefore = false;
        for (let i = 0; i < strongIdx; i++) {
            const node = childNodes[i];
            if (node.nodeType !== Node.TEXT_NODE) continue;
            const val = assignedBefore ? "" : ("此" + scope + "由 ");
            assignedBefore = true;
            changed = replaceTextNode(node, val) || changed;
        }
        let assignedAfter = false;
        for (let i = strongIdx + 1; i < childNodes.length; i++) {
            const node = childNodes[i];
            if (node.nodeType !== Node.TEXT_NODE) continue;
            const val = assignedAfter ? "" : " 自动化管理，只能通过删除该自动化来将其删除";
            assignedAfter = true;
            changed = replaceTextNode(node, val) || changed;
        }
        return changed;
    }

    function translateAutomationScheduleContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const rawText = getBoundedTextContent(element, 16, 120);
        if (!rawText) return false;
        const normText = norm(rawText);

        const pluralDayMatch = normText.match(/^(Mondays|Tuesdays|Wednesdays|Thursdays|Fridays|Saturdays|Sundays)\\s*(?:around|at|在)\\s+(.+)$/i);
        const dayMatch = normText.match(/^(?:Weekly|每周)(?:\\s+on)?\\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|星期[一二三四五六日])\\s*(?:around|at|在)\\s+(.+)$/i);
        const match = normText.match(/^(Daily|Weekly|Monthly|每[天周月])\\s+(?:around|at|在)\\s+(.+)$/i);
        if (!match && !dayMatch && !pluralDayMatch) return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0) return false;

        let changed = false;
        if (pluralDayMatch) {
            const pluralDayMap = {
                mondays: "星期一", tuesdays: "星期二", wednesdays: "星期三",
                thursdays: "星期四", fridays: "星期五", saturdays: "星期六", sundays: "星期日"
            };
            const chineseDay = pluralDayMap[pluralDayMatch[1].toLowerCase()] || pluralDayMatch[1];
            let clearNextWhitespace = false;
            for (const tn of textNodes) {
                if (clearNextWhitespace && tn.nodeValue && tn.nodeValue.trim() === '') {
                    changed = replaceTextNode(tn, '') || changed;
                    clearNextWhitespace = false;
                    continue;
                }
                clearNextWhitespace = false;
                const val = norm(tn.nodeValue);
                if (!val) continue;
                const fullTrans = getAutomationScheduleTranslation(val);
                if (fullTrans) {
                    changed = replaceTextNode(tn, fullTrans) || changed;
                    continue;
                }
                if (new RegExp('^' + pluralDayMatch[1] + '$', 'i').test(val)) {
                    changed = replaceTextNode(tn, "每周" + chineseDay) || changed;
                } else if (/^(?:around|at)$/i.test(val)) {
                    changed = replaceTextNode(tn, "在 ") || changed;
                    clearNextWhitespace = true;
                }
            }
            return changed;
        }
        if (dayMatch) {
            const dayMap = {
                monday: "星期一", tuesday: "星期二", wednesday: "星期三",
                thursday: "星期四", friday: "星期五", saturday: "星期六", sunday: "星期日"
            };
            const chineseDay = dayMap[dayMatch[1].toLowerCase()] || dayMatch[1];
            let clearNextWhitespace = false;
            for (const tn of textNodes) {
                if (clearNextWhitespace && tn.nodeValue && tn.nodeValue.trim() === '') {
                    changed = replaceTextNode(tn, '') || changed;
                    clearNextWhitespace = false;
                    continue;
                }
                clearNextWhitespace = false;
                const val = norm(tn.nodeValue);
                if (!val) continue;
                const fullTrans = getAutomationScheduleTranslation(val);
                if (fullTrans) {
                    changed = replaceTextNode(tn, fullTrans) || changed;
                    continue;
                }
                const combinedWeeklyMatch = val.match(/^Weekly\\s+on\\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i);
                if (combinedWeeklyMatch) {
                    const cDay = dayMap[combinedWeeklyMatch[1].toLowerCase()] || combinedWeeklyMatch[1];
                    changed = replaceTextNode(tn, "每周" + cDay) || changed;
                } else if (/^(?:Weekly(?:\\s+on)?|每周)$/i.test(val)) {
                    changed = replaceTextNode(tn, "每周") || changed;
                } else if (/^on$/i.test(val)) {
                    changed = replaceTextNode(tn, "") || changed;
                    clearNextWhitespace = true;
                } else if (new RegExp('^' + dayMatch[1] + '$', 'i').test(val)) {
                    changed = replaceTextNode(tn, chineseDay) || changed;
                } else if (/^(?:around|at)$/i.test(val)) {
                    changed = replaceTextNode(tn, "在 ") || changed;
                    clearNextWhitespace = true;
                }
            }
            return changed;
        }

        if (match) {
            const freqMap = {
                daily: "每天",
                weekly: "每周",
                monthly: "每月",
                "每天": "每天",
                "每周": "每周",
                "每月": "每月"
            };
            const freq = freqMap[match[1].toLowerCase()] || match[1];
            let clearNextWhitespace = false;
            for (const tn of textNodes) {
                if (clearNextWhitespace && tn.nodeValue && tn.nodeValue.trim() === '') {
                    changed = replaceTextNode(tn, '') || changed;
                    clearNextWhitespace = false;
                    continue;
                }
                clearNextWhitespace = false;
                const val = norm(tn.nodeValue);
                if (!val) continue;
                const fullTrans = getAutomationScheduleTranslation(val);
                if (fullTrans) {
                    changed = replaceTextNode(tn, fullTrans) || changed;
                    continue;
                }
                if (/^(?:Daily|Weekly|Monthly)$/i.test(val)) {
                    changed = replaceTextNode(tn, freq) || changed;
                } else if (/^(?:around|at)$/i.test(val)) {
                    changed = replaceTextNode(tn, "在 ") || changed;
                    clearNextWhitespace = true;
                }
            }
            return changed;
        }
        return false;
    }

    function translateAutomationCustomScheduleUnit(node, valNorm) {
        if (!node || !valNorm || valNorm.length > 10 || !/^(?:hours?|days?|weeks?|months?|(?:[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)|last(?:\\s+day)?)$/i.test(valNorm)) return null;
        let isOption = false;
        let curr = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; curr && depth < 4; depth++) {
            const role = curr.getAttribute ? curr.getAttribute('role') : null;
            const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
            if (role === 'option' || role === 'combobox' || role === 'button' || tag === 'OPTION' || tag === 'BUTTON' || /(?:menuitem|dropdown|select)/i.test(curr.className || '')) {
                isOption = true;
                break;
            }
            curr = curr.parentElement;
        }
        if (!isOption) return null;

        if (/^(?:hour|hours|day|days|week|weeks|month|months)$/i.test(valNorm)) {
            const lower = valNorm.toLowerCase();
            if (lower.startsWith('hour')) return '小时';
            if (lower.startsWith('day')) return '天';
            if (lower.startsWith('week')) return '周';
            if (lower.startsWith('month')) return '月';
        }

        const ordinalMatch = valNorm.match(/^([1-9]|[12]\\d|3[01])(?:st|nd|rd|th)$/i);
        if (ordinalMatch) {
            return ordinalMatch[1] + "日";
        }
        if (/^last(?:\\s+day)?$/i.test(valNorm)) {
            return "最后一天";
        }
        return null;
    }

    // Automation custom-schedule rows ("On [M T W T F S S] at [9:00 AM] GMT+9",
    // "Repeat every [month] on the [1st] at [9:00 AM]"). Prepositions are only
    // translated inside a bounded row that also contains a clock time and a
    // timezone / repeat label, never via the global dictionary.
    function isAutomationScheduleRow(node) {
        if (!node || isContentBodyContainer(node)) return false;
        let curr = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; curr && depth < 5; depth++) {
            if (curr === document.body || curr === document.documentElement) break;
            const text = getBoundedTextContent(curr, 160, 400);
            if (text === null) break;
            if (/\\d{1,2}:\\d{2}\\s*(?:AM|PM)/i.test(text) && /(?:GMT|UTC|Repeat every|每隔)/i.test(text)) return true;
            curr = curr.parentElement;
        }
        return false;
    }

    function getAutomationScheduleRowWordTranslation(node, valNorm) {
        if (!/^(?:On|on\\s+the|at)$/i.test(valNorm)) return null;
        if (!isAutomationScheduleRow(node)) return null;
        if (/^on\\s+the$/i.test(valNorm)) return "在";
        if (/^at$/i.test(valNorm)) return "的";
        return "星期";
    }

    function getWeekdayLetterTranslation(node, valNorm) {
        if (!node || !/^[MTWFS]$/.test(valNorm)) return null;
        let child = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        for (let depth = 0; child && depth < 3; depth++) {
            const group = child.parentElement;
            if (!group) break;
            const kids = group.children ? Array.from(group.children) : [];
            if (kids.length === 7) {
                const letters = kids.map(k => norm(getBoundedTextContent(k, 6, 4) || ''));
                const index = kids.indexOf(child);
                // Sibling buttons may already be translated, so accept either
                // the English initial or its Chinese weekday at each position.
                const matchesLayout = (en, zh) => letters.every((t, i) => t === en[i] || t === zh[i]);
                const mondayFirst = ["一", "二", "三", "四", "五", "六", "日"];
                const sundayFirst = ["日", "一", "二", "三", "四", "五", "六"];
                if (matchesLayout("MTWTFSS", mondayFirst)) return mondayFirst[index] || null;
                if (matchesLayout("SMTWTFS", sundayFirst)) return sundayFirst[index] || null;
            }
            child = group;
        }
        return null;
    }

    function translateAutomationScheduleBuilderContainer(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const rawText = getBoundedTextContent(element, 16, 200);
        if (!rawText || !/(?:Repeat every|每隔)/i.test(rawText)) return false;
        if (!/(?:hour|day|week|month|小时|天|周|月)/i.test(rawText)) return false;

        const textNodes = collectTextNodes(element);
        if (textNodes.length === 0) return false;
        let changed = false;
        for (const tn of textNodes) {
            const val = norm(tn.nodeValue);
            if (!val) continue;
            if (/^on\\s+the$/i.test(val)) {
                changed = replaceTextNode(tn, "在") || changed;
            } else if (/^at$/i.test(val)) {
                changed = replaceTextNode(tn, "的") || changed;
            } else if (/^on$/i.test(val)) {
                changed = replaceTextNode(tn, "星期") || changed;
            } else {
                const ordinalMatch = val.match(/^([1-9]|[12]\\d|3[01])(?:st|nd|rd|th)$/i);
                if (ordinalMatch) {
                    changed = replaceTextNode(tn, ordinalMatch[1] + "日") || changed;
                }
            }
        }
        return changed;
    }

    function translateEmptyStateStatus(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const text = norm(element.textContent);
        if (/^No\\s+automations\\s+yet$/i.test(text)) {
            const textNodes = collectTextNodes(element);
            if (textNodes.length > 0) {
                replaceTextNode(textNodes[0], "暂无自动化任务");
                for (let i = 1; i < textNodes.length; i++) {
                    replaceTextNode(textNodes[i], '');
                }
                return true;
            }
        }
        if (/^No\\s+runs\\s+yet$/i.test(text)) {
            const textNodes = collectTextNodes(element);
            if (textNodes.length > 0) {
                replaceTextNode(textNodes[0], "暂无运行记录");
                for (let i = 1; i < textNodes.length; i++) {
                    replaceTextNode(textNodes[i], '');
                }
                return true;
            }
        }
        return false;
    }

    function translateSearchAndArchivedGuideNotice(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || isInBlockedZone(element)) return false;
        const rawText = element.textContent || '';
        if (rawText.length > 260) return false;
        if (!/(?:Search conversations with|in the top left|View archived in the sidebar|使用左上角的|中查看已归档会话)/i.test(rawText)) return false;

        const childNodes = Array.from(element.childNodes || []);
        const setRangeText = (nodes, startIdx, endIdx, targetText) => {
            let changed = false;
            let assigned = false;
            for (let i = startIdx; i < endIdx; i++) {
                const node = nodes[i];
                if (node.nodeType !== Node.TEXT_NODE) continue;
                const val = assigned ? "" : targetText;
                assigned = true;
                changed = replaceTextNode(node, val) || changed;
            }
            return changed;
        };

        const directElementChildren = Array.from(element.children || []);
        const nonBrChildren = directElementChildren.filter(child => child.tagName?.toUpperCase() !== 'BR');
        if (nonBrChildren.length === 2 &&
            nonBrChildren[0].tagName?.toUpperCase() === 'SVG' &&
            nonBrChildren[1].tagName?.toUpperCase() === 'SVG' &&
            /(?:Search conversations with|使用左上角的)/i.test(rawText) &&
            /(?:View archived in the sidebar|中查看已归档会话)/i.test(rawText)) {
            const svg0Idx = childNodes.indexOf(nonBrChildren[0]);
            const svg1Idx = childNodes.indexOf(nonBrChildren[1]);
            if (svg0Idx < 0 || svg1Idx <= svg0Idx) return false;
            let changed = false;
            changed = setRangeText(childNodes, 0, svg0Idx, "使用左上角的 ") || changed;
            const brIdx = childNodes.findIndex((node, idx) => idx > svg0Idx && idx < svg1Idx && node.nodeType === Node.ELEMENT_NODE && node.tagName?.toUpperCase() === 'BR');
            if (brIdx > svg0Idx) {
                changed = setRangeText(childNodes, svg0Idx + 1, brIdx, " 搜索会话") || changed;
                changed = setRangeText(childNodes, brIdx + 1, svg1Idx, "在侧边栏(") || changed;
            } else {
                changed = setRangeText(childNodes, svg0Idx + 1, svg1Idx, " 搜索会话. 在侧边栏(") || changed;
            }
            changed = setRangeText(childNodes, svg1Idx + 1, childNodes.length, " 菜单)中查看已归档会话") || changed;
            return changed;
        }

        if (directElementChildren.length === 1 &&
            directElementChildren[0].tagName?.toUpperCase() === 'SVG' &&
            /(?:Search conversations with|in the top left|使用左上角的)/i.test(rawText) &&
            !/(?:View archived|已归档会话)/i.test(rawText)) {
            const svgIdx = childNodes.indexOf(directElementChildren[0]);
            if (svgIdx < 0) return false;
            let changed = false;
            changed = setRangeText(childNodes, 0, svgIdx, "使用左上角的 ") || changed;
            changed = setRangeText(childNodes, svgIdx + 1, childNodes.length, " 搜索会话") || changed;
            return changed;
        }

        if (directElementChildren.length === 1 &&
            directElementChildren[0].tagName?.toUpperCase() === 'SVG' &&
            /(?:View archived in the sidebar|中查看已归档会话)/i.test(rawText) &&
            !/(?:Search conversations with|in the top left|使用左上角的)/i.test(rawText)) {
            const svgIdx = childNodes.indexOf(directElementChildren[0]);
            if (svgIdx < 0) return false;
            let changed = false;
            changed = setRangeText(childNodes, 0, svgIdx, "在侧边栏（") || changed;
            changed = setRangeText(childNodes, svgIdx + 1, childNodes.length, " 菜单）中查看已归档会话") || changed;
            return changed;
        }

        if (directElementChildren.length === 1 &&
            directElementChildren[0].tagName?.toUpperCase() === 'SPAN' &&
            /(?:View archived in the sidebar|中查看已归档会话)/i.test(rawText)) {
            const innerSpan = directElementChildren[0];
            const innerChildren = Array.from(innerSpan.children || []);
            if (innerChildren.length !== 1 || innerChildren[0].tagName?.toUpperCase() !== 'SVG') return false;
            const spanIdx = childNodes.indexOf(innerSpan);
            const innerNodes = Array.from(innerSpan.childNodes || []);
            const svgIdx = innerNodes.indexOf(innerChildren[0]);
            if (spanIdx < 0 || svgIdx < 0) return false;
            let changed = false;
            changed = setRangeText(childNodes, 0, spanIdx, "在侧边栏") || changed;
            changed = setRangeText(innerNodes, 0, svgIdx, "（") || changed;
            changed = setRangeText(innerNodes, svgIdx + 1, innerNodes.length, " 菜单）") || changed;
            changed = setRangeText(childNodes, spanIdx + 1, childNodes.length, "中查看已归档会话") || changed;
            return changed;
        }

        return false;
    }

    const SKILL_PICKER_CONTAINER_REGEX = /(?:quick question without interrupting|align on a plan|team of agents to autonomously|recent successes or corrections|Boost multi-agent orchestrator|Antigravity Customization System|comprehensive guide, quick reference, and sitemap|render rich interactive HTML widgets|scheduled background automation|manage and create plugins|namespaced bundles of skills|MCP servers, skills, slash commands|other coding agents|Build, package, and debug MCP Apps|manage Google Docs|draft, and edit docs|and write your Google Docs|schedule events, and RSVP|draft, and send emails in Gmail|Run your Gmail inbox|manage Gmail messages, drafts, labels|format spreadsheets|edit, and export presentations|upload, download, and share files|Preview & Quota Heavy\\) Run a swarm|several agents working in parallel|native-swarm worker whose brief says it is the monitor|不中断主会话|通过访谈与我对齐|智能体团队自主应对|反思最近的成功或改进|Boost 多智能体编排器|个性化定制系统的综合指南|全面指南、快速参考和网站地图|交互式 HTML 小组件|定时后台自动化|计划后台自动化|管理和创建插件|迁移到一个新的 Antigravity 插件中|构建、打包和调试 MCP 应用|管理 Google 文档|起草和编辑文档|安排活动并回复邀请|在 Gmail 中搜索、阅读、起草并发送电子邮件|管理您的 Gmail 收件箱|管理 Gmail 邮件、草稿、标签|编写和格式化电子表格|导出演示文稿|上传、下载和共享文件|运行蜂群协作|指定为监控员的原生蜂群)/i;

    function translateSwarmBoardEmptyBody(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        const tag = element.tagName?.toUpperCase();
        const isEmptyBody = element.getAttribute?.('data-testid') === 'swarm-empty-body' || element.id === 'empty-body';
        if (tag !== 'P' && !isEmptyBody) return false;
        const rawText = getBoundedTextContent(element, 12, 320);
        if (!rawText) return false;
        const normalized = norm(rawText);
        let prefixTarget = null;
        if (/^Swarms\\s+started\\s+in\\s+this\\s+conversation\\s+appear\\s+here\\s+automatically,\\s+with\\s+their\\s+board,\\s+members\\s+and\\s+@mention\\s+graph\\.\\s+Start\\s+one\\s+with\\s+\\/swarm[.。]?$/i.test(normalized) ||
            /^在此会话中启动的蜂群协作会自动显示在这里/.test(normalized)) {
            prefixTarget = "在此会话中启动的蜂群协作会自动显示在这里，并展示其消息板、成员和 @提及 图谱. 请使用 ";
        } else if (/^Open\\s+this\\s+pane\\s+from\\s+a\\s+conversation\\s+to\\s+see\\s+its\\s+swarm\\.\\s+Swarms\\s+started\\s+there\\s+appear\\s+here\\s+automatically;\\s+start\\s+one\\s+with\\s+\\/swarm[.。]?$/i.test(normalized) ||
            /^请从会话中打开此窗格以查看其蜂群协作/.test(normalized)) {
            prefixTarget = "请从会话中打开此窗格以查看其蜂群协作. 在该会话中启动的蜂群会自动显示在这里; 请使用 ";
        }
        if (!prefixTarget) return false;

        const directChildren = Array.from(element.children || []);
        if (directChildren.length !== 1 || directChildren[0].tagName?.toUpperCase() !== 'CODE') return false;
        const codeEl = directChildren[0];
        if (norm(codeEl.textContent) !== '/swarm') return false;

        const childNodes = Array.from(element.childNodes || []);
        const codeIdx = childNodes.indexOf(codeEl);
        if (codeIdx < 0) return false;

        const setRangeText = (nodes, startIdx, endIdx, targetText) => {
            let changed = false;
            let assigned = false;
            for (let i = startIdx; i < endIdx; i++) {
                const n = nodes[i];
                if (n.nodeType !== Node.TEXT_NODE) continue;
                const val = assigned ? "" : targetText;
                assigned = true;
                changed = replaceTextNode(n, val) || changed;
            }
            return changed;
        };

        setRangeText(childNodes, 0, codeIdx, prefixTarget);
        setRangeText(childNodes, codeIdx + 1, childNodes.length, " 启动.");
        return 'skip_children';
    }

    let _swarmProtocolChecked = false;
    let _isPluginProtocol = false;
    let _swarmBoardConfirmed = false;

    function isSwarmBoardDocument() {
        if (_swarmBoardConfirmed) return true;
        if (_swarmProtocolChecked && !_isPluginProtocol) return false;
        try {
            if (!_swarmProtocolChecked) {
                _swarmProtocolChecked = true;
                _isPluginProtocol = globalThis.location?.protocol === 'plugin:';
            }
            if (!_isPluginProtocol) return false;
            const hit = Boolean(
                document.getElementById('board')?.getAttribute('data-testid') === 'swarm-board' ||
                document.getElementById('empty')?.getAttribute('data-testid') === 'swarm-empty-state' ||
                document.getElementById('loading')?.getAttribute('data-testid') === 'swarm-loading' ||
                (document.getElementById('tabbtn-feed') && document.getElementById('f-agent'))
            );
            if (hit) _swarmBoardConfirmed = true;
            return hit;
        } catch (e) {
            return false;
        }
    }

    function formatSwarmDuration(raw) {
        if (!raw) return raw;
        return String(raw)
            .replace(/(\\d+)\\s*d\\b/g, '$1 天')
            .replace(/(\\d+)\\s*h\\b/g, '$1 小时')
            .replace(/(\\d+)\\s*m\\b/g, '$1 分钟')
            .replace(/(\\d+)\\s*s\\b/g, '$1 秒')
            .replace(/\\s+/g, ' ')
            .trim();
    }

    function translateSwarmBoardOverviewNotice(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        if (element.id !== 'ov-notice' && element.getAttribute?.('data-testid') !== 'swarm-overview-notice') return false;
        const rawText = getBoundedTextContent(element, 12, 320);
        if (!rawText) return false;
        const normalized = norm(rawText);
        if (!/^The\\s+narrator\\s+\\([^)]+\\)\\s+was\\s+stopped\\.\\s+Ask\\s+the\\s+coordinator\\s+to\\s+add\\s+a\\s+new\\s+one\\s+\\([^)]+\\)\\.?$/i.test(normalized)) {
            return false;
        }
        const directChildren = Array.from(element.children || []);
        if (directChildren.length !== 2 ||
            directChildren[0].tagName?.toUpperCase() !== 'B' ||
            directChildren[1].tagName?.toUpperCase() !== 'CODE') {
            return false;
        }
        const childNodes = Array.from(element.childNodes || []);
        const bIdx = childNodes.indexOf(directChildren[0]);
        const codeIdx = childNodes.indexOf(directChildren[1]);
        if (bIdx < 0 || codeIdx <= bIdx) return false;

        const setRangeText = (nodes, startIdx, endIdx, targetText) => {
            let changed = false;
            let assigned = false;
            for (let i = startIdx; i < endIdx; i++) {
                const n = nodes[i];
                if (n.nodeType !== Node.TEXT_NODE) continue;
                const val = assigned ? "" : targetText;
                assigned = true;
                changed = replaceTextNode(n, val) || changed;
            }
            return changed;
        };

        setRangeText(childNodes, 0, bIdx, "叙事者 (");
        setRangeText(childNodes, bIdx + 1, codeIdx, ") 已停止. 请让协调者添加新叙事者 (");
        setRangeText(childNodes, codeIdx + 1, childNodes.length, ").");
        return 'skip_children';
    }

    function translateSwarmBoardContainers(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        const emptyRes = translateSwarmBoardEmptyBody(element);
        if (emptyRes) return emptyRes;
        const noticeRes = translateSwarmBoardOverviewNotice(element);
        if (noticeRes) return noticeRes;
        return false;
    }

    function translateSwarmOverviewReason(reason) {
        if (!reason) return reason;
        const r = norm(reason);
        if (/^view\\.html\\s+is\\s+over\\s+64\\s+KB$/i.test(r)) return "view.html 超过 64 KB";
        if (/^no\\s+view\\.html\\s+yet$/i.test(r)) return "尚无 view.html";
        if (/^loading\\s+the\\s+narrator\\s+view$/i.test(r)) return "正在加载叙事者视图";
        const failMatch = r.match(/^the\\s+narrator['’]s\\s+view\\s+failed\\s+\\((.+)\\)$/i);
        if (failMatch) return "叙事者视图加载失败 (" + failMatch[1] + ")";
        return reason;
    }

    function getSwarmBoardUiTranslation(nodeOrEl, valNorm, originalVal, isAttr, attrName = '') {
        if (!valNorm) return null;
        if (isAttr) {
            const el = nodeOrEl;
            if (!el || el.nodeType !== Node.ELEMENT_NODE) return null;
            const elId = el.id || '';
            if (elId === 'swarm-title') return null;

            if (attrName === 'placeholder' || attrName === 'aria-placeholder' || attrName === 'data-placeholder') {
                if (elId === 'f-search' && valNorm === 'Search') return "搜索";
                if (el.classList?.contains('o2-msin') && valNorm === 'Search members') return "搜索成员";
                return null;
            }

            if (elId === 'f-search' && valNorm === 'Search posts') return "搜索消息";
            if (el.classList?.contains('o2-msin') && valNorm === 'Search members') return "搜索成员";
            if (elId === 'live') {
                if (valNorm === 'Updates automatically') return "自动更新";
                if (valNorm === 'Lost contact with the swarm sidecar; retrying') return "与蜂群 Sidecar 失去连接; 正在重试";
                return null;
            }
            if (el.classList?.contains('tabs') && attrName === 'aria-label' && valNorm === 'Swarm views') return "蜂群视图";
            if (elId === 'f-toggle') {
                if (valNorm === 'Filters') return "筛选";
                if (valNorm === 'Filters (active)') return "筛选 (已启用)";
                return null;
            }
            if (elId === 'channel-tabs' && attrName === 'aria-label' && valNorm === 'Channels') return "频道";
            if (el.classList?.contains('channel-tab') && attrName === 'title') {
                if (valNorm === 'Posts in every channel') return "所有频道中的消息";
                if (valNorm === 'main: the whole swarm reads it') return "main: 整个蜂群都会读取的频道";
                if (/\\n(?:created by |archived$)/i.test(originalVal)) {
                    const nextTip = originalVal
                        .replace(/\\ncreated by ([^\\n]+)/i, "\\n创建者: $1")
                        .replace(/\\narchived$/i, "\\n已归档");
                    return nextTip !== originalVal ? nextTip : null;
                }
                return null;
            }
            if (elId === 'f-agent') {
                if (valNorm === 'Filter by poster') return "按发送者筛选";
                if (valNorm === 'Show posts by one member') return "仅显示某位成员发送的消息";
                return null;
            }
            if (elId === 'f-mention') {
                if (valNorm === 'Filter by recipient') return "按提及对象筛选";
                if (valNorm === 'Show posts that call on one member') return "仅显示提及某位成员的消息";
                return null;
            }
            if (elId === 'f-channel') {
                if (valNorm === 'Filter by channel') return "按频道筛选";
                if (valNorm === 'Show posts in one channel') return "仅显示某个频道中的消息";
                return null;
            }
            if (el.classList?.contains('switch') && attrName === 'title') {
                if (valNorm === 'Keep the newest post in view') return "保持最新消息在视图中";
                if (valNorm === 'Hide killed and inactive members from the graph') return "在关系图中隐藏已终止和非活跃成员";
                if (valNorm === 'Draw @all as an edge to every member') return "将 @all 绘制为指向每位成员的连线";
                return null;
            }
            if (elId === 'agents' && attrName === 'aria-label' && valNorm === "Show or hide each member's posts") {
                return "显示或隐藏每位成员的消息";
            }
            if (el.classList?.contains('chip') && attrName === 'title') {
                const lines = String(originalVal || '').split('\\n');
                if (lines.length === 2 && /^(?:Hidden from the board; click to show|Click to hide from the board)$/i.test(lines[1].trim())) {
                    const m1 = lines[0].match(/^(.+?)(\\s+\\(you\\))?\\s+·\\s+([^·]+?)(?:\\s+·\\s+([^·]+?))?\\s+·\\s+(Active|Waiting|Killed)\\s+·\\s+(\\d+)\\s+posts?$/i);
                    if (m1) {
                        const roleMap = { coordinator: "协调者", worker: "工作节点", narrator: "叙事者", monitor: "监控员" };
                        const statusMap = { active: "活跃", waiting: "等待中", killed: "已终止" };
                        const roleVal = roleMap[m1[3].trim().toLowerCase()] || m1[3].trim();
                        const statusVal = statusMap[m1[5].toLowerCase()] || m1[5];
                        const line2 = /^Hidden/i.test(lines[1].trim()) ? "已从消息板隐藏; 点击显示" : "点击从消息板隐藏";
                        return m1[1] + (m1[2] ? " (你)" : "") + " · " + roleVal + (m1[4] ? " · " + m1[4] : "") + " · " + statusVal + " · " + m1[6] + " 条消息\\n" + line2;
                    }
                }
                return null;
            }
            if (el.classList?.contains('msg-channel') && attrName === 'title') {
                const chMatch = valNorm.match(/^Posted\\s+in\\s+(#\\S+);\\s+click\\s+to\\s+show\\s+only\\s+(#\\S+)$/i);
                if (chMatch) return "发布于 " + chMatch[1] + "; 点击仅显示 " + chMatch[2];
                return null;
            }
            if (el.classList?.contains('msg-author') && attrName === 'title' && valNorm === 'Not on the roster') {
                return "不在成员名单中";
            }
            if (el.classList?.contains('btn-group') && attrName === 'aria-label' && valNorm === 'Replay') return "回放";
            if (el.classList?.contains('segmented') && attrName === 'aria-label' && valNorm === 'File') return "文件";
            if (elId === 'replay-start' && valNorm === 'Jump to start') return "跳至开头";
            if (elId === 'replay-back') {
                if (valNorm === 'Previous post (←)') return "上一条消息 (←)";
                if (valNorm === 'Previous post') return "上一条消息";
                return null;
            }
            if (elId === 'replay-play') {
                if (valNorm === 'Play / pause replay (space)') return "播放 / 暂停回放 (空格)";
                if (valNorm === 'Play replay') return "播放回放";
                if (valNorm === 'Pause replay') return "暂停回放";
                return null;
            }
            if (elId === 'replay-fwd') {
                if (valNorm === 'Next post (→)') return "下一条消息 (→)";
                if (valNorm === 'Next post') return "下一条消息";
                return null;
            }
            if (elId === 'replay-slider') {
                if (valNorm === 'Replay position') return "回放进度";
                if (valNorm === 'Scrub through board posts') return "拖动查看消息板历史";
                return null;
            }
            if (elId === 'replay-live' && valNorm === 'Show everything and follow live') return "显示全部并实时跟随";
            if (elId === 'replay-timing' && valNorm === 'Replay pacing') return "回放节奏";
            if (elId === 'replay-speed' && valNorm === 'Replay speed') return "回放速度";
            if (elId === 'graph' && attrName === 'aria-label' && valNorm === 'Who @mentions whom') return "成员 @提及 关系图";
            if (elId === 'raw-copy' && valNorm === 'Copy to clipboard') return "复制到剪贴板";
            if (elId === 'ov-system' && attrName === 'aria-label' && valNorm === 'System alerts') return "系统提醒";
            if (el.getAttribute?.('data-testid') === 'swarm-overview-badge' && attrName === 'title') {
                if (valNorm === 'The narrator is updating the overview') return "叙事者正在更新概览";
                if (valNorm === 'The narrator is waiting for new board posts') return "叙事者正在等待消息板的新消息";
                if (valNorm === 'The narrator was killed; the overview no longer updates') return "叙事者已停止; 概览将不再更新";
                const failTip = valNorm.match(/^The\\s+narrator['’]s\\s+last\\s+step\\s+failed:\\s*(.+)$/i);
                if (failTip) return "叙事者上一步失败: " + failTip[1];
                return null;
            }
            if (el.getAttribute?.('data-testid') === 'swarm-overview-stale' && attrName === 'title') {
                const staleMatch = valNorm.match(/^(\\d+)\\s+posts?\\s+since\\s+the\\s+view\\s+was\\s+updated$/i);
                if (staleMatch) return "自上次视图更新以来已有 " + staleMatch[1] + " 条新消息";
                return null;
            }
            if (el.getAttribute?.('data-testid') === 'swarm-overview-freshness' && attrName === 'title') {
                const freshTip = valNorm.match(/^Narrator\\s+read\\s+up\\s+to\\s+(#\\d+)\\s+of\\s+(\\d+)$/i);
                if (freshTip) return "叙事者已读至 " + freshTip[1] + " / " + freshTip[2];
                return null;
            }
            if (el.classList?.contains('ov-iframe') && attrName === 'title' && valNorm === 'Narrator view (AI-generated)') {
                return "叙事者视图 (AI 生成)";
            }
            if (el.classList?.contains('o2-rexp') && valNorm === 'Open full timeline') return "打开完整时间线";
            if (el.classList?.contains('o2-rswipe') && valNorm === 'Compare then and now') return "对比当时与当前";
            if (el.classList?.contains('o2-rscrub') && valNorm === 'Scrub through progress') return "拖动查看进度";
            if (el.classList?.contains('o2-tprog') && attrName === 'title') {
                const pTip = valNorm.match(/^(.+?)\\s+done$/i);
                if (pTip) return pTip[1] + " 已完成";
                return null;
            }
            if (el.classList?.contains('o2-crew') && attrName === 'aria-label' && valNorm === 'Filter by worker') return "按成员筛选";
            if (el.classList?.contains('o2-m') && el.classList?.contains('all') && attrName === 'title' && valNorm === 'All workers') return "全部成员";
            if (el.getAttribute?.('data-testid') === 'swarm-member-owner' && attrName === 'title') {
                const runMatch = valNorm.match(/^Runs\\s+on\\s+(.+)$/i);
                if (runMatch) return "运行于 " + runMatch[1];
                return null;
            }
            if (el.classList?.contains('o2-tv') && attrName === 'aria-label' && valNorm === 'Progress') return "进度";
            if (el.classList?.contains('o2-tvx') && attrName === 'aria-label' && valNorm === 'Close') return "关闭";
            if (el.classList?.contains('o2-tvnav') && attrName === 'aria-label') {
                if (valNorm === 'Previous') return "上一帧";
                if (valNorm === 'Next') return "下一帧";
                return null;
            }
            if (el.classList?.contains('o2-tvstrip') && attrName === 'aria-label' && valNorm === 'Frames') return "帧列表";
            return null;
        }

        const textNode = nodeOrEl;
        const parent = textNode ? textNode.parentElement : null;
        if (!parent) return null;
        const pTag = parent.tagName ? parent.tagName.toUpperCase() : '';
        const pcl = parent.classList;
        const pid = parent.id || '';
        const pRole = parent.getAttribute?.('role') || '';
        const pTestId = parent.getAttribute?.('data-testid') || '';

        if (pcl?.contains('o2-thn') || pcl?.contains('o2-who')) return null;

        if (pid === 'swarm-title') {
            return valNorm === 'Untitled swarm' ? "未命名蜂群" : null;
        }
        if (pcl?.contains('loading-caption') || pid === 'empty-title' || pcl?.contains('empty-hint')) {
            if (/^Looking\\s+for\\s+this\\s+conversation['’]s\\s+swarm(?:…|\\.\\.\\.)$/i.test(valNorm)) return "正在查找当前会话的蜂群协作...";
            if (valNorm === 'No swarm in this conversation') return "当前会话中暂无蜂群协作";
            if (valNorm === 'Watching for a swarm') return "正在监听蜂群动态";
            return null;
        }
        if (pid === 'live-label' || pid === 'replay-live') {
            if (valNorm === 'Live') return "实时";
            if (valNorm === 'Reconnecting') return "重连中";
            return null;
        }
        if (pRole === 'tab' && pcl?.contains('tab')) {
            if (valNorm === 'Overview') return "概览";
            if (valNorm === 'Board') return "消息板";
            if (valNorm === 'Members') return "成员";
            if (valNorm === 'Graph') return "关系图";
            if (valNorm === 'Raw') return "原始数据";
            return null;
        }
        if (pcl?.contains('channel-tab') && valNorm === 'All') {
            return "全部";
        }
        if (pTag === 'OPTION') {
            const selectId = parent.parentElement?.id || '';
            if (selectId === 'f-agent') {
                if (valNorm === 'From anyone') return "来自任何人";
                const fromMatch = valNorm.match(/^From\\s+(.+)$/i);
                if (fromMatch) return "来自 " + fromMatch[1];
                return null;
            }
            if (selectId === 'f-mention') {
                if (valNorm === 'To anyone') return "提及任何人";
                if (valNorm === 'To no one') return "未提及任何人";
                if (valNorm === 'To @all') return "提及 @all";
                const toMatch = valNorm.match(/^To\\s+(.+)$/i);
                if (toMatch) return "提及 " + toMatch[1];
                return null;
            }
            if (selectId === 'f-channel') {
                if (valNorm === 'All channels') return "全部频道";
                const arcMatch = valNorm.match(/^(#.+?)\\s+\\(archived\\)$/i);
                if (arcMatch) return arcMatch[1] + " (已归档)";
                return null;
            }
            if (selectId === 'replay-timing') {
                if (valNorm === 'Even pacing') return "匀速节奏";
                if (valNorm === 'Real-time gaps') return "真实时间间隔";
                return null;
            }
            return null;
        }
        if (parent.closest?.('label.switch')) {
            if (valNorm === 'Follow') return "跟随";
            if (valNorm === 'Hide inactive') return "隐藏非活跃";
            if (valNorm === 'Expand @all') return "展开 @all";
            return null;
        }
        if (pcl?.contains('chip-name') && parent.closest?.('#agents')) {
            const youMatch = valNorm.match(/^(.+)\\s+\\(you\\)$/i);
            if (youMatch) return youMatch[1] + " (你)";
            return null;
        }
        if (pid === 'jump-latest' && valNorm === 'Latest') return "最新消息";
        if (pcl?.contains('divider') && pTestId === 'swarm-unread-divider' && valNorm === 'New') return "新消息";
        if (pcl?.contains('msg-more')) {
            if (valNorm === 'Show more') return "显示更多";
            if (valNorm === 'Show less') return "显示更少";
            return null;
        }
        if (pcl?.contains('msg-note') && valNorm === 'not on roster') return "不在成员名单中";
        if (parent.closest?.('.feed-empty')) {
            if (valNorm === 'No posts match') return "没有匹配的消息";
            if (valNorm === 'Try a different search or member filter.') return "请尝试其他搜索关键词或成员筛选条件.";
            if (valNorm === 'Clear filters') return "清除筛选";
            if (valNorm === 'No posts yet') return "暂无消息";
            if (valNorm === 'Posts to the swarm board will appear here as members talk.') return "成员在蜂群消息板中发言后，消息将显示在这里.";
            return null;
        }
        if (pcl?.contains('legend-item')) {
            if (valNorm === '@mention, width = count') return "@提及，线宽 = 次数";
            if (valNorm === 'via @all') return "通过 @all";
            if (valNorm === 'posted with no mention') return "已发言但未提及他人";
            if (valNorm === '@all posts, drawn by Expand @all') return "@all 消息，启用“展开 @all”时绘制";
            return null;
        }
        if (pTag === 'B' && parent.parentElement?.id === 'replay-label') {
            const postCountMatch = valNorm.match(/^(\\d+)\\s+posts?$/i);
            if (postCountMatch) return postCountMatch[1] + " 条消息";
            return null;
        }
        if (pid === 'replay-label') {
            const overMatch = valNorm.match(/^over\\s+(.+)$/i);
            if (overMatch) return "共耗时 " + formatSwarmDuration(overMatch[1]);
            const ofMatch = valNorm.match(/^of\\s+(\\d+)(?:\\s+·\\s+(#\\d+)\\s+at\\s+(.+?)\\s+\\(\\+([^)]+)\\))?$/i);
            if (ofMatch) {
                return "/ " + ofMatch[1] + (ofMatch[2] ? " · " + ofMatch[2] + " 于 " + ofMatch[3] + " (+" + formatSwarmDuration(ofMatch[4]) + ")" : "");
            }
            return null;
        }
        if (pid === 'raw-copy-label') {
            if (valNorm === 'Copy') return "复制";
            if (valNorm === 'Copied') return "已复制";
            if (valNorm === 'Copy failed') return "复制失败";
            return null;
        }
        if (pcl?.contains('size') && parent.parentElement?.id === 'raw-meta') {
            const sizeMatch = valNorm.match(/^·\\s*(\\d+(?:\\.\\d+)?\\s*(?:B|KB|MB))(?:\\s*·\\s*(\\d+)\\s+lines?)?$/i);
            if (sizeMatch) return "· " + sizeMatch[1] + (sizeMatch[2] ? " · " + sizeMatch[2] + " 行" : "");
            return null;
        }
        if (pTestId === 'swarm-overview-badge') {
            if (valNorm === 'updating') return "更新中";
            if (valNorm === 'watching') return "监听中";
            if (valNorm === 'stopped') return "已停止";
            if (valNorm === 'paused: quota') return "已暂停: 配额不足";
            if (valNorm === 'paused: error') return "已暂停: 出错";
            return null;
        }
        if (pTestId === 'swarm-overview-stale' && valNorm === 'stale') return "已过期";
        if (pTestId === 'swarm-overview-freshness') {
            const fMatch = valNorm.match(/^read\\s+(#\\d+)(?:\\s*·\\s*updated\\s+(.+)\\s+ago)?$/i);
            if (fMatch) {
                return "已读至 " + fMatch[1] + (fMatch[2] ? " · " + formatSwarmDuration(fMatch[2]) + "前更新" : "");
            }
            return null;
        }
        if (pTag === 'B' && parent.parentElement?.classList?.contains('ov-sys-text') && valNorm === 'system:') {
            return "系统:";
        }
        if (parent.closest?.('.ov-sys') && pTag === 'BUTTON' && valNorm === 'Open') {
            return "打开";
        }
        if (pid === 'ov-notice' || pTestId === 'swarm-overview-notice') {
            if (valNorm === 'No narrator in this swarm. Ask the coordinator to add one.') return "当前蜂群中暂无叙事者. 请让协调者添加一位.";
            if (/^The\\s+narrator['’]s\\s+view\\.json\\s+is\\s+over\\s+64\\s+KB,\\s+so\\s+it\\s+isn['’]t\\s+shown\\.?$/i.test(valNorm)) {
                return "叙事者的 view.json 超过 64 KB，因此未予显示.";
            }
            if (/^The\\s+narrator['’]s\\s+view\\.json\\s+isn['’]t\\s+valid\\s+JSON\\s+yet\\.?$/i.test(valNorm)) {
                return "叙事者的 view.json 尚不是有效的 JSON.";
            }
            if (/^The\\s+narrator\\s+hasn['’]t\\s+published\\s+an\\s+overview\\s+yet\\.?$/i.test(valNorm)) {
                return "叙事者尚未发布概览.";
            }
            if (valNorm === 'Showing the last good view.json; the current file is over 64 KB.') {
                return "正在显示上一次有效的 view.json; 当前文件超过 64 KB.";
            }
            if (valNorm === 'Showing the last good view.json; the current file is not valid JSON.') {
                return "正在显示上一次有效的 view.json; 当前文件不是有效的 JSON.";
            }
            return null;
        }
        if (pcl?.contains('ov-label-text')) {
            const ovMatch = valNorm.match(/^overview\\s*·\\s*from\\s+the\\s+narrator['’]s\\s+notes(?:\\s*·\\s*(.+))?$/i);
            if (ovMatch) {
                return "概览 · 来自叙事者笔记" + (ovMatch[1] ? " · " + translateSwarmOverviewReason(ovMatch[1]) : "");
            }
            if (/^narrator['’]s\\s+page\\s*·\\s*AI-generated$/i.test(valNorm)) return "叙事者页面 · AI 生成";
            return null;
        }
        if (pid === 'ov-mode') {
            if (/^Narrator['’]s\\s+page$/i.test(valNorm)) return "叙事者页面";
            if (/^Retry\\s+narrator['’]s\\s+page$/i.test(valNorm)) return "重试叙事者页面";
            if (valNorm === 'Overview') return "概览";
            return null;
        }
        if (pid === 'ov-open-coord' && valNorm === 'Open coordinator chat') return "打开协调者聊天";
        if (parent.closest?.('.ov-hint') && valNorm === 'Want this view different? Tell the coordinator.') {
            return "想要调整此视图? 请告知协调者.";
        }
        if (pid === 'ov-ack' && /^Last\\s+change:/i.test(valNorm)) {
            return originalVal.replace(/^(\\s*)Last\\s+change:\\s*/i, '$1上次调整: ');
        }
        if (pTestId === 'swarm-source') {
            const rmMatch = valNorm.match(/^(.+?)\\s*·\\s*(\\d+)\\s+machines?$/i);
            if (rmMatch) return (rmMatch[1] === 'Remote' ? "远程" : rmMatch[1]) + " · " + rmMatch[2] + " 台设备";
            const stMatch = valNorm.match(/^(.+?)\\s*·\\s*(reconnecting|connecting|unavailable)$/i);
            if (stMatch) {
                const stMap = { reconnecting: "重连中", connecting: "连接中", unavailable: "不可用" };
                return (stMatch[1] === 'Remote' ? "远程" : stMatch[1]) + " · " + (stMap[stMatch[2].toLowerCase()] || stMatch[2]);
            }
            return null;
        }
        if (parent.closest?.('.o2-onb')) {
            if (valNorm === 'Your swarm is starting') return "蜂群正在启动";
            if (valNorm === 'One goal') return "同一目标";
            if (valNorm === 'The coordinator splits it into tasks.') return "协调者将其拆分为多个任务.";
            if (valNorm === 'Many workers') return "多位成员";
            if (valNorm === 'Each takes a task, and they run in parallel.') return "各自领取任务并并行推进.";
            if (valNorm === 'One board') return "同一消息板";
            if (valNorm === 'Updates land here. You step in only when asked.') return "进展统一汇总于此. 仅在需要时由您介入.";
            if (valNorm === 'Waiting for the first update') return "正在等待首条进展更新";
            return null;
        }
        if (pcl?.contains('o2-glbl') && valNorm === 'Goal') return "目标";
        if (pTag === 'B' && parent.parentElement?.classList?.contains('o2-runh') && valNorm === 'Running') return "进行中";
        if (pcl?.contains('o2-h')) {
            if (valNorm === 'The team') return "团队成员";
            if (valNorm === 'Threads') return "工作线程";
            if (valNorm === 'Blocked') return "已阻塞";
            if (valNorm === 'Running') return "进行中";
            if (valNorm === 'Planned next') return "后续计划";
            return null;
        }
        if (pcl?.contains('o2-none')) {
            if (valNorm === 'Nothing blocked') return "暂无阻塞项";
            if (valNorm === 'Nothing running') return "暂无进行中任务";
            if (valNorm === 'Nothing planned') return "暂无后续计划";
            return null;
        }
        if (pcl?.contains('o2-more')) {
            const moreMatch = valNorm.match(/^\\+(\\d+)\\s+more$/i);
            if (moreMatch) return "另外 " + moreMatch[1] + " 项";
            return null;
        }
        if (pTag === 'B' && parent.parentElement?.classList?.contains('o2-progt')) {
            const bMatch = valNorm.match(/^(\\d+)\\s+of\\s+(\\d+)$/i);
            if (bMatch) return bMatch[1] + " / " + bMatch[2];
            return null;
        }
        if (pcl?.contains('o2-progt') && /^tasks\\s+done$/i.test(valNorm)) return "项任务已完成";
        if (pcl?.contains('o2-pchip')) {
            let pm = valNorm.match(/^(\\d+)\\s+needs?\\s+you$/i);
            if (pm) return pm[1] + " 项待您确认";
            pm = valNorm.match(/^(\\d+)\\s+blocked$/i);
            if (pm) return pm[1] + " 项阻塞";
            pm = valNorm.match(/^(\\d+)\\s+threads?\\s+open$/i);
            if (pm) return pm[1] + " 个线程进行中";
            pm = valNorm.match(/^(\\d+)\\s+active$/i);
            if (pm) return pm[1] + " 项活跃";
            return null;
        }
        if (pcl?.contains('o2-doneempty') && valNorm === 'No tasks completed yet.') return "暂未完成任何任务.";
        if (pcl?.contains('o2-qhdr')) {
            const qm = valNorm.match(/^Up\\s+next\\s*·\\s*(\\d+)$/i);
            if (qm) return "接下来 · " + qm[1];
            return null;
        }
        if (pcl?.contains('o2-tprog') && valNorm === 'In review') return "审核中";
        if (pTag === 'B' && parent.parentElement?.classList?.contains('o2-tht')) {
            const o2tHost = parent.closest?.('[data-o2t]');
            const o2tId = o2tHost ? (o2tHost.getAttribute('data-o2t') || '') : '';
            if (o2tId === 't-asks' || o2tId === 't-other') {
                if (valNorm === 'Needs you') return "需要您确认";
                if (valNorm === 'Tasks') return "任务";
                if (valNorm === 'Other') return "其他";
            }
            return null;
        }
        if (pTag === 'EM' && parent.parentElement?.classList?.contains('o2-tht')) {
            if (valNorm === 'Needs you') return "需要您确认";
            if (valNorm === 'Blocked') return "已阻塞";
            if (valNorm === 'Moving') return "推进中";
            if (valNorm === 'Not started') return "未开始";
            if (valNorm === 'Done') return "已完成";
            return null;
        }
        if (pTag === 'SPAN' && parent.parentElement?.classList?.contains('o2-thn') && valNorm === 'Now') return "当前";
        if (pcl?.contains('o2-btn')) {
            if (valNorm === 'Reply') return "回复";
            if (valNorm === 'Open') return "打开";
            return null;
        }
        if (pcl?.contains('o2-rmeta') || pcl?.contains('o2-tvmeta')) {
            const rMatch = valNorm.match(/^(\\d+)\\s+of\\s+(\\d+)\\s+tasks?\\s+done$/i);
            if (rMatch) return rMatch[1] + " / " + rMatch[2] + " 项任务已完成";
            return null;
        }
        if (pcl?.contains('o2-rcmp')) {
            if (valNorm === 'Compare with now') return "与当前对比";
            if (valNorm === 'Hide compare') return "隐藏对比";
            return null;
        }
        if (pcl?.contains('o2-rtag') || pcl?.contains('o2-tvpos')) {
            if (valNorm === 'Now') return "当前";
            const npMatch = valNorm.match(/^Now\\s*·\\s*(.+)$/i);
            if (npMatch) return "当前 · " + npMatch[1];
            return null;
        }
        if (pTag === 'B' && parent.parentElement?.classList?.contains('o2-tvh') && valNorm === 'Progress') return "进度";
        if (parent.closest?.('.o2-m.all') && valNorm === 'All') return "全部";
        if (pTag === 'B' && parent.parentElement?.classList?.contains('o2-lb') && valNorm === 'Coordinator') return "协调者";
        if (pcl?.contains('o2-mstat')) {
            if (valNorm === 'Coordinator · Working') return "协调者 · 工作中";
            if (valNorm === 'Coordinator') return "协调者";
            if (valNorm === 'Working') return "工作中";
            if (valNorm === 'Needs you') return "需要您确认";
            if (valNorm === 'Retired') return "已退役";
            return null;
        }
        if (pcl?.contains('o2-mts')) {
            const pMatch = valNorm.match(/^(.+?·\\s*)?(\\d+)\\s+posts?$/i);
            if (pMatch) return (pMatch[1] || '') + pMatch[2] + " 条消息";
            return null;
        }
        if (pTestId === 'swarm-member-seen') {
            if (valNorm === 'seen just now') return "刚刚在线";
            const lsMatch = valNorm.match(/^last\\s+seen\\s+(.+)\\s+ago$/i);
            if (lsMatch) return "上次在线: " + formatSwarmDuration(lsMatch[1]) + "前";
            return null;
        }
        if (pTestId === 'swarm-member-channels' && valNorm === 'all channels') return "全部频道";
        if (pcl?.contains('o2-mnow') && valNorm === 'No posts yet') return "暂无消息";
        if (pTag === 'SPAN' && parent.parentElement?.classList?.contains('o2-msec')) {
            if (valNorm === 'Active') return "活跃中";
            if (valNorm === 'Team') return "团队";
            if (valNorm === 'Standing by') return "待命";
            return null;
        }
        if (pTag === 'SPAN' && parent.parentElement?.classList?.contains('o2-mret') && valNorm === 'Retired') return "已退役";
        if (pid === 'toast') {
            if (valNorm === "That link isn't allowed here.") return "此处不允许打开该链接.";
            if (valNorm === 'Opening files needs the app.') return "需要通过应用打开文件.";
            if (valNorm === 'Click a link in the view to open it.') return "请点击视图中的链接以打开.";
            const cpMatch = valNorm.match(/^Copied\\s+"([^"]+)"\\.\\s+Paste\\s+it\\s+in\\s+the\\s+chat\\.$/i);
            if (cpMatch) return '已复制 "' + cpMatch[1] + '". 请在聊天中粘贴.';
            const tpMatch = valNorm.match(/^Type\\s+"([^"]+)"\\s+in\\s+the\\s+chat\\.$/i);
            if (tpMatch) return '请在聊天中输入 "' + tpMatch[1] + '".';
            const ocMatch = valNorm.match(/^Opening\\s+(.+?)['’]s\\s+conversation\\s+needs\\s+the\\s+app\\.$/i);
            if (ocMatch) return "需要通过应用打开 " + ocMatch[1] + " 的会话.";
            const rmRunMatch = valNorm.match(/^(.+?)\\s+runs\\s+on\\s+(.+?);\\s+open\\s+it\\s+there\\.$/i);
            if (rmRunMatch) return rmRunMatch[1] + " 运行在 " + rmRunMatch[2] + " 上; 请在对应设备上打开.";
            return null;
        }
        return null;
    }

    function translateSwarmBoardElementAttributes(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
        for (const attr of ['placeholder', 'aria-placeholder', 'data-placeholder', 'title', 'aria-label', 'data-tooltip']) {
            const v = el.getAttribute(attr);
            if (!v) continue;
            const target = getSwarmBoardUiTranslation(el, norm(v), v, true, attr);
            if (target && target !== v) {
                el.setAttribute(attr, target);
            }
        }
    }

    function translateSidePaneControlBanner(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        if (isInBlockedZone(element) || isProseOrAgentMessage(element)) return false;
        const rawText = getBoundedTextContent(element, 12, 180);
        if (!rawText) return false;
        const normalized = norm(rawText);
        const match = normalized.match(/^Stream\\s+and\\s+control\\s+(.+?)\\s+directly\\s+in\\s+the\\s+side\\s+pane(\\.?)$/i);
        if (!match || match[1].length > 80 || /[。，？！?!]|\\.\\s/.test(match[1])) return false;
        const suffix = match[2] ? "." : "";

        const directChildren = Array.from(element.children || []);
        if (directChildren.length === 0) {
            const textNodes = collectTextNodes(element);
            if (textNodes.length < 2) return false;
            let changed = replaceTextNode(textNodes[0], "直接在侧边面板中实时查看并控制 " + match[1] + suffix);
            for (let i = 1; i < textNodes.length; i++) {
                changed = replaceTextNode(textNodes[i], '') || changed;
            }
            return changed ? 'skip_children' : false;
        }
        if (directChildren.length === 1) {
            const childEl = directChildren[0];
            const childTag = childEl.tagName?.toUpperCase();
            if (childTag !== 'SPAN' && childTag !== 'STRONG' && childTag !== 'B' && childTag !== 'CODE') return false;
            const childText = norm(getBoundedTextContent(childEl, 6, 80) || '');
            if (!childText || childText.length > 80) return false;
            const childNodes = Array.from(element.childNodes || []);
            const elIdx = childNodes.indexOf(childEl);
            if (elIdx < 0) return false;
            const beforeText = norm(childNodes.slice(0, elIdx).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.nodeValue || '').join(''));
            const afterText = norm(childNodes.slice(elIdx + 1).filter(n => n.nodeType === Node.TEXT_NODE).map(n => n.nodeValue || '').join(''));
            if (!/^Stream\\s+and\\s+control$/i.test(beforeText)) return false;
            if (!/^directly\\s+in\\s+the\\s+side\\s+pane\\.?$/i.test(afterText)) return false;
            const dotSuffix = /\\.$/.test(afterText) ? "." : suffix;
            const setRangeText = (nodes, startIdx, endIdx, targetText) => {
                let changed = false;
                let assigned = false;
                for (let i = startIdx; i < endIdx; i++) {
                    const n = nodes[i];
                    if (n.nodeType !== Node.TEXT_NODE) continue;
                    const val = assigned ? "" : targetText;
                    assigned = true;
                    changed = replaceTextNode(n, val) || changed;
                }
                return changed;
            };
            let changed = false;
            changed = setRangeText(childNodes, 0, elIdx, "直接在侧边面板中实时查看并控制 ") || changed;
            changed = setRangeText(childNodes, elIdx + 1, childNodes.length, dotSuffix) || changed;
            return changed ? 'skip_children' : false;
        }
        return false;
    }

    function translateSpecialContainers(element, knownBlockedState = -1) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE) return false;
        if (!element.childNodes || element.childNodes.length === 0) return false;
        if (element.children && element.children.length > 8) return false;

        if ((!element.children || element.children.length === 0) && element.childNodes.length === 1) {
            const firstChild = element.firstChild;
            if (!firstChild || firstChild.nodeType !== Node.TEXT_NODE) return false;
            const singleVal = firstChild.nodeValue || '';
            if (translatedValues.get(firstChild) === singleVal) return false;
            if (singleVal.length <= 160 && /[a-zA-Z]/.test(singleVal) && isCollapsibleActivityHeader(singleVal)) {
                markThoughtContentSibling(element);
                return 'skip_children';
            }
            if (singleVal.length <= 40 && /^(\\+)?\\s*\\d+\\s+more\\s+lines?$/i.test(singleVal.trim())) {
                return translateCompactCountLabelContainer(element);
            }
            if (singleVal.length <= 8 && element.tagName?.toUpperCase() === 'SPAN' && /^OR$/i.test(singleVal.trim())) {
                if (knownBlockedState !== 0 && isInBlockedZone(element)) return false;
                return translateBusinessSsoOrDivider(element);
            }
            if (element.getAttribute?.('data-testid') === 'agent-loading') {
                if (knownBlockedState !== 0 && isInBlockedZone(element)) return false;
                return translateAgentLoadingStatus(element);
            }
            if (singleVal.length <= 1600 && (singleVal.includes('baseline quota') || singleVal.includes('基础配额')) && /(?:baseline quota|基础配额)/i.test(singleVal)) {
                if (knownBlockedState !== 0 && isInBlockedZone(element)) return false;
                return translateBaselineQuotaNotice(element);
            }
            return false;
        }

        const testIdAttr = element.getAttribute?.("data-testid");
        if (testIdAttr === "side-question-origin") {
            for (const attr of ["title", "aria-label"]) {
                const v = element.getAttribute(attr);
                if (!v) continue;
                const transAttr = translateSideQuestionOriginAttr(v, element);
                if (transAttr && transAttr !== v) {
                    element.setAttribute(attr, transAttr);
                }
            }
            const spans = Array.from(element.children || []).filter(ch => ch.tagName?.toUpperCase() === "SPAN");
            for (const span of spans) {
                for (const child of Array.from(span.childNodes || [])) {
                    if (child.nodeType !== Node.TEXT_NODE) continue;
                    const textVal = norm(child.nodeValue || "");
                    if (!textVal) continue;
                    const trans = getSideQuestionOriginTextNodeTranslation(child, textVal);
                    if (trans) {
                        replaceTextNode(child, trans);
                    }
                }
            }
            return "skip_children";
        }

        const rawText = getBoundedTextContent(element, 36, 1600);
        if (rawText === null) return false;
        const textLength = rawText.length;
        if (textLength === 0) return false;
        const isFoldButton = textLength <= 40 && /^(\\+)?\\s*\\d+\\s+more\\s+lines?$/i.test(rawText);
        if (knownBlockedState !== 0 && isInBlockedZone(element) && !isFoldButton) return false;

        const hasAlpha = /[a-zA-Z]/.test(rawText);
        const hasDigit = /\\d/.test(rawText);
        const hasMultiChildren = element.childNodes.length > 1 || (element.children && element.children.length > 0);

        if (hasAlpha && textLength <= 160 && isCollapsibleActivityHeader(rawText)) {
            markThoughtContentSibling(element);
            return 'skip_children';
        }
        if (textLength <= 320 && (testIdAttr === 'swarm-empty-body' || element.id === 'empty-body' || (hasAlpha && /(?:Swarms\\s+started\\s+in\\s+this\\s+conversation|Open\\s+this\\s+pane\\s+from\\s+a\\s+conversation)/i.test(rawText)))) {
            const swarmEmptyRes = translateSwarmBoardEmptyBody(element);
            if (swarmEmptyRes) return swarmEmptyRes;
        }
        if (hasAlpha && textLength <= 180 && rawText.includes('side pane') && /Stream\\s+and\\s+control\\s+.+?\\s+directly\\s+in\\s+the\\s+side\\s+pane/i.test(rawText)) {
            const sidePaneRes = translateSidePaneControlBanner(element);
            if (sidePaneRes) return sidePaneRes;
        }
        let translated = false;
        const isSpan = element.tagName?.toUpperCase() === 'SPAN';

        if (textLength <= 160 && (rawText.includes('odified') || rawText.includes('修改于')) && /(?:(?:Also\\s+modified|Modified)\\s+in|修改于|也修改于)/i.test(rawText)) {
            translated = translateSettingOverrides(element) || translated;
        }
        if (isSpan && textLength <= 360 && (rawText.includes('includes') || rawText.includes('在此')) && /(?:Also includes|when working in this|在此(?:项目|工作区)中工作时还包括)/i.test(rawText)) {
            translated = translateProjectPermissionsSubtitle(element) || translated;
        }
        if (isSpan && textLength <= 320 && (rawText.includes('managed') || rawText.includes('自动化')) && /(?:is managed by the|can only be deleted by deleting that automation|自动化管理，只能通过删除该自动化来将其删除)/i.test(rawText)) {
            translated = translateManagedByAutomationNotice(element) || translated;
        }
        if (textLength <= 120 && (rawText.includes('at') || rawText.includes('around') || rawText.includes('在')) && /(?:Daily|Weekly|Monthly|每[天周月]|Mondays?|Tuesdays?|Wednesdays?|Thursdays?|Fridays?|Saturdays?|Sundays?|Weekdays|Weekends)(?:\\s+on)?(?:\\s+(?:[A-Za-z]+|星期[一二三四五六日]))?\\s*(?:around|at|在)/i.test(rawText)) {
            translated = translateAutomationScheduleContainer(element) || translated;
        }
        if (textLength <= 260 && (rawText.includes('conversations') || rawText.includes('archived') || rawText.includes('已归档')) && /(?:Search conversations with|View archived in the sidebar|使用左上角的|中查看已归档会话)/i.test(rawText)) {
            translated = translateSearchAndArchivedGuideNotice(element) || translated;
        }
        if (textLength <= 120 && (rawText.includes('Learn more') || rawText.includes('了解更多')) && /(?:Learn more about|了解更多关于)\\s+(?:Default|Full machine|Turbo mode|Custom|Inherit Global|默认|全机访问|极速模式|自定义|继承全局)/i.test(rawText)) {
            translated = translateLearnMoreAboutPresetContainer(element) || translated;
        }

        if (textLength <= 300 && (rawText.includes('archived') || rawText.includes('History') || rawText.includes('已归档') || rawText.includes('历史记录')) && /(?:archived conversations?|已归档.*(?:会话|对话)|^(?:History|历史记录)[.。]?$)/i.test(rawText.trim())) {
            translated = translateArchivedConversationNotice(element) || translated;
        }
        if (textLength <= 320 && (rawText.includes('disabled') || rawText.includes('exist') || rawText.includes('输入已禁用')) && /(?:Input disabled because|输入已禁用[，,]因为|does not exist|Create the folder in this)/i.test(rawText)) {
            translated = translateInputDisabledNotice(element) || translated;
        }
        if (textLength <= 120 && (rawText.includes('exists') || rawText.includes('已存在')) && /(?:with the same folders? exists|A similar.*exists|已存在包含相同文件夹|已存在类似)/i.test(rawText)) {
            translated = translateDuplicateProjectInlineWarning(element) || translated;
        }
        if (textLength <= 260 && (rawText.includes('already exists') || rawText.includes('已存在')) && /(?:already exists for this (?:folder|combination of folders)|已存在于此文件夹中|已存在于这些文件夹组合中)/i.test(rawText) &&
            /(?:Would you like to continue using it or make a new one\\?|您是否希望继续使用该项目)/i.test(rawText)) {
            translated = translateDuplicateProjectModalNotice(element) || translated;
        }
        if (hasDigit && textLength <= 80 && (rawText.includes('more') || rawText.includes('另外')) && /(?:Show\\s+\\d+\\s+more|显示另外\\s+\\d+\\s+个)/i.test(rawText)) {
            translated = translateShowMoreStatus(element) || translated;
        }
        if (textLength <= 1600 && (rawText.includes('baseline quota') || rawText.includes('基础配额')) && /(?:baseline quota|基础配额)/i.test(rawText)) {
            translated = translateBaselineQuotaNotice(element) || translated;
        }
        if (textLength <= 800 && (rawText.includes('weekly limit') || rawText.includes('每周配额')) && /(?:weekly limit|每周配额)/i.test(rawText)) {
            translated = translateQuotaNoticeContainer(element) || translated;
        }
        if (hasMultiChildren && textLength >= 25 && textLength <= 1400 && SKILL_PICKER_CONTAINER_REGEX.test(rawText)) {
            translated = translateSkillPickerEntry(element) || translated;
        }
        if (textLength <= 240 && (rawText.includes('Commit') || rawText.includes('提交')) &&
            /(?:\\bCommit\\b|提交)/i.test(rawText) &&
            /(?:files?\\s*changes?|个文件.*更改)/i.test(rawText) &&
            /(?:\\bto\\b|提交到)/i.test(rawText)) {
            translated = (translateCommitSummaryContainer(element) === true) || translated;
        }
        if (textLength <= 80 && (rawText.includes('Working') || rawText.includes('working') || rawText.includes('处理中') || rawText.includes('工作中')) && /(?:Working|处理中|工作中)/i.test(rawText)) {
            translated = translateAgentLoadingStatus(element) || translated;
            translated = translateWorkingStatusContainer(element) || translated;
        }
        if (textLength <= 60 && (rawText[0] === 'N' || rawText[0] === 'n') && /^(?:No\\s+automations\\s+yet|No\\s+runs\\s+yet)$/i.test(rawText.trim())) {
            translated = translateEmptyStateStatus(element) || translated;
        }
        if (textLength <= 140 && (rawText.includes('Repeat') || rawText.includes('每隔')) && /(?:Repeat every|每隔)/i.test(rawText) && /(?:hour|day|week|month|小时|天|周|月)/i.test(rawText) && /(?:on the|at|\\b(?:1st|2nd|3rd|[4-9]th|[12]\\dth|3[01]st)\\b)/i.test(rawText)) {
            translated = translateAutomationScheduleBuilderContainer(element) || translated;
        }
        if (textLength <= 120 && (hasDigit || rawText.includes('See') || rawText.includes('Show') || rawText.includes('显示') || rawText.includes('查看') || rawText.includes('Side') || rawText.includes('侧边') || rawText.includes('Listed') || rawText.includes('列出')) &&
            (hasDigit || /(?:See all|显示全部|Show\\s+(?:submitted|more)|显示(?:已提交|更多))/i.test(rawText)) &&
            /(?:\\bresults?\\b|个结果|(?:Comments?|评论)\\s*[（(]\\s*\\d+|\\btools?\\b|\\bComments?\\b|on for this conversation|(?:\\d+\\s+)?(?:Side Questions?|侧边提问)(?:\\s*[（(]\\s*\\d+|\\b)|Listed|列出了|[（(]\\s*\\d+\\s*(?:subagents?|个?\\s*子智能体)|\\baccounts\\b|个账号|See all|显示全部|See\\s+\\d+\\s+more|查看另外|Show\\s+(?:submitted|more)|显示(?:已提交|更多)|\\bmore\\s+lines?\\b|行代码)/i.test(rawText)) {
            translated = translateCompactCountLabelContainer(element) || translated;
        }
        if (textLength <= 240 && (hasDigit || /^(?:Found|Killed|已中止|Message|Error|Side)/i.test(rawText.trim())) &&
            /^(?:\\d+\\s+|Found\\s+|Killed\\s+|已中止\\s+|Messaged?\\s+|Error\\s+from\\s+|Timed\\s+\\d+|Goals?\\s+\\d+|View\\s+\\d+|Questions?\\s+\\d+|Side\\s+question\\s+|Asked\\s+\\d+)/i.test(rawText.trim())) {
            translated = translateDynamicSubagentStatusContainer(element) || translated;
        }
        if (textLength <= 600 && (rawText.includes('delete') || rawText.includes('Delete') || rawText.includes('archive') || rawText.includes('Archive') || rawText.includes('删除') || rawText.includes('归档') || rawText.includes('within it'))) {
            if (/(?:Permanently delete|\\bincluding\\b|\\bactive conversations?\\b|\\barchived conversations?\\b|永久删除|，包含)/i.test(rawText)) {
                translated = translateProjectDeleteSummary(element) || translated;
            }
            if (/(?:This will permanently delete|这将永久删除|within it)/i.test(rawText) &&
                /(?:active (?:conversations?|chats?)|archived (?:conversations?|chats?)|个活跃会话|个已归档会话|within it)/i.test(rawText)) {
                translated = translatePermanentlyDeleteNotice(element) || translated;
            }
            if (/(?:This will archive|这将归档)/i.test(rawText) &&
                /(?:conversations?|chats?|会话|within it)/i.test(rawText)) {
                translated = translateArchiveNotice(element) || translated;
            }
        }
        if (testIdAttr === 'plan-command-fyi-alert' ||
            (textLength <= 250 && rawText.includes('plan') && /(?:Type|类型|键入)\\s*\\/\\s*(?:and\\s+select|并选择)\\s*plan/i.test(rawText))) {
            translated = translatePlanCommandAlert(element) || translated;
        }
        if (textLength <= 300 && (rawText.includes('Legal Help') || rawText.includes('法律帮助')) &&
            /(?:Visit|访问)\\s*(?:Legal Help|法律帮助)/i.test(rawText) &&
            /(?:to ask for content changes for legal reasons|出于法律原因)/i.test(rawText)) {
            translated = translateLegalHelpNotice(element) || translated;
        }
        if (textLength <= 260 &&
            (rawText.includes('Workforce Identity Federation') || rawText.includes('员工身份联合')) &&
            /(?:Use this option if your administrator has provided you with a Google Cloud|如果您的管理员向您提供了 Google Cloud)/i.test(rawText)) {
            translated = translateWorkforceIdentityNotice(element) || translated;
        }
        if (textLength <= 8 && isSpan && /^OR$/i.test(rawText.trim())) {
            translated = translateBusinessSsoOrDivider(element) || translated;
        }
        return translated;
    }

    function getCombinedStatusTranslation(value, element = null) {
        const normalized = norm(value);
        if (!normalized) return null;
        if (!/^[a-zA-Z]+$/.test(normalized)) {
            if (map.has(normalized)) return map.get(normalized);
            if (lowerMap.has(normalized.toLowerCase())) return lowerMap.get(normalized.toLowerCase());
        }

        const versionControlTranslation = getVersionControlUiTranslation(normalized);
        if (versionControlTranslation) return versionControlTranslation;

        const automationScheduleTranslation = getAutomationScheduleTranslation(normalized);
        if (automationScheduleTranslation) return automationScheduleTranslation;

        const bulletedStatusTranslation = getBulletedStatusTranslation(normalized);
        if (bulletedStatusTranslation) return bulletedStatusTranslation;

        const workingStatusTranslation = getWorkingStatusTranslation(normalized);
        if (workingStatusTranslation) return workingStatusTranslation;

        const executionTimingTranslation = getExecutionTimingTranslation(normalized);
        if (executionTimingTranslation) return executionTimingTranslation;

        const compactCountLabelTranslation = getCompactCountLabelTranslation(normalized);
        if (compactCountLabelTranslation) return compactCountLabelTranslation;

        const artifactTimestampTranslation = getArtifactTimestampTranslation(normalized);
        if (artifactTimestampTranslation) return artifactTimestampTranslation;

        const quotaNoticeTranslation = getQuotaNoticeTranslation(normalized);
        if (quotaNoticeTranslation) return quotaNoticeTranslation;

        const archivedConversationNoticeTranslation = getArchivedConversationNoticeTranslation(normalized);
        if (archivedConversationNoticeTranslation) return archivedConversationNoticeTranslation;

        const baselineQuotaTranslation = getBaselineQuotaRefreshTranslation(normalized);
        if (baselineQuotaTranslation) return baselineQuotaTranslation;

        const subagentStatusTranslation = getDynamicSubagentStatusTranslation(normalized);
        if (subagentStatusTranslation) return subagentStatusTranslation;

        const bracketedTaskStatusTranslation = getBracketedTaskStatusTranslation(normalized);
        if (bracketedTaskStatusTranslation) return bracketedTaskStatusTranslation;

        const productUiTranslation = getDynamicProductUiTranslation(normalized, element);
        if (productUiTranslation) return productUiTranslation;

        const projectDeleteSummaryTranslation = getProjectDeleteSummaryTranslation(normalized);
        if (projectDeleteSummaryTranslation) return projectDeleteSummaryTranslation;

        const customizationBudgetTranslation = getCustomizationBudgetTranslation(normalized);
        if (customizationBudgetTranslation) return customizationBudgetTranslation;

        const artifactFileCountTranslation = getArtifactFileCountTranslation(normalized);
        if (artifactFileCountTranslation) return artifactFileCountTranslation;

        const commandInputStatusTranslation = getCommandInputStatusTranslation(normalized);
        if (commandInputStatusTranslation) return commandInputStatusTranslation;

        const relativeTimeTranslation = getRelativeTimeTranslation(normalized);
        if (relativeTimeTranslation) return relativeTimeTranslation;

        const showMoreMatch = normalized.match(/^Show\\s+(\\d+)\\s+more(?:\\.\\.\\.|…)?$/i);
        if (showMoreMatch) return "显示另外 " + showMoreMatch[1] + " 个...";

        const geminiAvailableMatch = normalized.match(/^Gemini\\s+(.+?)\\s+is now available$/i);
        if (geminiAvailableMatch) return "Gemini " + geminiAvailableMatch[1] + " 现已可用";

        const toolMatch = normalized.match(/^(\\d+)\\s+tools?\\s+enabled$/i);
        if (toolMatch) return toolMatch[1] + " 个工具已启用";

        const scheduleMatch = normalized.match(/^All (scheduled tasks|automations) run (?:as|with the)\\s+(.+?)(?:\\s+model)?[.。]?$/i);
        if (scheduleMatch) {
            const entity = scheduleMatch[1].toLowerCase() === "automations" ? "自动化" : "计划任务";
            const model = scheduleMatch[2].replace(/[.。]+$/, '').trim();
            if (model) return "所有" + entity + "均以 " + model + " 模型运行";
        }
        const viewArchivedHistMatch = normalized.match(/^View(?:\\s+(\\d+))?\\s+archived conversations?\\s+in\\s+History[.。]?$/i);
        if (viewArchivedHistMatch) {
            return viewArchivedHistMatch[1]
                ? "在“历史记录”中查看 " + viewArchivedHistMatch[1] + " 个已归档会话"
                : "可在“历史记录”中查看已归档的会话";
        }
        const viewArchivedMatch = normalized.match(/^View(?:\\s+(\\d+))?\\s+archived conversations?(?:\\s+in)?$/i);
        if (viewArchivedMatch) {
            const countText = viewArchivedMatch[1] ? " " + viewArchivedMatch[1] + " 个" : "";
            return "查看" + countText + "已归档会话" + (/in$/i.test(normalized) ? "，请前往 " : "");
        }
        const deleteProjectPrefixMatch = normalized.match(/^Are you sure you want to delete\\s+(?:the\\s+|this\\s+)?(project|workspace|项目|工作区)$/i);
        if (deleteProjectPrefixMatch) {
            const scope = /^(?:workspace|工作区)$/i.test(deleteProjectPrefixMatch[1]) ? "工作区" : "项目";
            return "您确定要删除" + scope + (/\\s$/.test(value) ? " " : "");
        }

        return null;
    }

    function applyCombinedTextRunPreservingAnchors(textRun, translated) {
        if (!textRun || textRun.length < 2 || !translated) return false;

        const isAsciiWordChar = ch => Boolean(ch) && /[A-Za-z0-9]/.test(ch);
        const hasCleanBoundary = (str, start, end, token) => {
            if (!token) return false;
            if (isAsciiWordChar(token[0]) && start > 0 && isAsciiWordChar(str[start - 1])) return false;
            if (isAsciiWordChar(token[token.length - 1]) && end < str.length && isAsciiWordChar(str[end])) return false;
            return true;
        };
        const countOccurrences = (str, sub, fromIdx) => {
            let count = 0;
            let idx = fromIdx;
            while (idx <= str.length - sub.length) {
                const found = str.indexOf(sub, idx);
                if (found < 0) break;
                if (hasCleanBoundary(str, found, found + sub.length, sub)) {
                    count++;
                    idx = found + sub.length;
                } else {
                    idx = found + 1;
                }
            }
            return count;
        };
        const findNextMatch = (str, sub, fromIdx) => {
            let idx = fromIdx;
            while (idx <= str.length - sub.length) {
                const found = str.indexOf(sub, idx);
                if (found < 0) return -1;
                if (hasCleanBoundary(str, found, found + sub.length, sub)) return found;
                idx = found + 1;
            }
            return -1;
        };

        const tryAnchorIndices = candidateIndices => {
            if (!candidateIndices || candidateIndices.length === 0) return false;
            const matched = [];
            let cursor = 0;

            for (let ci = 0; ci < candidateIndices.length; ci++) {
                const nodeIdx = candidateIndices[ci];
                const raw = textRun[nodeIdx].nodeValue || '';
                if (!raw) return false;

                let pos = -1;
                if (nodeIdx === 0) {
                    if (translated.startsWith(raw) && hasCleanBoundary(translated, 0, raw.length, raw)) {
                        pos = 0;
                    }
                } else if (nodeIdx === textRun.length - 1) {
                    const endPos = translated.length - raw.length;
                    if (endPos >= cursor && translated.endsWith(raw) && hasCleanBoundary(translated, endPos, translated.length, raw)) {
                        pos = endPos;
                    }
                } else {
                    let remainingSame = 1;
                    for (let cj = ci + 1; cj < candidateIndices.length; cj++) {
                        if ((textRun[candidateIndices[cj]].nodeValue || '') === raw) remainingSame++;
                    }
                    if (countOccurrences(translated, raw, cursor) === remainingSame) {
                        pos = findNextMatch(translated, raw, cursor);
                    }
                }

                if (pos < cursor) return false;
                if (matched.length > 0) {
                    const prev = matched[matched.length - 1];
                    const between = translated.slice(prev.pos + prev.raw.length, pos);
                    if (between && nodeIdx - prev.index <= 1) return false;
                }

                matched.push({ index: nodeIdx, raw, pos });
                cursor = pos + raw.length;
            }

            const first = matched[0];
            const last = matched[matched.length - 1];
            const tail = translated.slice(last.pos + last.raw.length);
            if (tail && last.index >= textRun.length - 1) return false;

            const updates = new Array(textRun.length).fill('');
            if (first.pos > 0) {
                updates[first.index - 1] = translated.slice(0, first.pos);
            }
            for (let mi = 0; mi < matched.length; mi++) {
                const cur = matched[mi];
                updates[cur.index] = cur.raw;
                if (mi + 1 < matched.length) {
                    const next = matched[mi + 1];
                    const between = translated.slice(cur.pos + cur.raw.length, next.pos);
                    if (between) updates[cur.index + 1] = between;
                }
            }
            if (tail) {
                updates[last.index + 1] = tail;
            }

            for (let i = 0; i < textRun.length; i++) {
                replaceTextNode(textRun[i], updates[i]);
            }
            return true;
        };

        const numericCandidates = [];
        for (let i = 0; i < textRun.length; i++) {
            const raw = textRun[i].nodeValue || '';
            if (/^\\s*\\d+(?:[.,]\\d+)*%?\\s*$/.test(raw)) {
                numericCandidates.push(i);
            }
        }
        if (numericCandidates.length > 0 && tryAnchorIndices(numericCandidates)) {
            return true;
        }

        const verbatimCandidates = [];
        for (let i = 0; i < textRun.length; i++) {
            const raw = textRun[i].nodeValue || '';
            const trimmed = raw.trim();
            if (trimmed.length >= 2 && /[0-9A-Za-z]/.test(trimmed) && translated.includes(raw)) {
                verbatimCandidates.push(i);
            }
        }
        if (verbatimCandidates.length > 0 && tryAnchorIndices(verbatimCandidates)) {
            return true;
        }

        return false;
    }

    function translateCombinedTextChildren(element) {
        if (!element || element.nodeType !== Node.ELEMENT_NODE || !element.childNodes || element.childNodes.length < 2) {
            return false;
        }

        let hasAdjacentTextNodes = false;
        for (let i = 0; i < element.childNodes.length - 1; i++) {
            if (element.childNodes[i].nodeType === Node.TEXT_NODE && element.childNodes[i + 1].nodeType === Node.TEXT_NODE) {
                hasAdjacentTextNodes = true;
                break;
            }
        }
        if (!hasAdjacentTextNodes) return false;
        if (isInBlockedZone(element)) return false;
        let exactMapOnly = false;
        if (isContentBodyContainer(element)) {
            if (isContentBodyContainer(element, true)) return false;
            exactMapOnly = true;
        }

        const boundedText = getBoundedTextContent(element, 16, 240);
        if (boundedText !== null && getCompactCountLabelTranslation(boundedText)) return false;

        let textRun = [];
        const translateRun = () => {
            if (textRun.length < 2) return false;
            const original = textRun.map(textNode => textNode.nodeValue || '').join('');
            let translated = null;
            if (exactMapOnly) {
                const normalized = norm(original);
                if (normalized && !/^[a-zA-Z]+$/.test(normalized) && map.has(normalized)) {
                    translated = map.get(normalized);
                }
            } else {
                translated = getCombinedStatusTranslation(original, element);
            }
            if (!translated || translated === original) return false;
            if (applyCombinedTextRunPreservingAnchors(textRun, translated)) return true;
            replaceTextNode(textRun[0], translated);
            for (let i = 1; i < textRun.length; i++) replaceTextNode(textRun[i], '');
            return true;
        };

        for (const child of element.childNodes) {
            if (child.nodeType === Node.TEXT_NODE) {
                textRun.push(child);
                continue;
            }
            if (translateRun()) return true;
            textRun = [];
        }
        return translateRun();
    }

    function translateQuestionnaireOptionLabel(node, value) {
        if (!value || value.length < 4) return null;
        const normalized = norm(value);
        const lastCh = normalized[normalized.length - 1];
        if (lastCh !== ')' && lastCh !== '）') return null;
        const bilingualMatch = normalized.match(/^(.+?[\\u3400-\\u9fff].*?)\\s*[（(]([A-Za-z][A-Za-z0-9 .,'’/&+:#-]*)[)）]$/);
        if (!bilingualMatch) return null;

        let current = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        let optionRow = null;
        for (let depth = 0; current && depth < 6; depth++) {
            const rawRow = getBoundedTextContent(current, 16, normalized.length + 64);
            if (rawRow === null) break;
            const rowText = norm(rawRow);
            const isCompactLabelRow = rowText.endsWith(normalized)
                && rowText.length <= normalized.length + 32;
            const isInteractive = isCompactLabelRow
                && current.matches?.('button, [role="button"], [role="option"], [role="radio"], [role="checkbox"], [tabindex]');
            const isNumberedRow = isCompactLabelRow && /^\\d+\\s*/.test(rowText);
            if (isInteractive || isNumberedRow) {
                optionRow = current;
                break;
            }
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        if (!optionRow) return null;

        current = optionRow.parentElement || (optionRow.getRootNode?.().host ?? null);
        for (let depth = 0; current && depth < 10; depth++) {
            if (current === document.body || current === document.documentElement) break;
            const rawCard = getBoundedTextContent(current, 160, 4000);
            if (rawCard === null) break;
            const cardText = norm(rawCard);
            const hasProgress = /\\b\\d+\\s+of\\s+\\d+\\b/i.test(cardText);
            const hasActions = /(?:Skip|跳过)/i.test(cardText) && /(?:Continue|继续)/i.test(cardText);
            if (hasProgress && hasActions) return bilingualMatch[1].trim();
            current = current.parentElement || (current.getRootNode?.().host ?? null);
        }
        return null;
    }

    const FRAGMENTED_FAST_START_RE = /^(?:[0-9（(.。?,aAbBcCdDeEfFgGhHiIlLmMoOpPrRsStTvVwWyY默全极自继子浏])/;

    function translateFragmentedStatus(node, originalVal, preNorm) {
        const currentText = preNorm !== undefined ? preNorm : norm(originalVal);
        if (!currentText || currentText.length > 320) return null;
        const hasPrevSibling = Boolean(node && node.previousSibling);
        if (currentText.length > 46 && !/^(?:Google |Are you sure |Powered by |Allow Google |\\.\\s*You can control |\\?)/i.test(currentText)) {
            return null;
        }
        if (!hasPrevSibling && !FRAGMENTED_FAST_START_RE.test(currentText)) {
            return null;
        }
        const c0 = currentText.charCodeAt(0);
        const low0 = (c0 >= 65 && c0 <= 90) ? (c0 | 32) : c0;

        let _prevLoaded = false;
        let _previous = null;
        let _previousText = '';
        const getPrev = () => {
            if (!_prevLoaded) {
                _prevLoaded = true;
                _previous = findPreviousTextNode(node);
                _previousText = _previous ? norm(_previous.nodeValue) : '';
            }
            return _previous;
        };
        const getPrevText = () => {
            getPrev();
            return _previousText;
        };

        if ((low0 === 100 || low0 === 102 || low0 === 116 || low0 === 99 || low0 === 105 || c0 > 127) &&
            /^(?:Default|Full machine|Turbo mode|Custom|Inherit Global|默认|全机访问|极速模式|自定义|继承全局)$/i.test(currentText)) {
            const previousText = getPrevText();
            if (/^(?:Learn more about|了解更多关于)$/i.test(previousText)) {
                replaceTextNode(getPrev(), "了解更多关于 ");
                const presetMap = {
                    'default': "默认",
                    'full machine': "全机访问",
                    'turbo mode': "极速模式",
                    'custom': "自定义",
                    'inherit global': "继承全局"
                };
                return presetMap[currentText.toLowerCase()] || currentText;
            }
        }

        if (low0 === 116 && /^to ask for content changes for legal reasons[.。]?$/i.test(currentText)) {
            const parentText = node && node.parentElement ? (getBoundedTextContent(node.parentElement, 16, 400) || '') : '';
            if (/^(?:Legal Help|法律帮助)$/i.test(getPrevText()) || /(?:Legal Help|法律帮助)/i.test(parentText)) {
                return " 页面";
            }
        }
        if (low0 === 118 && /^Visit$/i.test(currentText)) {
            const parentText = node && node.parentElement ? (getBoundedTextContent(node.parentElement, 16, 400) || '') : '';
            if (/(?:Legal Help|法律帮助)/i.test(parentText) && /(?:to ask for content changes for legal reasons|出于法律原因)/i.test(parentText)) {
                return "若出于法律原因需要申请更改内容，请访问 ";
            }
        }
        if ((c0 === 44 || low0 === 102) && /^(?:,?\\s*found here:?|found here:?)$/i.test(currentText)) {
            const parentText = node && node.parentElement ? (getBoundedTextContent(node.parentElement, 16, 500) || '') : '';
            if (/(?:Privacy Policy|隐私政策)/i.test(getPrevText()) || /(?:third party developer tools|第三方开发者工具|policies\\.google\\.com)/i.test(parentText)) {
                return " 保护任何此类数据，具体请参见此处:";
            }
        }
        if (low0 === 103) {
            if (/^Google does not control the availability or functionality of third party developer tools\\.\\s*Your data from third party developer tools connected to your Antigravity instance may be shared with Google\\.\\s*Google will protect any such data in accordance with the$/i.test(currentText)) {
                return "Google 无法控制第三方开发者工具的可用性或功能. 从连接到您 Antigravity 实例的第三方开发者工具中获取的数据可能会与 Google 共享. Google 将根据 ";
            }
            if (/^Google will protect any such data in accordance with the$/i.test(currentText)) {
                const parentText = node && node.parentElement ? (getBoundedTextContent(node.parentElement, 16, 500) || '') : '';
                if (/(?:third party developer tools|第三方开发者工具)/i.test(parentText)) {
                    return "Google 将根据 ";
                }
            }
        }
        if (low0 === 97 && /^Allow Google to collect and use your Interactions data, subject to the$/i.test(currentText)) {
            const parentText = node && node.parentElement ? (getBoundedTextContent(node.parentElement, 16, 500) || '') : '';
            if (/(?:Terms of Service|服务条款)/i.test(parentText)) {
                return "允许 Google 收集并使用您的交互数据，但须遵守 ";
            }
        }
        if (c0 === 46 && /^\\.\\s*You can control this from your settings at any point[.。]?$/i.test(currentText)) {
            const parentText = node && node.parentElement ? (getBoundedTextContent(node.parentElement, 16, 500) || '') : '';
            if (/(?:Privacy Policy|隐私政策)/i.test(parentText)) {
                return ". 您可以随时在设置中对此进行控制.";
            }
        }

        if (c0 === 40 || c0 === 65288) {
            const commentCountMatch = currentText.match(/^[（(]\\s*(\\d+)\\s*[)）]$/);
            if (commentCountMatch && /^(?:Comments?|评论)$/i.test(getPrevText())) {
                replaceTextNode(getPrev(), "评论");
                return "(" + commentCountMatch[1] + ")";
            }
        }

        if (low0 === 121 && /^yet$/i.test(currentText)) {
            const prevText = getPrevText();
            const prevNode = getPrev();
            if (/^No\\s+automations?$/i.test(prevText) && prevNode) {
                replaceTextNode(prevNode, "暂无自动化任务");
                return '';
            }
            if (/^No\\s+runs?$/i.test(prevText) && prevNode) {
                replaceTextNode(prevNode, "暂无运行记录");
                return '';
            }
            if (/^(?:automations?|runs?)$/i.test(prevText) && prevNode) {
                const noNode = findPreviousTextNode(prevNode);
                if (noNode && /^No$/i.test(norm(noNode.nodeValue))) {
                    replaceTextNode(noNode, '');
                    if (/^automations?$/i.test(prevText)) {
                        replaceTextNode(prevNode, "暂无自动化任务");
                    } else if (/^runs?$/i.test(prevText)) {
                        replaceTextNode(prevNode, "暂无运行记录");
                    }
                    return '';
                }
            }
        }

        if (low0 === 99 && /^Comments?$/i.test(currentText)) {
            const prevText = getPrevText();
            if (/^\\d+$/.test(prevText)) {
                return "条评论";
            }
        }

        if (currentText.length <= 24 && (low0 === 102 || low0 === 112 || low0 === 115 || low0 === 116 || low0 === 99 || low0 === 114 || low0 === 105 || low0 === 97)) {
            const statusItemMatch = currentText.match(STATUS_ITEM_REGEX);
            if (statusItemMatch && getPrev()) {
                const previousText = getPrevText();
                if (/^(?:Explored|Exploring|ran|run|executed|edited|editing)\\s+\\d+$/i.test(previousText) || /^\\d+$/.test(previousText)) {
                    markThoughtContentSibling(node);
                    return null;
                }
            }
        }

        let statusMatch;
        if (low0 === 115 || c0 > 127) {
            statusMatch = currentText.match(/^(?:subagents?|子智能体)(?:\\s*([>›❯〉→]))?$/i);
            if (statusMatch) {
                const previous = getPrev();
                const previousText = getPrevText();
                if (/^Found$/i.test(previousText)) {
                    replaceTextNode(previous, "已找到");
                    return "子智能体" + (statusMatch[1] ? " " + statusMatch[1] : "");
                }
                if (/^\\d+$/.test(previousText)) {
                    const foundNode = findPreviousTextNode(previous);
                    if (foundNode && /^Found$/i.test(norm(foundNode.nodeValue))) {
                        replaceTextNode(foundNode, "找到 ");
                        return " 个子智能体" + (statusMatch[1] ? " " + statusMatch[1] : "");
                    }
                    if (foundNode && /^(?:Killed|已中止)$/i.test(norm(foundNode.nodeValue))) {
                        replaceTextNode(foundNode, "已中止 ");
                        return " 个子智能体" + (statusMatch[1] ? " " + statusMatch[1] : "");
                    }
                }
            }
        }

        if (low0 === 98 || c0 > 127) {
            statusMatch = currentText.match(/^(?:Browsers?|浏览器)(?:\\s*([>›❯〉→]))?$/i);
            if (statusMatch && /^Found$/i.test(getPrevText())) {
                replaceTextNode(getPrev(), "已找到");
                return "浏览器" + (statusMatch[1] ? " " + statusMatch[1] : "");
            }
        }

        if (c0 >= 48 && c0 <= 57) {
            statusMatch = currentText.match(/^(\\d+)\\s+subagents?(?:\\s*([>›❯〉→]))?$/i);
            if (statusMatch) {
                const previous = getPrev();
                const previousText = getPrevText();
                if (/^Found$/i.test(previousText)) {
                    replaceTextNode(previous, "找到");
                    return " " + statusMatch[1] + " 个子智能体" + (statusMatch[2] ? " " + statusMatch[2] : "");
                }
                if (/^(?:Killed|已中止)$/i.test(previousText)) {
                    replaceTextNode(previous, "已中止");
                    return " " + statusMatch[1] + " 个子智能体" + (statusMatch[2] ? " " + statusMatch[2] : "");
                }
            }

            statusMatch = currentText.match(/^(\\d+)\\s+(seconds?|minutes?|hours?)(?:\\s*([>›❯〉→]))?$/i);
            if (statusMatch && /^Timed$/i.test(getPrevText())) {
                const unit = /^second/i.test(statusMatch[2]) ? "秒" : /^minute/i.test(statusMatch[2]) ? "分钟" : "小时";
                replaceTextNode(getPrev(), "耗时");
                return " " + statusMatch[1] + " " + unit + (statusMatch[3] ? " " + statusMatch[3] : "");
            }

            statusMatch = currentText.match(/^(\\d+)\\s+active\\s+goals?$/i);
            if (statusMatch && /^(\\d+)\\s+tasks?\\s+running,?$/i.test(getPrevText())) {
                const taskCount = getPrevText().match(/^(\\d+)/)[1];
                replaceTextNode(getPrev(), taskCount + " 个任务正在运行，");
                return statusMatch[1] + " 个活跃目标";
            }
        }

        if (low0 === 115 || low0 === 109 || low0 === 104) {
            statusMatch = currentText.match(/^(seconds?|minutes?|hours?)(?:\\s*([>›❯〉→]))?$/i);
            if (statusMatch && /^\\d+$/.test(getPrevText())) {
                const timedNode = findPreviousTextNode(getPrev());
                if (timedNode && /^Timed$/i.test(norm(timedNode.nodeValue))) {
                    const unit = /^second/i.test(statusMatch[1]) ? "秒" : /^minute/i.test(statusMatch[1]) ? "分钟" : "小时";
                    replaceTextNode(timedNode, "耗时 ");
                    return " " + unit + (statusMatch[2] ? " " + statusMatch[2] : "");
                }
            }
        }

        if (low0 === 114) {
            statusMatch = currentText.match(/^Root\\s+Agent(?:\\s*([>›❯〉→]))?$/i);
            if (statusMatch && /^Messaged$/i.test(getPrevText())) {
                replaceTextNode(getPrev(), "已向");
                return "主智能体发送消息" + (statusMatch[1] ? " " + statusMatch[1] : "");
            }
        }

        if (low0 === 97 && /^active\\s+goals?$/i.test(currentText) && /^\\d+$/.test(getPrevText())) {
            return " 个活跃目标";
        }

        if (low0 === 102 && /^found$/i.test(currentText) && getPrevText() === "项目") {
            const noNode = findPreviousTextNode(getPrev());
            if (noNode && /^No$/i.test(norm(noNode.nodeValue))) {
                replaceTextNode(noNode, '');
                replaceTextNode(getPrev(), "未找到项目");
                return '';
            }
        }

        if ((c0 === 39 || low0 === 119 || low0 === 105) && /^'?\\s*(?:when not in a project|in this project|in this workspace|in this conversation)$/i.test(currentText) && getPrev()) {
            let previous = getPrev();
            let previousText = getPrevText();
            let isAllow = /^(?:Yes, and always allow|是，且始终允许)(?:\\s*')?$/i.test(previousText);
            let isSaveRule = /^(?:Yes, save rule|是，保存规则)(?:\\s*')?$/i.test(previousText);
            let prevQuoteSuffix = (isAllow || isSaveRule) && previousText.endsWith("'") ? "'" : "";
            let hasMiddleTarget = false;
            if (!isAllow && !isSaveRule && previousText.length > 0) {
                const prev2 = findPreviousTextNode(previous);
                const prev2Text = prev2 ? norm(prev2.nodeValue) : '';
                if (/^(?:Yes, and always allow|是，且始终允许)(?:\\s*')?$/i.test(prev2Text)) {
                    previous = prev2;
                    isAllow = true;
                    hasMiddleTarget = true;
                    prevQuoteSuffix = prev2Text.endsWith("'") ? "'" : "";
                } else if (/^(?:Yes, save rule|是，保存规则)(?:\\s*')?$/i.test(prev2Text)) {
                    previous = prev2;
                    isSaveRule = true;
                    hasMiddleTarget = true;
                    prevQuoteSuffix = prev2Text.endsWith("'") ? "'" : "";
                }
            }
            if (isAllow || isSaveRule) {
                const scopeKey = currentText.replace(/^'\\s*/, '');
                let scopeTrans = "";
                if (/^in this project$/i.test(scopeKey)) scopeTrans = "在此项目中";
                else if (/^when not in a project$/i.test(scopeKey)) scopeTrans = "在不属于任何项目时";
                else if (/^in this workspace$/i.test(scopeKey)) scopeTrans = "在此工作区中";
                else if (/^in this conversation$/i.test(scopeKey)) scopeTrans = "在此会话中";

                if (isAllow) {
                    replaceTextNode(previous, "是，且" + scopeTrans + "始终允许" + (hasMiddleTarget ? " " : "") + prevQuoteSuffix);
                } else {
                    replaceTextNode(previous, "是，" + scopeTrans + "保存规则" + (hasMiddleTarget ? " " : "") + prevQuoteSuffix);
                }
                return currentText[0] === "'" ? "'" : '';
            }
        }

        if (low0 === 115 && /^s\\s+enabled$/i.test(currentText) && getPrev()) {
            const countAndTool = getPrevText().match(/^(\\d+)\\s+tools?$/i);
            if (countAndTool) {
                replaceTextNode(getPrev(), countAndTool[1] + " 个工具已启用");
                return '';
            }
        }

        if (low0 === 115 || low0 === 101) {
            const isEnabledSuffix = /^s\\s+enabled$/i.test(currentText) || /^enabled$/i.test(currentText);
            if (isEnabledSuffix && getPrev()) {
                const previous = getPrev();
                let toolNode = previous;
                let toolText = getPrevText();

                if (/^s$/i.test(toolText) && /^enabled$/i.test(currentText)) {
                    toolNode = findPreviousTextNode(previous);
                    toolText = toolNode ? norm(toolNode.nodeValue) : '';
                    replaceTextNode(previous, '');
                }

                const countNode = toolNode ? findPreviousTextNode(toolNode) : null;
                const countText = countNode ? norm(countNode.nodeValue) : '';
                if (/^(?:tool|tools|工具)$/i.test(toolText) && /^\\d+$/.test(countText)) {
                    replaceTextNode(toolNode, '');
                    return " 个工具已启用";
                }
            }
        }

        if (hasPrevSibling && currentText.length <= 40 && !/[\\u4e00-\\u9fff]/.test(currentText) &&
            node.parentElement && node.parentElement.childNodes && node.parentElement.childNodes.length >= 2 &&
            getPrevText() === "所有计划任务均以") {
            const model = currentText.replace(/[.。]+$/, '').trim();
            if (model) return model + " 模型运行";
        }

        if ((c0 === 46 || c0 === 12290) && /^[.。]$/.test(currentText) && /模型运行$/.test(getPrevText())) {
            return '';
        }

        if (c0 === 63) {
            if (/^\\?\\s*(?:This action cannot be undone\\.?)?$/i.test(currentText) && getPrev()) {
                let candidate = getPrev();
                for (let i = 0; i < 6 && candidate; i++) {
                    if (/^您确定要删除(?:计划)?任务$/.test(norm(candidate.nodeValue))) {
                        return /This action cannot be undone/i.test(currentText)
                            ? " 吗? 此操作无法撤销"
                            : " 吗?";
                    }
                    candidate = findPreviousTextNode(candidate);
                }
            }
            if (currentText === '?' && getPrev()) {
                let candidate = getPrev();
                let hasProjectScope = false;
                for (let i = 0; i < 8 && candidate; i++) {
                    const candidateText = norm(candidate.nodeValue);
                    if (/^(?:project|workspace|项目|工作区)$/i.test(candidateText)) {
                        hasProjectScope = true;
                    } else if (candidateText === "您确定要删除" && hasProjectScope) {
                        return " 吗?";
                    } else if (/^您确定要删除(?:项目|工作区)$/.test(candidateText)) {
                        return " 吗?";
                    }
                    candidate = findPreviousTextNode(candidate);
                }
            }
        }

        if (low0 === 97) {
            const deletePrefixMatch = currentText.match(/^Are you sure you want to delete(?:\\s+(?:the|this))?(?:\\s+(project|workspace|项目|工作区))?$/i);
            if (deletePrefixMatch) {
                let container = node && node.parentElement;
                for (let depth = 0; depth < 3 && container; depth++) {
                    if (container === document.body || container === document.documentElement) break;
                    const containerText = getBoundedTextContent(container, 16, 320) || '';
                    if (/^Are you sure you want to delete\\s+(?:the\\s+|this\\s+)?(?:project|workspace|项目|工作区)\\s+.+\\?$/i.test(containerText)) {
                        if (deletePrefixMatch[1]) {
                            const scope = /^(?:workspace|工作区)$/i.test(deletePrefixMatch[1]) ? "工作区" : "项目";
                            return "您确定要删除" + scope + (/\\s$/.test(originalVal) ? " " : "");
                        }
                        return "您确定要删除";
                    }
                    container = container.parentElement;
                }
            }
        }

        if ((low0 === 112 || low0 === 119) && /^(?:project|workspace)$/i.test(currentText) && getPrev()) {
            let candidate = getPrev();
            for (let i = 0; i < 4 && candidate; i++) {
                const candidateText = norm(candidate.nodeValue);
                if (/^您确定要删除\\s*$/.test(candidateText) || /^Are you sure you want to delete(?:\\s+(?:the|this))?$/i.test(candidateText)) {
                    return /workspace/i.test(currentText) ? "工作区 " : "项目 ";
                }
                candidate = findPreviousTextNode(candidate);
            }
        }

        if ((low0 === 100 || low0 === 119 || low0 === 109) && /^(?:Daily|Weekly|Monthly)$/i.test(currentText)) {
            const parent = node.parentElement;
            const outer = (parent && parent.parentElement) || parent;
            const containerText = outer ? (getBoundedTextContent(outer, 16, 120) || '') : '';
            if (/(?:around|at|在)/i.test(containerText)) {
                const freqMap = {
                    daily: "每天",
                    weekly: "每周",
                    monthly: "每月"
                };
                return freqMap[currentText.toLowerCase()];
            }
        }

        if (low0 === 111 && /^on$/i.test(currentText) && getPrev()) {
            const prevText = getPrevText();
            const parent = node.parentElement;
            const containerText = parent ? (getBoundedTextContent(parent, 16, 120) || '') : '';
            if (/^(?:每周|Weekly)$/i.test(prevText) && /(?:around|at|在)/i.test(containerText)) {
                const nextSibling = node.nextSibling;
                if (nextSibling && nextSibling.nodeType === Node.TEXT_NODE && nextSibling.nodeValue && nextSibling.nodeValue.trim() === '') {
                    replaceTextNode(nextSibling, '');
                }
                return "";
            }
        }

        if (low0 === 97 && /^(?:around|at)$/i.test(currentText) && getPrev()) {
            const prevText = getPrevText();
            if (/^(?:每天|每周|每月|Daily|Weekly|Monthly|星期[一二三四五六日]|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|每周星期[一二三四五六日]|Weekly\\s+on\\s+(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday))$/i.test(prevText)) {
                return "在 ";
            }
        }

        if (low0 === 119) {
            const weeklyOnDayMatch = currentText.match(/^Weekly\\s+on\\s+(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i);
            if (weeklyOnDayMatch) {
                const dayMap = {
                    monday: "星期一", tuesday: "星期二", wednesday: "星期三",
                    thursday: "星期四", friday: "星期五", saturday: "星期六", sunday: "星期日"
                };
                return "每周" + (dayMap[weeklyOnDayMatch[1].toLowerCase()] || weeklyOnDayMatch[1]);
            }
            if (/^Weekly\\s+on$/i.test(currentText)) {
                return "每周";
            }
        }

        if ((low0 === 109 || low0 === 116 || low0 === 119 || low0 === 102 || low0 === 115) &&
            /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i.test(currentText) && getPrev()) {
            const prevText = getPrevText();
            const parent = node.parentElement;
            const outer = (parent && parent.parentElement) || parent;
            const containerText = outer ? (getBoundedTextContent(outer, 16, 120) || '') : '';
            if ((/^(?:每周|Weekly(?:\\s+on)?|on)$/i.test(prevText)) && /(?:around|at|在)/i.test(containerText)) {
                const dayMap = {
                    monday: "星期一", tuesday: "星期二", wednesday: "星期三",
                    thursday: "星期四", friday: "星期五", saturday: "星期六", sunday: "星期日"
                };
                return dayMap[currentText.toLowerCase()];
            }
        }

        if (low0 === 105 && /^in$/i.test(currentText)) {
            const previous = getPrev();
            const previousText = getPrevText();
            if (previousText === "个已归档会话" || previousText === "已归档会话" || previousText === "个已归档对话" || previousText === "已归档对话" || previousText === "archived conversation" || previousText === "archived conversations") {
                let viewNode = findPreviousTextNode(previous);
                let hasNumber = false;
                if (viewNode && /^\\d+$/.test(norm(viewNode.nodeValue))) {
                    hasNumber = true;
                    viewNode = findPreviousTextNode(viewNode);
                }
                const articleNodes = [];
                while (viewNode && /^(?:a|an|个)$/i.test(norm(viewNode.nodeValue))) {
                    articleNodes.push(viewNode);
                    viewNode = findPreviousTextNode(viewNode);
                }
                if (viewNode && /^(?:View|视图|查看)$/i.test(norm(viewNode.nodeValue))) {
                    for (const articleNode of articleNodes) replaceTextNode(articleNode, '');
                    replaceTextNode(viewNode, "查看");
                    if (!hasNumber) {
                        replaceTextNode(previous, "已归档的会话");
                    }
                    return "，请前往 ";
                }
            }
        }

        if (low0 === 112 && /^Powered by Gemini Live\\s*[·•]\\s*You can change this in$/i.test(currentText)) {
            return "由 Gemini Live 提供支持 · 稍后可在 ";
        }

        if (low0 === 108 && /^later\\.$/i.test(currentText) && getPrev()) {
            const prevText = getPrevText();
            if (/^(?:设置|Settings)$/i.test(prevText)) {
                return " 中进行更改.";
            }
        }

        if (c0 === 46 || c0 === 12290 || low0 === 121) {
            const termsSubjectMatch = currentText.match(/^([.。]?)\\s*Your\\s+use\\s+is\\s+subject\\s+to\\s+the$/i);
            if (termsSubjectMatch) {
                return (termsSubjectMatch[1] ? ". " : "") + "您对本服务的使用受 ";
            }
        }

        if (low0 === 97 && /^and$/i.test(currentText)) {
            let prevNode = findPreviousTextNode(node);
            let prevText = prevNode ? norm(prevNode.nodeValue) : '';
            if (!prevText && node && node.previousSibling) {
                prevText = norm(getBoundedTextContent(node.previousSibling, 8, 120) || '');
            }
            let nextNode = findNextTextNode(node);
            let nextText = nextNode ? norm(nextNode.nodeValue) : '';
            if (!nextText && node && node.nextSibling) {
                nextText = norm(getBoundedTextContent(node.nextSibling, 8, 120) || '');
            }
            const parentEl = node && node.parentElement;
            const parentText = parentEl ? norm(getBoundedTextContent(parentEl, 64, 2000) || '') : '';
            if ((/(?:Terms of Service|服务条款)/i.test(prevText) || /(?:Terms of Service|服务条款)/i.test(parentText)) &&
                (/(?:Privacy Policy|隐私政策)/i.test(nextText) || /(?:Privacy Policy|隐私政策)/i.test(parentText))) {
                return "及";
            }
        }

        if (low0 === 98 && /^Back\\s+to$/i.test(currentText) && !isContentBodyContainer(node)) {
            const next = findNextTextNode(node);
            const nextText = next ? norm(next.nodeValue) : '';
            if (nextText) {
                let container = node.parentElement;
                for (let depth = 0; container && depth < 2; depth++) {
                    if (container === document.body || container === document.documentElement) break;
                    const cText = getBoundedTextContent(container, 12, 160);
                    if (cText !== null && (!container.children || container.children.length <= 6) && /^Back\\s+to\\s+\\S/i.test(norm(cText))) {
                        return "返回";
                    }
                    container = container.parentElement || (container.getRootNode?.().host ?? null);
                }
            }
        }

        return null;
    }

    const TRANSLATABLE_ATTRS = ['placeholder', 'aria-placeholder', 'data-placeholder', 'title', 'aria-label', 'data-tooltip'];
    const TRANSLATABLE_ATTRS_SET = new Set(TRANSLATABLE_ATTRS);
    const unmatchedAttrStrings = new Set();

    function setTranslatedAttr(node, attr, target) {
        let rec = translatedAttrs.get(node);
        if (!rec) {
            rec = Object.create(null);
            translatedAttrs.set(node, rec);
        }
        rec[attr] = target;
        node.setAttribute(attr, target);
    }

    function resolveAttributeTranslation(v, node, mode = 'full') {
        if (!v || !/[a-zA-Z]/.test(v)) return null;
        const isSideOrigin = Boolean(node && node.getAttribute?.('data-testid') === 'side-question-origin');
        if (isSideOrigin) {
            const sideOrigin = translateSideQuestionOriginAttr(v, node);
            if (sideOrigin) return sideOrigin;
        }
        const cacheKey = isSideOrigin ? null : (mode + '\\0' + v);
        if (cacheKey && unmatchedAttrStrings.has(cacheKey)) return null;

        const t = norm(v);
        if (!t) return null;
        const exact = map.has(t) ? map.get(t) : lowerMap.get(t.toLowerCase());
        if (exact !== undefined) return exact;
        if (v.includes('Searching') || v.includes('searching') || v.includes('suggestions') || v.includes('Suggestions')) {
            const searchingTrans = getSearchingStatusTranslation(v);
            if (searchingTrans && searchingTrans !== v) return searchingTrans;
        }
        let res = null;
        if (mode === 'placeholder') {
            res = getDynamicProductUiTranslation(t, node) || null;
        } else if (mode === 'contenteditable') {
            res = getVersionControlUiTranslation(t)
                || getDynamicProductUiTranslation(t, node)
                || translateWithShortcut(t)
                || null;
        } else {
            res = getVersionControlUiTranslation(t)
                || getDynamicSubagentStatusTranslation(t)
                || getDynamicProductUiTranslation(t, node)
                || getCompactCountLabelTranslation(t)
                || translateWithShortcut(t)
                || null;
        }
        if (res === null && cacheKey && !v.includes('Leaving on') && !v.includes('Back to ') && !v.includes('setting') && !v.includes('Stream and control')) {
            if (unmatchedAttrStrings.size > 1000) unmatchedAttrStrings.clear();
            unmatchedAttrStrings.add(cacheKey);
        }
        return res;
    }

    function translateElementAttributes(node, singleAttr = null) {
        try {
            if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
            if (isSwarmBoardDocument()) {
                const swarmBlockedState = getElementBlockedState(node);
                if (swarmBlockedState === 2) {
                    const tag = node.tagName ? node.tagName.toUpperCase() : '';
                    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SVG') {
                        translateSwarmBoardElementAttributes(node);
                    }
                    return;
                }
                if (swarmBlockedState === 0) {
                    translateSwarmBoardElementAttributes(node);
                }
                return;
            }
            if (node.hasAttributes && !node.hasAttributes()) return;
            const attrsToScan = (singleAttr && TRANSLATABLE_ATTRS_SET.has(singleAttr)) ? [singleAttr] : TRANSLATABLE_ATTRS;
            const prevRec = translatedAttrs.get(node);
            const blockedState = getElementBlockedState(node);
            if (blockedState === 2) {
                const tag = node.tagName ? node.tagName.toUpperCase() : '';
                if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SVG') {
                    const parentState = getElementBlockedState(node.parentElement);
                    const allowAllAttrs = tag === 'INPUT' || tag === 'TEXTAREA' || parentState === 0;
                    for (const attr of attrsToScan) {
                        const v = node.getAttribute(attr);
                        if (!v || (prevRec && prevRec[attr] === v)) continue;
                        if (allowAllAttrs) {
                            const target = resolveAttributeTranslation(v, node, 'full');
                            if (target !== null && target !== v) setTranslatedAttr(node, attr, target);
                        } else if (v.includes('Searching') || v.includes('searching') || v.includes('suggestions') || v.includes('Suggestions')) {
                            const searchingTrans = getSearchingStatusTranslation(v);
                            if (searchingTrans && searchingTrans !== v) setTranslatedAttr(node, attr, searchingTrans);
                        }
                    }
                }
                return;
            }
            if (node.getAttribute('contenteditable') === 'true') {
                for (const attr of attrsToScan) {
                    const value = node.getAttribute(attr);
                    if (!value || (prevRec && prevRec[attr] === value)) continue;
                    const target = resolveAttributeTranslation(value, node, 'contenteditable');
                    if (target !== null && target !== value) setTranslatedAttr(node, attr, target);
                }
                return;
            }
            if (blockedState === 0 || node.tagName === 'BUTTON' || node.getAttribute?.('role') === 'button' || node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
                for (const attr of attrsToScan) {
                    const v = node.getAttribute(attr);
                    if (!v || (prevRec && prevRec[attr] === v)) continue;
                    const target = resolveAttributeTranslation(v, node, 'full');
                    if (target !== null && target !== v) setTranslatedAttr(node, attr, target);
                }
            } else {
                for (const attr of attrsToScan) {
                    const v = node.getAttribute(attr);
                    if (!v || (prevRec && prevRec[attr] === v)) continue;
                    if (attr === 'placeholder' || attr === 'aria-placeholder' || attr === 'data-placeholder') {
                        const target = resolveAttributeTranslation(v, node, 'placeholder');
                        if (target !== null && target !== v) setTranslatedAttr(node, attr, target);
                    } else if (v.includes('Searching') || v.includes('searching') || v.includes('suggestions') || v.includes('Suggestions')) {
                        const searchingTrans = getSearchingStatusTranslation(v);
                        if (searchingTrans && searchingTrans !== v) setTranslatedAttr(node, attr, searchingTrans);
                    }
                }
            }
        } catch (e) {}
    }

    function isPureThoughtSkipContext(el) {
        let curr = el;
        let sawThoughtSkip = false;
        for (let depth = 0; curr && depth < 12; depth++) {
            if (curr === document.body || curr === document.documentElement) break;
            const tag = curr.tagName ? curr.tagName.toUpperCase() : '';
            if (tag && BLOCKED_TAGS_SET.has(tag)) return false;
            const cls = typeof curr.className === 'string' ? curr.className : '';
            if (cls && HARD_PRUNED_CLASS_REGEX.test(cls)) return false;
            if (curr.getAttribute?.('contenteditable') === 'true') return false;
            const testId = curr.getAttribute?.('data-testid');
            if (testId === 'user-input-step') return false;
            if (curr.hasAttribute?.(SKIP_TRANSLATION_ATTR)) {
                sawThoughtSkip = true;
            }
            const prev = curr.previousElementSibling;
            if (prev && prev.hasAttribute?.('data-ag-thought-header') && curr.parentElement && curr.parentElement.children.length === 2) {
                sawThoughtSkip = true;
            }
            curr = curr.parentElement;
        }
        return sawThoughtSkip;
    }

    function translateModelRetryInsideThought(el) {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
        const bounded = getBoundedTextContent(el, 8, 120);
        if (bounded && /Model\\s+unavailable,\\s*retrying\\b/i.test(bounded)) {
            const queue = [el];
            for (let qi = 0; qi < queue.length && qi < 12; qi++) {
                const item = queue[qi];
                for (const child of item.childNodes) {
                    if (child.nodeType === Node.TEXT_NODE) {
                        const tv = child.nodeValue || '';
                        const retryTrans = getModelUnavailableRetryTranslation(tv);
                        if (retryTrans && retryTrans !== tv) {
                            replaceTextNode(child, retryTrans);
                            return true;
                        }
                    } else if (child.nodeType === Node.ELEMENT_NODE && !BLOCKED_TAGS_SET.has((child.tagName || '').toUpperCase())) {
                        queue.push(child);
                    }
                }
            }
            return false;
        }
        let tail = el.lastElementChild;
        for (let d = 0; tail && d < 4; d++) {
            const tailText = getBoundedTextContent(tail, 6, 120);
            if (tailText && /Model\\s+unavailable,\\s*retrying\\b/i.test(tailText)) {
                return translateModelRetryInsideThought(tail);
            }
            tail = tail.lastElementChild;
        }
        return false;
    }

    function translateNode(node, parentContainersScanned = false, visitedElements = null) {
        try {
            if (!node) return;

            if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
                for (const child of node.childNodes) translateNode(child, false, visitedElements);
                return;
            }

            if (node.nodeType === Node.ELEMENT_NODE) {
                if (visitedElements) {
                    if (visitedElements.has(node)) return;
                    visitedElements.add(node);
                }
                if (node.hasAttribute(SKIP_TRANSLATION_ATTR)) {
                    if (isPureThoughtSkipContext(node)) {
                        translateModelRetryInsideThought(node);
                    }
                    return;
                }
                const prev = node.previousElementSibling;
                if (prev && prev.hasAttribute('data-ag-thought-header') && node.parentElement && node.parentElement.children.length === 2) {
                    node.setAttribute(SKIP_TRANSLATION_ATTR, 'true');
                    blockedZoneCache.set(node, -1);
                    if (isPureThoughtSkipContext(node)) {
                        translateModelRetryInsideThought(node);
                    }
                    return;
                }

                const tag = node.tagName.toUpperCase();
                const className = typeof node.className === 'string' ? node.className : '';

                if ((className && HARD_PRUNED_CLASS_REGEX.test(className)) || node.hasAttribute('data-line-tokens') || node.getAttribute('data-testid') === 'code-gutter' || isAgentBubbleMarkdownRoot(node)) {
                    if (node.getAttribute('translate') !== 'no') node.setAttribute('translate', 'no');
                    try {
                        if (!node.classList.contains('notranslate')) node.classList.add('notranslate');
                    } catch (e) {}
                    blockedZoneCache.set(node, -1);
                    return;
                }

                let isBlocked = BLOCKED_TAGS_SET.has(tag);
                if (!isBlocked && className) {
                    for (let i = 0; i < BLOCKED_CLASSES.length; i++) {
                        if (className.includes(BLOCKED_CLASSES[i])) {
                            isBlocked = true;
                            break;
                        }
                    }
                }
                const hasNodeAttrs = !node.hasAttributes || node.hasAttributes();
                const prevAttrRec = hasNodeAttrs ? translatedAttrs.get(node) : null;
                if (hasNodeAttrs && node.getAttribute('contenteditable') === 'true') {
                    isBlocked = true;

                    for (const attr of TRANSLATABLE_ATTRS) {
                        const value = node.getAttribute(attr);
                        if (!value || (prevAttrRec && prevAttrRec[attr] === value)) continue;
                        const target = resolveAttributeTranslation(value, node, 'contenteditable');
                        if (target !== null && target !== value) setTranslatedAttr(node, attr, target);
                    }
                }

                const shouldMarkBlocked = isBlocked &&
                    (!BLOCKED_TAGS_SET.has(tag) || AUTO_TRANSLATE_PROTECTED_TAGS.has(tag));
                if (shouldMarkBlocked) {
                    if (node.getAttribute('translate') !== 'no') {
                        node.setAttribute('translate', 'no');
                    }
                    try {
                        if (!node.classList.contains('notranslate')) {
                            node.classList.add('notranslate');
                        }
                    } catch (e) {}
                }

                if (BLOCKED_TAGS_SET.has(tag)) {
                    blockedZoneCache.set(node, -1);
                    if (isSwarmBoardDocument()) {
                        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SVG') {
                            translateSwarmBoardElementAttributes(node);
                        }
                        return;
                    }
                    if (hasNodeAttrs && (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SVG')) {
                        const parentBlocked = getElementBlockedState(node.parentElement) !== 0;
                        const allowAllAttrs = !parentBlocked || tag === 'INPUT' || tag === 'TEXTAREA';
                        for (const attr of TRANSLATABLE_ATTRS) {
                            const v = node.getAttribute(attr);
                            if (!v || (prevAttrRec && prevAttrRec[attr] === v)) continue;
                            if (allowAllAttrs || attr === 'placeholder' || attr === 'data-placeholder' || attr === 'aria-placeholder') {
                                const target = resolveAttributeTranslation(v, node, 'full');
                                if (target !== null && target !== v) setTranslatedAttr(node, attr, target);
                            } else if (v.includes('Searching') || v.includes('searching') || v.includes('suggestions') || v.includes('Suggestions')) {
                                const searchingTrans = getSearchingStatusTranslation(v);
                                if (searchingTrans && searchingTrans !== v) setTranslatedAttr(node, attr, searchingTrans);
                            }
                        }
                    }
                    return;
                }

                const blockedState = getElementBlockedState(node);
                if (blockedState === 2) {
                    if (isPureThoughtSkipContext(node)) {
                        translateModelRetryInsideThought(node);
                    }
                    return;
                }

                if (isSwarmBoardDocument()) {
                    if (translateSwarmBoardContainers(node) === 'skip_children') return;
                    if (blockedState === 0) {
                        translateSwarmBoardElementAttributes(node);
                    }
                    if (node.shadowRoot) translateNode(node.shadowRoot, false, visitedElements);
                    for (const child of node.childNodes) translateNode(child, true, visitedElements);
                    return;
                }

                const isFoldButtonContainer = tag === 'BUTTON' || (hasNodeAttrs && node.getAttribute?.('role') === 'button');
                if (blockedState === 0 || isFoldButtonContainer) {
                    if (translateSpecialContainers(node, blockedState) === 'skip_children') return;
                    translateCombinedTextChildren(node);
                    if (hasNodeAttrs) {
                        for (const attr of TRANSLATABLE_ATTRS) {
                            const v = node.getAttribute(attr);
                            if (!v || (prevAttrRec && prevAttrRec[attr] === v)) continue;
                            const target = resolveAttributeTranslation(v, node, 'full');
                            if (target !== null && target !== v) setTranslatedAttr(node, attr, target);
                        }
                    }
                } else if (hasNodeAttrs) {
                    for (const attr of TRANSLATABLE_ATTRS) {
                        const v = node.getAttribute(attr);
                        if (!v || (prevAttrRec && prevAttrRec[attr] === v)) continue;
                        if (attr === 'placeholder' || attr === 'aria-placeholder' || attr === 'data-placeholder') {
                            const target = resolveAttributeTranslation(v, node, 'placeholder');
                            if (target !== null && target !== v) setTranslatedAttr(node, attr, target);
                        } else if (v.includes('Searching') || v.includes('searching') || v.includes('suggestions') || v.includes('Suggestions')) {
                            const searchingTrans = getSearchingStatusTranslation(v);
                            if (searchingTrans && searchingTrans !== v) setTranslatedAttr(node, attr, searchingTrans);
                        }
                    }
                }

                if (node.shadowRoot) translateNode(node.shadowRoot, false, visitedElements);
                for (const child of node.childNodes) translateNode(child, true, visitedElements);

            } else if (node.nodeType === Node.TEXT_NODE) {
                let originalVal = node.nodeValue;
                if (!originalVal || originalVal.trim().length < 1) return;
                if (translatedValues.get(node) === originalVal) return;

                const parentEl = node.parentElement;
                const parentBlockedState = getElementBlockedState(parentEl);
                if (parentBlockedState === 2) {
                    if (originalVal.length <= 96 && /^\\s*Model\\s+unavailable,\\s*retrying\\b/i.test(originalVal) && isPureThoughtSkipContext(parentEl)) {
                        const retryTrans = getModelUnavailableRetryTranslation(originalVal);
                        if (retryTrans && retryTrans !== originalVal) {
                            replaceTextNode(node, retryTrans);
                        }
                    }
                    return;
                }

                if (originalVal.length >= 9 && (originalVal.includes('pack.info') || originalVal.includes('PACK.INFO') || originalVal.toLowerCase().includes('pack.info'))) {
                    if (parentEl) {
                        if (parentEl.getAttribute('translate') !== 'no') {
                            parentEl.setAttribute('translate', 'no');
                        }
                        try {
                            if (!parentEl.classList.contains('notranslate')) {
                                parentEl.classList.add('notranslate');
                            }
                        } catch (e) {}
                    }
                    return;
                }

                const rawNorm = norm(originalVal);
                if (!rawNorm) return;

                if (parentBlockedState === 1 || isInSkillItemContext(node, rawNorm)) {
                    const protectedProductUiTranslation = getProtectedProductUiTranslation(node, originalVal);
                    if (protectedProductUiTranslation) {
                        replaceTextNode(node, protectedProductUiTranslation);
                    }
                    return;
                }

                if (isSwarmBoardDocument()) {
                    if (!parentContainersScanned && translateSwarmBoardContainers(parentEl)) return;
                    const swarmTextTrans = getSwarmBoardUiTranslation(node, rawNorm, originalVal, false);
                    if (swarmTextTrans !== null && swarmTextTrans !== undefined && swarmTextTrans !== originalVal) {
                        let finalSwarmText = swarmTextTrans;
                        const leadingMatch = originalVal.match(/^\\s+/);
                        const trailingMatch = originalVal.match(/\\s+$/);
                        if (leadingMatch && !finalSwarmText.startsWith(leadingMatch[0])) {
                            finalSwarmText = leadingMatch[0] + finalSwarmText;
                        }
                        if (trailingMatch && !finalSwarmText.endsWith(trailingMatch[0])) {
                            finalSwarmText = finalSwarmText + trailingMatch[0];
                        }
                        if (finalSwarmText !== originalVal) {
                            replaceTextNode(node, finalSwarmText);
                            return;
                        }
                    }
                    if (parentEl && parentEl.childNodes.length === 1) {
                        translatedValues.set(node, originalVal);
                    }
                    return;
                }

                if (rawNorm === 'Folder' && translateAttachmentMenuFolder(node, originalVal)) return;
                if (rawNorm === 'New' && translateAutomationNewButton(node, originalVal)) return;
                if (SKILL_PICKER_SOURCE_MAP.has(rawNorm) && (translateSkillPickerNameTextNode(node, originalVal, rawNorm) || translateUsedSkillNameTextNode(node, originalVal, rawNorm))) return;
                if (COMMIT_SUMMARY_TOKEN_RE.test(rawNorm) && translateCommitSummaryTextNode(node, originalVal, rawNorm)) return;
                if (!parentContainersScanned && translateSpecialContainers(parentEl)) return;
                if (!parentContainersScanned && translateCombinedTextChildren(parentEl)) return;

                let newVal = originalVal;
                const hasRecommended = (originalVal[0] === '(' || originalVal[0] === ' ' || originalVal[0] === '\\t' || originalVal[0] === '\\n') && /^\\s*\\(Recommended\\)(?:\\s+|$)/i.test(newVal);
                if (hasRecommended) {
                    newVal = newVal.replace(/^\\s*\\(Recommended\\)(?:\\s+|$)/i, '');
                }
                const valNorm = hasRecommended ? norm(newVal) : rawNorm;
                if (!valNorm) return;

                if (!/[a-zA-Z]/.test(valNorm)) {
                    let dynNonAlpha = null;
                    if (/^[（(.。?]/.test(valNorm)) {
                        dynNonAlpha = translateFragmentedStatus(node, originalVal, hasRecommended ? valNorm : rawNorm);
                    }
                    if (dynNonAlpha === null && /^[●•·◦∙○\\u2022\\u25CF\\u25CB]/.test(valNorm)) {
                        dynNonAlpha = getBulletedStatusTranslation(valNorm);
                    }
                    if (dynNonAlpha !== null && dynNonAlpha !== undefined) {
                        newVal = dynNonAlpha;
                    }
                    if (hasRecommended) {
                        newVal = '（推荐）' + newVal;
                    }
                    if (newVal !== originalVal) {
                        const leadingMatch = originalVal.match(/^\\s+/);
                        const trailingMatch = originalVal.match(/\\s+$/);
                        if (leadingMatch && !newVal.startsWith(leadingMatch[0])) {
                            newVal = leadingMatch[0] + newVal;
                        }
                        if (trailingMatch && !newVal.endsWith(trailingMatch[0])) {
                            newVal = newVal + trailingMatch[0];
                        }
                        if (newVal !== originalVal) {
                            translatedValues.set(node, newVal);
                            node.nodeValue = newVal;
                            return;
                        }
                    }
                    if (parentEl && parentEl.childNodes.length === 1) {
                        translatedValues.set(node, originalVal);
                    }
                    return;
                }

                if (isCollapsibleActivityHeader(valNorm)) {
                    markThoughtContentSibling(node);
                    return;
                }
                const valLower = valNorm.toLowerCase();

                let dynRes;
                if ((dynRes = getAutomationScheduleRowWordTranslation(node, valNorm)) || (dynRes = getWeekdayLetterTranslation(node, valNorm))) {
                    newVal = dynRes;
                } else if (map.has(valNorm) && !/^(?:Build With\\b|All (?:automations|scheduled tasks)\\b|Allow reading\\b|No suggestions|Previous match|0 results|Visit$|Browsers?$|enabled$|in this (?:conversation|project|workspace)$|when not in a project$)/i.test(valNorm) && isIsolatedUiControlLabel(node, valNorm, originalVal)) {
                    newVal = map.get(valNorm);
                    if ((valNorm === 'Modified in' || valNorm === 'Also modified in') && /\\s$/.test(originalVal)) {
                        newVal += ' ';
                    }
                } else if ((dynRes = translateFragmentedStatus(node, originalVal, hasRecommended ? valNorm : rawNorm)) !== null) {
                    newVal = dynRes;
                } else if (valNorm.length >= 4 && (valNorm[valNorm.length - 1] === ')' || valNorm[valNorm.length - 1] === '）') && (dynRes = translateQuestionnaireOptionLabel(node, valNorm))) {
                    newVal = dynRes;
                } else if (valLower === 'now' && (dynRes = getTimestampNowTranslation(node, valNorm))) {
                    newVal = dynRes;
                } else if (valLower.startsWith('recent in ') && (dynRes = getRecentProjectSectionTranslation(node, valNorm))) {
                    newVal = dynRes;
                } else if ((valNorm[0] === '?' || valLower.startsWith('are you sure you want to delete')) && (dynRes = getDeleteTaskConfirmationTranslation(node, valNorm))) {
                    newVal = dynRes;
                } else if ((valNorm.includes('(') || valNorm.includes('+')) && (dynRes = translateWithShortcut(valNorm))) {
                    newVal = dynRes;
                } else if ((valNorm[valNorm.length - 1] === ')' || /^(?:All changes|Publish |Push|Committed |Amended |Commit|提交)/i.test(valNorm)) && (dynRes = getVersionControlUiTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valLower.includes('baseline quota') && (dynRes = getBaselineQuotaRefreshTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (/^(?:\\d|Found\\s|Killed\\s|已中止\\s|Messaged?\\s|Error\\s+from\\s|Timed\\s|Goals?\\s|View\\s|Question\\s|Side\\s+question\\s|Asked\\s)/i.test(valNorm) && (dynRes = getDynamicSubagentStatusTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valNorm[0] === '[' && (dynRes = getBracketedTaskStatusTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (/^[●•·◦∙○\\u2022\\u25CF\\u25CB]/.test(valNorm) && (dynRes = getBulletedStatusTranslation(valNorm))) {
                    newVal = dynRes;
                } else if ((dynRes = getDynamicProductUiTranslation(valNorm, node))) {
                    newVal = dynRes;
                } else if ((valLower.includes('delete') || valLower.includes('conversation') || valNorm.includes('删除') || valNorm.includes('会话')) && (dynRes = getProjectDeleteSummaryTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valNorm.includes('%') && valLower.includes('budget') && (dynRes = getCustomizationBudgetTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valLower.startsWith('artifacts') && (dynRes = getArtifactFileCountTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valLower.endsWith('to command') && (dynRes = getCommandInputStatusTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valNorm.length <= 64 && /^[\\djJtT已]/.test(valNorm) && (dynRes = getRelativeTimeTranslation(valNorm, node))) {
                    newVal = dynRes;
                } else if (valNorm.length <= 24 && (valLower.startsWith('working') || valLower.startsWith('compacting') || valNorm.startsWith('处理中') || valNorm.startsWith('工作中') || valNorm.startsWith('压缩中') || valNorm.startsWith('正在压缩')) && (dynRes = getWorkingStatusTranslation(valNorm))) {
                    markThoughtContentSibling(node);
                    newVal = dynRes;
                } else if ((valLower.startsWith('worked for') || valLower.startsWith('stopped after')) && (dynRes = getExecutionTimingTranslation(valNorm))) {
                    markThoughtContentSibling(node);
                    newVal = dynRes;
                } else if ((valLower.startsWith('searching') || valLower.startsWith('no suggestions')) && (dynRes = getSearchingStatusTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valNorm.length <= 64 && /^[\\d+（(cCsSvV评侧显查全发]/.test(valNorm) && (dynRes = getCompactCountLabelTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (valNorm.includes(':') && (valLower.includes('am') || valLower.includes('pm')) && (dynRes = getArtifactTimestampTranslation(valNorm))) {
                    newVal = dynRes;
                } else if ((valLower.includes('weekly limit') || valLower.includes('5-hour limit')) && (dynRes = getQuotaNoticeTranslation(valNorm))) {
                    newVal = dynRes;
                } else if ((valLower.includes('archived') || valNorm.includes('已归档')) && (dynRes = getArchivedConversationNoticeTranslation(valNorm))) {
                    newVal = dynRes;
                } else if (AUTOMATION_SCHEDULE_GATE_RE.test(valNorm) && (dynRes = getAutomationScheduleTranslation(valNorm, node))) {
                    newVal = dynRes;
                } else if (valNorm.length <= 10 && (dynRes = translateAutomationCustomScheduleUnit(node, valNorm))) {
                    newVal = dynRes;
                } else if (map.has(valNorm) && isIsolatedUiControlLabel(node, valNorm, originalVal)) {
                    newVal = map.get(valNorm);
                    if ((valNorm === 'Modified in' || valNorm === 'Also modified in') && /\\s$/.test(originalVal)) {
                        newVal += ' ';
                    }
                } else if (lowerMap.has(valLower) && isIsolatedUiControlLabel(node, valNorm, originalVal)) {
                    newVal = lowerMap.get(valLower);
                } else if (/^(?:Also\\s+modified|Modified)\\s+in\\s+(\\d+)\\s*(?:projects?|个?项目)$/i.test(valNorm)) {
                    const isAlso = /^Also/i.test(valNorm);
                    newVal = valNorm.replace(/^(?:Also\\s+modified|Modified)\\s+in\\s+(\\d+)\\s*(?:projects?|个?项目)$/i, (m, count) => (isAlso ? "也修改于 " : "修改于 ") + count + " 个项目");
                } else if (/^(?:Also\\s+modified|Modified)\\s+in\\s+(.+)$/i.test(valNorm)) {
                    const isAlso = /^Also/i.test(valNorm);
                    newVal = valNorm.replace(/^(?:Also\\s+modified|Modified)\\s+in\\s+(.+)$/i, (m, target) => {
                        const targetNorm = norm(target);
                        let translatedTarget = target;
                        if (/^untitled\\s+project$/i.test(targetNorm)) {
                            translatedTarget = "无标题项目";
                        } else if (/^outside\\s+of\\s+project$/i.test(targetNorm)) {
                            translatedTarget = "项目外部";
                        }
                        return (isAlso ? "也修改于 " : "修改于 ") + translatedTarget;
                    });
                } else if (/^Gemini\\s+(.+?)\\s+is now available$/i.test(valNorm)) {
                    newVal = valNorm.replace(/^Gemini\\s+(.+?)\\s+is now available$/i, (m, model) => "Gemini " + model + " 现已可用");
                } else if (/^(?:Refreshes in |Resets in |You have (?:used|hit) |Your 5-hour limit )/i.test(valNorm)) {
                    if (/^Refreshes in (\\d+) days?, (\\d+) hours?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Refreshes in (\\d+) days?, (\\d+) hours?$/i, (match, d, h) => d + " 天 " + h + " 小时后刷新");
                    } else if (/^Refreshes in (\\d+) hours?, (\\d+) minutes?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Refreshes in (\\d+) hours?, (\\d+) minutes?$/i, (match, h, m) => h + " 小时 " + m + " 分钟后刷新");
                    } else if (/^Refreshes in (\\d+) days?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Refreshes in (\\d+) days?$/i, (match, d) => d + " 天后刷新");
                    } else if (/^Refreshes in (\\d+) hours?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Refreshes in (\\d+) hours?$/i, (match, h) => h + " 小时后刷新");
                    } else if (/^Refreshes in (\\d+) minutes?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Refreshes in (\\d+) minutes?$/i, (match, m) => m + " 分钟后刷新");
                    } else if (/^Resets in <1m$/i.test(valNorm)) {
                        newVal = "不足 1 分钟后重置";
                    } else if (/^Resets in (?:(\\d+)\\s*(?:d|days?))?\\s*,?\\s*(?:(\\d+)\\s*(?:h|hours?))?\\s*,?\\s*(?:(\\d+)\\s*(?:m|mins?|minutes?))?\\s*,?\\s*(?:(\\d+)\\s*(?:s|secs?|seconds?))?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Resets in (?:(\\d+)\\s*(?:d|days?))?\\s*,?\\s*(?:(\\d+)\\s*(?:h|hours?))?\\s*,?\\s*(?:(\\d+)\\s*(?:m|mins?|minutes?))?\\s*,?\\s*(?:(\\d+)\\s*(?:s|secs?|seconds?))?$/i, (match, d, h, m, s) => {
                            let parts = [];
                            if (d) parts.push(d + " 天");
                            if (h) parts.push(h + " 小时");
                            if (m) parts.push(m + " 分钟");
                            if (s) parts.push(s + " 秒");
                            return parts.length ? parts.join(" ") + "后重置" : match;
                        });
                    } else if (/^You have used some of your weekly limit, it will fully refresh in (\\d+) days?, (\\d+) hours?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your weekly limit, it will fully refresh in (\\d+) days?, (\\d+) hours?\\.$/i, (match, d, h) => "您已使用部分每周配额，将在 " + d + " 天 " + h + " 小时后完全刷新");
                    } else if (/^You have used some of your weekly limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your weekly limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i, (match, h, m) => "您已使用部分每周配额，将在 " + h + " 小时 " + m + " 分钟后完全刷新");
                    } else if (/^You have used some of your weekly limit, it will fully refresh in (\\d+) days?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your weekly limit, it will fully refresh in (\\d+) days?\\.$/i, (match, d) => "您已使用部分每周配额，将在 " + d + " 天后完全刷新");
                    } else if (/^You have used some of your weekly limit, it will fully refresh in (\\d+) hours?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your weekly limit, it will fully refresh in (\\d+) hours?\\.$/i, (match, h) => "您已使用部分每周配额，将在 " + h + " 小时后完全刷新");
                    } else if (/^You have used some of your weekly limit, it will fully refresh in (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your weekly limit, it will fully refresh in (\\d+) minutes?\\.$/i, (match, m) => "您已使用部分每周配额，将在 " + m + " 分钟后完全刷新");
                    } else if (/^You have used some of your weekly limit, it will fully refresh in less than a minute\\.$/i.test(valNorm)) {
                        newVal = "您已使用部分每周配额，将在不到 1 分钟后完全刷新";
                    } else if (/^You have used some of your 5-hour limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your 5-hour limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i, (match, h, m) => "您已使用部分 5 小时配额，将在 " + h + " 小时 " + m + " 分钟后完全刷新");
                    } else if (/^You have used some of your 5-hour limit, it will fully refresh in (\\d+) hours?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your 5-hour limit, it will fully refresh in (\\d+) hours?\\.$/i, (match, h) => "您已使用部分 5 小时配额，将在 " + h + " 小时后完全刷新");
                    } else if (/^You have used some of your 5-hour limit, it will fully refresh in (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have used some of your 5-hour limit, it will fully refresh in (\\d+) minutes?\\.$/i, (match, m) => "您已使用部分 5 小时配额，将在 " + m + " 分钟后完全刷新");
                    } else if (/^You have used some of your 5-hour limit, it will fully refresh in less than a minute\\.$/i.test(valNorm)) {
                        newVal = "您已使用部分 5 小时配额，将在不到 1 分钟后完全刷新";
                    } else if (/^Your 5-hour limit will refresh in (\\d+) days?, (\\d+) hours?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Your 5-hour limit will refresh in (\\d+) days?, (\\d+) hours?\\.$/i, (match, d, h) => "您的 5 小时配额将在 " + d + " 天 " + h + " 小时后刷新");
                    } else if (/^Your 5-hour limit will refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Your 5-hour limit will refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i, (match, h, m) => "您的 5 小时配额将在 " + h + " 小时 " + m + " 分钟后刷新");
                    } else if (/^Your 5-hour limit will refresh in (\\d+) days?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Your 5-hour limit will refresh in (\\d+) days?\\.$/i, (match, d) => "您的 5 小时配额将在 " + d + " 天后刷新");
                    } else if (/^Your 5-hour limit will refresh in (\\d+) hours?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Your 5-hour limit will refresh in (\\d+) hours?\\.$/i, (match, h) => "您的 5 小时配额将在 " + h + " 小时后刷新");
                    } else if (/^Your 5-hour limit will refresh in (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Your 5-hour limit will refresh in (\\d+) minutes?\\.$/i, (match, m) => "您的 5 小时配额将在 " + m + " 分钟后刷新");
                    } else if (/^Your 5-hour limit will refresh in less than a minute\\.$/i.test(valNorm)) {
                        newVal = "您的 5 小时配额将在不到 1 分钟后刷新";
                    } else if (/^You have hit your 5-hour limit, it will refresh in (\\d+) days?, (\\d+) hours?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your 5-hour limit, it will refresh in (\\d+) days?, (\\d+) hours?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i, (match, d, h) => "您已达到 5 小时配额限制，将在 " + d + " 天 " + h + " 小时后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.");
                    } else if (/^You have hit your 5-hour limit, it will refresh in (\\d+) hours?, (\\d+) minutes?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your 5-hour limit, it will refresh in (\\d+) hours?, (\\d+) minutes?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i, (match, h, m) => "您已达到 5 小时配额限制，将在 " + h + " 小时 " + m + " 分钟后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.");
                    } else if (/^You have hit your 5-hour limit, it will refresh in (\\d+) days?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your 5-hour limit, it will refresh in (\\d+) days?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i, (match, d) => "您已达到 5 小时配额限制，将在 " + d + " 天后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.");
                    } else if (/^You have hit your 5-hour limit, it will refresh in (\\d+) hours?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your 5-hour limit, it will refresh in (\\d+) hours?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i, (match, h) => "您已达到 5 小时配额限制，将在 " + h + " 小时后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.");
                    } else if (/^You have hit your 5-hour limit, it will refresh in (\\d+) minutes?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your 5-hour limit, it will refresh in (\\d+) minutes?\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i, (match, m) => "您已达到 5 小时配额限制，将在 " + m + " 分钟后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.");
                    } else if (/^You have hit your 5-hour limit, it will refresh in less than a minute\\. If on a supported paid plan, you can use AI credits in the interim\\.$/i.test(valNorm)) {
                        newVal = "您已达到 5 小时配额限制，将在不到 1 分钟后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.";
                    } else if (/^You have hit your weekly limit, it will fully refresh in (\\d+) days?, (\\d+) hours?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your weekly limit, it will fully refresh in (\\d+) days?, (\\d+) hours?\\.$/i, (match, d, h) => "您已达到每周配额限制，将在 " + d + " 天 " + h + " 小时后完全刷新");
                    } else if (/^You have hit your weekly limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your weekly limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\.$/i, (match, h, m) => "您已达到每周配额限制，将在 " + h + " 小时 " + m + " 分钟后完全刷新");
                    } else if (/^You have hit your weekly limit, it will fully refresh in (\\d+) days?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your weekly limit, it will fully refresh in (\\d+) days?\\.$/i, (match, d) => "您已达到每周配额限制，将在 " + d + " 天后完全刷新");
                    } else if (/^You have hit your weekly limit, it will fully refresh in (\\d+) hours?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your weekly limit, it will fully refresh in (\\d+) hours?\\.$/i, (match, h) => "您已达到每周配额限制，将在 " + h + " 小时后完全刷新");
                    } else if (/^You have hit your weekly limit, it will fully refresh in (\\d+) minutes?\\.$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^You have hit your weekly limit, it will fully refresh in (\\d+) minutes?\\.$/i, (match, m) => "您已达到每周配额限制，将在 " + m + " 分钟后完全刷新");
                    } else if (/^You have hit your weekly limit, it will fully refresh in less than a minute\\.$/i.test(valNorm)) {
                        newVal = "您已达到每周配额限制，将在不到 1 分钟后完全刷新";
                    }
                } else if (/^Error ID:\\s*(.+)$/i.test(valNorm)) {
                    newVal = valNorm.replace(/^Error ID:\\s*(.+)$/i, (match, id) => "错误 ID: " + id);
                } else if (/^Models within this group:\\s*(.+)$/i.test(valNorm)) {
                    newVal = valNorm.replace(/^Models within this group:\\s*(.+)$/i, (match, models) => "此组内的模型: " + models);
                } else if (/^Executor is not currently running \\(error ID:\\s*(.+)\\)$/i.test(valNorm)) {
                    newVal = valNorm.replace(/^Executor is not currently running \\(error ID:\\s*(.+)\\)$/i, (match, id) => "执行器当前未运行 (错误 ID: " + id + ")");
                } else if (valNorm.endsWith(')') && /^(?:Match (?:case|whole word)|Use regular expression|(?:Previous|Next) match|Close) \\(/i.test(valNorm)) {
                    if (/^Match case \\((.+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Match case \\((.+)\\)$/i, (m, k) => "区分大小写 (" + k + ")");
                    } else if (/^Match whole word \\((.+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Match whole word \\((.+)\\)$/i, (m, k) => "全字匹配 (" + k + ")");
                    } else if (/^Use regular expression \\((.+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Use regular expression \\((.+)\\)$/i, (m, k) => "使用正则表达式 (" + k + ")");
                    } else if (/^Previous match \\((.+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Previous match \\((.+)\\)$/i, (m, k) => "上一个匹配项 (" + k + ")");
                    } else if (/^Next match \\((.+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Next match \\((.+)\\)$/i, (m, k) => "下一个匹配项 (" + k + ")");
                    } else if (/^Close \\((.+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Close \\((.+)\\)$/i, (m, k) => "关闭 (" + k + ")");
                    }
                } else if (/^Learn more about (.+)$/i.test(valNorm)) {
                    newVal = valNorm.replace(/^Learn more about (.+)$/i, (match, p) => {
                        let translatedPreset = p;
                        const pLower = p.toLowerCase().trim();
                        if (pLower === 'default') translatedPreset = "默认";
                        else if (pLower === 'full machine') translatedPreset = "全机访问";
                        else if (pLower === 'turbo mode') translatedPreset = "极速模式";
                        else if (pLower === 'custom') translatedPreset = "自定义";
                        else if (pLower === 'inherit global') translatedPreset = "继承全局";
                        else if (map.has(norm(p))) translatedPreset = map.get(norm(p));
                        else if (lowerMap.has(pLower)) translatedPreset = lowerMap.get(pLower);
                        return "了解更多关于 " + translatedPreset + " 的信息";
                    });
                } else if (/^\\d+\\s+(?:tools?|active|archived|tasks?|files?|subagents?|questions?)\\b/i.test(valNorm)) {
                    if (/^(\\d+) tools? enabled$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^(\\d+) tools? enabled$/i, (match, num) => num + " 个工具已启用");
                    } else if (/^(\\d+) active conversations?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^(\\d+) active conversations?$/i, (match, num) => num + " 个活跃会话");
                    } else if (/^(\\d+) archived conversations?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^(\\d+) archived conversations?$/i, (match, num) => num + " 个已归档会话");
                    } else if (/^(\\d+) tasks? running$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^(\\d+) tasks? running$/i, (match, num) => num + " 个任务正在运行");
                    } else if (/^(\\d+) files? changed$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^(\\d+) files? changed$/i, (match, num) => num + " 个文件已更改");
                    } else if (/^(\\d+)\\s+subagents?\\s+(running|blocked|completed|failed)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^(\\d+)\\s+subagents?\\s+(running|blocked|completed|failed)$/i, (match, num, state) => {
                            const stateLower = state.toLowerCase();
                            let stateStr = "";
                            if (stateLower === "running") stateStr = "正在运行";
                            else if (stateLower === "blocked") stateStr = "已阻塞";
                            else if (stateLower === "completed") stateStr = "已完成";
                            else if (stateLower === "failed") stateStr = "已失败";
                            return num + " 个子智能体" + stateStr;
                        });
                    } else if (/^(\\d+)\\s+questions?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^(\\d+)\\s+questions?$/i, (match, num) => num + " 个问题");
                    }
                } else if (/^(?:Show (?:\\d+)|See all \\(\\d+\\)|Send all \\(\\d+\\)|Available AI Credits:|Send feedback as\\s+|Media\\s*\\(|Updated\\s+|Individual quota reached\\.|Mark\\s+|Version\\s+|Asking\\s+\\d+|View\\s+\\d+\\s+side|Asked\\s+\\d+)/i.test(valNorm)) {
                    if (/^Show (\\d+) more(\\.\\.\\.|…)?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Show (\\d+) more(\\.\\.\\.|…)?$/i, (match, num) => "显示另外 " + num + " 个...");
                    } else if (/^Show (\\d+) breakdowns?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Show (\\d+) breakdowns?$/i, (match, num) => "显示 " + num + " 项明细");
                    } else if (/^See all \\((\\d+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^See all \\((\\d+)\\)$/i, (match, num) => "显示全部 (" + num + ")");
                    } else if (/^Send all \\((\\d+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Send all \\((\\d+)\\)$/i, (match, num) => "全部发送 (" + num + ")");
                    } else if (/^Available AI Credits: (\\d+)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Available AI Credits: (\\d+)$/i, (match, num) => "可用 AI 额度: " + num);
                    } else if (/^Send feedback as\\s+(.+)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Send feedback as\\s+(.+)$/i, (match, email) => "发送反馈身份为 " + email);
                    } else if (/^Media\\s*\\((.+)\\)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Media\\s*\\((.+)\\)$/i, (match, timeStr) => {
                            let t = timeStr.replace(/Today/i, '今天').replace(/Yesterday/i, '昨天');
                            return "媒体 (" + t + ")";
                        });
                    } else if (/^Updated\\s+(.+)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Updated\\s+(.+)$/i, (match, rest) => "更新于 " + rest);
                    } else if (/^Individual quota reached\\. Please upgrade your subscription to increase your limits\\. Resets in (.+?)\\.?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Individual quota reached\\. Please upgrade your subscription to increase your limits\\. Resets in (.+?)\\.?$/i, (match, t) => "个人配额已达上限. 请升级订阅以提高限额. 将于 " + t + " 后重置");
                    } else if (/^Mark\\s+(\\d+)\\s+conversations?\\s+as\\s+read$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Mark\\s+(\\d+)\\s+conversations?\\s+as\\s+read$/i, (match, num) => "将 " + num + " 个会话标记为已读");
                    } else if (/^Mark\\s+(\\d+)\\s+conversations?\\s+as\\s+unread$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Mark\\s+(\\d+)\\s+conversations?\\s+as\\s+unread$/i, (match, num) => "将 " + num + " 个会话标记为未读");
                    } else if (/^Mark\\s+all\\s+(?:conversations?\\s+)?as\\s+read$/i.test(valNorm)) {
                        newVal = "将所有会话标记为已读";
                    } else if (/^Mark\\s+all\\s+(?:conversations?\\s+)?as\\s+unread$/i.test(valNorm)) {
                        newVal = "将所有会话标记为未读";
                    } else if (/^Version\\s+([\\d\\.]+)$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Version\\s+([\\d\\.]+)$/i, (match, v) => "版本 " + v);
                    } else if (/^Asking\\s+(\\d+)\\s+questions?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Asking\\s+(\\d+)\\s+questions?$/i, (match, num) => "正在询问 " + num + " 个问题");
                    } else if (/^View\\s+(\\d+)\\s+side\\s+questions?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^View\\s+(\\d+)\\s+side\\s+questions?$/i, (match, num) => "查看 " + num + " 个侧边提问");
                    } else if (/^Asked\\s+(\\d+)\\s+questions?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Asked\\s+(\\d+)\\s+questions?$/i, (match, num) => "已询问 " + num + " 个问题");
                    }
                } else if (/^(?:This will (?:permanently delete|archive)|Permanently delete |Are you sure you want to delete )|(?:within it[.。]?)$/i.test(valNorm)) {
                    if (/^This will permanently delete (\\d+) active (?:conversations?|chats?)(?: and (\\d+) archived (?:conversations?|chats?))? within it\\.?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^This will permanently delete (\\d+) active (?:conversations?|chats?)(?: and (\\d+) archived (?:conversations?|chats?))? within it\\.?$/i, (match, active, archived) => {
                            if (archived) {
                                return "这将永久删除 " + active + " 个活跃会话及 " + archived + " 个已归档会话";
                            }
                            return "这将永久删除 " + active + " 个活跃会话";
                        });
                    } else if (/^This will permanently delete (\\d+) archived (?:conversations?|chats?)\\s+within it\\.?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^This will permanently delete (\\d+) archived (?:conversations?|chats?)\\s+within it\\.?$/i, (match, archived) => "这将永久删除 " + archived + " 个已归档会话");
                    } else if (/^This will archive (\\d+) active (?:conversations?|chats?)(?: and (\\d+) archived (?:conversations?|chats?))? within it\\.?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^This will archive (\\d+) active (?:conversations?|chats?)(?: and (\\d+) archived (?:conversations?|chats?))? within it\\.?$/i, (match, active, archived) => {
                            if (archived) {
                                return "这将归档其中的 " + active + " 个活跃会话及 " + archived + " 个已归档会话";
                            }
                            return "这将归档其中的 " + active + " 个活跃会话";
                        });
                    } else if (/^This will archive (\\d+)\\s*(?:active )?(?:conversations?|chats?|会话s?|个会话)(?: within it)?\\.?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^This will archive (\\d+)\\s*(?:active )?(?:conversations?|chats?|会话s?|个会话)(?: within it)?\\.?$/i, (match, count) => "这将归档其中的 " + count + " 个会话");
                    } else if (/^(?:active (?:conversations?|chats?)|个活跃会话)\\s+within it[.。]?$/i.test(valNorm)) {
                        newVal = " 个活跃会话";
                    } else if (/^(?:archived (?:conversations?|chats?)|个已归档会话)\\s+within it[.。]?$/i.test(valNorm)) {
                        newVal = " 个已归档会话";
                    } else if (/^(?:conversations?|chats?|会话s?|个会话)\\s+within it[.。]?$/i.test(valNorm)) {
                        newVal = " 个会话";
                    } else if (/^within it[.。]?$/i.test(valNorm)) {
                        const parentText = node && node.parentElement ? (getBoundedTextContent(node.parentElement, 16, 300) || '') : '';
                        if (/(?:This will permanently delete|这将永久删除|This will archive|这将归档)/i.test(parentText)) {
                            newVal = '';
                        }
                    } else if (/^This will archive$/i.test(valNorm)) {
                        newVal = "这将归档其中的 ";
                    } else if (/^Are you sure you want to delete (?:the |this )?(project|workspace|项目|工作区) (.+?)\\??$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Are you sure you want to delete (?:the |this )?(project|workspace|项目|工作区) (.+?)\\??$/i, (match, scope, name) => {
                            const scopeLabel = /^(?:workspace|工作区)$/i.test(scope) ? "工作区" : "项目";
                            return "您确定要删除" + scopeLabel + " " + name + " 吗？";
                        });
                    } else if (/^Permanently delete (.+?) including (\\d+) active conversations? and (\\d+) archived conversations?\\.?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^Permanently delete (.+?) including (\\d+) active conversations? and (\\d+) archived conversations?\\.?$/i, (match, name, active, archived) => "永久删除 " + name + "，包含 " + active + " 个活跃会话及 " + archived + " 个已归档会话");
                    } else if (/^This will permanently delete (.+?) including (\\d+) active conversations? and (\\d+) archived conversations?(?:\\. This action cannot be undone\\.)?$/i.test(valNorm)) {
                        newVal = valNorm.replace(/^This will permanently delete (.+?) including (\\d+) active conversations? and (\\d+) archived conversations?(?:\\. This action cannot be undone\\.)?$/i, (match, name, active, archived) => "这将永久删除 " + name + "，包含 " + active + " 个活跃会话及 " + archived + " 个已归档会话，此操作无法撤销");
                    }
                } else if (/^(.+?): context deadline exceeded$/i.test(valNorm)) {
                    newVal = valNorm.replace(/^(.+?): context deadline exceeded$/i, (match, prefix) => {
                        return prefix + ": 请求超时 (context deadline exceeded)";
                    });
                } else if (/^(.+?): i\\/o timeout$/i.test(valNorm)) {
                    newVal = valNorm.replace(/^(.+?): i\\/o timeout$/i, (match, prefix) => {
                        return prefix + ": I/O 超时 (i/o timeout)";
                    });
                } else if (/[a-zA-Z]{2,}/.test(valNorm)) {
                    if (valNorm.length > 21 && valNorm.includes(' ') && !unmatchedLongStrings.has(valNorm) && longScannedValues.get(node) !== originalVal && /[A-Za-z][ -~]{19,}/.test(valNorm)) {
                        longScannedValues.set(node, originalVal);
                        const beforeLong = newVal;
                        const queryWords = valNorm.toLowerCase().match(/[a-z]{4,}/g);
                        let candidateIdxs = null;
                        if (queryWords) {
                            const seenIdx = new Set();
                            for (let wi = 0; wi < queryWords.length; wi++) {
                                const bucket = longEntryWordIndex.get(queryWords[wi]);
                                if (!bucket) continue;
                                for (let bi = 0; bi < bucket.length; bi++) {
                                    const idx = bucket[bi];
                                    if (!seenIdx.has(idx)) {
                                        seenIdx.add(idx);
                                        if (!candidateIdxs) candidateIdxs = [];
                                        candidateIdxs.push(idx);
                                    }
                                }
                            }
                        }
                        if (longEntryFallback.length > 0) {
                            if (!candidateIdxs) candidateIdxs = longEntryFallback.slice();
                            else {
                                for (let fi = 0; fi < longEntryFallback.length; fi++) {
                                    candidateIdxs.push(longEntryFallback[fi]);
                                }
                            }
                        }
                        if (candidateIdxs) {
                            if (candidateIdxs.length > 1) candidateIdxs.sort((a, b) => a - b);
                            for (let ci = 0; ci < candidateIdxs.length; ci++) {
                                const [key, translated] = longEntries[candidateIdxs[ci]];
                                if (key.length < valNorm.length && valNorm.includes(key)) {
                                    newVal = replaceLongDictionaryEntry(newVal, key, translated);
                                }
                            }
                        }
                        if (newVal === beforeLong) {
                            if (unmatchedLongStrings.size > 2000) unmatchedLongStrings.clear();
                            unmatchedLongStrings.add(valNorm);
                        }
                    }

                    if (newVal.includes('是，且始终允许')) {
                        newVal = newVal.replace(/^((?:\\[\\d+\\]|\\d+[.):]?)\\s+)?是，且始终允许\\s+('.+')\\s+(in this conversation|in this project|in this workspace|when not in a project)$/i, (m, prefix, target, scope) => {
                            const sl = scope.toLowerCase();
                            const st = sl === 'in this conversation' ? '在此会话中'
                                : sl === 'in this project' ? '在此项目中'
                                : sl === 'in this workspace' ? '在此工作区中'
                                : '在不属于任何项目时';
                            return (prefix || '') + "是，且" + st + "始终允许 " + target;
                        });
                    }

                    if (/(?:5-hour|weekly)\\s+limit/i.test(newVal)) {
                        newVal = newVal.replace(/Your 5-hour limit will refresh in (\\d+) days?, (\\d+) hours?\\./gi, (match, d, h) => {
                            return "您的 5 小时配额将在 " + d + " 天 " + h + " 小时后刷新";
                        });
                        newVal = newVal.replace(/Your 5-hour limit will refresh in (\\d+) hours?, (\\d+) minutes?\\./gi, (match, h, m) => {
                            return "您的 5 小时配额将在 " + h + " 小时 " + m + " 分钟后刷新";
                        });
                        newVal = newVal.replace(/Your 5-hour limit will refresh in (\\d+) days?\\./gi, (match, d) => {
                            return "您的 5 小时配额将在 " + d + " 天后刷新";
                        });
                        newVal = newVal.replace(/Your 5-hour limit will refresh in (\\d+) hours?\\./gi, (match, h) => {
                            return "您的 5 小时配额将在 " + h + " 小时后刷新";
                        });
                        newVal = newVal.replace(/Your 5-hour limit will refresh in (\\d+) minutes?\\./gi, (match, m) => {
                            return "您的 5 小时配额将在 " + m + " 分钟后刷新";
                        });
                        newVal = newVal.replace(/You have hit your 5-hour limit, it will refresh in (\\d+) days?, (\\d+) hours?\\. If on a supported paid plan, you can use AI credits in the interim\\./gi, (match, d, h) => {
                            return "您已达到 5 小时配额限制，将在 " + d + " 天 " + h + " 小时后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.";
                        });
                        newVal = newVal.replace(/You have hit your 5-hour limit, it will refresh in (\\d+) hours?, (\\d+) minutes?\\. If on a supported paid plan, you can use AI credits in the interim\\./gi, (match, h, m) => {
                            return "您已达到 5 小时配额限制，将在 " + h + " 小时 " + m + " 分钟后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.";
                        });
                        newVal = newVal.replace(/You have hit your 5-hour limit, it will refresh in (\\d+) days?\\. If on a supported paid plan, you can use AI credits in the interim\\./gi, (match, d) => {
                            return "您已达到 5 小时配额限制，将在 " + d + " 天后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.";
                        });
                        newVal = newVal.replace(/You have hit your 5-hour limit, it will refresh in (\\d+) hours?\\. If on a supported paid plan, you can use AI credits in the interim\\./gi, (match, h) => {
                            return "您已达到 5 小时配额限制，将在 " + h + " 小时后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.";
                        });
                        newVal = newVal.replace(/You have hit your 5-hour limit, it will refresh in (\\d+) minutes?\\. If on a supported paid plan, you can use AI credits in the interim\\./gi, (match, m) => {
                            return "您已达到 5 小时配额限制，将在 " + m + " 分钟后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.";
                        });
                        newVal = newVal.replace(/You have used some of your weekly limit, it will fully refresh in (\\d+) days?, (\\d+) hours?\\./gi, (match, d, h) => {
                            return "您已使用部分每周配额，将在 " + d + " 天 " + h + " 小时后完全刷新";
                        });
                        newVal = newVal.replace(/You have used some of your weekly limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\./gi, (match, h, m) => {
                            return "您已使用部分每周配额，将在 " + h + " 小时 " + m + " 分钟后完全刷新";
                        });
                        newVal = newVal.replace(/You have used some of your weekly limit, it will fully refresh in (\\d+) days?\\./gi, (match, d) => {
                            return "您已使用部分每周配额，将在 " + d + " 天后完全刷新";
                        });
                        newVal = newVal.replace(/You have used some of your weekly limit, it will fully refresh in (\\d+) hours?\\./gi, (match, h) => {
                            return "您已使用部分每周配额，将在 " + h + " 小时后完全刷新";
                        });
                        newVal = newVal.replace(/You have used some of your weekly limit, it will fully refresh in (\\d+) minutes?\\./gi, (match, m) => {
                            return "您已使用部分每周配额，将在 " + m + " 分钟后完全刷新";
                        });
                        newVal = newVal.replace(/You have hit your weekly limit, it will fully refresh in (\\d+) days?, (\\d+) hours?\\./gi, (match, d, h) => {
                            return "您已达到每周配额限制，将在 " + d + " 天 " + h + " 小时后完全刷新";
                        });
                        newVal = newVal.replace(/You have hit your weekly limit, it will fully refresh in (\\d+) hours?, (\\d+) minutes?\\./gi, (match, h, m) => {
                            return "您已达到每周配额限制，将在 " + h + " 小时 " + m + " 分钟后完全刷新";
                        });
                        newVal = newVal.replace(/You have hit your weekly limit, it will fully refresh in (\\d+) days?\\./gi, (match, d) => {
                            return "您已达到每周配额限制，将在 " + d + " 天后完全刷新";
                        });
                        newVal = newVal.replace(/You have hit your weekly limit, it will fully refresh in (\\d+) hours?\\./gi, (match, h) => {
                            return "您已达到每周配额限制，将在 " + h + " 小时后完全刷新";
                        });
                        newVal = newVal.replace(/You have hit your weekly limit, it will fully refresh in (\\d+) minutes?\\./gi, (match, m) => {
                            return "您已达到每周配额限制，将在 " + m + " 分钟后完全刷新";
                        });
                        newVal = newVal.replace(/You have used some of your weekly limit, it will fully refresh in less than a minute\\./gi, "您已使用部分每周配额，将在不到 1 分钟后完全刷新");
                        newVal = newVal.replace(/You have hit your weekly limit, it will fully refresh in less than a minute\\./gi, "您已达到每周配额限制，将在不到 1 分钟后完全刷新");
                        newVal = newVal.replace(/Your 5-hour limit will refresh in less than a minute\\./gi, "您的 5 小时配额将在不到 1 分钟后刷新");
                        newVal = newVal.replace(/You have hit your 5-hour limit, it will refresh in less than a minute\\. If on a supported paid plan, you can use AI credits in the interim\\./gi, "您已达到 5 小时配额限制，将在不到 1 分钟后刷新. 如果使用的是受支持的付费计划，您可以在此期间使用 AI 额度.");
                    }
                    if (newVal.includes('(')) {
                        newVal = newVal.replace(/Match case \\((.+)\\)/gi, (m, k) => "区分大小写 (" + k + ")");
                        newVal = newVal.replace(/Match whole word \\((.+)\\)/gi, (m, k) => "全字匹配 (" + k + ")");
                        newVal = newVal.replace(/Use regular expression \\((.+)\\)/gi, (m, k) => "使用正则表达式 (" + k + ")");
                        newVal = newVal.replace(/Previous match \\((.+)\\)/gi, (m, k) => "上一个匹配项 (" + k + ")");
                        newVal = newVal.replace(/Next match \\((.+)\\)/gi, (m, k) => "下一个匹配项 (" + k + ")");
                        newVal = newVal.replace(/Close \\((.+)\\)/gi, (m, k) => "关闭 (" + k + ")");
                    }
                }
                if (hasRecommended) {
                    newVal = '（推荐）' + newVal;
                }
                if (newVal !== originalVal) {
                    const leadingMatch = originalVal.match(/^\\s+/);
                    const trailingMatch = originalVal.match(/\\s+$/);
                    if (leadingMatch && !newVal.startsWith(leadingMatch[0])) {
                        newVal = leadingMatch[0] + newVal;
                    }
                    if (trailingMatch && !newVal.endsWith(trailingMatch[0])) {
                        newVal = newVal + trailingMatch[0];
                    }
                    if (newVal !== originalVal) {
                        translatedValues.set(node, newVal);
                        node.nodeValue = newVal;
                        return;
                    }
                }
                if (parentEl && parentEl.childNodes.length === 1) {
                    translatedValues.set(node, originalVal);
                }
            }
        } catch (e) {}
    }

    const observer = new MutationObserver(mutations => {
        try {
            const visitedElements = new WeakSet();
            const visitedTextNodes = new WeakSet();
            for (const m of mutations) {
                if (m.type === 'childList') {
                    for (const n of m.addedNodes) translateNode(n, false, visitedElements);
                } else if (m.type === 'characterData') {
                    const t = m.target;
                    if (t && !visitedTextNodes.has(t)) {
                        visitedTextNodes.add(t);
                        translateNode(t, false, visitedElements);
                    }
                } else if (m.type === 'attributes') {
                    if (m.target && !visitedElements.has(m.target)) {
                        translateElementAttributes(m.target, m.attributeName || null);
                    }
                }
            }
        } catch (e) {}
    });

    const obsOpts = {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['placeholder', 'aria-placeholder', 'data-placeholder', 'title', 'aria-label', 'data-tooltip']
    };

    let engineStarted = false;
    const startEngine = () => {
        const target = document.body || document.documentElement;
        if (!target || engineStarted) return;

        engineStarted = true;
        try {
            translateNode(target);
            observer.observe(target, obsOpts);
        } catch (e) {}
    };

    const CONTEXT_MENU_EXACT_MAP = {
        "Rename": "重命名",
        "Mark Unread": "标记为未读",
        "Mark Read": "标记为已读",
        "Copy": "复制",
        "Split": "拆分",
        "Archive": "归档",
        "Delete": "删除",
        "Stop": "停止",
        "Pin": "置顶",
        "Unpin": "取消置顶",
        "Conversation Name": "会话名称",
        "Conversation ID": "会话 ID",
        "Project Name": "项目名称",
        "Workspace Name": "工作区名称",
        "Worktree Name": "工作树名称",
        "Split Right": "向右拆分",
        "Split Down": "向下拆分",
        "Replace with New": "替换为新会话",
        "Replace With New": "替换为新会话",
        "Remove from Split": "从拆分中移除",
        "Remove From Split": "从拆分中移除",
        "Copy File Path": "复制文件路径",
        "Copy File Name": "复制文件名称",
        "Comment": "评论",
        "Quote": "引用",
        "Add to Chat": "添加到聊天",
        "Add to Chat/Quote": "添加到聊天/引用",
        "Copy Image": "复制图片",
        "Save Image": "保存图片",
        "Open Image in New Tab": "在新标签页中打开图片",
        "Copy Image Address": "复制图片地址",
        "Copy Video": "复制视频",
        "Save Video": "保存视频",
        "Cut": "剪切",
        "Paste": "粘贴",
        "Select All": "全选",
        "Close Tab": "关闭标签页",
        "Close Other Tabs": "关闭其他标签页",
        "Close Tabs to the Left": "关闭左侧标签页",
        "Close Tabs to the Right": "关闭右侧标签页",
        "Pin Tab": "置顶标签页",
        "Unpin Tab": "取消置顶标签页",
        "Mute Tab": "静音标签页",
        "Unmute Tab": "取消静音标签页",
        "Keep Open": "保持打开",
        "Back": "后退",
        "Forward": "前进",
        "Reload": "重新加载",
        "Open in External Browser": "在外部浏览器中打开",
        "Open in Built-in Browser": "在内置浏览器中打开",
        "Open in Browser": "在浏览器中打开",
        "Open in": "打开方式",
        "Open In": "打开方式",
        "Built-in Browser (Default)": "内置浏览器 (默认)",
        "External Browser": "外部浏览器",
        "Settings": "设置",
        "Copy Message": "复制消息",
        "Undo to Here": "撤销至此处",
        "Copy Link": "复制链接",
        "Reopen Closed Tab": "重新打开关闭的标签页",
        "Move Conversation Up": "向上移动会话",
        "Move Conversation Down": "向下移动会话",
        "Background Commands": "后台命令",
        "Background Tasks": "后台任务",
        "Sort By": "排序方式",
        "Last Updated": "最近更新",
        "Last Prompt": "上次提示词",
        "Manual Order": "手动排序",
        "Custom Order": "自定义顺序",
        "Pin Entire Project": "置顶整个项目",
        "Pin Entire Workspace": "置顶整个工作区",
        "Unpin Project": "取消置顶项目",
        "Unpin Workspace": "取消置顶工作区",
        "Pin Project": "置顶项目",
        "Pin Workspace": "置顶工作区",
        "Pin This Conversation": "置顶此会话",
        "Unpin This Conversation": "取消置顶此会话",
        "Fork Conversation": "Fork 会话",
        "Fork in Current Folder": "在当前文件夹中 Fork",
        "Fork in New Git Worktree": "在新的 Git 工作树中 Fork",
        "Move to Project": "移动到项目",
        "New Project...": "新建项目...",
        "Remove from Project": "从项目中移除"
    };

    function translateContextMenuLabel(label, id) {
        if (typeof label !== 'string' || !label) return label;
        const itemId = String(id || '');
        if (/^group-(?!new$|remove$)/i.test(itemId)) return label;
        const trimmed = norm(label);
        if (!trimmed) return label;
        if (CONTEXT_MENU_EXACT_MAP[trimmed]) return CONTEXT_MENU_EXACT_MAP[trimmed];
        return label;
    }

    function translateContextMenuItems(items) {
        if (!Array.isArray(items)) return items;
        return items.map(item => {
            if (!item || typeof item !== 'object') return item;
            const next = Object.assign({}, item);
            if (typeof next.label === 'string') {
                next.label = translateContextMenuLabel(next.label, next.id);
            }
            if (Array.isArray(next.submenu)) {
                next.submenu = translateContextMenuItems(next.submenu);
            }
            if (Array.isArray(next.items)) {
                next.items = translateContextMenuItems(next.items);
            }
            return next;
        });
    }

    globalThis.__agTranslateContextMenuItems = translateContextMenuItems;

    const origAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function() {
        const sr = origAttachShadow.apply(this, arguments);
        try { observer.observe(sr, obsOpts); } catch(e) {}
        return sr;
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startEngine);
    } else {
        startEngine();
    }
    window.addEventListener('load', startEngine);
})();
${SIGNATURE_END}`;

    return jsSource
        .replace("DICT_PLACEHOLDER", () => dictJson)
        .replace("REPLACEMENT_ENTRIES_PLACEHOLDER", () => entriesJson)
        .replace("WORD_INDEX_PLACEHOLDER", () => wordIndexJson)
        .replace("FALLBACK_INDEX_PLACEHOLDER", () => fallbackJson);
}

function removeMarkedBlocks(content, startMark, endMark) {
    let cleaned = content;
    let startIdx = cleaned.indexOf(startMark);
    while (startIdx !== -1) {
        const endIdx = cleaned.indexOf(endMark, startIdx + startMark.length);
        if (endIdx === -1) break;
        cleaned = cleaned.substring(0, startIdx) + cleaned.substring(endIdx + endMark.length);
        startIdx = cleaned.indexOf(startMark);
    }
    return cleaned;
}

function cleanJsContent(content) {
    const withoutLegacy = removeMarkedBlocks(content, LEGACY_SIGNATURE_START, LEGACY_SIGNATURE_END);
    const withoutSig = removeMarkedBlocks(withoutLegacy, SIGNATURE_START, SIGNATURE_END);
    return withoutSig.replace(
        "showContextMenu: (items) => electron_1.ipcRenderer.invoke('window:show-context-menu', typeof globalThis.__agTranslateContextMenuItems === 'function' ? globalThis.__agTranslateContextMenuItems(items) : items),",
        "showContextMenu: (items) => electron_1.ipcRenderer.invoke('window:show-context-menu', items),"
    );
}

function cleanMenuJsContent(content) {
    const withoutLegacy = removeMarkedBlocks(content, LEGACY_MENU_SIGNATURE_START, LEGACY_MENU_SIGNATURE_END);
    return removeMarkedBlocks(withoutLegacy, MENU_SIGNATURE_START, MENU_SIGNATURE_END);
}

function cleanTrayJsContent(content) {
    const withoutLegacy = removeMarkedBlocks(content, LEGACY_TRAY_SIGNATURE_START, LEGACY_TRAY_SIGNATURE_END);
    return removeMarkedBlocks(withoutLegacy, TRAY_SIGNATURE_START, TRAY_SIGNATURE_END);
}

function cleanIpcHandlersJsContent(content) {
    return removeMarkedBlocks(content, IPC_CONTEXT_MENU_SIGNATURE_START, IPC_CONTEXT_MENU_SIGNATURE_END);
}

function cleanMainJsContent(content) {
    return removeMarkedBlocks(content, MAIN_SUBFRAME_SIGNATURE_START, MAIN_SUBFRAME_SIGNATURE_END)
        .replace("await electron_1.dialog.showErrorBox('WSL 设置失败', msg);", "await electron_1.dialog.showErrorBox('WSL setup failed', msg);")
        .replace("`未能将服务端安装至 WSL 分发版 \"${WSL_DISTRO}\"：\\n${err.message}`", "`Failed to install the server into WSL distro \"${WSL_DISTRO}\":\\n${err.message}`");
}

function cleanUtilsJsContent(content) {
    return removeMarkedBlocks(content, UTILS_SUBFRAME_SIGNATURE_START, UTILS_SUBFRAME_SIGNATURE_END);
}

let wasAppRunning = false;

function getPosixTargetUid() {
    const sudoUidText = String(process.env.SUDO_UID || '');
    if (/^\d+$/.test(sudoUidText)) return Number(sudoUidText);
    return typeof process.getuid === 'function' ? process.getuid() : null;
}

function getPosixProcessTable() {
    try {
        const stdout = child_process.execFileSync(
            'ps',
            ['-eo', 'pid=,ppid=,uid=,stat=,comm=,args='],
            { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
        );
        return stdout.split(/\r?\n/).map(line => {
            const match = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)(?:\s+(.*))?$/);
            if (!match) return null;
            return {
                pid: Number(match[1]),
                ppid: Number(match[2]),
                uid: Number(match[3]),
                stat: match[4],
                comm: match[5],
                args: match[6] || ''
            };
        }).filter(Boolean);
    } catch (e) {
        return [];
    }
}

function isPosixAntigravityMainProcess(entry, targetUid = getPosixTargetUid()) {
    if (targetUid !== null && entry.uid !== targetUid) return false;
    if (/(?:^|\s)--type(?:=|\s)/i.test(entry.args)) return false;
    if (/(?:^|\s)--import(?:=|\s)/i.test(entry.args)) return false;

    const commBase = path.basename(entry.comm).toLowerCase();
    if (commBase === 'antigravity' || commBase === 'antigravity-app') return true;

    return /^\s*\/.*\/Antigravity\.app\/Contents\/MacOS\/Antigravity(?:\s|$)/i.test(entry.args);
}

function getPosixAntigravityMainProcesses(processTable = getPosixProcessTable()) {
    const targetUid = getPosixTargetUid();
    return processTable.filter(entry => isPosixAntigravityMainProcess(entry, targetUid));
}

function collectPosixProcessTreePids(processTable, rootPids) {
    const collected = new Set(rootPids);
    let changed = true;
    while (changed) {
        changed = false;
        for (const entry of processTable) {
            if (!collected.has(entry.ppid) || collected.has(entry.pid)) continue;
            collected.add(entry.pid);
            changed = true;
        }
    }
    return collected;
}

function refreshPosixProcessTree(trackedPids) {
    const processTable = getPosixProcessTable();
    const expanded = collectPosixProcessTreePids(processTable, trackedPids);
    for (const pid of expanded) trackedPids.add(pid);
    return processTable.filter(entry => {
        return trackedPids.has(entry.pid) && !entry.stat.toUpperCase().startsWith('Z');
    });
}

function sleepSync(milliseconds) {
    const waitArray = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(waitArray, 0, 0, milliseconds);
}

function signalPosixProcesses(processEntries, signal) {
    for (const entry of processEntries) {
        try {
            process.kill(entry.pid, signal);
        } catch (e) {
            if (e.code !== 'ESRCH') {
                console.warn("[警告] 无法向进程 " + entry.pid + " (" + entry.comm + ") 发送 " + signal + ": " + e.message);
            }
        }
    }
}

function waitForPosixProcessTreeExit(trackedPids, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let remaining = refreshPosixProcessTree(trackedPids);
    while (remaining.length > 0 && Date.now() < deadline) {
        sleepSync(100);
        remaining = refreshPosixProcessTree(trackedPids);
    }
    return remaining;
}

function checkIfAppIsRunning() {
    try {
        if (process.platform === 'win32') {
            const stdout = child_process.execSync('tasklist /fi "imagename eq Antigravity.exe" /nh', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            return stdout.toLowerCase().includes('antigravity.exe');
        } else {
            const processTable = getPosixProcessTable();
            if (processTable.length === 0) return true;
            return getPosixAntigravityMainProcesses(processTable).length > 0;
        }
    } catch (e) {
    }
    return false;
}

function closeAntigravityProcesses() {
    console.log("[1] 检测到 Antigravity 客户端正在运行，正在等待客户端完整退出...");
    try {
        if (process.platform === 'win32') {
            child_process.execSync('taskkill /f /im Antigravity.exe /t >nul 2>nul');
            sleepSync(1500);
            return true;
        }
    } catch (e) {
        console.error("[错误] 关闭 Antigravity 失败: " + e.message);
        return false;
    }

    const platformLabel = process.platform === 'darwin' ? 'macOS' : 'Linux';
    const processTable = getPosixProcessTable();
    if (processTable.length === 0) {
        console.error(`[错误] 无法读取 ${platformLabel} 进程列表，已停止汉化以避免覆盖运行中的客户端文件。`);
        return false;
    }
    const mainProcesses = getPosixAntigravityMainProcesses(processTable);
    if (mainProcesses.length === 0) return true;

    const trackedPids = collectPosixProcessTreePids(
        processTable,
        mainProcesses.map(entry => entry.pid)
    );
    const mainPids = new Set(mainProcesses.map(entry => entry.pid));

    signalPosixProcesses(mainProcesses, 'SIGTERM');
    let remaining = waitForPosixProcessTreeExit(trackedPids, 10000);

    if (remaining.length > 0) {
        const remainingMainProcesses = remaining.filter(entry => mainPids.has(entry.pid));
        if (remainingMainProcesses.length > 0) {
            console.log("[等待] Antigravity 主进程仍在关闭，正在再次请求正常退出...");
            signalPosixProcesses(remainingMainProcesses, 'SIGTERM');
            remaining = waitForPosixProcessTreeExit(trackedPids, 5000);
        }
    }

    if (remaining.length > 0 && !remaining.some(entry => mainPids.has(entry.pid))) {
        console.log("[等待] 主程序已退出，正在关闭 " + remaining.length + " 个遗留后台进程...");
        signalPosixProcesses(remaining, 'SIGTERM');
        remaining = waitForPosixProcessTreeExit(trackedPids, 5000);
    }

    if (remaining.length > 0) {
        const summary = remaining
            .slice(0, 8)
            .map(entry => entry.pid + " (" + entry.comm + ")")
            .join(', ');
        console.error("[错误] Antigravity 未能完整退出，已停止汉化以保护正在运行的客户端。");
        console.error("[错误] 仍在运行: " + summary + (remaining.length > 8 ? ' ...' : ''));
        console.error("[提示] 请确认客户端和相关后台任务已结束后重新运行安装脚本。");
        return false;
    }

    console.log("[√] Antigravity 主程序及后台进程已完整退出。");
    return true;
}

function detectInstallationDir(manualDir, options = {}) {
    const quiet = Boolean(options && options.quiet);
    const hasAntigravityResources = (candidate) => {
        return fs.existsSync(path.join(candidate, "resources", "app.asar")) ||
            fs.existsSync(path.join(candidate, "resources", "app.asar.bak")) ||
            fs.existsSync(path.join(candidate, "app.asar")) ||
            fs.existsSync(path.join(candidate, "app.asar.bak")) ||
            fs.existsSync(path.join(candidate, "Contents", "Resources", "app.asar")) ||
            fs.existsSync(path.join(candidate, "Contents", "Resources", "app.asar.bak")) ||
            fs.existsSync(path.join(candidate, "resources", "app", "product.json"));
    };

    if (manualDir) {
        if (fs.existsSync(manualDir)) {
            let resolved = path.resolve(manualDir);
            if (fs.statSync(resolved).isFile() && resolved.endsWith('app.asar')) {
                resolved = path.dirname(resolved);
            }
            if (!hasAntigravityResources(resolved) && fs.statSync(resolved).isDirectory()) {
                try {
                    const subItems = fs.readdirSync(resolved);
                    for (const sub of subItems) {
                        const subPath = path.join(resolved, sub);
                        if (fs.existsSync(subPath) && fs.statSync(subPath).isDirectory() && hasAntigravityResources(subPath)) {
                            return path.resolve(subPath);
                        }
                    }
                } catch (e) {}
            }
            return resolved;
        } else {
            if (quiet) return null;
            console.error(`[错误] 手动指定的路径不存在: ${manualDir}`);
            process.exit(1);
        }
    }

    const candidates = [];
    const seenCandidates = new Set();
    const addCandidate = (candidate) => {
        if (!candidate) return;
        const normalized = path.resolve(candidate);
        const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
        if (!seenCandidates.has(key)) {
            candidates.push(normalized);
            seenCandidates.add(key);
        }
    };

    addCandidate(process.env.ANTIGRAVITY_INSTALL_DIR);
    addCandidate(process.env.ANTIGRAVITY_HOME);

    if (process.platform === 'win32') {
        const registryRoots = [
            'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
            'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
            'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
        ];
        for (const root of registryRoots) {
            try {
                const output = child_process.execSync(`reg query "${root}" /s /f Antigravity /d`, { encoding: 'utf-8', stdio: 'pipe' });
                for (const line of output.split(/\r?\n/)) {
                    const match = line.match(/^\s*(InstallLocation|DisplayIcon)\s+REG_\w+\s+(.+)$/i);
                    if (!match) continue;
                    let value = match[2].trim().replace(/^"|"$/g, '');
                    if (/Antigravity\.exe/i.test(value)) {
                        value = path.dirname(value);
                    }
                    addCandidate(value);
                }
            } catch (e) {
            }
        }
        const driveLetters = ['C', 'D', 'E', 'F'];
        for (const drive of driveLetters) {
            addCandidate(`${drive}:\\Programs\\Antigravity`);
            addCandidate(`${drive}:\\Antigravity`);
        }
        addCandidate("C:\\Program Files\\Antigravity");
        addCandidate("C:\\Program Files (x86)\\Antigravity");
        const localAppdata = process.env.LOCALAPPDATA;
        if (localAppdata) {
            addCandidate(path.join(localAppdata, 'antigravity'));
            addCandidate(path.join(localAppdata, 'Programs', 'antigravity'));
        }
    } else if (process.platform === 'darwin') {
        const homeDirs = [];
        if (process.env.HOME) homeDirs.push(process.env.HOME);
        if (process.env.SUDO_USER && process.env.SUDO_USER !== 'root') {
            const sudoHome = path.join('/Users', process.env.SUDO_USER);
            if (fs.existsSync(sudoHome) && !homeDirs.includes(sudoHome)) {
                homeDirs.push(sudoHome);
            }
        }
        addCandidate('/Applications/Antigravity.app');
        for (const h of homeDirs) {
            addCandidate(path.join(h, 'Applications', 'Antigravity.app'));
        }
        try {
            const mdfindOut = child_process.execSync('mdfind "kMDItemFSName == \'Antigravity.app\'" 2>/dev/null', { encoding: 'utf-8' });
            for (const line of mdfindOut.split(/\r?\n/)) {
                const trimmed = line.trim();
                if (trimmed && !trimmed.includes('/.Trash') && !trimmed.includes('/.Trashes') && !trimmed.startsWith('/Volumes/')) {
                    addCandidate(trimmed);
                }
            }
        } catch (e) {}
    } else {
        const homeDirs = [];
        if (process.env.HOME) homeDirs.push(process.env.HOME);
        if (process.env.SUDO_USER && process.env.SUDO_USER !== 'root') {
            let sudoHome = '';
            try {
                const getent = child_process.execSync(`getent passwd "${process.env.SUDO_USER}" 2>/dev/null`, { encoding: 'utf-8' }).trim();
                if (getent) {
                    const parts = getent.split(':');
                    if (parts.length >= 6 && parts[5]) {
                        sudoHome = parts[5];
                    }
                }
            } catch (e) {}
            if (!sudoHome) {
                sudoHome = path.join('/home', process.env.SUDO_USER);
            }
            if (fs.existsSync(sudoHome) && !homeDirs.includes(sudoHome)) {
                homeDirs.push(sudoHome);
            }
        }

        const isRunningAsRoot = typeof process.getuid === 'function' && process.getuid() === 0;

        const addHomeCandidates = () => {
            for (const homeDir of homeDirs) {
                addCandidate(path.join(homeDir, '.local', 'share', 'antigravity'));
                addCandidate(path.join(homeDir, '.local', 'share', 'Antigravity'));
                addCandidate(path.join(homeDir, 'antigravity'));
                addCandidate(path.join(homeDir, 'Antigravity'));
                addCandidate(path.join(homeDir, '.local', 'share', 'flatpak', 'app', 'com.antigravity', 'current', 'active', 'files', 'share', 'antigravity'));
            }
            for (const homeDir of homeDirs) {
                const userDesktopFiles = [
                    path.join(homeDir, '.local', 'share', 'applications', 'antigravity-app.desktop'),
                    path.join(homeDir, '.local', 'share', 'applications', 'antigravity.desktop'),
                    path.join(homeDir, '.local', 'share', 'applications', 'Antigravity.desktop')
                ];
                for (const df of userDesktopFiles) {
                    if (fs.existsSync(df)) {
                        try {
                            const content = fs.readFileSync(df, 'utf-8');
                            const execMatch = content.match(/^Exec=(.*)$/m);
                            if (execMatch && execMatch[1]) {
                                let execPath = execMatch[1].trim().split(/\s+/)[0].replace(/^"|"$/g, '');
                                if (fs.existsSync(execPath)) {
                                    try { execPath = fs.realpathSync(execPath); } catch (e) {}
                                    addCandidate(path.dirname(execPath));
                                }
                            }
                        } catch (e) {}
                    }
                }
            }
        };

        const addSystemCandidates = () => {
            try {
                const whichOut = child_process.execSync(
                    'command -v antigravity-app 2>/dev/null || which antigravity-app 2>/dev/null || command -v antigravity 2>/dev/null || which antigravity 2>/dev/null || command -v agy 2>/dev/null || which agy 2>/dev/null || command -v Antigravity 2>/dev/null || which Antigravity 2>/dev/null',
                    { encoding: 'utf-8' }
                ).trim();
                if (whichOut && fs.existsSync(whichOut)) {
                    let realP = whichOut;
                    try { realP = fs.realpathSync(whichOut); } catch (e) {}
                    addCandidate(path.dirname(realP));
                    try {
                        if (fs.statSync(realP).size <= 64 * 1024) {
                            const fileContent = fs.readFileSync(realP, 'utf-8');
                            const scriptMatch = fileContent.match(/(?:\/opt|\/usr|\/home\/[^\s'"]+)\/[^\s'"]*antigravity[^\s'"]*/i);
                            if (scriptMatch && fs.existsSync(scriptMatch[0])) {
                                let target = scriptMatch[0];
                                try { target = fs.realpathSync(target); } catch (e) {}
                                addCandidate(fs.statSync(target).isDirectory() ? target : path.dirname(target));
                            }
                        }
                    } catch (e) {}
                }
            } catch (e) {}

            const desktopFiles = [
                '/usr/share/applications/antigravity-app.desktop',
                '/usr/share/applications/antigravity.desktop',
                '/usr/share/applications/Antigravity.desktop',
                '/usr/local/share/applications/antigravity-app.desktop',
                '/usr/local/share/applications/antigravity.desktop',
                '/usr/local/share/applications/Antigravity.desktop'
            ];
            for (const df of desktopFiles) {
                if (fs.existsSync(df)) {
                    try {
                        const content = fs.readFileSync(df, 'utf-8');
                        const execMatch = content.match(/^Exec=(.*)$/m);
                        if (execMatch && execMatch[1]) {
                            let execPath = execMatch[1].trim().split(/\s+/)[0].replace(/^"|"$/g, '');
                            if (fs.existsSync(execPath)) {
                                try { execPath = fs.realpathSync(execPath); } catch (e) {}
                                addCandidate(path.dirname(execPath));
                            }
                        }
                    } catch (e) {}
                }
            }

            addCandidate('/opt/antigravity/Antigravity-x64');
            addCandidate('/opt/antigravity/antigravity-x64');
            addCandidate('/opt/Antigravity/Antigravity-x64');
            addCandidate('/opt/antigravity');
            addCandidate('/opt/Antigravity');
            addCandidate('/usr/local/share/antigravity');
            addCandidate('/usr/local/share/Antigravity');
            addCandidate('/usr/share/antigravity');
            addCandidate('/usr/share/Antigravity');
            addCandidate('/usr/lib/antigravity');
            addCandidate('/usr/lib/Antigravity');
            addCandidate('/snap/antigravity/current');
            addCandidate('/snap/antigravity/current/usr/share/antigravity');
            addCandidate('/var/lib/flatpak/app/com.antigravity/current/active/files/share/antigravity');
        };

        if (isRunningAsRoot) {
            addSystemCandidates();
            addHomeCandidates();
        } else {
            addHomeCandidates();
            addSystemCandidates();
        }
    }

    for (const p of candidates) {
        if (fs.existsSync(p)) {
            if (hasAntigravityResources(p)) {
                if (!quiet) console.log(`[探测] 成功自动识别到 Antigravity 安装目录: ${p}`);
                return path.resolve(p);
            }
            try {
                if (fs.statSync(p).isDirectory()) {
                    const subItems = fs.readdirSync(p);
                    for (const sub of subItems) {
                        const subPath = path.join(p, sub);
                        if (fs.existsSync(subPath) && fs.statSync(subPath).isDirectory() && hasAntigravityResources(subPath)) {
                            if (!quiet) console.log(`[探测] 成功自动识别到 Antigravity 安装目录: ${subPath}`);
                            return path.resolve(subPath);
                        }
                    }
                }
            } catch (e) {}
        }
    }

    if (quiet) return null;
    console.error("[错误] 未找到默认安装目录，请使用 --install-dir 手动指定您的安装路径！");
    process.exit(1);
}

function runCommandSync(cmd, args) {
    try {
        if (Array.isArray(args)) {
            const res = child_process.spawnSync(cmd, args, { encoding: 'utf-8', stdio: 'pipe' });
            if (res.error) throw res.error;
            return {
                success: res.status === 0,
                stdout: res.stdout || '',
                stderr: res.stderr || ''
            };
        }
        const out = child_process.execSync(cmd, { encoding: 'utf-8', stdio: 'pipe' });
        return { success: true, stdout: out, stderr: '' };
    } catch (e) {
        return { success: false, stdout: e.stdout || '', stderr: e.stderr || e.message };
    }
}

function reportWritePermissionError(resourcesDir, error, action, entryScript = 'install.sh') {
    const detail = error && (error.code || error.message);
    console.error(`\n[权限不足] 无法${action} Antigravity 安装目录: ${resourcesDir}`);
    if (detail) console.error(`[详情] ${detail}`);

    if (process.platform === 'win32') {
        console.error("[提示] 请右键安装脚本并选择“以管理员身份运行”，然后重试。");
    } else {
        console.error("[提示] 此安装位于系统目录，需要管理员权限。请完全退出客户端后，在汉化包目录运行：");
        console.error(`  sudo ./${entryScript}`);
    }
}

function findMacAppBundle(resourcesDir) {
    if (!resourcesDir) return null;
    let current = path.resolve(resourcesDir);
    while (current && current !== path.dirname(current)) {
        if (current.toLowerCase().endsWith('.app') && fs.existsSync(current)) {
            return current;
        }
        current = path.dirname(current);
    }
    return null;
}

function canWriteAntigravityResources(resourcesDir, entryScript) {
    const asarPath = path.join(resourcesDir, "app.asar");
    const bakPath = path.join(resourcesDir, "app.asar.bak");
    if (!fs.existsSync(asarPath) && !fs.existsSync(bakPath)) return true;

    try {
        fs.accessSync(resourcesDir, fs.constants.W_OK | fs.constants.X_OK);
        if (fs.existsSync(asarPath)) {
            fs.accessSync(asarPath, fs.constants.R_OK | fs.constants.W_OK);
        }
        if (fs.existsSync(bakPath)) {
            fs.accessSync(bakPath, fs.constants.R_OK | fs.constants.W_OK);
        }
        if (process.platform === 'darwin') {
            const targetApp = findMacAppBundle(resourcesDir);
            if (targetApp) {
                fs.accessSync(targetApp, fs.constants.W_OK | fs.constants.X_OK);
            }
        }
        return true;
    } catch (e) {
        reportWritePermissionError(resourcesDir, e, '写入', entryScript);
        return false;
    }
}

function resignAppOnMac(resourcesDir) {
    if (process.platform !== 'darwin') return true;

    let targetApp = findMacAppBundle(resourcesDir);
    if (!targetApp) {
        console.warn("[警告] 未能识别到 Antigravity.app 目录结构，跳过 macOS 重签名。");
        return true;
    }
    try {
        targetApp = fs.realpathSync(targetApp);
    } catch (e) {}

    console.log(`[签名] 正在清理 macOS 隔离属性并执行自签名: ${targetApp}`);
    const xattrRes = runCommandSync('xattr', ['-cr', targetApp]);
    if (!xattrRes.success) {
        console.warn(`[警告] 清理 quarantine 属性时出现提示: ${xattrRes.stderr || xattrRes.stdout}`);
    }

    // 由内而外（Inside-Out）优先重签内部 Frameworks / Dylibs / Helpers，
    // 嵌套的 .framework 与 .app 需带上 --deep 确保其内部动态库及辅助程序完成签名，
    // 避免顶层签名时遗留旧签名导致 dyld 报签名/校验不一致。
    const frameworksDir = path.join(targetApp, 'Contents', 'Frameworks');
    if (fs.existsSync(frameworksDir)) {
        try {
            const entries = fs.readdirSync(frameworksDir);
            for (const entry of entries) {
                const fullPath = path.join(frameworksDir, entry);
                if (entry.endsWith('.framework') || entry.endsWith('.app')) {
                    const res = runCommandSync('codesign', ['--force', '--deep', '--sign', '-', fullPath]);
                    if (!res.success) {
                        console.warn(`[警告] 重签内部组件 ${entry} 出现提示: ${res.stderr || res.stdout}`);
                    }
                } else if (entry.endsWith('.dylib')) {
                    const res = runCommandSync('codesign', ['--force', '--sign', '-', fullPath]);
                    if (!res.success) {
                        console.warn(`[警告] 重签内部动态库 ${entry} 出现提示: ${res.stderr || res.stdout}`);
                    }
                }
            }
        } catch (e) {
            console.warn(`[警告] 遍历 Frameworks 目录失败: ${e.message}`);
        }
    }

    // 注意：绝不能传入 --preserve-metadata=flags,runtime！
    // 否则会保留 Hardened Runtime（硬化运行时），而硬化运行时默认强制执行 Library Validation（库校验）；
    // 在本地自签名（ad-hoc，-）缺少 Apple Team ID 的情况下，dyld 会因 Team ID 不一致在启动阶段直接终止进程闪退（SIGABRT）。
    const signRes = runCommandSync('codesign', [
        '--force',
        '--deep',
        '--sign',
        '-',
        targetApp
    ]);
    if (!signRes.success) {
        console.error(`[错误] macOS 应用签名失败。`);
        console.error(`详情: ${signRes.stderr}\n${signRes.stdout}`);
        console.error(`[提示] 请检查是否已安装 Xcode Command Line Tools (xcode-select --install)。`);
        return false;
    }

    console.log(`[√] macOS 应用自签名成功！`);
    return true;
}

class AsarArchive {
    static align4(n) {
        return (n + 3) & ~3;
    }

    static readHeader(asarPath) {
        const fd = fs.openSync(asarPath, 'r');
        try {
            const sizeBuf = Buffer.alloc(8);
            fs.readSync(fd, sizeBuf, 0, 8, 0);

            const headerSize = sizeBuf.readUInt32LE(4);
            const headerBuf = Buffer.alloc(headerSize);
            fs.readSync(fd, headerBuf, 0, headerSize, 8);

            const jsonLen = headerBuf.readUInt32LE(4);
            const jsonStr = headerBuf.slice(8, 8 + jsonLen).toString('utf8');
            const header = JSON.parse(jsonStr);
            const baseOffset = 8 + headerSize;
            return { header, baseOffset, headerSize, jsonLen };
        } finally {
            fs.closeSync(fd);
        }
    }

    static createHeaderBuffer(headerJson) {
        const jsonBuf = Buffer.from(headerJson, 'utf8');
        const jsonLen = jsonBuf.length;
        const alignedJsonLen = this.align4(jsonLen);

        const headerPayloadSize = 4 + alignedJsonLen;
        const headerBuf = Buffer.alloc(4 + headerPayloadSize);
        headerBuf.writeUInt32LE(headerPayloadSize, 0);
        headerBuf.writeUInt32LE(jsonLen, 4);
        jsonBuf.copy(headerBuf, 8);

        const sizeBuf = Buffer.alloc(8);
        sizeBuf.writeUInt32LE(4, 0);
        sizeBuf.writeUInt32LE(headerBuf.length, 4);

        return Buffer.concat([sizeBuf, headerBuf]);
    }

    static readFile(sourceAsar, relPath) {
        const { header, baseOffset } = this.readHeader(sourceAsar);
        const parts = relPath.replace(/\\/g, '/').split('/');
        let cur = header.files;
        for (const p of parts) {
            if (!cur || !cur[p]) return null;
            cur = cur[p].files ? cur[p].files : cur[p];
        }
        if (cur.unpacked) {
            const unpackedPath = path.join(`${sourceAsar}.unpacked`, ...parts);
            if (fs.existsSync(unpackedPath)) return fs.readFileSync(unpackedPath);
            return null;
        }
        if (cur.offset === undefined || cur.size === undefined) return null;
        const fd = fs.openSync(sourceAsar, 'r');
        try {
            const buf = Buffer.alloc(cur.size);
            fs.readSync(fd, buf, 0, cur.size, baseOffset + parseInt(cur.offset));
            return buf;
        } finally {
            fs.closeSync(fd);
        }
    }

    static patchArchive(sourceAsar, targetAsar, filePatches) {
        const { header, baseOffset } = this.readHeader(sourceAsar);
        const srcFd = fs.openSync(sourceAsar, 'r');
        let destFd = null;

        try {
            const fileEntries = [];
            function walk(dir, currentPath) {
                for (const [name, entry] of Object.entries(dir)) {
                    const fullPath = currentPath ? `${currentPath}/${name}` : name;
                    if (entry.files) {
                        walk(entry.files, fullPath);
                    } else {
                        fileEntries.push({ path: fullPath, entry });
                    }
                }
            }
            walk(header.files, '');

            const existingPaths = new Set(fileEntries.map(f => f.path));
            const packedFiles = fileEntries.filter(f => !f.entry.unpacked && f.entry.offset !== undefined);
            packedFiles.sort((a, b) => parseInt(a.entry.offset) - parseInt(b.entry.offset));

            for (const item of packedFiles) {
                item.oldOffset = parseInt(item.entry.offset);
                item.oldSize = item.entry.size;
                const patch = filePatches[item.path];
                if (patch !== undefined && patch !== null) {
                    const patchBuf = Buffer.isBuffer(patch) ? patch : Buffer.from(patch, 'utf8');
                    item.patchBuffer = patchBuf;
                    item.entry.size = patchBuf.length;
                }
            }

            for (const [rawPatchPath, patch] of Object.entries(filePatches)) {
                const patchPath = rawPatchPath.replace(/\\/g, '/').replace(/^\/+/, '');
                if (!patchPath || existingPaths.has(patchPath) || patch === undefined || patch === null) continue;
                const parts = patchPath.split('/');
                let dir = header.files;
                for (let i = 0; i < parts.length - 1; i++) {
                    const seg = parts[i];
                    if (!dir[seg] || !dir[seg].files) {
                        dir[seg] = { files: {} };
                    }
                    dir = dir[seg].files;
                }
                const fileName = parts[parts.length - 1];
                const patchBuf = Buffer.isBuffer(patch) ? patch : Buffer.from(patch, 'utf8');
                const newEntry = { size: patchBuf.length, offset: '0' };
                dir[fileName] = newEntry;
                existingPaths.add(patchPath);
                packedFiles.push({
                    path: patchPath,
                    entry: newEntry,
                    oldOffset: 0,
                    oldSize: 0,
                    patchBuffer: patchBuf
                });
            }

            let currentOffset = BigInt(0);
            for (const item of packedFiles) {
                item.entry.offset = currentOffset.toString();
                currentOffset += BigInt(item.entry.size);
            }

            const newHeaderBuf = this.createHeaderBuffer(JSON.stringify(header));
            destFd = fs.openSync(targetAsar, 'w');
            fs.writeSync(destFd, newHeaderBuf, 0, newHeaderBuf.length, 0);

            let writePos = newHeaderBuf.length;
            const copyBufSize = 256 * 1024;
            const copyBuf = Buffer.alloc(copyBufSize);

            for (const item of packedFiles) {
                if (item.patchBuffer) {
                    fs.writeSync(destFd, item.patchBuffer, 0, item.patchBuffer.length, writePos);
                    writePos += item.patchBuffer.length;
                } else {
                    let remaining = item.oldSize;
                    let readPos = baseOffset + item.oldOffset;
                    while (remaining > 0) {
                        const toRead = Math.min(remaining, copyBufSize);
                        fs.readSync(srcFd, copyBuf, 0, toRead, readPos);
                        fs.writeSync(destFd, copyBuf, 0, toRead, writePos);
                        readPos += toRead;
                        writePos += toRead;
                        remaining -= toRead;
                    }
                }
            }
        } finally {
            if (srcFd) fs.closeSync(srcFd);
            if (destFd) fs.closeSync(destFd);
        }
    }
}

function compareSemver(v1, v2) {
    if (!v1 || !v2) return 0;
    const parse = (v) => String(v).split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
    const a = parse(v1);
    const b = parse(v2);
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) {
        const diff = (a[i] || 0) - (b[i] || 0);
        if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
}

function readAsarMetadata(asarFilePath) {
    if (!fs.existsSync(asarFilePath)) {
        return { exists: false, valid: false, version: null, isLocalized: false };
    }
    try {
        let version = null;
        const pkgBuf = AsarArchive.readFile(asarFilePath, "package.json");
        if (pkgBuf) {
            try {
                const pkg = JSON.parse(pkgBuf.toString('utf-8'));
                if (pkg && typeof pkg.version === 'string' && pkg.version.trim()) {
                    version = pkg.version.trim();
                }
            } catch (e) { /* ignore invalid package.json */ }
        }
        const preloadBuf = AsarArchive.readFile(asarFilePath, "dist/preload.js");
        if (!preloadBuf) {
            return { exists: true, valid: false, version, isLocalized: false };
        }
        const preloadContent = preloadBuf.toString('utf-8');
        const isLocalized = preloadContent.includes(SIGNATURE_START) || preloadContent.includes(LEGACY_SIGNATURE_START);
        return { exists: true, valid: true, version, isLocalized };
    } catch (e) {
        return { exists: true, valid: false, version: null, isLocalized: false };
    }
}

function installLocalization(resourcesDir) {
    const asarPath = path.join(resourcesDir, "app.asar");
    const bakPath = path.join(resourcesDir, "app.asar.bak");

    if (!fs.existsSync(asarPath) && !fs.existsSync(bakPath)) {
        console.error(`[错误] 未在资源目录中找到 app.asar: ${resourcesDir}`);
        return false;
    }

    if (!fs.existsSync(bakPath)) {
        console.log(`[备份] 正在创建官方原始包备份: app.asar.bak ...`);
        try {
            fs.copyFileSync(asarPath, bakPath);
            console.log(`[备份] 备份成功！`);
        } catch (e) {
            if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') {
                reportWritePermissionError(resourcesDir, e, '备份到');
            } else {
                console.error(`[错误] 创建 app.asar.bak 备份失败: ${e.message}`);
            }
            return false;
        }
    } else if (fs.existsSync(asarPath)) {
        const asarMeta = readAsarMetadata(asarPath);
        const bakMeta = readAsarMetadata(bakPath);
        const versionUpgraded = Boolean(
            asarMeta.valid && bakMeta.valid &&
            asarMeta.version && bakMeta.version &&
            compareSemver(asarMeta.version, bakMeta.version) > 0
        );
        const shouldRefreshBackup =
            (asarMeta.valid && !asarMeta.isLocalized) ||
            versionUpgraded;

        if (shouldRefreshBackup) {
            if (asarMeta.version && bakMeta.version && asarMeta.version !== bakMeta.version) {
                console.log(`[备份] 检测到客户端已更新 (${bakMeta.version} -> ${asarMeta.version})，正在刷新 app.asar.bak...`);
            } else {
                console.log(`[备份] 检测到当前 app.asar 为未汉化的官方原始包，正在刷新 app.asar.bak...`);
            }
            try {
                fs.copyFileSync(asarPath, bakPath);
                console.log(`[备份] 备份更新成功！`);
            } catch (e) {
                if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') {
                    reportWritePermissionError(resourcesDir, e, '更新备份到');
                } else {
                    console.error(`[错误] 更新 app.asar.bak 备份失败: ${e.message}`);
                }
                return false;
            }
        }
    }

    const sourceAsar = fs.existsSync(bakPath) ? bakPath : asarPath;
    console.log(`[读取] 正在解析应用包元数据...`);

    const filePatches = {};

    // 1. dist/preload.js
    const preloadBuf = AsarArchive.readFile(sourceAsar, "dist/preload.js");
    if (!preloadBuf) {
        console.error(`[错误] 未能在应用包中找到 dist/preload.js`);
        return false;
    }

    console.log(`[修改] 正在向 preload.js 注入汉化代码...`);
    const content = preloadBuf.toString('utf-8');
    const cleanedContent = cleanJsContent(content).replace(
        "showContextMenu: (items) => electron_1.ipcRenderer.invoke('window:show-context-menu', items),",
        "showContextMenu: (items) => electron_1.ipcRenderer.invoke('window:show-context-menu', typeof globalThis.__agTranslateContextMenuItems === 'function' ? globalThis.__agTranslateContextMenuItems(items) : items),"
    );
    const translationJs = generateJs();
    const subframeLocalizationJs = `"use strict";
(() => {
    try {
        const g = globalThis;
        const protocol = g.location && typeof g.location.protocol === 'string' ? g.location.protocol : '';
        if (protocol !== 'plugin:') return;
        let isTopFrame = false;
        try {
            isTopFrame = Boolean(g.top && g.self && g.top === g.self);
        } catch (e) {
            isTopFrame = false;
        }
        if (isTopFrame) return;
        if (g.__agSubframeLocalizationInstalled) return;
        g.__agSubframeLocalizationInstalled = true;
    } catch (e) {
        return;
    }
${translationJs}
})();
`;

    try {
        new vm.Script(translationJs);
        new vm.Script(subframeLocalizationJs);
    } catch (syntaxErr) {
        console.error(`[致命错误] 生成的汉化注入脚本存在语法错误，已中止注入以避免客户端崩溃: ${syntaxErr.message}`);
        console.error(syntaxErr.stack);
        return false;
    }

    filePatches["dist/preload.js"] = cleanedContent + "\n" + translationJs;
    console.log(`[修改] preload.js 注入成功！`);

    // 2. dist/menu.js
    const menuBuf = AsarArchive.readFile(sourceAsar, "dist/menu.js");
    if (menuBuf) {
        console.log(`[修改] 正在向 menu.js 注入菜单汉化代码...`);
        let menuContent = menuBuf.toString('utf-8');
        const menuCleaned = cleanMenuJsContent(menuContent);
        const menuTranslationJs = `
    ${MENU_SIGNATURE_START}
    const translations = {
        'File': '文件',
        'Edit': '编辑',
        'Workspace': '工作区',
        'View': '视图',
        'Window': '窗口',
        'Help': '帮助',
        'New Window': '新建窗口',
        'Create Project': '创建项目',
        'Command Palette': '命令面板',
        'Docs': '文档',
        'Check for Updates': '检查更新',
        'Toggle Developer Tools': '切换开发者工具',
        'Undo': '撤销',
        'Redo': '重做',
        'Cut': '剪切',
        'Copy': '复制',
        'Paste': '粘贴',
        'Select All': '全选',
        'Minimize': '最小化',
        'Maximize': '最大化',
        'Close': '关闭',
        'Zoom': '缩放',
        'Actual Size': '实际大小',
        'Reset Zoom': '重置缩放',
        'Zoom In': '放大',
        'Zoom Out': '缩小',
        'Toggle Full Screen': '切换全屏',
        'Version': '版本',
        'About Antigravity': '关于 Antigravity',
        'Services': '服务',
        'Hide Antigravity': '隐藏 Antigravity',
        'Hide Others': '隐藏其他',
        'Show All': '显示全部',
        'Quit Antigravity': '退出 Antigravity',
        'Quit': '退出',
        'Connect to WSL': '连接至 WSL',
        'Reopen Locally': '在本地重新打开'
    };
    function translateMenu(items) {
        for (const item of items) {
            let label = item.label || '';
            let mnemonic = '';
            let cleanLabel = label;
            const m = label.match(/&([a-zA-Z])/);
            if (m) {
                mnemonic = "(&" + m[1] + ")";
                cleanLabel = label.replace('&', '');
            }
            if (translations[cleanLabel]) {
                item.label = translations[cleanLabel] + mnemonic;
            } else if (translations[label]) {
                item.label = translations[label];
            } else if (/^Version\\s*([\\d\\.]*)$/i.test(cleanLabel)) {
                item.label = cleanLabel.replace(/^Version\\s*([\\d\\.]*)$/i, (match, v) => v ? "版本 " + v : "版本");
            }
            if (item.submenu && item.submenu.items) {
                translateMenu(item.submenu.items);
            }
        }
    }
    translateMenu(menu.items);
    ${MENU_SIGNATURE_END}
    `;

        const targetStr = "electron_1.Menu.setApplicationMenu(menu);";
        const idx = menuCleaned.indexOf(targetStr);
        if (idx !== -1) {
            let patchedMenuContent = menuCleaned.substring(0, idx) + menuTranslationJs + "\n    " + menuCleaned.substring(idx);
            patchedMenuContent = patchedMenuContent
                .replace("return { label: 'Connect to WSL', submenu };", "return { label: '连接至 WSL', submenu };")
                .replace("return { label: 'Reopen Locally', click: () => relaunchWithWslDistro('') };", "return { label: '在本地重新打开', click: () => relaunchWithWslDistro('') };");
            filePatches["dist/menu.js"] = patchedMenuContent;
            console.log(`[修改] 菜单汉化注入成功！`);
        } else {
            console.warn(`[警告] 未能在 menu.js 中找到设定的插入点。`);
        }
    }

    // 3. dist/tray.js
    const trayBuf = AsarArchive.readFile(sourceAsar, "dist/tray.js");
    if (trayBuf) {
        console.log(`[修改] 正在向 tray.js 注入任务栏菜单汉化...`);
        let trayContent = trayBuf.toString('utf-8');
        let trayCleaned = cleanTrayJsContent(trayContent);

        let trayPatched = trayCleaned;
        const createTrayMatch = trayCleaned.match(/function\s+createTray\s*\(\s*actions(?:\s*,\s*onClick)?\s*\)\s*\{/);
        if (createTrayMatch) {
            const matchedFuncHeader = createTrayMatch[0];
            const replacementCreate = `${matchedFuncHeader}
    ${TRAY_SIGNATURE_START}
    const translations = {
        'No agents running': '无运行中的智能体',
        'Open Antigravity': '打开 Antigravity',
        'Quit': '退出',
        'Connect to WSL': '连接至 WSL',
        'Reopen Locally': '在本地重新打开'
    };
    for (const item of actions) {
        if (translations[item.label]) {
            item.label = translations[item.label];
        }
    }
    ${TRAY_SIGNATURE_END}`;
            trayPatched = trayCleaned.replace(matchedFuncHeader, replacementCreate);
        } else {
            console.warn(`[警告] 未能在 tray.js 中找到 createTray 函数的插入点。`);
        }

        const targetInsert = "function insertTrayMenuItem(position, options) {";
        const replacementInsert = `function insertTrayMenuItem(position, options) {
    ${TRAY_SIGNATURE_START}
    const asyncTranslations = {
        'Connect to WSL': '连接至 WSL',
        'Reopen Locally': '在本地重新打开'
    };
    if (options && asyncTranslations[options.label]) {
        options.label = asyncTranslations[options.label];
    }
    ${TRAY_SIGNATURE_END}`;

        trayPatched = trayPatched.replace(targetInsert, replacementInsert);

        // v2.40.0 起运行中智能体数量收敛为独立格式化函数，旧版 countItem.label 内联赋值已不存在
        const countFuncRegex = /function formatRunningAgentsLabel\(count\)\s*\{[\s\S]*?\n\}/;
        const replacementCountFunc = "function formatRunningAgentsLabel(count) {\n    return count > 0 ? `${count} 个智能体运行中` : '无运行中的智能体';\n}";
        trayPatched = trayPatched.replace(countFuncRegex, replacementCountFunc);

        filePatches["dist/tray.js"] = trayPatched;
        console.log(`[修改] 任务栏菜单汉化注入成功！`);
    }

    // 4. dist/updater.js
    const updaterBuf = AsarArchive.readFile(sourceAsar, "dist/updater.js");
    if (updaterBuf) {
        console.log(`[修改] 正在向 updater.js 注入更新弹窗及菜单状态汉化...`);
        let updaterContent = updaterBuf.toString('utf-8');
        const targetOptions = `                title: 'Check for Updates',
                message: 'No updates available',
                buttons: ['OK'],`;
        const replacementOptions = `                title: '检查更新',
                message: '暂无可用更新',
                buttons: ['确定'],`;

        updaterContent = updaterContent
            .replace(targetOptions, replacementOptions)
            .replace('MenuUpdateStep["CheckForUpdates"] = "Check for Updates";', 'MenuUpdateStep["CheckForUpdates"] = "检查更新";')
            .replace('MenuUpdateStep["CheckingForUpdates"] = "Checking for Updates...";', 'MenuUpdateStep["CheckingForUpdates"] = "正在检查更新...";')
            .replace('MenuUpdateStep["DownloadingUpdate"] = "Downloading Update...";', 'MenuUpdateStep["DownloadingUpdate"] = "正在下载更新...";')
            .replace('MenuUpdateStep["RestartToUpdate"] = "Restart to Update";', 'MenuUpdateStep["RestartToUpdate"] = "重启以更新";');
        filePatches["dist/updater.js"] = updaterContent;
        console.log(`[修改] 更新弹窗及菜单状态汉化注入成功！`);
    }

    // 5. dist/provisionSplash.js
    const splashBuf = AsarArchive.readFile(sourceAsar, "dist/provisionSplash.js");
    if (splashBuf) {
        console.log(`[修改] 正在向 provisionSplash.js 注入 WSL 引导遮罩汉化...`);
        let splashContent = splashBuf.toString('utf-8');
        splashContent = splashContent.replace('<div>Setting up WSL: ${escapeHtml(distro)}</div>', '<div>正在设置 WSL：${escapeHtml(distro)}</div>');
        filePatches["dist/provisionSplash.js"] = splashContent;
        console.log(`[修改] WSL 引导遮罩汉化注入成功！`);
    }

    // 6. dist/wsl.js
    const wslBuf = AsarArchive.readFile(sourceAsar, "dist/wsl.js");
    if (wslBuf) {
        console.log(`[修改] 正在向 wsl.js 注入 WSL 服务端安装提示汉化...`);
        let wslContent = wslBuf.toString('utf-8');
        wslContent = wslContent
            .replace("onStatus?.('Downloading the Antigravity binary\\u2026');", "onStatus?.('正在下载 Antigravity 二进制文件\\u2026');")
            .replace("onStatus?.(`Installing into ${distro}\\u2026`);", "onStatus?.(`正在安装至 ${distro}\\u2026`);");
        filePatches["dist/wsl.js"] = wslContent;
        console.log(`[修改] WSL 服务端安装提示汉化注入成功！`);
    }

    // 7. dist/main.js
    const mainBuf = AsarArchive.readFile(sourceAsar, "dist/main.js");
    if (mainBuf) {
        console.log(`[修改] 正在向 main.js 注入主进程 WSL 提示汉化...`);
        const mainContent = cleanMainJsContent(mainBuf.toString('utf-8'))
            .replace("await electron_1.dialog.showErrorBox('WSL setup failed', msg);", "await electron_1.dialog.showErrorBox('WSL 设置失败', msg);")
            .replace("`Failed to install the server into WSL distro \"${WSL_DISTRO}\":\\n${err.message}`", "`未能将服务端安装至 WSL 分发版 \"${WSL_DISTRO}\"：\\n${err.message}`");
        filePatches["dist/main.js"] = mainContent;
        console.log(`[修改] 主进程 WSL 提示注入成功！`);
    }

    // 8. dist/utils.js
    const utilsBuf = AsarArchive.readFile(sourceAsar, "dist/utils.js");
    if (utilsBuf) {
        console.log(`[修改] 正在向 utils.js 注入 plugin:// 子框架动态汉化钩子...`);
        let utilsContent = cleanUtilsJsContent(utilsBuf.toString('utf-8'));
        const onAnchor = "hubContents.on?.('page-title-updated', handleTitleUpdate);";
        const offAnchor = "hubContents.off?.('page-title-updated', handleTitleUpdate);";
        if (utilsContent.includes(onAnchor) && utilsContent.includes(offAnchor)) {
            const onHookJs = `${UTILS_SUBFRAME_SIGNATURE_START}
    let cachedSubframeLocalizationScript = null;
    const findSubframeById = (frame, processId, routingId) => {
        if (!frame) {
            return null;
        }
        if (frame.processId === processId && frame.routingId === routingId) {
            return frame;
        }
        const children = Array.isArray(frame.framesInSubtree)
            ? frame.framesInSubtree
            : (Array.isArray(frame.frames) ? frame.frames : []);
        for (const child of children) {
            if (!child || child === frame) {
                continue;
            }
            if (child.processId === processId && child.routingId === routingId) {
                return child;
            }
            const nested = Array.isArray(frame.framesInSubtree) ? null : findSubframeById(child, processId, routingId);
            if (nested) {
                return nested;
            }
        }
        return null;
    };
    const localizePluginSubframe = (_event, isMainFrame, frameProcessId, frameRoutingId) => {
        try {
            if (isMainFrame || win.isDestroyed?.() || hubContents.isDestroyed?.()) {
                return;
            }
            const frame = _event?.frame
                || electron_1.webFrameMain?.fromId?.(frameProcessId, frameRoutingId)
                || findSubframeById(hubContents.mainFrame, frameProcessId, frameRoutingId);
            if (!frame || frame === hubContents.mainFrame || frame.isDestroyed?.() || frame.detached) {
                return;
            }
            const frameUrl = typeof frame.url === 'string' ? frame.url : '';
            if (!frameUrl.startsWith('plugin://')) {
                return;
            }
            if (cachedSubframeLocalizationScript === null) {
                const scriptPath = path_1.default.join(__dirname, 'subframeLocalizationPreload.js');
                if (!fs.existsSync(scriptPath)) {
                    return;
                }
                cachedSubframeLocalizationScript = fs.readFileSync(scriptPath, 'utf-8');
            }
            if (cachedSubframeLocalizationScript) {
                void Promise.resolve(frame.executeJavaScript(cachedSubframeLocalizationScript, false)).catch(() => undefined);
            }
        }
        catch (_err) {}
    };
    hubContents.on?.('did-frame-finish-load', localizePluginSubframe);${UTILS_SUBFRAME_SIGNATURE_END}`;
            const offHookJs = `${UTILS_SUBFRAME_SIGNATURE_START}
        hubContents.off?.('did-frame-finish-load', localizePluginSubframe);
        cachedSubframeLocalizationScript = null;${UTILS_SUBFRAME_SIGNATURE_END}`;
            utilsContent = utilsContent
                .replace(onAnchor, onAnchor + onHookJs)
                .replace(offAnchor, offAnchor + offHookJs);
            filePatches["dist/utils.js"] = utilsContent;
            filePatches["dist/subframeLocalizationPreload.js"] = subframeLocalizationJs;
            console.log(`[修改] plugin:// 子框架动态汉化钩子注入成功！`);
        } else {
            console.warn(`[警告] 未能在 utils.js 中找到 did-frame-finish-load 注入点。`);
        }
    }

    // 9. dist/ipcHandlers.js
    const ipcHandlersBuf = AsarArchive.readFile(sourceAsar, "dist/ipcHandlers.js");
    if (ipcHandlersBuf) {
        console.log(`[修改] 正在向 ipcHandlers.js 注入原生右键菜单汉化...`);
        let ipcContent = ipcHandlersBuf.toString('utf-8');
        let ipcCleaned = cleanIpcHandlersJsContent(ipcContent);
        const contextMenuMatch = ipcCleaned.match(/function\s+buildContextMenuTemplate\s*\(\s*items\s*,\s*onSelect\s*\)\s*\{/);
        if (contextMenuMatch) {
            const matchedHeader = contextMenuMatch[0];
            const replacementHeader = `${matchedHeader}
    ${IPC_CONTEXT_MENU_SIGNATURE_START}
    const contextMenuTranslations = {
        "Rename": "重命名",
        "Mark Unread": "标记为未读",
        "Mark Read": "标记为已读",
        "Cut": "剪切",
        "Copy": "复制",
        "Paste": "粘贴",
        "Select All": "全选",
        "Split": "拆分",
        "Archive": "归档",
        "Delete": "删除",
        "Stop": "停止",
        "Pin": "置顶",
        "Unpin": "取消置顶",
        "Conversation Name": "会话名称",
        "Conversation ID": "会话 ID",
        "Project Name": "项目名称",
        "Workspace Name": "工作区名称",
        "Worktree Name": "工作树名称",
        "Copy Project Name": "复制项目名称",
        "Project Settings": "项目设置",
        "Show in File Explorer": "在文件资源管理器中显示",
        "Show in Finder": "在 Finder 中显示",
        "Show in File Manager": "在文件管理器中显示",
        "Reveal in File Explorer": "在文件资源管理器中显示",
        "Reveal in Finder": "在 Finder 中显示",
        "Delete Project": "删除项目",
        "Split Right": "向右拆分",
        "Split Down": "向下拆分",
        "Replace with New": "替换为新会话",
        "Replace With New": "替换为新会话",
        "Remove from Split": "从拆分中移除",
        "Remove From Split": "从拆分中移除",
        "Copy File Path": "复制文件路径",
        "Copy File Name": "复制文件名称",
        "Comment": "评论",
        "Quote": "引用",
        "Add to Chat": "添加到聊天",
        "Add to Chat/Quote": "添加到聊天/引用",
        "Copy Image": "复制图片",
        "Save Image": "保存图片",
        "Open Image in New Tab": "在新标签页中打开图片",
        "Copy Image Address": "复制图片地址",
        "Copy Video": "复制视频",
        "Save Video": "保存视频",
        "Close Tab": "关闭标签页",
        "Close Other Tabs": "关闭其他标签页",
        "Close Tabs to the Left": "关闭左侧标签页",
        "Close Tabs to the Right": "关闭右侧标签页",
        "Pin Tab": "置顶标签页",
        "Unpin Tab": "取消置顶标签页",
        "Mute Tab": "静音标签页",
        "Unmute Tab": "取消静音标签页",
        "Keep Open": "保持打开",
        "Back": "后退",
        "Forward": "前进",
        "Reload": "重新加载",
        "Open in External Browser": "在外部浏览器中打开",
        "Open in Built-in Browser": "在内置浏览器中打开",
        "Open in Browser": "在浏览器中打开",
        "Open in": "打开方式",
        "Open In": "打开方式",
        "Built-in Browser (Default)": "内置浏览器 (默认)",
        "External Browser": "外部浏览器",
        "Settings": "设置",
        "Copy Message": "复制消息",
        "Undo to Here": "撤销至此处",
        "Copy Link": "复制链接",
        "Reopen Closed Tab": "重新打开关闭的标签页",
        "Move Conversation Up": "向上移动会话",
        "Move Conversation Down": "向下移动会话",
        "Background Commands": "后台命令",
        "Background Tasks": "后台任务",
        "Sort By": "排序方式",
        "Last Updated": "最近更新",
        "Last Prompt": "上次提示词",
        "Manual Order": "手动排序",
        "Custom Order": "自定义顺序",
        "Pin Entire Project": "置顶整个项目",
        "Pin Entire Workspace": "置顶整个工作区",
        "Unpin Project": "取消置顶项目",
        "Unpin Workspace": "取消置顶工作区",
        "Pin Project": "置顶项目",
        "Pin Workspace": "置顶工作区",
        "Pin This Conversation": "置顶此会话",
        "Unpin This Conversation": "取消置顶此会话",
        "Fork Conversation": "Fork 会话",
        "Fork in Current Folder": "在当前文件夹中 Fork",
        "Fork in New Git Worktree": "在新的 Git 工作树中 Fork",
        "Move to Project": "移动到项目",
        "New Project...": "新建项目...",
        "Remove from Project": "从项目中移除"
    };
    function translateIpcContextMenuItems(menuItems) {
        if (!Array.isArray(menuItems)) return menuItems;
        return menuItems.map((item) => {
            if (!item || typeof item !== 'object') return item;
            const itemId = String(item.id || '');
            if (/^group-(?!new$|remove$)/i.test(itemId)) return item;
            const rawLabel = typeof item.label === 'string' ? item.label.trim() : '';
            const translatedLabel = rawLabel && contextMenuTranslations[rawLabel] ? contextMenuTranslations[rawLabel] : item.label;
            let next = translatedLabel !== item.label ? Object.assign({}, item, { label: translatedLabel }) : item;
            if (Array.isArray(next.submenu)) {
                next = Object.assign({}, next, { submenu: translateIpcContextMenuItems(next.submenu) });
            }
            if (Array.isArray(next.items)) {
                next = Object.assign({}, next, { items: translateIpcContextMenuItems(next.items) });
            }
            return next;
        });
    }
    if (Array.isArray(items)) {
        items = translateIpcContextMenuItems(items);
    }
    ${IPC_CONTEXT_MENU_SIGNATURE_END}`;
            filePatches["dist/ipcHandlers.js"] = ipcCleaned.replace(matchedHeader, replacementHeader);
            console.log(`[修改] 原生右键菜单汉化注入成功！`);
        } else {
            console.warn(`[警告] 未能在 ipcHandlers.js 中找到 buildContextMenuTemplate 函数的插入点。`);
        }
    }

    // 9.5 上下文监控模块注入（默认关闭，需显式开启 --context-monitor）
    if (typeof filePatches["dist/main.js"] === "string") {
        filePatches["dist/main.js"] = removeMarkedBlocks(filePatches["dist/main.js"], "'__AG_CTX_MONITOR_START__';", "'__AG_CTX_MONITOR_END__';");
    }
    if (typeof filePatches["dist/preload.js"] === "string") {
        filePatches["dist/preload.js"] = removeMarkedBlocks(filePatches["dist/preload.js"], "'__AG_CTX_BRIDGE_START__';", "'__AG_CTX_BRIDGE_END__';");
    }
    const contextMonitorPath = path.join(__dirname, "context_monitor.js");
    if (!ENABLE_CONTEXT_MONITOR) {
        console.log(`[跳过] 未启用上下文窗口与速率监控模块（默认跳过，如需启用请在安装时选择开启或传入 --context-monitor）。`);
    } else if (fs.existsSync(contextMonitorPath)) {
        try {
            const contextMonitorSrc = fs.readFileSync(contextMonitorPath, "utf-8");
            new vm.Script(contextMonitorSrc);
            filePatches["dist/contextMonitor.js"] = contextMonitorSrc;
            if (typeof filePatches["dist/main.js"] === "string") {
                filePatches["dist/main.js"] = filePatches["dist/main.js"] + "\n'__AG_CTX_MONITOR_START__';\ntry{require('./contextMonitor.js');}catch(_e){}\n'__AG_CTX_MONITOR_END__';\n";
            }
            if (typeof filePatches["dist/preload.js"] === "string") {
                filePatches["dist/preload.js"] = filePatches["dist/preload.js"] + "\n'__AG_CTX_BRIDGE_START__';\ntry{electron_1.contextBridge.exposeInMainWorld('__agCtxBridge',{getMetrics:(id,force,details)=>electron_1.ipcRenderer.invoke('ag-ctx:metrics',id,Boolean(force),Boolean(details))});}catch(_e){}\n'__AG_CTX_BRIDGE_END__';\n";
            }
            console.log(`[修改] 上下文监控模块注入成功！`);
        } catch (ctxErr) {
            console.warn(`[警告] 上下文监控模块校验失败，已跳过挂载: ${ctxErr.message}`);
        }
    } else {
        console.warn(`[警告] 未找到 context_monitor.js，已跳过上下文监控模块挂载。`);
    }

    // 9.6 插件详情页按需翻译模块注入（默认关闭，需显式开启 --plugin-translator）
    if (typeof filePatches["dist/main.js"] === "string") {
        filePatches["dist/main.js"] = removeMarkedBlocks(filePatches["dist/main.js"], "'__AG_PLUGIN_TR_START__';", "'__AG_PLUGIN_TR_END__';");
    }
    if (typeof filePatches["dist/preload.js"] === "string") {
        filePatches["dist/preload.js"] = removeMarkedBlocks(filePatches["dist/preload.js"], "'__AG_PLUGIN_TR_BRIDGE_START__';", "'__AG_PLUGIN_TR_BRIDGE_END__';");
    }
    const pluginTranslatorPath = path.join(__dirname, "plugin_translator.js");
    if (!ENABLE_PLUGIN_TRANSLATOR) {
        console.log(`[跳过] 未启用插件详情页按需翻译模块（默认跳过，如需启用请在安装时选择开启或传入 --plugin-translator）。`);
    } else if (fs.existsSync(pluginTranslatorPath)) {
        try {
            const pluginTranslatorSrc = fs.readFileSync(pluginTranslatorPath, "utf-8");
            new vm.Script(pluginTranslatorSrc);
            filePatches["dist/pluginTranslator.js"] = pluginTranslatorSrc;
            if (typeof filePatches["dist/main.js"] === "string") {
                filePatches["dist/main.js"] = filePatches["dist/main.js"] + "\n'__AG_PLUGIN_TR_START__';\ntry{require('./pluginTranslator.js');}catch(_e){}\n'__AG_PLUGIN_TR_END__';\n";
            }
            if (typeof filePatches["dist/preload.js"] === "string") {
                filePatches["dist/preload.js"] = filePatches["dist/preload.js"] + "\n'__AG_PLUGIN_TR_BRIDGE_START__';\ntry{electron_1.contextBridge.exposeInMainWorld('__agTrBridge',{translate:(texts,force,cacheOnly)=>electron_1.ipcRenderer.invoke('ag-tr:translate',{texts,force:Boolean(force),cacheOnly:Boolean(cacheOnly)}),getConfig:()=>electron_1.ipcRenderer.invoke('ag-tr:config-get'),setConfig:(config)=>electron_1.ipcRenderer.invoke('ag-tr:config-set',config),clearCache:()=>electron_1.ipcRenderer.invoke('ag-tr:cache-clear'),testConfig:(config)=>electron_1.ipcRenderer.invoke('ag-tr:test',config)});}catch(_e){}\n'__AG_PLUGIN_TR_BRIDGE_END__';\n";
            }
            console.log(`[修改] 插件详情页按需翻译模块注入成功！`);
        } catch (trErr) {
            console.warn(`[警告] 插件详情页按需翻译模块校验失败，已跳过挂载: ${trErr.message}`);
        }
    } else {
        console.warn(`[警告] 未找到 plugin_translator.js，已跳过插件详情页按需翻译模块挂载。`);
    }

    // 10. 打包并写入 app.asar
    const tempAsarPath = path.join(resourcesDir, "app.asar.tmp");
    try {
        console.log(`[打包] 正在将修改后的内容打包回 app.asar...`);
        AsarArchive.patchArchive(sourceAsar, tempAsarPath, filePatches);

        try {
            if (fs.existsSync(asarPath)) {
                fs.unlinkSync(asarPath);
            }
            fs.renameSync(tempAsarPath, asarPath);
        } catch (renameErr) {
            try {
                fs.copyFileSync(tempAsarPath, asarPath);
                fs.unlinkSync(tempAsarPath);
            } catch (copyErr) {
                if (copyErr.code === 'EBUSY' || copyErr.code === 'EPERM' || renameErr.code === 'EBUSY' || renameErr.code === 'EPERM') {
                    console.error(`[错误] 写入 app.asar 失败：文件被锁定占用。请确保已完全退出 Antigravity 客户端后重试。`);
                } else {
                    console.error(`[错误] 替换 app.asar 失败: ${copyErr.message}`);
                }
                return false;
            }
        }
    } catch (err) {
        try { if (fs.existsSync(tempAsarPath)) fs.unlinkSync(tempAsarPath); } catch (e) {}
        console.error(`[错误] 汉化打包失败: ${err.message}`);
        return false;
    }

    // 清理可能遗留的历史临时解压目录
    const legacyTempDir = path.join(__dirname, "_temp_asar");
    if (fs.existsSync(legacyTempDir)) {
        try { fs.rmSync(legacyTempDir, { recursive: true, force: true }); } catch (e) {}
    }

    console.log(`[√] Antigravity 汉化部署完成！`);
    if (process.platform === 'darwin') {
        if (!resignAppOnMac(resourcesDir)) {
            return false;
        }
    }
    return true;
}

function restoreLocalization(resourcesDir) {
    const asarPath = path.join(resourcesDir, "app.asar");
    const bakPath = path.join(resourcesDir, "app.asar.bak");

    if (!fs.existsSync(bakPath)) {
        console.log("[!] 未找到备份文件 app.asar.bak，可能尚未安装过汉化或备份被删除。");
        return false;
    }

    if (fs.existsSync(asarPath)) {
        const asarMeta = readAsarMetadata(asarPath);
        const bakMeta = readAsarMetadata(bakPath);
        if (asarMeta.valid && !asarMeta.isLocalized) {
            const verTip = asarMeta.version ? ` (${asarMeta.version})` : '';
            console.log(`[提示] 当前 app.asar 已经是未汉化的官方版本${verTip}，无需覆盖恢复，正在清理旧备份 app.asar.bak...`);
            try {
                fs.unlinkSync(bakPath);
                console.log("[√] 旧备份已清理，当前客户端保持官方原版！");
                return true;
            } catch (e) {
                if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') {
                    reportWritePermissionError(resourcesDir, e, '清理备份', 'uninstall.sh');
                } else {
                    console.error(`[错误] 清理旧备份失败: ${e.message}`);
                }
                return false;
            }
        }
        if (asarMeta.valid && bakMeta.valid && asarMeta.version && bakMeta.version && compareSemver(asarMeta.version, bakMeta.version) > 0) {
            console.error(`[错误] 检测到当前 app.asar (${asarMeta.version}) 高于旧备份 app.asar.bak (${bakMeta.version})，为防止客户端被降级，已中止还原。请重新运行官方安装包覆盖修复。`);
            return false;
        }
    }

    console.log("[还原] 正在用官方备份文件恢复...");
    try {
        fs.copyFileSync(bakPath, asarPath);
        fs.unlinkSync(bakPath);
    } catch (e) {
        if (e.code === 'EACCES' || e.code === 'EPERM' || e.code === 'EROFS') {
            reportWritePermissionError(resourcesDir, e, '还原', 'uninstall.sh');
        } else {
            console.error(`[错误] 还原 app.asar 失败: ${e.message}`);
        }
        return false;
    }
    console.log("[√] 官方 app.asar 已成功恢复！");
    if (process.platform === 'darwin') {
        if (!resignAppOnMac(resourcesDir)) {
            return false;
        }
    }
    return true;
}

function main() {
    if (process.platform !== 'win32') {
        const shellScripts = [
            'install.sh',
            'uninstall.sh',
            'macOS-安装简体中文.command',
            'macOS-还原官方英文.command'
        ];
        for (const script of shellScripts) {
            const scriptPath = path.join(__dirname, script);
            if (fs.existsSync(scriptPath)) {
                try {
                    fs.chmodSync(scriptPath, 0o755);
                } catch (e) {}
            }
        }
    }

    let huifu = false;
    let manualDir = "";
    let noKill = false;
    let checkWriteOnly = false;

    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--huifu') {
            huifu = true;
        } else if (args[i] === '--install-dir') {
            manualDir = args[i + 1] || "";
            i++;
        } else if (args[i] === '--no-kill') {
            noKill = true;
        } else if (args[i] === '--context-monitor' || args[i] === '--with-context-monitor') {
            const next = args[i + 1];
            if (next && /^(?:on|true|1|yes|enable|enabled|off|false|0|no|disable|disabled)$/i.test(next)) {
                i++;
            }
        } else if (args[i] === '--no-context-monitor' || args[i].startsWith('--context-monitor=')) {
            // handled at startup
        } else if (args[i] === '--check-write') {
            checkWriteOnly = true;
        }
    }

    if (checkWriteOnly) {
        const installDir = detectInstallationDir(manualDir, { quiet: true });
        if (!installDir) {
            process.exit(3);
        }
        let resourcesDir = "";
        if (fs.existsSync(path.join(installDir, "resources"))) {
            resourcesDir = path.join(installDir, "resources");
        } else if (fs.existsSync(path.join(installDir, "Contents", "Resources"))) {
            resourcesDir = path.join(installDir, "Contents", "Resources");
        } else if (installDir.replace(/\/$/, "").toLowerCase().endsWith("/resources")) {
            resourcesDir = installDir;
        } else if (fs.existsSync(path.join(installDir, "app.asar"))) {
            resourcesDir = installDir;
        } else {
            resourcesDir = path.join(installDir, "resources");
        }

        if (!fs.existsSync(resourcesDir)) {
            process.exit(3);
        }

        const asarPath = path.join(resourcesDir, "app.asar");
        const bakPath = path.join(resourcesDir, "app.asar.bak");
        if (!fs.existsSync(asarPath) && !fs.existsSync(bakPath)) {
            process.exit(3);
        }

        try {
            fs.accessSync(resourcesDir, fs.constants.W_OK | fs.constants.X_OK);
            if (fs.existsSync(asarPath)) {
                fs.accessSync(asarPath, fs.constants.R_OK | fs.constants.W_OK);
            }
            if (fs.existsSync(bakPath)) {
                fs.accessSync(bakPath, fs.constants.R_OK | fs.constants.W_OK);
            }
            if (process.platform === 'darwin') {
                const targetApp = findMacAppBundle(resourcesDir);
                if (targetApp) {
                    fs.accessSync(targetApp, fs.constants.W_OK | fs.constants.X_OK);
                }
            }
            process.exit(0);
        } catch (e) {
            process.exit(2);
        }
    }

    const installDir = detectInstallationDir(manualDir);

    let resourcesDir = "";
    if (fs.existsSync(path.join(installDir, "resources"))) {
        resourcesDir = path.join(installDir, "resources");
    } else if (fs.existsSync(path.join(installDir, "Contents", "Resources"))) {
        resourcesDir = path.join(installDir, "Contents", "Resources");
    } else if (installDir.replace(/\/$/, "").toLowerCase().endsWith("/resources")) {
        resourcesDir = installDir;
    } else if (fs.existsSync(path.join(installDir, "app.asar"))) {
        resourcesDir = installDir;
    } else {
        resourcesDir = path.join(installDir, "resources");
    }

    if (!fs.existsSync(resourcesDir)) {
        console.error(`[错误] 无法定位有效的资源(resources)目录: ${resourcesDir}`);
        process.exit(1);
    }

    if (!canWriteAntigravityResources(resourcesDir, huifu ? 'uninstall.sh' : 'install.sh')) {
        process.exit(1);
    }

    wasAppRunning = checkIfAppIsRunning();
    if (noKill) {
        console.log("[跳过] 检测到 --no-kill 参数，跳过关闭 Antigravity 运行进程。");
    } else if (wasAppRunning) {
        if (!closeAntigravityProcesses()) {
            process.exit(1);
        }
    } else {
        console.log("[跳过] Antigravity 客户端当前未运行，无需关闭进程。");
    }

    let success = false;
    if (huifu) {
        console.log("\n── 正在还原 Antigravity Desktop 官方原版 ──");
        success = restoreLocalization(resourcesDir);
    } else {
        console.log("\n── 正在部署 Antigravity Desktop 简体中文汉化 ──");
        success = installLocalization(resourcesDir);
    }

    if (!success) {
        process.exit(1);
    }

    if (success && wasAppRunning && !noKill) {
        console.log("\n[启动] 检测到安装前 Antigravity 客户端处于开启状态，正在重新启动客户端...");
        try {
            let launched = false;
            let restartDeferred = false;
            if (process.platform === 'win32') {
                const exePath = path.join(installDir, 'Antigravity.exe');
                if (fs.existsSync(exePath)) {
                    const child = child_process.spawn(exePath, [], { detached: true, stdio: 'ignore' });
                    child.unref();
                    console.log("[启动] 客户端启动成功！");
                    launched = true;
                }
            } else {
                const runningUnderSudo = typeof process.getuid === 'function'
                    && process.getuid() === 0
                    && process.env.SUDO_USER
                    && process.env.SUDO_USER !== 'root';
                if (runningUnderSudo) {
                    console.log("[提示] 当前通过 sudo 安装；为避免以 root 身份启动桌面应用，请手动启动 Antigravity。");
                    restartDeferred = true;
                } else if (process.platform === 'darwin') {
                    const targetApp = findMacAppBundle(resourcesDir) || (installDir.endsWith('.app') ? installDir : null);
                    if (targetApp && fs.existsSync(targetApp)) {
                        child_process.spawn('open', [targetApp], { detached: true, stdio: 'ignore' }).unref();
                        console.log("[启动] 客户端启动成功！");
                        launched = true;
                    } else {
                        try {
                            child_process.spawn('open', ['-a', 'Antigravity'], { detached: true, stdio: 'ignore' }).unref();
                            console.log("[启动] 客户端启动成功！");
                            launched = true;
                        } catch (e) {}
                    }
                } else {
                    const exeCandidates = [
                        path.join(installDir, 'antigravity-app'),
                        path.join(installDir, 'antigravity'),
                        path.join(installDir, 'Antigravity'),
                        path.join(installDir, 'bin', 'antigravity'),
                    ];
                    for (const exePath of exeCandidates) {
                        if (fs.existsSync(exePath)) {
                            const child = child_process.spawn(exePath, [], { detached: true, stdio: 'ignore' });
                            child.unref();
                            console.log("[启动] 客户端启动成功！");
                            launched = true;
                            break;
                        }
                    }
                    if (!launched) {
                        try {
                            const whichOut = child_process.execSync('command -v antigravity-app 2>/dev/null || which antigravity-app 2>/dev/null || command -v antigravity 2>/dev/null || which antigravity 2>/dev/null || command -v Antigravity 2>/dev/null || which Antigravity 2>/dev/null || command -v agy 2>/dev/null || which agy 2>/dev/null', { encoding: 'utf-8' }).trim();
                            if (whichOut) {
                                const child = child_process.spawn(whichOut, [], { detached: true, stdio: 'ignore' });
                                child.unref();
                                console.log("[启动] 客户端启动成功！");
                                launched = true;
                            }
                        } catch (e) {}
                    }
                }
            }
            if (!launched && !restartDeferred) {
                console.warn("[警告] 未找到客户端可执行文件，请手动启动 Antigravity。");
            }
        } catch (e) {
            console.warn(`[警告] 客户端启动失败: ${e.message}`);
        }
    }
}

main();
