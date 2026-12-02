// Side Chat History Panel module for SillyTavern-Timelines.
// Kept independent of SillyTavern relative imports so pure graph/history helpers can be tested directly.

let activeCy = null;
let activeNode = null;
let activeFileName = null;
let activeCallbacks = null;
let isInitialized = false;
let diagramResizeObserver = null;

/**
 * Resolves which chat session file should be used to reconstruct the history leading to `node`.
 * Prefers `preferredFileName`, then the currently open SillyTavern chat (`activeChatId`),
 * and finally falls back to the first matching session on the node.
 *
 * @param {Object} cy - The Cytoscape instance.
 * @param {Object} node - The selected Cytoscape node.
 * @param {string|null} [preferredFileName=null] - Previously selected chat file name to keep when switching nodes.
 * @param {string|null} [activeChatId=null] - Currently open SillyTavern chat ID.
 * @returns {string|null} The resolved chat session file name, or null if none exist.
 */
export function resolveSessionForNode(cy, node, preferredFileName = null, activeChatId = null) {
    const chatSessions = node?.data('chat_sessions');
    if (!chatSessions || typeof chatSessions !== 'object') {
        return null;
    }

    let sessionKeys = Object.keys(chatSessions);
    if (sessionKeys.length === 0) {
        return null;
    }

    // If the target is a swipe node, restrict candidate sessions to those shared with its parent node
    // so the reconstructed history matches the branch containing the swipe's parent.
    if (node.data('isSwipe')) {
        const parentNode = node.incomers('node')[0];
        const parentSessions = parentNode?.data('chat_sessions');
        if (parentSessions && typeof parentSessions === 'object') {
            const sharedKeys = sessionKeys.filter(key => Object.prototype.hasOwnProperty.call(parentSessions, key));
            if (sharedKeys.length > 0) {
                sessionKeys = sharedKeys;
            }
        }
    }

    if (preferredFileName && sessionKeys.includes(preferredFileName)) {
        return preferredFileName;
    }

    if (activeChatId) {
        const normalizedActive = String(activeChatId).replace(/\.jsonl$/, '');
        const activeMatch = sessionKeys.find(key => (
            key === activeChatId || key.replace(/\.jsonl$/, '') === normalizedActive
        ));
        if (activeMatch) {
            return activeMatch;
        }
    }

    return sessionKeys[0];
}

/**
 * Collects the ordered list of Cytoscape nodes representing messages from the start of `fileName`
 * up to and including `targetNode`. Messages branching beyond `targetNode` are strictly excluded.
 *
 * @param {Object} cy - The Cytoscape instance.
 * @param {Object} targetNode - The clicked Cytoscape node.
 * @param {string} fileName - The chat session file name used to trace the branch.
 * @returns {Array<Object>} Ordered array of Cytoscape nodes from depth 0 up to `targetNode`.
 */
export function getChatHistoryUpToNode(cy, targetNode, fileName) {
    if (!cy || !targetNode || !fileName) {
        return [];
    }

    const targetDepth = targetNode.data('chat_depth');
    if (targetDepth === undefined || targetDepth === null) {
        return [];
    }

    const isTargetSwipe = Boolean(targetNode.data('isSwipe'));
    // Swipe nodes live at the same depth as the message they branch off from;
    // collect regular ancestor messages up to the parent depth, then append the swipe node itself.
    const maxRegularDepth = isTargetSwipe ? targetDepth - 1 : targetDepth;

    const historyNodes = [];
    cy.nodes().forEach(n => {
        if (n.data('isSwipe')) {
            return;
        }
        const depth = n.data('chat_depth');
        const sessions = n.data('chat_sessions');
        if (
            depth !== undefined
            && depth !== null
            && depth <= maxRegularDepth
            && sessions
            && Object.prototype.hasOwnProperty.call(sessions, fileName)
        ) {
            historyNodes.push(n);
        }
    });

    historyNodes.sort((a, b) => a.data('chat_depth') - b.data('chat_depth'));

    if (isTargetSwipe) {
        historyNodes.push(targetNode);
    } else if (!historyNodes.includes(targetNode)) {
        historyNodes.push(targetNode);
    }

    return historyNodes;
}

