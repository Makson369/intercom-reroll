// ==UserScript==
// @name         Intercom: 4. Reroll to Global
// @namespace    http://tampermonkey.net/
// @version      4.0
// @description  Reroll: кнопка REROLL ALL у шапці папки (UA / Global) + пункти "ReRoll → UA/Global team" у Bulk actions (Ctrl+K) для виділених чатів
// @author       Dolonin (modified)
// @match        https://app.intercom.com/*
// @match        https://app.eu.intercom.com/*
// @updateURL    https://raw.githubusercontent.com/Makson369/intercom-reroll/main/intercom-reroll.user.js
// @downloadURL  https://raw.githubusercontent.com/Makson369/intercom-reroll/main/intercom-reroll.user.js
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    if (window.top !== window.self) return;

    console.log('[Reroll] Завантажено! Версія 4.0 (папка + виділені чати)');

    // Папки: ID з URL або точна назва в шапці списку чатів -> який воркфлоу запускати
    const FOLDERS = {
        '7831439': { label: 'UA',     title: 'UA team',     workflow: 'ReRoll UA team' },
        '7831451': { label: 'Global', title: 'Global team', workflow: 'ReRoll Global team' }
    };

    // --- Масовий режим ---
    const MAX_CHATS = 100;         // максимум чатів за один запуск (запобіжник)
    const DELAY_BETWEEN_MS = 1500; // пауза між чатами, щоб воркфлоу встиг відпрацювати
    const MAX_FAILS_IN_ROW = 2;    // скільки збоїв підряд, і зупиняємось

    const COMMAND_NAME = 'Trigger Reusable Workflow';
    const BTN_ID = 'intercom-reroll-all-btn';

    // ---------- Базові допоміжні функції ----------
    function isVisible(el) {
        if (!el || !el.isConnected) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    // Повертає видимий текст елемента без <svg><title>, навіть якщо текст розбитий на кілька <span>
    function getCleanText(el) {
        let text = '';
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (p && p.closest('svg, script, style, noscript')) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            }
        });
        let n;
        while ((n = walker.nextNode())) {
            text += ' ' + n.nodeValue;
        }
        return text.replace(/\s+/g, ' ').trim();
    }

    function querySelectorDeep(selector, root = document) {
        let element = root.querySelector(selector);
        if (element) return element;
        const allElements = root.querySelectorAll('*');
        for (const el of allElements) {
            if (el.shadowRoot) {
                const found = querySelectorDeep(selector, el.shadowRoot);
                if (found) return found;
            }
            if (el.tagName === 'IFRAME' && el.contentDocument) {
                try {
                    const found = querySelectorDeep(selector, el.contentDocument);
                    if (found) return found;
                } catch (e) { /* cross-origin iframe */ }
            }
        }
        return null;
    }

    function simulateClick(element) {
        const target = element.closest('button, [role="menuitem"], [role="option"], li') || element;
        ['pointerdown', 'mousedown', 'mouseup', 'click'].forEach(eventType => {
            target.dispatchEvent(new MouseEvent(eventType, { view: window, bubbles: true, cancelable: true, buttons: 1 }));
        });
    }

    function findTextElement(text, exact = false, root = document.body) {
        const walker = document.createTreeWalker(
            root,
            NodeFilter.SHOW_TEXT,
            {
                acceptNode(node) {
                    if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
                    const val = node.nodeValue.trim();
                    if (!val) return NodeFilter.FILTER_REJECT;
                    if (exact) return val === text ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                    return val.includes(text) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                }
            }
        );
        let node = walker.nextNode();
        while (node) {
            const el = node.parentElement;
            if (el && !['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(el.tagName) && !el.closest('a[href]') && isVisible(el)) {
                return el;
            }
            node = walker.nextNode();
        }
        return null;
    }

    function findTextNearInput(input, text, exact = true) {
        for (let p = input; p && p !== document.body; p = p.parentElement) {
            const el = findTextElement(text, exact, p);
            if (el) return el;
        }
        return findTextElement(text, exact, document.body);
    }

    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    async function waitFor(fn, maxWaitMs = 2000, interval = 60) {
        let elapsed = 0;
        while (elapsed < maxWaitMs) {
            const res = fn();
            if (res) return res;
            await sleep(interval);
            elapsed += interval;
        }
        return null;
    }

    function findEditor() {
        return querySelectorDeep('.tiptap.ProseMirror') || querySelectorDeep('.ProseMirror') || querySelectorDeep('[contenteditable="true"]');
    }

    function openCommandPalette() {
        const target = document.activeElement || document.body;
        const isMac = /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
        const opts = {
            key: 'k', code: 'KeyK', keyCode: 75, which: 75,
            ctrlKey: !isMac, metaKey: isMac,
            bubbles: true, cancelable: true
        };
        target.dispatchEvent(new KeyboardEvent('keydown', opts));
        target.dispatchEvent(new KeyboardEvent('keyup', opts));
    }

    function closeCommandPalette() {
        const target = document.activeElement || document.body;
        const opts = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
        target.dispatchEvent(new KeyboardEvent('keydown', opts));
        target.dispatchEvent(new KeyboardEvent('keyup', opts));
    }

    function typeIntoInput(input, text) {
        input.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(input, text);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // ---------- Reroll одного чату ----------
    async function runReroll(workflowName) {
        openCommandPalette();

        const paletteInput = await waitFor(() =>
            querySelectorDeep('input[placeholder*="command or search" i]') ||
            querySelectorDeep('input[placeholder*="Type a command" i]') ||
            querySelectorDeep('[role="dialog"] input'), 1800);
        if (!paletteInput) {
            console.error('[Reroll] Палітру команд (Ctrl+K) не відкрито');
            return false;
        }

        typeIntoInput(paletteInput, 'Reusable');
        const cmdItem = await waitFor(() => findTextNearInput(paletteInput, COMMAND_NAME, true), 1800);
        if (!cmdItem) {
            console.error('[Reroll] Команду "' + COMMAND_NAME + '" не знайдено');
            closeCommandPalette();
            return false;
        }
        simulateClick(cmdItem);

        const wfItem = await waitFor(() => {
            const inp = (paletteInput.isConnected ? paletteInput : null) ||
                        (document.activeElement && document.activeElement.tagName === 'INPUT' ? document.activeElement : null) ||
                        querySelectorDeep('input[placeholder*="Search" i]');
            return inp ? findTextNearInput(inp, workflowName, true) : null;
        }, 2500);
        if (!wfItem) {
            console.error('[Reroll] Воркфлоу "' + workflowName + '" не знайдено');
            closeCommandPalette();
            return false;
        }
        simulateClick(wfItem);
        return true;
    }

    // ---------- Масовий режим: усі чати зі списку ----------
    const CONV_HREF = /\/conversations?\/(\d+)/;
    let bulkRunning = false;
    let stopRequested = false;

    function getScrollParent(el) {
        let p = el.parentElement;
        while (p && p !== document.body) {
            const s = getComputedStyle(p);
            if (/(auto|scroll)/.test(s.overflowY)) return p;
            p = p.parentElement;
        }
        return document.body;
    }

    function getListItems() {
        const maxLeft = window.innerWidth * 0.6;
        const anchors = [...document.querySelectorAll('a[href]')]
            .filter(a => CONV_HREF.test(a.getAttribute('href')) && isVisible(a) && a.getBoundingClientRect().left < maxLeft);

        const groups = new Map();
        anchors.forEach(a => {
            const sp = getScrollParent(a);
            if (!groups.has(sp)) groups.set(sp, []);
            groups.get(sp).push(a);
        });

        let best = [];
        groups.forEach(arr => { if (arr.length > best.length) best = arr; });

        const seen = new Set();
        const result = [];
        best.forEach(a => {
            const id = a.getAttribute('href').match(CONV_HREF)[1];
            if (!seen.has(id)) { seen.add(id); result.push({ id, el: a }); }
        });
        return result;
    }

    function showPanel(text, withStop) {
        let panel = document.getElementById('reroll-progress');
        if (!panel) {
            panel = document.createElement('div');
            panel.id = 'reroll-progress';
            Object.assign(panel.style, {
                position: 'fixed', right: '16px', bottom: '60px', zIndex: '2147483647',
                background: '#fff', color: '#333', border: '1px solid #ccc', borderRadius: '8px',
                boxShadow: '0 4px 12px rgba(0,0,0,0.3)', padding: '10px 12px', fontSize: '12px',
                fontWeight: 'bold', display: 'flex', gap: '10px', alignItems: 'center'
            });
            document.body.appendChild(panel);
        }
        panel.innerHTML = '';
        const span = document.createElement('span');
        span.innerText = text;
        panel.appendChild(span);
        if (withStop) {
            const stop = document.createElement('button');
            stop.type = 'button';
            stop.innerText = '⏹ Стоп';
            Object.assign(stop.style, {
                padding: '2px 8px', fontSize: '11px', fontWeight: 'bold',
                background: '#f0f0f0', color: '#333', border: '1px solid #ccc',
                borderRadius: '4px', cursor: 'pointer'
            });
            stop.onclick = () => { stopRequested = true; stop.innerText = 'Зупиняю...'; };
            panel.appendChild(stop);
        }
    }

    function hidePanel(afterMs) {
        setTimeout(() => {
            const panel = document.getElementById('reroll-progress');
            if (panel) panel.remove();
        }, afterMs);
    }

    async function rerollAll(folderLabel, workflowName, preselectedIds) {
        if (bulkRunning) return alert('Масовий ReRoll уже виконується.');

        let ids;
        if (preselectedIds) {
            ids = preselectedIds.slice(0, MAX_CHATS); // підтвердження вже було (виділені чати)
        } else {
            const items = getListItems();
            if (!items.length) {
                console.error('[Reroll] Не знайдено чатів у списку (посилань виду /conversation/123).');
                return alert('Не знайшов чатів у списку папки ' + folderLabel + '.');
            }

            ids = items.slice(0, MAX_CHATS).map(i => i.id);
            let msg = 'Папка ' + folderLabel + ': знайдено чатів у списку: ' + items.length + '.\n';
            if (items.length > MAX_CHATS) msg += 'За один запуск обробляю максимум ' + MAX_CHATS + '.\n';
            msg += 'Запустити "' + workflowName + '" для КОЖНОГО з них по черзі?';
            if (!confirm(msg)) return;
        }

        bulkRunning = true;
        stopRequested = false;
        let ok = 0, skipped = 0, failsInRow = 0;

        try {
            for (let i = 0; i < ids.length; i++) {
                if (stopRequested) break;
                const id = ids[i];
                showPanel('ReRoll ' + (i + 1) + '/' + ids.length + ' (готово: ' + ok + ')', true);

                const item = getListItems().find(x => x.id === id);
                if (!item) { skipped++; continue; }

                item.el.click();
                const opened = await waitFor(() => location.href.includes(id) && findEditor(), 4000, 100);
                if (!opened) { skipped++; continue; }
                await sleep(500);

                const done = await runReroll(workflowName);

                if (location.href.includes('/automation/') || location.href.includes('/workflows/')) {
                    showPanel('Зупинено: Intercom відкрив сторінку воркфлоу. Готово: ' + ok, false);
                    bulkRunning = false;
                    return hidePanel(10000);
                }

                if (done) { ok++; failsInRow = 0; }
                else {
                    skipped++; failsInRow++;
                    if (failsInRow >= MAX_FAILS_IN_ROW) {
                        showPanel('Зупинено: ' + MAX_FAILS_IN_ROW + ' збої підряд. Готово: ' + ok, false);
                        bulkRunning = false;
                        return hidePanel(8000);
                    }
                }
                await sleep(DELAY_BETWEEN_MS);
            }
        } catch (err) {
            console.error('[Reroll] Помилка в масовому режимі:', err);
        }

        showPanel((stopRequested ? 'Зупинено. ' : 'Готово. ') + 'ReRoll: ' + ok + ', пропущено: ' + skipped, false);
        bulkRunning = false;
        hidePanel(8000);
    }

    // ---------- Кнопка в шапці списку чатів (оптимізовано: без MutationObserver, з кешем і швидким виходом) ----------
    // Підтримує "9 Open", "99+ Open", "Open", "Closed", "Snoozed"
    const FILTER_RE = /^(?:\d[\d,.\s+]*\s*)?(Open|Closed|Snoozed)(?:\s*\(?\d[\d,.\s+]*\)?)?$/i;
    const CHECK_EVERY_MS = 800;       // як часто перевіряємо, що кнопка на місці (дешево завдяки швидкому шляху)
    const FLOAT_LOCK_MS = 10000;      // після переходу в "плаваючий" режим не смикаємо кнопку туди-сюди
    const SLOW_SCAN_EVERY_MS = 3000;  // повільні пошуки (запасні) не частіше ніж раз на стільки

    const cache = { filterBtn: null, loose: 0, titleScan: 0, titleFolder: null };
    let floatLockUntil = 0;

    function fitsFilterGeometry(el) {
        const r = el.getBoundingClientRect();
        return !(r.top < 20 || r.top > 280 || r.width > 220 || r.height > 60);
    }

    // Основний пошук: кнопки. Спершу дешева перевірка тексту (без layout), тільки потім геометрія
    function findFilterButton() {
        const candidates = document.querySelectorAll('button, [role="button"], [aria-haspopup]');
        for (const el of candidates) {
            const t = el.textContent;
            if (!t || t.length > 40 || !/open|closed|snoozed/i.test(t)) continue;
            if (el.closest('a[href], nav, aside, [role="dialog"]') || !isVisible(el) || !fitsFilterGeometry(el)) continue;
            if (FILTER_RE.test(getCleanText(el))) return el.closest('button, [role="button"]') || el;
        }
        return null;
    }

    // Запасний пошук (якщо фільтр не <button>): йдемо по текстових вузлах, а не по всіх div/span
    function findFilterLoose() {
        const now = Date.now();
        if (now - cache.loose < SLOW_SCAN_EVERY_MS) return null;
        cache.loose = now;

        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const v = node.nodeValue;
                return v && v.length < 20 && /(open|closed|snoozed)/i.test(v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
        });
        let n;
        while ((n = walker.nextNode())) {
            let el = n.parentElement;
            let best = null;
            for (let depth = 0; el && depth < 4; depth++, el = el.parentElement) {
                if (el.closest('a[href], nav, aside, [role="dialog"]')) break;
                if (isVisible(el) && fitsFilterGeometry(el) && FILTER_RE.test(getCleanText(el))) best = el; // беремо найбільший збіг ("таблетку" цілком)
                else if (best) break;
            }
            if (best) return best;
        }
        return null;
    }

    function getFilterBtn() {
        if (cache.filterBtn && isVisible(cache.filterBtn)) return cache.filterBtn;
        cache.filterBtn = findFilterButton() || findFilterLoose();
        return cache.filterBtn;
    }

    // Папка за ID в URL (/inbox/team/7831439). hasTeam=true, folder=null -> це інша папка (PL, CZ...), кнопка не потрібна
    function folderFromUrl() {
        const parts = location.pathname.split('/');
        const i = parts.indexOf('team');
        if (i !== -1 && parts[i + 1]) {
            const id = parts[i + 1];
            return { hasTeam: true, folder: FOLDERS[id] ? { id, ...FOLDERS[id] } : null };
        }
        for (const [id, cfg] of Object.entries(FOLDERS)) {
            if (parts.includes(id)) return { hasTeam: true, folder: { id, ...cfg } };
        }
        return { hasTeam: false, folder: null };
    }

    // Запасне визначення папки за заголовком колонки над фільтром (рідко, з кешем)
    function folderFromTitle(filterBtn) {
        if (!filterBtn) return null;
        const now = Date.now();
        if (now - cache.titleScan < SLOW_SCAN_EVERY_MS) return cache.titleFolder;
        cache.titleScan = now;
        cache.titleFolder = null;

        const titles = Object.entries(FOLDERS).map(([id, cfg]) => ({ id, cfg }));
        const fr = filterBtn.getBoundingClientRect();
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const v = (node.nodeValue || '').trim();
                return titles.some(t => t.cfg.title === v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
        });
        let n;
        while ((n = walker.nextNode())) {
            const el = n.parentElement;
            if (!el || el.closest('a[href], nav, aside') || !isVisible(el)) continue;
            const r = el.getBoundingClientRect();
            if (r.bottom <= fr.top + 12 && r.top >= fr.top - 120 && r.left >= fr.left - 40 && r.left <= fr.right + 120) {
                const val = n.nodeValue.trim();
                const hit = titles.find(t => t.cfg.title === val);
                if (hit) { cache.titleFolder = { id: hit.id, ...hit.cfg }; break; }
            }
        }
        return cache.titleFolder;
    }

    function applyButtonStyle(btn, floating) {
        if (floating) {
            Object.assign(btn.style, {
                position: 'fixed', right: '18px', bottom: '18px', marginLeft: '0',
                display: 'inline-flex', alignItems: 'center', padding: '8px 14px',
                fontSize: '12px', lineHeight: '16px', fontWeight: '700',
                color: '#fff', background: '#d9480f', border: 'none',
                borderRadius: '8px', boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
                cursor: 'pointer', whiteSpace: 'nowrap', zIndex: '2147483646'
            });
        } else {
            Object.assign(btn.style, {
                position: 'static', right: 'auto', bottom: 'auto', marginLeft: '8px',
                display: 'inline-flex', alignItems: 'center', padding: '3px 9px',
                fontSize: '11px', lineHeight: '16px', fontWeight: '700',
                color: '#fff', background: '#d9480f', border: 'none',
                borderRadius: '6px', boxShadow: '0 1px 2px rgba(0,0,0,0.18)',
                cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: '0', zIndex: '9999'
            });
        }
    }

    // true, якщо кнопка вилізла за межі батьківського контейнера з overflow (getBoundingClientRect цього не показує)
    function isClipped(el) {
        const r = el.getBoundingClientRect();
        let p = el.parentElement;
        for (let d = 0; p && p !== document.body && d < 8; p = p.parentElement, d++) {
            const s = getComputedStyle(p);
            if (!/(hidden|clip|auto|scroll)/.test(s.overflowX + ' ' + s.overflowY)) continue;
            const pr = p.getBoundingClientRect();
            if (r.right > pr.right + 1 || r.left < pr.left - 1 || r.bottom > pr.bottom + 1 || r.top < pr.top - 1) return true;
        }
        return false;
    }

    function removeButton() {
        const btn = document.getElementById(BTN_ID);
        if (btn && !bulkRunning) btn.remove();
        cache.filterBtn = null;
    }

    function ensureButton() {
        if (document.hidden) return; // вкладка у фоні - нічого не робимо
        // Швидкий вихід: поза інбоксом нічого не шукаємо
        if (!location.pathname.includes('/inbox')) return removeButton();

        const u = folderFromUrl();
        if (u.hasTeam && !u.folder) return removeButton();   // PL/CZ/інші папки

        let btn = document.getElementById(BTN_ID);

        // Швидкий шлях: кнопка вже на місці, нічого не робимо
        if (btn && btn.isConnected && u.folder && btn.dataset.folder === u.folder.id) {
            const f = cache.filterBtn;
            const inHeader = f && f.isConnected && btn.previousElementSibling === f && isVisible(f);
            const floating = btn.parentElement === document.body && Date.now() < floatLockUntil;
            if (inHeader || floating) return;
        }

        const filterBtn = getFilterBtn();
        const folder = u.folder || (u.hasTeam ? null : folderFromTitle(filterBtn));
        if (!folder) return removeButton();
        if (getSelectionHeader()) return removeButton();   // чати виділені - кнопка папки не потрібна (там Ctrl+K → Bulk actions)

        if (!btn) {
            btn = document.createElement('button');
            btn.id = BTN_ID;
            btn.type = 'button';
        }
        btn.dataset.folder = folder.id;

        const label = '🔁 REROLL ALL (' + folder.label + ')';
        if (btn.innerText !== label) btn.innerText = label;
        btn.title = 'Запустити "' + folder.workflow + '" для всіх чатів у списку';
        btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            rerollAll(folder.label, folder.workflow);
        };

        if (filterBtn && filterBtn.parentElement && Date.now() >= floatLockUntil) {
            if (btn.previousElementSibling !== filterBtn) {
                applyButtonStyle(btn, false);
                filterBtn.insertAdjacentElement('afterend', btn);
            }
            const r = btn.getBoundingClientRect();
            if (r.width >= 40 && r.height >= 14 && !isClipped(btn)) return;
            floatLockUntil = Date.now() + FLOAT_LOCK_MS;   // у шапці не вміщається - переходимо в плаваючий режим
        }

        // Резервний варіант: плаваюча кнопка внизу справа
        if (btn.parentElement !== document.body) {
            applyButtonStyle(btn, true);
            document.body.appendChild(btn);
        }
    }


    // ======================================================================
    // Пункти "ReRoll" у палітрі Ctrl+K для ВИДІЛЕНИХ чатів (секція "Bulk actions")
    // ======================================================================
    const BULK_ITEMS = [
        { label: 'ReRoll → UA team',     team: 'UA',     workflow: 'ReRoll UA team' },
        { label: 'ReRoll → Global team', team: 'Global', workflow: 'ReRoll Global team' }
    ];
    const BULK_CHECK_EVERY_MS = 300;
    const SELECTED_RE = /^\s*(\d[\d,]*)\s*\/\s*([\d,]+)\s+selected\s*$/i;

    const toInt = (x) => parseInt(String(x).replace(/,/g, ''), 10);

    // Верхній рядок "3/4,050 selected"
    function getSelectionHeader() {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const v = node.nodeValue;
                return v && v.length < 40 && SELECTED_RE.test(v) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
            }
        });
        let n;
        while ((n = walker.nextNode())) {
            const el = n.parentElement;
            if (!el || !isVisible(el)) continue;
            const m = n.nodeValue.match(SELECTED_RE);
            return { el, sel: toInt(m[1]), total: toInt(m[2]) };
        }
        return null;
    }

    // Рядок чату = найбільший предок посилання, всередині якого лише одне посилання на чат
    function rowContainer(a) {
        let row = a;
        while (row.parentElement && row.parentElement !== document.body) {
            const p = row.parentElement;
            const n = [...p.querySelectorAll('a[href]')].filter(x => CONV_HREF.test(x.getAttribute('href'))).length;
            if (n !== 1) break;
            row = p;
        }
        return row;
    }

    function getSelectedIds() {
        const items = getListItems();
        const ids = [];
        let sawCheckbox = false;
        for (const it of items) {
            const row = rowContainer(it.el);
            const boxes = row.querySelectorAll('input[type="checkbox"], [role="checkbox"], [aria-checked]');
            if (boxes.length) sawCheckbox = true;
            const checked = [...boxes].some(b => b.checked === true || b.getAttribute('aria-checked') === 'true');
            if (checked) ids.push(it.id);
        }
        const sample = items[0] ? rowContainer(items[0].el).outerHTML.slice(0, 2000) : '';
        return { ids, sawCheckbox, rows: items.length, sample };
    }

    // Знімаємо виділення, щоб Ctrl+K у відкритому чаті показував команди чату, а не "Bulk actions"
    async function clearSelection() {
        for (let attempt = 0; attempt < 3; attempt++) {
            const h = getSelectionHeader();
            if (!h) return true;
            if (attempt === 0) {
                closeCommandPalette();                       // Escape
            } else {
                const hr = h.el.getBoundingClientRect();
                let box = null;
                for (let p = h.el, d = 0; p && p !== document.body && d < 4 && !box; p = p.parentElement, d++) {
                    box = [...p.querySelectorAll('input[type="checkbox"], [role="checkbox"], [aria-checked], button')]
                        .find(b => isVisible(b) && b.getBoundingClientRect().right <= hr.left + 4) || null;
                }
                if (box) { try { box.click(); } catch (e) { simulateClick(box); } }
            }
            await sleep(450);
        }
        return !getSelectionHeader();
    }

    async function rerollSelected(item) {
        if (bulkRunning) return alert('Масовий ReRoll уже виконується.');

        const header = getSelectionHeader();
        const picked = getSelectedIds();
        closeCommandPalette();
        await sleep(250);

        if (!picked.ids.length) {
            console.error('[Reroll] Не вдалося визначити виділені чати. Рядків у списку: ' + picked.rows +
                          ', чекбокси знайдено: ' + picked.sawCheckbox + '. Розмітка першого рядка:\n' + picked.sample);
            return alert('Не вдалося визначити виділені чати (рядків у списку: ' + picked.rows + ').\n' +
                         'Скинь розмітку першого рядка зі списку (F12 → Console, повідомлення [Reroll]), і я підправлю.');
        }

        if (header && header.sel > picked.ids.length) {
            console.warn('[Reroll] Виділено ' + header.sel + ', у списку видно лише ' + picked.ids.length + ' - решту скрипт не обробить.');
        }

        const cleared = await clearSelection();
        if (!cleared) console.warn('[Reroll] Не вдалося зняти виділення - продовжую, але палітра в чаті може показувати Bulk actions.');

        rerollAll(item.team, item.workflow, picked.ids);
    }

    function removeBulkRows() {
        document.querySelectorAll('[data-reroll-row="1"]').forEach(el => el.remove());
    }

    function buildBulkRow(tplRow, tplText, item) {
        const row = tplRow.cloneNode(true);   // клон без React-обробників - свій клік навішуємо самі
        row.removeAttribute('id');
        row.dataset.rerollRow = '1';
        row.setAttribute('aria-selected', 'false');

        const w = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let n, replaced = false;
        while ((n = w.nextNode())) {
            if (n.nodeValue.trim() === tplText) { n.nodeValue = item.label; replaced = true; break; }
        }
        if (!replaced) return null;

        const svg = row.querySelector('svg');
        if (svg) {
            const sp = document.createElement('span');
            sp.textContent = '🔄';
            const wpx = Math.round(svg.getBoundingClientRect().width) || 16;
            sp.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;font-size:14px;line-height:1;width:' + wpx + 'px;flex-shrink:0;';
            svg.replaceWith(sp);
        }

        row.style.cursor = 'pointer';
        row.addEventListener('mouseenter', () => { row.style.background = 'rgba(255,255,255,0.08)'; });
        row.addEventListener('mouseleave', () => { row.style.background = ''; });
        row.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); }, true);
        row.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); rerollSelected(item); }, true);
        return row;
    }

    function injectBulkRows(root) {
        const assignEl = findTextElement('Assign to', true, root);
        if (!assignEl) return false;

        let tplEl = null;
        for (const t of ['Select all items', 'Export as text', 'Export as PDF']) {
            tplEl = findTextElement(t, true, root);
            if (tplEl) break;
        }
        if (!tplEl) return false;

        let list = assignEl.parentElement;
        while (list && !list.contains(tplEl)) list = list.parentElement;
        if (!list) return false;
        const childOf = (el) => { let c = el; while (c && c.parentElement !== list) c = c.parentElement; return c; };
        const assignRow = childOf(assignEl);
        const tplRow = childOf(tplEl);
        if (!assignRow || !tplRow || assignRow === tplRow || tplRow.textContent.trim().length > 40) return false;

        let anchor = assignRow;
        for (const item of BULK_ITEMS) {
            const row = buildBulkRow(tplRow, tplEl.textContent.trim(), item);
            if (!row) return false;
            anchor.insertAdjacentElement('afterend', row);
            anchor = row;
        }
        return true;
    }

    function ensureBulkItems() {
        if (document.hidden || bulkRunning) return;
        const input = document.querySelector('input[placeholder*="command or search" i]');   // дешевий нативний пошук
        if (!input || !isVisible(input)) return;

        if (input.value.trim()) return removeBulkRows();   // користувач щось шукає - Intercom фільтрує список сам

        for (let p = input.parentElement, d = 0; p && p !== document.body && d < 8; p = p.parentElement, d++) {
            if (!findTextElement('Bulk actions', true, p)) continue;
            const mine = p.querySelectorAll('[data-reroll-row="1"]');
            if (mine.length === BULK_ITEMS.length) return;   // уже на місці
            removeBulkRows();
            if (!injectBulkRows(p)) console.warn('[Reroll] Не вдалося вбудувати пункти ReRoll у Bulk actions (інша розмітка палітри).');
            return;
        }
    }

    setInterval(ensureBulkItems, BULK_CHECK_EVERY_MS);

    setInterval(ensureButton, CHECK_EVERY_MS);
    ensureButton();
})();
