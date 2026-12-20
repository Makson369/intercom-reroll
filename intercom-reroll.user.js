// ==UserScript==
// @name         Intercom: 4. Reroll to Global
// @namespace    http://tampermonkey.net/
// @version      3.3
// @description  Кнопка "REROLL ALL" у шапці списку чатів папки (UA / Global team): по черзі реролить усі чати зі списку
// @author       Dolonin (modified)
// @match        https://app.intercom.com/*
// @match        https://app.eu.intercom.com/*
// @updateURL    https://raw.githubusercontent.com/Makson369/intercom-reroll/main/intercom-reroll.user.js
// @downloadURL  https://raw.githubusercontent.com/Makson369/intercom-reroll/main/intercom-reroll.user.js
// @updateURL    https://raw.githubusercontent.com/Makson369/intercom-reroll/main/intercom-reroll.user.js
// @downloadURL  https://raw.githubusercontent.com/Makson369/intercom-reroll/main/intercom-reroll.user.js
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    if (window.top !== window.self) return;

    console.log('[Reroll] Завантажено! Версія 3.3 (повний код)');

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

    async function rerollAll(folderLabel, workflowName) {
        if (bulkRunning) return alert('Масовий ReRoll уже виконується.');

        const items = getListItems();
        if (!items.length) {
            console.error('[Reroll] Не знайдено чатів у списку (посилань виду /conversation/123).');
            return alert('Не знайшов чатів у списку папки ' + folderLabel + '.');
        }

        const ids = items.slice(0, MAX_CHATS).map(i => i.id);
        let msg = 'Папка ' + folderLabel + ': знайдено чатів у списку: ' + items.length + '.\n';
        if (items.length > MAX_CHATS) msg += 'За один запуск обробляю максимум ' + MAX_CHATS + '.\n';
        msg += 'Запустити "' + workflowName + '" для КОЖНОГО з них по черзі?';
        if (!confirm(msg)) return;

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

    // ---------- Кнопка в шапці списку чатів ----------
    // Підтримує "9 Open", "99+ Open", "Open", "Closed", "Snoozed"
    const FILTER_RE = /^(?:\d[\d,.\s+]*\s*)?(Open|Closed|Snoozed)(?:\s*\(?\d[\d,.\s+]*\)?)?$/i;

    function findFilterButton() {
        const candidates = document.querySelectorAll('button, [role="button"], [aria-haspopup]');
        for (const el of candidates) {
            if (!isVisible(el) || el.closest('a[href], nav, aside, [role="dialog"]')) continue;
            const r = el.getBoundingClientRect();
            if (r.top < 20 || r.top > 280 || r.width > 220 || r.height > 60) continue;
            if (FILTER_RE.test(getCleanText(el))) {
                return el.closest('button, [role="button"]') || el;
            }
        }

        const divs = document.querySelectorAll('div, span');
        for (const el of divs) {
            if (!isVisible(el) || el.closest('a[href], nav, aside, [role="dialog"]')) continue;
            const r = el.getBoundingClientRect();
            if (r.top < 20 || r.top > 280 || r.width > 180 || r.height > 50) continue;
            if (FILTER_RE.test(getCleanText(el))) return el;
        }
        return null;
    }

    // Визначає поточну папку за ID в URL (/inbox/team/7831439) або за заголовком колонки прямо над фільтром
    function getCurrentFolder(filterBtn) {
        const parts = location.pathname.split('/');
        const teamIdx = parts.indexOf('team');
        if (teamIdx !== -1 && parts[teamIdx + 1]) {
            const teamId = parts[teamIdx + 1];
            return FOLDERS[teamId] ? { id: teamId, ...FOLDERS[teamId] } : null;
        }

        for (const [id, cfg] of Object.entries(FOLDERS)) {
            if (parts.includes(id)) return { id, ...cfg };
        }

        if (filterBtn) {
            const fr = filterBtn.getBoundingClientRect();
            const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
                acceptNode(node) {
                    const val = (node.nodeValue || '').trim();
                    return val ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
                }
            });
            let n;
            while ((n = walker.nextNode())) {
                const el = n.parentElement;
                if (!el || !isVisible(el) || el.closest('a[href], nav, aside')) continue;
                const r = el.getBoundingClientRect();
                // Заголовок цієї ж колонки прямо над фільтром (щоб не зачепити лівий сайдбар)
                if (
                    r.bottom <= fr.top + 12 &&
                    r.top >= fr.top - 120 &&
                    r.left >= fr.left - 40 &&
                    r.left <= fr.right + 120
                ) {
                    const clean = getCleanText(el);
                    for (const [id, cfg] of Object.entries(FOLDERS)) {
                        if (clean === cfg.title) return { id, ...cfg };
                    }
                }
            }
        }
        return null;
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

    function ensureButton() {
        const filterBtn = findFilterButton();
        const folder = getCurrentFolder(filterBtn);
        let btn = document.getElementById(BTN_ID);

        if (!folder) {
            if (btn && !bulkRunning) btn.remove();
            return;
        }

        if (!btn) {
            btn = document.createElement('button');
            btn.id = BTN_ID;
            btn.type = 'button';
        }

        const label = '🔁 REROLL ALL (' + folder.label + ')';
        if (btn.innerText !== label) btn.innerText = label;
        btn.title = 'Запустити "' + folder.workflow + '" для всіх чатів у списку';
        btn.onclick = (e) => {
            e.preventDefault();
            e.stopPropagation();
            rerollAll(folder.label, folder.workflow);
        };

        if (filterBtn && filterBtn.parentElement) {
            if (btn.previousElementSibling !== filterBtn) {
                applyButtonStyle(btn, false);
                filterBtn.insertAdjacentElement('afterend', btn);
            }
            const r = btn.getBoundingClientRect();
            if (r.width >= 40 && r.height >= 14) return;
        }

        // Резервний варіант, якщо фільтр у шапці сховано або кнопка обрізалась контейнером
        if (btn.parentElement !== document.body) {
            applyButtonStyle(btn, true);
            document.body.appendChild(btn);
        }
    }

    let scheduled = false;
    const observer = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            ensureButton();
        });
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });
    setInterval(ensureButton, 1000);
    ensureButton();
})();