/**
 * Finds the previous or next regular node along the same `fileName` chat session.
 *
 * @param {Object} cy - The Cytoscape instance.
 * @param {Object} currentNode - The current Cytoscape node.
 * @param {string} fileName - The chat session file name.
 * @param {number} depthOffset - Relative offset from `currentNode`'s depth (e.g., -1 or +1).
 * @returns {Object|null} The matching Cytoscape node, or null if not found or on a swipe node.
 */
export function findAdjacentNodeInSession(cy, currentNode, fileName, depthOffset) {
    if (!cy || !currentNode || !fileName || currentNode.data('isSwipe')) {
        return null;
    }

    const currentDepth = currentNode.data('chat_depth');
    if (currentDepth === undefined || currentDepth === null) {
        return null;
    }

    const targetDepth = currentDepth + depthOffset;
    if (targetDepth < 0) {
        return null;
    }

    let match = null;
    cy.nodes().forEach(n => {
        if (match || n.data('isSwipe')) {
            return;
        }
        const sessions = n.data('chat_sessions');
        if (
            n.data('chat_depth') === targetDepth
            && sessions
            && Object.prototype.hasOwnProperty.call(sessions, fileName)
        ) {
            match = n;
        }
    });

    return match;
}

/**
 * Clears any active chat path and selection highlight classes from the Cytoscape graph.
 *
 * @param {Object|null} cy - The Cytoscape instance.
 */
export function clearChatPathHighlight(cy) {
    if (!cy) {
        return;
    }
    cy.elements().removeClass('tl-path-node tl-path-edge tl-selected-node');
}

/**
 * Highlights the traced chat path from root to the selected node using Cytoscape style classes.
 *
 * @param {Object} cy - The Cytoscape instance.
 * @param {Array<Object>} historyNodes - Ordered array of nodes along the traced path.
 */
export function highlightChatPath(cy, historyNodes) {
    clearChatPathHighlight(cy);

    if (!cy || !historyNodes || historyNodes.length === 0) {
        return;
    }

    const rootNode = cy.getElementById('root')[0];
    const sequence = rootNode ? [rootNode, ...historyNodes] : [...historyNodes];

    historyNodes.forEach(n => {
        n.addClass('tl-path-node');
    });

    // Highlight each directed edge connecting consecutive nodes in the active history path.
    for (let i = 0; i < sequence.length - 1; i++) {
        const sourceId = sequence[i].id();
        const targetId = sequence[i + 1].id();
        const matchingEdges = cy.edges().filter(e => (
            e.data('source') === sourceId && e.data('target') === targetId
        ));
        matchingEdges.addClass('tl-path-edge');
    }

    historyNodes[historyNodes.length - 1].addClass('tl-selected-node');
}

/**
 * Returns whether the side chat history panel is currently open with an active node.
 *
 * @returns {boolean} True when the panel is visible and bound to an active node.
 */
export function isChatPanelOpen() {
    if (typeof document === 'undefined') {
        return false;
    }
    const panelEl = document.getElementById('timelinesChatPanel');
    return Boolean(panelEl && !panelEl.classList.contains('hidden') && activeNode);
}

/**
 * Returns the Cytoscape node currently displayed as the selected endpoint in the side chat panel.
 *
 * @returns {Object|null} The active Cytoscape node, or null if the panel is closed.
 */
export function getActiveChatNode() {
    return activeNode;
}

/**
 * Attaches a ResizeObserver to the timeline diagram container so Cytoscape stays synced
 * whenever the side chat panel opens, closes, or is resized.
 *
 * @param {Object} cy - The active Cytoscape instance.
 */
export function attachChatPanelResizeObserver(cy) {
    activeCy = cy;

    if (typeof document === 'undefined' || typeof ResizeObserver === 'undefined') {
        return;
    }

    const diagramEl = document.getElementById('timelinesDiagramDiv');
    if (!diagramEl) {
        return;
    }

    if (diagramResizeObserver) {
        diagramResizeObserver.disconnect();
    }

    let rafPending = false;
    diagramResizeObserver = new ResizeObserver(() => {
        if (rafPending) {
            return;
        }
        rafPending = true;
        requestAnimationFrame(() => {
            rafPending = false;
            if (activeCy) {
                activeCy.resize();
            }
        });
    });

    diagramResizeObserver.observe(diagramEl);
}

/**
 * Initializes event listeners for the side chat panel close button and horizontal resize handle.
 * Safe to call multiple times; attaches listeners only once.
 */
export function initChatPanel() {
    if (isInitialized || typeof document === 'undefined') {
        return;
    }

    const closeBtn = document.getElementById('timelinesChatCloseBtn');
    const resizeHandle = document.getElementById('timelinesChatResizeHandle');
    if (!closeBtn || !resizeHandle) {
        return;
    }

    isInitialized = true;

    closeBtn.addEventListener('click', () => {
        closeChatPanel(activeCy);
    });

    let isResizing = false;
    let activePointerId = null;

    const stopResize = () => {
        if (!isResizing) {
            return;
        }
        isResizing = false;
        resizeHandle.classList.remove('is-resizing');
        document.body.style.userSelect = '';

        if (activePointerId !== null) {
            try {
                resizeHandle.releasePointerCapture(activePointerId);
            } catch {
                // Ignore if pointer capture was already released.
            }
            activePointerId = null;
        }

        if (activeCy) {
            activeCy.resize();
        }
    };

    resizeHandle.addEventListener('pointerdown', evt => {
        if (evt.button !== 0 && evt.pointerType === 'mouse') {
            return;
        }
        const containerEl = document.getElementById('networkContainer');
        if (!containerEl) {
            return;
        }

        evt.preventDefault();
        isResizing = true;
        activePointerId = evt.pointerId;
        resizeHandle.classList.add('is-resizing');
        document.body.style.userSelect = 'none';

        try {
            resizeHandle.setPointerCapture(evt.pointerId);
        } catch {
            // Pointer capture may fail in synthetic test environments.
        }
    });

    resizeHandle.addEventListener('pointermove', evt => {
        if (!isResizing) {
            return;
        }
        const containerEl = document.getElementById('networkContainer');
        if (!containerEl) {
            return;
        }

        const rect = containerEl.getBoundingClientRect();
        const minWidth = 280;
        const maxWidth = Math.max(minWidth, Math.floor(rect.width * 0.7));
        const rawWidth = rect.right - evt.clientX;
        const clampedWidth = Math.min(maxWidth, Math.max(minWidth, rawWidth));

        containerEl.style.setProperty('--tl-chat-panel-width', `${clampedWidth}px`);
        if (activeCy) {
            activeCy.resize();
        }
    });

    resizeHandle.addEventListener('pointerup', stopResize);
    resizeHandle.addEventListener('pointercancel', stopResize);
}

/**
 * Computes navigation capabilities for a message node within a specific chat session.
 *
 * @param {Object} msgNode - The Cytoscape message node.
 * @param {string} fileName - The active chat session file name.
 * @returns {{ messageId: number, swipeIdArg: number, isSwipe: boolean, canOpenWithoutBranch: boolean }} Navigation details.
 */
function getMessageNavigationContext(msgNode, fileName) {
    const sessionMeta = msgNode.data('chat_sessions')?.[fileName];
    const messageId = sessionMeta ? sessionMeta.messageId : msgNode.data('chat_depth');
    const isSwipe = Boolean(msgNode.data('isSwipe'));
    const isLastInSession = sessionMeta ? (messageId === (sessionMeta.length - 1)) : false;
    const canOpenWithoutBranch = !(isSwipe && !isLastInSession);
    const swipeIdArg = isSwipe ? msgNode.data('swipeId') : -1;

    return { messageId, swipeIdArg, isSwipe, canOpenWithoutBranch };
}

/**
 * Builds an avatar circle element using the resolved avatar image when available,
 * falling back cleanly to a colored timeline dot matching the node's graph color.
 *
 * @param {Object} msgNode - The Cytoscape message node.
 * @param {Function|null} resolveAvatarUrl - Callback returning an avatar URL or null.
 * @param {Function} onClick - Click handler invoked when the user clicks the avatar dot.
 * @returns {HTMLDivElement} The constructed avatar container element.
 */
function createAvatarElement(msgNode, resolveAvatarUrl, onClick) {
    const avatarEl = document.createElement('div');
    avatarEl.className = 'timelines-chat-avatar';
    avatarEl.title = 'Locate this dot on the timeline';

    const nodeColor = typeof msgNode.style === 'function' ? msgNode.style('background-color') : null;
    const borderColor = msgNode.data('borderColor') || nodeColor;
    if (msgNode.data('isBookmark')) {
        avatarEl.style.borderColor = 'rgba(255, 215, 0, 0.9)';
    } else if (borderColor) {
        avatarEl.style.borderColor = borderColor;
    }

    const applyDotFallback = () => {
        avatarEl.textContent = '';
        avatarEl.classList.add('is-dot-fallback');
        avatarEl.style.backgroundColor = nodeColor || (msgNode.data('is_user') ? '#ADD8E6' : '#FFFFFF');
        if (msgNode.data('is_system')) {
            const icon = document.createElement('i');
            icon.className = 'fa-solid fa-gear';
            avatarEl.appendChild(icon);
        }
    };

    const avatarUrl = typeof resolveAvatarUrl === 'function' ? resolveAvatarUrl(msgNode) : null;
    if (avatarUrl) {
        const img = document.createElement('img');
        img.className = 'timelines-chat-avatar-img';
        img.loading = 'lazy';
        img.alt = msgNode.data('name') || '';
        img.addEventListener('error', applyDotFallback, { once: true });
        img.src = avatarUrl;
        avatarEl.appendChild(img);
    } else {
        applyDotFallback();
    }

    avatarEl.addEventListener('click', () => {
        onClick(msgNode);
    });

    return avatarEl;
}

/**
 * Creates the per-message quick action buttons (Locate on timeline, Open in ST, Branch from message).
 *
 * @param {Object} msgNode - The Cytoscape message node.
 * @param {string} fileName - The active chat session file name.
 * @param {Object} callbacks - Host callbacks supplied by `index.js`.
 * @returns {HTMLDivElement} The action buttons container.
 */
function createMessageActionButtons(msgNode, fileName, callbacks) {
    const actionsEl = document.createElement('div');
    actionsEl.className = 'timelines-chat-msg-actions';

    const { messageId, swipeIdArg, canOpenWithoutBranch } = getMessageNavigationContext(msgNode, fileName);
    const sessionName = fileName.replace(/\.jsonl$/, '');

    // Locate dot on timeline without changing the current history view
    const locateBtn = document.createElement('button');
    locateBtn.className = 'timelines-chat-msg-action-btn fa-solid fa-crosshairs';
    locateBtn.title = 'Locate this message dot on the timeline';
    locateBtn.addEventListener('click', () => {
        callbacks?.onFocusNode?.(msgNode);
    });
    actionsEl.appendChild(locateBtn);

    // Open this chat at this message in SillyTavern
    const openBtn = document.createElement('button');
    openBtn.className = 'timelines-chat-msg-action-btn fa-solid fa-arrow-up-right-from-square';
    openBtn.disabled = !canOpenWithoutBranch;
    openBtn.title = canOpenWithoutBranch
        ? `Open "${sessionName}" at message #${messageId}`
        : 'Cannot open a swipe on a non-last message without branching';
    openBtn.addEventListener('click', () => {
        callbacks?.onNavigateToMessage?.(fileName, messageId, swipeIdArg, false);
    });
    actionsEl.appendChild(openBtn);

    // Create a new branch starting at this message
    const branchBtn = document.createElement('button');
    branchBtn.className = 'timelines-chat-msg-action-btn fa-solid fa-code-branch';
    branchBtn.title = `Create a new branch from "${sessionName}" at message #${messageId}`;
    branchBtn.addEventListener('click', () => {
        callbacks?.onNavigateToMessage?.(fileName, messageId, swipeIdArg, true);
    });
    actionsEl.appendChild(branchBtn);

    return actionsEl;
}

/**
 * Builds a single message row (avatar + bubble) for the side chat history list.
 *
 * @param {Object} msgNode - The Cytoscape node for this message.
 * @param {Object} selectedNode - The currently selected endpoint node.
 * @param {string} fileName - The active chat session file name.
 * @param {Object} callbacks - Host callbacks supplied by `index.js`.
 * @returns {HTMLDivElement} The constructed chat row element.
 */
function createMessageRow(msgNode, selectedNode, fileName, callbacks) {
    const rowEl = document.createElement('div');
    rowEl.className = 'timelines-chat-row';

    if (msgNode.data('is_system')) {
        rowEl.classList.add('is-system');
    } else if (msgNode.data('is_user')) {
        rowEl.classList.add('is-user');
    } else {
        rowEl.classList.add('is-char');
    }

    if (msgNode === selectedNode) {
        rowEl.classList.add('is-selected');
    }
    if (msgNode.data('isSwipe')) {
        rowEl.classList.add('is-swipe');
    }
    if (msgNode.data('isBookmark')) {
        rowEl.classList.add('is-bookmark');
    }

    const avatarEl = createAvatarElement(msgNode, callbacks?.resolveAvatarUrl, targetNode => {
        callbacks?.onFocusNode?.(targetNode);
    });
    rowEl.appendChild(avatarEl);

    const bubbleEl = document.createElement('div');
    bubbleEl.className = 'timelines-chat-bubble';

    // Bubble header: sender info + metadata badges + quick actions
    const msgHeaderEl = document.createElement('div');
    msgHeaderEl.className = 'timelines-chat-msg-header';

    const infoEl = document.createElement('div');
    infoEl.className = 'timelines-chat-msg-header-info';

    const senderEl = document.createElement('span');
    senderEl.className = 'timelines-chat-sender';
    senderEl.textContent = msgNode.data('name') || (msgNode.data('is_user') ? 'User' : 'Character');
    infoEl.appendChild(senderEl);

    const depthEl = document.createElement('span');
    depthEl.className = 'timelines-chat-depth';
    depthEl.textContent = `#${msgNode.data('chat_depth')}`;
    infoEl.appendChild(depthEl);

    if (msgNode.data('isSwipe')) {
        const swipeBadge = document.createElement('span');
        swipeBadge.className = 'timelines-chat-badge is-swipe-badge';
        swipeBadge.textContent = `Swipe #${Number(msgNode.data('swipeId')) + 1}`;
        infoEl.appendChild(swipeBadge);
    }

    if (msgNode.data('isBookmark')) {
        const bookmarkBadge = document.createElement('span');
        bookmarkBadge.className = 'timelines-chat-badge is-bookmark-badge';
        bookmarkBadge.textContent = 'Checkpoint';
        if (msgNode.data('bookmarkName')) {
            bookmarkBadge.title = msgNode.data('bookmarkName');
        }
        if (msgNode.data('color')) {
            bookmarkBadge.style.borderColor = msgNode.data('color');
        }
        infoEl.appendChild(bookmarkBadge);
    }

    if (msgNode.data('send_date')) {
        const timeEl = document.createElement('span');
        timeEl.className = 'timelines-chat-timestamp';
        timeEl.textContent = msgNode.data('send_date');
        infoEl.appendChild(timeEl);
    }

    msgHeaderEl.appendChild(infoEl);
    msgHeaderEl.appendChild(createMessageActionButtons(msgNode, fileName, callbacks));
    bubbleEl.appendChild(msgHeaderEl);

    // Bubble body: formatted markdown with active search highlighting
    const bodyEl = document.createElement('div');
    bodyEl.className = 'timelines-chat-msg-body mes_text';
    const rawMsg = msgNode.data('msg');
    if (rawMsg !== undefined && rawMsg !== null && String(rawMsg).length > 0) {
        const formatted = callbacks?.formatMessage ? callbacks.formatMessage(rawMsg) : String(rawMsg);
        bodyEl.innerHTML = callbacks?.highlightSearch ? callbacks.highlightSearch(formatted) : formatted;
    } else {
        const emptyEl = document.createElement('span');
        emptyEl.className = 'timelines-chat-empty';
        emptyEl.textContent = '(empty message)';
        bodyEl.appendChild(emptyEl);
    }
    bubbleEl.appendChild(bodyEl);

    rowEl.appendChild(bubbleEl);
    return rowEl;
}

/**
 * Updates the panel header metadata and Previous/Next step navigation buttons.
 *
 * @param {Object} cy - The Cytoscape instance.
 * @param {Object} node - The selected Cytoscape node.
 * @param {string} fileName - The active chat session file name.
 * @param {Array<Object>} historyNodes - The reconstructed message history up to `node`.
 * @param {Object} callbacks - Host callbacks supplied by `index.js`.
 */
function renderChatHeader(cy, node, fileName, historyNodes, callbacks) {
    const metaEl = document.getElementById('timelinesChatMeta');
    const prevBtn = document.getElementById('timelinesChatPrevBtn');
    const nextBtn = document.getElementById('timelinesChatNextBtn');

    if (metaEl) {
        const countLabel = historyNodes.length === 1 ? 'message' : 'messages';
        metaEl.textContent = `${historyNodes.length} ${countLabel} (up to #${node.data('chat_depth')})`;
    }

    const sessionName = fileName.replace(/\.jsonl$/, '');
    const prevNode = findAdjacentNodeInSession(cy, node, fileName, -1);
    const nextNode = findAdjacentNodeInSession(cy, node, fileName, 1);

    if (prevBtn) {
        prevBtn.disabled = !prevNode;
        prevBtn.title = prevNode ? `Step back to previous message in "${sessionName}"` : 'No previous message';
        prevBtn.onclick = () => {
            if (!prevNode) {
                return;
            }
            callbacks?.onFocusNode?.(prevNode);
            openChatPanel(cy, prevNode, callbacks, fileName);
        };
    }

    if (nextBtn) {
        nextBtn.disabled = !nextNode;
        nextBtn.title = nextNode ? `Step forward to next message in "${sessionName}"` : 'No next message';
        nextBtn.onclick = () => {
            if (!nextNode) {
                return;
            }
            callbacks?.onFocusNode?.(nextNode);
            openChatPanel(cy, nextNode, callbacks, fileName);
        };
    }
}

/**
 * Updates the session selector bar, swipe count pill, and Open/Branch action buttons for `node`.
 *
 * @param {Object} cy - The Cytoscape instance.
 * @param {Object} node - The selected Cytoscape node.
 * @param {string} fileName - The active chat session file name.
 * @param {Object} callbacks - Host callbacks supplied by `index.js`.
 */
function renderSessionBar(cy, node, fileName, callbacks) {
    const sessionBarEl = document.getElementById('timelinesChatSessionBar');
    if (!sessionBarEl) {
        return;
    }

    sessionBarEl.textContent = '';

    // Optional swipes toggle pill when the selected node has hidden/stored swipes
    const totalSwipes = Number(node.data('totalSwipes')) || 0;
    if (totalSwipes > 0) {
        const swipePill = document.createElement('button');
        swipePill.className = 'timelines-chat-swipe-pill';
        swipePill.textContent = `Swipes: ${totalSwipes}`;
        swipePill.title = 'Click to expand or collapse swipes on the timeline';
        swipePill.addEventListener('click', () => {
            callbacks?.onToggleNodeSwipes?.(node);
        });
        sessionBarEl.appendChild(swipePill);
    }

    const chatSessions = node.data('chat_sessions') || {};
    const sessionKeys = Object.keys(chatSessions);
    const sessionName = fileName.replace(/\.jsonl$/, '');

    // Show a dropdown when multiple chat sessions converge on the selected node; otherwise a static label
    if (sessionKeys.length > 1) {
        const selectEl = document.createElement('select');
        selectEl.className = 'timelines-chat-session-select';
        selectEl.title = 'Switch between chat sessions passing through this dot';

        sessionKeys.forEach(key => {
            const optionEl = document.createElement('option');
            optionEl.value = key;
            optionEl.textContent = key.replace(/\.jsonl$/, '');
            if (key === fileName) {
                optionEl.selected = true;
            }
            selectEl.appendChild(optionEl);
        });

        selectEl.addEventListener('change', () => {
            openChatPanel(cy, node, callbacks, selectEl.value);
        });
        sessionBarEl.appendChild(selectEl);
    } else {
        const nameEl = document.createElement('span');
        nameEl.className = 'timelines-chat-session-name';
        nameEl.textContent = sessionName;
        nameEl.title = sessionName;
        sessionBarEl.appendChild(nameEl);
    }

    const { messageId, swipeIdArg, canOpenWithoutBranch } = getMessageNavigationContext(node, fileName);

    const openBtn = document.createElement('button');
    openBtn.className = 'timelines-chat-action-btn';
    openBtn.disabled = !canOpenWithoutBranch;
    openBtn.title = canOpenWithoutBranch
        ? `Open "${sessionName}" at this message`
        : 'Swipes on non-last messages require creating a branch to view in chat';
    const openIcon = document.createElement('i');
    openIcon.className = 'fa-solid fa-arrow-up-right-from-square';
    openBtn.appendChild(openIcon);
    openBtn.appendChild(document.createTextNode(' Open'));
    openBtn.addEventListener('click', () => {
        callbacks?.onNavigateToMessage?.(fileName, messageId, swipeIdArg, false);
    });
    sessionBarEl.appendChild(openBtn);

    const branchBtn = document.createElement('button');
    branchBtn.className = 'timelines-chat-action-btn';
    branchBtn.title = `Create a new branch from "${sessionName}" at this message`;
    const branchIcon = document.createElement('i');
    branchIcon.className = 'fa-solid fa-code-branch';
    branchBtn.appendChild(branchIcon);
    branchBtn.appendChild(document.createTextNode(' Branch'));
    branchBtn.addEventListener('click', () => {
        callbacks?.onNavigateToMessage?.(fileName, messageId, swipeIdArg, true);
    });
    sessionBarEl.appendChild(branchBtn);
}

/**
 * Renders the message bubbles into the side chat panel and updates scrolling.
 *
 * @param {Object} node - The selected Cytoscape node.
 * @param {string} fileName - The active chat session file name.
 * @param {Array<Object>} historyNodes - Ordered array of nodes from start up to `node`.
 * @param {Object} callbacks - Host callbacks supplied by `index.js`.
 * @param {boolean} [preserveScroll=false] - Whether to retain existing scroll position instead of jumping to bottom.
 */
function renderChatMessages(node, fileName, historyNodes, callbacks, preserveScroll = false) {
    const messagesEl = document.getElementById('timelinesChatMessages');
    if (!messagesEl) {
        return;
    }

    const wasNearBottom = (messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight) < 24;
    const previousScrollTop = messagesEl.scrollTop;

    messagesEl.textContent = '';
    const fragment = document.createDocumentFragment();

    historyNodes.forEach(msgNode => {
        fragment.appendChild(createMessageRow(msgNode, node, fileName, callbacks));
    });

    messagesEl.appendChild(fragment);

    requestAnimationFrame(() => {
        if (!preserveScroll || wasNearBottom) {
            messagesEl.scrollTop = messagesEl.scrollHeight;
        } else {
            messagesEl.scrollTop = previousScrollTop;
        }
    });
}

/**
 * Opens (or updates) the side chat history panel for `node`, tracing messages from the start
 * of the conversation up to `node` and highlighting that path on the timeline graph.
 *
 * @param {Object} cy - The Cytoscape instance.
 * @param {Object} node - The clicked Cytoscape node.
 * @param {Object} callbacks - Host callbacks (`formatMessage`, `highlightSearch`, `resolveAvatarUrl`, `getActiveChatId`, `onNavigateToMessage`, `onFocusNode`, `onToggleNodeSwipes`).
 * @param {string|null} [explicitFileName=null] - Optional chat session file name override.
 * @param {boolean} [preserveScroll=false] - Whether to keep scroll offset during live refreshes.
 * @returns {boolean} True if the panel was opened/updated, false if no session data exists on `node`.
 */
export function openChatPanel(cy, node, callbacks, explicitFileName = null, preserveScroll = false) {
    if (!cy || !node || typeof document === 'undefined') {
        return false;
    }

    const activeChatId = callbacks?.getActiveChatId ? callbacks.getActiveChatId() : null;
    const fileName = explicitFileName || resolveSessionForNode(cy, node, activeFileName, activeChatId);
    if (!fileName) {
        return false;
    }

    const panelEl = document.getElementById('timelinesChatPanel');
    const handleEl = document.getElementById('timelinesChatResizeHandle');
    const containerEl = document.getElementById('networkContainer');
    if (!panelEl || !handleEl || !containerEl) {
        return false;
    }

    activeCy = cy;
    activeNode = node;
    activeFileName = fileName;
    activeCallbacks = callbacks;

    const wasHidden = panelEl.classList.contains('hidden');
    panelEl.classList.remove('hidden');
    handleEl.classList.remove('hidden');
    containerEl.classList.add('has-chat-panel');

    const historyNodes = getChatHistoryUpToNode(cy, node, fileName);
    highlightChatPath(cy, historyNodes);

    renderChatHeader(cy, node, fileName, historyNodes, callbacks);
    renderSessionBar(cy, node, fileName, callbacks);
    renderChatMessages(node, fileName, historyNodes, callbacks, preserveScroll);

    if (wasHidden) {
        cy.resize();
        // If shrinking the graph viewport pushed the selected dot out of view, pan smoothly to keep it visible.
        const rPos = node.renderedPosition();
        const width = cy.width();
        const height = cy.height();
        const margin = 40;
        if (
            width > 0
            && height > 0
            && (rPos.x < margin || rPos.x > width - margin || rPos.y < margin || rPos.y > height - margin)
        ) {
            cy.stop().animate({
                center: { eles: node },
                duration: 250,
            });
        }
    }

    return true;
}

/**
 * Re-renders the side chat history panel in place (for example, when search highlighting changes).
 */
export function refreshChatPanel() {
    if (!isChatPanelOpen() || !activeCy || !activeNode || activeNode.removed()) {
        return;
    }
    openChatPanel(activeCy, activeNode, activeCallbacks, activeFileName, true);
}

/**
 * Closes the side chat history panel, clears its message list, and removes path highlights.
 *
 * @param {Object|null} [cy=null] - Optional Cytoscape instance to resize and unhighlight.
 */
export function closeChatPanel(cy = null) {
    const targetCy = cy || activeCy;

    if (typeof document !== 'undefined') {
        const panelEl = document.getElementById('timelinesChatPanel');
        const handleEl = document.getElementById('timelinesChatResizeHandle');
        const containerEl = document.getElementById('networkContainer');
        const messagesEl = document.getElementById('timelinesChatMessages');
        const sessionBarEl = document.getElementById('timelinesChatSessionBar');

        if (panelEl) {
            panelEl.classList.add('hidden');
        }
        if (handleEl) {
            handleEl.classList.add('hidden');
        }
        if (containerEl) {
            containerEl.classList.remove('has-chat-panel');
        }
        if (messagesEl) {
            messagesEl.textContent = '';
        }
        if (sessionBarEl) {
            sessionBarEl.textContent = '';
        }
    }

    clearChatPathHighlight(targetCy);
    activeNode = null;
    activeFileName = null;

    if (targetCy) {
        targetCy.resize();
    }
}
